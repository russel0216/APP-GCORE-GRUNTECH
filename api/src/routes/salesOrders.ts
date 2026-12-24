import { Router } from 'express';
import { handOverToSalesOrder } from '../shared/quotationBuying';
import { orderClaims, salesOrderSpend } from '../shared/orderStock';
import { refreshAdvance } from '../shared/finance';
import { exchangeRates, inBase, RATE_SELECT, rateOf, storedRate } from '../shared/exchangeRates';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import {
  OWNER_TEAM_SELECT,
  TEAM_REF_SELECT,
  orderTeamOf,
  orderTeamWhere,
  quotationTeamOf,
  quotationTeamWhere,
  teamForNewOrder,
  quotationsReadable,
  readsQuotation,
  readsSalesOrder,
  salesOrdersReadable,
  teamOf,
  teamShares,
} from '../shared/team';
import { handler, parseBody, listQuery, listResult, orderBy, notFound, badRequest, forbidden, idsFilter, deleteOrRefuse, assertMayDelete } from '../http/kit';
import { authenticate, require_, requireAny, requireAnyOrDecider, currentUser } from '../auth/middleware';
import { can, canEditRecord } from '../permissions/resolve';
import { viewScope } from '../shared/ownScope';
import { documentAddress } from '../shared/customerAddress';
import { audit } from '../shared/audit';
import { nextNumber, setCounter } from '../shared/numbering';
import { manilaDate } from '../shared/day';
import { rememberGroups } from '../shared/quotationGroups';
import {
  lineAmount,
  quotationTotals,
  quotationTaxOptions,
  TAX_KIND_KEYS,
  taxChoice,
  taxOptionKey,
  taxRateText,
  stripLineCost,
  QUOTATION_EXTRA_TAX_RATES,
  productTitle,
  capsParts,
  QUOTATION_CURRENCIES,
  upperText,
} from '../shared/quotation';
import { DIRECT_ORDERS_UNTIL, directOrdersOpen, dropStandIn, mirrorDirectQuotation } from '../shared/directOrders';
import { valueRevision } from '../shared/pipeline';
import { distinctTexts, memoryTerm, MEMORY_SCAN } from '../shared/memory';
import { attachedFiles, copyAttachments, withAttachments } from '../shared/pdfAttachments';
import { registerAttachmentGuard, deleteAttachmentsOf } from '../shared/attachments';
import { bookingFor, thou } from '../shared/salesOrderBooking';
import { mayRequestInvoice } from './invoiceRequests';
import { orderInvoiced, orderInvoices, orderNet } from '../shared/billingInvoice';
import {
  companyCurrency,
  formatAmount,
  formatDate,
  formatMoney,
  formatShortDate,
  renderDocument,
  statusLabel,
  type PdfTotal,
  type Signatory,
  formatQuantity,
} from '../shared/pdf';
import { renderDesigned, type DesignData, type DesignRow } from '../shared/pdfDesign';
import { salesOrderDesign, withoutCostColumns } from '../shared/salesOrderTemplate';
import {
  approvalOptions,
  approvalSlots,
  approvalStands,
  cancelOpenRequest,
  contactOf,
  contactsOf,
  onApprovalSettled,
  onApprovalReopened,
  pickWorkflow,
  routeBrief,
  submitForApproval,
  mayDecide,
  preparedAt,
  slotSignatories,
  type ApprovalSlot,
  supportersFor,
} from '../shared/approvals';
import { bracketNote, bracketed, LIST_CAP, listNotes, listReference, rangeNamed, recordNamed, scopeNamed, filterDay, choice, sendListPdf, totalLabel, ratePct } from '../shared/listPaper';
import { contentDisposition, paperFileName } from '../shared/paperName';

/**
 * SALES ORDERS — SCORO's "Create invoice", under its real name here: the
 * document that books a quotation's work in Gruntech operations
 * (2026-10-07, the owner's call; patterned on SCORO quote 8442 → invoices
 * 4622 and 4622.1).
 *
 * The rules it lives by:
 *  - Raised FROM a quotation — all of its value revision, chosen lines, or
 *    one summarised line — never from nothing. The lead → quotation → order
 *    chain is what makes the booking traceable.
 *  - One quotation, one base number: the first order takes the next number
 *    of the `sales_order` series; every later one is `<base>.1`, `<base>.2`…
 *    (progress booking), issued inside the transaction.
 *  - The money arithmetic is the quotation's own (`quotationTotals`), and
 *    cost visibility is the quotation's own rule: the author, `edit_all`, or
 *    `gops.costing.view_all` — everybody else gets the lines with the cost
 *    keys REMOVED, server-side.
 *  - An internal document: the PDF prints cost and margin to those who may
 *    see cost. It never goes to the customer — the invoice is G-FIN's.
 */

export const salesOrderRoutes = Router();
salesOrderRoutes.use(authenticate);

const d = (v: number | string | Prisma.Decimal) => new Prisma.Decimal(v);
const num = (v: Prisma.Decimal | number | null | undefined) => (v == null ? 0 : Number(v));

export function canSeeOrderCost(me: ReturnType<typeof currentUser>, ownerId: string): boolean {
  return canEditRecord(me, 'gops', 'sales_orders', ownerId) || can(me, 'gops.costing.view_all');
}

const ORDER_INCLUDE = {
  customer: { select: { id: true, code: true, name: true, tin: true, phone: true, address: true } },
  contact: { select: { id: true, name: true, position: true, email: true, phone: true, mobile: true } },
  quotation: { select: { id: true, number: true, subject: true, siteId: true, currency: true } },
  owner: { select: { id: true, name: true, email: true, position: true } },
} as const;

/** The quotation an order is booked from, with the lines of every revision — or a refusal. */
async function bookableQuotation(me: ReturnType<typeof currentUser>, quotationId: string) {
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    include: { revisions: { include: { items: { orderBy: { sortOrder: 'asc' } } } } },
  });
  if (!quotation) throw notFound('Quotation not found');
  if (!readsQuotation(me, quotation)) {
    throw forbidden('That quotation is someone else’s');
  }
  return quotation;
}

/** Totals recomputed from the lines — the only writer of an order's money. */
export async function recalcOrder(orderId: string, tx: Prisma.TransactionClient = prisma) {
  const order = await tx.salesOrder.findUniqueOrThrow({
    where: { id: orderId },
    include: { lines: { orderBy: { sortOrder: 'asc' } } },
  });
  const totals = quotationTotals({
    lines: order.lines,
    discountPct: order.discountPct,
    vatRate: order.vatRate,
    vatInclusive: order.vatInclusive,
  });
  await tx.salesOrder.update({
    where: { id: orderId },
    data: {
      subtotal: d(totals.subtotal),
      discountAmount: d(totals.discountAmount),
      vatAmount: d(totals.vatAmount),
      total: d(totals.total),
    },
  });
  return totals;
}

/** An order as the API returns it: Decimals as numbers, cost only to those who may see it. */
function presentOrder(order: Record<string, unknown>, showCost: boolean) {
  const lines = (order.lines ?? null) as Record<string, unknown>[] | null;
  const totals = lines
    ? quotationTotals({
        lines: lines as { amount: Prisma.Decimal }[],
        discountPct: order.discountPct as Prisma.Decimal,
        vatRate: order.vatRate as Prisma.Decimal,
        vatInclusive: order.vatInclusive as boolean,
      })
    : null;
  const presented: Record<string, unknown> = {
    ...order,
    discountPct: num(order.discountPct as Prisma.Decimal),
    vatRate: num(order.vatRate as Prisma.Decimal),
    subtotal: num(order.subtotal as Prisma.Decimal),
    discountAmount: num(order.discountAmount as Prisma.Decimal),
    vatAmount: num(order.vatAmount as Prisma.Decimal),
    total: num(order.total as Prisma.Decimal),
    net: totals ? totals.net : num(order.subtotal as Prisma.Decimal) - num(order.discountAmount as Prisma.Decimal),
    // The order's "Total price" — after the discount, before VAT (2026-10-12).
    ...(totals ? { netOfTax: totals.netOfTax } : {}),
  };
  if (lines) {
    presented.lines = lines.map((l, n) => {
      const line: Record<string, unknown> = {
        ...l,
        quantity: num(l.quantity as Prisma.Decimal),
        unitPrice: num(l.unitPrice as Prisma.Decimal),
        amount: num(l.amount as Prisma.Decimal),
        // What the order's page and paper show (2026-10-12): the line after
        // the discount. The editor keeps the list price and the discount.
        netUnitPrice: netUnitPrice(totals!.lines[n].netAmount, l.quantity as Prisma.Decimal, l.unitPrice as Prisma.Decimal),
        netAmount: totals!.lines[n].netAmount,
      };
      if (!showCost) return stripLineCost(line);
      const m = totals!.lines[n];
      return {
        ...line,
        unitCost: l.unitCost == null ? null : num(l.unitCost as Prisma.Decimal),
        costAmount: m.costAmount,
        margin: m.margin,
        marginPct: m.marginPct,
        netMargin: m.netMargin,
        netMarginPct: m.netMarginPct,
      };
    });
    if (showCost && totals) presented.costPanel = totals.cost;
  }
  return presented;
}

/**
 * The base number comes from the `sales_order` series once per quotation;
 * every later order on the same quotation is `<base>.<n>` — SCORO's 4622,
 * 4622.1 progress booking. Inside the caller's transaction, so a refused
 * order burns no number and two creates cannot share a suffix.
 */
async function nextOrderNumber(tx: Prisma.TransactionClient, quotationId: string): Promise<string> {
  const existing = await tx.salesOrder.findMany({
    where: { quotationId },
    select: { number: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!existing.length) return nextNumber('sales_order', tx);
  const base = existing[0].number.split('.')[0];
  const used = new Set(
    existing.map((o) => (o.number.startsWith(`${base}.`) ? Number(o.number.slice(base.length + 1)) : 0)),
  );
  let n = 1;
  while (used.has(n)) n += 1;
  return `${base}.${n}`;
}

// ── List ─────────────────────────────────────────────────────────────────────

export const SALES_ORDER_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'ISSUED', 'CANCELLED'] as const;

/**
 * Which sales orders a list query means — ONE rule for the list, its summary
 * (the status tabs' counts and the totals line) and its PDF (the quotation
 * list's pattern, 2026-10-08). `base` is everything but the status; the tabs
 * count under it, so each says what clicking it would show with the other
 * filters kept. The quotation page's Sales orders card reads the same list
 * with `?quotationId=`.
 */
export function salesOrderListWhere(
  me: ReturnType<typeof currentUser>,
  q: ReturnType<typeof listQuery>,
  /** The viewer's team (shared/team.ts) for `?scope=team`; without one the Team view is Mine. */
  team: string | null = null,
  /** `crossTeamOrderIds()` when `?crossTeam=yes` is asked. */
  crossIds: string[] | null = null,
  /** `overQuotationOrderIds()` when `?overQuotation=yes` is asked. */
  overIds: string[] | null = null,
): { base: Prisma.SalesOrderWhereInput; where: Prisma.SalesOrderWhereInput } {
  const and: Prisma.SalesOrderWhereInput[] = [];
  const readable = salesOrdersReadable(me);
  if (q.scope === 'mine') and.push({ ownerId: me.id });
  else if (readable) and.push(readable);
  // An order counts under its QUOTATION's team (2026-10-12): the team picked on the quotation, else its author's.
  if (q.scope === 'team') and.push(team ? orderTeamWhere(team) : { ownerId: me.id });
  const f = q.filters;
  if (f.customerId) and.push({ customerId: f.customerId });
  if (f.quotationId) and.push({ quotationId: f.quotationId });
  if (f.ownerId) and.push({ ownerId: f.ownerId });
  // The team the order counts under — its quotation's (2026-11-04: the Sales
  // Order report's rows open the list on it), `none` for no team at all.
  if (f.teamId === 'none') and.push({ teamId: null, quotation: { teamId: null, owner: { OR: [{ employee: null }, { employee: { industryId: null } }] } } });
  else if (f.teamId) and.push(orderTeamWhere(f.teamId));
  // Team differs from the salesperson's (2026-11-12, the owner's "fix the
  // tags": the dashboard's Sankey crossed wherever a quotation's team was not
  // the order's salesperson's) — the ids `crossTeamOrderIds()` read.
  if (f.crossTeam === 'yes') and.push({ id: { in: crossIds ?? [] } });
  else if (f.crossTeam) throw badRequest("Team differs is yes (the quotation's team is not the salesperson's)");
  // A follow-on order (2026-11-14): 4866.1, 4866.2 — SCORO's later invoices
  // on one quotation, and G-CORE's own progress bookings.
  if (f.followOn === 'yes') and.push({ number: { contains: '.' } });
  else if (f.followOn === 'no') and.push({ NOT: { number: { contains: '.' } } });
  else if (f.followOn) throw badRequest('Follow-on is yes or no');
  // Orders whose quotation is booked for more than it is worth — a re-entry
  // or a duplicate, or an addition nobody quoted.
  if (f.overQuotation === 'yes') and.push({ id: { in: overIds ?? [] } });
  else if (f.overQuotation) throw badRequest('Over its quotation is yes');
  // Booked: every order but a cancelled one — what the report counts.
  if (f.booked === 'yes') and.push({ status: { not: 'CANCELLED' } });
  else if (f.booked) throw badRequest('Booked is yes (every order but a cancelled one)');
  // The order date is a DATE: UTC-midnight edges of the days named.
  const from = filterDay(f.dateFrom, 'Date from');
  const to = filterDay(f.dateTo, 'Date to');
  if (from || to) {
    and.push({
      orderDate: {
        ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
        ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
      },
    });
  }
  // Released: the SI/BS or DR number is filled in — what finance chases.
  const RELEASED: Prisma.SalesOrderWhereInput = { OR: [{ siNumber: { not: null } }, { drNumber: { not: null } }] };
  if (f.released === 'yes') and.push(RELEASED);
  else if (f.released === 'no') and.push({ NOT: RELEASED });
  else if (f.released) throw badRequest('Released is one of SI or DR number filled in, Not yet released');
  // The rows a person ticked (mass actions); the rules above still apply.
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  if (q.search) {
    and.push({
      OR: [
        { number: { contains: q.search, mode: 'insensitive' } },
        { poNumber: { contains: q.search, mode: 'insensitive' } },
        { siNumber: { contains: q.search, mode: 'insensitive' } },
        { drNumber: { contains: q.search, mode: 'insensitive' } },
        { customer: { name: { contains: q.search, mode: 'insensitive' } } },
        { quotation: { number: { contains: q.search, mode: 'insensitive' } } },
        { quotation: { subject: { contains: q.search, mode: 'insensitive' } } },
      ],
    });
  }
  const base: Prisma.SalesOrderWhereInput = and.length ? { AND: and } : {};
  const status = choice(f.status, SALES_ORDER_STATUSES, 'Status');
  if (!status) return { base, where: base };
  return { base, where: { AND: [...and, { status }] } };
}

/**
 * The tabs' counts under `base` ('' is All), the count under `where`, and the
 * booked value: the totals of the orders `where` selects that are still
 * standing — a cancelled order books nothing (the quotation page's
 * "Booked"), so it is counted apart, never summed in.
 */
export async function salesOrderListSummary(
  base: Prisma.SalesOrderWhereInput,
  where: Prisma.SalesOrderWhereInput,
  /** `teamWhere`: the viewer's team's share of the booked value; `margin`: only where the caller may see every listed order's cost. */
  opts: { teamWhere?: Prisma.SalesOrderWhereInput | null; margin?: boolean } = {},
) {
  const LIVE: Prisma.SalesOrderWhereInput = { status: { not: 'CANCELLED' } };
  const [perStatus, live, cancelled, team, liveOrders, owned] = await Promise.all([
    prisma.salesOrder.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    prisma.salesOrder.count({ where: { AND: [where, LIVE] } }),
    prisma.salesOrder.count({ where: { AND: [where, { status: 'CANCELLED' }] } }),
    opts.teamWhere
      ? prisma.salesOrder.findMany({ where: { AND: [where, LIVE, opts.teamWhere] }, select: { total: true, quotation: { select: RATE_SELECT } } })
      : null,
    opts.margin
      ? prisma.salesOrder.findMany({
          where: { AND: [where, LIVE] },
          select: { id: true, discountPct: true, vatRate: true, vatInclusive: true, quotation: { select: RATE_SELECT } },
        })
      : null,
    // A card per team (2026-10-09): the booked value split by the team of the
    // quotation it books (2026-10-12) — picked there, else its author's.
    prisma.salesOrder.findMany({
      where: { AND: [where, LIVE] },
      select: { total: true, team: TEAM_REF_SELECT, quotation: { select: { ...RATE_SELECT, team: TEAM_REF_SELECT, owner: OWNER_TEAM_SELECT } } },
    }),
  ]);
  // In pesos: an order is in its quotation's currency, converted at the
  // quotation's own rate (shared/exchangeRates.ts, 2026-10-17).
  const centsOf = (o: { total: Prisma.Decimal; quotation: { currency: string; exchangeRate: Prisma.Decimal | null } }) =>
    Math.round(inBase(num(o.total), o.quotation) * 100);
  const liveCents = owned.reduce((t, o) => t + centsOf(o), 0);
  const teams = await teamShares(owned.map((o) => ({ team: orderTeamOf(o), cents: centsOf(o) })));
  // The totals row's margin: every live order with a costed line, the row's
  // own figure summed, against the orders' sums without tax (the quotation
  // list's rule, over SalesOrderLine).
  let margin: { amount: number; pct: number | null; costed: number } | undefined;
  if (liveOrders) {
    const sums = liveOrders.length
      ? await prisma.salesOrderLine.groupBy({
          by: ['orderId'],
          where: { orderId: { in: liveOrders.map((o) => o.id) }, isHeading: false },
          _sum: { amount: true, costAmount: true },
          _count: { costAmount: true },
        })
      : [];
    let marginCents = 0;
    let netCents = 0;
    let costed = 0;
    for (const s of sums) {
      if (!s._count.costAmount) continue;
      const o = liveOrders.find((x) => x.id === s.orderId)!;
      const t = quotationTotals({
        lines: [{ amount: s._sum.amount ?? 0, costAmount: s._sum.costAmount ?? 0 }],
        discountPct: o.discountPct,
        vatRate: o.vatRate,
        vatInclusive: o.vatInclusive,
      });
      const rate = rateOf(o.quotation);
      marginCents += Math.round(t.cost.totalMargin * rate * 100);
      netCents += Math.round(t.netOfTax * rate * 100);
      costed++;
    }
    margin = { amount: marginCents / 100, pct: netCents > 0 ? Math.round((marginCents / netCents) * 1000) / 10 : null, costed };
  }
  const tabCounts: Record<string, number> = { '': 0 };
  for (const st of SALES_ORDER_STATUSES) tabCounts[st] = 0;
  for (const r of perStatus) {
    tabCounts[r.status] = r._count._all;
    tabCounts[''] += r._count._all;
  }
  return {
    tabCounts,
    count: live + cancelled,
    value: liveCents / 100,
    cancelledCount: cancelled,
    teams,
    ...(team ? { team: { count: team.length, value: team.reduce((t, o) => t + centsOf(o), 0) / 100 } } : {}),
    ...(margin ? { margin } : {}),
  };
}

/**
 * Orders whose team — the quotation's tag, else its author's team — is not
 * their salesperson's own team, where the salesperson has one. A column
 * compared across three tables, which a Prisma where cannot say.
 */
/**
 * The live orders of every quotation whose live orders together come to more
 * than the quotation is worth (its approved revision, else its latest) — a
 * peso of tolerance for rounding.
 */
export async function overQuotationOrderIds(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT so.id
      FROM "SalesOrder" so
      JOIN (
        SELECT o."quotationId" AS qid, SUM(o.total) AS booked
          FROM "SalesOrder" o
         WHERE o.status <> 'CANCELLED'
         GROUP BY o."quotationId"
      ) b ON b.qid = so."quotationId"
      JOIN LATERAL (
        SELECT r.total
          FROM "QuotationRevision" r
         WHERE r."quotationId" = so."quotationId"
         ORDER BY (r.status = 'APPROVED') DESC, r.revision DESC
         LIMIT 1
      ) v ON TRUE
     WHERE so.status <> 'CANCELLED'
       AND b.booked > v.total + 1`;
  return rows.map((r) => r.id);
}

/** The main order's number of a follow-on (`4866.1` → `4866`); null when it is not one. */
export function mainOrderNumber(number: string): string | null {
  const m = /^(.+)\.\d+$/.exec(number);
  return m ? m[1] : null;
}

/**
 * What a list row says beyond the order itself (2026-11-14, the owner's
 * question on 4866 by one salesperson and 4866.1 by another): its team, the
 * main order a follow-on hangs on and who booked that, and how much of the
 * order books lines OF ITS QUOTATION against how much is additional — lines
 * that answer no quotation line. The quotation is never changed by either.
 */
async function rowExtras(rows: { id: string; number: string; quotationId: string; teamId: string | null; total: Prisma.Decimal }[]) {
  const ids = rows.map((r) => r.id);
  const mains = [...new Set(rows.map((r) => mainOrderNumber(r.number)).filter((n): n is string => !!n))];
  const teamIds = [...new Set(rows.map((r) => r.teamId).filter((t): t is string => !!t))];
  const invoicesOf = await orderInvoices(prisma, ids);
  const [lines, mainRows, teams] = await Promise.all([
    ids.length
      ? prisma.salesOrderLine.findMany({ where: { orderId: { in: ids }, isHeading: false }, select: { orderId: true, amount: true, quotationItemId: true, bookedItems: true } })
      : [],
    mains.length ? prisma.salesOrder.findMany({ where: { number: { in: mains } }, select: { id: true, number: true, quotationId: true, owner: { select: { id: true, name: true } } } }) : [],
    teamIds.length ? prisma.industry.findMany({ where: { id: { in: teamIds } }, select: { id: true, code: true, name: true } }) : [],
  ]);
  const cents = (v: Prisma.Decimal | number) => Math.round(Number(v) * 100);
  return new Map(
    rows.map((r) => {
      const mine = lines.filter((l) => l.orderId === r.id);
      const all = mine.reduce((s, l) => s + cents(l.amount), 0);
      const linked = mine.filter((l) => l.quotationItemId || (Array.isArray(l.bookedItems) && l.bookedItems.length)).reduce((s, l) => s + cents(l.amount), 0);
      const total = cents(r.total);
      // The order's total (after its discount and tax) split as its lines split.
      const fromQuotation = all > 0 ? Math.round((total * linked) / all) : total;
      const mainNo = mainOrderNumber(r.number);
      const main = mainNo ? mainRows.find((m) => m.number === mainNo && m.quotationId === r.quotationId) : null;
      return [
        r.id,
        {
          team: teams.find((t) => t.id === r.teamId) ?? null,
          followOnOf: mainNo ? { number: mainNo, id: main?.id ?? null, owner: main?.owner ?? null } : null,
          fromQuotation: fromQuotation / 100,
          additional: (total - fromQuotation) / 100,
          // Before VAT, each order's own share of its invoices (2026-11-14) — the tally on the quotation's card.
          invoiced: invoicesOf.filter((i) => i.salesOrderId === r.id).reduce((s, i) => s + cents(i.amount), 0) / 100,
          collected: invoicesOf.filter((i) => i.salesOrderId === r.id).reduce((s, i) => s + cents(i.collected), 0) / 100,
          invoiceNumbers: invoicesOf.filter((i) => i.salesOrderId === r.id).map((i) => i.siNumber ?? i.number),
        },
      ] as const;
    }),
  );
}

export async function crossTeamOrderIds(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT so.id
      FROM "SalesOrder" so
      JOIN "Quotation" q ON q.id = so."quotationId"
      LEFT JOIN "Employee" qe ON qe."userId" = q."ownerId"
      JOIN "Employee" oe ON oe."userId" = so."ownerId"
     WHERE oe."industryId" IS NOT NULL
       AND COALESCE(so."teamId", q."teamId", qe."industryId") IS DISTINCT FROM oe."industryId"`;
  return rows.map((r) => r.id);
}

/**
 * Put an order under its SALESPERSON's team (2026-11-12, the owner's "fix the
 * tags", then "each order its own team"): the order's own team becomes its
 * owner's, and the order's invoices credited to the old team follow. The Sales
 * Order list's "Set team to the salesperson's" sends it per ticked order.
 */
salesOrderRoutes.post(
  '/:id/retag-team',
  requireAny('gops.sales_orders.edit_all', 'gops.quotations.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const order = await prisma.salesOrder.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        number: true,
        owner: { select: { name: true, employee: { select: { industry: { select: { id: true, code: true } } } } } },
        team: TEAM_REF_SELECT,
        quotation: { select: { id: true, number: true, team: TEAM_REF_SELECT, owner: OWNER_TEAM_SELECT } },
      },
    });
    if (!order) throw notFound('Sales order not found');
    const target = order.owner.employee?.industry ?? null;
    if (!target) throw badRequest(`${order.owner.name} has no team — set it on Admin › Users first`);
    const before = orderTeamOf(order);
    if (before?.id === target.id && order.team) return res.json({ changed: false, team: target.code });
    // The ORDER's own team (2026-11-12, "each order its own team"): the
    // quotation is left as it is — another salesperson's order may book it.
    await prisma.$transaction(async (tx) => {
      await tx.salesOrder.update({ where: { id: order.id }, data: { teamId: target.id } });
      const invoices = before && before.id !== target.id
        ? await tx.invoice.updateMany({ where: { salesOrderId: order.id, teamId: before.id }, data: { teamId: target.id } })
        : { count: 0 };
      await audit(
        {
          entityType: 'sales_order',
          entityId: order.id,
          action: 'UPDATED',
          summary: `Team ${before?.code ?? 'none'} → ${target.code}, the salesperson's (${order.owner.name})${invoices.count ? `; ${invoices.count} invoice(s) followed` : ''}`,
          before: { teamId: before?.id ?? null },
          after: { teamId: target.id, invoices: invoices.count },
          actorId: me.id,
        },
        undefined,
        tx,
      );
    });
    res.json({ changed: true, team: target.code });
  }),
);

const SO_SORTS = ['number', 'orderDate', 'total', 'createdAt'];

function salesOrderOrderBy(q: ReturnType<typeof listQuery>): Prisma.SalesOrderOrderByWithRelationInput {
  if (q.sort === 'customer') return { customer: { name: q.dir } };
  return orderBy(q, SO_SORTS, { createdAt: 'desc' });
}

salesOrderRoutes.get(
  '/',
  requireAny('gops.sales_orders.view_all', 'gops.sales_orders.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const team = await teamOf(me.id);
    const cross = q.filters.crossTeam === 'yes' ? await crossTeamOrderIds() : null;
    const over = q.filters.overQuotation === 'yes' ? await overQuotationOrderIds() : null;
    const { base, where } = salesOrderListWhere(me, q, team?.id ?? null, cross, over);

    const [rows, total, summary] = await Promise.all([
      prisma.salesOrder.findMany({
        where,
        include: ORDER_INCLUDE,
        orderBy: salesOrderOrderBy(q),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.salesOrder.count({ where }),
      salesOrderListSummary(base, where, {
        teamWhere: team ? orderTeamWhere(team.id) : null,
        margin:
          me.isSuperAdmin ||
          me.permissions.has('gops.sales_orders.edit_all') ||
          me.permissions.has('gops.costing.view_all') ||
          !me.permissions.has('gops.sales_orders.view_all') ||
          q.scope === 'mine',
      }),
    ]);

    // Margin, only where the caller may see this order's cost — the
    // quotation's rule — off the order's own lines.
    const costed = rows.filter((r) => canSeeOrderCost(me, r.ownerId)).map((r) => r.id);
    const lines = costed.length
      ? await prisma.salesOrderLine.findMany({
          where: { orderId: { in: costed } },
          select: { orderId: true, amount: true, costAmount: true, providerUserId: true, providerSupplierId: true, isHeading: true },
        })
      : [];

    const extras = await rowExtras(rows);
    res.json({
      ...listResult(
        rows.map((r) => {
          let margin: { amount: number; pct: number | null; costedLines: number; lineCount: number } | null = null;
          if (costed.includes(r.id)) {
            const t = quotationTotals({
              lines: lines.filter((l) => l.orderId === r.id),
              discountPct: r.discountPct,
              vatRate: r.vatRate,
              vatInclusive: r.vatInclusive,
            });
            if (t.cost.costedLines > 0) {
              margin = { amount: t.cost.totalMargin, pct: t.cost.totalMarginPct, costedLines: t.cost.costedLines, lineCount: t.cost.lineCount };
            }
          }
          return { ...presentOrder(r as unknown as Record<string, unknown>, false), margin, ...extras.get(r.id) };
        }),
        total,
        q,
      ),
      summary,
    });
  }),
);

/**
 * The sales order list on paper — the list as filtered, through
 * `salesOrderListWhere`, so the paper is the screen (or, with `?ids=`, the
 * rows ticked). Totals and value only, never cost: a list leaves the
 * building more easily than an order does. Capped at 1,000 rows, audited,
 * declared above `/:id`.
 */
salesOrderRoutes.get(
  '/pdf',
  requireAny('gops.sales_orders.view_all', 'gops.sales_orders.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const team = await teamOf(me.id);
    const cross = q.filters.crossTeam === 'yes' ? await crossTeamOrderIds() : null;
    const over = q.filters.overQuotation === 'yes' ? await overQuotationOrderIds() : null;
    const { base, where } = salesOrderListWhere(me, q, team?.id ?? null, cross, over);
    const f = q.filters;
    const [rows, summary, currency, customer, owner, quotation] = await Promise.all([
      prisma.salesOrder.findMany({
        where,
        include: { customer: { select: { name: true } }, quotation: { select: { number: true, subject: true, currency: true } }, owner: { select: { name: true } } },
        orderBy: salesOrderOrderBy(q),
        take: LIST_CAP,
      }),
      salesOrderListSummary(base, where),
      companyCurrency(),
      recordNamed('customer', f.customerId),
      recordNamed('person', f.ownerId, 'booked by'),
      f.quotationId ? prisma.quotation.findUnique({ where: { id: f.quotationId }, select: { number: true } }) : null,
    ]);
    // "12 sales orders", or "first 1,000 of 1,234 sales orders printed" when
    // the cap bit — then every filter `salesOrderListWhere` applied, by name.
    const reference = listReference(summary.count, rows.length, ['sales order', 'sales orders'], [
      q.search ? `search "${q.search}"` : null,
      f.status ? `status ${statusLabel(f.status)}` : null,
      customer,
      owner,
      f.quotationId ? `quotation ${quotation?.number ?? 'not found'}` : null,
      rangeNamed('dated', f.dateFrom, f.dateTo),
      f.released === 'yes' ? 'released' : f.released === 'no' ? 'not yet released' : null,
      f.teamId === 'none' ? 'no team' : f.teamId ? `team ${(await prisma.industry.findUnique({ where: { id: f.teamId }, select: { code: true } }))?.code ?? 'not found'}` : null,
      f.booked === 'yes' ? 'booked (not cancelled)' : null,
      scopeNamed(q.scope, team, !me.isSuperAdmin && !me.permissions.has('gops.sales_orders.view_all')),
      f.ids ? 'the rows selected' : null,
    ]);

    // The Sales list pattern, the screen's own heads: Number · Quotation ·
    // Customer · Status · the references · the figure · who booked it · the
    // date. Nine columns: landscape, each sized from what it holds (rule 6).
    // Value, never cost. The money block is the booked value — the orders
    // still standing, over every order the filter matched; a cancelled
    // order's figure prints in brackets and is never summed, which the note
    // under it says.
    const pdf = await renderDocument({
      title: 'Sales Orders',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Quotation', 'Customer', 'Status', 'PO', 'SI / DR', `Total (${currency})`, 'Booked by', 'Date'],
          align: ['left', 'left', 'left', 'left', 'left', 'left', 'right', 'left', 'left'],
          rows: rows.map((r) => [
            r.number,
            { title: r.quotation.subject, body: r.quotation.number },
            r.customer.name,
            statusLabel(r.status),
            r.poNumber ?? '',
            [r.siNumber, r.drNumber].filter(Boolean).join(' / '),
            bracketed(`${r.quotation.currency !== currency ? `${r.quotation.currency} ` : ''}${formatAmount(num(r.total))}`, r.status !== 'CANCELLED'),
            r.owner.name,
            formatShortDate(r.orderDate),
          ]),
        },
        { kind: 'totals', rows: [{ label: totalLabel('Total booked', summary.count, rows.length), value: formatMoney(summary.value, currency), bold: true }] },
        ...listNotes([bracketNote(summary.cancelledCount, ['cancelled order', 'cancelled orders'])]),
      ],
    });

    await audit(
      { entityType: 'sales_order', entityId: 'list', action: 'EXPORTED', summary: `Exported the sales orders list as PDF (${rows.length} order(s))` },
      req,
    );
    sendListPdf(res, pdf, 'sales-orders.pdf');
  }),
);

// What is left to book on a quotation — the Create Sales Order panel's
// table (SCORO's "Create invoice"). Above /:id, which would take "booking"
// for an order. No cost in it.
salesOrderRoutes.get(
  '/booking',
  requireAny('gops.sales_orders.create', 'gops.sales_orders.view_all', 'gops.sales_orders.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const quotationId = String(req.query.quotationId ?? '');
    if (!quotationId) throw badRequest('Which quotation?');
    const quotation = await bookableQuotation(me, quotationId);
    const booking = await bookingFor(quotation);
    if (!booking) throw badRequest('That quotation has no revision yet');
    res.json({ quotationId: quotation.id, number: quotation.number, subject: quotation.subject, ...booking });
  }),
);

// ── One order ────────────────────────────────────────────────────────────────

/**
 * What the order editor's boxes offer as they are typed (2026-10-12, the
 * owner's call: memory in every box) — the comment, the payment method and a
 * line's description and unit, newest first: from the orders the caller may
 * read, and for a line also from the quotations they may read (an order's
 * lines come from quotations). Values only; an unknown field is a 400.
 * Declared above `/:id`.
 */
const ORDER_MEMORY_FIELDS = ['comment', 'paymentMethod', 'description', 'unit'] as const;

salesOrderRoutes.get(
  '/suggest/fields',
  requireAny('gops.sales_orders.create', 'gops.sales_orders.edit_own', 'gops.sales_orders.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const field = choice(String(req.query.field ?? '') || undefined, ORDER_MEMORY_FIELDS, 'Field', (f) => f);
    if (!field) throw badRequest(`Field is one of ${ORDER_MEMORY_FIELDS.join(', ')}`);
    const q = memoryTerm(req.query.q);
    const orders: Prisma.SalesOrderWhereInput = salesOrdersReadable(me) ?? {};
    const quotations: Prisma.QuotationWhereInput = quotationsReadable(me) ?? {};
    const contains = q ? { contains: q, mode: 'insensitive' as const } : {};

    if (field === 'comment' || field === 'paymentMethod') {
      const rows = await prisma.salesOrder.findMany({
        where: { ...orders, [field]: { not: null, ...contains } },
        select: { comment: true, paymentMethod: true },
        orderBy: { updatedAt: 'desc' },
        take: MEMORY_SCAN,
      });
      res.json(distinctTexts(rows.map((r) => r[field]), q));
      return;
    }
    const where = { isHeading: false, [field]: { not: '', ...contains } };
    const [own, quoted] = await Promise.all([
      prisma.salesOrderLine.findMany({
        where: { ...where, order: orders },
        select: { description: true, unit: true },
        orderBy: { order: { updatedAt: 'desc' } },
        take: MEMORY_SCAN,
      }),
      prisma.quotationItem.findMany({
        where: { ...where, revision: { quotation: quotations } },
        select: { description: true, unit: true },
        orderBy: { revision: { createdAt: 'desc' } },
        take: MEMORY_SCAN,
      }),
    ]);
    res.json(distinctTexts([...own, ...quoted].map((r) => r[field]), q));
  }),
);

salesOrderRoutes.get(
  '/:id',
  requireAnyOrDecider('gops.sales_orders.view_all', 'gops.sales_orders.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const order = await prisma.salesOrder.findUnique({
      where: { id: req.params.id },
      include: {
        ...ORDER_INCLUDE,
        lines: {
          orderBy: { sortOrder: 'asc' },
          include: {
            providerSupplier: { select: { id: true, name: true } },
            providerUser: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!order) throw notFound('Sales order not found');
    await assertOrderVisible(me, order, res.locals.deciderOnly === true);
    const showCost = canSeeOrderCost(me, order.ownerId);
    // Approval (2026-10-07, the owner's call): a fixed approver and an
    // optional one, both data in Admin › Approval Workflows. With a route
    // active the order is submitted, not issued; the page names who decides.
    const total = num(order.total);
    const fromScoro = await importedFromScoro(order.id);
    const workflow = fromScoro ? null : await pickWorkflow('sales_order', total, { requesterId: me.id });
    const options = order.status === 'DRAFT' && workflow ? await approvalOptions('sales_order', total) : [];
    const approvalRoutes =
      order.status === 'DRAFT' && workflow
        ? {
            standard: await routeBrief('sales_order', total, me.id),
            options: await Promise.all(options.map(async (o) => ({ id: o.id, route: await routeBrief('sales_order', total, me.id, o.id) }))),
          }
        : null;
    // The editor's Tax dropdown: the quotation's choices, and the rate this
    // order was created with should Settings have moved since.
    const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
    const taxOptions = quotationTaxOptions(company ? num(company.vatRate) : 0.12);
    const ownRate = num(order.vatRate);
    const ownKey = taxOptionKey(ownRate, order.taxKind);
    if (!taxOptions.some((o) => o.key === ownKey)) {
      taxOptions.push({ key: ownKey, rate: ownRate, taxKind: order.taxKind ?? null, label: `${Number((ownRate * 100).toFixed(2))}% (this order)` });
    }
    res.json({
      ...presentOrder(order as unknown as Record<string, unknown>, showCost),
      canEdit: canEditRecord(me, 'gops', 'sales_orders', order.ownerId),
      /** May type the SI / BS and DR numbers — the editor, or the Back Support handling its team. */
      canRelease: order.status !== 'CANCELLED' && (await mayReleaseOrder(me, order)),
      canPurge: mayPurgeOrder(me, order.ownerId),
      canSeeCost: showCost,
      taxOptions,
      needsApproval: !!workflow,
      importedFromScoro: fromScoro,
      approvalOptions: options,
      approvalRoutes,
      invoicing: await orderInvoicing(me, order),
      purchasing: await orderPurchasing(me, order, showCost),
    });
  }),
);

/**
 * What was bought for the order with no project (2026-10-21): the purchase
 * requests and orders of kind SALES_ORDER on it, and — for a viewer who may
 * see its cost — `salesOrderSpend`: the quoted cost against what is
 * requested, committed and incurred, and what that leaves. `canRequest` is
 * the purchase request's own create right on an issued order.
 */
async function orderPurchasing(me: ReturnType<typeof currentUser>, order: { id: string; status: string }, showCost: boolean) {
  const [requests, orders] = await Promise.all([
    prisma.purchaseRequest.findMany({
      where: { salesOrderId: order.id, kind: 'SALES_ORDER' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, number: true, status: true, purpose: true, items: { select: { estimatedAmount: true } } },
    }),
    prisma.purchaseOrder.findMany({
      where: { salesOrderId: order.id, kind: 'SALES_ORDER' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, number: true, status: true, total: true, currency: true, supplier: { select: { name: true } } },
    }),
  ]);
  return {
    canRequest: order.status === 'ISSUED' && can(me, 'gchain.purchase_requests.create'),
    canOrder: order.status === 'ISSUED' && can(me, 'gchain.purchase_orders.create'),
    spend: showCost ? await salesOrderSpend(order.id) : null,
    // Reimbursements charged to it (2026-12-24) — part of its cost, so shown with it.
    claims: showCost ? await orderClaims(order.id) : [],
    requests: requests.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      purpose: r.purpose,
      estimated: Math.round(r.items.reduce((s, i) => s + num(i.estimatedAmount), 0) * 100) / 100,
    })),
    orders: orders.map((o) => ({ id: o.id, number: o.number, status: o.status, supplier: o.supplier.name, total: num(o.total), currency: o.currency })),
  };
}

/**
 * After the order is issued, its invoicing (2026-10-16, the owner's call:
 * "after Sales Order, route to invoice request"): the invoice requests and
 * invoices on it, what is left to invoice before VAT, and whether the viewer
 * may ask for one — the request route's own rule, `mayRequestInvoice`.
 */
async function orderInvoicing(me: ReturnType<typeof currentUser>, order: { id: string; status: string; total: Prisma.Decimal; vatAmount: Prisma.Decimal }) {
  const [requests, invoices, invoiced] = await Promise.all([
    prisma.invoiceRequest.findMany({
      // Its own requests, and the batch requests that bill it with other orders (2026-11-14).
      where: { OR: [{ salesOrderId: order.id }, { parts: { some: { salesOrderId: order.id } } }] },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, number: true, status: true, grossAmount: true,
        progressBilling: { select: { number: true, grossAmount: true } },
        invoice: { select: { id: true, number: true } },
        parts: { select: { salesOrderId: true, amount: true } },
      },
    }),
    // Each invoice with THIS order's share of it; cancelled ones listed, as before.
    can(me, 'gfin.ar.view_all') ? orderInvoices(prisma, [order.id], { includeCancelled: true }) : Promise.resolve([]),
    orderInvoiced(prisma, order.id),
  ]);
  const net = orderNet(order);
  return {
    net,
    invoiced,
    left: Math.max(0, Math.round((net - invoiced) * 100) / 100),
    canRequest: order.status === 'ISSUED' && (await mayRequestInvoice(me, { salesOrderId: order.id })),
    seesRequests: me.isSuperAdmin || can(me, 'gfin.invoice_requests.view_all') || can(me, 'gfin.invoice_requests.view_own'),
    requests: requests.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      billing: r.progressBilling?.number ?? null,
      // A batch request: this order's part of it, and how many orders it bills.
      grossAmount: r.parts.length ? num(r.parts.find((p) => p.salesOrderId === order.id)?.amount ?? 0) : num(r.progressBilling?.grossAmount ?? r.grossAmount),
      withOrders: r.parts.length || null,
      invoice: r.invoice,
    })),
    invoices: invoices
      .slice()
      .reverse()
      .map((i) => ({ id: i.id, number: i.number, siNumber: i.siNumber, status: i.status, invoiceDate: i.invoiceDate, grossAmount: i.amount, wholeGross: i.grossAmount, netCollectible: i.netCollectible })),
  };
}

// ── Create WITHOUT a quotation (temporary, 2026) ─────────────────────────────

/** Whether the "without a quotation" door is still open, and until when. */
salesOrderRoutes.get(
  '/direct/open',
  require_('gops.sales_orders.create'),
  handler(async (_req, res) => {
    res.json({ open: directOrdersOpen(), until: DIRECT_ORDERS_UNTIL, currency: await companyCurrency(), currencies: QUOTATION_CURRENCIES });
  }),
);

const directSchema = z.object({
  customerId: z.string().min(1),
  contactId: z.string().optional().nullable(),
  /** What the order is for — the stand-in quotation's name. */
  subject: z.string().trim().min(2).max(300),
  teamId: z.string().optional().nullable(),
  currency: z.string().trim().length(3).optional(),
  exchangeRate: z.number().positive().optional().nullable(),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  poNumber: z.string().trim().max(120).optional().nullable(),
  /** SCORO's own number for the order, typed by hand (2026-11-08); blank takes the next G-CORE number. */
  orderNumber: z.string().trim().max(60).optional().nullable(),
  /** SCORO's quotation number for the deal, typed by hand; blank is "Q-<order number>". */
  quotationNumber: z.string().trim().max(60).optional().nullable(),
});

/** A number as typed: letters, digits and . - / _ only. */
const TYPED_NUMBER = /^[A-Za-z0-9][A-Za-z0-9.\-/_]*$/;

/**
 * A DRAFT sales order with no quotation behind it (2026-11-08, the owner's
 * call for the SCORO migration; until `DIRECT_ORDERS_UNTIL`). Makes the
 * stand-in quotation and the empty order in one transaction; the person adds
 * the lines on the order editor, which mirrors them onto the stand-in
 * (shared/directOrders.ts). The order then goes for approval as any other.
 */
salesOrderRoutes.post(
  '/direct',
  require_('gops.sales_orders.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    if (!directOrdersOpen()) {
      throw badRequest(`Entering a sales order without a quotation closed on ${DIRECT_ORDERS_UNTIL} — raise it from a quotation`);
    }
    const body = parseBody(directSchema, req.body);
    const customer = await prisma.customer.findUnique({ where: { id: body.customerId }, select: { id: true, name: true } });
    if (!customer) throw badRequest('That customer is not on file');
    if (body.contactId && !(await prisma.customerContact.findFirst({ where: { id: body.contactId, customerId: customer.id }, select: { id: true } }))) {
      throw badRequest('That contact person is not one of the customer’s');
    }
    const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
    const home = await companyCurrency();
    const currency = (body.currency ?? home).toUpperCase();
    if (!QUOTATION_CURRENCIES.some((c) => c.code === currency)) throw badRequest(`${currency} is not a currency G-CORE quotes in`);
    let teamId: string | null = null;
    if (body.teamId) {
      const team = await prisma.industry.findFirst({ where: { id: body.teamId, isActive: true }, select: { id: true } });
      if (!team) throw badRequest('teamId: that team was not found or is switched off');
      teamId = team.id;
    } else {
      teamId = (await teamOf(me.id))?.id ?? null;
    }
    const today = manilaDate(new Date());
    const orderDate = body.orderDate ? new Date(`${body.orderDate}T00:00:00Z`) : today;
    if (orderDate.getTime() > today.getTime()) throw badRequest('The order date cannot be a day to come');
    const vatRate = company?.vatRate ?? d(0.12);

    // SCORO's own numbers, typed by hand (2026-11-08, the owner's call): each
    // checked for its shape and, case-blind, against what G-CORE already holds
    // before anything is written, so a refusal burns no number.
    const typedOrder = body.orderNumber?.trim() || null;
    const typedQuote = body.quotationNumber?.trim() || null;
    for (const [label, value] of [['Sales order no.', typedOrder], ['Quotation no.', typedQuote]] as const) {
      if (value && !TYPED_NUMBER.test(value)) throw badRequest(`${label}: letters, digits and . - / _ only`);
    }
    if (typedOrder) {
      const taken = await prisma.salesOrder.findFirst({ where: { number: { equals: typedOrder, mode: 'insensitive' } }, select: { number: true } });
      if (taken) throw badRequest(`Sales order ${taken.number} is already in G-CORE — open it instead of entering it again`);
    }
    if (typedQuote) {
      const taken = await prisma.quotation.findFirst({ where: { number: { equals: typedQuote, mode: 'insensitive' } }, select: { number: true, directOrder: true } });
      if (taken) {
        throw badRequest(
          taken.directOrder
            ? `Quotation no. ${taken.number} is already behind another sales order entered without a quotation — open that order, or type the number SCORO gave this one`
            : `Quotation ${taken.number} is already in G-CORE — raise the sales order from it (Sales Orders › + New sales order, then pick it) instead`,
        );
      }
    }

    const order = await prisma.$transaction(async (tx) => {
      const number = typedOrder ?? (await nextNumber('sales_order', tx));
      // A typed number that fits G-CORE's own pattern raises its series, so
      // an automatic number never repeats it; one outside the pattern moves nothing.
      if (typedOrder) await setCounter('sales_order', typedOrder.split('.')[0], tx, { mode: 'raise' });
      if (typedQuote) await setCounter('quotation', typedQuote, tx, { mode: 'raise' });
      const quotation = await tx.quotation.create({
        data: {
          number: typedQuote ?? `Q-${number}`,
          directOrder: true,
          customerId: customer.id,
          contactId: body.contactId || null,
          ownerId: me.id,
          subject: upperText(body.subject),
          outcome: 'WON',
          probability: 100,
          decidedAt: new Date(),
          currency,
          exchangeRate: currency === home ? null : storedRate(currency, body.exchangeRate ?? null, await exchangeRates(tx)),
          teamId,
          revisions: { create: [{ revision: 0, status: 'APPROVED', vatRate, discountPct: d(0), prNumber: body.poNumber || null }] },
        },
      });
      return tx.salesOrder.create({
        data: {
          number,
          quotationId: quotation.id,
          customerId: customer.id,
          contactId: body.contactId || null,
          ownerId: me.id,
          teamId: (await teamForNewOrder(me.id, quotation.id, tx)) ?? teamId ?? null,
          orderDate,
          poNumber: body.poNumber || null,
          discountPct: d(0),
          vatRate,
          vatInclusive: false,
        },
        include: { quotation: { select: { number: true } } },
      });
    });
    await audit(
      {
        entityType: 'sales_order',
        entityId: order.id,
        action: 'CREATED',
        summary: `Created sales order ${order.number} for ${customer.name} without a quotation (stand-in ${order.quotation.number}${typedOrder || typedQuote ? ', SCORO numbers typed' : ''}; the SCORO migration, open until ${DIRECT_ORDERS_UNTIL})`,
      },
      req,
    );
    res.status(201).json({ id: order.id, number: order.number });
  }),
);

// ── Create from a quotation ──────────────────────────────────────────────────

const createSchema = z.object({
  quotationId: z.string().min(1),
  /**
   * SCORO's choices. `lines` (or the older `partial`) books the lines named,
   * at the quantities given; `all` books what is left of every line;
   * `summary` books the selection — or what is left — as one line worth it.
   */
  mode: z.enum(['all', 'partial', 'lines', 'summary']).default('all'),
  /** The quotation lines to book, each at a quantity no more than is left of it. */
  lines: z.array(z.object({ id: z.string().min(1), quantity: z.number().positive().max(1_000_000_000) })).max(500).optional(),
  /** The older shape: these lines, at what is left of each. */
  lineIds: z.array(z.string()).max(500).optional(),
});

salesOrderRoutes.post(
  '/',
  require_('gops.sales_orders.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(createSchema, req.body);
    const quotation = await bookableQuotation(me, body.quotationId);
    const revision = valueRevision(quotation.revisions);
    if (!revision) throw badRequest('That quotation has no revision yet');
    if (!revision.items.some((i) => !i.isHeading)) throw badRequest('That quotation has no lines to book');

    // What is left of each line, read in the creating transaction so two
    // bookings of the same line cannot both pass.
    const order = await prisma.$transaction(async (tx) => {
      const booking = (await bookingFor(quotation, tx))!;
      const left = new Map(booking.lines.map((l) => [l.id, l]));
      const byId = new Map(revision.items.map((i) => [i.id, i]));
      type Pick = { item: (typeof revision.items)[number]; quantity: number };
      let picks: Pick[];
      if (body.lines) {
        picks = body.lines.map((p) => {
          const item = byId.get(p.id);
          const line = left.get(p.id);
          if (!item || !line || item.isHeading) throw badRequest('That line is not on the quotation’s value revision');
          if (p.quantity > line.available + 0.0005) {
            throw badRequest(
              `Only ${line.available} ${item.unit} of “${(item.title ?? '').trim() || item.description}” is left to book — ${line.booked} ${item.unit} of ${line.quantity} already booked`,
            );
          }
          return { item, quantity: thou(p.quantity) };
        });
      } else {
        const wanted = body.lineIds ? revision.items.filter((i) => body.lineIds!.includes(i.id)) : revision.items;
        picks = wanted
          .filter((i) => !i.isHeading)
          .map((i) => ({ item: i, quantity: left.get(i.id)?.available ?? 0 }))
          .filter((p) => p.quantity > 0);
        if (body.lineIds && !wanted.some((i) => !i.isHeading)) throw badRequest('Pick at least one line to book');
      }
      picks = picks.filter((p) => p.quantity > 0);
      if (!picks.length) throw badRequest('Nothing is left to book on this quotation — every line is already on a sales order');

      // The selection's own money, through the quotation's arithmetic: its
      // discount, its tax — a summary line is worth the selection net.
      const pickedLines = picks.map((p) => ({
        amount: lineAmount(p.quantity, p.item.unitPrice),
        costAmount: p.item.unitCost == null ? null : lineAmount(p.quantity, p.item.unitCost),
        providerUserId: p.item.providerUserId,
        providerSupplierId: p.item.providerSupplierId,
        isHeading: false,
      }));
      const selection = quotationTotals({
        lines: pickedLines,
        discountPct: revision.discountPct,
        vatRate: revision.vatRate,
        vatInclusive: revision.vatInclusive,
      });

      // The subheadings over the picked lines come along; empty sections do not.
      const pickedIds = new Set(picks.map((p) => p.item.id));
      const rows: { item: (typeof revision.items)[number]; quantity: number }[] = [];
      let heading: (typeof revision.items)[number] | null = null;
      for (const i of revision.items) {
        if (i.isHeading) {
          heading = i;
          continue;
        }
        if (!pickedIds.has(i.id)) continue;
        if (heading) {
          rows.push({ item: heading, quantity: 0 });
          heading = null;
        }
        rows.push(picks.find((p) => p.item.id === i.id)!);
      }

      const number = await nextOrderNumber(tx, quotation.id);
      const created = await tx.salesOrder.create({
        data: {
          number,
          quotationId: quotation.id,
          customerId: quotation.customerId,
          contactId: quotation.contactId,
          ownerId: me.id,
          teamId: await teamForNewOrder(me.id, quotation.id, tx),
          orderDate: manilaDate(new Date()),
          poNumber: revision.prNumber ?? null,
          // A summary line already carries the discount inside its one price.
          discountPct: body.mode === 'summary' ? d(0) : revision.discountPct,
          vatRate: revision.vatRate,
          taxKind: revision.taxKind ?? null,
          vatInclusive: revision.vatInclusive,
          lines: {
            create:
              body.mode === 'summary'
                ? [
                    {
                      title: quotation.subject,
                      description: `Per quotation ${quotation.number} R${revision.revision} — ${picks.length} line${picks.length === 1 ? '' : 's'}`,
                      quantity: d(1),
                      unit: 'lot',
                      unitPrice: d(selection.net),
                      amount: d(selection.net),
                      sortOrder: 0,
                      unitCost: d(selection.cost.totalCost),
                      costAmount: d(selection.cost.totalCost),
                      bookedItems: picks.map((p) => ({ quotationItemId: p.item.id, quantity: p.quantity })),
                    },
                  ]
                : rows.map(({ item: i, quantity }, n) =>
                    i.isHeading
                      ? { title: i.title, description: '', isHeading: true, quantity: d(0), unit: i.unit, unitPrice: d(0), amount: d(0), sortOrder: n }
                      : {
                          group: i.group,
                          title: i.title,
                          brand: i.brand,
                          productType: i.productType,
                          partNumber: i.partNumber,
                          description: i.description,
                          isHeading: false,
                          quantity: d(quantity),
                          unit: i.unit,
                          unitPrice: i.unitPrice,
                          amount: lineAmount(quantity, i.unitPrice),
                          sortOrder: n,
                          unitCost: i.unitCost,
                          costAmount: i.unitCost == null ? null : lineAmount(quantity, i.unitCost),
                          providerSupplierId: i.providerSupplierId,
                          providerUserId: i.providerUserId,
                          costNote: i.costNote,
                          quotationItemId: i.id,
                        },
                  ),
          },
        },
      });
      await recalcOrder(created.id, tx);
      const fresh = await tx.salesOrder.findUniqueOrThrow({
        where: { id: created.id },
        include: { ...ORDER_INCLUDE, lines: { orderBy: { sortOrder: 'asc' } } },
      });
      return { fresh, picks: picks.length, of: booking.lines.filter((l) => !l.isHeading).length };
    });

    // The quotation's files travel with the order it books (2026-10-12, the
    // owner's call), so the approvers' paper carries the customer's PO.
    // Copied after the commit — bytes and rows of their own — and never
    // allowed to fail the order: a copy that fails is logged, and the files
    // can still be added to the order by hand.
    let filesCopied = 0;
    try {
      filesCopied = await copyAttachments(
        { entityType: 'quotation', entityId: quotation.id },
        { entityType: 'sales_order', entityId: order.fresh.id },
        `From quotation ${quotation.number}`,
        me.id,
      );
    } catch (err) {
      console.error(`[sales-order] copying ${quotation.number}'s attachments to ${order.fresh.number} failed`, err);
    }

    await audit(
      {
        entityType: 'sales_order',
        entityId: order.fresh.id,
        action: 'CREATED',
        summary: `Created sales order ${order.fresh.number} from quotation ${quotation.number} (${
          body.mode === 'summary' ? `summarised, ${order.picks} of ${order.of} lines` : `${order.picks} of ${order.of} lines`
        })${filesCopied ? `, with its ${filesCopied} attachment${filesCopied === 1 ? '' : 's'}` : ''}`,
      },
      req,
    );
    res.status(201).json(presentOrder(order.fresh as unknown as Record<string, unknown>, true));
  }),
);

// ── The one save: header and lines together ──────────────────────────────────

const lineFields = {
  id: z.string().optional(),
  group: z.string().trim().max(120).optional().nullable(),
  isHeading: z.boolean().optional(),
  title: z.string().trim().max(300).optional().nullable(),
  brand: z.string().trim().max(120).optional().nullable(),
  productType: z.string().trim().max(160).optional().nullable(),
  partNumber: z.string().trim().max(80).optional().nullable(),
  description: z.string().optional().nullable(),
  quantity: z.number().min(0).default(1),
  unit: z.string().trim().min(1).default('lot'),
  unitPrice: z.number().min(0).default(0),
  unitCost: z.number().min(0).optional().nullable(),
  /** Who carries the line's cost — one of our people, or a supplier; never both. The quotation's rule. */
  providerUserId: z.string().optional().nullable(),
  providerSupplierId: z.string().optional().nullable(),
  costNote: z.string().optional().nullable(),
};

const saveSchema = z.object({
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of issue?').optional(),
  termsDays: z.number().int().min(0).max(365).optional(),
  paymentMethod: z.string().trim().max(120).optional().nullable(),
  referenceNo: z.string().trim().max(120).optional().nullable(),
  poNumber: z.string().trim().max(120).optional().nullable(),
  comment: z.string().optional().nullable(),
  contactId: z.string().optional().nullable(),
  discountPct: z.number().min(0).max(100).optional(),
  vatRate: z.number().min(0).max(1).optional(),
  /** A Tax option sharing its rate with another ("0% DR sale only") — `taxChoice`. */
  taxKind: z.enum(TAX_KIND_KEYS).optional().nullable(),
  vatInclusive: z.boolean().optional(),
  lines: z.array(z.object(lineFields)).max(500).optional(),
});

/** Loads an order and refuses unless this caller may edit it now. */
async function orderForEdit(req: Parameters<typeof currentUser>[0], id: string, draftOnly = true) {
  const me = currentUser(req);
  const order = await prisma.salesOrder.findUnique({ where: { id } });
  if (!order) throw notFound('Sales order not found');
  if (!canEditRecord(me, 'gops', 'sales_orders', order.ownerId)) {
    throw forbidden('Only its author can edit this sales order');
  }
  if (draftOnly && order.status !== 'DRAFT') {
    throw badRequest(`This sales order is ${order.status.toLowerCase()} — reopen it to change it`);
  }
  return { me, order };
}

salesOrderRoutes.put(
  '/:id',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { me, order } = await orderForEdit(req, req.params.id);
    const body = parseBody(saveSchema, req.body);

    // The quotation's tax choices apply here too: the company rate, 8%, 6%,
    // 0%, or the rate the order was created with.
    const tax = taxChoice(body);
    if (tax.vatRate !== undefined) {
      const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
      const allowed = [d(0), company?.vatRate ?? d(0.12), ...QUOTATION_EXTRA_TAX_RATES.map((o) => d(o.rate)), order.vatRate];
      if (!allowed.some((r) => r.equals(d(tax.vatRate!)))) {
        throw badRequest('VAT on a sales order is the company rate, 8%, 6%, or 0%');
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.salesOrder.update({
        where: { id: order.id },
        data: {
          ...(body.orderDate ? { orderDate: new Date(`${body.orderDate}T00:00:00Z`) } : {}),
          ...(body.termsDays !== undefined ? { termsDays: body.termsDays } : {}),
          ...(body.paymentMethod !== undefined ? { paymentMethod: body.paymentMethod || null } : {}),
          ...(body.referenceNo !== undefined ? { referenceNo: body.referenceNo || null } : {}),
          ...(body.poNumber !== undefined ? { poNumber: body.poNumber || null } : {}),
          ...(body.comment !== undefined ? { comment: body.comment || null } : {}),
          ...(body.contactId !== undefined ? { contactId: body.contactId || null } : {}),
          ...(body.discountPct !== undefined ? { discountPct: d(body.discountPct) } : {}),
          ...(tax.vatRate !== undefined ? { vatRate: d(tax.vatRate) } : {}),
          ...(tax.taxKind !== undefined ? { taxKind: tax.taxKind } : {}),
          ...(body.vatInclusive !== undefined ? { vatInclusive: body.vatInclusive } : {}),
        },
      });
      if (body.lines) {
        for (const [i, line] of body.lines.entries()) {
          if (line.isHeading && !(line.title ?? '').trim()) throw badRequest(`Line ${i + 1}: give the subheading its text`);
          if (!line.isHeading && !(line.title ?? '').trim() && !productTitle(line) && !(line.description ?? '').trim()) {
            throw badRequest(`Line ${i + 1}: give the line a brand, product type or part number, or a description`);
          }
          if (line.providerUserId && line.providerSupplierId) throw badRequest(`Line ${i + 1}: a line's cost is carried by a person or a supplier, not both`);
          if (line.providerUserId && !(await tx.user.findUnique({ where: { id: line.providerUserId }, select: { id: true } }))) {
            throw badRequest(`Line ${i + 1}: that person does not exist`);
          }
          if (line.providerSupplierId && !(await tx.supplier.findUnique({ where: { id: line.providerSupplierId }, select: { id: true } }))) {
            throw badRequest(`Line ${i + 1}: that supplier does not exist`);
          }
        }
        // A line sent back with its id keeps what it books of the quotation.
        const kept = new Map(
          (await tx.salesOrderLine.findMany({ where: { orderId: order.id }, select: { id: true, quotationItemId: true, bookedItems: true } })).map((l) => [l.id, l]),
        );
        await tx.salesOrderLine.deleteMany({ where: { orderId: order.id } });
        await tx.salesOrderLine.createMany({
          data: body.lines.map((l, i) => {
            if (l.isHeading) {
              return {
                orderId: order.id,
                isHeading: true,
                title: (l.title ?? '').trim(),
                description: '',
                quantity: d(0),
                unit: l.unit || 'lot',
                unitPrice: d(0),
                amount: d(0),
                sortOrder: i,
              };
            }
            const hasCost = l.unitCost !== undefined && l.unitCost !== null;
            return {
              orderId: order.id,
              isHeading: false,
              group: l.group || null,
              // In capitals, as on the quotation (2026-10-11).
              ...capsParts(l),
              title: productTitle(capsParts(l)) ?? (l.title || null),
              description: l.description ?? '',
              quantity: d(l.quantity),
              unit: l.unit,
              unitPrice: d(l.unitPrice),
              amount: lineAmount(l.quantity, l.unitPrice),
              sortOrder: i,
              unitCost: hasCost ? d(l.unitCost!) : null,
              costAmount: hasCost ? lineAmount(l.quantity, l.unitCost!) : null,
              costNote: l.costNote || null,
              providerUserId: l.providerUserId || null,
              providerSupplierId: l.providerSupplierId || null,
              quotationItemId: (l.id && kept.get(l.id)?.quotationItemId) || null,
              bookedItems: (l.id && kept.get(l.id)?.bookedItems) || undefined,
            };
          }),
        });
        await rememberGroups(tx, body.lines.map((l) => l.group));
      }
      await recalcOrder(order.id, tx);
      // An order entered without a quotation keeps its stand-in in step (2026-11-08).
      await mirrorDirectQuotation(tx, order.id);
    });

    const fresh = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { ...ORDER_INCLUDE, lines: { orderBy: { sortOrder: 'asc' } } },
    });
    await audit(
      { entityType: 'sales_order', entityId: order.id, action: 'UPDATED', summary: `Updated sales order ${order.number}` },
      req,
    );
    res.json(presentOrder(fresh as unknown as Record<string, unknown>, canSeeOrderCost(me, fresh.ownerId)));
  }),
);

/** The release references and small corrections an ISSUED order may still take. */
salesOrderRoutes.patch(
  '/:id',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { order } = await orderForEdit(req, req.params.id, false);
    if (order.status === 'CANCELLED') throw badRequest('A cancelled sales order stays as it was');
    const body = parseBody(
      z.object({
        siNumber: z.string().trim().max(60).optional().nullable(),
        drNumber: z.string().trim().max(60).optional().nullable(),
        paymentMethod: z.string().trim().max(120).optional().nullable(),
        referenceNo: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const updated = await prisma.salesOrder.update({
      where: { id: order.id },
      data: {
        ...(body.siNumber !== undefined ? { siNumber: body.siNumber || null } : {}),
        ...(body.drNumber !== undefined ? { drNumber: body.drNumber || null } : {}),
        ...(body.paymentMethod !== undefined ? { paymentMethod: body.paymentMethod || null } : {}),
        ...(body.referenceNo !== undefined ? { referenceNo: body.referenceNo || null } : {}),
      },
    });
    await audit(
      { entityType: 'sales_order', entityId: order.id, action: 'UPDATED', summary: `Updated sales order ${order.number}`, before: order, after: updated },
      req,
    );
    res.json({ ok: true });
  }),
);

/**
 * THE RELEASE DOOR (2026-11-10, the owner's question: "why can't the back
 * support enter the SI and DR when the sales order is already issued, even
 * under approval"). The SI / BS No. and the DR No. are written by whoever
 * releases the goods and the invoice — Back Support — who is not the order's
 * author and holds no right to edit it. So those two boxes, and nothing else,
 * open to the Back Support handling the order's team (`supportersFor()`, the
 * approval step's own rule: the teams ticked under "Supports teams", else
 * their own), beside whoever may edit the order. At any stage but cancelled:
 * a draft, under approval, issued. Audited with the numbers before and after.
 */
async function mayReleaseOrder(me: ReturnType<typeof currentUser>, order: { ownerId: string; quotationId: string }): Promise<boolean> {
  if (me.isSuperAdmin || canEditRecord(me, 'gops', 'sales_orders', order.ownerId)) return true;
  const holders = (
    await prisma.userRole.findMany({ where: { role: { key: 'back_support' }, user: { isActive: true } }, select: { userId: true } })
  ).map((r) => r.userId);
  if (!holders.includes(me.id)) return false;
  // The order's team is its quotation's (the tag, else the author's).
  const quotation = await prisma.quotation.findUnique({
    where: { id: order.quotationId },
    select: { teamId: true, owner: { select: { employee: { select: { industryId: true } } } } },
  });
  const teamId = quotation?.teamId ?? quotation?.owner.employee?.industryId ?? null;
  return (await supportersFor(holders, order.ownerId, prisma, teamId)).includes(me.id);
}

salesOrderRoutes.post(
  '/:id/release',
  handler(async (req, res) => {
    const me = currentUser(req);
    const order = await prisma.salesOrder.findUnique({
      where: { id: req.params.id },
      select: { id: true, number: true, status: true, ownerId: true, quotationId: true, siNumber: true, drNumber: true },
    });
    if (!order) throw notFound('Sales order not found');
    if (!(await mayReleaseOrder(me, order))) throw forbidden('The SI and DR numbers are entered by whoever may edit this order, or the Back Support handling its team');
    if (order.status === 'CANCELLED') throw badRequest('A cancelled sales order stays as it was');
    const body = parseBody(
      z.object({ siNumber: z.string().trim().max(60).optional().nullable(), drNumber: z.string().trim().max(60).optional().nullable() }),
      req.body,
    );
    const next = {
      siNumber: body.siNumber === undefined ? order.siNumber : body.siNumber || null,
      drNumber: body.drNumber === undefined ? order.drNumber : body.drNumber || null,
    };
    await prisma.salesOrder.update({ where: { id: order.id }, data: next });
    await audit(
      {
        entityType: 'sales_order',
        entityId: order.id,
        action: 'UPDATED',
        summary: `${order.number} — SI / BS No. ${next.siNumber ?? 'none'}, DR No. ${next.drNumber ?? 'none'}`,
        before: { siNumber: order.siNumber, drNumber: order.drNumber },
        after: next,
      },
      req,
    );
    res.json({ ok: true, ...next });
  }),
);

// ── Which quotation line each order line books ───────────────────────────────

/**
 * An order's priced lines against the lines of its quotation's value revision
 * (2026-11-16, the owner's call, after 4866 and 4776: orders whose lines never
 * matched their quotation's — a price a few centavos off — left the quotation
 * reading "not booked", and the salesperson booked it a second time). What is
 * LEFT of each quotation line leaves this order's own links out, so the page
 * can re-pick freely; `suggest` is the line of the same product (capitals and
 * spaces aside) with room, else the one of the same unit price.
 */
async function quotationLinks(orderId: string) {
  const order = await prisma.salesOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      number: true,
      status: true,
      ownerId: true,
      quotationId: true,
      lines: {
        where: { isHeading: false },
        orderBy: { sortOrder: 'asc' },
        select: { id: true, title: true, description: true, quantity: true, unit: true, unitPrice: true, amount: true, quotationItemId: true, bookedItems: true },
      },
      quotation: {
        select: { id: true, number: true, directOrder: true, revisions: { include: { items: { orderBy: { sortOrder: 'asc' } } } } },
      },
    },
  });
  if (!order) throw notFound('Sales order not found');
  const revision = valueRevision(order.quotation.revisions);
  const items = (revision?.items ?? []).filter((i) => !i.isHeading);
  // What the OTHER live orders book of each quotation line, and which orders.
  const others = await prisma.salesOrder.findMany({
    where: { quotationId: order.quotationId, status: { not: 'CANCELLED' }, id: { not: order.id } },
    select: { number: true, lines: { select: { quotationItemId: true, quantity: true, bookedItems: true } } },
  });
  const booked = new Map<string, number>();
  const bookedBy = new Map<string, Set<string>>();
  const add = (itemId: string, qty: number, by: string) => {
    booked.set(itemId, (booked.get(itemId) ?? 0) + qty);
    bookedBy.set(itemId, (bookedBy.get(itemId) ?? new Set<string>()).add(by));
  };
  type Extra = { quotationItemId?: unknown; quantity?: unknown };
  const extras = (v: unknown) => (Array.isArray(v) ? (v as Extra[]) : []);
  for (const o of others) {
    for (const l of o.lines) {
      if (l.quotationItemId) add(l.quotationItemId, num(l.quantity), o.number);
      for (const b of extras(l.bookedItems)) if (typeof b.quotationItemId === 'string' && typeof b.quantity === 'number') add(b.quotationItemId, b.quantity, o.number);
    }
  }
  const quotationLines = items.map((i) => ({
    id: i.id,
    title: i.title,
    description: i.description,
    quantity: num(i.quantity),
    unit: i.unit,
    unitPrice: num(i.unitPrice),
    bookedElsewhere: thou(booked.get(i.id) ?? 0),
    bookedBy: [...(bookedBy.get(i.id) ?? [])].filter((n) => n !== order.number),
    left: thou(Math.max(0, num(i.quantity) - (booked.get(i.id) ?? 0))),
  }));
  const tidy = (v: string | null) => (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const room = new Map(quotationLines.map((q) => [q.id, q.left]));
  const known = new Set(items.map((i) => i.id));
  const read = order.lines.map((l) => {
    const linked = l.quotationItemId && known.has(l.quotationItemId) ? l.quotationItemId : null;
    if (linked) room.set(linked, (room.get(linked) ?? 0) - num(l.quantity));
    // Several at once (SCORO billed 4776's seven lines as one): each for the quantity it was booked at.
    const several: string[] = [];
    if (!linked) {
      for (const b of extras(l.bookedItems)) {
        if (typeof b.quotationItemId === 'string' && typeof b.quantity === 'number' && known.has(b.quotationItemId)) {
          several.push(b.quotationItemId);
          room.set(b.quotationItemId, (room.get(b.quotationItemId) ?? 0) - b.quantity);
        }
      }
    }
    return { l, linked, books: linked ? [linked] : several };
  });
  return {
    order,
    known,
    quotationLines,
    lines: read.map(({ l, linked, books }) => {
      let suggest: string | null = null;
      if (!books.length) {
        const fits = (q: { id: string }) => (room.get(q.id) ?? 0) + 0.0005 >= num(l.quantity);
        const pick =
          quotationLines.find((q) => fits(q) && tidy(l.title) !== '' && tidy(q.title) === tidy(l.title)) ??
          quotationLines.find((q) => fits(q) && Math.abs(q.unitPrice - num(l.unitPrice)) < 0.005 && q.unit === l.unit);
        if (pick) {
          suggest = pick.id;
          room.set(pick.id, (room.get(pick.id) ?? 0) - num(l.quantity));
        }
      }
      return {
        id: l.id,
        title: l.title,
        description: l.description,
        quantity: num(l.quantity),
        unit: l.unit,
        unitPrice: num(l.unitPrice),
        amount: num(l.amount),
        quotationItemId: linked,
        /** Every quotation line it books — one, or several billed as one line. */
        books,
        suggest,
      };
    }),
  };
}

salesOrderRoutes.get(
  '/:id/quotation-links',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { order } = await orderForEdit(req, req.params.id, false);
    const view = await quotationLinks(order.id);
    res.json({
      quotation: { id: view.order.quotation.id, number: view.order.quotation.number, standIn: view.order.quotation.directOrder },
      lines: view.lines,
      quotationLines: view.quotationLines,
    });
  }),
);

/**
 * Says which quotation line each order line books — null for a line that is
 * additional to the quotation. No money moves: the order, its invoices and its
 * totals are untouched; only what the quotation reads as booked. Whoever may
 * edit the order, at any stage but cancelled; never more of a quotation line
 * than the other orders leave.
 */
salesOrderRoutes.put(
  '/:id/quotation-links',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { order } = await orderForEdit(req, req.params.id, false);
    if (order.status === 'CANCELLED') throw badRequest('A cancelled sales order books nothing — it stays as it was');
    // A line's answer: null or [] (additional), one quotation line, or SEVERAL —
    // a line that bills several quotation lines as one books what is left of each.
    const body = parseBody(
      z.object({ links: z.record(z.string().min(1), z.union([z.string().min(1), z.array(z.string().min(1)).max(200)]).nullable()) }),
      req.body,
    );
    const view = await quotationLinks(order.id);
    if (view.order.quotation.directOrder) throw badRequest('This order has no quotation of its own — its lines already are its quotation');
    const byId = new Map(view.lines.map((l) => [l.id, l]));
    const next = new Map(view.lines.map((l) => [l.id, l.books]));
    for (const [lineId, picked] of Object.entries(body.links)) {
      if (!byId.has(lineId)) throw badRequest('One of those lines is not a priced line of this sales order');
      const ids = [...new Set(picked == null ? [] : Array.isArray(picked) ? picked : [picked])];
      if (ids.some((id) => !view.known.has(id))) throw badRequest(`That is not a line of quotation ${view.order.quotation.number} as it stands`);
      next.set(lineId, ids);
    }
    // One to one first: never more of a quotation line than the other orders leave.
    const nameOf = (q: { title: string | null; description: string }) => q.title ?? q.description;
    const taken = new Map<string, number>();
    for (const l of view.lines) {
      const ids = next.get(l.id) ?? [];
      if (ids.length === 1) taken.set(ids[0], (taken.get(ids[0]) ?? 0) + l.quantity);
    }
    for (const q of view.quotationLines) {
      const want = thou(taken.get(q.id) ?? 0);
      if (want > q.left + 0.0005) {
        const who = q.bookedBy.length ? ` — ${q.bookedBy.join(', ')} ${q.bookedBy.length === 1 ? 'books' : 'book'} the rest` : '';
        throw badRequest(`Only ${q.left} ${q.unit} of "${nameOf(q)}" is left to book, and these lines take ${want}${who}`);
      }
    }
    // Then the lines that bill several as one: each takes what is left of every line ticked.
    const several = new Map<string, { quotationItemId: string; quantity: number }[]>();
    for (const l of view.lines) {
      const ids = next.get(l.id) ?? [];
      if (ids.length < 2) continue;
      const parts: { quotationItemId: string; quantity: number }[] = [];
      for (const id of ids) {
        const q = view.quotationLines.find((x) => x.id === id)!;
        const rest = thou(q.left - (taken.get(id) ?? 0));
        if (rest < 0.0005) {
          const who = q.bookedBy.length ? ` — ${q.bookedBy.join(', ')} ${q.bookedBy.length === 1 ? 'books' : 'book'} it` : ' — another line of this order books it';
          throw badRequest(`Nothing of "${nameOf(q)}" is left to book${who}`);
        }
        parts.push({ quotationItemId: id, quantity: rest });
        taken.set(id, (taken.get(id) ?? 0) + rest);
      }
      several.set(l.id, parts);
    }
    const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
    const changed = view.lines.filter((l) => !sameSet(next.get(l.id) ?? [], l.books));
    if (changed.length) {
      await prisma.$transaction(async (tx) => {
        for (const l of changed) {
          const ids = next.get(l.id) ?? [];
          await tx.salesOrderLine.update({
            where: { id: l.id },
            data: { quotationItemId: ids.length === 1 ? ids[0] : null, bookedItems: several.get(l.id) ?? Prisma.DbNull },
          });
        }
      });
      const linkedNow = view.lines.filter((l) => (next.get(l.id) ?? []).length).length;
      await audit(
        {
          entityType: 'sales_order',
          entityId: order.id,
          action: 'UPDATED',
          summary: `${order.number} — ${linkedNow} of ${view.lines.length} lines book quotation ${view.order.quotation.number} (${changed.length} changed)`,
          before: { links: Object.fromEntries(changed.map((l) => [l.id, l.books])) },
          after: { links: Object.fromEntries(changed.map((l) => [l.id, next.get(l.id) ?? []])) },
        },
        req,
      );
    }
    res.json({ ok: true, changed: changed.length });
  }),
);

// ── Status: issue, reopen, cancel ────────────────────────────────────────────

salesOrderRoutes.post(
  '/:id/issue',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { order } = await orderForEdit(req, req.params.id);
    const hasLine = await prisma.salesOrderLine.count({ where: { orderId: order.id, isHeading: false } });
    if (!hasLine) throw badRequest('Add at least one line before issuing it');
    const fromScoro = await importedFromScoro(order.id);
    if (!fromScoro && (await pickWorkflow('sales_order', num(order.total), { requesterId: currentUser(req).id }))) {
      throw badRequest('This sales order goes through approval — submit it for approval instead');
    }
    // Claimed, never simply written: two Issue clicks book once.
    const claimed = await prisma.salesOrder.updateMany({
      where: { id: order.id, status: 'DRAFT' },
      data: { status: 'ISSUED' },
    });
    if (!claimed.count) throw badRequest('This sales order moved a moment ago — reload to see where it stands');
    // What was bought ahead for its quotation is the order's now (2026-11-10).
    const me = currentUser(req);
    await prisma.$transaction((tx) => handOverToSalesOrder(tx, order.id, { id: me.id, name: me.name }));
    await audit(
      {
        entityType: 'sales_order',
        entityId: order.id,
        action: 'COMPLETED',
        summary: `Issued sales order ${order.number} — booked at ${formatAmount(num(order.total))}${fromScoro ? ' (imported from SCORO — no approval needed)' : ''}`,
      },
      req,
    );
    res.json({ ok: true, status: 'ISSUED' });
  }),
);

// ── Approval: the one engine. The route is the owner's four signatures
//    (2026-10-08): Team Leader › Back Support / Admin › Cost Controller › CEO,
//    seeded in prisma/seed.ts; Admin › Approval Workflows may change it. ──────

salesOrderRoutes.post(
  '/:id/submit',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { me, order } = await orderForEdit(req, req.params.id);
    // An optional route the submitter ticked, when an administrator offers one
    // (none is seeded since the CEO became a fixed step).
    const { optionId } = parseBody(z.object({ optionId: z.string().optional().nullable() }), req.body ?? {});
    const hasLine = await prisma.salesOrderLine.count({ where: { orderId: order.id, isHeading: false } });
    if (!hasLine) throw badRequest('Add at least one line before submitting it');
    // The quotation's rule (2026-10-08): every priced line names its product group before the order moves on.
    const ungrouped = await prisma.salesOrderLine.count({ where: { orderId: order.id, isHeading: false, OR: [{ group: null }, { group: '' }] } });
    if (ungrouped) throw badRequest(`Every line needs a product group before the order can be submitted — ${ungrouped} line${ungrouped === 1 ? ' has' : 's have'} none`);
    const full = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: order.id },
      include: { customer: { select: { name: true } }, quotation: { select: { subject: true } } },
    });
    const claimed = await prisma.salesOrder.updateMany({ where: { id: order.id, status: 'DRAFT' }, data: { status: 'PENDING_APPROVAL' } });
    if (!claimed.count) throw badRequest('This sales order moved a moment ago — reload to see where it stands');
    try {
      await submitForApproval({
        documentType: 'sales_order',
        documentId: order.id,
        documentNumber: order.number,
        subject: `${full.customer.name} — ${full.quotation.subject}`,
        amount: num(order.total),
        link: `/g-ops/sales-orders/${order.id}`,
        requesterId: me.id,
        optionId: optionId || null,
      });
    } catch (err) {
      // Refused (no route, nobody to approve, an option that does not apply):
      // back to a draft, never pending with no approval behind it.
      await prisma.salesOrder.updateMany({ where: { id: order.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      throw err;
    }
    await audit({ entityType: 'sales_order', entityId: order.id, action: 'SUBMITTED', summary: `Sales order ${order.number} sent for approval` }, req);
    // ISSUED already when every step was the preparer's own (`preparerSigns`).
    const after = await prisma.salesOrder.findUnique({ where: { id: order.id }, select: { status: true } });
    res.json({ ok: true, status: after?.status ?? 'PENDING_APPROVAL' });
  }),
);

/**
 * Pulling an order back from the approver to edit it, as a quotation's
 * revision can be: the claim is conditional, so a decision that lands first
 * wins, and the open request is withdrawn through the engine, which tells
 * the approvers.
 */
salesOrderRoutes.post(
  '/:id/withdraw',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { me, order } = await orderForEdit(req, req.params.id, false);
    if (order.status !== 'PENDING_APPROVAL') throw badRequest('This sales order is not with the approver — nothing to pull back');
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.salesOrder.updateMany({ where: { id: order.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      if (!claimed.count) throw badRequest('It was decided a moment ago — reload to see where it stands');
      await cancelOpenRequest('sales_order', order.id, tx, `pulled back to draft by ${me.name}`, me.id);
    });
    await audit({ entityType: 'sales_order', entityId: order.id, action: 'UPDATED', summary: `Pulled sales order ${order.number} back to draft` }, req);
    res.json({ ok: true, status: 'DRAFT' });
  }),
);

/**
 * An approved order is ISSUED — booked — and a rejected one goes back to
 * draft. Claimed on PENDING_APPROVAL, so a decision that lands after a cancel
 * or a pull-back changes nothing and the trail says so.
 */
export async function settleSalesOrder(documentId: string, outcome: 'APPROVED' | 'REJECTED') {
  const claimed = await prisma.salesOrder.updateMany({
    where: { id: documentId, status: 'PENDING_APPROVAL' },
    data: { status: outcome === 'APPROVED' ? 'ISSUED' : 'DRAFT' },
  });
  const order = await prisma.salesOrder.findUnique({ where: { id: documentId }, select: { number: true, total: true, status: true } });
  if (!order) return;
  if (!claimed.count) {
    await audit({
      entityType: 'sales_order',
      entityId: documentId,
      action: outcome === 'APPROVED' ? 'APPROVED' : 'REJECTED',
      summary: `Sales order ${order.number} ${outcome.toLowerCase()} after it was ${order.status.toLowerCase()} — not applied`,
    });
    return;
  }
  // Issued: what was bought ahead for its quotation is the order's now (2026-11-10).
  if (outcome === 'APPROVED') await prisma.$transaction((tx) => handOverToSalesOrder(tx, documentId));
  await audit({
    entityType: 'sales_order',
    entityId: documentId,
    action: outcome === 'APPROVED' ? 'APPROVED' : 'REJECTED',
    summary:
      outcome === 'APPROVED'
        ? `Sales order ${order.number} approved and issued — booked at ${formatAmount(num(order.total))}`
        : `Sales order ${order.number} returned to draft`,
  });
}

onApprovalSettled('sales_order', async (request, outcome) => {
  await settleSalesOrder(request.documentId, outcome);
});

/**
 * An order stock was pulled out against (2026-10-14) is not reopened or
 * cancelled while a pull-out slip stands on it: its lines are what the slip
 * answers, and the stock has gone (or is about to go) to the customer.
 */
async function refuseWhilePulledOut(orderId: string, number: string, verb: string) {
  const slips = await prisma.pulloutSlip.findMany({ where: { salesOrderId: orderId, status: { not: 'CANCELLED' } }, select: { number: true } });
  if (slips.length) throw badRequest(`${number} cannot be ${verb} — pull-out slip ${slips.map((s) => s.number).join(', ')} stands on it`);
}

/**
 * Nor while something is being bought for it (2026-10-21): a purchase
 * request still live, or a purchase order not cancelled — buying for a deal
 * that is no longer booked is what this stops. Cancel those first.
 */
async function refuseWhileBuying(orderId: string, number: string, verb: string) {
  const [requests, orders] = await Promise.all([
    prisma.purchaseRequest.findMany({
      where: { salesOrderId: orderId, status: { notIn: ['CANCELLED', 'REJECTED'] } },
      select: { number: true },
    }),
    prisma.purchaseOrder.findMany({ where: { salesOrderId: orderId, status: { not: 'CANCELLED' } }, select: { number: true } }),
    // An Outgoing slip releasing the order's own stock (2026-10-21).
    prisma.stockIssue.findMany({ where: { salesOrderId: orderId, status: { not: 'CANCELLED' } }, select: { number: true } }),
  ]).then(([r, o, i]) => [r, [...o, ...i]] as const);
  const names = [...requests, ...orders].map((d) => d.number);
  if (names.length) throw badRequest(`${number} cannot be ${verb} — ${names.join(', ')} ${names.length === 1 ? 'buys' : 'buy'} for it`);
}

/**
 * Nor while an invoice bills it (2026-10-15): the invoice is a receivable
 * the customer holds, and the order is what it was raised against. Cancel
 * the invoice first.
 */
async function refuseWhileInvoiced(orderId: string, number: string, verb: string, ignoreScoro = false) {
  // Every live invoice that bills it — alone, or with other orders on one S.I.
  const invoices = (await orderInvoices(prisma, [orderId])).filter((i) => !ignoreScoro || i.importedFrom === null);
  if (invoices.length) throw badRequest(`${number} cannot be ${verb} — invoice ${invoices.map((i) => i.number).join(', ')} bills it`);
}

/**
 * An order the SCORO invoices import made (2026-11-11, the owner's call:
 * "make it don't need to approve for this import"). It was issued in SCORO,
 * so changing it is a correction, never a new booking: it is reopened even
 * though its SCORO invoice stands in A/R (that invoice is history, as SCORO
 * billed it), and issued again WITHOUT the approval route. Told by its own
 * CREATED row, the one `catchUp` reads.
 */
export async function importedFromScoro(orderId: string): Promise<boolean> {
  const row = await prisma.auditLog.findFirst({
    where: { entityType: 'sales_order', entityId: orderId, action: 'CREATED', summary: { startsWith: 'Imported from SCORO invoice' } },
    select: { id: true },
  });
  return !!row;
}

/**
 * Nor while a live invoice request or commission request stands on it
 * (2026-10-21): the request bills or pays out on the order.
 */
async function refuseWhileRequested(orderId: string, number: string, verb: string) {
  const [invoiceRequests, commissions] = await Promise.all([
    prisma.invoiceRequest.findMany({ where: { salesOrderId: orderId, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] } }, select: { number: true } }),
    prisma.commissionRequest.findMany({ where: { salesOrderId: orderId, status: { not: 'CANCELLED' } }, select: { number: true } }),
  ]);
  const names = [...invoiceRequests.map((r) => `invoice request ${r.number}`), ...commissions.map((r) => `commission request ${r.number}`)];
  if (names.length) throw badRequest(`${number} cannot be ${verb} — ${names.join(', ')} ${names.length === 1 ? 'stands' : 'stand'} on it`);
}

/**
 * Every document that names a sales order and would keep it from being
 * deleted (each relation is Restrict whatever its status), as "Invoice
 * GT-INV-2026-0012 (cancelled)" — the delete's refusal reads it out.
 */
async function documentsOnOrder(orderId: string): Promise<string[]> {
  const where = { salesOrderId: orderId };
  const sel = { select: { number: true, status: true } } as const;
  const [invoices, invoiceRequests, commissions, requests, orders, issues, pullouts, budgetRequests, claims] = await Promise.all([
    prisma.invoice.findMany({ where, ...sel }),
    prisma.invoiceRequest.findMany({ where, ...sel }),
    prisma.commissionRequest.findMany({ where, ...sel }),
    prisma.purchaseRequest.findMany({ where, ...sel }),
    prisma.purchaseOrder.findMany({ where, ...sel }),
    prisma.stockIssue.findMany({ where, ...sel }),
    prisma.pulloutSlip.findMany({ where, ...sel }),
    prisma.budgetRequest.findMany({ where, ...sel }),
    prisma.expenseClaim.findMany({ where: { OR: [where, { lines: { some: where } }] }, ...sel }),
  ]);
  const named = (kind: string, rows: { number: string | null; status: string }[]) =>
    rows.map((r) => `${kind} ${r.number ?? '(draft)'} (${statusLabel(r.status).toLowerCase()})`);
  return [
    ...named('invoice', invoices),
    ...named('invoice request', invoiceRequests),
    ...named('commission request', commissions),
    ...named('purchase request', requests),
    ...named('purchase order', orders),
    ...named('outgoing slip', issues),
    ...named('pull-out slip', pullouts),
    ...named('budget request', budgetRequests),
    ...named('reimbursement', claims),
  ];
}

/**
 * An ISSUED order may be pulled back to draft after approval (2026-10-16),
 * by its author or `edit_all` — approval only booked it (ISSUED). Refused
 * while a pull-out slip, a live invoice or a live invoice request stands on it.
 */
onApprovalReopened('sales_order', {
  may: async (actor, orderId) => {
    const order = await prisma.salesOrder.findUnique({ where: { id: orderId }, select: { status: true, ownerId: true } });
    return !!order && order.status === 'ISSUED' && canEditRecord(actor, 'gops', 'sales_orders', order.ownerId);
  },
  reopen: async ({ documentId, tx }) => {
    const order = await tx.salesOrder.findUnique({ where: { id: documentId }, select: { id: true, number: true } });
    if (!order) throw notFound('Sales order not found');
    await refuseWhilePulledOut(order.id, order.number, 'pulled back');
    await refuseWhileBuying(order.id, order.number, 'pulled back');
    await refuseWhileInvoiced(order.id, order.number, 'pulled back');
    const requests = await tx.invoiceRequest.findMany({
      where: { salesOrderId: order.id, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] } },
      select: { number: true },
    });
    if (requests.length) {
      throw badRequest(`${order.number} cannot be pulled back — invoice request ${requests.map((r) => r.number).join(', ')} stands on it`);
    }
    const claimed = await tx.salesOrder.updateMany({ where: { id: order.id, status: 'ISSUED' }, data: { status: 'DRAFT' } });
    if (!claimed.count) throw badRequest('It changed a moment ago — reload to see where it stands');
  },
});

salesOrderRoutes.post(
  '/:id/reopen',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { order } = await orderForEdit(req, req.params.id, false);
    await refuseWhilePulledOut(order.id, order.number, 'reopened');
    await refuseWhileBuying(order.id, order.number, 'reopened');
    await refuseWhileInvoiced(order.id, order.number, 'reopened', await importedFromScoro(order.id));
    const claimed = await prisma.salesOrder.updateMany({
      where: { id: order.id, status: 'ISSUED' },
      data: { status: 'DRAFT' },
    });
    if (!claimed.count) throw badRequest('Only an issued sales order can be reopened');
    await audit(
      { entityType: 'sales_order', entityId: order.id, action: 'UPDATED', summary: `Reopened sales order ${order.number}` },
      req,
    );
    res.json({ ok: true, status: 'DRAFT' });
  }),
);

salesOrderRoutes.post(
  '/:id/cancel',
  require_('gops.sales_orders.edit_own'),
  handler(async (req, res) => {
    const { me, order } = await orderForEdit(req, req.params.id, false);
    const { reason } = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why it is cancelled') }), req.body);
    await refuseWhilePulledOut(order.id, order.number, 'cancelled');
    await refuseWhileBuying(order.id, order.number, 'cancelled');
    await refuseWhileInvoiced(order.id, order.number, 'cancelled');
    await refuseWhileRequested(order.id, order.number, 'cancelled');
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.salesOrder.updateMany({
        where: { id: order.id, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ISSUED'] } },
        data: { status: 'CANCELLED', cancelReason: reason },
      });
      if (!claimed.count) throw badRequest('This sales order is already cancelled');
      // One with the approver takes its request with it, and the approvers are told.
      if (order.status === 'PENDING_APPROVAL') {
        await cancelOpenRequest('sales_order', order.id, tx, `cancelled by ${me.name}: ${reason}`, me.id);
      }
    });
    await audit(
      {
        entityType: 'sales_order',
        entityId: order.id,
        action: 'CANCELLED',
        summary: `Cancelled sales order ${order.number} — ${reason}`,
        actorId: me.id,
      },
      req,
    );
    res.json({ ok: true, status: 'CANCELLED' });
  }),
);

salesOrderRoutes.delete(
  '/:id',
  require_('gops.sales_orders.delete'),
  handler(async (req, res) => {
    const { order } = await orderForEdit(req, req.params.id, false);
    assertMayDelete(currentUser(req), order.ownerId, order.number);
    if (order.status !== 'DRAFT' && order.status !== 'CANCELLED') {
      throw badRequest('Only a draft or a cancelled sales order can be deleted — pull it back to draft first');
    }
    // Whatever names the order — live or cancelled — is deleted first
    // (2026-10-21, the owner's call); the refusal says what, by number and
    // status, rather than the database's foreign key reading as a 500.
    const blockers = await documentsOnOrder(order.id);
    if (blockers.length) {
      throw badRequest(`${order.number} is kept — ${blockers.join('; ')} still ${blockers.length === 1 ? 'names' : 'name'} it. Delete ${blockers.length === 1 ? 'it' : 'them'} first`);
    }
    await deleteOrRefuse(`Sales order ${order.number}`, () => prisma.salesOrder.delete({ where: { id: order.id } }));
    await deleteAttachmentsOf('sales_order', [order.id]);
    // Its stand-in quotation goes with it when the order was entered without one.
    try {
      await dropStandIn(order.quotationId);
    } catch (err) {
      console.error(`[sales-order] removing ${order.number}'s stand-in quotation failed`, err);
    }
    await audit(
      { entityType: 'sales_order', entityId: order.id, action: 'DELETED', summary: `Deleted sales order ${order.number}`, before: order },
      req,
    );
    res.json({ ok: true });
  }),
);

/**
 * PURGE — a super admin removes a SAMPLE sales order with everything that
 * names it, in one transaction (2026-10-21, the owner's call: "it should be
 * deleted, for sample only"): its invoices and the collections on them (a
 * billing it invoiced goes back to approved), its invoice requests, its
 * commission requests with their payout vouchers and the cash-advance
 * deductions they made (the advance re-derived), and what was bought for it —
 * purchase requests (their RFQs and canvasses), purchase orders, incoming
 * reports, outgoing and pull-out slips. Open approval requests are withdrawn
 * through the engine. Refused, naming it, where the shelf or another document
 * moved: goods received or released, a supplier bill, or a collection that
 * also settles an invoice of another order. Never on the ordinary Delete.
 * Who: a super admin, or whoever created the order and holds the delete
 * right (the owner's call: "the one who created it or a super admin").
 */
export function mayPurgeOrder(me: ReturnType<typeof currentUser>, ownerId: string): boolean {
  return me.isSuperAdmin || (ownerId === me.id && can(me, 'gops.sales_orders.delete'));
}

salesOrderRoutes.delete(
  '/:id/purge',
  handler(async (req, res) => {
    const me = currentUser(req);
    const order = await prisma.salesOrder.findUnique({ where: { id: req.params.id }, select: { id: true, number: true, status: true, ownerId: true } });
    if (!order) throw notFound('Sales order not found');
    if (!mayPurgeOrder(me, order.ownerId)) throw forbidden('Only whoever created this sales order, or a super admin, can delete it with everything on it');
    const on = { salesOrderId: order.id };
    const [invoices, invoiceRequests, commissions, requests, pos, issues, pullouts] = await Promise.all([
      prisma.invoice.findMany({ where: on, select: { id: true, number: true, progressBillingId: true, allocations: { select: { paymentId: true } } } }),
      prisma.invoiceRequest.findMany({ where: on, select: { id: true, number: true } }),
      prisma.commissionRequest.findMany({
        where: on,
        select: { id: true, number: true, shares: { select: { id: true, paymentId: true, cashAdvanceId: true } } },
      }),
      prisma.purchaseRequest.findMany({ where: on, select: { id: true, number: true } }),
      prisma.purchaseOrder.findMany({ where: on, select: { id: true, number: true } }),
      prisma.stockIssue.findMany({ where: on, select: { id: true, number: true, status: true } }),
      prisma.pulloutSlip.findMany({ where: on, select: { id: true, number: true, status: true } }),
    ]);
    const poIds = [...new Set([...pos.map((p) => p.id), ...(await prisma.purchaseOrder.findMany({ where: { requestId: { in: requests.map((r) => r.id) } }, select: { id: true } })).map((p) => p.id)])];
    const receivings = await prisma.receiving.findMany({ where: { orderId: { in: poIds } }, select: { id: true, number: true, status: true } });

    // What moved stock or money elsewhere is not undone by a purge.
    const blockers = [
      ...receivings.filter((r) => r.status === 'RECEIVED').map((r) => `incoming report ${r.number} received goods`),
      ...issues.filter((i) => i.status === 'ISSUED').map((i) => `outgoing slip ${i.number} released stock`),
      ...pullouts.filter((p) => p.status === 'PULLED_OUT').map((p) => `pull-out slip ${p.number} released stock`),
      ...(await prisma.supplierBill.findMany({ where: { orderId: { in: poIds } }, select: { number: true } })).map((b) => `supplier bill ${b.number} is on a purchase order`),
    ];
    const invoiceIds = invoices.map((i) => i.id);
    const collectionIds = [...new Set(invoices.flatMap((i) => i.allocations.map((a) => a.paymentId)))];
    const shared = await prisma.payment.findMany({
      where: { id: { in: collectionIds }, allocations: { some: { OR: [{ invoiceId: null }, { invoiceId: { notIn: invoiceIds } }] } } },
      select: { number: true },
    });
    blockers.push(...shared.map((p) => `collection ${p.number} also settles another document`));
    const claims = await prisma.expenseClaim.findMany({ where: { OR: [on, { lines: { some: on } }] }, select: { number: true } });
    blockers.push(...claims.map((c) => `reimbursement ${c.number} is charged to it`));
    if (blockers.length) throw badRequest(`${order.number} cannot be purged — ${blockers.join('; ')}. Undo that first`);

    const shares = commissions.flatMap((c) => c.shares);
    const payoutIds = shares.map((s) => s.paymentId).filter((x): x is string => !!x);
    const deductions = await prisma.payment.findMany({
      where: { method: 'COMMISSION_DEDUCTION', notes: { in: commissions.map((c) => `Deducted from commission ${c.number}`) } },
      select: { id: true, allocations: { select: { advanceId: true } } },
    });
    const advanceIds = [...new Set(deductions.flatMap((d) => d.allocations.map((a) => a.advanceId)).filter((x): x is string => !!x))];
    const reason = `purged by ${me.name}`;

    try {
      await prisma.$transaction(
        async (tx) => {
          for (const c of commissions) await cancelOpenRequest('commission', c.id, tx, reason, me.id);
          for (const r of invoiceRequests) await cancelOpenRequest('invoice_request', r.id, tx, reason, me.id);
          for (const r of requests) await cancelOpenRequest('purchase_request', r.id, tx, reason, me.id);
          for (const id of poIds) await cancelOpenRequest('purchase_order', id, tx, reason, me.id);
          for (const r of receivings) await cancelOpenRequest('receiving', r.id, tx, reason, me.id);
          for (const i of issues) await cancelOpenRequest('stock_issue', i.id, tx, reason, me.id);
          for (const p of pullouts) await cancelOpenRequest('pullout_slip', p.id, tx, reason, me.id);
          await cancelOpenRequest('sales_order', order.id, tx, reason, me.id);

          // Commissions: the payout vouchers, the deductions, then the requests.
          await tx.paymentAllocation.deleteMany({ where: { commissionShareId: { in: shares.map((s) => s.id) } } });
          await tx.payment.deleteMany({ where: { id: { in: [...payoutIds, ...deductions.map((d) => d.id)] } } });
          for (const id of advanceIds) await refreshAdvance(tx, id);
          await tx.commissionRequest.deleteMany({ where: { id: { in: commissions.map((c) => c.id) } } });

          // Receivables: the requests, the collections on the invoices, the invoices.
          await tx.invoiceRequest.deleteMany({ where: { id: { in: invoiceRequests.map((r) => r.id) } } });
          await tx.payment.deleteMany({ where: { id: { in: collectionIds } } });
          const billings = invoices.map((i) => i.progressBillingId).filter((x): x is string => !!x);
          await tx.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
          if (billings.length) await tx.progressBilling.updateMany({ where: { id: { in: billings } }, data: { status: 'APPROVED' } });

          // What was bought or released for it — none of it moved anything.
          await tx.pulloutSlip.deleteMany({ where: { id: { in: pullouts.map((p) => p.id) } } });
          await tx.stockIssue.deleteMany({ where: { id: { in: issues.map((i) => i.id) } } });
          await tx.receiving.deleteMany({ where: { id: { in: receivings.map((r) => r.id) } } });
          await tx.purchaseOrder.deleteMany({ where: { id: { in: poIds } } });
          await tx.purchaseRequest.deleteMany({ where: { id: { in: requests.map((r) => r.id) } } });

          await tx.salesOrder.delete({ where: { id: order.id } });
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
        throw badRequest(`Something else is still filed against it (${String(err.meta?.field_name ?? 'a linked record')}) — nothing was removed`);
      }
      throw err;
    }
    // Their files go with them, once the records are gone.
    await deleteAttachmentsOf('sales_order', [order.id]);
    await deleteAttachmentsOf('invoice', invoiceIds);
    await deleteAttachmentsOf('purchase_request', requests.map((r) => r.id));
    await deleteAttachmentsOf('receiving', receivings.map((r) => r.id));
    await deleteAttachmentsOf('stock_issue', issues.map((i) => i.id));
    await deleteAttachmentsOf('pullout_slip', pullouts.map((p) => p.id));

    const removed = {
      invoices: invoices.map((i) => i.number),
      collections: collectionIds.length,
      invoiceRequests: invoiceRequests.map((r) => r.number),
      commissions: commissions.map((c) => c.number),
      purchaseRequests: requests.map((r) => r.number),
      purchaseOrders: poIds.length,
      incoming: receivings.map((r) => r.number),
      outgoing: issues.map((i) => i.number),
      pullouts: pullouts.map((p) => p.number),
    };
    await audit(
      { entityType: 'sales_order', entityId: order.id, action: 'DELETED', summary: `Purged sales order ${order.number} (sample data)`, after: removed },
      req,
    );
    res.json({ ok: true, ...removed });
  }),
);

// ── The paper ────────────────────────────────────────────────────────────────

const PRINT_INCLUDE = {
  ...ORDER_INCLUDE,
  lines: {
    orderBy: { sortOrder: 'asc' },
    include: { providerSupplier: { select: { name: true } }, providerUser: { select: { name: true } } },
  },
} as const;

export type PrintableSalesOrder = Prisma.SalesOrderGetPayload<{ include: typeof PRINT_INCLUDE }>;

/** The order, for printing: whoever prints it must be able to open it. */
/**
 * The order's files (2026-10-12): read under the order's own visibility (a
 * stand-in deciding it included), added and removed by whoever may edit it.
 * The quotation's files are copied onto it when it is raised.
 */
registerAttachmentGuard(
  'sales_order',
  async (user, id) => {
    const order = await prisma.salesOrder.findUnique({ where: { id }, select: { id: true, ownerId: true, quotationId: true } });
    if (!order) return false;
    try {
      await assertOrderVisible(user, order, false);
      return true;
    } catch {
      return false;
    }
  },
  {
    write: async (user, id) => {
      if (user.isSuperAdmin) return true;
      const order = await prisma.salesOrder.findUnique({ where: { id }, select: { ownerId: true } });
      return !!order && canEditRecord(user, 'gops', 'sales_orders', order.ownerId);
    },
  },
);

export async function printableSalesOrder(me: ReturnType<typeof currentUser>, id: string, deciderOnly = false): Promise<PrintableSalesOrder> {
  const order = await prisma.salesOrder.findUnique({ where: { id }, include: PRINT_INCLUDE });
  if (!order) throw notFound('Sales order not found');
  await assertOrderVisible(me, order, deciderOnly);
  return order;
}

/**
 * The order's own visibility rule — `view_all`, or its author — and, for a
 * caller with no order right at all (`requireAnyOrDecider`) or anyone else, a
 * stand-in or approver while the order waits on them (`mayDecide`).
 */
async function assertOrderVisible(
  me: ReturnType<typeof currentUser>,
  order: { id: string; ownerId: string; quotationId: string; teamId?: string | null },
  deciderOnly: boolean,
) {
  // View Team reads an order on the team's quotation — fetched only when that is the question.
  const quotation =
    !deciderOnly && order.ownerId !== me.id && viewScope(me, 'gops', 'sales_orders') === 'team'
      ? await prisma.quotation.findUnique({ where: { id: order.quotationId }, select: { ownerId: true, teamId: true } })
      : null;
  const visible = !deciderOnly && (me.isSuperAdmin || readsSalesOrder(me, { ownerId: order.ownerId, teamId: order.teamId ?? null, quotation }));
  if (visible || (await mayDecide(me.id, 'sales_order', [order.id]))) return;
  // Back Support opens the orders of the teams it handles — it writes their SI and DR numbers.
  if (await mayReleaseOrder(me, order)) return;
  throw forbidden(deciderOnly ? 'You need one of: gops.sales_orders.view_all, gops.sales_orders.view_own' : 'This sales order is someone else\u2019s');
}

/**
 * The sign-off of an order no request ever routed (no workflow was active
 * when it was issued): the person who actually issued it, dated — the
 * trail's own row, which `POST /:id/issue` writes — with how to reach them;
 * one open "Approved by" while it is still a draft; and never a slot nobody
 * will fill ("Noted by" is nobody's step in the app). An issue the order was
 * reopened after no longer stands behind it, so a cancelled order that was
 * issued, reopened and cancelled from its draft names nobody.
 */
async function unroutedOrderSignoff(order: { id: string; status: string }): Promise<Signatory[]> {
  if (order.status === 'DRAFT' || order.status === 'PENDING_APPROVAL') return [{ role: 'Approved by' }];
  const issued = await prisma.auditLog.findFirst({
    where: { entityType: 'sales_order', entityId: order.id, action: 'COMPLETED' },
    orderBy: { at: 'desc' },
    select: { actorId: true, actorName: true, at: true },
  });
  if (!issued || !(issued.actorName || issued.actorId)) return [];
  const reopened = await prisma.auditLog.count({
    where: { entityType: 'sales_order', entityId: order.id, at: { gt: issued.at }, summary: { startsWith: 'Reopened sales order' } },
  });
  if (reopened) return [];
  const who = issued.actorId ? (await contactsOf([issued.actorId])).get(issued.actorId) : undefined;
  return [{ role: 'Issued by', name: issued.actorName ?? who?.name, phone: who?.phone, email: who?.email, at: issued.at }];
}

/**
 * The order's route, one slot a step. A DRAFT prints the route submitting it
 * now would take; a pending one its open request, each step signed and dated
 * or under who may yet sign it; an ISSUED one the request that approved it —
 * none when no approval stands behind it (`approvalStands`: reopened and
 * issued again with no route active). A CANCELLED one keeps what its latest
 * request still stands for: the request that approved it before it was
 * cancelled, or the one the cancel withdrew — only the steps signed by then
 * (`approvalSlots`), never "Pending" under a step nobody will sign — and
 * none when the order went back to draft after that request closed (pulled
 * back, returned or reopened), because those signatures then stand behind
 * nothing. None falls to `unroutedOrderSignoff`.
 */
async function orderRouteSlots(order: { id: string; status: string; total: Prisma.Decimal; ownerId: string }): Promise<ApprovalSlot[]> {
  if (order.status === 'DRAFT') {
    if (await importedFromScoro(order.id)) return [];
    return approvalSlots('sales_order', order.id, { amount: num(order.total), requesterId: order.ownerId });
  }
  if (order.status === 'ISSUED' && !(await approvalStands('sales_order', order.id, 'Reopened sales order'))) return [];
  if (order.status === 'CANCELLED') {
    const request = await prisma.approvalRequest.findFirst({
      where: { documentType: 'sales_order', documentId: order.id },
      orderBy: { createdAt: 'desc' },
      select: { closedAt: true },
    });
    if (!request?.closedAt) return [];
    // The trail's own rows for a move back to draft: the pull-back, the
    // approver's return (`settleSalesOrder`) and the reopen.
    const backToDraft = await prisma.auditLog.count({
      where: {
        entityType: 'sales_order',
        entityId: order.id,
        at: { gt: request.closedAt },
        OR: [
          { summary: { startsWith: 'Pulled sales order' } },
          { summary: { endsWith: 'returned to draft' } },
          { summary: { startsWith: 'Reopened sales order' } },
        ],
      },
    });
    if (backToDraft) return [];
  }
  return approvalSlots('sales_order', order.id);
}

/**
 * What a sales order prints — its fields, its lines, its totals and who
 * signs it — for the layout in Admin › PDF Templates to place (the owner's
 * sample, Sale Order 4622, in the quotation template's dress). It is the
 * internal booking record: `showCost` is the quotation's own cost rule, and
 * without it no cost cell, cost total or margin is in the data at all — a
 * layout that places the cost columns prints them empty.
 */
/** A margin's share as the paper prints it: "16.29%", always two decimals (2026-10-12, the owner's call). */
function marginPctText(pct: number): string {
  return `${pct.toFixed(2)}%`;
}

/**
 * A line's unit price AFTER the order's discount, as the paper and the page
 * show it (2026-10-12, the owner's call: "don't reflect the discount" — the
 * lines carry it): the line's share of the net over its quantity, to the
 * centavo; the list price where there is no quantity.
 */
export function netUnitPrice(netAmount: number, quantity: Prisma.Decimal | number, listPrice: Prisma.Decimal | number): number {
  const q = new Prisma.Decimal(quantity);
  if (q.isZero()) return num(listPrice);
  return Number(new Prisma.Decimal(netAmount).div(q).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2));
}

export async function salesOrderPrintData(order: PrintableSalesOrder, showCost: boolean): Promise<DesignData> {
  // An order is in the currency of the quotation it books (2026-10-11).
  const currency = order.quotation.currency;
  const site = order.quotation.siteId
    ? await prisma.customerSite.findUnique({ where: { id: order.quotation.siteId }, select: { address: true, city: true } })
    : null;
  const totals = quotationTotals({
    lines: order.lines,
    discountPct: order.discountPct,
    vatRate: order.vatRate,
    vatInclusive: order.vatInclusive,
  });
  const amount = (v: number) => formatAmount(v);
  const rate = taxRateText(order.vatRate, order.taxKind);
  const contact = order.contact;

  const fields: Record<string, string> = {
    'order.number': order.number,
    'order.date': formatShortDate(order.orderDate),
    'order.dateLong': formatDate(order.orderDate),
    'order.status': statusLabel(order.status),
    'order.subject': order.quotation.subject,
    'order.poNumber': order.poNumber ?? '',
    'order.paymentTerms': `${order.termsDays} days`,
    'order.paymentMethod': order.paymentMethod ?? '',
    'order.referenceNo': order.referenceNo ?? '',
    'order.siNumber': order.siNumber ?? '',
    'order.drNumber': order.drNumber ?? '',
    'order.comment': order.comment ?? '',
    'order.draftNote': order.status === 'DRAFT' ? 'DRAFT — not yet issued.' : '',
    'order.cancelReason': order.status === 'CANCELLED' ? (order.cancelReason ?? '') : '',
    'order.currency': currency,
    'order.vatRate': rate,
    'order.subtotal': amount(totals.subtotal),
    'order.discount': totals.discountAmount > 0 ? amount(totals.discountAmount) : '',
    'order.net': amount(totals.net),
    'order.vat': amount(totals.vatAmount),
    'order.total': amount(totals.total),
    'order.marginPct': showCost && totals.cost.netMarginPct != null ? marginPctText(totals.cost.netMarginPct) : '',
    'order.cost': showCost ? amount(totals.cost.totalCost) : '',
    'order.margin': showCost ? amount(totals.cost.totalMargin) : '',
    'quotation.number': order.quotation.number,
    'quotation.subject': order.quotation.subject,
    'customer.name': order.customer.name,
    'customer.code': order.customer.code,
    'customer.address': documentAddress(order.customer, site),
    'customer.phone': order.customer.phone ?? '',
    'customer.tin': order.customer.tin ?? '',
    'contact.name': contact?.name ?? '',
    'contact.position': contact?.position ?? '',
    'contact.nameAndPosition': contact ? `${contact.name}${contact.position ? `, ${contact.position}` : ''}` : '',
    'contact.email': contact?.email ?? '',
    'contact.phone': contact?.phone || contact?.mobile || '',
    'contact.mobile': contact?.mobile || contact?.phone || '',
    'owner.name': order.owner.name,
    'owner.position': order.owner.position ?? '',
    'owner.email': order.owner.email ?? '',
    'owner.phone': (await contactOf(order.ownerId)).phone ?? '',
  };

  const rows: DesignRow[] = [];
  let n = 0;
  order.lines.forEach((l, i) => {
    if (l.isHeading) {
      rows.push({ heading: (l.title ?? '').trim() });
      return;
    }
    const m = totals.lines[i];
    const qtyText = formatQuantity(l.quantity);
    const title = (l.title ?? '').trim();
    const description = (l.description ?? '').trim();
    rows.push({
      cells: {
        no: String(++n),
        product: title ? (description ? { title, body: description } : { title }) : description,
        qtyUnit: `${qtyText} ${l.unit}`,
        qty: qtyText,
        unit: l.unit,
        // After the discount: the order paper shows no discount, its lines carry it.
        unitPrice: amount(netUnitPrice(m.netAmount, l.quantity, l.unitPrice)),
        amount: amount(m.netAmount),
        group: l.group ?? '',
        ...(showCost
          ? {
              cost: {
                title: l.costAmount == null ? '' : amount(num(l.costAmount)),
                body: l.providerSupplier?.name ?? l.providerUser?.name ?? undefined,
                // The line's cost note (how the cost was worked out) under it
                // (2026-11-19, the owner's call); the table's `lineNotes`
                // switch in Admin › PDF Templates leaves it off.
                note: l.costNote?.trim() || undefined,
              },
              // The margin after the discount and, under it, its share.
              margin:
                m.netMargin == null
                  ? ''
                  : m.netMarginPct == null
                    ? amount(m.netMargin)
                    : { title: amount(m.netMargin), body: marginPctText(m.netMarginPct) },
            }
          : {}),
      },
    });
  });

  // The money as the owner's slide has it (2026-10-12): cells, the figure
  // over its label — Total price (the sum after the discount, before VAT),
  // Total cost and Margin, then VAT, VAT included and Margin (%) — and NO
  // discount: the lines already carry it. Cost and margin only for a caller
  // who may see cost (the standard layout lays them out three to a band).
  const vatLabel = order.vatInclusive ? `VAT included (${rate})` : `VAT (${rate})`;
  const totalRows: PdfTotal[] = showCost
    ? [
        { label: 'Total price', value: amount(totals.netOfTax) },
        { label: 'Total cost', value: amount(totals.cost.totalCost) },
        { label: 'Margin', value: amount(totals.cost.totalMargin) },
        { label: vatLabel, value: amount(totals.vatAmount) },
        { label: order.vatInclusive ? 'Total' : 'VAT included', value: amount(totals.total), bold: true },
        { label: 'Margin (%)', value: totals.cost.netMarginPct == null ? '—' : totals.cost.netMarginPct.toFixed(2) },
      ]
    : [
        { label: 'Total price', value: amount(totals.netOfTax) },
        { label: vatLabel, value: amount(totals.vatAmount) },
        { label: order.vatInclusive ? 'Total' : 'VAT included', value: amount(totals.total), bold: true },
      ];

  // Prepared by the author; then the route as the workflow names its steps
  // (rule 6) — Team Leader, Back Support / Admin, Cost Controller, CEO
  // approval — who signed and when, else who is assigned with "Pending"
  // under them (`orderRouteSlots`, which says what a draft, an issued and a
  // cancelled order print); an order no route carried prints who actually
  // issued it (`unroutedOrderSignoff`).
  const slots = await orderRouteSlots(order);
  const signatories: Signatory[] = [
    {
      role: 'Prepared by',
      name: order.owner.name,
      position: order.owner.position ?? undefined,
      phone: fields['owner.phone'] || undefined,
      email: order.owner.email ?? undefined,
      // The submit instant when they signed a step of their own then (the CEO's own order).
      at: preparedAt(slots) ?? order.createdAt,
    },
    ...(slots.length ? slotSignatories(slots) : await unroutedOrderSignoff(order)),
  ];

  return { title: `${order.number} — Sales Order`, fields, rows, totals: totalRows, signatories };
}

/**
 * The paper prints through the layout in Admin › PDF Templates (the standard
 * one is landscape, in the quotation template's dress). A caller who may not
 * see cost prints a layout with the cost columns taken out, and data that
 * never carried a cost.
 */
salesOrderRoutes.get(
  '/:id/pdf',
  requireAnyOrDecider('gops.sales_orders.view_all', 'gops.sales_orders.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const order = await printableSalesOrder(me, req.params.id, res.locals.deciderOnly === true);
    const showCost = canSeeOrderCost(me, order.ownerId);
    const { design } = await salesOrderDesign();
    const data = await salesOrderPrintData(order, showCost);
    const bare = await renderDesigned(showCost ? design : withoutCostColumns(design), data);
    // The order's attachments — the quotation's, copied when it was raised,
    // and its own — print behind it (2026-10-12) unless `?attachments=0`.
    const files = req.query.attachments === '0' ? [] : await attachedFiles('sales_order', order.id);
    const { pdf, listed } = await withAttachments(bare, files, {
      title: 'Sales order',
      number: order.number,
      reference: order.customer.name,
    });

    await audit(
      {
        entityType: 'sales_order',
        entityId: order.id,
        action: 'EXPORTED',
        summary: `Printed sales order ${order.number}${listed ? ` with ${listed} attachment${listed === 1 ? '' : 's'}` : ''}`,
      },
      req,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Sales Order', number: order.number, author: order.owner.name, date: order.orderDate })));
    res.send(pdf);
  }),
);

/** Which of a quotation's revisions' lines the create panel offers — its value revision's. */
export { valueRevision };
