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
