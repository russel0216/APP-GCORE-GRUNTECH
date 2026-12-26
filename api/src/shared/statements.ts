import { prisma } from '../prisma';
import { addDays, dayKey } from './day';
import { cents, num } from './finance';
import { formatAmount, formatDate, formatMoney, formatShortDate, statusLabel, type PdfSection } from './pdf';
import { daysLate } from './receivables';

/**
 * A customer's STATEMENT OF ACCOUNT as of a day (2026-10-20): the open
 * invoices with what was collected BY that day and the balance, how late each
 * is (never until countered, the A/R rule), and the ninety days' collections.
 *
 * `statementData()` is plain JSON (days as 'YYYY-MM-DD'): the unsigned print
 * reads it live, and a statement sent for signature (2026-12-26,
 * routes/statements.ts) KEEPS it, so what was signed is what prints whatever
 * is collected afterwards.
 */
export interface StatementData {
  asOf: string;
  since: string;
  customer: { code: string; name: string; legalName: string | null; tin: string | null; address: string | null; phone: string | null; email: string | null };
  total: number;
  overdue: number;
  awaiting: number;
  open: { number: string; siNumber: string | null; invoiceDate: string; countered: string | null; dueDate: string | null; late: number; invoiceTotal: number; ewt: number; collected: number; balance: number }[];
  collections: { date: string; or: string; how: string; applied: string; amount: number }[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

export async function statementData(customerId: string, asOfDay: Date): Promise<StatementData | null> {
  const asOf = dayKey(asOfDay);
  const since = addDays(asOf, -90);
  const [customer, invoices, payments] = await Promise.all([
    prisma.customer.findUnique({ where: { id: customerId }, select: { code: true, name: true, legalName: true, tin: true, address: true, phone: true, email: true } }),
    prisma.invoice.findMany({
      where: { customerId, status: { in: ['ISSUED', 'PARTIALLY_PAID', 'PAID'] }, invoiceDate: { lte: asOf } },
      select: {
        number: true,
        siNumber: true,
        invoiceDate: true,
        counteredDate: true,
        dueDate: true,
        invoiceTotal: true,
        ewtAmount: true,
        netCollectible: true,
        allocations: { where: { payment: { paymentDate: { lte: asOf } } }, select: { amount: true } },
      },
      orderBy: { invoiceDate: 'asc' },
    }),
    prisma.payment.findMany({
      where: { customerId, kind: 'RECEIPT', paymentDate: { gte: since, lte: asOf } },
      select: {
        number: true,
        orNumber: true,
        paymentDate: true,
        method: true,
        reference: true,
        amount: true,
        importedFrom: true,
        allocations: { select: { invoice: { select: { number: true, siNumber: true } } } },
      },
      orderBy: { paymentDate: 'asc' },
    }),
  ]);
  if (!customer) return null;
  // What was owed on that day: collected BY it, an invoice countered after it
  // not yet countered then.
  const open = invoices
    .map((i) => {
      const collected = cents(i.allocations.reduce((t, a) => t + num(a.amount), 0));
      const balance = cents(num(i.netCollectible) - collected);
      const countered = i.counteredDate && i.counteredDate <= asOf ? i.counteredDate : null;
      const late = daysLate({ status: 'ISSUED', counteredDate: countered, dueDate: i.dueDate, outstanding: balance }, asOf);
      return {
        number: i.number,
        siNumber: i.siNumber,
        invoiceDate: iso(i.invoiceDate),
        countered: countered ? iso(countered) : null,
        dueDate: i.dueDate ? iso(i.dueDate) : null,
        late,
        invoiceTotal: num(i.invoiceTotal),
        ewt: num(i.ewtAmount),
        collected,
        balance,
      };
    })
    .filter((i) => i.balance > 0.005);
  const sum = (rows: typeof open) => cents(rows.reduce((t, i) => t + i.balance, 0));
  return {
    asOf: iso(asOf),
    since: iso(since),
    customer,
    total: sum(open),
    overdue: sum(open.filter((i) => i.late > 0)),
    awaiting: sum(open.filter((i) => !i.countered)),
    open,
    collections: payments.map((p) => ({
      date: iso(p.paymentDate),
      or: p.orNumber ?? (p.importedFrom ? 'SCORO' : p.number),
      how: [statusLabel(p.method), p.reference].filter(Boolean).join(' · '),
      applied: p.allocations.map((a) => a.invoice?.siNumber ?? a.invoice?.number).filter(Boolean).join(', ') || 'On account',
      amount: num(p.amount),
    })),
  };
}

/** The statement's paper, from its data. */
export function statementSections(d: StatementData, currency: string): PdfSection[] {
  const c = d.customer;
  return [
    {
      kind: 'blocks',
      blocks: [
        {
          title: 'Statement for',
          lines: [c.legalName || c.name, c.address ?? '', c.tin ? `TIN: ${c.tin}` : '', [c.phone, c.email].filter(Boolean).join(' | ')].filter((l) => l.trim()),
        },
        {
          title: 'Summary',
          lines: [
            `As of ${formatDate(day(d.asOf))}`,
            `Total due: ${formatMoney(d.total, currency)}`,
            `Of it overdue: ${formatMoney(d.overdue, currency)}`,
            ...(d.awaiting > 0.005 ? [`Awaiting countering: ${formatMoney(d.awaiting, currency)}`] : []),
          ],
        },
      ],
    },
    {
      kind: 'table',
      title: 'Open invoices',
      head: ['SI No.', 'Dated', 'Countered', 'Due', 'Days late', `Invoice total (${currency})`, `EWT (${currency})`, `Collected (${currency})`, `Balance (${currency})`],
      align: ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'right'],
      rows: d.open.map((i) => [
        i.siNumber ? { title: i.siNumber, body: i.number } : i.number,
        formatShortDate(day(i.invoiceDate)),
        i.countered ? formatShortDate(day(i.countered)) : 'Not yet',
        i.countered && i.dueDate ? formatShortDate(day(i.dueDate)) : 'Once countered',
        i.late > 0 ? String(i.late) : '',
        formatAmount(i.invoiceTotal),
        formatAmount(i.ewt),
        formatAmount(i.collected),
        formatAmount(i.balance),
      ]),
    },
    {
      kind: 'totals',
      rows: [
        ...(d.overdue > 0.005 ? [{ label: 'Of it overdue', value: formatMoney(d.overdue, currency) }] : []),
        { label: 'Total due', value: formatMoney(d.total, currency), bold: true },
      ],
    },
    {
      kind: 'table',
      title: `Collections, ${formatDate(day(d.since))} to ${formatDate(day(d.asOf))}`,
      head: ['Date', 'OR No.', 'Method / reference', 'Applied to', `Amount (${currency})`],
      align: ['left', 'left', 'left', 'left', 'right'],
      rows: d.collections.map((p) => [formatShortDate(day(p.date)), p.or, p.how, p.applied, formatAmount(p.amount)]),
    },
    {
      kind: 'text',
      body: 'Withholding tax (EWT) is deducted from what is collectible: the balance is what is still to be paid after it. Please let us know of any difference.',
    },
  ];
}
