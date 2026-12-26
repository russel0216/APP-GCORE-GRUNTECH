import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../prisma';
import { badRequest, forbidden, handler, notFound, parseBody } from '../http/kit';
import { authenticate, currentUser, requireAnyOrDecider } from '../auth/middleware';
import { can, type ResolvedUser } from '../permissions/resolve';
import { audit } from '../shared/audit';
import { cancelOpenRequest, mayDecide } from '../shared/approvals';
import { ADJUSTMENT_DOC } from '../shared/stockAdjustments';

/**
 * One stock adjustment's page (2026-12-26): read by whoever reads the
 * inventory, its requester, or whoever may decide it or did; cancelled by its
 * requester (or Edit All) while it waits. It is ASKED for on the stock card
 * (`POST /inventory/:itemId/adjust`).
 */
export const stockAdjustmentRoutes = Router();
stockAdjustmentRoutes.use(authenticate);

const VIEW = ['gchain.inventory.view_all', 'gchain.inventory.view_own'] as const;

/** Whoever decided it still opens it afterwards. */
const signedIt = async (userId: string, id: string) =>
  !!(await prisma.approvalAction.findFirst({ where: { approverId: userId, request: { documentType: ADJUSTMENT_DOC, documentId: id } }, select: { id: true } }));

async function load(me: ResolvedUser, id: string) {
  const row = await prisma.stockAdjustment.findUnique({
    where: { id },
    include: {
      item: { select: { id: true, code: true, name: true, partNumber: true, unit: true } },
      warehouse: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, name: true } },
    },
  });
  if (!row) throw notFound('Stock adjustment not found');
  if (row.requestedById !== me.id && !VIEW.some((k) => can(me, k)) && !(await mayDecide(me.id, ADJUSTMENT_DOC, [id])) && !(await signedIt(me.id, id))) {
    throw forbidden('That stock adjustment is not yours to open');
  }
  return row;
}

async function present(me: ResolvedUser, row: Awaited<ReturnType<typeof load>>) {
  const balance = await prisma.inventoryBalance.findUnique({ where: { itemId_warehouseId: { itemId: row.itemId, warehouseId: row.warehouseId } }, select: { quantity: true } });
  return {
    ...row,
    expectedQty: Number(row.expectedQty),
    countedQty: Number(row.countedQty),
    change: Number(row.change),
    unitCost: row.unitCost == null ? null : Number(row.unitCost),
    value: Number(row.value),
    onHandNow: Number(balance?.quantity ?? 0),
    canCancel: row.status === 'PENDING_APPROVAL' && (row.requestedById === me.id || can(me, 'gchain.inventory.edit_all')),
  };
}

stockAdjustmentRoutes.get(
  '/:id',
  requireAnyOrDecider(...VIEW),
  handler(async (req, res) => {
    const me = currentUser(req);
    res.json(await present(me, await load(me, req.params.id)));
  }),
);

stockAdjustmentRoutes.post(
  '/:id/cancel',
  requireAnyOrDecider(...VIEW),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { reason } = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why').max(500) }).strict(), req.body ?? {});
    const row = await load(me, req.params.id);
    if (row.requestedById !== me.id && !can(me, 'gchain.inventory.edit_all')) throw forbidden('That is someone else’s adjustment');
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.stockAdjustment.updateMany({ where: { id: row.id, status: 'PENDING_APPROVAL' }, data: { status: 'CANCELLED', closeNote: reason } });
      if (!claimed.count) throw badRequest('It is no longer waiting for approval');
      await cancelOpenRequest(ADJUSTMENT_DOC, row.id, tx, `cancelled by ${me.name}: ${reason}`, me.id);
    });
    await audit({ entityType: ADJUSTMENT_DOC, entityId: row.id, action: 'CANCELLED', summary: `${row.number} cancelled — ${reason}` }, req);
    res.json(await present(me, await load(me, row.id)));
  }),
);
