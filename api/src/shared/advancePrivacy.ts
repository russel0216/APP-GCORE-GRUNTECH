import { prisma } from '../prisma';
import { audit } from './audit';

/**
 * Cash advances are confidential (2026-12-26, Carter Gasiong's call; the four
 * roles are the owner's answer): everybody's are read by the CEO / President,
 * the Finance Manager and the HR Manager, who approve them, and the Account
 * Payable Officer, who releases them and records the repayments. Once, marked
 * `ADVANCE_PRIVACY_MARK`: every OTHER role loses View All and Manage All on
 * Cash Advances (their own, and their team's where they had it apart from
 * All, stay); the HR Manager gains View All. Admin › Roles rules after that.
 * An approver always opens the one that waits on them.
 */
export const ADVANCE_PRIVACY_MARK = 'seed.advancePrivacy20261226';
export const ADVANCE_READERS = ['ceo', 'finance_manager', 'hr_manager', 'finance'];
const OFF = ['view_all', 'view_team', 'export', 'edit_all', 'edit_team', 'approve'].map((a) => `gfin.cash_advances.${a}`);

export async function applyAdvancePrivacy(): Promise<{ closed: string[] } | null> {
  if (await prisma.setting.findUnique({ where: { key: ADVANCE_PRIVACY_MARK } })) return null;
  const all = ['gfin.cash_advances.view_all', 'gfin.cash_advances.edit_all'];
  const [wide, hr, viewAll] = await Promise.all([
    prisma.role.findMany({
      where: { key: { notIn: ADVANCE_READERS }, permissions: { some: { permission: { key: { in: all } } } } },
      select: { id: true, name: true },
    }),
    prisma.role.findUnique({ where: { key: 'hr_manager' }, select: { id: true, name: true } }),
    prisma.permission.findUniqueOrThrow({ where: { key: 'gfin.cash_advances.view_all' }, select: { id: true } }),
  ]);
  await prisma.$transaction(async (tx) => {
    for (const r of wide) {
      await tx.rolePermission.deleteMany({ where: { roleId: r.id, permission: { key: { in: OFF } } } });
      await audit(
        { entityType: 'role', entityId: r.id, action: 'UPDATED', summary: `${r.name}: Cash Advances limited to their own — other people's advances are confidential`, actorName: 'System (seed)' },
        undefined,
        tx,
      );
    }
    if (hr) {
      const { count } = await tx.rolePermission.createMany({ data: [{ roleId: hr.id, permissionId: viewAll.id }], skipDuplicates: true });
      if (count) await audit({ entityType: 'role', entityId: hr.id, action: 'UPDATED', summary: `${hr.name}: Cash Advances › View All added — the HR Manager approves them`, actorName: 'System (seed)' }, undefined, tx);
    }
    await tx.setting.create({
      data: { key: ADVANCE_PRIVACY_MARK, value: { at: new Date().toISOString(), closed: wide.map((r) => r.name) }, description: "seed: everyone's cash advances limited to four roles, once (2026-12-26)" },
    });
  });
  return { closed: wide.map((r) => r.name) };
}
