import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../prisma';
import {
  assertMayDelete,
  badRequest,
  conflict,
  deleteOrRefuse,
  handler,
  idsFilter,
  listQuery,
  listResult,
  mayDeleteDocument,
  notFound,
  orderBy,
  parseBody,
  type ListQuery,
} from '../http/kit';
import { authenticate, currentUser, requireAny } from '../auth/middleware';
import type { ResolvedUser } from '../permissions/resolve';
import { audit } from '../shared/audit';
import { assertCanEdit, assertCanView, mayEdit, ownOnly, requireEdit, requireView } from '../shared/ownScope';
import { hrSettings } from '../shared/hr';
import { holidays } from '../shared/holidays';
import { manilaDayKey } from '../shared/day';
import { nextNumber } from '../shared/numbering';
import { cutoffByKey, cutoffFor, daysOf, shiftCutoff, type Cutoff, type CutoffRule } from '../shared/records';
import { renderDocument, statusLabel } from '../shared/pdf';
import { LIST_CAP, listReference, sendListPdf } from '../shared/listPaper';
import {
  PAYROLL_DEFAULTS,
  PAYROLL_SETTINGS_KEY,
  computePayslip,
  mergePayrollSettings,
  MANUAL_PREFIX,
  REGISTER_COLUMNS,
  addRegister,
  nightMinutesOf,
  payDayKindOn,
  payrollSettingsProblem,
  registerRow,
  settleLines,
  type CutoffPart,
  type PaidLine,
  type PayDay,
  type PayrollSettings,
  type RegisterFigures,
} from '../shared/payroll';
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

// ══ Payroll runs (push 2): a cutoff, the people checked, the payslips ══════

const M = 'ghr';
const S = 'payroll_runs';
const DOC = 'payroll_run';
const KEYS = ['ghr.payroll_runs.view_all', 'ghr.payroll_runs.view_team', 'ghr.payroll_runs.view_own'];
const EDIT_KEYS = ['ghr.payroll_runs.edit_all', 'ghr.payroll_runs.edit_team', 'ghr.payroll_runs.edit_own'];

const PERSON_SELECT = {
  id: true,
  employeeNo: true,
  firstName: true,
  lastName: true,
  suffix: true,
  position: true,
  employmentType: true,
  dateHired: true,
  dateSeparated: true,
  isActive: true,
  payBasis: true,
  workWeek: true,
  dailyRate: true,
  monthlyRate: true,
  industry: { select: { id: true, code: true, name: true } },
  allowances: { orderBy: { sortOrder: 'asc' as const }, select: { name: true, amount: true, taxable: true } },
} satisfies Prisma.EmployeeSelect;
type Person = Prisma.EmployeeGetPayload<{ select: typeof PERSON_SELECT }>;

const nameOf = (e: { firstName: string; lastName: string; suffix?: string | null }) =>
  [e.firstName, e.lastName, e.suffix].filter(Boolean).join(' ');
const key = (d: Date) => d.toISOString().slice(0, 10);
const asDay = (k: string) => new Date(`${k}T00:00:00.000Z`);
const peso = (v: number) => v.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The cutoff rule HR Settings keeps (1–15 and 16–end by default). */
async function cutoffRule(): Promise<CutoffRule> {
  const hr = await hrSettings();
  return { mode: hr.cutoffMode, firstEnds: hr.cutoffFirstEnds };
}

function partOf(c: Cutoff): CutoffPart {
  if (c.key.endsWith('-A')) return 'FIRST';
  if (c.key.endsWith('-B')) return 'SECOND';
  return 'MONTH';
}

function cutoffOfRun(run: { cutoffKey: string; periodStart: Date; periodEnd: Date }, rule: CutoffRule): Cutoff {
  return cutoffByKey(run.cutoffKey, rule) ?? { key: run.cutoffKey, from: key(run.periodStart), to: key(run.periodEnd), label: run.cutoffKey };
}

/**
 * What the checking says about a person, in words HR acts on — each fixed at
 * its source (the correction, the filing, the rate), never on the run.
 */
export const PAYROLL_PROBLEMS = {
  NO_RATE: 'No pay rate on file',
  LONG_DAY: 'A day over 14 hours, or a time out before the time in',
  OPEN_DAY: 'A clock-out is missing',
  PENDING_APPEAL: 'A time appeal is still waiting',
  PENDING_LEAVE: 'A leave is still waiting',
  PENDING_OT: 'Overtime is still waiting',
  UNFILED_OT: 'Clock hours past the day, or on the day off, with no overtime filed',
  PREMIUM_DAY: 'Worked a rest day, a day off or a holiday',
} as const;
export type PayrollProblem = keyof typeof PAYROLL_PROBLEMS;
/** Worth a look, nothing to fix; every other problem wants fixing at its source first. */
const NOTICE_ONLY: PayrollProblem[] = ['PREMIUM_DAY'];

interface PersonFacts {
  days: PayDay[];
  problems: { code: PayrollProblem; dates: string[] }[];
}

/**
 * The records of a cutoff for the people named — attendance, leave, overtime,
 * time appeals, the holidays — read once; per person a PayDay a day, and what
 * the checking says.
 */
async function loadFacts(c: Cutoff, people: Person[]): Promise<Map<string, PersonFacts>> {
  const ids = people.map((p) => p.id);
  const from = asDay(c.from);
  const to = asDay(c.to);
  const [hr, settings, hols, attendance, leaves, overtime, appeals] = await Promise.all([
    hrSettings(),
    payrollSettings(),
    holidays(),
    prisma.attendance.findMany({ where: { employeeId: { in: ids }, date: { gte: from, lte: to } } }),
    prisma.leaveRequest.findMany({
      where: { employeeId: { in: ids }, status: { in: ['APPROVED', 'PENDING_APPROVAL'] }, startDate: { lte: to }, endDate: { gte: from } },
      select: { employeeId: true, status: true, startDate: true, endDate: true, leaveType: { select: { isPaid: true } } },
    }),
    prisma.overtimeRequest.findMany({
      where: { employeeId: { in: ids }, date: { gte: from, lte: to }, stage: { in: ['APPROVED', 'PRIOR', 'PRIOR_APPROVED', 'ACTUAL_FILED'] } },
      select: { employeeId: true, date: true, stage: true, actualHours: true },
    }),
    prisma.attendanceCorrection.findMany({
      where: { employeeId: { in: ids }, date: { gte: from, lte: to }, status: 'PENDING_APPROVAL' },
      select: { employeeId: true, date: true },
    }),
  ]);
  const holidayOf = new Map(hols.map((h) => [h.date, h.kind]));
  const today = manilaDayKey(new Date());
  const dayMinutes = hr.hoursPerDay * 60;
  const out = new Map<string, PersonFacts>();
  for (const p of people) {
    const problems = new Map<PayrollProblem, string[]>();
    const flag = (code: PayrollProblem, date = '') => problems.set(code, [...(problems.get(code) ?? []), ...(date ? [date] : [])]);
    if (!(Number(p.dailyRate ?? 0) > 0) && !(Number(p.monthlyRate ?? 0) > 0)) flag('NO_RATE');
    const hired = p.dateHired ? key(p.dateHired) : null;
    const left = p.dateSeparated ? key(p.dateSeparated) : null;
    const rows = new Map(attendance.filter((a) => a.employeeId === p.id).map((a) => [key(a.date), a]));
    const myLeaves = leaves.filter((l) => l.employeeId === p.id);
    const myOt = overtime.filter((o) => o.employeeId === p.id);
    for (const a of appeals.filter((x) => x.employeeId === p.id)) flag('PENDING_APPEAL', key(a.date));
    const days: PayDay[] = daysOf(c.from, c.to).map((date) => {
      const kind = payDayKindOn(date, holidayOf.get(date) ?? null, p.workWeek);
      const row = rows.get(date);
      let worked = row?.workedMinutes ?? 0;
      let night = 0;
      if (row?.timeIn && !row.timeOut && date < today) flag('OPEN_DAY', date);
      if (row?.timeIn && row.timeOut) {
        const span = (row.timeOut.getTime() - row.timeIn.getTime()) / 60000;
        if (span <= 0 || span > 14 * 60) flag('LONG_DAY', date);
        if (span <= 0) worked = 0;
        else night = nightMinutesOf(row.timeIn, row.timeOut, settings.premiums.nightStart, settings.premiums.nightEnd);
      }
      const leave = myLeaves.find((l) => key(l.startDate) <= date && key(l.endDate) >= date);
      if (leave?.status === 'PENDING_APPROVAL') flag('PENDING_LEAVE', date);
      const ot = myOt.filter((o) => key(o.date) === date);
      if (ot.some((o) => o.stage !== 'APPROVED')) flag('PENDING_OT', date);
      const otHours = ot.filter((o) => o.stage === 'APPROVED').reduce((t, o) => t + Number(o.actualHours ?? 0), 0);
      // On the day off every hour is overtime, so any real work wants a filing.
      if (worked > (kind === 'DAY_OFF' ? 30 : dayMinutes + 30) && !ot.length) flag('UNFILED_OT', date);
      if (worked > 0 && kind !== 'WORKDAY') flag('PREMIUM_DAY', date);
      return {
        date,
        kind,
        employed: (!hired || hired <= date) && (!left || date <= left),
        past: date <= today,
        workedMinutes: Math.max(0, worked),
        lateMinutes: row?.lateMinutes ?? 0,
        undertimeMinutes: row?.undertimeMinutes ?? 0,
        nightMinutes: night,
        leave: leave?.status === 'APPROVED' ? (leave.leaveType.isPaid ? 'PAID' : 'UNPAID') : null,
        overtimeHours: otHours,
      };
    });
    out.set(p.id, { days, problems: [...problems.entries()].map(([code, dates]) => ({ code, dates: [...new Set(dates)] })) });
  }
  return out;
}

/** Everyone employed for at least a day of the cutoff: active, or separated within it. */
async function peopleOfCutoff(c: { from: string; to: string }, db: Prisma.TransactionClient = prisma) {
  return db.employee.findMany({
    where: {
      AND: [
        { OR: [{ dateHired: null }, { dateHired: { lte: asDay(c.to) } }] },
        { OR: [{ dateSeparated: null, isActive: true }, { dateSeparated: { gte: asDay(c.from) } }] },
      ],
    },
    select: { id: true },
  });
}

const RUN_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RELEASED', 'CANCELLED'] as const;

function runListWhere(me: ResolvedUser, q: ListQuery): Prisma.PayrollRunWhereInput {
  const f = q.filters;
  const and: Prisma.PayrollRunWhereInput[] = [];
  if (q.search) {
    and.push({ OR: [{ number: { contains: q.search, mode: 'insensitive' } }, { cutoffKey: { contains: q.search } }, { notes: { contains: q.search, mode: 'insensitive' } }] });
  }
  if (f.status) {
    const statuses = f.status.split(',');
    if (statuses.some((x) => !(RUN_STATUSES as readonly string[]).includes(x))) throw badRequest(`Status is one of ${RUN_STATUSES.join(', ')}`);
    and.push({ status: { in: statuses as (typeof RUN_STATUSES)[number][] } });
  }
  if (q.scope === 'mine') and.push({ createdById: me.id });
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  return ownOnly(me, M, S, { AND: and } as Prisma.PayrollRunWhereInput, (userIds: string[]) => ({ createdById: { in: userIds } }));
}

const runInclude = {
  createdBy: { select: { id: true, name: true } },
  _count: { select: { payslips: true } },
} satisfies Prisma.PayrollRunInclude;

/** Per run: the payslips generated for the people included, and their gross, net and employer share. */
async function runTotals(runIds: string[]) {
  const sums = await prisma.payslip.groupBy({
    by: ['runId'],
    where: { runId: { in: runIds }, included: true, generatedAt: { not: null } },
    _sum: { grossPay: true, netPay: true, employerShare: true },
    _count: { _all: true },
  });
  return new Map(
    sums.map((x) => [
      x.runId,
      { payslips: x._count._all, gross: Number(x._sum.grossPay ?? 0), net: Number(x._sum.netPay ?? 0), employerShare: Number(x._sum.employerShare ?? 0) },
    ]),
  );
}

const SORTS = ['number', 'cutoffKey', 'status', 'createdAt'];

/** The cutoffs offered for a new run: this one and the five before, each with its live run if any. */
async function cutoffChoices(rule: CutoffRule) {
  const now = cutoffFor(manilaDayKey(new Date()), rule);
  const list = [now, ...Array.from({ length: 5 }, (_, i) => shiftCutoff(now, -(i + 1), rule))];
  const taken = await prisma.payrollRun.findMany({
    where: { cutoffKey: { in: list.map((c) => c.key) }, status: { not: 'CANCELLED' } },
    select: { cutoffKey: true, number: true },
  });
  return list.map((c) => ({ ...c, run: taken.find((t) => t.cutoffKey === c.key)?.number ?? null }));
}

payrollRoutes.get(
  '/runs',
  requireAny(...KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const where = runListWhere(me, q);
    const [rows, total, rule] = await Promise.all([
      prisma.payrollRun.findMany({ where, include: runInclude, orderBy: orderBy(q, SORTS, { periodStart: 'desc' }), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      prisma.payrollRun.count({ where }),
      cutoffRule(),
    ]);
    const totals = await runTotals(rows.map((r) => r.id));
    res.json({
      ...listResult(
        rows.map((r) => ({
          id: r.id,
          number: r.number,
          cutoffKey: r.cutoffKey,
          cutoffLabel: cutoffOfRun(r, rule).label,
          periodStart: key(r.periodStart),
          periodEnd: key(r.periodEnd),
          status: r.status,
          people: r._count.payslips,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          generatedAt: r.generatedAt,
          ...(totals.get(r.id) ?? { payslips: 0, gross: 0, net: 0, employerShare: 0 }),
        })),
        total,
        q,
      ),
      summary: { cutoffs: await cutoffChoices(rule) },
    });
  }),
);

payrollRoutes.get(
  '/runs/pdf',
  requireAny(...KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const where = runListWhere(me, q);
    const [rows, count, rule] = await Promise.all([
      prisma.payrollRun.findMany({ where, include: runInclude, orderBy: orderBy(q, SORTS, { periodStart: 'desc' }), take: LIST_CAP }),
      prisma.payrollRun.count({ where }),
      cutoffRule(),
    ]);
    const totals = await runTotals(rows.map((r) => r.id));
    const reference = listReference(count, rows.length, ['payroll run', 'payroll runs'], [
      q.search ? `search "${q.search}"` : null,
      q.filters.status ? `status ${q.filters.status.split(',').map((x) => statusLabel(x).toLowerCase()).join(' or ')}` : null,
      q.scope === 'mine' ? 'my own' : null,
      q.filters.ids ? 'the rows selected' : null,
    ]);
    const pdf = await renderDocument({
      title: 'Payroll Runs',
      date: new Date(),
      reference,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Cutoff', 'People', 'Payslips', 'Gross (PHP)', 'Net pay (PHP)', 'Status'],
          rows: rows.map((r) => {
            const t = totals.get(r.id);
            return [r.number, cutoffOfRun(r, rule).label, String(r._count.payslips), String(t?.payslips ?? 0), peso(t?.gross ?? 0), peso(t?.net ?? 0), statusLabel(r.status)];
          }),
        },
      ],
    });
    await audit({ entityType: DOC, entityId: 'list', action: 'EXPORTED', summary: `Exported the payroll runs as PDF (${listReference(count, rows.length, ['payroll run', 'payroll runs'], [])})` }, req);
    sendListPdf(res, pdf, 'payroll-runs.pdf');
  }),
);

/** Opens a run for a cutoff with everyone employed in it — one live run per cutoff. */
payrollRoutes.post(
  '/runs',
  requireAny('ghr.payroll_runs.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(z.object({ cutoffKey: z.string().trim(), notes: z.string().trim().max(2000).optional().nullable() }), req.body ?? {});
    const rule = await cutoffRule();
    const c = cutoffByKey(body.cutoffKey, rule);
    if (!c) throw badRequest('That is not a cutoff under HR Settings’ cutoff rule');
    const run = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payroll_run:${c.key}`}))`;
      const live = await tx.payrollRun.findFirst({ where: { cutoffKey: c.key, status: { not: 'CANCELLED' } }, select: { number: true } });
      if (live) throw conflict(`${c.label} already has a payroll run — ${live.number}`);
      const people = await peopleOfCutoff(c, tx);
      const number = await nextNumber('payroll_run', tx, { at: asDay(c.to) });
      return tx.payrollRun.create({
        data: {
          number,
          cutoffKey: c.key,
          periodStart: asDay(c.from),
          periodEnd: asDay(c.to),
          notes: body.notes || null,
          createdById: me.id,
          payslips: { create: people.map((p) => ({ employeeId: p.id })) },
        },
      });
    });
    await audit({ entityType: DOC, entityId: run.id, action: 'CREATED', summary: `Opened payroll run ${run.number} for ${c.label}` }, req);
    res.status(201).json({ id: run.id, number: run.number });
  }),
);

async function loadRun(me: ResolvedUser, id: string) {
  const run = await prisma.payrollRun.findUnique({ where: { id }, include: { createdBy: { select: { id: true, name: true } } } });
  if (!run) throw notFound('Payroll run not found');
  assertCanView(me, M, S, run.createdById === me.id, run.createdById);
  return run;
}

async function runForEdit(me: ResolvedUser, id: string) {
  const run = await loadRun(me, id);
  assertCanEdit(me, M, S, run.createdById === me.id, run.createdById);
  if (run.status !== 'DRAFT') throw badRequest(`${run.number} is ${statusLabel(run.status).toLowerCase()} — only a draft run changes`);
  return run;
}

/** The run, its people and what the checking says about each. */
payrollRoutes.get(
  '/runs/:id',
  requireAny(...KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await loadRun(me, req.params.id);
    const c = cutoffOfRun(run, await cutoffRule());
    const slips = await prisma.payslip.findMany({
      where: { runId: run.id },
      include: { employee: { select: PERSON_SELECT } },
      orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
    });
    const facts = await loadFacts(c, slips.map((x) => x.employee));
    const today = manilaDayKey(new Date());
    const people = slips.map((x) => {
      const e = x.employee;
      const daily = Number(e.dailyRate ?? 0) > 0;
      const monthly = Number(e.monthlyRate ?? 0) > 0;
      return {
        payslipId: x.id,
        employeeId: e.id,
        employeeNo: e.employeeNo,
        name: nameOf(e),
        position: e.position,
        team: e.industry,
        employmentType: e.employmentType,
        payBasis: e.payBasis ?? (monthly && !daily ? 'MONTHLY' : daily ? 'DAILY' : null),
        included: x.included,
        excludeReason: x.excludeReason,
        problems: (facts.get(e.id)?.problems ?? []).map((p) => ({ ...p, words: PAYROLL_PROBLEMS[p.code], notice: NOTICE_ONLY.includes(p.code) })),
        generatedAt: x.generatedAt,
        daysWorked: Number(x.daysWorked),
        overtimeHours: Number(x.overtimeHours),
        grossPay: Number(x.grossPay),
        deductions: Number(x.deductions),
        netPay: Number(x.netPay),
        employerShare: Number(x.employerShare),
      };
    });
    const made = people.filter((p) => p.included && p.generatedAt);
    const sum = (k: 'grossPay' | 'netPay' | 'deductions' | 'employerShare') => Math.round(made.reduce((t, p) => t + p[k], 0) * 100) / 100;
    const counts: Record<string, number> = {};
    for (const p of people) for (const pr of p.problems) counts[pr.code] = (counts[pr.code] ?? 0) + 1;
    const isMine = run.createdById === me.id;
    res.json({
      id: run.id,
      number: run.number,
      status: run.status,
      cutoffKey: run.cutoffKey,
      cutoffLabel: c.label,
      periodStart: c.from,
      periodEnd: c.to,
      cutoffOpen: c.to >= today,
      notes: run.notes,
      createdBy: run.createdBy,
      createdAt: run.createdAt,
      generatedAt: run.generatedAt,
      people,
      problems: (Object.keys(PAYROLL_PROBLEMS) as PayrollProblem[]).map((code) => ({ code, words: PAYROLL_PROBLEMS[code], people: counts[code] ?? 0, notice: NOTICE_ONLY.includes(code) })),
      totals: {
        people: people.length,
        included: people.filter((p) => p.included).length,
        payslips: made.length,
        gross: sum('grossPay'),
        deductions: sum('deductions'),
        net: sum('netPay'),
        employerShare: sum('employerShare'),
      },
      canEdit: run.status === 'DRAFT' && mayEdit(me, M, S, isMine, run.createdById),
      canDelete: ['DRAFT', 'CANCELLED'].includes(run.status) && me.permissions.has('ghr.payroll_runs.delete') && mayDeleteDocument(me, run.createdById),
    });
  }),
);

/** Ticks people in or out of the run (the reason kept for those left out). */
payrollRoutes.put(
  '/runs/:id/include',
  requireAny(...EDIT_KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await runForEdit(me, req.params.id);
    const body = parseBody(
      z.object({ employeeIds: z.array(z.string()).min(1).max(2000), included: z.boolean(), reason: z.string().trim().max(500).optional().nullable() }),
      req.body ?? {},
    );
    const { count } = await prisma.payslip.updateMany({
      where: { runId: run.id, employeeId: { in: body.employeeIds } },
      data: { included: body.included, excludeReason: body.included ? null : body.reason || null },
    });
    await audit(
      {
        entityType: DOC,
        entityId: run.id,
        action: 'UPDATED',
        summary: `${body.included ? 'Included' : 'Left out'} ${count} ${count === 1 ? 'person' : 'people'}${!body.included && body.reason ? ` — ${body.reason}` : ''}`,
      },
      req,
    );
    res.json({ changed: count });
  }),
);

/** Adds anyone employed in the cutoff who is not on the run yet (hired since it was opened). */
payrollRoutes.post(
  '/runs/:id/people',
  requireAny(...EDIT_KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await runForEdit(me, req.params.id);
    const people = await peopleOfCutoff({ from: key(run.periodStart), to: key(run.periodEnd) });
    const { count } = await prisma.payslip.createMany({ data: people.map((p) => ({ runId: run.id, employeeId: p.id })), skipDuplicates: true });
    if (count) await audit({ entityType: DOC, entityId: run.id, action: 'UPDATED', summary: `Added ${count} ${count === 1 ? 'person' : 'people'} new to the cutoff` }, req);
    res.json({ added: count });
  }),
);

/** The withholding table of the cutoff's part. */
const taxTableOf = (settings: PayrollSettings, part: CutoffPart) => (part === 'MONTH' ? settings.tax.monthly : settings.tax.semiMonthly);

type StoredLine = Prisma.PayslipLineGetPayload<object>;

/** A stored line, as the rules' shape. */
function storedLine(l: StoredLine): PaidLine {
  return {
    kind: l.kind,
    code: l.code,
    label: l.label,
    quantity: l.quantity == null ? null : Number(l.quantity),
    unit: l.unit,
    rate: l.rate == null ? null : Number(l.rate),
    amount: Number(l.amount),
    computedAmount: Number(l.computedAmount),
    overridden: l.overridden,
    overrideReason: l.overrideReason,
    taxable: l.taxable,
  };
}

/** A payslip's lines replaced whole, in order. */
async function writeLines(tx: Prisma.TransactionClient, payslipId: string, lines: PaidLine[]) {
  await tx.payslipLine.deleteMany({ where: { payslipId } });
  await tx.payslipLine.createMany({
    data: lines.map((l, i) => ({
      payslipId,
      kind: l.kind,
      code: l.code,
      label: l.label,
      quantity: l.quantity,
      unit: l.unit,
      rate: l.rate == null ? null : Math.round(l.rate * 10000) / 10000,
      amount: l.amount,
      computedAmount: l.computedAmount,
      overridden: l.overridden,
      overrideReason: l.overrideReason,
      taxable: l.taxable,
      sortOrder: i,
    })),
  });
}

/** The payslip's stored totals, from its settled lines. */
function totalsOf(t: { grossPay: number; taxableIncome: number; contributions: number; employerShare: number; withholdingTax: number; deductions: number; netPay: number }) {
  return {
    grossPay: t.grossPay,
    taxableIncome: t.taxableIncome,
    contributions: t.contributions,
    employerShare: t.employerShare,
    withholdingTax: t.withholdingTax,
    deductions: t.deductions,
    netPay: t.netPay,
  };
}

/**
 * Generates the payslips of the people included (all, or those named): the
 * records read again, the rules applied, the figures SNAPSHOTTED. A line HR
 * overrode keeps its amount; everything else is worked out afresh.
 */
payrollRoutes.post(
  '/runs/:id/generate',
  requireAny(...EDIT_KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await runForEdit(me, req.params.id);
    const body = parseBody(z.object({ employeeIds: z.array(z.string()).max(2000).optional() }), req.body ?? {});
    const rule = await cutoffRule();
    const c = cutoffOfRun(run, rule);
    const part = partOf(c);
    const slips = await prisma.payslip.findMany({
      where: { runId: run.id, included: true, ...(body.employeeIds?.length ? { employeeId: { in: body.employeeIds } } : {}) },
      include: { employee: { select: PERSON_SELECT }, lines: { where: { overridden: true } } },
    });
    const [hr, settings, facts] = await Promise.all([hrSettings(), payrollSettings(), loadFacts(c, slips.map((x) => x.employee))]);
    // The month's first cutoff, already run, for contributions on the second.
    const firstHalf = new Map<string, number>();
    if (part === 'SECOND') {
      const earlier = await prisma.payslip.findMany({
        where: {
          employeeId: { in: slips.map((x) => x.employeeId) },
          generatedAt: { not: null },
          included: true,
          run: { cutoffKey: c.key.replace(/-B$/, '-A'), status: { not: 'CANCELLED' } },
        },
        select: { employeeId: true, basicPay: true },
      });
      for (const e of earlier) firstHalf.set(e.employeeId, Number(e.basicPay));
    }
    const skipped: { name: string; why: string }[] = [];
    let generated = 0;
    const now = new Date();
    for (const slip of slips) {
      const e = slip.employee;
      const figures = computePayslip({
        basis: e.payBasis,
        dailyRate: e.dailyRate == null ? null : Number(e.dailyRate),
        monthlyRate: e.monthlyRate == null ? null : Number(e.monthlyRate),
        allowances: e.allowances.map((a) => ({ name: a.name, amount: Number(a.amount), taxable: a.taxable })),
        hoursPerDay: hr.hoursPerDay,
        settings,
        days: facts.get(e.id)?.days ?? [],
        part,
        firstHalfBasic: firstHalf.get(e.id) ?? null,
      });
      if (!figures) {
        skipped.push({ name: nameOf(e), why: PAYROLL_PROBLEMS.NO_RATE });
        continue;
      }
      // A computed line HR overrode keeps its amount; a line HR added by hand stays.
      const kept = new Map(slip.lines.filter((l) => !l.code.startsWith(MANUAL_PREFIX)).map((l) => [l.code, l]));
      const paid: PaidLine[] = figures.lines.map((l) => {
        const over = kept.get(l.code);
        return { ...l, computedAmount: l.amount, amount: over ? Number(over.amount) : l.amount, overridden: !!over, overrideReason: over?.overrideReason ?? null };
      });
      for (const l of slip.lines.filter((x) => x.code.startsWith(MANUAL_PREFIX))) paid.push(storedLine(l));
      const settled = settleLines(paid, taxTableOf(settings, part), figures);
      await prisma.$transaction(async (tx) => {
        await writeLines(tx, slip.id, settled.lines);
        await tx.payslip.update({
          where: { id: slip.id },
          data: {
            generatedAt: now,
            payBasis: figures.basis,
            dailyRate: Math.round(figures.dailyRate * 10000) / 10000,
            hourlyRate: Math.round(figures.hourlyRate * 10000) / 10000,
            monthlyRate: figures.monthlyRate,
            daysWorked: figures.daysWorked,
            paidLeaveDays: figures.paidLeaveDays,
            unpaidLeaveDays: figures.unpaidLeaveDays,
            absentDays: figures.absentDays,
            holidayDays: figures.holidayDays,
            restDaysWorked: figures.restDaysWorked,
            overtimeHours: figures.overtimeHours,
            lateMinutes: figures.lateMinutes,
            undertimeMinutes: figures.undertimeMinutes,
            basicPay: figures.basicPay,
            ...totalsOf(settled),
          },
        });
      });
      generated += 1;
    }
    await prisma.payrollRun.update({ where: { id: run.id }, data: { generatedAt: now } });
    // The trail says how many, never what anybody is paid.
    await audit(
      {
        entityType: DOC,
        entityId: run.id,
        action: 'EXECUTED',
        summary: `Generated ${generated} payslip${generated === 1 ? '' : 's'}${skipped.length ? `; ${skipped.length} left without one (no pay rate)` : ''}`,
      },
      req,
    );
    res.json({ generated, skipped });
  }),
);

/** One payslip, with its lines. */
payrollRoutes.get(
  '/runs/:id/payslips/:payslipId',
  requireAny(...KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await loadRun(me, req.params.id);
    const slip = await prisma.payslip.findFirst({
      where: { id: req.params.payslipId, runId: run.id },
      include: { employee: { select: PERSON_SELECT }, lines: { orderBy: { sortOrder: 'asc' } } },
    });
    if (!slip) throw notFound('Payslip not found');
    const c = cutoffOfRun(run, await cutoffRule());
    const e = slip.employee;
    const n = (v: Prisma.Decimal | null) => (v == null ? null : Number(v));
    res.json({
      id: slip.id,
      run: { id: run.id, number: run.number, status: run.status, cutoffLabel: c.label, periodStart: c.from, periodEnd: c.to },
      employee: { id: e.id, employeeNo: e.employeeNo, name: nameOf(e), position: e.position, team: e.industry, employmentType: e.employmentType },
      included: slip.included,
      excludeReason: slip.excludeReason,
      generatedAt: slip.generatedAt,
      payBasis: slip.payBasis,
      dailyRate: n(slip.dailyRate),
      hourlyRate: n(slip.hourlyRate),
      monthlyRate: n(slip.monthlyRate),
      daysWorked: Number(slip.daysWorked),
      paidLeaveDays: Number(slip.paidLeaveDays),
      unpaidLeaveDays: Number(slip.unpaidLeaveDays),
      absentDays: Number(slip.absentDays),
      holidayDays: Number(slip.holidayDays),
      restDaysWorked: Number(slip.restDaysWorked),
      overtimeHours: Number(slip.overtimeHours),
      lateMinutes: slip.lateMinutes,
      undertimeMinutes: slip.undertimeMinutes,
      basicPay: Number(slip.basicPay),
      grossPay: Number(slip.grossPay),
      taxableIncome: Number(slip.taxableIncome),
      contributions: Number(slip.contributions),
      employerShare: Number(slip.employerShare),
      withholdingTax: Number(slip.withholdingTax),
      deductions: Number(slip.deductions),
      netPay: Number(slip.netPay),
      canEdit: run.status === 'DRAFT' && slip.included && !!slip.generatedAt && mayEdit(me, M, S, run.createdById === me.id, run.createdById),
      lines: slip.lines.map((l) => ({
        id: l.id,
        kind: l.kind,
        code: l.code,
        label: l.label,
        quantity: n(l.quantity),
        unit: l.unit,
        rate: n(l.rate),
        amount: Number(l.amount),
        computedAmount: Number(l.computedAmount),
        overridden: l.overridden,
        overrideReason: l.overrideReason,
        taxable: l.taxable,
        manual: l.code.startsWith(MANUAL_PREFIX),
      })),
    });
  }),
);

// ══ Push 3: HR's overrides and hand-added lines, then the register ═════════

/** A generated payslip of a draft run HR may change, with its person. */
async function slipForEdit(me: ResolvedUser, runId: string, payslipId: string) {
  const run = await runForEdit(me, runId);
  const slip = await prisma.payslip.findFirst({
    where: { id: payslipId, runId: run.id },
    include: { employee: { select: { firstName: true, lastName: true, suffix: true } } },
  });
  if (!slip) throw notFound('Payslip not found');
  if (!slip.included) throw badRequest(`${nameOf(slip.employee)} is left out of this run`);
  if (!slip.generatedAt) throw badRequest('Generate the payslip first');
  return { run, slip };
}

/**
 * The payslip's lines settled again after a change — the tax worked out on
 * what is now paid (`settleLines`), the totals stored — in the change's
 * transaction.
 */
async function resettle(tx: Prisma.TransactionClient, run: { cutoffKey: string; periodStart: Date; periodEnd: Date }, payslipId: string) {
  const [settings, rule] = await Promise.all([payrollSettings(), cutoffRule()]);
  const lines = await tx.payslipLine.findMany({ where: { payslipId }, orderBy: { sortOrder: 'asc' } });
  const settled = settleLines(lines.map(storedLine), taxTableOf(settings, partOf(cutoffOfRun(run, rule))), {});
  await writeLines(tx, payslipId, settled.lines);
  await tx.payslip.update({ where: { id: payslipId }, data: totalsOf(settled) });
}

const reasonText = z.string().trim().min(3, 'Say why — the payslip keeps the reason').max(500);

/**
 * Overrides a line's amount, with the reason (kept on the line and on the
 * trail), or — `amount: null` — puts the rules' figure back. A regenerate
 * keeps an override. The trail names the line and the reason, never a figure.
 */
payrollRoutes.put(
  '/runs/:id/payslips/:payslipId/lines/:lineId',
  requireAny(...EDIT_KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { run, slip } = await slipForEdit(me, req.params.id, req.params.payslipId);
    const body = parseBody(
      z.object({ amount: z.number().min(-100_000_000).max(100_000_000).nullable(), reason: reasonText.optional().nullable() }),
      req.body ?? {},
    );
    const line = await prisma.payslipLine.findFirst({ where: { id: req.params.lineId, payslipId: slip.id } });
    if (!line) throw notFound('Line not found');
    if (line.code.startsWith(MANUAL_PREFIX)) throw badRequest('A line added by hand is removed, not overridden — remove it and add it again');
    if (body.amount != null) {
      if (!body.reason) throw badRequest('Say why — the payslip keeps the reason');
      if (line.kind !== 'EARNING' && body.amount < 0) throw badRequest('A deduction, contribution or tax is not below zero');
    }
    await prisma.$transaction(async (tx) => {
      await tx.payslipLine.update({
        where: { id: line.id },
        data:
          body.amount == null
            ? { amount: line.computedAmount, overridden: false, overrideReason: null }
            : { amount: Math.round(body.amount * 100) / 100, overridden: true, overrideReason: body.reason! },
      });
      await resettle(tx, run, slip.id);
    });
    await audit(
      {
        entityType: DOC,
        entityId: run.id,
        action: 'UPDATED',
        summary:
          body.amount == null
            ? `Put the rules' figure back on "${line.label}" of ${nameOf(slip.employee)}'s payslip`
            : `Overrode "${line.label}" on ${nameOf(slip.employee)}'s payslip — ${body.reason}`,
      },
      req,
    );
    res.json({ ok: true });
  }),
);

/** Adds a line by hand — an adjustment paid, or a deduction (a cash advance, a loan) — with its reason. */
payrollRoutes.post(
  '/runs/:id/payslips/:payslipId/lines',
  requireAny(...EDIT_KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { run, slip } = await slipForEdit(me, req.params.id, req.params.payslipId);
    const body = parseBody(
      z.object({
        kind: z.enum(['EARNING', 'DEDUCTION']),
        label: z.string().trim().min(2, 'Name the line').max(80),
        amount: z.number().min(-100_000_000).max(100_000_000).refine((v) => v !== 0, 'An amount of zero changes nothing'),
        taxable: z.boolean().default(false),
        reason: reasonText,
      }),
      req.body ?? {},
    );
    if (body.kind === 'DEDUCTION' && body.amount < 0) throw badRequest('A deduction is not below zero — add an adjustment paid instead');
    const count = await prisma.payslipLine.count({ where: { payslipId: slip.id, code: { startsWith: MANUAL_PREFIX } } });
    if (count >= 20) throw badRequest('Twenty lines added by hand is the most a payslip takes');
    await prisma.$transaction(async (tx) => {
      await tx.payslipLine.create({
        data: {
          payslipId: slip.id,
          kind: body.kind,
          code: `${MANUAL_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          label: body.label,
          amount: Math.round(body.amount * 100) / 100,
          computedAmount: 0,
          overridden: true,
          overrideReason: body.reason,
          taxable: body.kind === 'EARNING' && body.taxable,
          sortOrder: 9999,
        },
      });
      await resettle(tx, run, slip.id);
    });
    await audit({ entityType: DOC, entityId: run.id, action: 'UPDATED', summary: `Added "${body.label}" to ${nameOf(slip.employee)}'s payslip — ${body.reason}` }, req);
    res.status(201).json({ ok: true });
  }),
);

/** Removes a line added by hand. */
payrollRoutes.delete(
  '/runs/:id/payslips/:payslipId/lines/:lineId',
  requireAny(...EDIT_KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { run, slip } = await slipForEdit(me, req.params.id, req.params.payslipId);
    const line = await prisma.payslipLine.findFirst({ where: { id: req.params.lineId, payslipId: slip.id } });
    if (!line) throw notFound('Line not found');
    if (!line.code.startsWith(MANUAL_PREFIX)) throw badRequest('Only a line added by hand is removed — put the rules’ figure back instead');
    await prisma.$transaction(async (tx) => {
      await tx.payslipLine.delete({ where: { id: line.id } });
      await resettle(tx, run, slip.id);
    });
    await audit({ entityType: DOC, entityId: run.id, action: 'UPDATED', summary: `Removed "${line.label}" from ${nameOf(slip.employee)}'s payslip` }, req);
    res.status(204).end();
  }),
);

/**
 * The run's register: every generated payslip of the people included, a row
 * each, grouped by TEAM ("No team" last), each team's subtotal and the
 * run's total — the employer's share apart. `registerRow()` adds a payslip's
 * lines up by column, so a row's gross and net are its payslip's own.
 */
async function registerOf(runId: string) {
  const slips = await prisma.payslip.findMany({
    where: { runId, included: true, generatedAt: { not: null } },
    include: { employee: { select: PERSON_SELECT }, lines: { select: { kind: true, code: true, amount: true, overridden: true } } },
    orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
  });
  const groups = new Map<string, { team: { id: string; code: string; name: string } | null; rows: ReturnType<typeof rowOf>[] }>();
  function rowOf(x: (typeof slips)[number]) {
    return {
      payslipId: x.id,
      employeeNo: x.employee.employeeNo,
      name: nameOf(x.employee),
      position: x.employee.position,
      payBasis: x.payBasis,
      daysWorked: Number(x.daysWorked),
      overtimeHours: Number(x.overtimeHours),
      overridden: x.lines.some((l) => l.overridden),
      ...registerRow(x.lines.map((l) => ({ kind: l.kind, code: l.code, amount: Number(l.amount) }))),
    };
  }
  for (const x of slips) {
    const t = x.employee.industry;
    const k = t?.id ?? '';
    if (!groups.has(k)) groups.set(k, { team: t ?? null, rows: [] });
    groups.get(k)!.rows.push(rowOf(x));
  }
  const ordered = [...groups.values()].sort((a, b) => (a.team ? 0 : 1) - (b.team ? 0 : 1) || (a.team?.code ?? '').localeCompare(b.team?.code ?? ''));
  const out = ordered.map((g) => ({ team: g.team, rows: g.rows, total: addRegister(g.rows) }));
  return { columns: REGISTER_COLUMNS, groups: out, total: addRegister(out.map((g) => g.total)), people: slips.length };
}

payrollRoutes.get(
  '/runs/:id/register',
  requireAny(...KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await loadRun(me, req.params.id);
    const c = cutoffOfRun(run, await cutoffRule());
    const reg = await registerOf(run.id);
    // The Excel is written in the browser from this answer; asking for it is the export.
    if (req.query.export === 'xlsx') {
      await audit({ entityType: DOC, entityId: run.id, action: 'EXPORTED', summary: `Exported the payroll register of ${run.number} as Excel (${reg.people} payslips)` }, req);
    }
    res.json({ run: { id: run.id, number: run.number, status: run.status, cutoffLabel: c.label, periodStart: c.from, periodEnd: c.to }, ...reg });
  }),
);

payrollRoutes.get(
  '/runs/:id/register.pdf',
  requireAny(...KEYS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await loadRun(me, req.params.id);
    const c = cutoffOfRun(run, await cutoffRule());
    const reg = await registerOf(run.id);
    const money = REGISTER_COLUMNS.map((x) => x.key);
    const head = ['Employee', ...REGISTER_COLUMNS.map((x) => x.label)];
    const figure = (r: RegisterFigures) => money.map((k) => peso(r[k]));
    const rows: ({ heading: string } | (string | { title: string; body?: string })[])[] = [];
    for (const g of reg.groups) {
      rows.push({ heading: g.team ? `${g.team.code} — ${g.team.name}` : 'No team' });
      for (const r of g.rows) rows.push([{ title: r.name, body: [r.employeeNo, r.position].filter(Boolean).join(' · ') }, ...figure(r)]);
      rows.push([{ title: `Subtotal — ${g.team?.code ?? 'no team'} (${g.rows.length})` }, ...figure(g.total)]);
    }
    const pdf = await renderDocument({
      title: 'Payroll Register',
      documentNumber: run.number,
      date: new Date(),
      reference: `${c.label} · ${reg.people} payslip${reg.people === 1 ? '' : 's'} · ${statusLabel(run.status)}`,
      landscape: true,
      sections: [
        { kind: 'table', title: 'By team', head, rows, headingSpan: head.length },
        {
          kind: 'totals',
          rows: [
            { label: 'Gross pay', value: peso(reg.total.gross) },
            { label: 'Employee deductions', value: peso(reg.total.gross - reg.total.net) },
            { label: "Employer's share (SSS, PhilHealth, Pag-IBIG)", value: peso(reg.total.employer) },
            { label: 'Net pay', value: peso(reg.total.net), bold: true },
          ],
        },
      ],
      signatories: [{ role: 'Prepared by', name: run.createdBy?.name, at: run.generatedAt ?? run.createdAt }],
    });
    await audit({ entityType: DOC, entityId: run.id, action: 'EXPORTED', summary: `Printed the payroll register of ${run.number} (${reg.people} payslips)` }, req);
    sendListPdf(res, pdf, 'payroll-register.pdf');
  }),
);

/** A draft or cancelled run is deleted by whoever opened it, or the System Administrator. */
payrollRoutes.delete(
  '/runs/:id',
  requireAny('ghr.payroll_runs.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const run = await loadRun(me, req.params.id);
    assertMayDelete(me, run.createdById, `payroll run ${run.number}`);
    if (!['DRAFT', 'CANCELLED'].includes(run.status)) {
      throw badRequest(`${run.number} is ${statusLabel(run.status).toLowerCase()} — only a draft or cancelled run is deleted`);
    }
    await deleteOrRefuse(`payroll run ${run.number}`, () => prisma.payrollRun.delete({ where: { id: run.id } }));
    await audit({ entityType: DOC, entityId: run.id, action: 'DELETED', summary: `Deleted payroll run ${run.number} (${run.cutoffKey})` }, req);
    res.status(204).end();
  }),
);
