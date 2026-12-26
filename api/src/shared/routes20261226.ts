import { prisma } from '../prisma';
import { audit } from './audit';
import { WORKFLOWS } from './workflowSeeds';

/**
 * The approval routes of 2026-12-26, once (after the seed's routes):
 *
 * - The standard budget request, reimbursement and cash advance routes are the
 *   seeded ones. An administrator's own route for one of the three would still
 *   be picked beside them, so it is switched off (kept, with its history;
 *   Admin › Approval Workflows switches it on again). Optional routes (the
 *   liquidation's) and routes keyed to a role are left alone.
 * - Every active supplier bill route takes one signature per person, whatever
 *   its steps became on the install.
 */
export const ROUTES_MARK = 'seed.routes20261226';
const TYPES = ['budget_request', 'expense', 'cash_advance'];

export async function applyRoutes20261226(): Promise<{ off: string[]; bills: number } | null> {
  if (await prisma.setting.findUnique({ where: { key: ROUTES_MARK } })) return null;
  const seeded = new Set(WORKFLOWS.map((w) => w.name));
  const others = (
    await prisma.approvalWorkflow.findMany({
      where: { documentType: { in: TYPES }, isActive: true, optionLabel: null, requesterRoleId: null },
      select: { id: true, name: true },
    })
  ).filter((w) => !seeded.has(w.name));
  return prisma.$transaction(async (tx) => {
    for (const w of others) {
      await tx.approvalWorkflow.update({ where: { id: w.id }, data: { isActive: false } });
      await audit(
        { entityType: 'approval_workflow', entityId: w.id, action: 'UPDATED', summary: `"${w.name}" switched off — the routes of 26 December 2026 replace it`, actorName: 'System (seed)' },
        undefined,
        tx,
      );
    }
    const { count: bills } = await tx.approvalWorkflow.updateMany({ where: { documentType: 'supplier_bill', isActive: true, preparerSigns: false }, data: { preparerSigns: true } });
    await tx.setting.create({
      data: { key: ROUTES_MARK, value: { at: new Date().toISOString(), off: others.map((w) => w.name), bills }, description: 'seed: the approval routes of 2026-12-26 replaced the standing ones, once' },
    });
    return { off: others.map((w) => w.name), bills };
  });
}
