import { prisma } from '../prisma';
import { audit } from './audit';
import { PAYROLL_DEFAULTS, PAYROLL_SETTINGS_KEY, mergePayrollSettings, type PayrollSettings } from './payroll';

/**
 * Payroll is the HR Officer's and the HR Manager's alone (2026-12-03, the
 * owner's call). Every Payroll box goes to those two roles ONCE, marked
 * `PAYROLL_ACCESS_MARK`; after that Admin › Roles is the only thing that
 * changes them. The pay rates and allowances the payslips read stay behind
 * Pay Rates' own boxes, which the two roles already hold.
 */
export const PAYROLL_ACCESS_MARK = 'seed.payrollAccess20261203.runs';
export const PAYROLL_ROLES = ['hr', 'hr_manager'];
/** Each later push adds its own keys here and a new mark, so the grant reaches them too. */
export const PAYROLL_PREFIXES = ['ghr.payroll_runs.', 'ghr.payroll_settings.', 'ghr.employee_rates.'];

export async function applyPayrollAccess(): Promise<{ roles: number; added: number } | null> {
  if (await prisma.setting.findUnique({ where: { key: PAYROLL_ACCESS_MARK } })) return null;
  const [roles, permissions] = await Promise.all([
    prisma.role.findMany({ where: { key: { in: PAYROLL_ROLES } }, select: { id: true, name: true } }),
    prisma.permission.findMany({
      where: { OR: PAYROLL_PREFIXES.map((p) => ({ key: { startsWith: p } })) },
      select: { id: true },
    }),
  ]);
  let added = 0;
  await prisma.$transaction(async (tx) => {
    for (const r of roles) {
      const { count } = await tx.rolePermission.createMany({
        data: permissions.map((p) => ({ roleId: r.id, permissionId: p.id })),
        skipDuplicates: true,
      });
      added += count;
      if (count) {
        await audit(
          {
            entityType: 'role',
            entityId: r.id,
            action: 'UPDATED',
            summary: `${r.name}: the Payroll rights added (${count}) — Payroll Runs, Payroll Settings and the pay rates`,
            after: { added: count },
          },
          undefined,
          tx,
        );
      }
    }
    await tx.setting.create({ data: { key: PAYROLL_ACCESS_MARK, value: { at: new Date().toISOString(), roles: roles.length } } });
  });
  return { roles: roles.length, added };
}

/** The payroll rules as stored, laid over the defaults. */
export async function payrollSettings(): Promise<PayrollSettings> {
  const row = await prisma.setting.findUnique({ where: { key: PAYROLL_SETTINGS_KEY } });
  return mergePayrollSettings(row?.value ?? PAYROLL_DEFAULTS);
}
