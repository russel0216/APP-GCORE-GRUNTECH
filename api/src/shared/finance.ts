import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { badRequest } from '../http/kit';
import { addDays, dayKey, daysBetween, manilaDate } from './day';
import { postJobCost } from './inventory';
import { requestGroups, spreadOver } from './budgetRequestCharges';
import { cashSpent, requestMoney } from './requestMoney';

/**
 * The money arithmetic G-FIN shares, in one place.
 *
 * The rule everything here exists to protect: **invoiced ≠ collectible**.
 * Expanded withholding tax is taken off by the customer at source and comes
 * back as a BIR 2307 certificate, not as cash. An A/R balance measured against
 * the invoice total therefore reports the withheld portion as unpaid forever,
 * and every customer looks like a late payer (model §5.4).
 *
 * So: outstanding is always measured against NET COLLECTIBLE.
 *
 * Phase 10 adds the cash advance, and with it a second rule of the same
 * shape: **a liquidation is settled against what the person is still owed**,
 * which is the receipts less the cash they were already handed. A liquidation
 * measured against its own total would owe the person their advance twice.
 */

type Tx = Prisma.TransactionClient | typeof prisma;

export const cents = (n: number) => Math.round(n * 100) / 100;
export const D = (v: number) => new Prisma.Decimal(cents(v));
/**
 * A RATE, never a peso figure: `D` rounds to the centavo, which kept a 0.5%
 * withholding as 1% and a 58.3475 exchange rate as 58.35 (2026-12-25).
 */
export const rateD = (v: number) => new Prisma.Decimal(v.toFixed(6));
export const num = (v: Prisma.Decimal | null | undefined) => (v == null ? 0 : Number(v));

/**
 * Money that happened in G-CORE (2026-10-17, the owner's call on SCORO's paid
 * invoices: "keep them out as history"). A collection the SCORO invoices
 * import recorded settles its invoice, but no collection total, cash-flow
 * actual or dashboard figure counts it — AND this into every such query.
 */
export const LIVE_MONEY = { importedFrom: null } as const;

// ── Tax ──────────────────────────────────────────────────────────────────────

export interface TaxBreakdown {
  grossAmount: number;
  vatRate: number;
  vatAmount: number;
  ewtRate: number;
  ewtAmount: number;
  /** What the invoice says. */
  invoiceTotal: number;
  /** What will actually arrive in the bank. */
  netCollectible: number;
}

/**
 * VAT on top, EWT withheld off the gross.
 *
 * EWT is computed on the gross and NOT on the VAT — that is the part everyone
 * gets wrong, and it is worth 0.24% of every invoice.
 */
export function taxBreakdown(gross: number, vatRate: number, ewtRate: number): TaxBreakdown {
  const grossAmount = cents(gross);
  const vatAmount = cents(grossAmount * vatRate);
  const ewtAmount = cents(grossAmount * ewtRate);
  const invoiceTotal = cents(grossAmount + vatAmount);
  return {
    grossAmount,
    vatRate,
    vatAmount,
    ewtRate,
    ewtAmount,
    invoiceTotal,
    netCollectible: cents(invoiceTotal - ewtAmount),
  };
}

/**
 * The EWT an invoice is RAISED with (2026-12-02, the owner's call: "remove
 * EWT on the invoice so it will not conflict"). Nothing: what a customer
 * withholds is known only when they pay, so the EWT is stated on the
 * collection (`PaymentAllocation.ewtWithheld`) and the invoice's EWT follows
 * it (`withheldOn`). An API caller may still name a rate.
 */
export const INVOICE_EWT_RATE = 0;

/** The company's current rates. Snapshot them onto the document; never re-read. */
export async function currentRates(tx: Tx = prisma): Promise<{ vatRate: number; ewtRate: number }> {
  const company = await tx.company.findUnique({ where: { id: 'company' } });
  return {
    vatRate: company ? num(company.vatRate) : 0.12,
    ewtRate: company ? num(company.ewtRate) : 0.02,
  };
}

/**
 * Supplier withholding, on the payable side.
 *
 * Gruntech withholds from its suppliers in turn: 1% on goods, 2% on services
 * under the usual BIR schedule. Defaults to zero so a bill only withholds when
 * somebody says it should — guessing wrong here underpays a supplier.
 */
export interface FinanceSettings {
  /** Days added to a bill or invoice date when terms say nothing else. */
  defaultTermsDays: number;
  /** Suggested withholding on a supplier of goods. */
  supplierEwtGoods: number;
  /** Suggested withholding on a supplier of services or subcontract labour. */
  supplierEwtServices: number;
  /** Aging buckets, in days. The last bucket is "and over". */
  agingBuckets: number[];
  /**
   * Days a person has to liquidate a cash advance, counted from the day the
   * cash was handed over — the payment date, cleared or not. Snapshotted onto
   * the advance at release, so changing it never moves a deadline already set.
   */
  advanceLiquidationDays: number;
  /**
   * Refuse a new advance to somebody still holding an unliquidated one. Staff
   * on two trips in one week will be refused until finance turns this off.
   */
  blockAdvanceWhileUnliquidated: boolean;
  /**
   * Days a project team has to liquidate a budget request (project cash),
   * counted from the day the cash was released. Its own rule, not the
   * advance's (2026-10-07, the owner's call): an advance is a personal loan
   * and a budget request is the project's money. Snapshotted at release.
   */
  budgetRequestLiquidationDays: number;
}

const DEFAULTS: FinanceSettings = {
  defaultTermsDays: 30,
  supplierEwtGoods: 0.01,
  supplierEwtServices: 0.02,
  agingBuckets: [30, 60, 90],
  advanceLiquidationDays: 30,
  blockAdvanceWhileUnliquidated: true,
  budgetRequestLiquidationDays: 30,
};

export async function financeSettings(): Promise<FinanceSettings> {
  const row = await prisma.setting.findUnique({ where: { key: 'finance.rules' } });
  if (!row) return DEFAULTS;
  return { ...DEFAULTS, ...(row.value as Partial<FinanceSettings>) };
}

export async function saveFinanceSettings(value: Partial<FinanceSettings>): Promise<FinanceSettings> {
  const merged = { ...(await financeSettings()), ...value };
  await prisma.setting.upsert({
    where: { key: 'finance.rules' },
    create: {
      key: 'finance.rules',
      value: merged as unknown as Prisma.InputJsonValue,
      description: 'Payment terms, supplier withholding rates, aging buckets and cash-advance rules',
    },
    update: { value: merged as unknown as Prisma.InputJsonValue },
  });
  return merged;
}

export { addDays };

/**
 * The Manila date as UTC midnight, so a date column compares predictably.
 *
 * Manila's, never the UTC date: until 08:00 in Manila the UTC date is still
 * yesterday's, so "today" read that way left yesterday's dues off the overdue
 * list and stored a cheque cleared at 07:00 as cleared the day before. A
 * stored DATE or a parsed 'YYYY-MM-DD' arrives as UTC midnight — 08:00 in
 * Manila, the same day — and comes back unchanged.
 */
export { dayKey, daysBetween };

// ── Allocation ───────────────────────────────────────────────────────────────

/**
 * What a claim is settled against.
 *
 * A plain claim: its total. A liquidation: its total less the cash the person
 * was already handed, floored at zero — the receipts cover the advance and
 * the excess, if any, is what is still owed to them. Unspent cash goes the
 * other way and is carried on the advance, never here. For a plain claim this
 * is exactly `total`, so nothing that existed before this function moved.
 *
 * A liquidation of a budget request (project cash) is the same arithmetic
 * against what the request released; a claim names one or the other.
 */
export function claimPayable(row: {
  total: Prisma.Decimal | number;
  advance?: { amountReleased: Prisma.Decimal | number } | null;
  budgetRequest?: { amountReleased: Prisma.Decimal | number } | null;
}): number {
  const total = Number(row.total);
  const released = liquidatedReleased(row);
  return cents(Math.max(0, total - released));
}

/** What a liquidation accounts for: the advance's or the budget request's release, else 0. */
export function liquidatedReleased(row: {
  advance?: { amountReleased: Prisma.Decimal | number } | null;
  budgetRequest?: { amountReleased: Prisma.Decimal | number } | null;
}): number {
  const source = row.advance ?? row.budgetRequest;
  return source ? Number(source.amountReleased) : 0;
}

/** The include every reader of a claim's payable needs. */
export const LIQUIDATION_SOURCES = {
  advance: { select: { id: true, number: true, amountReleased: true } },
  budgetRequest: { select: { id: true, number: true, amountReleased: true } },
} as const;

export type SettleableKind = 'invoice' | 'bill' | 'claim' | 'advance' | 'advance_refund' | 'budget_request' | 'budget_request_refund';

export interface Settleable {
  kind: SettleableKind;
  id: string;
  number: string;
  /** The figure the document is settled against. */
  payable: number;
  paid: number;
  outstanding: number;
}

/**
 * What is still owed on one document.
 *
 * For an invoice that is `netCollectible − collected`, never
 * `invoiceTotal − collected`. For an advance it is the amount not yet handed
 * over (APPROVED only — nothing is owed on a draft); for an advance refund it
 * is the unspent cash not yet returned (REFUND_DUE only).
 */
export async function settleable(
  kind: SettleableKind,
  id: string,
  tx: Tx = prisma,
): Promise<Settleable | null> {
  if (kind === 'invoice') {
    const row = await tx.invoice.findUnique({ where: { id } });
    if (!row) return null;
    const payable = num(row.netCollectible);
    const paid = num(row.amountCollected);
    return { kind, id, number: row.number, payable, paid, outstanding: cents(payable - paid) };
  }
  if (kind === 'bill') {
    const row = await tx.supplierBill.findUnique({ where: { id } });
    if (!row) return null;
    const payable = num(row.netPayable);
    const paid = num(row.amountPaid);
    return { kind, id, number: row.number, payable, paid, outstanding: cents(payable - paid) };
  }
  if (kind === 'advance') {
    const row = await tx.cashAdvance.findUnique({ where: { id } });
    if (!row) return null;
    const payable = num(row.amount);
    const paid = num(row.amountReleased);
    return {
      kind,
      id,
      number: row.number,
      payable,
      paid,
      outstanding: row.status === 'APPROVED' ? cents(payable - paid) : 0,
    };
  }
  if (kind === 'advance_refund') {
    const row = await tx.cashAdvance.findUnique({ where: { id } });
    if (!row) return null;
    // A loan (2026-10-15): everything released is owed back, in instalments,
    // while it is out — the repayment, salary deduction or not.
    if (row.repayable) {
      const payable = num(row.amountReleased);
      const paid = num(row.amountRefunded);
      return { kind, id, number: row.number, payable, paid, outstanding: row.status === 'RELEASED' ? cents(payable - paid) : 0 };
    }
    // Nothing is owed back until a liquidation has said what was spent.
    const payable = row.liquidatedAt ? cents(Math.max(0, num(row.amountReleased) - num(row.amountSpent))) : 0;
    const paid = num(row.amountRefunded);
    return {
      kind,
      id,
      number: row.number,
      payable,
      paid,
      outstanding: row.status === 'REFUND_DUE' ? cents(payable - paid) : 0,
    };
  }
  if (kind === 'budget_request') {
    const row = await tx.budgetRequest.findUnique({ where: { id } });
    if (!row) return null;
    // Only the CASH part is released (2026-11-21); the finance part is booked.
    const payable = cents(Math.max(0, num(row.amount) - num(row.financePart)));
    const paid = num(row.amountReleased);
    return { kind, id, number: row.number, payable, paid, outstanding: row.status === 'APPROVED' ? cents(payable - paid) : 0 };
  }
  if (kind === 'budget_request_refund') {
    const row = await tx.budgetRequest.findUnique({ where: { id } });
    if (!row) return null;
    const payable = row.liquidatedAt ? cents(Math.max(0, num(row.amountReleased) - cashSpent(row))) : 0;
    const paid = num(row.amountRefunded);
    return { kind, id, number: row.number, payable, paid, outstanding: row.status === 'REFUND_DUE' ? cents(payable - paid) : 0 };
  }
  const row = await tx.expenseClaim.findUnique({ where: { id }, include: LIQUIDATION_SOURCES });
  if (!row) return null;
  const payable = claimPayable(row);
  const paid = num(row.amountPaid);
  return { kind, id, number: row.number, payable, paid, outstanding: cents(payable - paid) };
}

/**
 * The ONE function that decides a budget request's figures and its status —
 * the advance's rule (below) on the project's own cash: released is the sum
 * of DISBURSEMENT allocations, refunded the sum of RECEIPT allocations, spent
 * the approved liquidation's total; the deadline is snapshotted at release
 * from `budgetRequestLiquidationDays`, the request's own rule. DRAFT,
 * PENDING_APPROVAL, REJECTED and CANCELLED are decisions, left alone.
 */
export async function refreshBudgetRequest(
  tx: Tx,
  id: string,
): Promise<{ paid: number; outstanding: number; status: string }> {
  const row = await tx.budgetRequest.findUnique({ where: { id } });
  if (!row) throw badRequest('Budget request not found');

  const allocations = await tx.paymentAllocation.findMany({
    where: { budgetRequestId: id },
    select: { amount: true, booking: true, payment: { select: { kind: true, paymentDate: true } } },
    orderBy: { createdAt: 'asc' },
  });
  // Two kinds of money out (2026-11-21, the split travel request): a BOOKING
  // — finance paid the air fare or the hotel itself on the company card,
  // spent at once — and the CASH released to the traveller, liquidated with
  // receipts. Only the cash is released in one voucher and liquidated.
  const disbursed = allocations.filter((a) => a.payment.kind === 'DISBURSEMENT');
  const releases = disbursed.filter((a) => !a.booking);
  const bookings = disbursed.filter((a) => a.booking);
  const released = cents(releases.reduce((s, a) => s + num(a.amount), 0));
  const booked = cents(bookings.reduce((s, a) => s + num(a.amount), 0));
  const refunded = cents(allocations.filter((a) => a.payment.kind === 'RECEIPT').reduce((s, a) => s + num(a.amount), 0));

  const liquidation = await tx.expenseClaim.findFirst({
    where: { budgetRequestId: id, status: { in: ['APPROVED', 'SETTLED', 'REIMBURSED'] } },
    orderBy: { approvedAt: 'desc' },
    select: { total: true, approvedAt: true },
  });
  const amount = num(row.amount);
  const cashPart = cents(Math.max(0, amount - num(row.financePart)));
  // Paid by finance alone (2026-11-10: the whole trip booked on the card):
  // nobody holds cash, so what was paid IS what was spent and there is
  // nothing to liquidate. A deleted booking puts it back to approved.
  const direct = cashPart <= 0.005 && booked > 0.005;
  const cashSpentNow = liquidation ? num(liquidation.total) : 0;
  const spent = cents(cashSpentNow + booked);
  const liquidatedAt = liquidation ? liquidation.approvedAt : direct ? (row.liquidatedAt ?? new Date()) : null;

  const frozen = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'CANCELLED'].includes(row.status);
  let status: string = row.status;
  if (!frozen) {
    if (direct) status = 'LIQUIDATED';
    else if (!liquidation) {
      status = cashPart > 0.005 && released + 0.005 >= cashPart ? 'RELEASED' : 'APPROVED';
    } else {
      const refundDue = cents(Math.max(0, released - cashSpentNow));
      status = refundDue - refunded > 0.005 ? 'REFUND_DUE' : 'LIQUIDATED';
    }
  }

  const isReleased = !frozen && status !== 'APPROVED';
  const releasedAt = isReleased ? (row.releasedAt ?? releases[0]?.payment.paymentDate ?? bookings[0]?.payment.paymentDate ?? dayKey(new Date())) : null;
  // The deadline runs from the CASH release only — a booking is accounted for by its voucher.
  let liquidationDueDate: Date | null = null;
  if (releasedAt && released > 0.005) {
    if (row.liquidationDueDate) liquidationDueDate = row.liquidationDueDate;
    else {
      const settings = await financeSettings();
      liquidationDueDate = addDays(releases[0]?.payment.paymentDate ?? releasedAt, settings.budgetRequestLiquidationDays);
    }
  }

  await tx.budgetRequest.update({
    where: { id },
    data: {
      amountReleased: D(released),
      amountRefunded: D(refunded),
      amountSpent: D(spent),
      amountBooked: D(booked),
      liquidatedAt,
      releasedAt,
      liquidationDueDate,
      status: status as never,
      paidDirect: booked > 0.005,
    },
  });

  // Cash released and not yet liquidated is COMMITTED on the project's
  // budget line (2026-10-22, the owner's report: a released request did not
  // show on Budget Monitoring). The approved liquidation takes the
  // commitment off as it posts what was spent as INCURRED, so the peso is
  // never counted twice. Re-derived like every figure here: the ledger's
  // net for this request is brought to what it should be, with a row for
  // the difference, so deleting the release voucher takes it off again.
  // A request on a sales order, quotation or costing (2026-10-26) has no
  // ledger until a project built from it takes it over.
  // The cash out until its liquidation; a booking is never committed — it is spent.
  const shouldCommit = !frozen && !liquidation ? cents(Math.max(0, released - refunded)) : 0;
  // A request charged item by item (2026-11-11) commits each project's share
  // of the cash on its own budget line — the items' amounts per place, the
  // released cash spread over them (`spreadOver`); one charged whole, its own.
  const places: { jobId: string; costCategoryId: string; amount: number }[] = row.split
    ? (await requestGroups(id, tx))
        .filter((g) => g.charge.jobId && g.charge.costCategoryId)
        .map((g) => ({ jobId: g.charge.jobId!, costCategoryId: g.charge.costCategoryId!, amount: g.amount }))
    : row.jobId
      ? [{ jobId: row.jobId, costCategoryId: row.costCategoryId, amount }]
      : [];
  // A split request's office items take their share too, off the projects' total.
  const asked = row.split ? amount : places.reduce((s, p) => s + p.amount, 0);
  const projectShare = (sum: number) => (asked > 0 ? cents((sum * places.reduce((s, p) => s + p.amount, 0)) / asked) : 0);
  const commitShares = spreadOver(places, row.split ? projectShare(shouldCommit) : shouldCommit);
  // What finance booked is the project's cost at once (the cash part posts through its liquidation claim).
  const incurShares = spreadOver(places, row.split ? projectShare(frozen ? 0 : booked) : frozen ? 0 : booked);
  for (const [i, place] of places.entries()) {
    const ledger = await tx.jobCostEntry.aggregate({
      where: { jobId: place.jobId, costCategoryId: place.costCategoryId, state: 'COMMITTED', sourceType: 'budget_request', sourceId: id },
      _sum: { amount: true },
    });
    const delta = cents(commitShares[i].share - num(ledger._sum.amount));
    if (Math.abs(delta) >= 0.005) {
      await postJobCost(tx, {
        jobId: place.jobId,
        costCategoryId: place.costCategoryId,
        state: 'COMMITTED',
        amount: delta,
        sourceType: 'budget_request',
        sourceId: id,
        sourceNumber: row.number,
        description:
          delta > 0
            ? `Cash released to the team — ${row.reason}`
            : liquidation
              ? 'Liquidated — the spend is posted as incurred'
              : 'Release reversed',
      });
    }

    // A direct payment is the project's cost at once: INCURRED under the
    // request's own source, re-derived like the commitment above.
    const posted = await tx.jobCostEntry.aggregate({
      where: { jobId: place.jobId, costCategoryId: place.costCategoryId, state: 'INCURRED', sourceType: 'budget_request', sourceId: id },
      _sum: { amount: true },
    });
    const gap = cents(incurShares[i].share - num(posted._sum.amount));
    if (Math.abs(gap) >= 0.005) {
      await postJobCost(tx, {
        jobId: place.jobId,
        costCategoryId: place.costCategoryId,
        state: 'INCURRED',
        amount: gap,
        sourceType: 'budget_request',
        sourceId: id,
        sourceNumber: row.number,
        description: gap > 0 ? `Booked and paid by finance — ${row.reason}` : 'Booking reversed',
      });
    }
  }

  // What is still owed: the unspent cash back once liquidated, else the cash part to release.
  const payable = status === 'REFUND_DUE' ? cents(Math.max(0, released - cashSpentNow)) : direct ? 0 : cashPart;
  const paid = status === 'REFUND_DUE' ? refunded : direct ? 0 : released;
  return { paid, outstanding: cents(payable - paid), status };
}

/**
 * The ONE function that decides an advance's figures and its status.
 *
 * Every figure on the advance is a cache re-derived from the rows around it:
 * released is the sum of DISBURSEMENT allocations, refunded the sum of RECEIPT
 * allocations, spent the approved liquidation's total. Nothing increments
 * them, so reversing a payment or re-filing a liquidation cannot leave a
 * stale balance behind. DRAFT, PENDING_APPROVAL, REJECTED and CANCELLED are
 * left alone — those are decisions, not arithmetic.
 */
export async function refreshAdvance(
  tx: Tx,
  id: string,
): Promise<{ paid: number; outstanding: number; status: string }> {
  const row = await tx.cashAdvance.findUnique({ where: { id } });
  if (!row) throw badRequest('Cash advance not found');

  const allocations = await tx.paymentAllocation.findMany({
    where: { advanceId: id },
    select: { amount: true, payment: { select: { kind: true, paymentDate: true } } },
    orderBy: { createdAt: 'asc' },
  });
  const releases = allocations.filter((a) => a.payment.kind === 'DISBURSEMENT');
  const released = cents(releases.reduce((s, a) => s + num(a.amount), 0));
  const refunded = cents(
    allocations.filter((a) => a.payment.kind === 'RECEIPT').reduce((s, a) => s + num(a.amount), 0),
  );

  const liquidation = await tx.expenseClaim.findFirst({
    where: { advanceId: id, status: { in: ['APPROVED', 'SETTLED', 'REIMBURSED'] } },
    orderBy: { approvedAt: 'desc' },
    select: { total: true, approvedAt: true },
  });
  const spent = liquidation ? num(liquidation.total) : 0;
  const liquidatedAt = liquidation ? liquidation.approvedAt : null;
  const amount = num(row.amount);

  const frozen = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'CANCELLED'].includes(row.status);
  let status: string = row.status;
  let repaidAt: Date | null = null;
  if (!frozen && row.repayable) {
    // A loan: released, then repaid until nothing is left — no liquidation.
    if (released + 0.005 < amount) status = 'APPROVED';
    else if (refunded + 0.005 >= released) {
      status = 'PAID';
      const receipts = allocations.filter((a) => a.payment.kind === 'RECEIPT');
      repaidAt = row.repaidAt ?? receipts[receipts.length - 1]?.payment.paymentDate ?? dayKey(new Date());
    } else status = 'RELEASED';
  } else if (!frozen) {
    if (!liquidation) {
      status = released + 0.005 >= amount ? 'RELEASED' : 'APPROVED';
    } else {
      const refundDue = cents(Math.max(0, released - spent));
      status = refundDue - refunded > 0.005 ? 'REFUND_DUE' : 'LIQUIDATED';
    }
  }

  // The liquidation clock starts when the person holds the cash, cheque or
  // not — so the release payment's date, not the day it cleared.
  const isReleased = !frozen && status !== 'APPROVED';
  const releasedAt = isReleased ? (row.releasedAt ?? releases[0]?.payment.paymentDate ?? dayKey(new Date())) : null;
  let liquidationDueDate: Date | null = null;
  // A loan has no liquidation deadline — it is repaid, not accounted for.
  if (releasedAt && !row.repayable) {
    if (row.liquidationDueDate) liquidationDueDate = row.liquidationDueDate;
    else {
      const settings = await financeSettings();
      liquidationDueDate = addDays(releasedAt, settings.advanceLiquidationDays);
    }
  }

  await tx.cashAdvance.update({
    where: { id },
    data: {
      amountReleased: D(released),
      amountRefunded: D(refunded),
      amountSpent: D(spent),
      liquidatedAt,
      releasedAt,
      liquidationDueDate,
      repaidAt,
      status: status as never,
    },
  });

  if (row.repayable && status !== 'APPROVED') return { paid: refunded, outstanding: cents(released - refunded), status };

  const payable = status === 'REFUND_DUE' ? cents(Math.max(0, released - spent)) : amount;
  const paid = status === 'REFUND_DUE' ? refunded : released;
  return { paid, outstanding: cents(payable - paid), status };
}

/**
 * Re-derives a document's paid total from its allocations and moves its status.
 *
 * Recomputed from the allocation rows rather than incremented, so deleting a
 * payment cannot leave a stale total behind. Statuses are a function of the
 * arithmetic, never set by hand.
 */
/**
 * An invoice's EWT re-derived from its collections (2026-10-20). `extra`
 * adds an EWT a collection being recorded states, before it is written —
 * how the payment route checks an allocation against what will be owed.
 */
export async function withheldOn(
  tx: Tx,
  invoiceId: string,
  row: { invoiceTotal: Prisma.Decimal; ewtAmount: Prisma.Decimal; netCollectible: Prisma.Decimal; ewtAsBilled: Prisma.Decimal | null },
  extra: number | null = null,
): Promise<{ ewtAmount: number; netCollectible: number; ewtAsBilled: number | null; changed: boolean }> {
  const stated = await tx.paymentAllocation.aggregate({
    where: { invoiceId, ewtWithheld: { not: null } },
    _sum: { ewtWithheld: true },
    _count: { _all: true },
  });
  const says = stated._count._all > 0 || extra != null;
  const asBilled = row.ewtAsBilled == null ? null : num(row.ewtAsBilled);
  const ewtAmount = says ? cents(num(stated._sum.ewtWithheld) + (extra ?? 0)) : (asBilled ?? num(row.ewtAmount));
  const ewtAsBilled = says ? (asBilled ?? num(row.ewtAmount)) : null;
  const netCollectible = cents(num(row.invoiceTotal) - ewtAmount);
  const changed =
    Math.abs(ewtAmount - num(row.ewtAmount)) > 0.004 ||
    Math.abs(netCollectible - num(row.netCollectible)) > 0.004 ||
    (ewtAsBilled == null) !== (asBilled == null);
  return { ewtAmount, netCollectible, ewtAsBilled, changed };
}

export async function refreshSettlement(
  tx: Tx,
  kind: SettleableKind,
  id: string,
): Promise<{ paid: number; outstanding: number; status: string }> {
  if (kind === 'advance' || kind === 'advance_refund') return refreshAdvance(tx, id);
  if (kind === 'budget_request' || kind === 'budget_request_refund') return refreshBudgetRequest(tx, id);

  const where =
    kind === 'invoice' ? { invoiceId: id } : kind === 'bill' ? { billId: id } : { claimId: id };
  const sum = await tx.paymentAllocation.aggregate({ where, _sum: { amount: true } });
  const paid = cents(num(sum._sum.amount));

  if (kind === 'invoice') {
    const found = await tx.invoice.findUnique({ where: { id } });
    if (!found) throw badRequest('Invoice not found');
    // What the customer actually withheld, where its collections say it
    // (2026-10-20): the EWT is their sum and the net collectible follows; with
    // none saying it any more, the EWT the invoice was raised with is back.
    const ewt = await withheldOn(tx, id, found);
    const row =
      ewt.changed
        ? await tx.invoice.update({
            where: { id },
            data: { ewtAmount: D(ewt.ewtAmount), netCollectible: D(ewt.netCollectible), ewtAsBilled: ewt.ewtAsBilled == null ? null : D(ewt.ewtAsBilled) },
          })
        : found;
    const payable = num(row.netCollectible);
    // A cancelled invoice keeps its status: a payment recorded against one is a
    // data problem to look at, not a reason to quietly resurrect it.
    const status =
      row.status === 'CANCELLED'
        ? 'CANCELLED'
        : paid <= 0
          ? row.issuedAt
            ? 'ISSUED'
            : 'DRAFT'
          : paid + 0.005 >= payable
            ? 'PAID'
            : 'PARTIALLY_PAID';
    await tx.invoice.update({
      where: { id },
      data: { amountCollected: D(paid), status: status as never },
    });
    return { paid, outstanding: cents(payable - paid), status };
  }

  if (kind === 'bill') {
    const row = await tx.supplierBill.findUnique({ where: { id } });
    if (!row) throw badRequest('Supplier bill not found');
    const payable = num(row.netPayable);
    const status =
      row.status === 'CANCELLED' || row.status === 'DRAFT' || row.status === 'PENDING_APPROVAL'
        ? row.status
        : paid <= 0
          ? 'APPROVED'
          : paid + 0.005 >= payable
            ? 'PAID'
            : 'PARTIALLY_PAID';
    await tx.supplierBill.update({
      where: { id },
      data: { amountPaid: D(paid), status: status as never },
    });
    return { paid, outstanding: cents(payable - paid), status };
  }

  const row = await tx.expenseClaim.findUnique({ where: { id }, include: LIQUIDATION_SOURCES });
  if (!row) throw badRequest('Expense claim not found');
  const payable = claimPayable(row);
  // SETTLED is terminal: the advance covered every receipt, so there is
  // nothing to reimburse and no payment can move it. A payable of zero on an
  // APPROVED claim likewise stays where it is.
  const status =
    row.status === 'APPROVED' || row.status === 'REIMBURSED'
      ? payable === 0
        ? row.status
        : paid + 0.005 >= payable && paid > 0
          ? 'REIMBURSED'
          : 'APPROVED'
      : row.status;
  await tx.expenseClaim.update({
    where: { id },
    data: { amountPaid: D(paid), status: status as never },
  });
  return { paid, outstanding: cents(payable - paid), status };
}

// ── The position ─────────────────────────────────────────────────────────────

export interface FinancePosition {
  receivable: number;
  receivableOverdue: number;
  payable: number;
  payableOverdue: number;
  /** Approved claims and liquidations not yet paid back, at what is still owed. */
  reimbursable: number;
  /** Withheld at source and not yet certificated. Real money, never overdue. */
  withheldAwaitingCertificate: number;
  /** Approved advances finance has not yet handed over. */
  advancesToRelease: number;
  /** Cash out with people, waiting on a liquidation. */
  advancesInHand: number;
  /** Approved budget requests (project cash) finance has not yet released. */
  budgetRequestsToRelease: number;
  /** Project cash out with the teams, waiting on a liquidation. */
  budgetRequestsInHand: number;
  /** Receivable less everything owed — suppliers, staff, and cash promised. */
  workingPosition: number;
}

/**
 * Where the company stands, decided once.
 *
 * G-FIN's dashboard and Insights' company overview both print a working
 * position, and for a while they disagreed because each summed its own
 * documents. Every consumer reads this instead. The queries are the
 * dashboard's own, moved here unchanged.
 */
export async function financePosition(today: Date): Promise<FinancePosition> {
  const [openInvoices, openBills, openClaims, openAdvances, openRequests] = await Promise.all([
    prisma.invoice.findMany({
      where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
      select: { dueDate: true, counteredDate: true, netCollectible: true, amountCollected: true, ewtAmount: true, ewtCertificateNo: true },
    }),
    prisma.supplierBill.findMany({
      where: { status: { in: ['APPROVED', 'PARTIALLY_PAID'] } },
      select: { dueDate: true, netPayable: true, amountPaid: true },
    }),
    prisma.expenseClaim.findMany({
      where: { status: 'APPROVED' },
      select: { total: true, amountPaid: true, ...LIQUIDATION_SOURCES },
    }),
    prisma.cashAdvance.findMany({
      where: { status: { in: ['APPROVED', 'RELEASED', 'REFUND_DUE'] } },
      select: { status: true, repayable: true, amount: true, amountReleased: true, amountSpent: true, amountRefunded: true },
    }),
    prisma.budgetRequest.findMany({
      where: { status: { in: ['APPROVED', 'RELEASED', 'REFUND_DUE'] } },
      select: { status: true, amount: true, amountReleased: true, amountSpent: true, amountRefunded: true, amountBooked: true, liquidatedAt: true },
    }),
  ]);

  const receivable = cents(
    openInvoices.reduce((s, i) => s + (num(i.netCollectible) - num(i.amountCollected)), 0),
  );
  const receivableOverdue = cents(
    openInvoices
      // Overdue only once countered — the A/R list's own rule (shared/receivables.ts).
      .filter((i) => i.counteredDate !== null && i.dueDate < today)
      .reduce((s, i) => s + (num(i.netCollectible) - num(i.amountCollected)), 0),
  );
  const payable = cents(openBills.reduce((s, b) => s + (num(b.netPayable) - num(b.amountPaid)), 0));
  const payableOverdue = cents(
    openBills.filter((b) => b.dueDate < today).reduce((s, b) => s + (num(b.netPayable) - num(b.amountPaid)), 0),
  );
  const reimbursable = cents(
    openClaims.reduce((s, c) => s + Math.max(0, claimPayable(c) - num(c.amountPaid)), 0),
  );
  const advancesToRelease = cents(
    openAdvances
      .filter((a) => a.status === 'APPROVED')
      .reduce((s, a) => s + Math.max(0, num(a.amount) - num(a.amountReleased)), 0),
  );
  // Released and not yet accounted for: the full amount while the liquidation
  // is pending, the unreturned remainder once it says what was spent.
  const advancesInHand = cents(
    openAdvances
      .filter((a) => a.status !== 'APPROVED')
      .reduce(
        (s, a) =>
          s +
          (a.status === 'RELEASED'
            ? // A loan out with a person is what they have not yet repaid.
              a.repayable
              ? Math.max(0, num(a.amountReleased) - num(a.amountRefunded))
              : num(a.amountReleased)
            : Math.max(0, num(a.amountReleased) - num(a.amountSpent) - num(a.amountRefunded))),
        0,
      ),
  );

  // The same two figures for project cash — a budget request is the project's
  // money promised and then held by its team, the advance's arithmetic over.
  // To release: the cash still to hand over AND a travel request's finance
  // part still to book (2026-11-21) — both are money finance has yet to pay.
  const budgetRequestsToRelease = cents(openRequests.reduce((s, r) => s + requestMoney(r).waiting, 0));
  const budgetRequestsInHand = cents(
    openRequests
      .filter((r) => r.status !== 'APPROVED')
      .reduce(
        (s, r) =>
          s +
          (r.status === 'RELEASED'
            ? num(r.amountReleased)
            : Math.max(0, num(r.amountReleased) - cashSpent(r) - num(r.amountRefunded))),
        0,
      ),
  );

  return {
    receivable,
    receivableOverdue,
    payable,
    payableOverdue,
    reimbursable,
    withheldAwaitingCertificate: cents(
      openInvoices.filter((i) => !i.ewtCertificateNo).reduce((s, i) => s + num(i.ewtAmount), 0),
    ),
    advancesToRelease,
    advancesInHand,
    budgetRequestsToRelease,
    budgetRequestsInHand,
    // Receivable minus everything owed. Not a bank balance — G-Core does not
    // hold one — but the number that says whether collections are keeping up.
    // An approved advance or budget request is cash promised, so it counts
    // against the position before the voucher exists.
    workingPosition: cents(receivable - payable - reimbursable - advancesToRelease - budgetRequestsToRelease),
  };
}

// ── Aging ────────────────────────────────────────────────────────────────────

export interface AgingBucket {
  label: string;
  from: number;
  to: number | null;
  amount: number;
  count: number;
}

export interface AgedRow {
  id: string;
  number: string;
  party: string;
  partyId: string;
  date: Date;
  dueDate: Date;
  /** Negative while it is not yet due. */
  daysOverdue: number;
  payable: number;
  paid: number;
  outstanding: number;
  bucket: string;
  jobNumber?: string | null;
  /** Withheld at source — reported, never counted as outstanding. */
  withheld?: number;
  /** Issued and not yet countered — never overdue (shared/receivables.ts). */
  awaitingCounter?: boolean;
}

export function bucketFor(daysOverdue: number, buckets: number[]): string {
  if (daysOverdue <= 0) return 'Current';
  let previous = 0;
  for (const edge of buckets) {
    if (daysOverdue <= edge) return `${previous + 1}–${edge}`;
    previous = edge;
  }
  return `${previous}+`;
}

export function bucketLabels(buckets: number[]): string[] {
  const labels = ['Current'];
  let previous = 0;
  for (const edge of buckets) {
    labels.push(`${previous + 1}–${edge}`);
    previous = edge;
  }
  labels.push(`${previous}+`);
  return labels;
}

/** Sums aged rows into the configured buckets, in order. */
export function summarise(rows: AgedRow[], buckets: number[]): AgingBucket[] {
  const labels = bucketLabels(buckets);
  const edges: (number | null)[] = [0, ...buckets, null];
  return labels.map((label, i) => {
    const matching = rows.filter((r) => r.bucket === label);
    return {
      label,
      from: i === 0 ? Number.NEGATIVE_INFINITY : (edges[i - 1] as number) + 1,
      to: edges[i],
      amount: cents(matching.reduce((s, r) => s + r.outstanding, 0)),
      count: matching.length,
    };
  });
}
