/**
 * THE WEB COPY of `api/src/shared/commission.ts` — pinned equal by verify-finance.
 *
 * COMMISSION ARITHMETIC (2026-10-16, the owner's "Commission Request System").
 * Pure, exact in centavos (BigInt), every rounding half away from zero.
 * `web/src/lib/commission.ts` is a COPY for the editor's live figures, pinned
 * equal by verify-finance — change both.
 *
 *   net of VAT        = total − VAT
 *   actual margin     = collected − VAT − total cost      (the owner's banner)
 *   gross commission  = max(0, margin) × rate
 *   a share           = gross × share %   (the remainder on the largest share,
 *                                          so the shares add up to the gross)
 *   tax               = share × tax %     (10% by default)
 *   net               = share − tax − cash advance deduction
 */

export interface CommissionShareInput {
  /** A fraction: 0.6 = 60%. */
  sharePct: number;
  /** A fraction: 0.1 = 10%. */
  taxPct: number;
  /** Pesos, repaying the beneficiary's cash advance. */
  caDeduction: number;
}

export interface CommissionInput {
  totalAmount: number;
  vatAmount: number;
  totalCost: number;
  collectedAmount: number;
  /** A fraction: 0.1 = 10%. */
  ratePct: number;
  shares: CommissionShareInput[];
}

export interface CommissionFigures {
  netOfVat: number;
  margin: number;
  grossCommission: number;
  shares: { share: number; tax: number; caDeduction: number; net: number }[];
  totalShare: number;
  totalTax: number;
  totalCa: number;
  totalNet: number;
  /** The shares' percentages add up to 100% (to the millionth). */
  sharesComplete: boolean;
}

const MICRO = 1_000_000n;

/** Pesos to whole centavos, half away from zero. */
export function toCents(v: number): bigint {
  const n = Math.round(Math.abs(v) * 100 + 1e-7);
  return BigInt(v < 0 ? -n : n);
}
const toMicro = (f: number): bigint => {
  const n = Math.round(Math.abs(f) * 1e6);
  return BigInt(f < 0 ? -n : n);
};
const pesos = (c: bigint) => Number(c) / 100;

/** cents × fraction (in millionths), half away from zero. */
function mulRate(cents: bigint, micro: bigint): bigint {
  const p = cents * micro;
  const neg = p < 0n;
  const a = neg ? -p : p;
  const q = (a + MICRO / 2n) / MICRO;
  return neg ? -q : q;
}

export function commissionFigures(input: CommissionInput): CommissionFigures {
  const total = toCents(input.totalAmount);
  const vat = toCents(input.vatAmount);
  const cost = toCents(input.totalCost);
  const collected = toCents(input.collectedAmount);
  const net = total - vat;
  const margin = collected - vat - cost;
  const gross = margin > 0n ? mulRate(margin, toMicro(input.ratePct)) : 0n;

  const micros = input.shares.map((s) => toMicro(s.sharePct));
  const sumMicro = micros.reduce((a, b) => a + b, 0n);
  const raw = micros.map((m) => mulRate(gross, m));
  // The remainder goes on the largest share, so the shares add up to the gross.
  if (raw.length && sumMicro === MICRO) {
    const diff = gross - raw.reduce((a, b) => a + b, 0n);
    let big = 0;
    for (let i = 1; i < raw.length; i++) if (raw[i] > raw[big]) big = i;
    raw[big] += diff;
  }
  const shares = input.shares.map((s, i) => {
    const share = raw[i];
    const tax = mulRate(share, toMicro(s.taxPct));
    const ca = toCents(s.caDeduction);
    return { share: pesos(share), tax: pesos(tax), caDeduction: pesos(ca), net: pesos(share - tax - ca) };
  });
  const sum = (k: 'share' | 'tax' | 'caDeduction' | 'net') => pesos(shares.reduce((a, s) => a + toCents(s[k]), 0n));
  return {
    netOfVat: pesos(net),
    margin: pesos(margin),
    grossCommission: pesos(gross),
    shares,
    totalShare: sum('share'),
    totalTax: sum('tax'),
    totalCa: sum('caDeduction'),
    totalNet: sum('net'),
    sharesComplete: sumMicro === MICRO,
  };
}

// ── The service and project teams (2026-12-23, the owner's rate list) ────────

/**
 * A job order's commission: each role's fixed rate of 70% OF THE JOB ORDER'S
 * COST. A rate belongs to the ROLE — each team's list adds up to 5% — so two
 * people in one role share its rate equally, to the centavo. A person may be
 * given a CUSTOM rate instead (the owner's call: "sometimes they want it
 * customized"): the others in the role then share what it leaves of the
 * role's rate, and never less than nothing.
 */
export const JOB_COMMISSION_POOL = 0.7;

export const JOB_ROLE_RATES = {
  PROJECT_ENGINEER: { label: 'Project Engineer', rate: 0.02, team: 'PROJECT' },
  PROJECT_LEAD: { label: 'Project Lead', rate: 0.01, team: 'PROJECT' },
  PROJECT_SUPPORT: { label: 'Project Support', rate: 0.02, team: 'PROJECT' },
  SERVICE_ENGINEER: { label: 'Service Engineer', rate: 0.03, team: 'SERVICE' },
  SERVICE_LEAD: { label: 'Service Lead', rate: 0.01, team: 'SERVICE' },
  SERVICE_SUPPORT: { label: 'Service Support', rate: 0.01, team: 'SERVICE' },
} as const;
export type JobRole = keyof typeof JOB_ROLE_RATES;

/** The sales roles, of the margin after EWT — the form works its rate and shares out from them. */
export const SALES_ROLE_RATES = {
  SALES: { label: 'Sales personnel', rate: 0.055 },
  MANAGER: { label: 'Sales manager', rate: 0.02 },
  ADMIN: { label: 'Admin', rate: 0.025 },
} as const;
export type SalesRole = keyof typeof SALES_ROLE_RATES;

/** A rate in words, to four decimals of a percent. */
export const ratePctText = (fraction: number): string => `${Math.round(fraction * 1e6) / 1e4}%`;

/**
 * What the approvers are told of a sales beneficiary's rate — the whole rate ×
 * their share — when it is not the list's: a custom one against the role's, or
 * one with no role behind it. People in one role SHARE its rate, as on a job
 * order (`inRole`, how many hold it). Null where it is the list rate (within
 * what a share rounded to the millionth can move it).
 */
export function salesRateNote(role: string | null | undefined, ratePct: number, sharePct: number, inRole = 1): string | null {
  const rate = ratePct * sharePct;
  const listed = role && role in SALES_ROLE_RATES ? SALES_ROLE_RATES[role as SalesRole] : null;
  if (!listed) return `${ratePctText(rate)}, no listed role`;
  const shared = inRole > 1 ? ` shared by ${inRole}` : '';
  return Math.abs(rate - listed.rate / Math.max(1, inRole)) > 0.00002 ? `custom rate ${ratePctText(rate)} (${listed.label}, list ${ratePctText(listed.rate)}${shared})` : null;
}

export interface JobCommissionFigures {
  /** 70% of the job order's cost. */
  pool: number;
  /** Everybody's rates added up — a fraction. */
  ratePct: number;
  grossCommission: number;
  /** `ratePct`: this person's part of their role's rate; `sharePct`: of the whole commission. */
  shares: { ratePct: number; sharePct: number; share: number; tax: number; caDeduction: number; net: number }[];
  totalTax: number;
  totalCa: number;
  totalNet: number;
}

export function jobCommissionFigures(cost: number, lines: { role: JobRole; taxPct: number; caDeduction: number; customRatePct?: number | null }[]): JobCommissionFigures {
  const pool = mulRate(toCents(Math.max(0, cost)), toMicro(JOB_COMMISSION_POOL));
  const roles = [...new Set(lines.map((l) => l.role))];
  const split = new Map<JobRole, { each: bigint; left: bigint; rate: number }>();
  let gross = 0n;
  for (const role of roles) {
    const custom = lines.filter((l) => l.role === role && l.customRatePct != null);
    const people = lines.filter((l) => l.role === role).length - custom.length;
    const taken = custom.reduce((a, l) => a + mulRate(pool, toMicro(l.customRatePct!)), 0n);
    gross += taken;
    if (!people) continue;
    const open = mulRate(pool, toMicro(JOB_ROLE_RATES[role].rate)) - taken;
    const amount = open > 0n ? open : 0n;
    gross += amount;
    // The odd centavos go one each to the first people named in the role.
    const rate = Math.max(0, JOB_ROLE_RATES[role].rate - custom.reduce((a, l) => a + l.customRatePct!, 0)) / people;
    split.set(role, { each: amount / BigInt(people), left: amount % BigInt(people), rate });
  }
  let tax = 0n;
  let ca = 0n;
  const shares = lines.map((l) => {
    const s = split.get(l.role);
    let share: bigint;
    let ratePct: number;
    if (l.customRatePct != null || !s) {
      ratePct = l.customRatePct ?? 0;
      share = mulRate(pool, toMicro(ratePct));
    } else {
      ratePct = s.rate;
      share = s.each + (s.left > 0n ? 1n : 0n);
      if (s.left > 0n) s.left -= 1n;
    }
    const t = mulRate(share, toMicro(l.taxPct));
    const c = toCents(l.caDeduction);
    tax += t;
    ca += c;
    return {
      ratePct,
      sharePct: gross > 0n ? Math.round((Number(share) / Number(gross)) * 1e6) / 1e6 : 0,
      share: pesos(share),
      tax: pesos(t),
      caDeduction: pesos(c),
      net: pesos(share - t - c),
    };
  });
  return {
    pool: pesos(pool),
    ratePct: Math.round(shares.reduce((a, x) => a + x.ratePct, 0) * 1e6) / 1e6,
    grossCommission: pesos(gross),
    shares,
    totalTax: pesos(tax),
    totalCa: pesos(ca),
    totalNet: pesos(gross - tax - ca),
  };
}
