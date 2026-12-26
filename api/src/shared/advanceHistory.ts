import { prisma } from '../prisma';
import { cents, num } from './finance';
import { formatAmount, formatMoney, formatShortDate, statusLabel, type PdfSection } from './pdf';

/**
 * The person's OTHER cash advances, for whoever decides one (2026-12-26, Carter
 * Gasiong's call: "auto attach na rin yung mga list ng CA — magkano CA and
 * update ng payment with date"): what was lent, every payment made on it with
 * its day, and what is still owed. Read off the payments, never stored. Drafts,
 * rejected and cancelled ones are left out.
 */
export interface AdvanceHistory {
  rows: {
    id: string;
    number: string;
    requestDate: Date;
    purpose: string;
    status: string;
    amount: number;
    released: number;
    paid: number;
    balance: number;
    payments: { date: Date; amount: number; method: string }[];
  }[];
  /** Everything still owed on them, the advance being read left out. */
  owed: number;
}

export async function advanceHistory(requestedById: string, exceptId: string): Promise<AdvanceHistory> {
  const found = await prisma.cashAdvance.findMany({
    where: { requestedById, id: { not: exceptId }, status: { notIn: ['DRAFT', 'REJECTED', 'CANCELLED'] } },
    orderBy: [{ requestDate: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      number: true,
      requestDate: true,
      purpose: true,
      status: true,
      amount: true,
      amountReleased: true,
      amountRefunded: true,
      amountSpent: true,
      liquidatedAt: true,
      allocations: {
        where: { payment: { kind: 'RECEIPT' } },
        select: { amount: true, payment: { select: { paymentDate: true, method: true } } },
        orderBy: { payment: { paymentDate: 'asc' } },
      },
    },
  });
  const rows = found.map((a) => {
    const released = num(a.amountReleased);
    // An advance from before loans is accounted for by receipts, then by what came back.
    const paid = cents(num(a.amountRefunded) + (a.liquidatedAt ? Math.min(num(a.amountSpent), released) : 0));
    return {
      id: a.id,
      number: a.number,
      requestDate: a.requestDate,
      purpose: a.purpose,
      status: a.status,
      amount: num(a.amount),
      released,
      paid,
      balance: cents(Math.max(0, released - paid)),
      payments: a.allocations.map((p) => ({ date: p.payment.paymentDate, amount: num(p.amount), method: p.payment.method })),
    };
  });
  return { rows, owed: cents(rows.reduce((t, r) => t + r.balance, 0)) };
}

/** The same on paper, behind the request's own money. */
export function advanceHistorySections(h: AdvanceHistory, name: string, currency: string): PdfSection[] {
  if (!h.rows.length) return [{ kind: 'text', title: 'Other cash advances', body: `${name} has no other cash advance on record.` }];
  return [
    {
      kind: 'table',
      title: `Other cash advances of ${name}`,
      head: ['Number', 'Date', `Released (${currency})`, 'Payments made', `Paid (${currency})`, `Balance (${currency})`],
      align: ['left', 'left', 'right', 'left', 'right', 'right'],
      rows: h.rows.map((r) => [
        { title: r.number, body: r.purpose },
        formatShortDate(r.requestDate),
        r.released > 0 ? formatAmount(r.released) : statusLabel(r.status),
        r.payments.map((p) => `${formatShortDate(p.date)}: ${formatAmount(p.amount)}`).join('; ') || '—',
        formatAmount(r.paid),
        formatAmount(r.balance),
      ]),
    },
    { kind: 'totals', rows: [{ label: 'Still owed on them', value: formatMoney(h.owed, currency), bold: true }] },
  ];
}
