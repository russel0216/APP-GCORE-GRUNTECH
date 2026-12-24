/**
 * PAYROLL — the rules (2026-12-03, the owner's call: "PAYROLL — remove the
 * Excel; filter checking of people and creating pay slip; summary; only the
 * HR Officer and HR Manager"). PURE — no Prisma — so the arithmetic is pinned
 * by verify-hr and a page may copy it. `docs/notes/P-payroll-2026-12-03.md`
 * is the plan.
 *
 * What HR typed by hand on the Attendance Excel (its OT RATE column) is what
 * these settings say: the hourly rate is the daily ÷ the hours of a day, a
 * monthly rate is ÷ 26 working days first, overtime ×1.25, a worked rest day
 * ×1.30, a special day +30%.
 *
 * The government tables are SEEDED from what G-CORE knows (SSS 2025, PhilHealth
 * 2025, Pag-IBIG 2024, the BIR TRAIN table from 2023) and are the HR Officer's
 * to check against the current circulars before the first run — every figure
 * is a setting, changed on G-HR › Payroll › Payroll Settings.
 */

export const PAYROLL_SETTINGS_KEY = 'hr.payroll';

export const PAY_BASES = ['DAILY', 'MONTHLY'] as const;
export type PayBasis = (typeof PAY_BASES)[number];

/** A bracket of a withholding table: on what is over `over`, `base` + `rate` × the excess. */
export interface TaxBracket {
  over: number;
  base: number;
  rate: number;
}

export interface PayrollSettings {
  /** The working days a monthly rate is divided by to give the daily (26: Mon–Sat). */
  workDaysPerMonth: number;
  /** SECOND: the month's whole contribution on the cutoff ending the month; SPLIT: half on each. */
  contributionsOn: 'SECOND' | 'SPLIT';
  /** Late and undertime minutes are taken off at the hourly rate. */
  deductLateUndertime: boolean;
  premiums: {
    /** Overtime on an ordinary day. */
    overtime: number;
    /** A rest day (Sunday) worked. */
    restDay: number;
    /** A special non-working day worked. */
    specialDay: number;
    /** A special day that falls on the rest day, worked. */
    specialRestDay: number;
    /** A regular holiday worked. */
    regularHoliday: number;
    /** A regular holiday that falls on the rest day, worked. */
    regularHolidayRestDay: number;
    /** Overtime on a rest day or holiday: the day's rate × this. */
    overtimeOnPremium: number;
    /** Night differential: this × the hourly rate, from nightStart to nightEnd. */
    nightDiff: number;
    nightStart: string;
    nightEnd: string;
    /** A regular holiday not worked is still paid (a daily-paid person's day). */
    unworkedRegularHolidayPaid: boolean;
  };
  sss: {
    employeeRate: number;
    employerRate: number;
    /** The monthly salary credit's floor, ceiling and step. */
    mscFloor: number;
    mscCeiling: number;
    mscStep: number;
    /** The employer's EC: `ecLow` under `ecThreshold` of salary credit, else `ecHigh`. */
    ecLow: number;
    ecHigh: number;
    ecThreshold: number;
  };
  philhealth: {
    rate: number;
    floor: number;
    ceiling: number;
    /** The employee's share of the premium (half). */
    employeeShare: number;
  };
  pagibig: {
    employeeRate: number;
    /** The employee's rate on a monthly compensation of `lowCeiling` or less. */
    employeeRateLow: number;
    lowCeiling: number;
    employerRate: number;
    /** Contributions are on the compensation up to this. */
    maxFundSalary: number;
  };
  tax: {
    semiMonthly: TaxBracket[];
    monthly: TaxBracket[];
  };
}

export const PAYROLL_DEFAULTS: PayrollSettings = {
  workDaysPerMonth: 26,
  contributionsOn: 'SECOND',
  deductLateUndertime: true,
  premiums: {
    overtime: 1.25,
    restDay: 1.3,
    specialDay: 1.3,
    specialRestDay: 1.5,
    regularHoliday: 2,
    regularHolidayRestDay: 2.6,
    overtimeOnPremium: 1.3,
    nightDiff: 0.1,
    nightStart: '22:00',
    nightEnd: '06:00',
    unworkedRegularHolidayPaid: true,
  },
  sss: {
    employeeRate: 0.05,
    employerRate: 0.1,
    mscFloor: 5000,
    mscCeiling: 35000,
    mscStep: 500,
    ecLow: 10,
    ecHigh: 30,
    ecThreshold: 15000,
  },
  philhealth: { rate: 0.05, floor: 10000, ceiling: 100000, employeeShare: 0.5 },
  pagibig: { employeeRate: 0.02, employeeRateLow: 0.01, lowCeiling: 1500, employerRate: 0.02, maxFundSalary: 10000 },
  tax: {
    semiMonthly: [
      { over: 0, base: 0, rate: 0 },
      { over: 10417, base: 0, rate: 0.15 },
      { over: 16667, base: 937.5, rate: 0.2 },
      { over: 33333, base: 4270.7, rate: 0.25 },
      { over: 83333, base: 16770.7, rate: 0.3 },
      { over: 333333, base: 91770.7, rate: 0.35 },
    ],
    monthly: [
      { over: 0, base: 0, rate: 0 },
      { over: 20833, base: 0, rate: 0.15 },
      { over: 33333, base: 1875, rate: 0.2 },
      { over: 66667, base: 8541.8, rate: 0.25 },
      { over: 166667, base: 33541.8, rate: 0.3 },
      { over: 666667, base: 183541.8, rate: 0.35 },
    ],
  },
};

/** Half away from zero, to the centavo. */
export const cents = (n: number): number => {
  const x = Math.round(Math.abs(n) * 100 + 1e-9) / 100;
  return n < 0 ? -x : x;
};

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function brackets(v: unknown, fallback: TaxBracket[]): TaxBracket[] {
  if (!Array.isArray(v) || !v.length) return fallback;
  const rows = v
    .filter((b): b is TaxBracket => !!b && typeof b === 'object')
    .map((b) => ({ over: num(b.over, 0), base: num(b.base, 0), rate: num(b.rate, 0) }))
    .sort((a, b) => a.over - b.over);
  return rows.length ? rows : fallback;
}

/**
 * What is stored, laid over the defaults key by key — an install saved before
 * a key existed reads the default for it, never undefined.
 */
export function mergePayrollSettings(stored: unknown): PayrollSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<keyof PayrollSettings, any>>;
  const d = PAYROLL_DEFAULTS;
  const p = s.premiums ?? {};
  const sss = s.sss ?? {};
  const ph = s.philhealth ?? {};
  const pi = s.pagibig ?? {};
  const tax = s.tax ?? {};
  return {
    workDaysPerMonth: num(s.workDaysPerMonth, d.workDaysPerMonth),
    contributionsOn: s.contributionsOn === 'SPLIT' ? 'SPLIT' : 'SECOND',
    deductLateUndertime: typeof s.deductLateUndertime === 'boolean' ? s.deductLateUndertime : d.deductLateUndertime,
    premiums: {
      overtime: num(p.overtime, d.premiums.overtime),
      restDay: num(p.restDay, d.premiums.restDay),
      specialDay: num(p.specialDay, d.premiums.specialDay),
      specialRestDay: num(p.specialRestDay, d.premiums.specialRestDay),
      regularHoliday: num(p.regularHoliday, d.premiums.regularHoliday),
      regularHolidayRestDay: num(p.regularHolidayRestDay, d.premiums.regularHolidayRestDay),
      overtimeOnPremium: num(p.overtimeOnPremium, d.premiums.overtimeOnPremium),
      nightDiff: num(p.nightDiff, d.premiums.nightDiff),
      nightStart: typeof p.nightStart === 'string' ? p.nightStart : d.premiums.nightStart,
      nightEnd: typeof p.nightEnd === 'string' ? p.nightEnd : d.premiums.nightEnd,
      unworkedRegularHolidayPaid:
        typeof p.unworkedRegularHolidayPaid === 'boolean' ? p.unworkedRegularHolidayPaid : d.premiums.unworkedRegularHolidayPaid,
    },
    sss: {
      employeeRate: num(sss.employeeRate, d.sss.employeeRate),
      employerRate: num(sss.employerRate, d.sss.employerRate),
      mscFloor: num(sss.mscFloor, d.sss.mscFloor),
      mscCeiling: num(sss.mscCeiling, d.sss.mscCeiling),
      mscStep: num(sss.mscStep, d.sss.mscStep),
      ecLow: num(sss.ecLow, d.sss.ecLow),
      ecHigh: num(sss.ecHigh, d.sss.ecHigh),
      ecThreshold: num(sss.ecThreshold, d.sss.ecThreshold),
    },
    philhealth: {
      rate: num(ph.rate, d.philhealth.rate),
      floor: num(ph.floor, d.philhealth.floor),
      ceiling: num(ph.ceiling, d.philhealth.ceiling),
      employeeShare: num(ph.employeeShare, d.philhealth.employeeShare),
    },
    pagibig: {
      employeeRate: num(pi.employeeRate, d.pagibig.employeeRate),
      employeeRateLow: num(pi.employeeRateLow, d.pagibig.employeeRateLow),
      lowCeiling: num(pi.lowCeiling, d.pagibig.lowCeiling),
      employerRate: num(pi.employerRate, d.pagibig.employerRate),
      maxFundSalary: num(pi.maxFundSalary, d.pagibig.maxFundSalary),
    },
    tax: {
      semiMonthly: brackets(tax.semiMonthly, d.tax.semiMonthly),
      monthly: brackets(tax.monthly, d.tax.monthly),
    },
  };
}

/** The daily rate a person is paid at: the daily rate, else the monthly ÷ the working days. */
export function dailyRateOf(
  basis: PayBasis | null | undefined,
  daily: number | null | undefined,
  monthly: number | null | undefined,
  s: Pick<PayrollSettings, 'workDaysPerMonth'>,
): number | null {
  if (basis === 'MONTHLY' && monthly != null && monthly > 0) return monthly / s.workDaysPerMonth;
  if (daily != null && daily > 0) return daily;
  if (monthly != null && monthly > 0) return monthly / s.workDaysPerMonth;
  return null;
}

/** The hourly rate: the daily ÷ the hours of a day (HR Settings), unrounded. */
export const hourlyRateOf = (daily: number, hoursPerDay: number): number => daily / hoursPerDay;

export interface Share {
  employee: number;
  employer: number;
}

/**
 * SSS on a MONTH's compensation: the salary credit is the compensation to the
 * nearest step (a ₱5,250–5,749.99 pay is a ₱5,500 credit), held between the
 * floor and the ceiling; the employee pays their rate of it, the employer
 * theirs plus the EC.
 */
export function sssShare(monthlyComp: number, s: PayrollSettings['sss']): Share & { msc: number; ec: number } {
  if (!(monthlyComp > 0)) return { employee: 0, employer: 0, msc: 0, ec: 0 };
  const stepped = Math.floor((monthlyComp + s.mscStep / 2) / s.mscStep) * s.mscStep;
  const msc = Math.min(s.mscCeiling, Math.max(s.mscFloor, stepped));
  const ec = msc < s.ecThreshold ? s.ecLow : s.ecHigh;
  return { employee: cents(msc * s.employeeRate), employer: cents(msc * s.employerRate + ec), msc, ec };
}

/** PhilHealth on a month's basic pay: the rate of it held between floor and ceiling, split. */
export function philhealthShare(monthlyBasic: number, s: PayrollSettings['philhealth']): Share {
  if (!(monthlyBasic > 0)) return { employee: 0, employer: 0 };
  const base = Math.min(s.ceiling, Math.max(s.floor, monthlyBasic));
  const premium = cents(base * s.rate);
  const employee = cents(premium * s.employeeShare);
  return { employee, employer: cents(premium - employee) };
}

/** Pag-IBIG on a month's compensation, up to the fund salary's cap. */
export function pagibigShare(monthlyComp: number, s: PayrollSettings['pagibig']): Share {
  if (!(monthlyComp > 0)) return { employee: 0, employer: 0 };
  const base = Math.min(monthlyComp, s.maxFundSalary);
  const rate = monthlyComp <= s.lowCeiling ? s.employeeRateLow : s.employeeRate;
  return { employee: cents(base * rate), employer: cents(base * s.employerRate) };
}

/** Withholding tax on a period's taxable pay, by the table for that period. */
export function withholdingTax(taxable: number, table: TaxBracket[]): number {
  if (!(taxable > 0)) return 0;
  let bracket = table[0];
  for (const b of table) if (taxable > b.over) bracket = b;
  if (!bracket) return 0;
  return cents(bracket.base + (taxable - bracket.over) * bracket.rate);
}

/**
 * What is wrong with a settings object before it is saved, in words — the
 * route refuses one that would compute nonsense.
 */
export function payrollSettingsProblem(s: PayrollSettings): string | null {
  if (s.workDaysPerMonth < 1 || s.workDaysPerMonth > 31) return 'Working days a month must be between 1 and 31';
  if (s.sss.mscFloor > s.sss.mscCeiling) return 'SSS: the salary credit floor is above its ceiling';
  if (s.sss.mscStep <= 0) return 'SSS: the salary credit step must be more than zero';
  if (s.philhealth.floor > s.philhealth.ceiling) return 'PhilHealth: the floor is above the ceiling';
  if (s.philhealth.employeeShare < 0 || s.philhealth.employeeShare > 1) return 'PhilHealth: the employee share is a fraction between 0 and 1';
  for (const [name, table] of [['semi-monthly', s.tax.semiMonthly], ['monthly', s.tax.monthly]] as const) {
    if (!table.length || table[0].over !== 0) return `The ${name} tax table must start at 0`;
    for (let i = 1; i < table.length; i += 1) {
      if (table[i].over <= table[i - 1].over) return `The ${name} tax table's brackets must rise`;
    }
  }
  if (!/^\d{2}:\d{2}$/.test(s.premiums.nightStart) || !/^\d{2}:\d{2}$/.test(s.premiums.nightEnd)) {
    return 'Night differential times are HH:MM';
  }
  return null;
}

// ── The payslip (push 2) ─────────────────────────────────────────────────────

/**
 * What a calendar day is, for pay: an ordinary day, the rest day (Sunday), a
 * holiday on either, or — on a Monday-to-Friday week — the DAY OFF
 * (Saturday, push 3): no absence, no basic pay, its filed hours overtime.
 */
export type PayDayKind = 'WORKDAY' | 'DAY_OFF' | 'REST' | 'SPECIAL' | 'SPECIAL_REST' | 'REGULAR' | 'REGULAR_REST';

/** A holiday on the day off reads as a holiday on a workday. */
export function payDayKind(isRestDay: boolean, holiday: 'REGULAR' | 'SPECIAL' | null, isDayOff = false): PayDayKind {
  if (holiday === 'REGULAR') return isRestDay ? 'REGULAR_REST' : 'REGULAR';
  if (holiday === 'SPECIAL') return isRestDay ? 'SPECIAL_REST' : 'SPECIAL';
  if (isRestDay) return 'REST';
  return isDayOff ? 'DAY_OFF' : 'WORKDAY';
}

export const WORK_WEEKS = ['MON_SAT', 'MON_FRI'] as const;
export type WorkWeek = (typeof WORK_WEEKS)[number];

/** The day's kind for a person's work week: Sunday is the rest day, Saturday a day off on Monday to Friday. */
export function payDayKindOn(date: string, holiday: 'REGULAR' | 'SPECIAL' | null, week: WorkWeek | null | undefined): PayDayKind {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return payDayKind(dow === 0, holiday, dow === 6 && week === 'MON_FRI');
}

/** One day of a person's cutoff, as the records say it. */
export interface PayDay {
  date: string;
  kind: PayDayKind;
  /** Hired by then and not yet separated. */
  employed: boolean;
  /** The day has come (a day still to come is never an absence). */
  past: boolean;
  /** Minutes worked, net of breaks (the attendance row's figure). */
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  /** Minutes worked inside the night differential's hours. */
  nightMinutes: number;
  /** An approved leave on the day, paid or not. */
  leave: 'PAID' | 'UNPAID' | null;
  /** Approved overtime filed for the day (actual hours). */
  overtimeHours: number;
}

export interface PayAllowance {
  name: string;
  amount: number;
  taxable: boolean;
}

/** Which part of the month the cutoff is: the first half, the second, or the whole month. */
export type CutoffPart = 'FIRST' | 'SECOND' | 'MONTH';

export interface PayslipInput {
  basis: PayBasis | null;
  dailyRate: number | null;
  monthlyRate: number | null;
  allowances: PayAllowance[];
  hoursPerDay: number;
  settings: PayrollSettings;
  days: PayDay[];
  part: CutoffPart;
  /**
   * The basic pay of the month's FIRST cutoff already run for this person
   * (contributions on the second cutoff read the whole month); null when none.
   */
  firstHalfBasic: number | null;
}

export interface PayLine {
  kind: 'EARNING' | 'DEDUCTION' | 'CONTRIBUTION' | 'TAX' | 'EMPLOYER';
  code: string;
  label: string;
  quantity: number | null;
  unit: string | null;
  rate: number | null;
  amount: number;
  taxable: boolean;
}

export interface PayslipFigures {
  basis: PayBasis;
  dailyRate: number;
  hourlyRate: number;
  monthlyRate: number | null;
  daysWorked: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  holidayDays: number;
  restDaysWorked: number;
  /** Saturdays worked on a Monday-to-Friday week. */
  dayOffDaysWorked: number;
  overtimeHours: number;
  lateMinutes: number;
  undertimeMinutes: number;
  basicPay: number;
  grossPay: number;
  taxableIncome: number;
  contributions: number;
  employerShare: number;
  withholdingTax: number;
  deductions: number;
  netPay: number;
  lines: PayLine[];
}

const KIND_ORDER: Record<PayLine['kind'], number> = { EARNING: 0, DEDUCTION: 1, CONTRIBUTION: 2, TAX: 3, EMPLOYER: 4 };

/** The day's rate on a premium day (1 on an ordinary day). */
export function dayRateOf(kind: PayDayKind, p: PayrollSettings['premiums']): number {
  switch (kind) {
    case 'REST':
      return p.restDay;
    case 'SPECIAL':
      return p.specialDay;
    case 'SPECIAL_REST':
      return p.specialRestDay;
    case 'REGULAR':
      return p.regularHoliday;
    case 'REGULAR_REST':
      return p.regularHolidayRestDay;
    default:
      return 1;
  }
}

const PREMIUM_LABEL: Record<Exclude<PayDayKind, 'WORKDAY' | 'DAY_OFF'>, string> = {
  REST: 'Rest day worked',
  SPECIAL: 'Special day worked — premium',
  SPECIAL_REST: 'Special day on the rest day, worked',
  REGULAR: 'Regular holiday worked — premium',
  REGULAR_REST: 'Regular holiday on the rest day, worked',
};

/**
 * Minutes of [timeIn, timeOut] that fall in the night window (Manila clock,
 * 'HH:MM' to 'HH:MM', running past midnight when the end is earlier).
 */
export function nightMinutesOf(timeIn: Date, timeOut: Date, start: string, end: string): number {
  if (!(timeOut > timeIn)) return 0;
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const offset = 8 * 60; // Manila, no daylight saving
  const a = Math.floor(timeIn.getTime() / 60000) + offset;
  const b = Math.floor(timeOut.getTime() / 60000) + offset;
  const s = toMin(start);
  const e = toMin(end);
  let total = 0;
  for (let day = Math.floor(a / 1440) - 1; day <= Math.floor(b / 1440); day += 1) {
    const ws = day * 1440 + s;
    const we = e > s ? day * 1440 + e : (day + 1) * 1440 + e;
    total += Math.max(0, Math.min(b, we) - Math.max(a, ws));
  }
  return total;
}

/**
 * One person's payslip for a cutoff, from the records — the rules HR used to
 * type by hand. Null when no rate is on file (the checking says so).
 *
 * - Daily-paid: each day worked, each paid leave day and (setting) each
 *   regular holiday not worked is a day's pay. Monthly-paid: half the month
 *   each semi-monthly cutoff, less unpaid leave and absences at the daily rate.
 * - A rest day or holiday worked is paid on top at its premium; overtime is
 *   APPROVED filings only (hourly × 125%, or × the day's rate × 130%).
 * - Late and undertime come off at the hourly rate (setting).
 * - Contributions: the month's share on the second cutoff (or half on each);
 *   the employer's share is listed, never deducted. Tax is the period's table
 *   on taxable pay less the employee's contributions.
 */
export function computePayslip(input: PayslipInput): PayslipFigures | null {
  const { settings: s, hoursPerDay } = input;
  const daily = dailyRateOf(input.basis, input.dailyRate, input.monthlyRate, s);
  if (daily == null) return null;
  const basis: PayBasis = input.basis ?? (input.monthlyRate && !input.dailyRate ? 'MONTHLY' : 'DAILY');
  const monthly = basis === 'MONTHLY' ? input.monthlyRate ?? daily * s.workDaysPerMonth : null;
  const hourly = hourlyRateOf(daily, hoursPerDay);
  const p = s.premiums;
  const dayMinutes = hoursPerDay * 60;

  let daysWorked = 0;
  let paidLeave = 0;
  let unpaidLeave = 0;
  let absent = 0;
  let holidayUnworked = 0;
  let restWorked = 0;
  let late = 0;
  let undertime = 0;
  let night = 0;
  let otOrdinaryHours = 0;
  let otDayOffHours = 0;
  let dayOffWorked = 0;
  const otPremium = new Map<number, number>(); // factor → hours
  const premiumHours = new Map<Exclude<PayDayKind, 'WORKDAY' | 'DAY_OFF'>, number>();

  for (const d of input.days) {
    if (!d.employed) continue;
    const worked = d.workedMinutes > 0;
    const regMinutes = Math.min(d.workedMinutes, dayMinutes);
    const ordinaryDay = d.kind === 'WORKDAY' || d.kind === 'SPECIAL' || d.kind === 'REGULAR';
    if (worked && d.kind === 'DAY_OFF') {
      // Outside the week: no basic, no premium, no late — its filed hours are overtime.
      dayOffWorked += 1;
      night += d.nightMinutes;
    } else if (worked) {
      if (ordinaryDay) daysWorked += 1;
      else restWorked += 1;
      if (d.kind !== 'WORKDAY' && d.kind !== 'DAY_OFF') premiumHours.set(d.kind, (premiumHours.get(d.kind) ?? 0) + regMinutes / 60);
      if (ordinaryDay && s.deductLateUndertime) {
        late += d.lateMinutes;
        undertime += d.undertimeMinutes;
      }
      night += d.nightMinutes;
    } else if (d.leave && ordinaryDay) {
      if (d.leave === 'PAID') paidLeave += 1;
      else unpaidLeave += 1;
    } else if (d.kind === 'REGULAR' || d.kind === 'REGULAR_REST') {
      if (p.unworkedRegularHolidayPaid) holidayUnworked += 1;
    } else if (d.kind === 'WORKDAY' && d.past) {
      absent += 1;
    }
    if (d.overtimeHours > 0) {
      if (d.kind === 'WORKDAY') otOrdinaryHours += d.overtimeHours;
      else if (d.kind === 'DAY_OFF') otDayOffHours += d.overtimeHours;
      else {
        const f = dayRateOf(d.kind, p) * p.overtimeOnPremium;
        otPremium.set(f, (otPremium.get(f) ?? 0) + d.overtimeHours);
      }
    }
  }

  const lines: PayLine[] = [];
  const earn = (code: string, label: string, quantity: number | null, unit: string | null, rate: number | null, amount: number, taxable = true) => {
    const a = cents(amount);
    if (a !== 0) lines.push({ kind: 'EARNING', code, label, quantity, unit, rate, amount: a, taxable });
  };

  // Basic pay.
  let basic: number;
  if (basis === 'MONTHLY') {
    const share = input.part === 'MONTH' ? monthly! : monthly! / 2;
    earn('BASIC', input.part === 'MONTH' ? 'Basic pay — the month' : 'Basic pay — half the month', null, null, null, share);
    earn('UNPAID_LEAVE', 'Unpaid leave', unpaidLeave, 'day', daily, -unpaidLeave * daily);
    earn('ABSENCES', 'Absences', absent, 'day', daily, -absent * daily);
    basic = cents(share) - cents(unpaidLeave * daily) - cents(absent * daily);
  } else {
    earn('BASIC', 'Basic pay — days worked', daysWorked, 'day', daily, daysWorked * daily);
    earn('PAID_LEAVE', 'Paid leave', paidLeave, 'day', daily, paidLeave * daily);
    earn('HOLIDAY_PAY', 'Regular holiday pay (not worked)', holidayUnworked, 'day', daily, holidayUnworked * daily);
    basic = cents(daysWorked * daily) + cents(paidLeave * daily) + cents(holidayUnworked * daily);
  }

  // Premiums: a rest day is paid whole at its rate; a holiday on a workday adds its premium over the day already counted.
  for (const kind of ['REST', 'SPECIAL', 'REGULAR', 'SPECIAL_REST', 'REGULAR_REST'] as const) {
    const hours = premiumHours.get(kind) ?? 0;
    if (!hours) continue;
    const whole = kind === 'REST' || kind === 'SPECIAL_REST' || kind === 'REGULAR_REST';
    const factor = whole ? dayRateOf(kind, p) : dayRateOf(kind, p) - 1;
    earn(`PREMIUM_${kind}`, PREMIUM_LABEL[kind], cents(hours), 'hour', hourly * factor, hours * hourly * factor);
  }
  earn('OT', 'Overtime', cents(otOrdinaryHours), 'hour', hourly * p.overtime, otOrdinaryHours * hourly * p.overtime);
  earn('OT_DAY_OFF', 'Overtime on the day off (Saturday)', cents(otDayOffHours), 'hour', hourly * p.overtime, otDayOffHours * hourly * p.overtime);
  for (const [f, hours] of [...otPremium.entries()].sort((a, b) => a[0] - b[0])) {
    earn(`OT_${Math.round(f * 1000)}`, `Overtime on a rest day or holiday (${Math.round(f * 1000) / 10}%)`, cents(hours), 'hour', hourly * f, hours * hourly * f);
  }
  earn('NIGHT_DIFF', 'Night differential', cents(night / 60), 'hour', hourly * p.nightDiff, (night / 60) * hourly * p.nightDiff);
  if (late) earn('LATE', 'Late', late, 'min', hourly / 60, -(late / 60) * hourly);
  if (undertime) earn('UNDERTIME', 'Undertime', undertime, 'min', hourly / 60, -(undertime / 60) * hourly);
  input.allowances.forEach((a, i) => earn(`ALLOW_${i + 1}`, a.name, null, null, null, a.amount, a.taxable));


  // Contributions on the month's compensation.
  const monthComp =
    basis === 'MONTHLY'
      ? monthly!
      : input.part === 'MONTH'
        ? basic
        : input.part === 'SECOND' && input.firstHalfBasic != null
          ? input.firstHalfBasic + basic
          : basic * 2;
  const portion = input.part === 'MONTH' ? 1 : s.contributionsOn === 'SPLIT' ? 0.5 : input.part === 'SECOND' ? 1 : 0;
  let employee = 0;
  let employer = 0;
  if (portion > 0) {
    const shares: [string, string, Share][] = [
      ['SSS', 'SSS', sssShare(monthComp, s.sss)],
      ['PHILHEALTH', 'PhilHealth', philhealthShare(monthComp, s.philhealth)],
      ['PAGIBIG', 'Pag-IBIG', pagibigShare(monthComp, s.pagibig)],
    ];
    for (const [code, label, share] of shares) {
      const ee = cents(share.employee * portion);
      const er = cents(share.employer * portion);
      if (ee) lines.push({ kind: 'CONTRIBUTION', code, label, quantity: null, unit: null, rate: null, amount: ee, taxable: false });
      if (er) lines.push({ kind: 'EMPLOYER', code: `${code}_ER`, label: `${label} — employer`, quantity: null, unit: null, rate: null, amount: er, taxable: false });
      employee += ee;
      employer += er;
    }
  }
  employee = cents(employee);
  employer = cents(employer);

  const taxableEarnings = lines.filter((l) => l.kind === 'EARNING' && l.taxable).reduce((t, l) => t + l.amount, 0);
  const taxable = Math.max(0, cents(taxableEarnings - employee));
  const tax = withholdingTax(taxable, input.part === 'MONTH' ? s.tax.monthly : s.tax.semiMonthly);
  if (tax) lines.push({ kind: 'TAX', code: 'TAX', label: 'Withholding tax', quantity: null, unit: null, rate: null, amount: tax, taxable: false });

  lines.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  return summarisePayslip(lines, {
    basis,
    dailyRate: daily,
    hourlyRate: hourly,
    monthlyRate: monthly,
    daysWorked,
    paidLeaveDays: paidLeave,
    unpaidLeaveDays: unpaidLeave,
    absentDays: absent,
    holidayDays: holidayUnworked,
    restDaysWorked: restWorked,
    overtimeHours: cents(otOrdinaryHours + otDayOffHours + [...otPremium.values()].reduce((t, h) => t + h, 0)),
    dayOffDaysWorked: dayOffWorked,
    lateMinutes: late,
    undertimeMinutes: undertime,
    basicPay: cents(basic),
  });
}

/** The totals of a payslip, from its lines — the one rule, also after an override. */
export function summarisePayslip<T extends object>(
  lines: PayLine[],
  facts: T,
): T & { lines: PayLine[]; grossPay: number; taxableIncome: number; contributions: number; employerShare: number; withholdingTax: number; deductions: number; netPay: number } {
  const sum = (k: PayLine['kind']) => cents(lines.filter((l) => l.kind === k).reduce((t, l) => t + l.amount, 0));
  const gross = sum('EARNING');
  const contributions = sum('CONTRIBUTION');
  const tax = sum('TAX');
  const other = sum('DEDUCTION');
  const taxableEarnings = lines.filter((l) => l.kind === 'EARNING' && l.taxable).reduce((t, l) => t + l.amount, 0);
  const deductions = cents(contributions + tax + other);
  return {
    ...facts,
    lines,
    grossPay: gross,
    taxableIncome: Math.max(0, cents(taxableEarnings - contributions)),
    contributions,
    employerShare: sum('EMPLOYER'),
    withholdingTax: tax,
    deductions,
    netPay: cents(gross - deductions),
  };
}

// ── HR's overrides (push 3) ──────────────────────────────────────────────────

/** A line as it is PAID: what the rules gave, and HR's override with its reason. */
export interface PaidLine extends PayLine {
  computedAmount: number;
  overridden: boolean;
  overrideReason: string | null;
  /** The cash advance a deduction repays, recorded as its repayment at release. */
  cashAdvanceId?: string | null;
}

/** An adjustment HR adds by hand (a refund, a cash advance deduction …): its code starts so. */
export const MANUAL_PREFIX = 'ADJ_';

/**
 * The lines after HR's overrides, settled: the withholding tax is worked out
 * again on the taxable pay that is now PAID (unless HR overrode the tax line
 * itself — then its rule figure is refreshed beside it), and the totals read
 * off the lines. Contributions stay as the rules gave them: they read the
 * month's basic, not this payslip's adjustments.
 */
export function settleLines<T extends object>(
  lines: PaidLine[],
  taxTable: TaxBracket[],
  facts: T,
): ReturnType<typeof summarisePayslip<T>> & { lines: PaidLine[] } {
  const contributions = cents(lines.filter((l) => l.kind === 'CONTRIBUTION').reduce((t, l) => t + l.amount, 0));
  const taxableEarnings = lines.filter((l) => l.kind === 'EARNING' && l.taxable).reduce((t, l) => t + l.amount, 0);
  const tax = withholdingTax(Math.max(0, cents(taxableEarnings - contributions)), taxTable);
  let out = lines.map((l) => ({ ...l }));
  const at = out.findIndex((l) => l.kind === 'TAX' && l.code === 'TAX');
  if (at >= 0) {
    const t = out[at];
    if (t.overridden) t.computedAmount = tax;
    else if (tax) t.amount = t.computedAmount = tax;
    else out = out.filter((_, i) => i !== at);
  } else if (tax) {
    out.push({ kind: 'TAX', code: 'TAX', label: 'Withholding tax', quantity: null, unit: null, rate: null, amount: tax, taxable: false, computedAmount: tax, overridden: false, overrideReason: null });
  }
  out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  return summarisePayslip(out, facts) as ReturnType<typeof summarisePayslip<T>> & { lines: PaidLine[] };
}

// ── The register (push 3) ────────────────────────────────────────────────────

/** The register's money columns, in order — what a payslip's lines add up to. */
export const REGISTER_COLUMNS = [
  { key: 'basic', label: 'Basic pay' },
  { key: 'lateUndertime', label: 'Late & undertime' },
  { key: 'overtime', label: 'Overtime & premiums' },
  { key: 'allowances', label: 'Allowances' },
  { key: 'adjustments', label: 'Adjustments' },
  { key: 'gross', label: 'Gross pay' },
  { key: 'sss', label: 'SSS' },
  { key: 'philhealth', label: 'PhilHealth' },
  { key: 'pagibig', label: 'Pag-IBIG' },
  { key: 'tax', label: 'Withholding tax' },
  { key: 'otherDeductions', label: 'Other deductions' },
  { key: 'net', label: 'Net pay' },
  { key: 'employer', label: 'Employer share' },
] as const;
export type RegisterKey = (typeof REGISTER_COLUMNS)[number]['key'];
export type RegisterFigures = Record<RegisterKey, number>;

const BASIC_CODES = new Set(['BASIC', 'PAID_LEAVE', 'HOLIDAY_PAY', 'UNPAID_LEAVE', 'ABSENCES']);

/** Which register column a line counts in. */
export function registerColumn(l: Pick<PayLine, 'kind' | 'code'>): RegisterKey {
  switch (l.kind) {
    case 'EARNING':
      if (BASIC_CODES.has(l.code)) return 'basic';
      if (l.code === 'LATE' || l.code === 'UNDERTIME') return 'lateUndertime';
      if (l.code.startsWith('OT') || l.code.startsWith('PREMIUM_') || l.code === 'NIGHT_DIFF') return 'overtime';
      if (l.code.startsWith('ALLOW_')) return 'allowances';
      return 'adjustments';
    case 'CONTRIBUTION':
      return l.code === 'SSS' ? 'sss' : l.code === 'PHILHEALTH' ? 'philhealth' : l.code === 'PAGIBIG' ? 'pagibig' : 'otherDeductions';
    case 'TAX':
      return 'tax';
    case 'EMPLOYER':
      return 'employer';
    default:
      return 'otherDeductions';
  }
}

export const emptyRegister = (): RegisterFigures =>
  Object.fromEntries(REGISTER_COLUMNS.map((c) => [c.key, 0])) as RegisterFigures;

/**
 * One payslip as a register row: its lines added up by column — gross the
 * earnings, net gross less the employee's deductions, the employer's share
 * apart. A row's gross and net are its payslip's own, to the centavo.
 */
export function registerRow(lines: Pick<PayLine, 'kind' | 'code' | 'amount'>[]): RegisterFigures {
  const r = emptyRegister();
  for (const l of lines) r[registerColumn(l)] += l.amount;
  r.gross = r.basic + r.lateUndertime + r.overtime + r.allowances + r.adjustments;
  r.net = r.gross - r.sss - r.philhealth - r.pagibig - r.tax - r.otherDeductions;
  for (const c of REGISTER_COLUMNS) r[c.key] = cents(r[c.key]);
  return r;
}

/** Rows added up, column by column. */
export function addRegister(rows: RegisterFigures[]): RegisterFigures {
  const t = emptyRegister();
  for (const r of rows) for (const c of REGISTER_COLUMNS) t[c.key] += r[c.key];
  for (const c of REGISTER_COLUMNS) t[c.key] = cents(t[c.key]);
  return t;
}
