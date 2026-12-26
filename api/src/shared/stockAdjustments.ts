import { Prisma, type ApprovalRequest } from '@prisma/client';
import { prisma } from '../prisma';
import { badRequest, notFound } from '../http/kit';
import type { ResolvedUser } from '../permissions/resolve';
import { audit } from './audit';
import { dropPlaceholder } from './catalogue';
import { nextNumber } from './numbering';
import { notify } from './notifications';
import { formatMoney } from './pdf';
import { queueReorderCheck } from './reorder';
import { onApprovalReopened, onApprovalSettled, pickWorkflow, submitForApproval, type ApprovalOutcome } from './approvals';

/**
 * A manual stock adjustment (2026-12-05), approved BEFORE the stock moves since
 * 2026-12-26 (Dina Gasiong's call): asked for on the stock card, it waits on
 * the Finance Manager as a `StockAdjustment`, and approval posts one
 * `ADJUSTMENT` movement. The Finance Manager's own is signed at submit (the
 * route's `preparerSigns`). With the route switched off it posts at once.
 *
 * What is approved is the DIFFERENCE found (`change` = counted − the book's
 * figure when it was counted): goods received or released while it waited are
 * on the shelf and in the book alike, so the difference still holds. One that
 * can no longer be posted (less on hand than it takes off, or below what is on
 * loan) is closed REJECTED, saying why, and its requester is told.
 *
 * There is no draft: a returned, rejected or cancelled one is closed, and the
 * stock is counted again.
 */
export const ADJUSTMENT_DOC = 'stock_adjustment';
export const ADJUSTMENT_LINK = (id: string) => `/g-chain/inventory/adjustments/${id}`;

type Tx = Prisma.TransactionClient;
const num = (v: unknown) => Number(v ?? 0);
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const D = (n: number) => new Prisma.Decimal(n);
export const signedQty = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)}`;

export interface AdjustmentInput {
  warehouseId: string;
  quantity: number;
  expected: number;
  unitCost?: number | null;
  reason: string;
}

/** Posts the difference onto the shelf: up at the cost given (else the average, else the item's), down at the average. */
async function postAdjustment(tx: Tx, id: string) {
  const adj = await tx.stockAdjustment.findUniqueOrThrow({
    where: { id },
    include: { item: { select: { id: true, code: true, unit: true, standardCost: true, lastCost: true } }, warehouse: { select: { id: true, name: true } } },
  });
  const { item, warehouse } = adj;
  const change = num(adj.change);
  const balance = await tx.inventoryBalance.findUnique({ where: { itemId_warehouseId: { itemId: item.id, warehouseId: warehouse.id } } });
  const onHand = round3(num(balance?.quantity));
  const borrowed = round3(num(balance?.borrowedQty));
  const target = round3(onHand + change);
  if (target < 0) throw badRequest(`${warehouse.name} now holds only ${onHand} ${item.unit} of ${item.code} — ${Math.abs(change)} cannot be taken off`);
  if (target < borrowed) throw badRequest(`${borrowed} ${item.unit} of ${item.code} is out on loan — the stock on hand cannot go below that`);
  const average = num(balance?.averageCost);
  const fallback = average > 0 ? average : num(item.standardCost) || num(item.lastCost);
  const unitCost = change > 0 ? (adj.unitCost == null ? fallback : num(adj.unitCost)) : average;
  const newAverage = change > 0 ? (onHand > 0 ? (onHand * average + change * unitCost) / target : unitCost) : average;
  const avg4 = Math.round(newAverage * 10000) / 10000;
  if (!balance) {
    await dropPlaceholder(tx, item.id, warehouse.id);
    await tx.inventoryBalance.create({ data: { itemId: item.id, warehouseId: warehouse.id, quantity: D(target), averageCost: D(avg4) } });
  } else {
    // Claimed on the figure read, so a movement in between rolls this back.
    const claimed = await tx.inventoryBalance.updateMany({ where: { id: balance.id, quantity: balance.quantity }, data: { quantity: D(target), averageCost: D(avg4) } });
    if (claimed.count !== 1) throw badRequest('The stock moved a moment ago — adjust it again');
  }
  await tx.inventoryTransaction.create({
    data: {
      itemId: item.id,
      warehouseId: warehouse.id,
      type: 'ADJUSTMENT',
      quantity: D(change),
      unitCost: D(unitCost),
      balanceAfter: D(target),
      sourceType: ADJUSTMENT_DOC,
      sourceId: adj.id,
      sourceNumber: adj.number,
      notes: `Adjusted ${onHand} → ${target}: ${adj.reason}`.slice(0, 500),
      createdById: adj.requestedById,
    },
  });
  await audit(
    {
      entityType: 'item',
      entityId: item.id,
      action: 'UPDATED',
      summary: `${item.code} stock at ${warehouse.name} adjusted ${onHand} → ${target} (${signedQty(change)} ${item.unit}) by ${adj.number}: ${adj.reason}`.slice(0, 500),
      actorId: adj.requestedById,
      before: { quantity: onHand },
      after: { quantity: target, unitCost, warehouse: warehouse.name, reason: adj.reason },
    },
    undefined,
    tx,
  );
  return { itemId: item.id, warehouseId: warehouse.id, change };
}

/** Claims a pending adjustment and posts it in the same transaction; false when it was no longer pending. */
async function applyAdjustment(id: string): Promise<boolean> {
  const posted = await prisma.$transaction(async (tx) => {
    const claimed = await tx.stockAdjustment.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status: 'APPROVED', appliedAt: new Date() } });
    return claimed.count ? postAdjustment(tx, id) : null;
  });
  if (posted && posted.change < 0) queueReorderCheck(posted.itemId, posted.warehouseId);
  return !!posted;
}

/** Asked for on the stock card: checked, numbered and sent to the Finance Manager. */
export async function requestAdjustment(me: ResolvedUser, itemId: string, body: AdjustmentInput) {
  const target = round3(body.quantity);
  const [item, warehouse] = await Promise.all([
    prisma.item.findUnique({ where: { id: itemId }, select: { id: true, code: true, name: true, unit: true, standardCost: true, lastCost: true } }),
    prisma.warehouse.findUnique({ where: { id: body.warehouseId }, select: { id: true, name: true, isActive: true, isSite: true } }),
  ]);
  if (!item) throw notFound('Item not found');
  if (!warehouse || !warehouse.isActive || warehouse.isSite) throw badRequest('Choose an active warehouse');

  const { adj, value } = await prisma.$transaction(async (tx) => {
    // One at a time per shelf: two differences taken off the same count would both be posted.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock_adjustment:${item.id}:${warehouse.id}`}))`;
    const open = await tx.stockAdjustment.findFirst({ where: { itemId: item.id, warehouseId: warehouse.id, status: 'PENDING_APPROVAL' }, select: { number: true } });
    if (open) throw badRequest(`${open.number} already waits for approval on this item at ${warehouse.name} — cancel it to adjust again`);
    const balance = await tx.inventoryBalance.findUnique({ where: { itemId_warehouseId: { itemId: item.id, warehouseId: warehouse.id } } });
    const onHand = round3(num(balance?.quantity));
    const borrowed = round3(num(balance?.borrowedQty));
    if (Math.abs(onHand - round3(body.expected)) >= 0.0005) {
      throw badRequest(`The stock of ${item.code} at ${warehouse.name} moved a moment ago (now ${onHand}) — reload the card and adjust again`);
    }
    const change = round3(target - onHand);
    if (Math.abs(change) < 0.0005) throw badRequest(`${warehouse.name} already holds ${target} ${item.unit} — nothing to adjust`);
    if (target < borrowed) throw badRequest(`${borrowed} ${item.unit} of it is out on loan — the stock on hand cannot go below that`);
    const average = num(balance?.averageCost);
    const cost = change > 0 ? (body.unitCost ?? (average > 0 ? average : num(item.standardCost) || num(item.lastCost))) : average;
    const row = await tx.stockAdjustment.create({
      data: {
        number: await nextNumber(ADJUSTMENT_DOC, tx),
        itemId: item.id,
        warehouseId: warehouse.id,
        expectedQty: D(onHand),
        countedQty: D(target),
        change: D(change),
        unitCost: change > 0 && body.unitCost != null ? D(body.unitCost) : null,
        value: D(Math.round(change * cost * 100) / 100),
        reason: body.reason,
        requestedById: me.id,
      },
    });
    await audit(
      {
        entityType: ADJUSTMENT_DOC,
        entityId: row.id,
        action: 'CREATED',
        summary: `${row.number}: ${item.code} at ${warehouse.name} ${onHand} → ${target} (${signedQty(change)} ${item.unit}): ${body.reason}`.slice(0, 500),
        actorId: me.id,
        actorName: me.name,
      },
      undefined,
      tx,
    );
    return { adj: row, value: Math.abs(change * cost) };
  });

  if (!(await pickWorkflow(ADJUSTMENT_DOC, value, { requesterId: me.id }))) {
    try {
      await applyAdjustment(adj.id);
    } catch (err) {
      await prisma.stockAdjustment.deleteMany({ where: { id: adj.id, status: 'PENDING_APPROVAL' } });
      throw err;
    }
  } else {
    try {
      await submitForApproval({
        documentType: ADJUSTMENT_DOC,
        documentId: adj.id,
        documentNumber: adj.number,
        subject: `${item.code} ${item.name} at ${warehouse.name}: ${num(adj.expectedQty)} → ${target} ${item.unit} (${signedQty(num(adj.change))}, ${formatMoney(value)}) — ${body.reason}`.slice(0, 400),
        amount: Math.round(value * 100) / 100,
        link: ADJUSTMENT_LINK(adj.id),
        requesterId: me.id,
      });
    } catch (err) {
      // The engine refused (nobody holds the step): nothing was asked for.
      await prisma.stockAdjustment.deleteMany({ where: { id: adj.id, status: 'PENDING_APPROVAL' } });
      throw err;
    }
  }
  return prisma.stockAdjustment.findUniqueOrThrow({ where: { id: adj.id } });
}

/** The Finance Manager's decision: approved posts it; anything else closes it, the stock as it was. */
export async function settleStockAdjustment(approval: Pick<ApprovalRequest, 'documentId'>, outcome: ApprovalOutcome) {
  const row = await prisma.stockAdjustment.findUnique({ where: { id: approval.documentId } });
  if (!row) return;
  if (outcome !== 'APPROVED') {
    await prisma.stockAdjustment.updateMany({ where: { id: row.id, status: 'PENDING_APPROVAL' }, data: { status: 'REJECTED' } });
    return;
  }
  try {
    if (await applyAdjustment(row.id)) return;
    await audit({ entityType: ADJUSTMENT_DOC, entityId: row.id, action: 'UPDATED', summary: `${row.number} approved after it was closed — not applied`, actorName: 'system' });
  } catch (err) {
    const why = err instanceof Error ? err.message : 'it could not be posted';
    const closed = await prisma.stockAdjustment.updateMany({ where: { id: row.id, status: 'PENDING_APPROVAL' }, data: { status: 'REJECTED', closeNote: why } });
    if (!closed.count) return;
    await audit({ entityType: ADJUSTMENT_DOC, entityId: row.id, action: 'UPDATED', summary: `${row.number} approved, but not posted — ${why}`.slice(0, 500), actorName: 'system' });
    await notify({ userId: row.requestedById, type: 'warehouse.not_posted', title: `${row.number} approved but not posted`, body: `${why}. Count the item and adjust it again.`, link: ADJUSTMENT_LINK(row.id) });
  }
}
onApprovalSettled(ADJUSTMENT_DOC, settleStockAdjustment);

/** A posted adjustment is on the stock card: the way back is another adjustment. */
onApprovalReopened(ADJUSTMENT_DOC, {
  may: async () => false,
  reopen: async () => {
    throw badRequest('The adjustment is already on the stock card — adjust the stock again to correct it');
  },
});
