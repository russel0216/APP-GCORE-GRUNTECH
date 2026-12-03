import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../prisma';
import { badRequest, handler, parseBody } from '../http/kit';
import { authenticate } from '../auth/middleware';
import { audit } from '../shared/audit';
import { requireEdit, requireView } from '../shared/ownScope';
import { hrSettings } from '../shared/hr';
import { PAYROLL_DEFAULTS, PAYROLL_SETTINGS_KEY, mergePayrollSettings, payrollSettingsProblem } from '../shared/payroll';
import { payrollSettings } from '../shared/payrollAccess';

/**
 * G-HR › PAYROLL (2026-12-03, `docs/notes/P-payroll-2026-12-03.md`). Push 1
 * is the rules: `GET/PUT /api/payroll/settings`, behind Payroll Settings'
 * keys — the HR Officer's and the HR Manager's. A page that keeps no record
 * of anybody's, so either key opens and saves it (CLAUDE.md rule 1).
 */
export const payrollRoutes = Router();
payrollRoutes.use(authenticate);

const rate = z.number().min(0).max(10);
const money = z.number().min(0).max(100_000_000);
const bracket = z.object({ over: money, base: money, rate: z.number().min(0).max(1) });
const time = z.string().regex(/^\d{2}:\d{2}$/);

const settingsSchema = z
  .object({
    workDaysPerMonth: z.number().int().min(1).max(31),
    contributionsOn: z.enum(['SECOND', 'SPLIT']),
    deductLateUndertime: z.boolean(),
    premiums: z
      .object({
        overtime: rate,
        restDay: rate,
        specialDay: rate,
        specialRestDay: rate,
        regularHoliday: rate,
        regularHolidayRestDay: rate,
        overtimeOnPremium: rate,
        nightDiff: z.number().min(0).max(1),
        nightStart: time,
        nightEnd: time,
        unworkedRegularHolidayPaid: z.boolean(),
      })
      .partial(),
    sss: z
      .object({
        employeeRate: z.number().min(0).max(1),
        employerRate: z.number().min(0).max(1),
        mscFloor: money,
        mscCeiling: money,
        mscStep: money,
        ecLow: money,
        ecHigh: money,
        ecThreshold: money,
      })
      .partial(),
    philhealth: z
      .object({ rate: z.number().min(0).max(1), floor: money, ceiling: money, employeeShare: z.number().min(0).max(1) })
      .partial(),
    pagibig: z
      .object({
        employeeRate: z.number().min(0).max(1),
        employeeRateLow: z.number().min(0).max(1),
        lowCeiling: money,
        employerRate: z.number().min(0).max(1),
        maxFundSalary: money,
      })
      .partial(),
    tax: z
      .object({ semiMonthly: z.array(bracket).min(1).max(20), monthly: z.array(bracket).min(1).max(20) })
      .partial(),
  })
  .partial();

async function current() {
  return { settings: await payrollSettings(), defaults: PAYROLL_DEFAULTS, hoursPerDay: (await hrSettings()).hoursPerDay };
}

payrollRoutes.get(
  '/settings',
  requireView('ghr', 'payroll_settings'),
  handler(async (_req, res) => {
    res.json(await current());
  }),
);

/** Saves what is sent, laid over what is stored; `reset: true` puts the defaults back. */
payrollRoutes.put(
  '/settings',
  requireEdit('ghr', 'payroll_settings'),
  handler(async (req, res) => {
    const body = parseBody(settingsSchema.extend({ reset: z.boolean().optional() }), req.body ?? {});
    const before = await payrollSettings();
    const { reset, ...sent } = body;
    const merged = reset
      ? PAYROLL_DEFAULTS
      : mergePayrollSettings({
          ...before,
          ...sent,
          premiums: { ...before.premiums, ...sent.premiums },
          sss: { ...before.sss, ...sent.sss },
          philhealth: { ...before.philhealth, ...sent.philhealth },
          pagibig: { ...before.pagibig, ...sent.pagibig },
          tax: { ...before.tax, ...sent.tax },
        });
    const problem = payrollSettingsProblem(merged);
    if (problem) throw badRequest(problem);
    await prisma.setting.upsert({
      where: { key: PAYROLL_SETTINGS_KEY },
      create: { key: PAYROLL_SETTINGS_KEY, value: merged as object },
      update: { value: merged as object },
    });
    await audit(
      {
        entityType: 'setting',
        entityId: PAYROLL_SETTINGS_KEY,
        action: 'UPDATED',
        summary: reset ? 'Payroll settings put back to the defaults' : 'Payroll settings changed',
        before,
        after: merged,
      },
      req,
    );
    res.json(await current());
  }),
);
