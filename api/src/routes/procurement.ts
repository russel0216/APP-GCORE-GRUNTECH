import { QUOTATION_CURRENCY_CODES, quotationTotals } from '../shared/quotation';
import { isImportationOrder } from '../shared/importation';
import { noRateMessage, orderInPesos, orderLandedTotal, rateForOrder, receiptUnitCost, restateReceiptLine, RESTATE_SELECT, basisWords, discountFactor } from '../shared/receiptCost';
import { Router } from 'express';
import { stockRequestRoute } from '../shared/stockRequestRoute';
import { z } from 'zod';
import { Prisma, PrStatus, PurchaseKind, PoStatus, CanvassStatus } from '@prisma/client';
import { prisma } from '../prisma';
import { termsSections } from '../shared/procurementTerms';
import { handler, parseBody, listQuery, listResult, orderBy, notFound, badRequest, forbidden, idsFilter, deleteOrRefuse, type ListQuery, assertMayDelete, mayDeleteDocument } from '../http/kit';
import { deleteAttachmentsOf, registerAttachmentGuard } from '../shared/attachments';
import { attachedFiles, copyAttachments, withAttachments } from '../shared/pdfAttachments';
import { authenticate, require_, requireAny, currentUser } from '../auth/middleware';
import { can, canEditRecord, type ResolvedUser } from '../permissions/resolve';
import { audit } from '../shared/audit';
import { visibleOwners } from '../shared/team';
import { registerSearch } from '../shared/search';
import { nextNumber } from '../shared/numbering';
import {
  submitForApproval,
  onApprovalSettled,
  approvalSlots,
  preparedAt,
  slotSignatories,
  byHighestRole,
  withoutCoSignedRepeats,
  contactOf,
  cancelOpenRequest,
  routeBrief,
  onApprovalReopened,
  mayDecide,
  type ApprovalOutcome,
} from '../shared/approvals';
import {
  renderDocument,
  formatMoney,
  formatAmount,
  formatDate,
  formatShortDate,
  formatQuantity,
  statusLabel,
  companyCurrency,
  type PdfCell,
  type PdfSection,
  type Signatory,
} from '../shared/pdf';
import { manilaDate } from '../shared/day';
import { LIST_CAP, listReference, totalLabel, bracketed, counted, bracketNote, listNotes, recordNamed, choice, sendListPdf, ratePct } from '../shared/listPaper';
import {
  postJobCost,
  releaseCommitment,
  reverseJobCost,
  availableBudget,
  overBudgetIsBlocked,
} from '../shared/inventory';
import { contentDisposition, paperFileName } from '../shared/paperName';
import { awardSummary, canvassFigures, MAX_SHEET_SUPPLIERS, type SheetColumn, type SheetLine } from '../shared/canvassMath';
import { jobCostingIds } from '../shared/costingSets';
import { salesOrderSpend } from '../shared/orderStock';
import { checkQuotationTarget, quotationSpend } from '../shared/quotationBuying';
import { distinctTexts, memoryTerm, MEMORY_SCAN } from '../shared/memory';
import { checkOfficeLines } from '../shared/officePurchases';
import { OFFICE_LINE_SELECT } from '../shared/officeBudget';

/** What a purchase is for, in words — the lists, the papers and the trail. */
export function purchaseKindLabel(kind: string): string {
  return kind === 'DIRECT_TO_JOB' ? 'Direct to project' : kind === 'SALES_ORDER' ? 'For a sales order' : kind === 'QUOTATION' ? 'For a quotation' : kind === 'OFFICE' ? 'For the office budget' : 'Stock replenishment';
}

/**
 * A request bought for a sales order names an ISSUED one (2026-10-21): a
 * draft or pending order may still change, a cancelled one sells nothing.
 */
async function checkSalesOrderTarget(salesOrderId: string) {
  const so = await prisma.salesOrder.findUnique({ where: { id: salesOrderId }, select: { number: true, status: true } });
  if (!so) throw badRequest('That sales order does not exist');
  if (so.status !== 'ISSUED') throw badRequest(`${so.number} is ${statusLabel(so.status).toLowerCase()} — buy for an issued sales order`);
}

const D = (v: number | string | null | undefined) =>
  v === null || v === undefined ? new Prisma.Decimal(0) : new Prisma.Decimal(v);
const num = (v: Prisma.Decimal | null | undefined) => (v == null ? 0 : Number(v));
const cents = (n: number) => Math.round(n * 100) / 100;

function asDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const date = new Date(v);
  if (Number.isNaN(date.getTime())) throw badRequest(`"${v}" is not a valid date`);
  return date;
}

// ── The printed lists ────────────────────────────────────────────────────────
//
// Every register here has a printed twin, `GET <list>/pdf` above `/:id`: the
// SAME where-builder the list reads (with `?ids=`, the rows ticked, ANDed
// with the visibility rule), the list's own sort, at most LIST_CAP rows, a
// reference that names every filter that narrowed it, and an EXPORTED audit
// row with entityId 'list' (rule 6, A5). The helpers are shared/listPaper.

// ════════════════════════════════════════════════════════════════════
//  PURCHASE REQUESTS
// ════════════════════════════════════════════════════════════════════

export const purchaseRequestRoutes = Router();
purchaseRequestRoutes.use(authenticate);

function presentPr(pr: Record<string, unknown>) {
  const items = (pr.items ?? []) as Record<string, unknown>[];
  return {
    ...pr,
    items: items.map((i) => ({
      ...i,
      quantity: num(i.quantity as Prisma.Decimal),
      estimatedCost: num(i.estimatedCost as Prisma.Decimal),
      estimatedAmount: num(i.estimatedAmount as Prisma.Decimal),
      orderedQty: num(i.orderedQty as Prisma.Decimal),
      pulledQty: num(i.pulledQty as Prisma.Decimal),
    })),
    estimatedTotal: items.reduce((s, i) => s + num(i.estimatedAmount as Prisma.Decimal), 0),
  };
}

const PR_SORTS = ['number', 'neededBy', 'createdAt'];

/**
 * Which purchase requests a list query means — ONE rule for the list and its
 * printed twin. A `view_own` holder sees their own requests whatever the
 * scope says (`mine` is then true), exactly as `chainOverview()` counts them.
 */
function prListWhere(me: ResolvedUser, q: ListQuery): { where: Prisma.PurchaseRequestWhereInput; mine: boolean } {
  const and: Prisma.PurchaseRequestWhereInput[] = [];
  const onlyOwn = !me.isSuperAdmin && !me.permissions.has('gchain.purchase_requests.view_all');
  const mine = onlyOwn || q.scope === 'mine';
  // View Own covers one's DIRECT REPORTS' requests too (2026-10-19), so a
  // Team Leader or Technical Manager sees what their team asked for; the
  // "Mine" switch is one's own alone.
  // View Team reads the whole team's requests the same way.
  if (onlyOwn && q.scope !== 'mine') {
    and.push({ OR: [{ requestedById: { in: visibleOwners(me, 'gchain', 'purchase_requests') } }, { requestedBy: { supervisorId: me.id } }] });
  }
  else if (mine) and.push({ requestedById: me.id });
  const f = q.filters;
  const status = choice(f.status, PrStatus, 'Status');
  if (status) and.push({ status });
  const kind = choice(f.kind, PurchaseKind, 'Type');
  if (kind) and.push({ kind });
  if (f.jobId) and.push({ jobId: f.jobId });
  if (f.salesOrderId) and.push({ salesOrderId: f.salesOrderId });
  if (f.quotationId) and.push({ quotationId: f.quotationId });
  if (q.search) {
    and.push({
      OR: [
        { number: { contains: q.search, mode: 'insensitive' } },
        { purpose: { contains: q.search, mode: 'insensitive' } },
        { job: { name: { contains: q.search, mode: 'insensitive' } } },
        { salesOrder: { number: { contains: q.search, mode: 'insensitive' } } },
        { quotation: { number: { contains: q.search, mode: 'insensitive' } } },
      ],
    });
  }
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  return { where: and.length ? { AND: and } : {}, mine };
}

purchaseRequestRoutes.get(
  '/',
  requireAny('gchain.purchase_requests.view_all', 'gchain.purchase_requests.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const { where } = prListWhere(me, q);

    const [rows, total] = await Promise.all([
      prisma.purchaseRequest.findMany({
        where,
        include: {
          job: { select: { id: true, number: true, name: true } },
          salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
          quotation: { select: { id: true, number: true, subject: true, customer: { select: { name: true } } } },
          requestedBy: { select: { id: true, name: true } },
          warehouse: { select: { id: true, name: true } },
          items: { select: { estimatedAmount: true } },
          _count: { select: { canvasses: true, orders: true } },
        },
        orderBy: orderBy(q, PR_SORTS, { createdAt: 'desc' }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.purchaseRequest.count({ where }),
    ]);

    res.json(
      listResult(
        rows.map((r) => ({
          id: r.id,
          number: r.number,
          kind: r.kind,
          status: r.status,
          purpose: r.purpose,
          neededBy: r.neededBy,
          createdAt: r.createdAt,
          job: r.job,
          salesOrder: r.salesOrder,
          warehouse: r.warehouse,
          requestedBy: r.requestedBy,
          itemCount: r.items.length,
          estimatedTotal: cents(r.items.reduce((s, i) => s + num(i.estimatedAmount), 0)),
          canvassCount: r._count.canvasses,
          orderCount: r._count.orders,
        })),
        total,
        q,
      ),
    );
  }),
);

/** A request that will never be bought — listed, never summed. */
const PR_CLOSED: PrStatus[] = ['CANCELLED', 'REJECTED'];

/**
 * The purchase request list on paper — the list as filtered (or the rows
 * ticked, `?ids=`), through `prListWhere`, so the paper is the screen and a
 * `view_own` holder prints only their own. Estimates are what the screen
 * shows; the total leaves out the cancelled and rejected, whose figures print
 * in brackets. Above `/:id`.
 */
purchaseRequestRoutes.get(
  '/pdf',
  requireAny('gchain.purchase_requests.view_all', 'gchain.purchase_requests.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const { where, mine } = prListWhere(me, q);
    const [rows, count, live, closed, currency, project] = await Promise.all([
      prisma.purchaseRequest.findMany({
        where,
        include: {
          job: { select: { number: true, name: true } },
          salesOrder: { select: { number: true, customer: { select: { name: true } } } },
          requestedBy: { select: { name: true } },
          warehouse: { select: { name: true } },
          items: { select: { estimatedAmount: true } },
        },
        orderBy: orderBy(q, PR_SORTS, { createdAt: 'desc' }),
        take: LIST_CAP,
      }),
      prisma.purchaseRequest.count({ where }),
      prisma.purchaseRequestItem.aggregate({
        where: { request: { AND: [where, { status: { notIn: PR_CLOSED } }] } },
        _sum: { estimatedAmount: true },
      }),
      prisma.purchaseRequest.count({ where: { AND: [where, { status: { in: PR_CLOSED } }] } }),
      companyCurrency(),
      recordNamed('project', q.filters.jobId),
    ]);

    const f = q.filters;
    const reference = listReference(count, rows.length, ['purchase request', 'purchase requests'], [
      q.search && `search "${q.search}"`,
      f.status && `status ${statusLabel(f.status)}`,
      f.kind && purchaseKindLabel(f.kind).toLowerCase(),
      project,
      mine && 'raised by me',
      f.ids && 'the rows selected',
    ]);
    const estimated = (r: (typeof rows)[number]) => r.items.reduce((s, i) => s.add(i.estimatedAmount), new Prisma.Decimal(0));

    // Eight columns: landscape, each sized from what it holds (rule 6).
    const sections: PdfSection[] = [
      {
        kind: 'table',
        head: ['Number', 'Request', 'Type', 'Lines', `Estimated (${currency})`, 'Raised by', 'Needed by', 'Status'],
        align: ['left', 'left', 'left', 'right', 'right', 'left', 'left', 'left'],
        rows: rows.map((r) => [
          r.number,
          {
            title: r.purpose,
            body: r.job
              ? `${r.job.number} — ${r.job.name}`
              : r.salesOrder
                ? `${r.salesOrder.number} — ${r.salesOrder.customer.name}`
                : r.kind === 'OFFICE'
                  ? 'Office budget'
                  : (r.warehouse?.name ?? 'Stock'),
          },
          r.kind === 'DIRECT_TO_JOB' ? 'Direct to job' : r.kind === 'SALES_ORDER' ? 'Sales order' : r.kind === 'QUOTATION' ? 'Quotation' : r.kind === 'OFFICE' ? 'Office budget' : 'Stock',
          String(r.items.length),
          bracketed(formatAmount(estimated(r).toFixed(2)), !PR_CLOSED.includes(r.status)),
          r.requestedBy.name,
          r.neededBy ? formatShortDate(r.neededBy) : '',
          statusLabel(r.status),
        ]),
      },
      {
        kind: 'totals',
        rows: [
          {
            label: totalLabel('Estimated total', count, rows.length),
            value: formatMoney(num(live._sum.estimatedAmount), currency),
            bold: true,
          },
        ],
      },
    ];
    sections.push(...listNotes([bracketNote(closed, ['cancelled or rejected request', 'cancelled or rejected requests'])]));

    const pdf = await renderDocument({ title: 'Purchase Requests', date: new Date(), reference, landscape: true, sections });
    await audit(
      {
        entityType: 'purchase_request',
        entityId: 'list',
        action: 'EXPORTED',
        summary: `Exported the purchase request list as PDF (${rows.length} request(s))`,
      },
      req,
    );
    sendListPdf(res, pdf, 'purchase-requests.pdf');
  }),
);

// ── The requisition page's helpers (2026-10-13) ─────────────────────────────
//
// The owner's call: "Purchase request in Project should not be popup window,
// it should be a full form with line item and budget allocation". The page
// (`/g-ops/purchase-requests/new?jobId=`, `/…/:id/edit`) reads three
// things before anything is saved, each declared above `/:id`: the project's
// budget by budget line, what a line may be filled from (the project's
// costing and the item master), and the route submitting would take.

/** Whoever may raise or change a request — the page's own readers. */
const PR_WRITERS = [
  'gchain.purchase_requests.create',
  'gchain.purchase_requests.edit_own',
  'gchain.purchase_requests.edit_all',
] as const;

// The project's budget by budget line lives in `shared/projectBudget.ts`
// since 2026-11-09 (with what is still waiting on each line); re-exported
// here for the routes that read it from this module.
import { projectBudgetByLine } from '../shared/projectBudget';
export { projectBudgetByLine };

/**
 * The issued sales orders a request may buy for (2026-10-21), newest first:
 * number, customer and the quotation's subject — names only, behind the
 * request's own rights, so a purchasing officer with no sales right can pick
 * one. `?q=` searches the number, the customer and the subject.
 */
purchaseRequestRoutes.get(
  '/sales-orders',
  requireAny(...PR_WRITERS),
  handler(async (req, res) => {
    res.json(await issuedSalesOrders(String(req.query.q ?? '').trim()));
  }),
);

/** Quotations that may be bought ahead for: open, or won with no sales order issued. */
async function buyableQuotations(q: string) {
  const rows = await prisma.quotation.findMany({
    where: {
      outcome: { in: ['OPEN', 'SUBMITTED', 'NEGOTIATION', 'WON'] },
      salesOrders: { none: { status: 'ISSUED' } },
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: 'insensitive' } },
              { subject: { contains: q, mode: 'insensitive' } },
              { customer: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { id: true, number: true, subject: true, customer: { select: { name: true } } },
  });
  return rows.map((r) => ({ id: r.id, number: r.number, customer: r.customer.name, subject: r.subject ?? '' }));
}

/**
 * The quotations a request may buy ahead for (2026-11-10): still open, or won
 * with no sales order issued yet — number, customer and subject only, behind
 * the request's own rights. `?q=` searches the three.
 */
purchaseRequestRoutes.get(
  '/quotations',
  requireAny(...PR_WRITERS),
  handler(async (req, res) => {
    res.json(await buyableQuotations(String(req.query.q ?? '').trim()));
  }),
);

/** The issued sales orders a purchase may be for — the request's and the order's pickers. */
async function issuedSalesOrders(q: string) {
  const rows = await prisma.salesOrder.findMany({
    where: {
      status: 'ISSUED',
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: 'insensitive' } },
              { customer: { name: { contains: q, mode: 'insensitive' } } },
              { quotation: { subject: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    orderBy: { orderDate: 'desc' },
    take: 30,
    select: {
      id: true,
      number: true,
      orderDate: true,
      customer: { select: { name: true } },
      quotation: { select: { subject: true } },
    },
  });
  return rows.map((r) => ({ id: r.id, number: r.number, orderDate: r.orderDate, customer: r.customer.name, subject: r.quotation.subject }));
}

purchaseRequestRoutes.get(
  '/budget',
  requireAny(...PR_WRITERS),
  handler(async (req, res) => {
    // Bought for a sales order: the order's quoted cost and what it has spent.
    if (req.query.salesOrderId) {
      const salesOrderId = String(req.query.salesOrderId);
      const so = await prisma.salesOrder.findUnique({
        where: { id: salesOrderId },
        select: { id: true, number: true, status: true, customer: { select: { name: true } } },
      });
      if (!so) throw notFound('Sales order not found');
      res.json({ salesOrder: { id: so.id, number: so.number, status: so.status, customer: so.customer.name }, spend: await salesOrderSpend(so.id) });
      return;
    }
    // Bought ahead for a quotation (2026-11-10): its quoted cost and what was spent on it.
    if (req.query.quotationId) {
      const q = await prisma.quotation.findUnique({
        where: { id: String(req.query.quotationId) },
        select: { id: true, number: true, subject: true, outcome: true, customer: { select: { name: true } } },
      });
      if (!q) throw notFound('Quotation not found');
      res.json({ quotation: { id: q.id, number: q.number, subject: q.subject, outcome: q.outcome, customer: q.customer.name }, spend: await quotationSpend(q.id) });
      return;
    }
    const jobId = String(req.query.jobId ?? '');
    if (!jobId) throw badRequest('Name the project');
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, number: true, name: true } });
    if (!job) throw notFound('Project not found');
    // The project's number and name come too: the page's header names it for
    // a requester who cannot list projects.
    res.json({ job, ...(await projectBudgetByLine(jobId)), blocked: await overBudgetIsBlocked() });
  }),
);

/**
 * What a line may be filled from, as it is typed: the project's costing lines
 * (its own estimate — name, description, unit, quantity, budget line) and the
 * item master (code, part number, name, unit, budget line). A COST comes only
 * where the caller may see it: the costing's to a costing or budget reader or
 * the project's manager, an item's standard cost to an item or costing
 * reader — the quotation's suggestion rule. Without `q` the costing's lines
 * come whole ("Add from costing…"); the items need a word.
 */
export async function lineSuggestions(me: ResolvedUser, term: string, jobId: string, salesOrderId = '') {
  const job = jobId
    ? await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, costingId: true, projectManagerId: true } })
    : null;
  // Every costing the project was built from (2026-10-19), the first first.
  const costingIds = job ? await jobCostingIds(job) : [];
  const seesCostingCost =
    can(me, 'gops.costing.view_all') ||
    can(me, 'gops.budget_monitoring.view_all') ||
    (job !== null && job.projectManagerId === me.id);
  const seesItemCost = can(me, 'gchain.items.view_all') || can(me, 'gops.costing.view_all');
  const words = term
    ? {
        OR: [
          { name: { contains: term, mode: 'insensitive' as const } },
          { description: { contains: term, mode: 'insensitive' as const } },
        ],
      }
    : {};
  const [costing, items] = await Promise.all([
    job
      ? prisma.costingLine.findMany({
          where: { costingId: { in: costingIds }, isHeading: false, ...words },
          orderBy: [{ costCategory: { sortOrder: 'asc' } }, { sortOrder: 'asc' }],
          take: term ? 25 : 500,
          select: {
            id: true,
            name: true,
            description: true,
            quantity: true,
            unit: true,
            unitCost: true,
            itemId: true,
            item: { select: { partNumber: true } },
            costCategory: { select: { id: true, code: true, name: true } },
            supplierName: true,
            supplier: { select: { name: true } },
          },
        })
      : [],
    term
      ? prisma.item.findMany({
          where: {
            isActive: true,
            OR: [
              { name: { contains: term, mode: 'insensitive' } },
              { code: { contains: term, mode: 'insensitive' } },
              { partNumber: { contains: term, mode: 'insensitive' } },
            ],
          },
          orderBy: { name: 'asc' },
          take: 15,
          select: {
            id: true,
            code: true,
            partNumber: true,
            name: true,
            description: true,
            unit: true,
            standardCost: true,
            costCategory: { select: { id: true, code: true, name: true } },
          },
        })
      : [],
  ]);
  // A sales order's own lines (2026-10-21): what was sold, with the cost the
  // quotation carried where the caller may see it (the quotation's rule).
  const order = salesOrderId
    ? await prisma.salesOrder.findUnique({
        where: { id: salesOrderId },
        select: {
          ownerId: true,
          lines: {
            where: {
              isHeading: false,
              ...(term
                ? {
                    OR: [
                      { title: { contains: term, mode: 'insensitive' as const } },
                      { description: { contains: term, mode: 'insensitive' as const } },
                      { partNumber: { contains: term, mode: 'insensitive' as const } },
                    ],
                  }
                : {}),
            },
            orderBy: { sortOrder: 'asc' },
            take: term ? 25 : 500,
            select: {
              id: true,
              title: true,
              description: true,
              partNumber: true,
              quantity: true,
              unit: true,
              unitCost: true,
              providerSupplier: { select: { name: true } },
            },
          },
        },
      })
    : null;
  const seesOrderCost =
    !!order && (canEditRecord(me, 'gops', 'sales_orders', order.ownerId) || can(me, 'gops.costing.view_all'));
  return {
    salesOrder: (order?.lines ?? []).map((l) => ({
      id: l.id,
      itemId: null as string | null,
      partNumber: l.partNumber,
      name: l.title ?? l.description,
      description: l.title && l.description !== l.title ? l.description : '',
      quantity: num(l.quantity),
      unit: l.unit,
      unitCost: seesOrderCost && l.unitCost != null ? num(l.unitCost) : null,
      costCategory: null as { id: string; code: string; name: string } | null,
      supplier: l.providerSupplier?.name ?? null,
    })),
    costing: costing.map((l) => ({
      id: l.id,
      itemId: l.itemId,
      partNumber: l.item?.partNumber ?? null,
      name: l.name ?? l.description,
      description: l.name && l.description !== l.name ? l.description : '',
      quantity: num(l.quantity),
      unit: l.unit,
      unitCost: seesCostingCost ? num(l.unitCost) : null,
      costCategory: l.costCategory,
      /** Who the costing says supplies it — the request's preferred supplier when it names none. */
      supplier: l.supplier?.name ?? l.supplierName ?? null,
    })),
    items: items.map((i) => ({
      id: i.id,
      code: i.code,
      partNumber: i.partNumber,
      name: i.name,
      description: i.description ?? '',
      unit: i.unit,
      unitCost: seesItemCost && i.standardCost != null ? num(i.standardCost) : null,
      costCategory: i.costCategory,
    })),
  };
}

purchaseRequestRoutes.get(
  '/suggest',
  requireAny(...PR_WRITERS),
  handler(async (req, res) => {
    res.json(
      await lineSuggestions(currentUser(req), String(req.query.q ?? '').trim(), String(req.query.jobId ?? ''), String(req.query.salesOrderId ?? '')),
    );
  }),
);

/**
 * A line's description remembers (2026-10-26, the owner's call: "Purchase
 * Request and Purchase Order description … like in quotation"): what was
 * written under a line before, newest first, on requests the caller may read
 * (`prListWhere`'s own rule) and, for a holder of a purchase order View key,
 * on orders — the item named on the line (`name`) first, then any. Values
 * only, never a figure; each text once (`shared/memory.ts`).
 */
async function descriptionMemory(me: ResolvedUser, q: string, name: string): Promise<string[]> {
  const like = q ? { contains: q, mode: 'insensitive' as const } : undefined;
  const readsPr = me.isSuperAdmin || can(me, 'gchain.purchase_requests.view_all') || can(me, 'gchain.purchase_requests.view_own');
  const readsPo = me.isSuperAdmin || can(me, 'gchain.purchase_orders.view_all') || can(me, 'gchain.purchase_orders.view_own');
  const prWhere = readsPr ? prListWhere(me, { page: 1, pageSize: 1, search: '', sort: null, dir: 'desc', scope: 'all', filters: {} }).where : null;
  const read = async (named: boolean) => {
    const nameWhere = named && name ? { name: { equals: name, mode: 'insensitive' as const } } : {};
    const [prLines, poLines] = await Promise.all([
      prWhere
        ? prisma.purchaseRequestItem.findMany({
            where: { description: { not: '', ...(like ?? {}) }, ...nameWhere, request: prWhere },
            select: { description: true },
            orderBy: { request: { createdAt: 'desc' } },
            take: MEMORY_SCAN,
          })
        : [],
      readsPo
        ? prisma.purchaseOrderItem.findMany({
            where: { description: { not: '', ...(like ?? {}) }, ...nameWhere },
            select: { description: true },
            orderBy: { order: { createdAt: 'desc' } },
            take: MEMORY_SCAN,
          })
        : [],
    ]);
    return [...prLines, ...poLines].map((l) => l.description);
  };
  const first = name ? await read(true) : [];
  return distinctTexts([...first, ...(await read(false))], q);
}

purchaseRequestRoutes.get(
  '/suggest/fields',
  requireAny(...PR_WRITERS),
  handler(async (req, res) => {
    if (String(req.query.field ?? 'description') !== 'description') throw badRequest('Field must be description');
    res.json(await descriptionMemory(currentUser(req), memoryTerm(req.query.q), memoryTerm(req.query.name)));
  }),
);

/**
 * The route submitting would take — "Submit for approval sends it to …" on
 * the page, as the request stands (`amount`) and in its requester's name (the
 * request's own when one is named, else the caller's).
 */
purchaseRequestRoutes.get(
  '/route',
  requireAny(...PR_WRITERS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const amount = Number(req.query.amount ?? 0);
    if (!Number.isFinite(amount) || amount < 0) throw badRequest('The amount is not a number');
    const requestId = req.query.requestId ? String(req.query.requestId) : null;
    const pr = requestId
      ? await prisma.purchaseRequest.findUnique({ where: { id: requestId }, select: { requestedById: true, jobId: true, kind: true, items: { select: { itemId: true } } } })
      : null;
    if (requestId && !pr) throw notFound('Purchase request not found');
    const jobId = pr?.jobId ?? (req.query.jobId ? String(req.query.jobId) : null);
    // A warehouse request's own route (2026-11-25) — as the page stands
    // (`kind`, `itemIds`), else as the request is saved.
    const kind = req.query.kind ? String(req.query.kind) : (pr?.kind ?? 'DIRECT_TO_JOB');
    const itemIds = req.query.itemIds !== undefined ? String(req.query.itemIds).split(',').filter(Boolean).slice(0, 500) : (pr?.items.map((i) => i.itemId) ?? []);
    const stock = await stockRequestRoute(kind, itemIds);
    res.json({
      route:
        (stock.optionId ? await routeBrief('purchase_request', amount, pr?.requestedById ?? me.id, stock.optionId, { jobId }) : null) ??
        (await routeBrief('purchase_request', amount, pr?.requestedById ?? me.id, null, { jobId })),
      stockRoute: stock.route,
    });
  }),
);

async function loadPr(id: string) {
  return prisma.purchaseRequest.findUnique({
    where: { id },
    include: {
      job: { select: { id: true, number: true, name: true } },
      salesOrder: { select: { id: true, number: true, customer: { select: { name: true } }, quotation: { select: { subject: true } } } },
      quotation: { select: { id: true, number: true, subject: true, customer: { select: { name: true } } } },
      warehouse: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, name: true, position: true } },
      items: {
        orderBy: { sortOrder: 'asc' },
        include: {
          item: { select: { id: true, code: true, name: true, unit: true } },
          costCategory: { select: { id: true, code: true, name: true } },
          officeBudgetLine: { select: { id: true, code: true, name: true, budget: { select: { id: true, name: true, year: true } } } },
        },
      },
      canvasses: {
        orderBy: { createdAt: 'desc' },
        select: { id: true, number: true, status: true, createdAt: true },
      },
      rfqs: {
        orderBy: { createdAt: 'desc' },
        select: { id: true, number: true, status: true, createdAt: true, _count: { select: { suppliers: true, items: true } } },
      },
      orders: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          number: true,
          status: true,
          total: true,
          supplier: { select: { id: true, name: true } },
        },
      },
    },
  });
}

purchaseRequestRoutes.get(
  '/:id',
  requireAny('gchain.purchase_requests.view_all', 'gchain.purchase_requests.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const pr = await loadPr(req.params.id);
    if (!pr) throw notFound('Purchase request not found');

    // Budget position per category, so the requester sees what is left before
    // they ask for more.
    // The request's OWN net commitment (an approved one committed its
    // estimate) is left out, so "This request" is never counted twice — once
    // in "Already committed" and again against what is left.
    const budget: Record<string, Awaited<ReturnType<typeof availableBudget>>> = {};
    if (pr.jobId) {
      const categoryIds = [...new Set(pr.items.map((i) => i.costCategoryId).filter(Boolean))] as string[];
      const own = await prisma.jobCostEntry.groupBy({
        by: ['costCategoryId'],
        where: { jobId: pr.jobId, state: 'COMMITTED', sourceType: 'purchase_request', sourceId: pr.id },
        _sum: { amount: true },
      });
      for (const categoryId of categoryIds) {
        const b = await availableBudget(prisma, pr.jobId, categoryId);
        const mine = num(own.find((o) => o.costCategoryId === categoryId)?._sum.amount);
        budget[categoryId] = mine
          ? { ...b, committed: Math.round((b.committed - mine) * 100) / 100, available: Math.round((b.available + mine) * 100) / 100 }
          : b;
      }
    }

    res.json({
      ...presentPr(pr as unknown as Record<string, unknown>),
      orders: pr.orders.map((o) => ({ ...o, total: num(o.total) })),
      budget,
      // A sales order's purchase is measured against the order's quoted cost.
      spend: pr.kind === 'QUOTATION' && pr.quotationId ? await quotationSpend(pr.quotationId) : pr.salesOrderId ? await salesOrderSpend(pr.salesOrderId) : null,
      // The routes' own rules (prForEdit, /withdraw): a draft is changed, and
      // a pending one pulled back, by its requester or an edit_all holder.
      canEdit: pr.status === 'DRAFT' && mayEditPr(me, pr),
      /** What the page's save claims on (`PUT /:id/sheet`'s `version`). */
      version: pr.updatedAt.toISOString(),
      canWithdraw: pr.status === 'PENDING_APPROVAL' && mayEditPr(me, pr),
      // POST /:id/cancel's own rule, short of the canvass check it makes itself.
      canCancel: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(pr.status) && pr.orders.length === 0 && mayEditPr(me, pr),
      // DELETE /:id's own rule. A warehouse request is never deleted (2026-11-25).
      canDelete:
        pr.kind !== 'STOCK_REPLENISHMENT' &&
        ['DRAFT', 'REJECTED', 'CANCELLED'].includes(pr.status) &&
        can(me, 'gchain.purchase_requests.delete') &&
        mayDeleteDocument(me, pr.requestedById),
      kept: pr.kind === 'STOCK_REPLENISHMENT',
    });
  }),
);

/**
 * One line of the requisition page's save — `POST /` with `lines[]` and
 * `PUT /:id/sheet`. A line sent with its `id` is updated in place; a line
 * left out is removed (the costing sheet's rule, never delete-and-recreate).
 * `name` is the bold title; a line typed as a name alone carries it as its
 * description too, because every older reader prints `description`.
 */
/** Goods or a service (2026-10-21). */
const LINE_NATURES = ['GOODS', 'SERVICE'] as const;
type LineNatureKey = (typeof LINE_NATURES)[number];

/**
 * A line's nature, checked: a service is never stock — it names no item and
 * cannot be bought to replenish the warehouse (it is received as "service
 * rendered", never shelved).
 */
function checkNature(kind: string, nature: string | null | undefined, itemId: string | null | undefined, n: number, what: string): LineNatureKey {
  const value: LineNatureKey = nature === 'SERVICE' ? 'SERVICE' : 'GOODS';
  if (value === 'SERVICE') {
    if (kind === 'STOCK_REPLENISHMENT') throw badRequest(`Line ${n} (${what}): a service is not bought for stock — raise it for a project or a sales order`);
    if (itemId) throw badRequest(`Line ${n} (${what}): a service names no stock item — clear the item or make it goods`);
  }
  return value;
}

const prLineSchema = z.object({
  id: z.string().optional().nullable(),
  itemId: z.string().optional().nullable(),
  costCategoryId: z.string().optional().nullable(),
  partNumber: z.string().trim().max(120).optional().nullable(),
  name: z.string().trim().max(300).optional().nullable(),
  description: z.string().trim().max(4000).optional().nullable(),
  nature: z.enum(LINE_NATURES).optional().nullable(),
  quantity: z.number().positive('Quantity must be more than zero'),
  unit: z.string().trim().max(40).optional().nullable(),
  estimatedCost: z.number().min(0, 'An estimated cost cannot be negative').default(0),
  /** An OFFICE request's line: the office budget line it is charged to. */
  officeBudgetLineId: z.string().optional().nullable(),
});
type PrLineInput = z.infer<typeof prLineSchema>;

interface CheckedPrLine {
  id: string | null;
  itemId: string | null;
  costCategoryId: string | null;
  partNumber: string | null;
  name: string | null;
  description: string;
  nature: LineNatureKey;
  quantity: number;
  unit: string;
  estimatedCost: number;
  officeBudgetLineId: string | null;
}

/**
 * The lines as they will be written, every reference checked first: the item
 * and the budget line must exist, a line must say what it is, and on a
 * direct-to-job request every line names its budget line — the item's own
 * where it has one, else refused naming the line. `existingIds` are the
 * request's own lines; an id that is not one of them is a 400.
 */
async function checkPrLines(kind: string, lines: PrLineInput[], existingIds: string[], keepOffice: Map<string, string | null> = new Map()): Promise<CheckedPrLine[]> {
  const itemIds = [...new Set(lines.map((l) => l.itemId).filter((v): v is string => !!v))];
  const categoryIds = [...new Set(lines.map((l) => l.costCategoryId).filter((v): v is string => !!v))];
  const [items, categories] = await Promise.all([
    itemIds.length
      ? prisma.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, costCategoryId: true } })
      : [],
    categoryIds.length ? prisma.costCategory.findMany({ where: { id: { in: categoryIds } }, select: { id: true } }) : [],
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const known = new Set(categories.map((c) => c.id));
  const own = new Set(existingIds);
  // An office request's lines each name their office budget line (2026-11-27).
  const officeLines = await checkOfficeLines(
    kind,
    lines.map((l) => ({ officeBudgetLineId: l.officeBudgetLineId, label: l.name?.trim() || l.description?.trim() || 'a line', keep: l.id ? keepOffice.get(l.id) : null })),
  );
  return lines.map((l, index) => {
    const n = index + 1;
    if (l.id && !own.has(l.id)) throw badRequest(`Line ${n} is not on this request`);
    if (l.itemId && !itemById.has(l.itemId)) throw badRequest(`Line ${n}: that item is not in the item master`);
    if (l.costCategoryId && !known.has(l.costCategoryId)) throw badRequest(`Line ${n}: that budget line does not exist`);
    const name = l.name?.trim() || null;
    const description = l.description?.trim() || name;
    if (!description) throw badRequest(`Line ${n}: say what is needed`);
    const costCategoryId = l.costCategoryId || (l.itemId ? itemById.get(l.itemId)?.costCategoryId : null) || null;
    if (kind === 'DIRECT_TO_JOB' && !costCategoryId) {
      throw badRequest(`Line ${n} (${name ?? description}): choose its budget line — it is how the cost finds the project budget`);
    }
    const nature = checkNature(kind, l.nature, l.itemId, n, name ?? description);
    return {
      id: l.id || null,
      itemId: l.itemId || null,
      costCategoryId,
      partNumber: l.partNumber?.trim() || null,
      name,
      description,
      nature,
      quantity: l.quantity,
      unit: l.unit?.trim() || 'pcs',
      estimatedCost: l.estimatedCost,
      officeBudgetLineId: officeLines[index],
    };
  });
}

/** Writes the checked lines in order: updates the ones with an id, creates the rest, removes what was left out. */
async function writePrLines(tx: Prisma.TransactionClient, requestId: string, lines: CheckedPrLine[]) {
  const keep = lines.map((l) => l.id).filter((v): v is string => !!v);
  await tx.purchaseRequestItem.deleteMany({ where: { requestId, id: { notIn: keep } } });
  for (const [sortOrder, l] of lines.entries()) {
    const data = {
      itemId: l.itemId,
      costCategoryId: l.costCategoryId,
      partNumber: l.partNumber,
      name: l.name,
      description: l.description,
      nature: l.nature,
      quantity: D(l.quantity),
      unit: l.unit,
      estimatedCost: D(l.estimatedCost),
      estimatedAmount: D(cents(l.quantity * l.estimatedCost)),
      sortOrder,
      officeBudgetLineId: l.officeBudgetLineId,
    };
    if (l.id) await tx.purchaseRequestItem.update({ where: { id: l.id }, data });
    else await tx.purchaseRequestItem.create({ data: { requestId, ...data } });
  }
}

const PR_KINDS = ['DIRECT_TO_JOB', 'STOCK_REPLENISHMENT', 'SALES_ORDER', 'QUOTATION', 'OFFICE'] as const;

const prSchema = z.object({
  kind: z.enum(PR_KINDS).default('DIRECT_TO_JOB'),
  jobId: z.string().optional().nullable(),
  salesOrderId: z.string().optional().nullable(),
  quotationId: z.string().optional().nullable(),
  warehouseId: z.string().optional().nullable(),
  purpose: z.string().trim().min(3, 'Say what this is for'),
  neededBy: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  preferredSupplier: z.string().trim().max(200).optional().nullable(),
});

/** The rights on the request's edit routes: its requester's, or anybody's. */
const PR_EDIT = ['gchain.purchase_requests.edit_own', 'gchain.purchase_requests.edit_all'] as const;

/** Who may change a draft request, or pull a pending one back: edit_all, or its requester holding edit_own (rule 7). */
function mayEditPr(me: ResolvedUser, pr: { requestedById: string }): boolean {
  return canEditRecord(me, 'gchain', 'purchase_requests', pr.requestedById);
}

/**
 * The distinction that stops double-counting, held on create and on every
 * change: a direct-to-job request must name its job, a stock replenishment
 * its warehouse (and never a job).
 */
function checkPrTarget(
  kind: string,
  jobId: string | null | undefined,
  warehouseId: string | null | undefined,
  salesOrderId?: string | null,
  quotationId?: string | null,
) {
  if (kind === 'QUOTATION' && !quotationId) {
    throw badRequest('A request for a quotation must name the quotation it buys ahead for');
  }
  if (kind === 'DIRECT_TO_JOB' && !jobId) {
    throw badRequest('A direct-to-job request must name the project it is for');
  }
  if (kind === 'STOCK_REPLENISHMENT' && !warehouseId) {
    throw badRequest('A stock replenishment must name the warehouse it is for');
  }
  if (kind === 'SALES_ORDER' && !salesOrderId) {
    throw badRequest('A request for a sales order must name the sales order it buys for');
  }
}

/** Which of the three a request names, by its kind — never a job on a sales order's, never a sales order on a project's. */
function prTargets(kind: string, jobId: string | null | undefined, salesOrderId: string | null | undefined, quotationId?: string | null) {
  return {
    jobId: kind === 'DIRECT_TO_JOB' ? jobId || null : null,
    salesOrderId: kind === 'SALES_ORDER' ? salesOrderId || null : null,
    quotationId: kind === 'QUOTATION' ? quotationId || null : null,
  };
}

purchaseRequestRoutes.post(
  '/',
  require_('gchain.purchase_requests.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(prSchema.extend({ lines: z.array(prLineSchema).max(500).optional() }), req.body);
    checkPrTarget(body.kind, body.jobId, body.warehouseId, body.salesOrderId, body.quotationId);
    const targets = prTargets(body.kind, body.jobId, body.salesOrderId, body.quotationId);
    if (targets.quotationId) await checkQuotationTarget(targets.quotationId);
    if (targets.jobId) {
      const job = await prisma.job.findUnique({ where: { id: targets.jobId }, select: { id: true } });
      if (!job) throw badRequest('That project does not exist');
    }
    if (targets.salesOrderId) await checkSalesOrderTarget(targets.salesOrderId);
    // Every line is checked before the number is issued: a refused line
    // burns no number (the costing sheet's rule).
    const lines = body.lines ? await checkPrLines(body.kind, body.lines, []) : [];

    const pr = await prisma.$transaction(async (tx) => {
      const number = await nextNumber('purchase_request', tx);
      const created = await tx.purchaseRequest.create({
        data: {
          number,
          kind: body.kind,
          ...targets,
          warehouseId: body.kind === 'OFFICE' ? null : body.warehouseId || null,
          requestedById: me.id,
          purpose: body.purpose,
          neededBy: asDate(body.neededBy),
          notes: body.notes || null,
          preferredSupplier: body.preferredSupplier || null,
        },
      });
      await writePrLines(tx, created.id, lines);
      await audit(
        {
          entityType: 'purchase_request',
          entityId: created.id,
          action: 'CREATED',
          summary: `Raised ${created.number} — ${created.purpose}${lines.length ? ` (${lines.length} line${lines.length === 1 ? '' : 's'})` : ''}`,
        },
        req,
        tx,
      );
      return created;
    });

    res.status(201).json(pr);
  }),
);

async function prForEdit(req: Parameters<typeof currentUser>[0], id: string) {
  const me = currentUser(req);
  const pr = await prisma.purchaseRequest.findUnique({
    where: { id },
    include: { items: { include: { item: { select: { name: true, costCategoryId: true } } } } },
  });
  if (!pr) throw notFound('Purchase request not found');
  if (pr.status !== 'DRAFT') {
    throw badRequest(`${pr.number} is ${pr.status.toLowerCase().replace(/_/g, ' ')} and cannot be changed`);
  }
  if (!mayEditPr(me, pr)) throw forbidden('This request belongs to someone else');
  return { pr, me };
}

/**
 * Modifying a draft request's header — including what it is for.
 *
 * The kind and the project may change, under the create route's rules: a
 * direct-to-job request names its project and every line its budget line (a
 * line with none takes its item's default category, or the change is
 * refused); a stock replenishment names its warehouse and loses its project.
 * Approval snapshots the amount and the subject, so only a DRAFT is changed —
 * a pending one is pulled back first (POST /:id/withdraw).
 */
purchaseRequestRoutes.patch(
  '/:id',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const { pr } = await prForEdit(req, req.params.id);
    const body = parseBody(
      z.object({
        kind: z.enum(PR_KINDS).optional(),
        jobId: z.string().optional().nullable(),
        salesOrderId: z.string().optional().nullable(),
        quotationId: z.string().optional().nullable(),
        warehouseId: z.string().optional().nullable(),
        purpose: z.string().trim().min(3, 'Say what this is for').optional(),
        neededBy: z.string().optional().nullable(),
        notes: z.string().optional().nullable(),
        preferredSupplier: z.string().trim().max(200).optional().nullable(),
      }),
      req.body,
    );

    const kind = body.kind ?? pr.kind;
    const { jobId, salesOrderId, quotationId } = prTargets(
      kind,
      body.jobId !== undefined ? body.jobId : pr.jobId,
      body.salesOrderId !== undefined ? body.salesOrderId : pr.salesOrderId,
      body.quotationId !== undefined ? body.quotationId : pr.quotationId,
    );
    const warehouseId = kind === 'OFFICE' ? null : body.warehouseId !== undefined ? body.warehouseId || null : pr.warehouseId;
    checkPrTarget(kind, jobId, warehouseId, salesOrderId, quotationId);
    // For the office, every line names its office line — set on the request's page.
    if (kind === 'OFFICE' && pr.items.some((i) => !i.officeBudgetLineId)) {
      throw badRequest('For the office budget, every line names its office budget line — modify the request on its page');
    }
    if (salesOrderId && salesOrderId !== pr.salesOrderId) await checkSalesOrderTarget(salesOrderId);
    if (quotationId && quotationId !== pr.quotationId) await checkQuotationTarget(quotationId);

    if (jobId && jobId !== pr.jobId) {
      const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true } });
      if (!job) throw badRequest('That project does not exist');
    }
    if (warehouseId && warehouseId !== pr.warehouseId) {
      const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } });
      if (!warehouse) throw badRequest('That warehouse does not exist');
    }

    // Charged to a project, every line must find its budget line — the
    // item's own category where the line names an item that has one.
    const categoryFills: { id: string; costCategoryId: string }[] = [];
    if (kind === 'DIRECT_TO_JOB') {
      const bare: string[] = [];
      for (const line of pr.items) {
        if (line.costCategoryId) continue;
        if (line.item?.costCategoryId) categoryFills.push({ id: line.id, costCategoryId: line.item.costCategoryId });
        else bare.push(line.description);
      }
      if (bare.length) {
        throw badRequest(
          `A direct-to-job request needs a budget line on every line, and ${bare.join(', ')} ` +
            `${bare.length === 1 ? 'has' : 'have'} none. Give ${bare.length === 1 ? 'it' : 'them'} one, or remove ${
              bare.length === 1 ? 'it' : 'them'
            }, first.`,
        );
      }
    }

    const changed: string[] = [];
    if (kind !== pr.kind) {
      changed.push(kind === 'DIRECT_TO_JOB' ? 'now for a project' : kind === 'SALES_ORDER' ? 'now for a sales order' : kind === 'QUOTATION' ? 'now for a quotation' : kind === 'OFFICE' ? 'now for the office budget' : 'now for warehouse stock');
    }
    if (jobId !== pr.jobId && kind === pr.kind) changed.push('project');
    if (salesOrderId !== pr.salesOrderId && kind === pr.kind) changed.push('sales order');
    if (warehouseId !== pr.warehouseId) changed.push('warehouse');
    if (body.purpose !== undefined && body.purpose !== pr.purpose) changed.push('purpose');
    if (body.neededBy !== undefined && (asDate(body.neededBy)?.getTime() ?? null) !== (pr.neededBy?.getTime() ?? null)) {
      changed.push('needed by');
    }
    if (body.notes !== undefined && (body.notes || null) !== pr.notes) changed.push('notes');
    if (body.preferredSupplier !== undefined && (body.preferredSupplier || null) !== pr.preferredSupplier) {
      changed.push('preferred supplier');
    }
    if (categoryFills.length) changed.push(`budget line filled on ${categoryFills.length} line${categoryFills.length === 1 ? '' : 's'}`);

    await prisma.$transaction(async (tx) => {
      // Claimed on DRAFT: a submit that landed since the read above wins.
      const claimed = await tx.purchaseRequest.updateMany({
        where: { id: pr.id, status: 'DRAFT' },
        data: {
          kind,
          jobId,
          salesOrderId,
          quotationId,
          warehouseId,
          ...(body.purpose !== undefined ? { purpose: body.purpose } : {}),
          ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
          ...(body.neededBy !== undefined ? { neededBy: asDate(body.neededBy) } : {}),
          ...(body.preferredSupplier !== undefined ? { preferredSupplier: body.preferredSupplier || null } : {}),
        },
      });
      if (!claimed.count) throw badRequest(`${pr.number} was submitted a moment ago and cannot be changed`);
      for (const fill of categoryFills) {
        await tx.purchaseRequestItem.update({ where: { id: fill.id }, data: { costCategoryId: fill.costCategoryId } });
      }
      // No longer for the office: its lines charge no office line.
      if (kind !== 'OFFICE') await tx.purchaseRequestItem.updateMany({ where: { requestId: pr.id, officeBudgetLineId: { not: null } }, data: { officeBudgetLineId: null } });
      await audit(
        {
          entityType: 'purchase_request',
          entityId: pr.id,
          action: 'UPDATED',
          summary: `Modified ${pr.number}${changed.length ? `: ${changed.join(', ')}` : ''}`,
        },
        req,
        tx,
      );
    });

    const full = await loadPr(pr.id);
    res.json(presentPr(full as unknown as Record<string, unknown>));
  }),
);

const prItemSchema = z.object({
  itemId: z.string().optional().nullable(),
  costCategoryId: z.string().optional().nullable(),
  description: z.string().trim().min(1, 'Describe what is needed'),
  quantity: z.number().positive('Quantity must be more than zero'),
  unit: z.string().trim().min(1).default('pcs'),
  estimatedCost: z.number().min(0).default(0),
});

purchaseRequestRoutes.post(
  '/:id/items',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const { pr } = await prForEdit(req, req.params.id);
    const body = parseBody(prItemSchema, req.body);
    if (pr.kind === 'OFFICE') throw badRequest('A line for the office budget names its office budget line — add it on the request’s page');

    if (pr.kind === 'DIRECT_TO_JOB' && !body.costCategoryId) {
      throw badRequest('A direct-to-job line needs a cost category — it is how the cost finds its budget line');
    }

    const count = await prisma.purchaseRequestItem.count({ where: { requestId: pr.id } });
    await prisma.purchaseRequestItem.create({
      data: {
        requestId: pr.id,
        itemId: body.itemId || null,
        costCategoryId: body.costCategoryId || null,
        description: body.description,
        quantity: D(body.quantity),
        unit: body.unit,
        estimatedCost: D(body.estimatedCost),
        estimatedAmount: D(cents(body.quantity * body.estimatedCost)),
        sortOrder: count,
      },
    });
    await audit(
      {
        entityType: 'purchase_request',
        entityId: pr.id,
        action: 'UPDATED',
        summary: `Added a line to ${pr.number}: ${body.description}`,
      },
      req,
    );

    const full = await loadPr(pr.id);
    res.status(201).json(presentPr(full as unknown as Record<string, unknown>));
  }),
);

purchaseRequestRoutes.patch(
  '/:id/items/:itemId',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const { pr } = await prForEdit(req, req.params.id);
    const body = parseBody(prItemSchema.partial(), req.body);
    if (pr.kind === 'DIRECT_TO_JOB' && body.costCategoryId !== undefined && !body.costCategoryId) {
      throw badRequest('A direct-to-job line needs a cost category — it is how the cost finds its budget line');
    }

    const existing = await prisma.purchaseRequestItem.findFirst({
      where: { id: req.params.itemId, requestId: req.params.id },
    });
    if (!existing) throw notFound('Line not found');

    const quantity = body.quantity ?? num(existing.quantity);
    const estimatedCost = body.estimatedCost ?? num(existing.estimatedCost);

    await prisma.purchaseRequestItem.update({
      where: { id: req.params.itemId },
      data: {
        ...(body.itemId !== undefined ? { itemId: body.itemId || null } : {}),
        ...(body.costCategoryId !== undefined ? { costCategoryId: body.costCategoryId || null } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.unit !== undefined ? { unit: body.unit } : {}),
        quantity: D(quantity),
        estimatedCost: D(estimatedCost),
        estimatedAmount: D(cents(quantity * estimatedCost)),
      },
    });
    await audit(
      {
        entityType: 'purchase_request',
        entityId: pr.id,
        action: 'UPDATED',
        summary: `Modified a line on ${pr.number}: ${body.description ?? existing.description}`,
      },
      req,
    );

    const full = await loadPr(req.params.id);
    res.json(presentPr(full as unknown as Record<string, unknown>));
  }),
);

purchaseRequestRoutes.delete(
  '/:id/items/:itemId',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const { pr } = await prForEdit(req, req.params.id);
    const existing = await prisma.purchaseRequestItem.findFirst({
      where: { id: req.params.itemId, requestId: req.params.id },
    });
    if (!existing) throw notFound('Line not found');
    await prisma.purchaseRequestItem.delete({ where: { id: req.params.itemId } });
    await audit(
      {
        entityType: 'purchase_request',
        entityId: pr.id,
        action: 'UPDATED',
        summary: `Removed a line from ${pr.number}: ${existing.description}`,
      },
      req,
    );
    const full = await loadPr(req.params.id);
    res.json(presentPr(full as unknown as Record<string, unknown>));
  }),
);

/**
 * The requisition page's save: the header AND the lines in one transaction
 * (`PUT /:id/sheet`). The header follows PATCH's rules — the kind, the
 * project and the warehouse under `checkPrTarget` — and the lines
 * `checkPrLines()`, all checked before anything is written. Claimed on DRAFT
 * and on the `updatedAt` the page read (`version`), so a submit, or another
 * save, that landed in between wins: "It changed a moment ago — reload".
 */
purchaseRequestRoutes.put(
  '/:id/sheet',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const { pr } = await prForEdit(req, req.params.id);
    const body = parseBody(
      prSchema.extend({ lines: z.array(prLineSchema).max(500), version: z.string().optional().nullable() }),
      req.body,
    );
    const kind = body.kind;
    const { jobId, salesOrderId, quotationId } = prTargets(kind, body.jobId, body.salesOrderId, body.quotationId);
    const warehouseId = kind === 'OFFICE' ? null : body.warehouseId || null;
    checkPrTarget(kind, jobId, warehouseId, salesOrderId, quotationId);
    if (salesOrderId && salesOrderId !== pr.salesOrderId) await checkSalesOrderTarget(salesOrderId);
    if (quotationId && quotationId !== pr.quotationId) await checkQuotationTarget(quotationId);
    if (jobId && jobId !== pr.jobId) {
      const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true } });
      if (!job) throw badRequest('That project does not exist');
    }
    if (warehouseId && warehouseId !== pr.warehouseId) {
      const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } });
      if (!warehouse) throw badRequest('That warehouse does not exist');
    }
    const lines = await checkPrLines(kind, body.lines, pr.items.map((i) => i.id), new Map(pr.items.map((i) => [i.id, i.officeBudgetLineId])));
    const version = body.version ? new Date(body.version) : null;
    if (version && Number.isNaN(version.getTime())) throw badRequest('The version is not a date');

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseRequest.updateMany({
        where: { id: pr.id, status: 'DRAFT', ...(version ? { updatedAt: version } : {}) },
        data: {
          kind,
          jobId,
          salesOrderId,
          quotationId,
          warehouseId,
          purpose: body.purpose,
          neededBy: asDate(body.neededBy),
          notes: body.notes || null,
          preferredSupplier: body.preferredSupplier || null,
        },
      });
      if (!claimed.count) throw badRequest(`${pr.number} changed a moment ago — reload it and make the change again`);
      await writePrLines(tx, pr.id, lines);
      const total = lines.reduce((sum, l) => sum + cents(l.quantity * l.estimatedCost), 0);
      await audit(
        {
          entityType: 'purchase_request',
          entityId: pr.id,
          action: 'UPDATED',
          summary: `Modified ${pr.number}: ${lines.length} line${lines.length === 1 ? '' : 's'}, ${formatMoney(cents(total))} estimated`,
        },
        req,
        tx,
      );
    });

    const full = await loadPr(pr.id);
    res.json(presentPr(full as unknown as Record<string, unknown>));
  }),
);

/**
 * Submitting a purchase request for approval.
 *
 * Before it routes, a direct-to-job request is checked against the budget. "A
 * PR that would push Available below zero is blocked, or requires a Budget
 * Request first" (model §5.2) — a budget nobody can exceed is the only kind
 * that means anything.
 *
 * Submitted in the REQUESTER's name, whoever pressed the button — otherwise an
 * edit_all holder submitting it could approve the request someone else raised.
 * A submit the engine refuses goes back to DRAFT, never PENDING with no
 * approval behind it.
 */
purchaseRequestRoutes.post(
  '/:id/submit',
  require_('gchain.purchase_requests.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const pr = await prisma.purchaseRequest.findUnique({
      where: { id: req.params.id },
      include: { items: { include: { costCategory: true } }, job: true, salesOrder: { select: { number: true, status: true } } },
    });
    if (!pr) throw notFound('Purchase request not found');
    if (!mayEditPr(me, pr)) throw forbidden('This request belongs to someone else');
    if (pr.status !== 'DRAFT') throw badRequest('This request has already been submitted');
    if (pr.kind === 'SALES_ORDER' && pr.salesOrder && pr.salesOrder.status !== 'ISSUED') {
      throw badRequest(`${pr.salesOrder.number} is ${statusLabel(pr.salesOrder.status).toLowerCase()} — buy for an issued sales order`);
    }
    if (pr.kind === 'QUOTATION' && pr.quotationId) await checkQuotationTarget(pr.quotationId);
    if (!pr.items.length) throw badRequest('Add at least one line before submitting');

    const total = cents(pr.items.reduce((s, i) => s + num(i.estimatedAmount), 0));
    if (pr.kind === 'OFFICE') {
      const bare = pr.items.filter((i) => !i.officeBudgetLineId).map((i) => i.name ?? i.description);
      if (bare.length) throw badRequest(`Choose the office budget line of ${bare.join(', ')} before submitting`);
    }

    if (pr.kind === 'DIRECT_TO_JOB' && pr.jobId) {
      const blocked = await overBudgetIsBlocked();
      const byCategory = new Map<string, { name: string; amount: number }>();
      for (const line of pr.items) {
        if (!line.costCategoryId) continue;
        const entry = byCategory.get(line.costCategoryId) ?? {
          name: line.costCategory?.name ?? 'that category',
          amount: 0,
        };
        entry.amount += num(line.estimatedAmount);
        byCategory.set(line.costCategoryId, entry);
      }

      const shortfalls: string[] = [];
      for (const [categoryId, entry] of byCategory) {
        const position = await availableBudget(prisma, pr.jobId, categoryId);
        if (entry.amount > position.available + 0.005) {
          shortfalls.push(
            `${entry.name}: ${formatMoney(entry.amount)} requested, ${formatMoney(position.available)} available`,
          );
        }
      }

      if (shortfalls.length && blocked) {
        throw badRequest(
          `This request exceeds the project's remaining budget — ${shortfalls.join('; ')}. ` +
            `Raise a budget request first, or reduce the quantities.`,
        );
      }
    }

    // Claimed on DRAFT, so two presses cannot both submit it.
    const claimed = await prisma.purchaseRequest.updateMany({
      where: { id: pr.id, status: 'DRAFT' },
      data: { status: 'PENDING_APPROVAL' },
    });
    if (!claimed.count) throw badRequest('This request has already been submitted');

    // The warehouse's request takes its own route — the Purchasing Manager
    // alone, or with the Cost Controller and the CEO where a line is an
    // imported brand's (2026-11-25).
    const stockRoute = await stockRequestRoute(pr.kind, pr.items.map((i) => i.itemId));
    try {
      await submitForApproval({
        documentType: 'purchase_request',
        documentId: pr.id,
        documentNumber: pr.number,
        optionId: stockRoute.optionId,
        subject: `${pr.job ? `${pr.job.number} — ` : pr.salesOrder ? `${pr.salesOrder.number} — ` : pr.kind === 'OFFICE' ? 'Office budget — ' : ''}${pr.purpose}`,
        amount: total,
        link: `/g-chain/purchase-requests/${pr.id}`,
        requesterId: pr.requestedById,
        // The project it buys for: its Technical Manager step is that
        // project's Technical Manager (2026-11-19), not the requester's team's.
        jobId: pr.jobId,
      });
    } catch (err) {
      // Refused (no workflow, nobody to approve, already open): back to a
      // draft the requester can act on.
      await prisma.purchaseRequest.updateMany({
        where: { id: pr.id, status: 'PENDING_APPROVAL' },
        data: { status: 'DRAFT' },
      });
      throw err;
    }

    // Pulled back while the request above was being opened: the pull-back
    // found nothing to withdraw, so the request opened here would sit on a
    // draft — where no decision can land and every later submit is refused as
    // "already awaiting approval". Withdrawn now, through the engine, under a
    // claim on the draft so a fresh submit cannot slip in between.
    const pulledBack = await prisma.$transaction(async (tx) => {
      const stillDraft = await tx.purchaseRequest.updateMany({
        where: { id: pr.id, status: 'DRAFT' },
        data: { updatedAt: new Date() },
      });
      if (!stillDraft.count) return false;
      await cancelOpenRequest('purchase_request', pr.id, tx, `pulled back to draft by ${me.name} while it was being submitted`, me.id);
      return true;
    });
    if (pulledBack) {
      throw badRequest(`${pr.number} was pulled back to draft while it was being submitted — submit it again when it is ready`);
    }

    await audit(
      { entityType: 'purchase_request', entityId: pr.id, action: 'SUBMITTED', summary: `${pr.number} sent for approval` },
      req,
    );
    res.json({ ok: true, status: 'PENDING_APPROVAL' });
  }),
);

/**
 * Pulling a request back from the approver to change it, as a sales order can
 * be: the claim is conditional, so a decision that lands first wins, and the
 * open request is withdrawn through the engine in the same transaction, which
 * tells the approvers. The same request returns to DRAFT — no number burned.
 */
purchaseRequestRoutes.post(
  '/:id/withdraw',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const pr = await prisma.purchaseRequest.findUnique({ where: { id: req.params.id } });
    if (!pr) throw notFound('Purchase request not found');
    if (!mayEditPr(me, pr)) throw forbidden('This request belongs to someone else');
    if (pr.status !== 'PENDING_APPROVAL') {
      throw badRequest('This request is not with the approver — nothing to pull back');
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseRequest.updateMany({
        where: { id: pr.id, status: 'PENDING_APPROVAL' },
        data: { status: 'DRAFT' },
      });
      if (!claimed.count) throw badRequest('It was decided a moment ago — reload to see where it stands');
      const withdrawn = await cancelOpenRequest('purchase_request', pr.id, tx, `pulled back to draft by ${me.name}`, me.id);
      if (!withdrawn.length) {
        // Nothing was open to withdraw. act() commits a final decision before
        // its subscriber runs, so a request can read decided while this
        // document still says pending: APPROVED, REJECTED, or CANCELLED by a
        // return. That decision stands — the throw rolls the claim back and
        // the subscriber applies it. Only a request stranded pending with no
        // approval behind it (a submit the engine refused, before the submit
        // reverted to draft) comes back with nothing to withdraw — or one
        // whose submit is still opening its request, which the submit route
        // then withdraws itself when it finds the document a draft.
        const last = await tx.approvalRequest.findFirst({
          where: { documentType: 'purchase_request', documentId: pr.id },
          orderBy: { createdAt: 'desc' },
          select: { status: true, actions: { where: { action: 'RETURNED' }, select: { id: true }, take: 1 } },
        });
        if (last && (last.status === 'APPROVED' || last.status === 'REJECTED' || last.actions.length)) {
          throw badRequest('It was decided a moment ago — reload to see where it stands');
        }
      }
    });
    await audit(
      { entityType: 'purchase_request', entityId: pr.id, action: 'UPDATED', summary: `Pulled ${pr.number} back to draft` },
      req,
    );
    res.json({ ok: true, status: 'DRAFT' });
  }),
);

/**
 * Cancels a purchase request (2026-10-11, the owner's call) — its requester
 * or edit_all, with a reason. A draft, a pending one (its request withdrawn
 * through the engine in the same transaction) or an approved one nothing has
 * been bought on: no purchase order, and no canvass still open or awarded.
 * An approved direct-to-job request releases the budget it committed. The
 * claim is on the status it was read in, so a decision landing meanwhile
 * refuses the cancel rather than being written over.
 */
purchaseRequestRoutes.post(
  '/:id/cancel',
  requireAny(...PR_EDIT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why it is cancelled').max(2000) }), req.body);
    const pr = await prisma.purchaseRequest.findUnique({
      where: { id: req.params.id },
      include: {
        _count: { select: { orders: { where: { status: { not: 'CANCELLED' } } } } },
        canvasses: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
        rfqs: { where: { status: { in: ['DRAFT', 'SENT', 'QUOTED'] } }, select: { number: true } },
        pulloutSlips: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
      },
    });
    if (!pr) throw notFound('Purchase request not found');
    if (!mayEditPr(me, pr)) throw forbidden('This request belongs to someone else');
    if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(pr.status)) {
      throw badRequest(pr.status === 'CANCELLED' ? 'This request is already cancelled' : `A ${statusLabel(pr.status).toLowerCase()} request cannot be cancelled`);
    }
    if (pr._count.orders > 0) throw badRequest('Purchase orders were raised from this request — cancel those first');
    if (pr.canvasses.length) throw badRequest(`Canvass ${pr.canvasses.map((c) => c.number).join(', ')} is still on this request — cancel it first`);
    if (pr.rfqs.length) throw badRequest(`RFQ ${pr.rfqs.map((r) => r.number).join(', ')} is still open on this request — cancel it first`);
    // Stock pulled from the shelf for it (2026-10-14) is a fact, not an intention.
    if (pr.pulloutSlips.length) throw badRequest(`Pull-out slip ${pr.pulloutSlips.map((p) => p.number).join(', ')} stands on this request — cancel it first, or keep the request`);

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseRequest.updateMany({
        where: { id: pr.id, status: pr.status },
        data: { status: 'CANCELLED', notes: `${pr.notes ? `${pr.notes}\n` : ''}Cancelled: ${body.reason}` },
      });
      if (!claimed.count) throw badRequest('It changed a moment ago — reload to see where it stands');
      if (pr.status === 'PENDING_APPROVAL') {
        const withdrawn = await cancelOpenRequest('purchase_request', pr.id, tx, `cancelled by ${me.name}: ${body.reason}`, me.id);
        if (!withdrawn.length) {
          const last = await tx.approvalRequest.findFirst({
            where: { documentType: 'purchase_request', documentId: pr.id },
            orderBy: { createdAt: 'desc' },
            select: { status: true },
          });
          if (last && (last.status === 'APPROVED' || last.status === 'REJECTED')) {
            throw badRequest('It was decided a moment ago — reload to see where it stands');
          }
        }
      }
      if (pr.status === 'APPROVED' && pr.kind === 'DIRECT_TO_JOB' && pr.jobId) {
        await releaseCommitment(tx, {
          jobId: pr.jobId,
          sourceType: 'purchase_request',
          sourceId: pr.id,
          reason: `${pr.number} cancelled`,
          createdById: me.id,
        });
      }
    });
    await audit(
      { entityType: 'purchase_request', entityId: pr.id, action: 'CANCELLED', summary: `${pr.number} cancelled — ${body.reason}` },
      req,
    );
    res.json({ ok: true, status: 'CANCELLED' });
  }),
);

/** The trail's line for a decision that found its document no longer waiting for one. */
async function notApplied(entityType: string, documentId: string, number: string, status: string, outcome: ApprovalOutcome) {
  await audit({
    entityType,
    entityId: documentId,
    action: outcome === 'APPROVED' ? 'APPROVED' : 'REJECTED',
    summary: `${number} ${outcome.toLowerCase()} after it was ${status.toLowerCase().replace(/_/g, ' ')} — not applied`,
  });
}

/**
 * An approved direct-to-job request commits budget.
 *
 * This is the SOFT commitment — a promise to spend, at estimated prices. The
 * purchase order later replaces it with the firm figure at the price actually
 * agreed (model §5.1).
 *
 * Claimed on PENDING_APPROVAL with a conditional update, so a decision that
 * lands after the request was pulled back to draft changes nothing — it
 * commits no budget — and the trail says so. Exported so the test can settle
 * a request that is no longer waiting.
 */
export async function settlePurchaseRequest(documentId: string, outcome: ApprovalOutcome) {
  const pr = await prisma.purchaseRequest.findUnique({ where: { id: documentId } });
  if (!pr) return;

  if (outcome !== 'APPROVED') {
    const claimed = await prisma.purchaseRequest.updateMany({
      where: { id: pr.id, status: 'PENDING_APPROVAL' },
      data: { status: 'REJECTED' },
    });
    if (!claimed.count) {
      const now = await prisma.purchaseRequest.findUnique({ where: { id: pr.id }, select: { status: true } });
      await notApplied('purchase_request', pr.id, pr.number, now?.status ?? pr.status, outcome);
    }
    return;
  }

  const applied = await prisma.$transaction(async (tx) => {
    const claimed = await tx.purchaseRequest.updateMany({
      where: { id: pr.id, status: 'PENDING_APPROVAL' },
      data: { status: 'APPROVED', approvedAt: new Date() },
    });
    if (!claimed.count) return null;

    // Read again under the claim: what is committed is the request as it
    // stood when approved, never a kind or project read before it.
    const now = await tx.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } });
    if (now.kind !== 'DIRECT_TO_JOB' || !now.jobId) return now;

    const items = await tx.purchaseRequestItem.findMany({ where: { requestId: pr.id } });
    const byCategory = new Map<string, number>();
    for (const line of items) {
      if (!line.costCategoryId) continue;
      byCategory.set(
        line.costCategoryId,
        (byCategory.get(line.costCategoryId) ?? 0) + num(line.estimatedAmount),
      );
    }
    for (const [costCategoryId, amount] of byCategory) {
      await postJobCost(tx, {
        jobId: now.jobId,
        costCategoryId,
        state: 'COMMITTED',
        amount,
        sourceType: 'purchase_request',
        sourceId: now.id,
        sourceNumber: now.number,
        description: `Approved request — ${now.purpose}`,
        createdById: now.requestedById,
      });
    }
    return now;
  });

  if (!applied) {
    const now = await prisma.purchaseRequest.findUnique({ where: { id: pr.id }, select: { status: true } });
    await notApplied('purchase_request', pr.id, pr.number, now?.status ?? pr.status, outcome);
    return;
  }

  await audit({
    entityType: 'purchase_request',
    entityId: applied.id,
    action: 'APPROVED',
    summary:
      applied.kind === 'DIRECT_TO_JOB' && applied.jobId
        ? `${applied.number} approved — budget committed`
        : `${applied.number} approved`,
  });
}

onApprovalSettled('purchase_request', async (request, outcome) => {
  await settlePurchaseRequest(request.documentId, outcome);
});

/**
 * Pulled back after approval (2026-10-16, the owner's call): APPROVED →
 * DRAFT, the budget its approval committed released by a row of its own.
 * Refused while anything stands on it — an order, an RFQ, a canvass or a
 * pull-out slip not cancelled, or a line already ordered or pulled out.
 */
onApprovalReopened('purchase_request', {
  may: async (actor, id) => {
    const pr = await prisma.purchaseRequest.findUnique({ where: { id }, select: { status: true, requestedById: true } });
    return !!pr && mayEditPr(actor, pr);
  },
  reopen: async ({ documentId, tx, actor, reason }) => {
    const pr = await tx.purchaseRequest.findUnique({
      where: { id: documentId },
      include: {
        orders: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
        rfqs: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
        canvasses: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
        pulloutSlips: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
        items: { select: { orderedQty: true, pulledQty: true } },
      },
    });
    if (!pr) throw notFound('Purchase request not found');
    const names = (rows: Array<{ number: string }>) => rows.map((r) => r.number).join(', ');
    if (pr.orders.length) throw badRequest(`Purchase order ${names(pr.orders)} stands on ${pr.number} — cancel it first`);
    if (pr.rfqs.length) throw badRequest(`RFQ ${names(pr.rfqs)} stands on ${pr.number} — cancel it first`);
    if (pr.canvasses.length) throw badRequest(`Canvass ${names(pr.canvasses)} stands on ${pr.number} — cancel it first`);
    if (pr.pulloutSlips.length) throw badRequest(`Pull-out slip ${names(pr.pulloutSlips)} stands on ${pr.number} — cancel it first`);
    if (pr.items.some((i) => num(i.orderedQty) > 0 || num(i.pulledQty) > 0)) {
      throw badRequest(`Part of ${pr.number} was already ordered or taken from stock — it cannot be pulled back`);
    }
    if (pr.status !== 'APPROVED') throw badRequest(`${pr.number} is ${statusLabel(pr.status).toLowerCase()} — only an approved request is pulled back`);
    const claimed = await tx.purchaseRequest.updateMany({
      where: { id: pr.id, status: 'APPROVED' },
      data: { status: 'DRAFT', approvedAt: null },
    });
    if (!claimed.count) throw badRequest(`${pr.number} changed a moment ago — reload to see where it stands`);
    if (pr.kind === 'DIRECT_TO_JOB' && pr.jobId) {
      await releaseCommitment(tx, {
        jobId: pr.jobId,
        sourceType: 'purchase_request',
        sourceId: pr.id,
        reason: `${pr.number} pulled back to draft by ${actor.name}: ${reason}`,
        createdById: actor.id,
      });
    }
  },
});

purchaseRequestRoutes.delete(
  '/:id',
  require_('gchain.purchase_requests.delete'),
  handler(async (req, res) => {
    const pr = await prisma.purchaseRequest.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { orders: true } }, rfqs: { select: { suppliers: { select: { id: true } } } } },
    });
    if (!pr) throw notFound('Purchase request not found');
    assertMayDelete(currentUser(req), pr.requestedById, pr.number);
    // The warehouse's requests are a record of what the shelf asked for
    // (2026-11-25, the owner's call: "no delete even if the purchase request
    // has been cancelled") — cancelled with its reason, kept.
    if (pr.kind === 'STOCK_REPLENISHMENT') throw badRequest(STOCK_REQUEST_KEPT(pr.number));
    if (pr.status !== 'DRAFT' && pr.status !== 'REJECTED' && pr.status !== 'CANCELLED') {
      throw badRequest('Only a draft, rejected or cancelled request can be deleted — cancel it first');
    }
    if (pr._count.orders > 0) throw badRequest('Purchase orders were raised from this request');

    await deleteOrRefuse(pr.number, () => prisma.purchaseRequest.delete({ where: { id: req.params.id } }));
    await deleteAttachmentsOf('purchase_request', [pr.id]);
    // Its cancelled RFQs cascade with it; their suppliers' quotation files go too.
    await deleteAttachmentsOf('rfq_supplier', pr.rfqs.flatMap((r) => r.suppliers.map((s) => s.id)));
    await audit(
      { entityType: 'purchase_request', entityId: req.params.id, action: 'DELETED', summary: `Deleted ${pr.number}` },
      req,
    );
    res.json({ ok: true });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  CANVASS
// ════════════════════════════════════════════════════════════════════

export const canvassRoutes = Router();

/** Why a warehouse request has no Delete. */
function STOCK_REQUEST_KEPT(number: string) {
  return `${number} is a warehouse stock request, and those are kept — cancel it with its reason instead`;
}

canvassRoutes.use(authenticate);

/*
 * The canvass is the COMPARISON SHEET (2026-10-14, the owner's call:
 * "Purchase Request, RFQ, Canvass, Purchase Order"; his sample canvass sheet
 * with a row for Percentage Savings against the approved request). Raised
 * from an RFQ, it SNAPSHOTS the RFQ's lines (`lineIds`), the suppliers that
 * quoted and their quotes — the abstract is a record, so a quote changed on
 * the RFQ later never moves an awarded sheet ("Refresh from RFQ" copies again
 * while it is OPEN). Raised from a request with no RFQ (a quote already in
 * hand) it compares every line of the request, as a canvass always did. The
 * arithmetic is `canvassFigures()` in `shared/canvassMath.ts`. No approval
 * route: the award is the buyer's decision on record, and the purchase order
 * raised from it is approved.
 */

const CANVASS_SORTS = ['number', 'createdAt'];

/** A reader with view_own alone sees what they opened (the search provider's own rule). */
function seesAllCanvasses(me: ResolvedUser) {
  return can(me, 'gchain.canvass.view_all');
}

/** Which canvasses a list query means — one rule for the list and its printed twin. */
function canvassListWhere(me: ResolvedUser, q: ListQuery): Prisma.CanvassWhereInput {
  const and: Prisma.CanvassWhereInput[] = [];
  if (q.scope === 'mine') and.push({ createdById: me.id });
  else if (!seesAllCanvasses(me)) and.push({ createdById: { in: visibleOwners(me, 'gchain', 'canvass') } });
  const f = q.filters;
  const status = choice(f.status, CanvassStatus, 'Status');
  if (status) and.push({ status });
  if (f.rfqId) and.push({ rfqId: f.rfqId });
  if (f.requestId) and.push({ requestId: f.requestId });
  if (f.supplierId) and.push({ suppliers: { some: { supplierId: f.supplierId } } });
  if (q.search) {
    and.push({
      OR: [
        { number: { contains: q.search, mode: 'insensitive' } },
        { request: { number: { contains: q.search, mode: 'insensitive' } } },
        { request: { purpose: { contains: q.search, mode: 'insensitive' } } },
        { rfq: { number: { contains: q.search, mode: 'insensitive' } } },
        { suppliers: { some: { supplier: { name: { contains: q.search, mode: 'insensitive' } } } } },
      ],
    });
  }
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  return and.length ? { AND: and } : {};
}

/** The lines a sheet compares: its snapshot, else (a canvass opened before 2026-10-14) every line of its request. */
function sheetLinesOf<T extends { id: string }>(canvass: { lineIds: string[] }, items: T[]): T[] {
  if (!canvass.lineIds.length) return items;
  const keep = new Set(canvass.lineIds);
  return items.filter((i) => keep.has(i.id));
}

type FigureItem = { id: string; quantity: Prisma.Decimal; estimatedCost: Prisma.Decimal; estimatedAmount: Prisma.Decimal };
type FigureSupplier = { id: string; quotes: { requestItemId: string; unitPrice: Prisma.Decimal }[] };

/** The sheet's figures — the reference budget and each supplier column's total and saving (the G-CHAIN reports read it too). */
export function figuresOf(canvass: { lineIds: string[] }, items: FigureItem[], suppliers: FigureSupplier[]) {
  const lines: SheetLine[] = sheetLinesOf(canvass, items).map((i) => ({
    id: i.id,
    quantity: num(i.quantity),
    estimatedCost: num(i.estimatedCost),
    estimatedAmount: num(i.estimatedAmount),
  }));
  return canvassFigures(
    lines,
    suppliers.map((s) => ({ id: s.id, prices: Object.fromEntries(s.quotes.map((qq) => [qq.requestItemId, num(qq.unitPrice)])) })),
  );
}

type AwardSupplier = { id: string; quotes: { requestItemId: string; unitPrice: Prisma.Decimal; awarded?: boolean }[] };

/**
 * The award on a sheet, line by line (2026-11-04): each line to the supplier
 * whose quote on it is `awarded`, and the award's figures through
 * `awardSummary()`. `picks` is lineId → supplier row id.
 */
export function awardOf(canvass: { lineIds: string[] }, items: FigureItem[], suppliers: AwardSupplier[]) {
  const sheet = sheetLinesOf(canvass, items);
  const onSheet = new Set(sheet.map((i) => i.id));
  const picks: Record<string, string> = {};
  for (const s of suppliers) for (const q of s.quotes) if (q.awarded && onSheet.has(q.requestItemId)) picks[q.requestItemId] = s.id;
  const lines: SheetLine[] = sheet.map((i) => ({ id: i.id, quantity: num(i.quantity), estimatedCost: num(i.estimatedCost), estimatedAmount: num(i.estimatedAmount) }));
  const columns: SheetColumn[] = suppliers.map((s) => ({ id: s.id, prices: Object.fromEntries(s.quotes.map((qq) => [qq.requestItemId, num(qq.unitPrice)])) }));
  return { picks, summary: awardSummary(lines, columns, picks) };
}

const LIST_INCLUDE = {
  request: {
    select: {
      id: true,
      number: true,
      purpose: true,
      job: { select: { id: true, number: true, name: true } },
      items: { select: { id: true, quantity: true, estimatedCost: true, estimatedAmount: true } },
    },
  },
  rfq: { select: { id: true, number: true } },
  createdBy: { select: { id: true, name: true } },
  suppliers: {
    orderBy: { id: 'asc' },
    select: { id: true, isSelected: true, supplier: { select: { name: true } }, quotes: { select: { requestItemId: true, unitPrice: true, awarded: true } } },
  },
} satisfies Prisma.CanvassInclude;

type ListedCanvass = Prisma.CanvassGetPayload<{ include: typeof LIST_INCLUDE }>;

/** A list row: the awarded supplier, else the lowest complete quote, with its saving against the request's estimate. */
function canvassRow(c: ListedCanvass) {
  const figures = figuresOf(c, c.request.items, c.suppliers);
  // The award is line by line (2026-11-04): its winners and its own totals.
  const award = c.status === 'AWARDED' ? awardOf(c, c.request.items, c.suppliers).summary : null;
  const winnerNames = award ? award.winners.map((w) => c.suppliers.find((s) => s.id === w.id)?.supplier.name ?? '') : [];
  const awarded = award && award.winners.length ? { name: winnerNames.join(', ') } : null;
  const pickId = figures.lowestCompleteId;
  const lowest = pickId ? figures.columns.find((col) => col.id === pickId) : undefined;
  const pick = award && award.winners.length
    ? { total: award.total, savings: award.savings, savingsPct: award.savingsPct, complete: !award.notAwarded.length }
    : lowest
      ? { total: lowest.total, savings: lowest.savings, savingsPct: lowest.savingsPct, complete: lowest.complete }
      : undefined;
  const pickName = awarded ? awarded.name : pickId ? c.suppliers.find((s) => s.id === pickId)?.supplier.name ?? null : null;
  const { items: _items, ...request } = c.request;
  return {
    id: c.id,
    number: c.number,
    status: c.status,
    createdAt: c.createdAt,
    awardedAt: c.awardedAt,
    request,
    rfq: c.rfq,
    createdBy: c.createdBy,
    supplierCount: c.suppliers.length,
    suppliers: c.suppliers.map((s) => s.supplier.name),
    awarded: awarded?.name ?? null,
    budget: figures.budget,
    /** The awarded supplier, else the lowest complete quote: what the sheet's saving is read off. */
    pick: pick && pickName ? { name: pickName, total: pick.total, savings: pick.savings, savingsPct: pick.savingsPct, awarded: !!awarded, complete: pick.complete } : null,
  };
}

canvassRoutes.get(
  '/',
  requireAny('gchain.canvass.view_all', 'gchain.canvass.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const where = canvassListWhere(me, q);
    const [rows, total, byStatus] = await Promise.all([
      prisma.canvass.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: orderBy(q, CANVASS_SORTS, { createdAt: 'desc' }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.canvass.count({ where }),
      prisma.canvass.groupBy({ by: ['status'], where, _count: true }),
    ]);
    const counted = (s: CanvassStatus) => byStatus.find((b) => b.status === s)?._count ?? 0;
    res.json({
      ...listResult(rows.map(canvassRow), total, q),
      summary: { count: total, open: counted('OPEN'), awarded: counted('AWARDED') },
    });
  }),
);

/**
 * The canvass list on paper, through `canvassListWhere` (or the rows ticked,
 * `?ids=`): each sheet's reference budget and the saving of its award (else
 * its lowest complete quote) — never a supplier's line prices, which belong
 * on the sheet itself. Ten columns, so landscape. Above `/:id`.
 */
canvassRoutes.get(
  '/pdf',
  requireAny('gchain.canvass.view_all', 'gchain.canvass.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const where = canvassListWhere(me, q);
    const [rows, count] = await Promise.all([
      prisma.canvass.findMany({ where, include: LIST_INCLUDE, orderBy: orderBy(q, CANVASS_SORTS, { createdAt: 'desc' }), take: LIST_CAP }),
      prisma.canvass.count({ where }),
    ]);
    const f = q.filters;
    const [rfqNamed, requestNamed, supplierNamed] = await Promise.all([
      recordNamed('RFQ', f.rfqId),
      recordNamed('purchase request', f.requestId),
      recordNamed('supplier', f.supplierId),
    ]);
    const reference = listReference(count, rows.length, ['canvass', 'canvasses'], [
      q.search && `search "${q.search}"`,
      f.status && `status ${statusLabel(f.status)}`,
      rfqNamed,
      requestNamed,
      supplierNamed,
      q.scope === 'mine' && 'opened by me',
      f.ids && 'the rows selected',
    ]);
    const currency = await companyCurrency();
    const pdf = await renderDocument({
      title: 'Canvass Sheets',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'For', 'RFQ', 'Suppliers', 'Awarded / lowest', `Reference budget (${currency})`, `Quoted (${currency})`, 'Savings', 'Canvassed by', 'Status'],
          align: ['left', 'left', 'left', 'right', 'left', 'right', 'right', 'right', 'left', 'left'],
          rows: rows.map(canvassRow).map((c) => [
            c.number,
            { title: c.request.purpose, body: [c.request.number, c.request.job?.number].filter(Boolean).join(' · ') },
            c.rfq?.number ?? '',
            String(c.supplierCount),
            c.pick ? `${c.pick.name}${c.pick.awarded ? ' (awarded)' : ''}` : '',
            formatAmount(c.budget),
            c.pick ? formatAmount(c.pick.total) : '',
            c.pick?.savingsPct != null ? `${c.pick.savingsPct.toFixed(2)}%` : '',
            `${c.createdBy.name}, ${formatShortDate(c.createdAt)}`,
            statusLabel(c.status),
          ]),
        },
      ],
    });
    await audit(
      { entityType: 'canvass', entityId: 'list', action: 'EXPORTED', summary: `Exported the canvass list as PDF (${rows.length} canvass(es))` },
      req,
    );
    sendListPdf(res, pdf, 'canvasses.pdf');
  }),
);

async function loadCanvass(id: string) {
  return prisma.canvass.findUnique({
    where: { id },
    include: {
      request: {
        include: {
          job: { select: { id: true, number: true, name: true } },
          salesOrder: { select: { id: true, number: true } },
          warehouse: { select: { id: true, name: true } },
          items: {
            orderBy: { sortOrder: 'asc' },
            include: { costCategory: { select: { id: true, name: true } } },
          },
        },
      },
      rfq: { select: { id: true, number: true, status: true, dueDate: true } },
      createdBy: { select: { id: true, name: true } },
      awardedBy: { select: { id: true, name: true } },
      suppliers: {
        orderBy: { id: 'asc' },
        include: {
          supplier: { select: { id: true, code: true, name: true, paymentTerms: true, phone: true, email: true } },
          quotes: true,
        },
      },
    },
  });
}

type LoadedCanvass = NonNullable<Awaited<ReturnType<typeof loadCanvass>>>;

/** Who may change a canvass's own notes and recommendation: edit_all, or whoever opened it holding edit_own (rule 7). */
function mayEditCanvass(me: ResolvedUser, canvass: { createdById: string }): boolean {
  return canEditRecord(me, 'gchain', 'canvass', canvass.createdById);
}

function assertCanvassVisible(me: ResolvedUser, canvass: { createdById: string }) {
  if (!seesAllCanvasses(me) && !visibleOwners(me, 'gchain', 'canvass').includes(canvass.createdById)) throw notFound('Canvass not found');
}

/** The purchase orders placed on an award: the request's live orders with any of its winners (several since 2026-11-04). */
async function ordersOnAward(canvass: { requestId: string; status: CanvassStatus; suppliers: { supplierId: string; isSelected: boolean }[] }) {
  const winners = canvass.suppliers.filter((s) => s.isSelected).map((s) => s.supplierId);
  if (canvass.status !== 'AWARDED' || !winners.length) return [];
  return prisma.purchaseOrder.findMany({
    where: { requestId: canvass.requestId, supplierId: { in: winners }, status: { not: 'CANCELLED' } },
    select: { id: true, number: true, status: true, createdAt: true, supplierId: true },
    orderBy: { createdAt: 'asc' },
  });
}

function presentCanvass(canvass: LoadedCanvass, me: ResolvedUser, orders: { id: string; number: string; status: string; createdAt: Date; supplierId: string }[] = []) {
  const figures = figuresOf(canvass, canvass.request.items, canvass.suppliers);
  const award = awardOf(canvass, canvass.request.items, canvass.suppliers);
  const byId = new Map(figures.columns.map((c) => [c.id, c]));
  const lineIds = new Set(sheetLinesOf(canvass, canvass.request.items).map((i) => i.id));
  const suppliers = canvass.suppliers.map((s) => {
    const f = byId.get(s.id)!;
    return {
      ...s,
      quotes: s.quotes.filter((qq) => lineIds.has(qq.requestItemId)).map((qq) => ({ ...qq, unitPrice: num(qq.unitPrice) })),
      quotedCount: f.quotedCount,
      total: f.total,
      complete: f.complete,
      amounts: f.amounts,
      budgetOnQuoted: f.budgetOnQuoted,
      savings: f.savings,
      savingsPct: f.savingsPct,
    };
  });
  const open = canvass.status === 'OPEN';
  return {
    ...canvass,
    // The request with the SHEET's lines: an RFQ's sheet compares what the RFQ asked.
    request: presentPr({ ...canvass.request, items: sheetLinesOf(canvass, canvass.request.items) } as unknown as Record<string, unknown>),
    suppliers,
    budget: figures.budget,
    lowestSupplierId: figures.lowestCompleteId,
    orders,
    // The award line by line (2026-11-04): each line's winning row, the
    // winners' figures and the lines left to buy later; per winner the
    // orders already raised with it (one order per winning supplier).
    awards: award.picks,
    award: canvass.status === 'AWARDED'
      ? {
          ...award.summary,
          winners: award.summary.winners.map((w) => {
            const row = canvass.suppliers.find((s) => s.id === w.id)!;
            return { ...w, supplierId: row.supplierId, name: row.supplier.name, orders: orders.filter((o) => o.supplierId === row.supplierId).map((o) => ({ id: o.id, number: o.number, status: o.status })) };
          }),
        }
      : null,
    // The routes' own rules: while OPEN, the notes and the recommendation
    // are the opener's (or edit_all's), the supplier rows and the award
    // edit_all's. An award is the record.
    canEdit: open && mayEditCanvass(me, canvass),
    canEditSuppliers: open && can(me, 'gchain.canvass.edit_all'),
    canAward: open && can(me, 'gchain.canvass.edit_all'),
    canRefresh: open && !!canvass.rfq && can(me, 'gchain.canvass.edit_all'),
    // POST /:id/cancel and DELETE /:id's own rules (the cancel also refuses
    // an award an order was placed on).
    canCancel: (open || canvass.status === 'AWARDED') && mayEditCanvass(me, canvass) && !orders.length,
    // POST /:id/reopen's rule (2026-10-20): an award whose orders are all
    // still drafts — returned or pulled back — or were cancelled.
    canReopen: canvass.status === 'AWARDED' && can(me, 'gchain.canvass.edit_all') && orders.every((o) => o.status === 'DRAFT'),
    canDelete: canvass.status === 'CANCELLED' && can(me, 'gchain.canvass.delete') && mayDeleteDocument(me, canvass.createdById),
  };
}

async function canvassView(id: string, me: ResolvedUser) {
  const canvass = await loadCanvass(id);
  if (!canvass) throw notFound('Canvass not found');
  return presentCanvass(canvass, me, await ordersOnAward(canvass));
}

canvassRoutes.get(
  '/:id',
  requireAny('gchain.canvass.view_all', 'gchain.canvass.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const canvass = await loadCanvass(req.params.id);
    if (!canvass) throw notFound('Canvass not found');
    assertCanvassVisible(me, canvass);
    res.json(presentCanvass(canvass, me, await ordersOnAward(canvass)));
  }),
);

/**
 * Modifying a canvass: its notes (printed as the sheet's Remarks) and the
 * buyer's recommendation, while it is OPEN. Which request it canvasses is
 * what it is, and an award is the decision on record — so the header takes
 * nothing else (a key it cannot change is refused, not ignored).
 */
canvassRoutes.patch(
  '/:id',
  requireAny('gchain.canvass.edit_own', 'gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(
      z.object({ notes: z.string().max(5000).nullable().optional(), recommendedRowId: z.string().nullable().optional() }).strict(),
      req.body,
    );
    const canvass = await prisma.canvass.findUnique({ where: { id: req.params.id }, include: { suppliers: { include: { quotes: { select: { id: true } }, supplier: { select: { name: true } } } } } });
    if (!canvass) throw notFound('Canvass not found');
    if (!mayEditCanvass(me, canvass)) throw forbidden('This canvass belongs to someone else');
    if (canvass.status !== 'OPEN') {
      throw badRequest(`${canvass.number} is ${canvass.status.toLowerCase()} — it stands as it was decided`);
    }
    let recommended: string | null = null;
    if (body.recommendedRowId) {
      const row = canvass.suppliers.find((s) => s.id === body.recommendedRowId);
      if (!row) throw badRequest('That supplier is not on this canvass');
      if (!row.quotes.length) throw badRequest(`${row.supplier.name} has not quoted anything — nothing to recommend`);
      recommended = row.supplier.name;
    }
    const claimed = await prisma.canvass.updateMany({
      where: { id: canvass.id, status: 'OPEN' },
      data: {
        ...(body.notes !== undefined ? { notes: body.notes?.trim() || null } : {}),
        ...(body.recommendedRowId !== undefined ? { recommendedRowId: body.recommendedRowId || null } : {}),
      },
    });
    if (!claimed.count) throw badRequest(`${canvass.number} was awarded a moment ago — reload to see it`);
    const said = [
      body.notes !== undefined && 'notes',
      body.recommendedRowId !== undefined && (recommended ? `recommended ${recommended}` : 'recommendation cleared'),
    ].filter(Boolean);
    await audit(
      { entityType: 'canvass', entityId: canvass.id, action: 'UPDATED', summary: `Modified ${canvass.number}: ${said.join(', ') || 'nothing'}` },
      req,
    );
    res.json(await canvassView(canvass.id, me));
  }),
);

/**
 * Cancels a canvass (2026-10-11, the owner's call) — its opener or
 * edit_all, with a reason kept on its notes. An OPEN one, or an AWARDED one
 * no live purchase order was placed on (an order's supplier is the award,
 * `awardedCanvass()`): cancel the order first. Claimed on the status it was
 * read in, so an award landing meanwhile refuses the cancel. An award
 * withdrawn opens its RFQ again (CLOSED → QUOTED), so it can be canvassed
 * anew.
 */
canvassRoutes.post(
  '/:id/cancel',
  requireAny('gchain.canvass.edit_own', 'gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why it is cancelled').max(2000) }), req.body);
    const canvass = await prisma.canvass.findUnique({
      where: { id: req.params.id },
      include: { suppliers: { where: { isSelected: true }, select: { supplierId: true } } },
    });
    if (!canvass) throw notFound('Canvass not found');
    if (!mayEditCanvass(me, canvass)) throw forbidden('This canvass belongs to someone else');
    if (canvass.status === 'CANCELLED') throw badRequest(`${canvass.number} is already cancelled`);
    if (canvass.status === 'AWARDED') {
      const winners = canvass.suppliers.map((s) => s.supplierId);
      const orders = await prisma.purchaseOrder.findMany({
        where: { requestId: canvass.requestId, supplierId: { in: winners }, status: { not: 'CANCELLED' } },
        select: { number: true },
      });
      if (orders.length) {
        throw badRequest(`Purchase order ${orders.map((o) => o.number).join(', ')} was placed on this award — cancel it first`);
      }
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.canvass.updateMany({
        where: { id: canvass.id, status: canvass.status },
        data: { status: 'CANCELLED', notes: `${canvass.notes ? `${canvass.notes}\n` : ''}Cancelled: ${body.reason}` },
      });
      if (!claimed.count) throw badRequest(`${canvass.number} changed a moment ago — reload to see it`);
      if (canvass.rfqId) await tx.rfq.updateMany({ where: { id: canvass.rfqId, status: 'CLOSED' }, data: { status: 'QUOTED' } });
    });
    await audit({ entityType: 'canvass', entityId: canvass.id, action: 'CANCELLED', summary: `${canvass.number} cancelled — ${body.reason}` }, req);
    res.json({ ok: true, status: 'CANCELLED' });
  }),
);

/**
 * Reopens an awarded canvass (2026-10-20, the owner's call: "returned or
 * pulled-back P.O. can edit canvass"). Only while every order placed on the
 * award is still a DRAFT — returned by its approver or pulled back — or was
 * cancelled: nothing went to the supplier. The award is withdrawn (the
 * winner unticked, AWARDED BY cleared, the reason on its notes) and its RFQ
 * opens again (CLOSED → QUOTED), so prices, the recommendation and the award
 * may change. The draft order stays: awarded again to the same supplier it
 * carries on; awarded to another, the award cancels it (below). Claimed on
 * AWARDED, the edit_all right that awards.
 */
canvassRoutes.post(
  '/:id/reopen',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why it is reopened').max(2000) }), req.body);
    const canvass = await prisma.canvass.findUnique({
      where: { id: req.params.id },
      include: { suppliers: { select: { supplierId: true, isSelected: true, supplier: { select: { name: true } } } } },
    });
    if (!canvass) throw notFound('Canvass not found');
    if (canvass.status !== 'AWARDED') throw badRequest(`${canvass.number} is ${statusLabel(canvass.status).toLowerCase()} — only an awarded canvass is reopened`);
    const orders = await ordersOnAward(canvass);
    const placed = orders.filter((o) => o.status !== 'DRAFT');
    if (placed.length) {
      throw badRequest(
        `Purchase order ${placed.map((o) => `${o.number} (${statusLabel(o.status).toLowerCase()})`).join(', ')} stands on this award — pull it back to draft or cancel it first`,
      );
    }
    const winnerNames = canvass.suppliers.filter((s) => s.isSelected).map((s) => s.supplier.name).join(', ');
    const winner = winnerNames ? { supplier: { name: winnerNames } } : null;
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.canvass.updateMany({
        where: { id: canvass.id, status: 'AWARDED' },
        data: {
          status: 'OPEN',
          awardedAt: null,
          awardedById: null,
          notes: `${canvass.notes ? `${canvass.notes}\n` : ''}Reopened${winner ? ` (was awarded to ${winner.supplier.name})` : ''}: ${body.reason}`,
        },
      });
      if (!claimed.count) throw badRequest(`${canvass.number} changed a moment ago — reload to see it`);
      await tx.canvassSupplier.updateMany({ where: { canvassId: canvass.id }, data: { isSelected: false } });
      await tx.canvassQuote.updateMany({ where: { canvassSupplier: { canvassId: canvass.id } }, data: { awarded: false } });
      if (canvass.rfqId) await tx.rfq.updateMany({ where: { id: canvass.rfqId, status: 'CLOSED' }, data: { status: 'QUOTED' } });
    });
    await audit(
      {
        entityType: 'canvass',
        entityId: canvass.id,
        action: 'UPDATED',
        summary: `${canvass.number} reopened${winner ? ` (was awarded to ${winner.supplier.name})` : ''} — ${body.reason}`,
        after: { reopened: true, draftOrders: orders.map((o) => o.number) },
      },
      req,
    );
    res.json({ ok: true, status: 'OPEN', draftOrders: orders.map((o) => o.number) });
  }),
);

/** Deletes a CANCELLED canvass — its opener or edit_all, with the delete right. Its suppliers and quotes go with it. */
canvassRoutes.delete(
  '/:id',
  require_('gchain.canvass.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const canvass = await prisma.canvass.findUnique({ where: { id: req.params.id } });
    if (!canvass) throw notFound('Canvass not found');
    assertMayDelete(me, canvass.createdById, canvass.number);
    if (canvass.status !== 'CANCELLED') throw badRequest('Only a cancelled canvass can be deleted — cancel it first');
    await deleteOrRefuse(canvass.number, () => prisma.canvass.delete({ where: { id: canvass.id } }));
    await deleteAttachmentsOf('canvass', [canvass.id]);
    await audit({ entityType: 'canvass', entityId: canvass.id, action: 'DELETED', summary: `Deleted cancelled canvass ${canvass.number}` }, req);
    res.json({ ok: true });
  }),
);

/** What a sheet's supplier row copies from its RFQ row: whom it names, the quote's terms and its prices on the sheet's lines. */
function snapshotOf(
  row: {
    id: string;
    supplierId: string;
    contactName: string | null;
    contactPhone: string | null;
    quoteRef: string | null;
    leadTimeDays: number | null;
    terms: string | null;
    remarks: string | null;
    supplier: { phone: string | null; paymentTerms: string | null };
    quotes: { requestItemId: string; unitPrice: Prisma.Decimal; remarks: string | null }[];
  },
  lines: Set<string>,
) {
  return {
    supplierId: row.supplierId,
    rfqSupplierId: row.id,
    contactName: row.contactName,
    contactPhone: row.contactPhone ?? row.supplier.phone,
    quoteRef: row.quoteRef,
    leadTimeDays: row.leadTimeDays,
    terms: row.terms ?? row.supplier.paymentTerms,
    remarks: row.remarks,
    quotes: row.quotes
      .filter((qq) => lines.has(qq.requestItemId))
      .map((qq) => ({ requestItemId: qq.requestItemId, unitPrice: qq.unitPrice, remarks: qq.remarks })),
  };
}

const RFQ_FOR_SHEET = {
  request: { select: { id: true, number: true, status: true, items: { select: { id: true } } } },
  items: { orderBy: { sortOrder: 'asc' }, select: { requestItemId: true } },
  suppliers: {
    orderBy: { id: 'asc' },
    include: { supplier: { select: { name: true, phone: true, paymentTerms: true } }, quotes: true },
  },
  canvasses: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
} satisfies Prisma.RfqInclude;

/**
 * Opens a canvass. From an RFQ (`rfqId`, the RFQ page's "Start canvass"):
 * SENT or QUOTED, one live sheet at a time; the sheet takes the RFQ's lines
 * and the suppliers that quoted (or the rows named, six at most) with their
 * quotes. From a request with no RFQ (`requestId`, a quote already in hand):
 * an empty sheet over every line, suppliers added on it — the old way.
 */
canvassRoutes.post(
  '/',
  require_('gchain.canvass.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(
      z
        .object({
          requestId: z.string().min(1).optional(),
          rfqId: z.string().min(1).optional(),
          supplierRowIds: z.array(z.string()).max(30).optional(),
          notes: z.string().max(5000).optional(),
        })
        .refine((b) => !!b.requestId !== !!b.rfqId, { message: 'Name the RFQ or the purchase request, one of them' }),
      req.body,
    );

    if (body.rfqId) {
      const rfq = await prisma.rfq.findUnique({ where: { id: body.rfqId }, include: RFQ_FOR_SHEET });
      if (!rfq) throw notFound('RFQ not found');
      if (rfq.status !== 'SENT' && rfq.status !== 'QUOTED') {
        throw badRequest(`${rfq.number} is ${statusLabel(rfq.status).toLowerCase()} — a sheet compares an RFQ that went out`);
      }
      if (rfq.request.status !== 'APPROVED' && rfq.request.status !== 'PARTIALLY_ORDERED') {
        throw badRequest(`${rfq.request.number} is ${statusLabel(rfq.request.status).toLowerCase()} — only an approved request can be canvassed`);
      }
      if (rfq.canvasses.length) throw badRequest(`Canvass ${rfq.canvasses.map((c) => c.number).join(', ')} already compares ${rfq.number}`);
      const lines = rfq.items.map((i) => i.requestItemId);
      const lineSet = new Set(lines);
      const quoted = rfq.suppliers.filter((s) => s.quotes.some((qq) => lineSet.has(qq.requestItemId)));
      let rows = quoted;
      if (body.supplierRowIds) {
        const own = new Map(rfq.suppliers.map((s) => [s.id, s]));
        if (body.supplierRowIds.some((id) => !own.has(id))) throw badRequest(`A supplier named is not on ${rfq.number}`);
        rows = [...new Set(body.supplierRowIds)].map((id) => own.get(id)!);
      }
      if (!rows.length) throw badRequest(`No quote is recorded on ${rfq.number} yet — record the quotes that came back first`);
      if (rows.length > MAX_SHEET_SUPPLIERS) {
        throw badRequest(`${MAX_SHEET_SUPPLIERS} suppliers at most on one sheet — ${rows.length} quoted on ${rfq.number}; choose which ${MAX_SHEET_SUPPLIERS}`);
      }
      const canvass = await prisma.$transaction(async (tx) => {
        const number = await nextNumber('canvass', tx);
        return tx.canvass.create({
          data: {
            number,
            requestId: rfq.requestId,
            rfqId: rfq.id,
            createdById: me.id,
            lineIds: lines,
            notes: body.notes?.trim() || null,
            suppliers: {
              create: rows.map((r) => {
                const snap = snapshotOf(r, lineSet);
                return { ...snap, quotes: { create: snap.quotes } };
              }),
            },
          },
        });
      });
      await audit(
        {
          entityType: 'canvass',
          entityId: canvass.id,
          action: 'CREATED',
          summary: `Opened ${canvass.number} from ${rfq.number} (${rfq.request.number}): ${lines.length} line(s), ${rows.length} supplier(s)`,
        },
        req,
      );
      res.status(201).json(canvass);
      return;
    }

    const pr = await prisma.purchaseRequest.findUnique({
      where: { id: body.requestId! },
      include: { items: true },
    });
    if (!pr) throw notFound('Purchase request not found');
    if (pr.status !== 'APPROVED' && pr.status !== 'PARTIALLY_ORDERED') {
      throw badRequest('Only an approved request can be canvassed');
    }
    if (!pr.items.length) throw badRequest('That request has no lines');

    const canvass = await prisma.$transaction(async (tx) => {
      const number = await nextNumber('canvass', tx);
      return tx.canvass.create({
        data: { number, requestId: pr.id, createdById: me.id, notes: body.notes || null },
      });
    });

    await audit(
      {
        entityType: 'canvass',
        entityId: canvass.id,
        action: 'CREATED',
        summary: `Opened ${canvass.number} for ${pr.number}`,
      },
      req,
    );
    res.status(201).json(canvass);
  }),
);

/**
 * "Refresh from RFQ": an OPEN sheet copies its RFQ again — each row's
 * quotes and terms as they stand there now, and any supplier that has quoted
 * since added, up to six. A row typed on the sheet itself (no RFQ row) is
 * left as it is.
 */
canvassRoutes.post(
  '/:id/refresh',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const canvass = await prisma.canvass.findUnique({ where: { id: req.params.id }, include: { suppliers: true } });
    if (!canvass) throw notFound('Canvass not found');
    if (canvass.status !== 'OPEN') throw badRequest(`${canvass.number} is ${canvass.status.toLowerCase()} — it stands as it was decided`);
    if (!canvass.rfqId) throw badRequest(`${canvass.number} was not raised from an RFQ`);
    const rfq = await prisma.rfq.findUniqueOrThrow({ where: { id: canvass.rfqId }, include: RFQ_FOR_SHEET });
    const lineSet = new Set(sheetLinesOf(canvass, rfq.request.items).map((i) => i.id));
    const byRfqRow = new Map(canvass.suppliers.filter((s) => s.rfqSupplierId).map((s) => [s.rfqSupplierId!, s]));
    const onSheet = new Set(canvass.suppliers.map((s) => s.supplierId));
    const added = rfq.suppliers.filter(
      (r) => !byRfqRow.has(r.id) && !onSheet.has(r.supplierId) && r.quotes.some((qq) => lineSet.has(qq.requestItemId)),
    );
    const room = MAX_SHEET_SUPPLIERS - canvass.suppliers.length;
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.canvass.updateMany({ where: { id: canvass.id, status: 'OPEN' }, data: { updatedAt: new Date() } });
      if (!claimed.count) throw badRequest(`${canvass.number} was awarded a moment ago — reload to see it`);
      for (const r of rfq.suppliers) {
        const row = byRfqRow.get(r.id);
        if (!row) continue;
        const { quotes, supplierId: _s, ...snap } = snapshotOf(r, lineSet);
        await tx.canvassSupplier.update({ where: { id: row.id }, data: snap });
        await tx.canvassQuote.deleteMany({ where: { canvassSupplierId: row.id } });
        if (quotes.length) await tx.canvassQuote.createMany({ data: quotes.map((qq) => ({ ...qq, canvassSupplierId: row.id })) });
      }
      for (const r of added.slice(0, Math.max(0, room))) {
        const snap = snapshotOf(r, lineSet);
        await tx.canvassSupplier.create({ data: { ...snap, canvassId: canvass.id, quotes: { create: snap.quotes } } });
      }
    });
    const left = added.length - Math.max(0, room);
    await audit(
      {
        entityType: 'canvass',
        entityId: canvass.id,
        action: 'UPDATED',
        summary: `Refreshed ${canvass.number} from ${rfq.number}${added.length ? ` — ${Math.min(added.length, Math.max(0, room))} supplier(s) added` : ''}${left > 0 ? `, ${left} left off (six at most)` : ''}`,
      },
      req,
    );
    res.json(await canvassView(canvass.id, me));
  }),
);

canvassRoutes.post(
  '/:id/suppliers',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const body = parseBody(
      z.object({
        supplierId: z.string().min(1),
        leadTimeDays: z.number().int().min(0).optional().nullable(),
        terms: z.string().optional().nullable(),
        remarks: z.string().optional().nullable(),
        contactName: z.string().trim().max(200).optional().nullable(),
        contactPhone: z.string().trim().max(60).optional().nullable(),
      }),
      req.body,
    );

    const canvass = await prisma.canvass.findUnique({ where: { id: req.params.id }, include: { _count: { select: { suppliers: true } } } });
    if (!canvass) throw notFound('Canvass not found');
    if (canvass.status !== 'OPEN') throw badRequest('This canvass has been awarded');
    if (canvass._count.suppliers >= MAX_SHEET_SUPPLIERS) throw badRequest(`${MAX_SHEET_SUPPLIERS} suppliers at most on one sheet`);

    const clash = await prisma.canvassSupplier.findFirst({
      where: { canvassId: canvass.id, supplierId: body.supplierId },
    });
    if (clash) throw badRequest('That supplier is already on this canvass');

    const row = await prisma.canvassSupplier.create({
      data: {
        canvassId: canvass.id,
        supplierId: body.supplierId,
        leadTimeDays: body.leadTimeDays ?? null,
        terms: body.terms || null,
        remarks: body.remarks || null,
        contactName: body.contactName || null,
        contactPhone: body.contactPhone || null,
      },
      include: { supplier: { select: { name: true } } },
    });
    await audit(
      { entityType: 'canvass', entityId: canvass.id, action: 'UPDATED', summary: `Added ${row.supplier.name} to ${canvass.number}` },
      req,
    );
    const full = await loadCanvass(canvass.id);
    res.status(201).json(full);
  }),
);

/**
 * A supplier column's prices on the sheet — a quote received by phone is
 * typed here too — only on the sheet's own lines, while it is OPEN; audited,
 * since the sheet is what the award is read off.
 */
canvassRoutes.put(
  '/:id/suppliers/:supplierRowId/quotes',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const body = parseBody(
      z.object({
        quotes: z.array(z.object({ requestItemId: z.string(), unitPrice: z.number().min(0).max(1e12) })).max(1000),
      }),
      req.body,
    );

    const row = await prisma.canvassSupplier.findFirst({
      where: { id: req.params.supplierRowId, canvassId: req.params.id },
      include: { canvass: { include: { request: { select: { items: { select: { id: true } } } } } }, supplier: { select: { name: true } } },
    });
    if (!row) throw notFound('Supplier not on this canvass');
    if (row.canvass.status !== 'OPEN') throw badRequest('This canvass has been awarded');
    const onSheet = new Set(sheetLinesOf(row.canvass, row.canvass.request.items).map((i) => i.id));
    if (body.quotes.some((qq) => !onSheet.has(qq.requestItemId))) throw badRequest('A price is for a line this sheet does not compare');
    if (new Set(body.quotes.map((qq) => qq.requestItemId)).size !== body.quotes.length) throw badRequest('A line is priced twice');

    await prisma.$transaction(async (tx) => {
      const open = await tx.canvass.updateMany({ where: { id: row.canvassId, status: 'OPEN' }, data: { updatedAt: new Date() } });
      if (!open.count) throw badRequest('This canvass was awarded a moment ago — reload to see it');
      await tx.canvassQuote.deleteMany({ where: { canvassSupplierId: row.id } });
      if (body.quotes.length) {
        await tx.canvassQuote.createMany({
          data: body.quotes.map((qq) => ({
            canvassSupplierId: row.id,
            requestItemId: qq.requestItemId,
            unitPrice: D(qq.unitPrice),
          })),
        });
      }
    });
    await audit(
      {
        entityType: 'canvass',
        entityId: row.canvassId,
        action: 'UPDATED',
        summary: `${row.supplier.name}'s prices on ${row.canvass.number}: ${body.quotes.length} of ${onSheet.size} line(s)`,
      },
      req,
    );

    const full = await loadCanvass(req.params.id);
    res.json(full);
  }),
);

/**
 * A supplier row's own terms — lead time, payment terms, remarks, whom it
 * names — while the canvass is OPEN. Its prices go through PUT …/quotes;
 * which supplier it is never changes (remove the row and add the other).
 */
canvassRoutes.patch(
  '/:id/suppliers/:supplierRowId',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const body = parseBody(
      z
        .object({
          leadTimeDays: z.number().int().min(0).optional().nullable(),
          terms: z.string().optional().nullable(),
          remarks: z.string().optional().nullable(),
          contactName: z.string().max(200).optional().nullable(),
          contactPhone: z.string().max(60).optional().nullable(),
        })
        .strict(),
      req.body,
    );
    const row = await prisma.canvassSupplier.findFirst({
      where: { id: req.params.supplierRowId, canvassId: req.params.id },
      include: { canvass: true, supplier: { select: { name: true } } },
    });
    if (!row) throw notFound('Supplier not on this canvass');
    if (row.canvass.status !== 'OPEN') throw badRequest('This canvass has been awarded — its quotes stand as they were');

    // Claimed on the canvass still being OPEN: an award that lands first wins.
    const claimed = await prisma.canvassSupplier.updateMany({
      where: { id: row.id, canvass: { status: 'OPEN' } },
      data: {
        ...(body.leadTimeDays !== undefined ? { leadTimeDays: body.leadTimeDays } : {}),
        ...(body.terms !== undefined ? { terms: body.terms?.trim() || null } : {}),
        ...(body.remarks !== undefined ? { remarks: body.remarks?.trim() || null } : {}),
        ...(body.contactName !== undefined ? { contactName: body.contactName?.trim() || null } : {}),
        ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone?.trim() || null } : {}),
      },
    });
    if (!claimed.count) throw badRequest('This canvass was awarded a moment ago — reload to see it');
    await audit(
      {
        entityType: 'canvass',
        entityId: row.canvassId,
        action: 'UPDATED',
        summary: `Modified ${row.supplier.name} on ${row.canvass.number}`,
      },
      req,
    );
    res.json(await canvassView(row.canvassId, currentUser(req)));
  }),
);

/** Removing a supplier from an OPEN canvass — never from an awarded one, whose winner the order was placed with. */
canvassRoutes.delete(
  '/:id/suppliers/:supplierRowId',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const row = await prisma.canvassSupplier.findFirst({
      where: { id: req.params.supplierRowId, canvassId: req.params.id },
      include: { canvass: true, supplier: { select: { name: true } } },
    });
    if (!row) throw notFound('Supplier not on this canvass');
    if (row.canvass.status !== 'OPEN') {
      throw badRequest('This canvass has been awarded — its suppliers stand as they were');
    }
    const gone = await prisma.$transaction(async (tx) => {
      const n = await tx.canvassSupplier.deleteMany({ where: { id: row.id, canvass: { status: 'OPEN' } } });
      // A recommendation of the row removed goes with it.
      if (n.count) await tx.canvass.updateMany({ where: { id: row.canvassId, recommendedRowId: row.id }, data: { recommendedRowId: null } });
      return n;
    });
    if (!gone.count) throw badRequest('This canvass was awarded a moment ago — reload to see it');
    await audit(
      {
        entityType: 'canvass',
        entityId: row.canvassId,
        action: 'UPDATED',
        summary: `Removed ${row.supplier.name} from ${row.canvass.number}`,
      },
      req,
    );
    res.json({ ok: true });
  }),
);

/**
 * The award is LINE BY LINE (2026-11-04, the owner's call: "the purchase
 * request is a bundle of materials that can be purchased from different
 * suppliers"): each line of the sheet goes to ONE supplier that quoted it
 * (its quote marked `awarded`), and a line may be left unawarded — bought
 * later, on another canvass. Every supplier winning a line is `isSelected`;
 * an order is raised per winner, taking only its own lines at its quoted
 * prices. AWARDED BY and the date are the sheet's, one for the whole award,
 * and the RFQ it compares closes. Claimed on OPEN, so two awards cannot both
 * land. A reopened canvass awarded again cancels the DRAFT orders it no
 * longer stands behind: a supplier that won nothing now, or an order holding
 * a sheet line that supplier no longer wins.
 */
async function awardLines(req: Parameters<typeof currentUser>[0], canvassId: string, picks: Record<string, string | null | undefined>) {
  const me = currentUser(req);
  const canvass = await prisma.canvass.findUnique({
    where: { id: canvassId },
    include: { request: { include: { items: true } }, suppliers: { include: { supplier: { select: { id: true, name: true } }, quotes: true } } },
  });
  if (!canvass) throw notFound('Canvass not found');
  if (canvass.status !== 'OPEN') throw badRequest('This canvass has already been awarded');
  const sheet = sheetLinesOf(canvass, canvass.request.items);
  const lineName = (id: string) => {
    const l = sheet.find((i) => i.id === id);
    return l ? l.name || l.description : 'that line';
  };
  const onSheet = new Set(sheet.map((i) => i.id));
  // Each pick: a sheet line, a supplier row on this canvass that quoted it.
  const won = new Map<string, string[]>(); // supplier row id → line ids
  for (const [lineId, rowId] of Object.entries(picks)) {
    if (!rowId) continue;
    if (!onSheet.has(lineId)) throw badRequest('A line awarded is not on this canvass sheet');
    const row = canvass.suppliers.find((s) => s.id === rowId);
    if (!row) throw badRequest(`The supplier picked for ${lineName(lineId)} is not on this canvass`);
    if (!row.quotes.some((qq) => qq.requestItemId === lineId)) throw badRequest(`${row.supplier.name} did not quote ${lineName(lineId)} — award it to a supplier that did`);
    won.set(rowId, [...(won.get(rowId) ?? []), lineId]);
  }
  if (!won.size) throw badRequest('Award at least one line to a supplier');
  const winners = canvass.suppliers.filter((s) => won.has(s.id));
  const wonBySupplier = new Map(winners.map((s) => [s.supplierId, new Set(won.get(s.id))]));

  // Draft orders the award no longer stands behind (a reopened canvass).
  const drafts = await prisma.purchaseOrder.findMany({
    where: { requestId: canvass.requestId, supplierId: { in: canvass.suppliers.map((s) => s.supplierId) }, status: 'DRAFT' },
    select: { id: true, number: true, supplierId: true, items: { select: { requestItemId: true } } },
  });
  const staleOrders = drafts.filter((o) => {
    const mine = wonBySupplier.get(o.supplierId);
    if (!mine) return true;
    return o.items.some((i) => i.requestItemId && onSheet.has(i.requestItemId) && !mine.has(i.requestItemId));
  });
  const names = winners.map((w) => w.supplier.name);
  const reasonFor = (supplierId: string) =>
    wonBySupplier.has(supplierId)
      ? `${canvass.number} was awarded again — this order holds lines its supplier no longer wins`
      : `${canvass.number} was awarded to ${names.join(', ')} instead`;

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.canvass.updateMany({
      where: { id: canvass.id, status: 'OPEN' },
      data: { status: 'AWARDED', awardedAt: new Date(), awardedById: me.id },
    });
    if (!claimed.count) throw badRequest('This canvass was awarded a moment ago — reload to see it');
    for (const o of staleOrders) {
      await tx.purchaseOrder.updateMany({ where: { id: o.id, status: 'DRAFT' }, data: { status: 'CANCELLED', cancelReason: reasonFor(o.supplierId) } });
    }
    const rowIds = canvass.suppliers.map((s) => s.id);
    await tx.canvassSupplier.updateMany({ where: { canvassId: canvass.id }, data: { isSelected: false } });
    await tx.canvassQuote.updateMany({ where: { canvassSupplierId: { in: rowIds } }, data: { awarded: false } });
    for (const [rowId, lineIds] of won) {
      await tx.canvassSupplier.update({ where: { id: rowId }, data: { isSelected: true } });
      await tx.canvassQuote.updateMany({ where: { canvassSupplierId: rowId, requestItemId: { in: lineIds } }, data: { awarded: true } });
    }
    if (canvass.rfqId) await tx.rfq.updateMany({ where: { id: canvass.rfqId, status: { in: ['SENT', 'QUOTED'] } }, data: { status: 'CLOSED' } });
  });

  const left = sheet.length - [...won.values()].reduce((n, l) => n + l.length, 0);
  const split = winners.map((w) => `${w.supplier.name} (${won.get(w.id)!.length} line${won.get(w.id)!.length === 1 ? '' : 's'})`).join(', ');
  await audit(
    {
      entityType: 'canvass',
      entityId: canvass.id,
      action: 'APPROVED',
      summary: `${canvass.number} awarded to ${split}${left ? ` — ${left} line${left === 1 ? '' : 's'} not awarded` : ''}`,
      after: { awards: Object.fromEntries([...won].flatMap(([rowId, lineIds]) => lineIds.map((l) => [l, canvass.suppliers.find((s) => s.id === rowId)!.supplier.name]))) },
    },
    req,
  );
  for (const o of staleOrders) {
    await audit({ entityType: 'purchase_order', entityId: o.id, action: 'CANCELLED', summary: `${o.number} cancelled — ${reasonFor(o.supplierId)}` }, req);
  }
  return { ok: true, supplier: names.join(', '), suppliers: names, notAwarded: left, cancelledOrders: staleOrders.map((o) => o.number) };
}

/** Awards line by line: `{ lines: { <request line id>: <supplier row id> | null } }`. */
canvassRoutes.post(
  '/:id/award',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const body = parseBody(z.object({ lines: z.record(z.string(), z.string().nullable()) }), req.body);
    res.json(await awardLines(req, req.params.id, body.lines));
  }),
);

/** Awards every line a supplier quoted to it — the whole sheet to one supplier, as before 2026-11-04. */
canvassRoutes.post(
  '/:id/award/:supplierRowId',
  require_('gchain.canvass.edit_all'),
  handler(async (req, res) => {
    const row = await prisma.canvassSupplier.findFirst({
      where: { id: req.params.supplierRowId, canvassId: req.params.id },
      include: { quotes: { select: { requestItemId: true } }, canvass: { select: { lineIds: true } } },
    });
    if (!row) throw notFound('Supplier not on this canvass');
    const sheet = new Set(row.canvass.lineIds);
    const quoted = row.quotes.filter((qq) => !sheet.size || sheet.has(qq.requestItemId));
    if (!quoted.length) throw badRequest('That supplier has not quoted anything');
    res.json(await awardLines(req, req.params.id, Object.fromEntries(quoted.map((qq) => [qq.requestItemId, row.id]))));
  }),
);

/**
 * The CANVASS SHEET on paper, in landscape — the owner's sample: the lines
 * with the REFERENCE BUDGET (the approved request's estimate, unit cost and
 * amount), then a unit cost and amount per supplier under its name, Tel
 * No. and contact ("not quoted" where it gave none); then the TOTAL row, the
 * SAVINGS vs reference budget row (pesos and %, on the lines quoted for a
 * partial quote) and the lead time and terms. Those three rows are the
 * sheet's structure, as a costing's bucket subtotals are the estimate's.
 * Three suppliers to a table: four to six run onto a second table with the
 * same lines. The awarded column's name in green. Signed by the people who
 * acted: CANVASSED BY (the opener, its timestamp) and AWARDED BY ("Pending"
 * until awarded); the order raised from it is named under them.
 */
canvassRoutes.get(
  '/:id/pdf',
  requireAny('gchain.canvass.view_all', 'gchain.canvass.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const canvass = await loadCanvass(req.params.id);
    if (!canvass) throw notFound('Canvass not found');
    assertCanvassVisible(me, canvass);
    const orders = await ordersOnAward(canvass);
    const view = presentCanvass(canvass, me, orders);
    const currency = await companyCurrency();
    const pr = canvass.request;
    const lines = view.request.items as unknown as { id: string; partNumber: string | null; name: string | null; description: string; unit: string; quantity: number; estimatedCost: number; estimatedAmount: number }[];

    const money = (v: number) => formatAmount(v);
    const pct = (v: number | null) => (v == null ? '' : `${v.toFixed(2)}%`);
    // The reference line names the request (and when it was approved), the RFQ and the project — no fields block, so the lines start high on a landscape page.
    const sections: PdfSection[] = [];

    const chunks: (typeof view.suppliers)[] = [];
    for (let i = 0; i < view.suppliers.length; i += 3) chunks.push(view.suppliers.slice(i, i + 3));
    if (!chunks.length) chunks.push([]);
    chunks.forEach((chunk, n) => {
      const label = (s: (typeof view.suppliers)[number]) =>
        [s.isSelected ? 'Awarded' : view.recommendedRowId === s.id ? 'Recommended' : null, s.contactPhone ? `Tel ${s.contactPhone}` : null, s.contactName]
          .filter(Boolean)
          .join(' · ');
      const quoteLines = (s: (typeof view.suppliers)[number]) => (s.complete || !s.quotedCount ? '' : `${s.quotedCount} of ${lines.length} lines`);
      sections.push({
        kind: 'table',
        title: chunks.length > 1 ? `Suppliers ${n * 3 + 1}–${n * 3 + chunk.length} of ${view.suppliers.length}` : undefined,
        head: ['Item code', 'Description', 'U/M', 'Qty', `Unit cost (${currency})`, 'Amount', ...chunk.flatMap(() => [`Unit cost (${currency})`, 'Amount'])],
        align: ['left', 'left', 'left', 'right', 'right', 'right', ...chunk.flatMap(() => ['right', 'right'] as const)],
        widths: [64, 140, 38, 36, 70, 74, ...chunk.flatMap(() => [70, 74])],
        groups: [
          { label: '', span: 4 },
          { label: 'Reference budget', sub: 'approved PR estimate', span: 2 },
          ...chunk.map((s) => ({ label: s.supplier.name, sub: label(s) || undefined, span: 2, accent: s.isSelected })),
        ],
        rows: [
          ...lines.map((l) => [
            l.partNumber ?? '',
            l.name && l.description && l.description !== l.name ? { title: l.name, body: l.description } : (l.name ?? l.description),
            l.unit,
            formatQuantity(l.quantity),
            money(l.estimatedCost),
            money(l.estimatedAmount),
            ...chunk.flatMap((s): PdfCell[] => {
              const q = s.quotes.find((qq) => qq.requestItemId === l.id);
              if (!q) return ['—', 'not quoted'];
              // The line's winner (2026-11-04): the amount in bold, "Awarded" under it.
              return q.awarded ? [money(q.unitPrice), { title: money(s.amounts[l.id] ?? 0), body: 'Awarded' }] : [money(q.unitPrice), money(s.amounts[l.id] ?? 0)];
            }),
          ]),
          // Each supplier's figures take its two columns: the count of lines
          // quoted beside the total, the pesos beside the percentage, the lead
          // time beside the terms — so none wraps inside one narrow cell.
          ['', { title: 'TOTAL' }, '', '', '', { title: money(view.budget) }, ...chunk.flatMap((s): PdfCell[] => [quoteLines(s), s.quotedCount ? { title: money(s.total) } : '—'])],
          [
            '',
            chunk.some((s) => s.quotedCount && !s.complete)
              ? { title: 'SAVINGS vs reference budget', body: 'a partial quote: on the lines it quoted' }
              : { title: 'SAVINGS vs reference budget' },
            '',
            '',
            '',
            '',
            ...chunk.flatMap((s): PdfCell[] => (s.quotedCount ? [{ title: money(s.savings) }, { title: pct(s.savingsPct) }] : ['', ''])),
          ],
          [
            '',
            'Lead time · Terms',
            '',
            '',
            '',
            '',
            ...chunk.flatMap((s): PdfCell[] => [s.leadTimeDays != null ? `${s.leadTimeDays} day(s)` : '—', s.terms ?? s.supplier.paymentTerms ?? '—']),
          ],
        ],
      });
    });

    // The award, line by line: each winner's lines, total and saving, and the lines left to buy later.
    if (view.award && view.award.winners.length) {
      const a = view.award;
      const lineLabel = (id: string) => {
        const l = lines.find((x) => x.id === id);
        return l ? [l.partNumber, l.name || l.description].filter(Boolean).join(' — ') : '';
      };
      sections.push({
        kind: 'table',
        title: 'Award',
        head: ['Supplier', 'Lines awarded', `Reference budget (${currency})`, `Awarded (${currency})`, `Savings (${currency})`, 'Savings %'],
        align: ['left', 'left', 'right', 'right', 'right', 'right'],
        widths: [150, 300, 90, 90, 90, 60],
        rows: [
          ...a.winners.map((w): PdfCell[] => [
            { title: w.name },
            w.lineIds.map(lineLabel).join('\n'),
            money(w.budget),
            money(w.total),
            money(w.savings),
            pct(w.savingsPct),
          ]),
          [{ title: 'TOTAL AWARDED' }, `${a.winners.length} supplier${a.winners.length === 1 ? '' : 's'}`, { title: money(a.budget) }, { title: money(a.total) }, { title: money(a.savings) }, { title: pct(a.savingsPct) }],
          ...(a.notAwarded.length ? [[{ title: 'Not awarded' }, a.notAwarded.map(lineLabel).join('\n'), '', '', '', ''] as PdfCell[]] : []),
        ],
      });
    }

    const recommended = view.suppliers.find((s) => s.id === view.recommendedRowId);
    // Each supplier's remarks, and a remark typed on one of its quoted lines
    // (2026-11-23, the owner's report: the remarks were missing on the paper).
    const supplierRemarks = view.suppliers.flatMap((s) => {
      const out: string[] = [];
      if (s.remarks?.trim()) out.push(`${s.supplier.name}: ${s.remarks.trim()}`);
      for (const q of s.quotes as { requestItemId: string; remarks?: string | null }[]) {
        if (!q.remarks?.trim()) continue;
        const l = lines.find((x) => x.id === q.requestItemId);
        // The line's full description, so four "THHN WIRE" lines are told apart.
        const what = l ? [l.partNumber, l.description || l.name].filter(Boolean).join(' — ') : 'a line';
        out.push(`${s.supplier.name}, ${what}: ${q.remarks.trim()}`);
      }
      return out;
    });
    const remarks = [
      recommended && !recommended.isSelected ? `Recommended: ${recommended.supplier.name}.` : null,
      canvass.notes,
      ...supplierRemarks,
    ].filter(Boolean);
    if (remarks.length) sections.push({ kind: 'text', title: 'Remarks', body: remarks.join('\n') });
    if (orders.length) {
      sections.push({
        kind: 'text',
        title: 'Purchase order',
        body: orders
          .map((o) => `${o.number} — ${view.suppliers.find((x) => x.supplierId === o.supplierId)?.supplier.name ?? ''}, raised at the awarded prices (${statusLabel(o.status).toLowerCase()})`)
          .join('\n'),
      });
    }

    const signatories: Signatory[] = [
      { role: 'Canvassed by', name: canvass.createdBy.name, ...(await contactOf(canvass.createdById)), at: canvass.createdAt },
      canvass.awardedBy
        ? { role: 'Awarded by', name: canvass.awardedBy.name, ...(await contactOf(canvass.awardedBy.id)), at: canvass.awardedAt }
        : { role: 'Awarded by' },
    ];

    const pdf = await renderDocument({
      title: 'Canvass Sheet',
      documentNumber: canvass.number,
      date: canvass.createdAt,
      reference: [
        `PR ${pr.number}${pr.approvedAt ? ` (approved ${formatShortDate(pr.approvedAt)})` : ''}`,
        canvass.rfq ? `RFQ ${canvass.rfq.number}` : null,
        pr.job
          ? `${pr.job.number} — ${pr.job.name}`
          : pr.salesOrder
            ? `For sales order ${pr.salesOrder.number}`
            : pr.warehouse
              ? `Stock for ${pr.warehouse.name}`
              : pr.purpose,
      ]
        .filter(Boolean)
        .join(' · '),
      landscape: true,
      sections,
      signatories,
    });
    await audit({ entityType: 'canvass', entityId: canvass.id, action: 'EXPORTED', summary: `Printed ${canvass.number}` }, req);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      contentDisposition(paperFileName({ kind: 'Canvass Sheet', number: canvass.number, author: canvass.createdBy.name, date: canvass.createdAt })),
    );
    res.send(pdf);
  }),
);

// ════════════════════════════════════════════════════════════════════
//  PURCHASE ORDERS
// ════════════════════════════════════════════════════════════════════

export const purchaseOrderRoutes = Router();
purchaseOrderRoutes.use(authenticate);

async function recalcPo(orderId: string, tx: Prisma.TransactionClient = prisma) {
  const order = await tx.purchaseOrder.findUnique({
    where: { id: orderId },
    include: { items: true },
  });
  if (!order) return null;

  // The quotation's one arithmetic (2026-10-23, SCORO's discount on the
  // order): subtotal before the discount, VAT on what is left, an inclusive
  // order backing it out. At 0% it is exactly the order's old rule.
  const t = quotationTotals({
    lines: order.items.map((i) => ({ amount: i.amount })),
    discountPct: order.discountPct,
    vatRate: order.vatRate,
    vatInclusive: order.vatInclusive,
  });

  return tx.purchaseOrder.update({
    where: { id: orderId },
    data: { subtotal: D(t.subtotal), discountAmount: D(t.discountAmount), vatAmount: D(t.vatAmount), total: D(t.total) },
  });
}

const PO_SORTS = ['number', 'orderDate', 'total', 'createdAt'];

/**
 * Which purchase orders a list query means — one rule for the list and its
 * printed twin. "Awaiting delivery" is two statuses — the same pair
 * chainOverview() counts, so the dashboard tile opens exactly the orders it
 * counted; a status chosen as well wins, as it always has.
 */
function poListWhere(q: ListQuery): Prisma.PurchaseOrderWhereInput {
  const and: Prisma.PurchaseOrderWhereInput[] = [];
  const f = q.filters;
  const status = choice(f.status, PoStatus, 'Status');
  if (status) and.push({ status });
  else if (f.awaiting === 'true') and.push({ status: { in: ['ISSUED', 'PARTIALLY_RECEIVED'] } });
  if (f.supplierId) and.push({ supplierId: f.supplierId });
  if (f.jobId) and.push({ jobId: f.jobId });
  if (q.search) {
    and.push({
      OR: [
        { number: { contains: q.search, mode: 'insensitive' } },
        { supplier: { name: { contains: q.search, mode: 'insensitive' } } },
        { job: { name: { contains: q.search, mode: 'insensitive' } } },
      ],
    });
  }
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  return and.length ? { AND: and } : {};
}

/** How much of an order has arrived, by quantity — the list's Received column. */
function receivedPct(items: { quantity: Prisma.Decimal; receivedQty: Prisma.Decimal }[]): number {
  const ordered = items.reduce((s, i) => s + num(i.quantity), 0);
  const received = items.reduce((s, i) => s + num(i.receivedQty), 0);
  return ordered > 0 ? cents((received / ordered) * 100) : 0;
}

purchaseOrderRoutes.get(
  '/',
  requireAny('gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own'),
  handler(async (req, res) => {
    const q = listQuery(req);
    const where = poListWhere(q);

    const [rows, total] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        include: {
          supplier: { select: { id: true, name: true } },
          job: { select: { id: true, number: true, name: true } },
          request: { select: { id: true, number: true } },
          salesOrder: { select: { id: true, number: true } },
          quotation: { select: { id: true, number: true } },
          items: { select: { quantity: true, receivedQty: true, unitPrice: true, landedUnitCost: true, requestItem: { select: { estimatedCost: true } } } },
        },
        orderBy: orderBy(q, PO_SORTS, { createdAt: 'desc' }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.purchaseOrder.count({ where }),
    ]);

    res.json(
      listResult(
        rows.map((r) => ({
          id: r.id,
          number: r.number,
          kind: r.kind,
          status: r.status,
          supplier: r.supplier,
          job: r.job,
          request: r.request,
          batch: r.batch,
          salesOrder: r.salesOrder,
          quotation: r.quotation,
          orderDate: r.orderDate,
          deliveryDate: r.deliveryDate,
          total: num(r.total),
          /** The supplier's figures are in the order's own currency (2026-10-23)… */
          currency: r.currency,
          /** …and this is what its goods come to in pesos — landed, declared or converted; null while a line has none. */
          landedTotal: orderLandedTotal(r, r.items),
          receivedPct: receivedPct(r.items),
        })),
        total,
        q,
      ),
    );
  }),
);

/** An order not issued to its supplier yet — summed, and said, as G-FIN says a draft invoice. */
const PO_UNISSUED: PoStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'];

/**
 * The purchase order list on paper, through `poListWhere` (or the rows
 * ticked, `?ids=`) — the totals the screen shows, never a line's cost
 * category or the supplier's TIN. A cancelled order's total prints in
 * brackets and is not summed; an order not issued yet is summed, as G-FIN
 * sums a draft invoice, and the note under the total says how many — nothing
 * is committed on one until it is issued. Above `/:id`.
 */
purchaseOrderRoutes.get(
  '/pdf',
  requireAny('gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own'),
  handler(async (req, res) => {
    const q = listQuery(req);
    const where = poListWhere(q);
    const f = q.filters;
    const [rows, count, cancelled, unissued, currency, project, supplier] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        include: {
          supplier: { select: { name: true } },
          job: { select: { number: true, name: true } },
          salesOrder: { select: { number: true } },
          request: { select: { number: true } },
          items: { select: { quantity: true, receivedQty: true, unitPrice: true, landedUnitCost: true, requestItem: { select: { estimatedCost: true } } } },
        },
        orderBy: orderBy(q, PO_SORTS, { createdAt: 'desc' }),
        take: LIST_CAP,
      }),
      prisma.purchaseOrder.count({ where }),
      prisma.purchaseOrder.count({ where: { AND: [where, { status: 'CANCELLED' }] } }),
      prisma.purchaseOrder.count({ where: { AND: [where, { status: { in: PO_UNISSUED } }] } }),
      companyCurrency(),
      recordNamed('project', f.jobId),
      f.supplierId ? prisma.supplier.findUnique({ where: { id: f.supplierId }, select: { name: true } }) : null,
    ]);
    const reference = listReference(count, rows.length, ['purchase order', 'purchase orders'], [
      q.search && `search "${q.search}"`,
      f.status ? `status ${statusLabel(f.status)}` : f.awaiting === 'true' && 'awaiting delivery',
      f.supplierId && `supplier ${supplier?.name ?? 'not found'}`,
      project,
      f.ids && 'the rows selected',
    ]);
    // A whole percentage, never rounded up to a delivery that is not complete.
    const pct = (v: number) => (v >= 100 ? '100%' : `${Math.floor(v)}%`);

    // Each order's total in its OWN currency, and what it comes to in pesos
    // (2026-10-23) — the pesos are what is summed; a foreign order with no
    // rate yet is left out of the sum and said.
    const landedOf = new Map(rows.map((o) => [o.id, orderLandedTotal(o, o.items)]));
    const standing = rows.filter((o) => o.status !== 'CANCELLED');
    const summed = standing.reduce((s, o) => s + Math.round((landedOf.get(o.id) ?? 0) * 100), 0) / 100;
    const noPeso = standing.filter((o) => landedOf.get(o.id) === null).length;
    // Nine columns: landscape, each sized from what it holds (rule 6).
    const sections: PdfSection[] = [
      {
        kind: 'table',
        head: ['Number', 'Supplier', 'Ordered', 'Required', 'Total', `Landed (${currency})`, 'Received', 'Request', 'Status'],
        align: ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'left', 'left'],
        rows: rows.map((o) => [
          o.number,
          { title: o.supplier.name, body: o.job ? `${o.job.number} — ${o.job.name}` : o.salesOrder ? `For ${o.salesOrder.number}` : 'Stock' },
          formatShortDate(o.orderDate),
          o.deliveryDate ? formatShortDate(o.deliveryDate) : '',
          bracketed(formatMoney(num(o.total), o.currency), o.status !== 'CANCELLED'),
          landedOf.get(o.id) === null ? 'no rate' : bracketed(formatAmount(landedOf.get(o.id)!), o.status !== 'CANCELLED'),
          pct(receivedPct(o.items)),
          o.request?.number ?? '',
          statusLabel(o.status),
        ]),
      },
      {
        kind: 'totals',
        rows: [{ label: totalLabel('Total landed', count, rows.length), value: formatMoney(summed, currency), bold: true }],
      },
    ];
    sections.push(
      ...listNotes([
        unissued > 0 &&
          `The total includes ${counted(unissued, ['order', 'orders'])} not issued yet — nothing is committed on ${unissued === 1 ? 'it' : 'them'} until ${unissued === 1 ? 'it is' : 'they are'}.`,
        bracketNote(cancelled, ['cancelled order', 'cancelled orders']),
        noPeso > 0 && `${counted(noPeso, ['order', 'orders'])} in a foreign currency with no rate to ${currency} ${noPeso === 1 ? 'is' : 'are'} not in the total.`,
      ]),
    );

    const pdf = await renderDocument({ title: 'Purchase Orders', date: new Date(), reference, landscape: true, sections });
    await audit(
      { entityType: 'purchase_order', entityId: 'list', action: 'EXPORTED', summary: `Exported the purchase order list as PDF (${rows.length} order(s))` },
      req,
    );
    sendListPdf(res, pdf, 'purchase-orders.pdf');
  }),
);

async function loadPo(id: string) {
  return prisma.purchaseOrder.findUnique({
    where: { id },
    include: {
      supplier: true,
      job: { select: { id: true, number: true, name: true } },
      salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
      quotation: { select: { id: true, number: true, subject: true, customer: { select: { name: true } } } },
      warehouse: { select: { id: true, name: true } },
      request: {
        select: {
          id: true,
          number: true,
          purpose: true,
          // The awarded canvass, if any: its winner is the order's supplier
          // and must not be swapped on the draft afterwards.
          canvasses: {
            where: { status: 'AWARDED' },
            orderBy: { awardedAt: 'desc' },
            select: {
              id: true,
              number: true,
              suppliers: { where: { isSelected: true }, select: { supplierId: true } },
            },
          },
        },
      },
      createdBy: { select: { id: true, name: true, position: true } },
      items: {
        orderBy: { sortOrder: 'asc' },
        include: {
          item: { select: { id: true, code: true, name: true } },
          costCategory: { select: { id: true, name: true } },
          // An office order's line: the office budget line it is charged to (2026-11-28).
          officeBudgetLine: OFFICE_LINE_SELECT,
          // Its own request and project — a batch order's line names them (2026-11-10).
          requestItem: { select: { estimatedCost: true, request: { select: { id: true, number: true, job: { select: { id: true, number: true, name: true } } } } } },
        },
      },
      bills: {
        orderBy: { billDate: 'desc' },
        select: { id: true, number: true, status: true, total: true, dueDate: true },
      },
      receivings: {
        orderBy: { receivedDate: 'desc' },
        select: {
          id: true,
          number: true,
          status: true,
          receivedDate: true,
          receivedBy: { select: { name: true } },
        },
      },
    },
  });
}

type LoadedPo = NonNullable<Awaited<ReturnType<typeof loadPo>>>;

/** The awarded canvass this order was placed from — its supplier is decided. */
function awardedCanvass(po: LoadedPo): { id: string; number: string } | null {
  const hit = po.request?.canvasses.find((c) => c.suppliers.some((s) => s.supplierId === po.supplierId));
  return hit ? { id: hit.id, number: hit.number } : null;
}

/**
 * Who may change a draft order: edit_all, or its author holding edit_own
 * (rule 7). The route guard only proves the caller holds one of the two.
 */
function mayEditPo(me: ResolvedUser, po: { createdById: string }): boolean {
  return canEditRecord(me, 'gchain', 'purchase_orders', po.createdById);
}

/**
 * The approver's reason when the latest submission came back.
 *
 * A rejected order reverts to DRAFT silently (onApprovalSettled below), so
 * without this the person who raised it saw an editable draft and no idea
 * why — the comment lived only in a notification they may have dismissed.
 */
async function lastReturn(documentId: string) {
  const latest = await prisma.approvalRequest.findFirst({
    where: { documentType: 'purchase_order', documentId },
    orderBy: { createdAt: 'desc' },
    select: {
      status: true,
      actions: {
        where: { action: { in: ['REJECTED', 'RETURNED'] } },
        orderBy: { actedAt: 'desc' },
        take: 1,
        select: { comment: true, actedAt: true, approver: { select: { name: true } } },
      },
    },
  });
  if (!latest || latest.status !== 'REJECTED') return null;
  const last = latest.actions[0];
  return {
    by: last?.approver.name ?? null,
    comment: last?.comment ?? null,
    at: last?.actedAt ?? null,
  };
}

function presentPo(po: LoadedPo, me?: ResolvedUser) {
  const { bills, request, ...rest } = po;
  // Supplier bills are finance's register: listed only to those who can open
  // them, so a link here never lands on a 403.
  const seesBills = !!me && can(me, 'gfin.ap.view_all');
  return {
    ...rest,
    request: request ? { id: request.id, number: request.number, purpose: request.purpose } : null,
    fromCanvass: awardedCanvass(po),
    bills: seesBills ? bills.map((b) => ({ ...b, total: num(b.total) })) : [],
    billsVisible: seesBills,
    canEdit: !!me && po.status === 'DRAFT' && mayEditPo(me, po),
    canWithdraw: !!me && po.status === 'PENDING_APPROVAL' && mayEditPo(me, po),
    canCancel: !!me && (po.status === 'DRAFT' || po.status === 'PENDING_APPROVAL') && mayEditPo(me, po),
    canDelete:
      !!me &&
      (po.status === 'DRAFT' || po.status === 'CANCELLED') &&
      po.receivings.every((r) => r.status === 'CANCELLED') &&
      can(me, 'gchain.purchase_orders.delete') &&
      mayDeleteDocument(me, po.createdById),
    /** What the order page's save claims on (`PUT /:id/sheet`'s `version`). */
    version: po.updatedAt.toISOString(),
    vatRate: num(po.vatRate),
    importation: isImportationOrder(po),
    subtotal: num(po.subtotal),
    discountPct: num(po.discountPct),
    discountAmount: num(po.discountAmount),
    vatAmount: num(po.vatAmount),
    total: num(po.total),
    exchangeRate: po.exchangeRate === null ? null : num(po.exchangeRate),
    /** What the order comes to in PESOS, line by line through `receiptUnitCost()`; null while a line has none. */
    landedTotal: orderLandedTotal(po, po.items),
    /** The buyer (or Edit All) sets the landed cost and corrects the currency on any order not cancelled. */
    canSetLanded: !!me && po.status !== 'CANCELLED' && mayEditPo(me, po),
    items: po.items.map(({ requestItem, ...i }) => {
      const peso = receiptUnitCost(po, { ...i, requestItem });
      return {
        ...i,
        quantity: num(i.quantity),
        unitPrice: num(i.unitPrice),
        amount: num(i.amount),
        landedUnitCost: i.landedUnitCost === null ? null : num(i.landedUnitCost),
        /** One unit in pesos, and what it came from. */
        pesoUnitCost: peso.unitCost,
        pesoBasis: peso.basis,
        receivedQty: num(i.receivedQty),
        outstandingQty: cents(num(i.quantity) - num(i.receivedQty)),
        /** The request (and its project) the line buys for — what a batch order's line is charged to. */
        fromRequest: requestItem?.request ?? null,
      };
    }),
    /** Every request the order's lines buy for, each once (a batch order names several). */
    requests: [...new Map(po.items.flatMap((i) => (i.requestItem?.request ? [[i.requestItem.request.id, i.requestItem.request] as const] : []))).values()],
  };
}

// ── The order page's helpers (2026-10-13) ─────────────────────────────────
// Declared above `/:id`: what an order from a request or canvass starts with,
// the project's budget as the order would leave it, line suggestions and the
// route submitting would take.

const PO_WRITERS = [
  'gchain.purchase_orders.create',
  'gchain.purchase_orders.edit_own',
  'gchain.purchase_orders.edit_all',
] as const;

/** What Deliver to and its address suggest: the company's registered name and address. */
purchaseOrderRoutes.get(
  '/ship-to',
  requireAny('gchain.purchase_orders.create', 'gchain.purchase_orders.edit_own', 'gchain.purchase_orders.edit_all'),
  handler(async (_req, res) => {
    const c = await prisma.company.findUnique({ where: { id: 'company' } });
    res.json({
      name: c?.legalName || c?.name || '',
      address: [c?.address, c?.city].filter((p) => p?.trim()).join(', '),
    });
  }),
);

/** An order raised with no request may be bought ahead for a quotation (2026-11-11): the request's own list. */
purchaseOrderRoutes.get(
  '/quotations',
  require_('gchain.purchase_orders.create'),
  handler(async (req, res) => {
    res.json(await buyableQuotations(String(req.query.q ?? '').trim()));
  }),
);

/** An order raised with no request may be for a sales order (2026-10-21): the issued ones, names only. */
purchaseOrderRoutes.get(
  '/sales-orders',
  require_('gchain.purchase_orders.create'),
  handler(async (req, res) => {
    res.json(await issuedSalesOrders(String(req.query.q ?? '').trim()));
  }),
);

/**
 * The approved requests with something still to order — the order page's
 * "From purchase requests…" panel, where several are ticked onto ONE order
 * (2026-11-10). Above `/:id`.
 */
purchaseOrderRoutes.get(
  '/batchable',
  require_('gchain.purchase_orders.create'),
  handler(async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    const like = { contains: q, mode: 'insensitive' as const };
    const rows = await prisma.purchaseRequest.findMany({
      where: {
        status: { in: ['APPROVED', 'PARTIALLY_ORDERED'] },
        ...(q ? { OR: [{ number: like }, { purpose: like }, { job: { number: like } }, { job: { name: like } }, { salesOrder: { number: like } }, { quotation: { number: like } }] } : {}),
      },
      include: { items: true, requestedBy: { select: { name: true } }, ...REQUEST_FOR },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json(
      rows
        .map((pr) => {
          const left = pr.items.filter((i) => num(i.quantity) - num(i.orderedQty) - num(i.pulledQty) > 0.0005);
          return {
            id: pr.id,
            number: pr.number,
            kind: pr.kind,
            purpose: pr.purpose,
            requestedBy: pr.requestedBy.name,
            neededBy: pr.neededBy,
            for: forLabelOf(pr),
            /** Requests that may share an order carry the same key (projects mix; the others share their target). */
            groupKey: pr.kind === 'DIRECT_TO_JOB' ? 'DIRECT_TO_JOB' : `${pr.kind}:${pr.salesOrderId ?? pr.quotationId ?? pr.warehouseId ?? ''}`,
            linesLeft: left.length,
            amountLeft: cents(left.reduce((t, i) => t + (num(i.quantity) - num(i.orderedQty) - num(i.pulledQty)) * num(i.estimatedCost), 0)),
          };
        })
        .filter((r) => r.linesLeft > 0),
    );
  }),
);

purchaseOrderRoutes.get(
  '/draft',
  require_('gchain.purchase_orders.create'),
  handler(async (req, res) => {
    const requestId = req.query.requestId ? String(req.query.requestId) : null;
    const canvassId = req.query.canvassId ? String(req.query.canvassId) : null;
    const supplierId = req.query.supplierId ? String(req.query.supplierId) : null;
    const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
    // ONE order from SEVERAL requests (2026-11-10): `?requestIds=a,b`.
    const requestIds = String(req.query.requestIds ?? '').split(',').map((v) => v.trim()).filter(Boolean);
    if (requestIds.length > 1) {
      const batch = await batchSource(requestIds);
      res.json({
        vatRate: company ? num(company.vatRate) : 0.12,
        kind: batch.kind,
        batch: true,
        requests: batch.requests,
        request: null,
        job: batch.job,
        salesOrder: batch.salesOrder,
        quotation: batch.quotation,
        warehouse: batch.warehouse,
        canvass: null,
        supplier: null,
        quoteRef: null,
        neededBy: batch.neededBy,
        lines: batch.lines,
      });
      return;
    }
    const source = await orderSource(requestId ?? requestIds[0] ?? null, canvassId, supplierId);
    const pr = source.pr;
    if (pr && !source.lines.length) throw badRequest('Everything on that request has already been ordered');
    res.json({
      vatRate: company ? num(company.vatRate) : 0.12,
      // A standalone draft starts as the warehouse's stock; the page may name a project or a sales order instead.
      kind: pr?.kind ?? 'STOCK_REPLENISHMENT',
      request: pr ? { id: pr.id, number: pr.number, purpose: pr.purpose, preferredSupplier: pr.preferredSupplier } : null,
      job: pr?.job ?? null,
      salesOrder: pr?.salesOrder ?? null,
      quotation: pr?.quotation ?? null,
      warehouse: pr?.warehouse ?? null,
      canvass: source.canvass,
      supplier: source.supplier,
      quoteRef: source.quoteRef,
      neededBy: pr?.neededBy ?? null,
      lines: source.lines,
    });
  }),
);

/**
 * The project's budget by budget line (`projectBudgetByLine()`), and — for an
 * order from a request — `declared`: the request's net commitment per budget
 * line, which STAYS committed when the order is issued (2026-10-22): the
 * page says so, and measures nothing against the order's prices. `released`
 * is kept, empty, for a page that still reads it.
 */
purchaseOrderRoutes.get(
  '/budget',
  requireAny(...PO_WRITERS),
  handler(async (req, res) => {
    const jobId = String(req.query.jobId ?? '');
    if (!jobId) throw badRequest('Name the project');
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, number: true, name: true } });
    if (!job) throw notFound('Project not found');
    const requestId = req.query.requestId ? String(req.query.requestId) : null;
    const declared: Record<string, number> = {};
    if (requestId) {
      const rows = await prisma.jobCostEntry.groupBy({
        by: ['costCategoryId'],
        where: { jobId, state: 'COMMITTED', sourceType: 'purchase_request', sourceId: requestId },
        _sum: { amount: true },
      });
      for (const r of rows) if (Math.abs(num(r._sum.amount)) >= 0.005) declared[r.costCategoryId] = cents(num(r._sum.amount));
    }
    res.json({ job, ...(await projectBudgetByLine(jobId)), declared, released: {}, blocked: await overBudgetIsBlocked() });
  }),
);

purchaseOrderRoutes.get(
  '/suggest',
  requireAny(...PO_WRITERS),
  handler(async (req, res) => {
    res.json(
      await lineSuggestions(currentUser(req), String(req.query.q ?? '').trim(), String(req.query.jobId ?? ''), String(req.query.salesOrderId ?? '')),
    );
  }),
);

purchaseOrderRoutes.get(
  '/suggest/fields',
  requireAny(...PO_WRITERS),
  handler(async (req, res) => {
    if (String(req.query.field ?? 'description') !== 'description') throw badRequest('Field must be description');
    res.json(await descriptionMemory(currentUser(req), memoryTerm(req.query.q), memoryTerm(req.query.name)));
  }),
);

/** "Submit for approval sends it to …" — at the order's total, in its buyer's name (the order's own, else the caller's). */
purchaseOrderRoutes.get(
  '/route',
  requireAny(...PO_WRITERS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const amount = Number(req.query.amount ?? 0);
    if (!Number.isFinite(amount) || amount < 0) throw badRequest('The amount is not a number');
    const orderId = req.query.orderId ? String(req.query.orderId) : null;
    const po = orderId ? await prisma.purchaseOrder.findUnique({ where: { id: orderId }, select: { createdById: true } }) : null;
    if (orderId && !po) throw notFound('Purchase order not found');
    // An importation (the page's Local / Importation choice) goes to the Purchasing Manager (Importation).
    const importation = String(req.query.importation ?? '') === '1';
    res.json({ route: await routeBrief('purchase_order', amount, po?.createdById ?? me.id, null, { importation }) });
  }),
);

purchaseOrderRoutes.get(
  '/:id',
  requireAny('gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const po = await loadPo(req.params.id);
    if (!po) throw notFound('Purchase order not found');
    res.json({
      ...presentPo(po, me),
      returned: po.status === 'DRAFT' ? await lastReturn(po.id) : null,
    });
  }),
);

/**
 * Raising a purchase order, optionally from an awarded canvass.
 *
 * From a canvass, the winning supplier's quoted prices become the order lines —
 * the point of canvassing in the first place.
 */
/**
 * What an order with no request is for (2026-10-23, the owner's report: a
 * standalone order was DIRECT_TO_JOB with no project, so its Incoming posted
 * the goods nowhere and nothing could be pulled out): a sales order, else a
 * project named on it, else the warehouse's stock. Every standalone order
 * is one of the three — never a project kind with no project.
 */
export function standaloneKind(salesOrderId: string | null, jobId: string | null): PurchaseKind {
  return salesOrderId ? 'SALES_ORDER' : jobId ? 'DIRECT_TO_JOB' : 'STOCK_REPLENISHMENT';
}

async function standaloneTarget(
  salesOrderId: string | null,
  jobId: string | null | undefined,
  warehouseId: string | null | undefined,
): Promise<{ jobId: string | null; warehouseId: string | null }> {
  if (salesOrderId) return { jobId: null, warehouseId: null };
  if (jobId) {
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, status: true } });
    if (!job) throw badRequest('That project does not exist');
    if (job.status === 'CANCELLED') throw badRequest('That project was cancelled');
    return { jobId: job.id, warehouseId: null };
  }
  if (warehouseId) {
    const warehouse = await prisma.warehouse.findFirst({ where: { id: warehouseId, isActive: true }, select: { id: true } });
    if (!warehouse) throw badRequest('That warehouse is not on file');
    return { jobId: null, warehouseId: warehouse.id };
  }
  return { jobId: null, warehouseId: null };
}

const poSchema = z.object({
  supplierId: z.string().min(1, 'Choose a supplier'),
  requestId: z.string().optional().nullable(),
  /** Several approved requests on ONE order (2026-11-10) — see `batchSource()`. */
  requestIds: z.array(z.string()).max(30).optional(),
  canvassId: z.string().optional().nullable(),
  deliveryDate: z.string().optional().nullable(),
  deliverTo: z.string().optional().nullable(),
  deliverAddress: z.string().max(500).optional().nullable(),
  quoteRef: z.string().max(120).optional().nullable(),
  /** An order raised with no request, for a sales order (2026-10-21). */
  salesOrderId: z.string().optional().nullable(),
  /**
   * An order raised with no request, bought AHEAD for a quotation still open
   * or won with no sales order yet (2026-11-11) — the purchase request's own
   * rule, `checkQuotationTarget`. One of sales order, quotation, project.
   */
  quotationId: z.string().optional().nullable(),
  /**
   * An order raised with no request (2026-10-23): for a PROJECT (`jobId` —
   * charged to it, a budget line per line) or for the WAREHOUSE'S STOCK
   * (`warehouseId`, which the Incoming may still name) — never "direct to
   * project" with no project, which posted nothing on receipt.
   */
  jobId: z.string().optional().nullable(),
  warehouseId: z.string().optional().nullable(),
  /**
   * An order raised with no request FOR THE OFFICE (2026-11-28, the owner's
   * call: "allow allocation for office budget if not related to project or
   * quotation or sales order"): no project, warehouse, sales order or
   * quotation — each line names its office budget line, the goods are
   * received for office use, and the office monitor reads the order itself.
   */
  office: z.boolean().optional(),
  currency: z.enum(QUOTATION_CURRENCY_CODES).optional(),
  /** Pesos per one unit of a foreign currency (2026-10-23); left out, Company Settings' rate. */
  exchangeRate: z.number().positive().max(1_000_000).optional().nullable(),
  terms: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  vatInclusive: z.boolean().default(false),
  /** SCORO's discount on the whole order (2026-10-23): a percentage, six decimals. */
  discountPct: z.number().min(0, 'A discount cannot be negative').max(100, 'A discount is at most 100%').optional(),
  /**
   * VAT on or off (2026-10-16, the owner's call: an importation order carries
   * no VAT). Off stores a 0% rate — no VAT row, the total is the subtotal; on
   * takes the company's rate. Left out, the order keeps what it has.
   */
  applyVat: z.boolean().optional(),
  /**
   * Local or importation (2026-12-02): an importation's Purchasing Manager
   * step goes to the Purchasing Manager (Importation). Apart from VAT — a
   * local supplier may sell without it. Left out, the order keeps what it has.
   */
  importation: z.boolean().optional(),
});

/** The rate an order's VAT switch stands for: the company's, or none. */
/**
 * The currency and rate a PATCH or sheet save writes (2026-10-23): a rate
 * typed is kept; a currency changed takes Settings' rate for it; PHP has none.
 */
async function orderRateChange(
  po: { currency: string; exchangeRate: Prisma.Decimal | null },
  body: { currency?: string; exchangeRate?: number | null },
): Promise<{ currency?: string; exchangeRate?: Prisma.Decimal | null }> {
  if (!body.currency && body.exchangeRate === undefined) return {};
  const currency = body.currency ?? po.currency;
  const kept = currency === po.currency && po.exchangeRate ? Number(po.exchangeRate) : null;
  const typed = body.exchangeRate === undefined ? kept : body.exchangeRate;
  return { currency, exchangeRate: await rateForOrder(currency, typed) };
}

/** A discount percentage as stored: six decimals. */
const pct6 = (p: number) => Math.round(p * 1e6) / 1e6;

async function poVat(applyVat: boolean | undefined): Promise<{ vatRate?: Prisma.Decimal; vatInclusive?: boolean }> {
  if (applyVat === undefined) return {};
  if (!applyVat) return { vatRate: D(0), vatInclusive: false };
  const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
  return { vatRate: company?.vatRate ?? D(0.12) };
}

/** One line of the order page's save — `POST /` with `lines[]` and `PUT /:id/sheet`. */
const poLineSchema = z.object({
  id: z.string().optional().nullable(),
  requestItemId: z.string().optional().nullable(),
  itemId: z.string().optional().nullable(),
  costCategoryId: z.string().optional().nullable(),
  partNumber: z.string().trim().max(120).optional().nullable(),
  name: z.string().trim().max(300).optional().nullable(),
  description: z.string().trim().max(4000).optional().nullable(),
  nature: z.enum(LINE_NATURES).optional().nullable(),
  quantity: z.number().positive('Quantity must be more than zero'),
  unit: z.string().trim().max(40).optional().nullable(),
  unitPrice: z.number().min(0, 'A unit price cannot be negative'),
  /** The landed cost of one unit in PESOS (2026-10-23); left out keeps what the line has. */
  landedUnitCost: z.number().min(0).max(1e12).optional().nullable(),
  /** An OFFICE order's line with no request behind it: the office budget line. */
  officeBudgetLineId: z.string().optional().nullable(),
});
type PoLineInput = z.infer<typeof poLineSchema>;

interface OrderLine {
  id: string | null;
  requestItemId: string | null;
  itemId: string | null;
  costCategoryId: string | null;
  partNumber: string | null;
  name: string | null;
  description: string;
  nature: LineNatureKey;
  quantity: number;
  unit: string;
  unitPrice: number;
  landedUnitCost?: number | null;
  /** An OFFICE order's line: the office budget line (its request line's). */
  officeBudgetLineId?: string | null;
  /** A batch order's line says which request, and what, it buys for. */
  requestNumber?: string;
  forLabel?: string;
}

const REQUEST_FOR = {
  job: { select: { id: true, number: true, name: true } },
  salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
  quotation: { select: { id: true, number: true, subject: true, customer: { select: { name: true } } } },
  warehouse: { select: { id: true, name: true } },
} as const;

function forLabelOf(pr: { kind: string; job: { number: string; name: string } | null; salesOrder: { number: string } | null; quotation: { number: string } | null; warehouse: { name: string } | null }) {
  return pr.kind === 'DIRECT_TO_JOB'
    ? pr.job
      ? `${pr.job.number} — ${pr.job.name}`
      : 'Project'
    : pr.kind === 'SALES_ORDER'
      ? `Sales order ${pr.salesOrder?.number ?? ''}`
      : pr.kind === 'QUOTATION'
        ? `Quotation ${pr.quotation?.number ?? ''}`
        : pr.kind === 'OFFICE'
          ? 'Office budget'
          : `Stock${pr.warehouse ? ` — ${pr.warehouse.name}` : ''}`;
}

/**
 * ONE order to one supplier for lines of SEVERAL approved requests
 * (2026-11-10, the owner's call: "if there are multiple purchase requests
 * allow to create a batch purchase order … also mixed projects, this is only
 * for one supplier"). The requests share a KIND — projects may differ, each
 * line charged to its own request's project; a sales order's, a quotation's
 * or a warehouse's requests share that one target — because the shelf the
 * goods land on and the rule that charges them follow the kind.
 */
async function batchSource(requestIds: string[]) {
  const ids = [...new Set(requestIds)];
  if (ids.length > 30) throw badRequest('At most 30 requests on one order');
  const prs = await prisma.purchaseRequest.findMany({
    where: { id: { in: ids } },
    include: { items: { orderBy: { sortOrder: 'asc' } }, requestedBy: { select: { name: true } }, ...REQUEST_FOR },
    orderBy: { number: 'asc' },
  });
  if (prs.length !== ids.length) throw notFound('A purchase request named is not on file');
  for (const pr of prs) {
    if (pr.status !== 'APPROVED' && pr.status !== 'PARTIALLY_ORDERED') throw badRequest(`${pr.number} is ${statusLabel(pr.status).toLowerCase()} — only an approved request can be ordered`);
  }
  const kind = prs[0].kind;
  if (prs.some((p) => p.kind !== kind)) {
    throw badRequest('One order takes requests of one kind — for projects, for warehouse stock, for the office budget, for one sales order or for one quotation. Raise a separate order for the others');
  }
  if (kind === 'SALES_ORDER' && prs.some((p) => p.salesOrderId !== prs[0].salesOrderId)) throw badRequest('One order buys for one sales order — these requests are for different ones');
  if (kind === 'QUOTATION' && prs.some((p) => p.quotationId !== prs[0].quotationId)) throw badRequest('One order buys for one quotation — these requests are for different ones');
  if (kind === 'STOCK_REPLENISHMENT' && prs.some((p) => p.warehouseId !== prs[0].warehouseId)) throw badRequest('One stock order is for one warehouse — these requests are for different ones');
  const oneJob = prs.every((p) => p.jobId === prs[0].jobId);
  const lines: OrderLine[] = prs.flatMap((pr) =>
    pr.items
      .map((i) => ({ ...fromRequestItem(i, num(i.estimatedCost)), requestNumber: pr.number, forLabel: forLabelOf(pr) }))
      .filter((l) => l.quantity > 0),
  );
  if (!lines.length) throw badRequest('Everything on those requests has already been ordered');
  const needed = prs.map((p) => p.neededBy).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime());
  return {
    prs,
    kind,
    lines,
    itemIds: prs.flatMap((p) => p.items.map((i) => i.id)),
    jobId: kind === 'DIRECT_TO_JOB' && oneJob ? prs[0].jobId : null,
    job: kind === 'DIRECT_TO_JOB' && oneJob ? prs[0].job : null,
    salesOrderId: kind === 'SALES_ORDER' ? prs[0].salesOrderId : null,
    salesOrder: kind === 'SALES_ORDER' ? prs[0].salesOrder : null,
    quotationId: kind === 'QUOTATION' ? prs[0].quotationId : null,
    quotation: kind === 'QUOTATION' ? prs[0].quotation : null,
    warehouseId: kind === 'STOCK_REPLENISHMENT' ? prs[0].warehouseId : null,
    warehouse: kind === 'STOCK_REPLENISHMENT' ? prs[0].warehouse : null,
    neededBy: needed[0] ?? null,
    requests: prs.map((p) => ({ id: p.id, number: p.number, purpose: p.purpose, requestedBy: p.requestedBy.name, for: forLabelOf(p) })),
  };
}

/** The request-line ids a batch order may carry: every line of the requests its lines already name. */
async function batchItemIds(orderId: string): Promise<string[]> {
  const named = await prisma.purchaseOrderItem.findMany({ where: { orderId, requestItemId: { not: null } }, select: { requestItem: { select: { requestId: true } } } });
  const requestIds = [...new Set(named.map((n) => n.requestItem?.requestId).filter((v): v is string => !!v))];
  if (!requestIds.length) return [];
  return (await prisma.purchaseRequestItem.findMany({ where: { requestId: { in: requestIds } }, select: { id: true } })).map((i) => i.id);
}

/** After an order's lines moved their requests' ordered quantities: each request named says how far it is ordered. */
async function refreshRequestsOrdered(tx: Prisma.TransactionClient, orderId: string, fallbackRequestId: string | null) {
  const named = await tx.purchaseOrderItem.findMany({ where: { orderId, requestItemId: { not: null } }, select: { requestItem: { select: { requestId: true } } } });
  const requestIds = [...new Set([fallbackRequestId, ...named.map((n) => n.requestItem?.requestId ?? null)].filter((v): v is string => !!v))];
  for (const requestId of requestIds) {
    const reqItems = await tx.purchaseRequestItem.findMany({ where: { requestId } });
    const none = reqItems.every((i) => num(i.orderedQty) + num(i.pulledQty) < 0.0005);
    const fully = reqItems.every((i) => num(i.orderedQty) + num(i.pulledQty) >= num(i.quantity) - 0.0005);
    await tx.purchaseRequest.updateMany({
      where: { id: requestId, status: { in: ['APPROVED', 'PARTIALLY_ORDERED', 'ORDERED'] } },
      data: { status: none ? 'APPROVED' : fully ? 'ORDERED' : 'PARTIALLY_ORDERED' },
    });
  }
}

/**
 * What an order raised from a request or an awarded canvass starts with: the
 * request, the canvass, the supplier the canvass decided and the lines still
 * to be ordered — at the winner's quoted prices from a canvass, at the
 * request's estimates otherwise. ONE rule for `POST /` and the page's
 * `GET /draft`, so the page shows exactly what a save would write.
 */
async function orderSource(requestId: string | null | undefined, canvassId: string | null | undefined, supplierId?: string | null) {
  if (canvassId) {
    const canvass = await prisma.canvass.findUnique({
      where: { id: canvassId },
      include: {
        request: { include: { items: { orderBy: { sortOrder: 'asc' } }, job: { select: { id: true, number: true, name: true } }, salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } }, quotation: { select: { id: true, number: true, subject: true, customer: { select: { name: true } } } }, warehouse: { select: { id: true, name: true } } } },
        suppliers: { where: { isSelected: true }, include: { quotes: true, supplier: { select: { id: true, name: true, paymentTerms: true } } } },
      },
    });
    if (!canvass) throw notFound('Canvass not found');
    if (canvass.status !== 'AWARDED') throw badRequest('Award the canvass before raising the order');
    // Several suppliers may win lines (2026-11-04): the order is one winner's.
    if (!canvass.suppliers.length) throw badRequest('That canvass has no awarded supplier');
    const winner = supplierId ? canvass.suppliers.find((s) => s.supplierId === supplierId) : canvass.suppliers.length === 1 ? canvass.suppliers[0] : null;
    if (!winner) {
      throw badRequest(
        supplierId
          ? 'That supplier won no line of the canvass'
          : `${canvass.number} was awarded to ${canvass.suppliers.length} suppliers — raise an order for each from the canvass`,
      );
    }
    // Its own lines: the quotes marked awarded (all it quoted on an award older than the line awards).
    const mine = winner.quotes.some((qq) => qq.awarded) ? winner.quotes.filter((qq) => qq.awarded) : winner.quotes;
    const priced = new Map(mine.map((qq) => [qq.requestItemId, num(qq.unitPrice)]));
    const pr = canvass.request;
    const lines: OrderLine[] = pr.items
      .filter((i) => priced.has(i.id))
      .map((i) => fromRequestItem(i, priced.get(i.id) ?? 0))
      .filter((l) => l.quantity > 0);
    return { pr, canvass: { id: canvass.id, number: canvass.number }, supplier: winner.supplier, quoteRef: winner.quoteRef ?? null, lines };
  }
  if (requestId) {
    const pr = await prisma.purchaseRequest.findUnique({
      where: { id: requestId },
      include: { items: { orderBy: { sortOrder: 'asc' } }, job: { select: { id: true, number: true, name: true } }, salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } }, quotation: { select: { id: true, number: true, subject: true, customer: { select: { name: true } } } }, warehouse: { select: { id: true, name: true } } },
    });
    if (!pr) throw notFound('Purchase request not found');
    if (pr.status !== 'APPROVED' && pr.status !== 'PARTIALLY_ORDERED') {
      throw badRequest('Only an approved request can be ordered');
    }
    const lines = pr.items.map((i) => fromRequestItem(i, num(i.estimatedCost))).filter((l) => l.quantity > 0);
    return { pr, canvass: null, supplier: null, quoteRef: null, lines };
  }
  return { pr: null, canvass: null, supplier: null, quoteRef: null as string | null, lines: [] as OrderLine[] };
}

function fromRequestItem(
  i: { id: string; itemId: string | null; costCategoryId: string | null; partNumber: string | null; name: string | null; description: string; nature: LineNatureKey; quantity: Prisma.Decimal; orderedQty: Prisma.Decimal; pulledQty: Prisma.Decimal; unit: string; officeBudgetLineId?: string | null },
  unitPrice: number,
): OrderLine {
  return {
    officeBudgetLineId: i.officeBudgetLineId ?? null,
    id: null,
    requestItemId: i.id,
    itemId: i.itemId,
    costCategoryId: i.costCategoryId,
    partNumber: i.partNumber,
    name: i.name,
    description: i.description,
    nature: i.nature,
    // What a pull-out slip took from the shelf is not bought (2026-10-14).
    quantity: num(i.quantity) - num(i.orderedQty) - num(i.pulledQty),
    unit: i.unit,
    unitPrice,
  };
}

/**
 * The order's lines as they will be written, every reference checked first:
 * a request line must be one of the order's request's, the item and the
 * budget line must exist, a line says what it is, and a direct-to-job line
 * names its budget line (else its item's) — refused naming the line.
 */
async function checkPoLines(
  kind: string,
  lines: PoLineInput[],
  existingIds: string[],
  requestItemIds: string[],
): Promise<OrderLine[]> {
  // A request line keeps the nature the request gave it.
  const requestRows = requestItemIds.length
    ? await prisma.purchaseRequestItem.findMany({ where: { id: { in: requestItemIds } }, select: { id: true, nature: true, officeBudgetLineId: true } })
    : [];
  const requestNature = new Map(requestRows.map((r) => [r.id, r.nature]));
  // An office order's line takes its request line's office line; one with no request names its own (2026-11-27).
  const requestOffice = new Map(requestRows.map((r) => [r.id, r.officeBudgetLineId]));
  const firstOffice = requestRows.find((r) => r.officeBudgetLineId)?.officeBudgetLineId ?? null;
  const ownOffice = existingIds.length
    ? new Map((await prisma.purchaseOrderItem.findMany({ where: { id: { in: existingIds } }, select: { id: true, officeBudgetLineId: true } })).map((r) => [r.id, r.officeBudgetLineId]))
    : new Map<string, string | null>();
  const officeLines = await checkOfficeLines(
    kind,
    lines.map((l) => ({
      // A line added on the order with no request takes the office line of the order's first request line.
      officeBudgetLineId: l.requestItemId && requestOffice.get(l.requestItemId) ? requestOffice.get(l.requestItemId) : l.officeBudgetLineId || firstOffice,
      label: l.name?.trim() || l.description?.trim() || 'a line',
      keep: l.requestItemId ? requestOffice.get(l.requestItemId) : l.id ? ownOffice.get(l.id) : null,
    })),
  );
  const itemIds = [...new Set(lines.map((l) => l.itemId).filter((v): v is string => !!v))];
  const categoryIds = [...new Set(lines.map((l) => l.costCategoryId).filter((v): v is string => !!v))];
  const [items, categories] = await Promise.all([
    itemIds.length ? prisma.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, costCategoryId: true } }) : [],
    categoryIds.length ? prisma.costCategory.findMany({ where: { id: { in: categoryIds } }, select: { id: true } }) : [],
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const known = new Set(categories.map((c) => c.id));
  const own = new Set(existingIds);
  const fromRequest = new Set(requestItemIds);
  return lines.map((l, index) => {
    const n = index + 1;
    if (l.id && !own.has(l.id)) throw badRequest(`Line ${n} is not on this order`);
    if (l.requestItemId && !fromRequest.has(l.requestItemId)) throw badRequest(`Line ${n} is not a line of the order's purchase request`);
    if (l.itemId && !itemById.has(l.itemId)) throw badRequest(`Line ${n}: that item is not in the item master`);
    if (l.costCategoryId && !known.has(l.costCategoryId)) throw badRequest(`Line ${n}: that budget line does not exist`);
    const name = l.name?.trim() || null;
    const description = l.description?.trim() || name;
    if (!description) throw badRequest(`Line ${n}: say what is ordered`);
    const costCategoryId = l.costCategoryId || (l.itemId ? itemById.get(l.itemId)?.costCategoryId : null) || null;
    if (kind === 'DIRECT_TO_JOB' && !costCategoryId) {
      throw badRequest(`Line ${n} (${name ?? description}): choose its budget line — it is how the committed cost finds the project budget`);
    }
    const nature = checkNature(kind, (l.requestItemId && requestNature.get(l.requestItemId)) || l.nature, l.itemId, n, name ?? description);
    return {
      id: l.id || null,
      requestItemId: l.requestItemId || null,
      itemId: l.itemId || null,
      costCategoryId,
      partNumber: l.partNumber?.trim() || null,
      name,
      description,
      nature,
      quantity: l.quantity,
      unit: l.unit?.trim() || 'pcs',
      unitPrice: l.unitPrice,
      landedUnitCost: l.landedUnitCost,
      officeBudgetLineId: officeLines[index],
    };
  });
}

/** Writes the checked lines in order: updates those with an id, creates the rest, removes what was left out. */
async function writePoLines(tx: Prisma.TransactionClient, orderId: string, lines: OrderLine[]) {
  const keep = lines.map((l) => l.id).filter((v): v is string => !!v);
  await tx.purchaseOrderItem.deleteMany({ where: { orderId, id: { notIn: keep } } });
  for (const [sortOrder, l] of lines.entries()) {
    const data = {
      requestItemId: l.requestItemId,
      itemId: l.itemId,
      costCategoryId: l.costCategoryId,
      partNumber: l.partNumber,
      name: l.name,
      description: l.description,
      nature: l.nature,
      quantity: D(l.quantity),
      unit: l.unit,
      unitPrice: D(l.unitPrice),
      amount: D(cents(l.quantity * l.unitPrice)),
      ...(l.landedUnitCost !== undefined ? { landedUnitCost: l.landedUnitCost === null || l.landedUnitCost === 0 ? null : D(l.landedUnitCost) } : {}),
      sortOrder,
      officeBudgetLineId: l.officeBudgetLineId ?? null,
    };
    if (l.id) await tx.purchaseOrderItem.update({ where: { id: l.id }, data });
    else await tx.purchaseOrderItem.create({ data: { orderId, ...data } });
  }
}

purchaseOrderRoutes.post(
  '/',
  require_('gchain.purchase_orders.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(poSchema.extend({ lines: z.array(poLineSchema).max(500).optional() }), req.body);
    const company = await prisma.company.findUnique({ where: { id: 'company' } });

    const batch = !body.canvassId && body.requestIds && new Set(body.requestIds).size > 1 ? await batchSource(body.requestIds) : null;
    const source = batch
      ? { pr: null, canvass: null, supplier: null, quoteRef: null as string | null, lines: batch.lines }
      : await orderSource(body.requestId ?? body.requestIds?.[0], body.canvassId, body.canvassId ? body.supplierId : null);
    const pr = source.pr;
    if (source.supplier && source.supplier.id !== body.supplierId) {
      throw badRequest('The order supplier does not match the awarded supplier');
    }
    if (pr && !source.lines.length) {
      throw badRequest('Everything on that request has already been ordered');
    }
    // Raised with no request, an order may still be for a sales order — then
    // it buys for that deal; from a request it takes the request's.
    if (!pr && !batch && body.salesOrderId) await checkSalesOrderTarget(body.salesOrderId);
    const salesOrderId = batch ? batch.salesOrderId : pr ? pr.salesOrderId : body.salesOrderId || null;
    // … or bought ahead for a quotation (2026-11-11) — one target, never two.
    const ownQuotationId = !pr && !batch ? body.quotationId || null : null;
    if (ownQuotationId) {
      if (salesOrderId || body.jobId) throw badRequest('An order is for a quotation, a sales order or a project — choose one');
      await checkQuotationTarget(ownQuotationId);
    }
    const quotationId = batch ? batch.quotationId : pr ? pr.quotationId : ownQuotationId;
    // … or for the office budget (2026-11-28): no other target beside it.
    const ownOffice = !pr && !batch && body.office === true;
    if (ownOffice && (salesOrderId || ownQuotationId || body.jobId || body.warehouseId)) {
      throw badRequest('An order for the office budget names no project, warehouse, sales order or quotation — choose one');
    }
    const target = batch
      ? { jobId: batch.jobId, warehouseId: batch.warehouseId }
      : pr
        ? { jobId: pr.jobId, warehouseId: pr.warehouseId }
        : ownQuotationId || ownOffice
          ? { jobId: null, warehouseId: null }
          : await standaloneTarget(salesOrderId, body.jobId, body.warehouseId);
    const kind = batch?.kind ?? pr?.kind ?? (ownQuotationId ? 'QUOTATION' : ownOffice ? 'OFFICE' : standaloneKind(salesOrderId, target.jobId));
    if (ownOffice && !body.lines?.length) throw badRequest('An order for the office budget needs its lines — each names the office budget line it is charged to');
    // The page sends the lines as it shows them; a caller that sends none
    // gets the source's lines, as before. Every line is checked before the
    // number is issued.
    const lines = body.lines
      ? await checkPoLines(kind, body.lines, [], batch ? batch.itemIds : pr ? pr.items.map((i) => i.id) : [])
      : source.lines;
    if ((pr || batch) && !lines.length) throw badRequest('An order from a request needs at least one of its lines');
    if (batch && lines.some((l) => !l.requestItemId)) throw badRequest('Every line of an order raised from several requests is one of their lines');

    const po = await prisma.$transaction(async (tx) => {
      const number = await nextNumber('purchase_order', tx);
      const created = await tx.purchaseOrder.create({
        data: {
          number,
          kind,
          supplierId: body.supplierId,
          requestId: pr?.id ?? null,
          batch: !!batch,
          jobId: target.jobId,
          salesOrderId,
          quotationId,
          warehouseId: target.warehouseId,
          createdById: me.id,
          // Set here rather than left to the column's now(), which the
          // database takes in UTC — yesterday's date until 08:00 Manila.
          orderDate: manilaDate(new Date()),
          deliveryDate: asDate(body.deliveryDate),
          deliverTo: body.deliverTo || null,
          deliverAddress: body.deliverAddress || null,
          // The awarded supplier's quotation no. unless the buyer typed one.
          quoteRef: (body.quoteRef ?? source.quoteRef) || null,
          ...(await (async () => {
            const currency = body.currency ?? (await companyCurrency());
            return { currency, exchangeRate: await rateForOrder(currency, body.exchangeRate, tx) };
          })()),
          terms: body.terms || null,
          notes: body.notes || null,
          vatRate: body.applyVat === false ? D(0) : (company?.vatRate ?? D(0.12)),
          vatInclusive: body.applyVat === false ? false : body.vatInclusive,
          importation: body.importation ?? null,
          discountPct: D(pct6(body.discountPct ?? 0)),
        },
      });
      await writePoLines(tx, created.id, lines);
      const totals = await recalcPo(created.id, tx);
      await audit(
        {
          entityType: 'purchase_order',
          entityId: created.id,
          action: 'CREATED',
          summary: `Raised ${created.number}${batch ? ` from ${batch.prs.map((p) => p.number).join(', ')}` : pr ? ` from ${pr.number}` : ''}${body.lines ? ` (${lines.length} line${lines.length === 1 ? '' : 's'})` : ''}`,
        },
        req,
        tx,
      );
      return totals ?? created;
    });

    // The request's files go with it to the order (2026-11-23, the owner's
    // call: "PR attachment till purchase order, same") — copies, captioned,
    // after the commit; a failed copy never fails the order.
    const fromRequests = batch ? batch.prs : pr ? [pr] : [];
    for (const r of fromRequests) {
      await copyAttachments({ entityType: 'purchase_request', entityId: r.id }, { entityType: 'purchase_order', entityId: po.id }, `From purchase request ${r.number}`, me.id).catch((err) =>
        console.error('[procurement] request files not copied', err),
      );
    }

    res.status(201).json({ ...po, total: num(po.total), subtotal: num(po.subtotal), discountPct: num(po.discountPct), discountAmount: num(po.discountAmount) });
  }),
);

const poItemSchema = z.object({
  itemId: z.string().optional().nullable(),
  costCategoryId: z.string().optional().nullable(),
  description: z.string().trim().min(1),
  quantity: z.number().positive(),
  unit: z.string().trim().min(1).default('pcs'),
  unitPrice: z.number().min(0),
});

async function poForEdit(req: Parameters<typeof currentUser>[0], id: string) {
  const me = currentUser(req);
  const po = await prisma.purchaseOrder.findUnique({ where: { id } });
  if (!po) throw notFound('Purchase order not found');
  if (po.status !== 'DRAFT') {
    throw badRequest(`${po.number} is ${po.status.toLowerCase().replace(/_/g, ' ')} and cannot be changed`);
  }
  if (!mayEditPo(me, po)) throw forbidden('This order belongs to someone else');
  return { po, me };
}

/** The request's rule, held on the order too: a direct-to-job line must find its budget line. */
function requireCategory(kind: string, costCategoryId: string | null | undefined) {
  if (kind === 'DIRECT_TO_JOB' && !costCategoryId) {
    throw badRequest('A direct-to-job line needs a cost category — it is how the cost finds its budget line');
  }
}

const PO_EDIT = ['gchain.purchase_orders.edit_all', 'gchain.purchase_orders.edit_own'] as const;

purchaseOrderRoutes.post(
  '/:id/items',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const { po, me } = await poForEdit(req, req.params.id);
    const body = parseBody(poItemSchema, req.body);
    requireCategory(po.kind, body.costCategoryId);
    const count = await prisma.purchaseOrderItem.count({ where: { orderId: req.params.id } });

    await prisma.purchaseOrderItem.create({
      data: {
        orderId: req.params.id,
        itemId: body.itemId || null,
        costCategoryId: body.costCategoryId || null,
        description: body.description,
        quantity: D(body.quantity),
        unit: body.unit,
        unitPrice: D(body.unitPrice),
        amount: D(cents(body.quantity * body.unitPrice)),
        sortOrder: count,
      },
    });
    await recalcPo(req.params.id);
    await audit(
      {
        entityType: 'purchase_order',
        entityId: po.id,
        action: 'UPDATED',
        summary: `Added a line to ${po.number}: ${body.description}`,
      },
      req,
    );
    res.status(201).json(presentPo((await loadPo(req.params.id))!, me));
  }),
);

purchaseOrderRoutes.patch(
  '/:id/items/:itemId',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const { po, me } = await poForEdit(req, req.params.id);
    const body = parseBody(poItemSchema.partial(), req.body);
    if (body.costCategoryId !== undefined) requireCategory(po.kind, body.costCategoryId);
    const existing = await prisma.purchaseOrderItem.findFirst({
      where: { id: req.params.itemId, orderId: req.params.id },
    });
    if (!existing) throw notFound('Line not found');

    const quantity = body.quantity ?? num(existing.quantity);
    const unitPrice = body.unitPrice ?? num(existing.unitPrice);

    await prisma.purchaseOrderItem.update({
      where: { id: existing.id },
      data: {
        ...(body.itemId !== undefined ? { itemId: body.itemId || null } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.unit !== undefined ? { unit: body.unit } : {}),
        ...(body.costCategoryId !== undefined ? { costCategoryId: body.costCategoryId || null } : {}),
        quantity: D(quantity),
        unitPrice: D(unitPrice),
        amount: D(cents(quantity * unitPrice)),
      },
    });
    await recalcPo(req.params.id);
    await audit(
      {
        entityType: 'purchase_order',
        entityId: po.id,
        action: 'UPDATED',
        summary: `Modified a line on ${po.number}: ${body.description ?? existing.description}`,
      },
      req,
    );
    res.json(presentPo((await loadPo(req.params.id))!, me));
  }),
);

purchaseOrderRoutes.delete(
  '/:id/items/:itemId',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const { po, me } = await poForEdit(req, req.params.id);
    const existing = await prisma.purchaseOrderItem.findFirst({
      where: { id: req.params.itemId, orderId: req.params.id },
    });
    if (!existing) throw notFound('Line not found');
    await prisma.purchaseOrderItem.delete({ where: { id: existing.id } });
    await recalcPo(req.params.id);
    await audit(
      {
        entityType: 'purchase_order',
        entityId: po.id,
        action: 'UPDATED',
        summary: `Removed a line from ${po.number}: ${existing.description}`,
      },
      req,
    );
    res.json(presentPo((await loadPo(req.params.id))!, me));
  }),
);

purchaseOrderRoutes.patch(
  '/:id',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const { po, me } = await poForEdit(req, req.params.id);
    const body = parseBody(poSchema.partial().omit({ requestId: true, canvassId: true }), req.body);

    // The canvass decided the supplier; swapping it on the draft would issue an
    // order at one supplier's quoted prices to another.
    if (body.supplierId !== undefined && body.supplierId !== po.supplierId) {
      const loaded = await loadPo(po.id);
      const canvass = loaded ? awardedCanvass(loaded) : null;
      if (canvass) {
        throw badRequest(`The supplier was awarded on ${canvass.number} and cannot be changed on the order`);
      }
    }

    await prisma.purchaseOrder.update({
      where: { id: req.params.id },
      data: {
        ...(body.supplierId !== undefined ? { supplierId: body.supplierId } : {}),
        ...(body.deliveryDate !== undefined ? { deliveryDate: asDate(body.deliveryDate) } : {}),
        ...(body.deliverTo !== undefined ? { deliverTo: body.deliverTo || null } : {}),
        ...(body.deliverAddress !== undefined ? { deliverAddress: body.deliverAddress || null } : {}),
        ...(body.quoteRef !== undefined ? { quoteRef: body.quoteRef || null } : {}),
        ...(await orderRateChange(po, body)),
        ...(body.terms !== undefined ? { terms: body.terms || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.vatInclusive !== undefined ? { vatInclusive: body.vatInclusive } : {}),
        ...(body.discountPct !== undefined ? { discountPct: D(pct6(body.discountPct)) } : {}),
        ...(await poVat(body.applyVat)),
        ...(body.importation !== undefined ? { importation: body.importation } : {}),
      },
    });
    await recalcPo(req.params.id);
    await audit(
      {
        entityType: 'purchase_order',
        entityId: po.id,
        action: 'UPDATED',
        summary: `Modified ${po.number}`,
      },
      req,
    );
    res.json(presentPo((await loadPo(req.params.id))!, me));
  }),
);

/**
 * The landed cost in PESOS (2026-10-23, the owner's call: "the purchase order
 * list is USD but the currency reads PHP — I want the real value in PHP, the
 * landed cost … Inventory unit cost should be the landed cost in PHP"). On
 * any order not cancelled, issued or received included, its buyer or Edit
 * All sets each line's landed unit cost (null clears it) and may put the
 * order's currency and rate right — prices stay as the supplier quoted them.
 * Goods already received at the old figure are restated through
 * `restateReceiptLine()` in the same transaction (a cost typed on the
 * Incoming report stays). A project's budget is not moved: it is charged the
 * request's declared value. One audit row.
 */
purchaseOrderRoutes.put(
  '/:id/landed',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(
      z.object({
        currency: z.enum(QUOTATION_CURRENCY_CODES).optional(),
        exchangeRate: z.number().positive().max(1e6).optional().nullable(),
        lines: z.array(z.object({ id: z.string(), landedUnitCost: z.number().min(0).max(1e12).nullable() })).max(500).default([]),
        reason: z.string().trim().max(2000).optional().nullable(),
      }),
      req.body,
    );
    const po = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id }, include: { items: { select: { id: true, landedUnitCost: true } } } });
    if (!po) throw notFound('Purchase order not found');
    if (!mayEditPo(me, po)) throw forbidden('This order is someone else’s');
    if (po.status === 'CANCELLED') throw badRequest(`${po.number} was cancelled`);
    const lineIds = new Set(po.items.map((i) => i.id));
    for (const l of body.lines) if (!lineIds.has(l.id)) throw badRequest('One of the lines is not on this order');
    const rate = await orderRateChange(po, body);
    if (rate.currency && rate.currency !== po.currency && po.status !== 'DRAFT' && po.status !== 'PENDING_APPROVAL' && !body.reason?.trim()) {
      throw badRequest(`Say why ${po.number}'s currency changes after it was issued`);
    }
    const changes: string[] = [];
    if (rate.currency !== undefined && rate.currency !== po.currency) changes.push(`currency ${po.currency} → ${rate.currency}`);
    if (rate.exchangeRate !== undefined && Number(rate.exchangeRate ?? 0) !== Number(po.exchangeRate ?? 0)) {
      changes.push(`rate ${po.exchangeRate ?? '—'} → ${rate.exchangeRate ?? '—'}`);
    }
    const before = new Map(po.items.map((i) => [i.id, i.landedUnitCost === null ? null : Number(i.landedUnitCost)]));
    const landed = body.lines.filter((l) => (l.landedUnitCost || null) !== before.get(l.id));
    if (landed.length) changes.push(`landed cost on ${landed.length} line${landed.length === 1 ? '' : 's'}`);
    let restated = 0;
    await prisma.$transaction(async (tx) => {
      if (rate.currency !== undefined) await tx.purchaseOrder.update({ where: { id: po.id }, data: rate });
      for (const l of landed) {
        await tx.purchaseOrderItem.update({ where: { id: l.id }, data: { landedUnitCost: l.landedUnitCost ? D(l.landedUnitCost) : null } });
      }
      if (!changes.length) return;
      // Goods received at the old figure follow the new one.
      const received = await tx.receivingItem.findMany({
        where: { costTyped: false, receiving: { status: 'RECEIVED' }, orderItem: { orderId: po.id } },
        select: RESTATE_SELECT,
      });
      for (const line of received) {
        const cost = receiptUnitCost(line.orderItem!.order, line.orderItem!);
        if (cost.unitCost === null || Math.abs(cost.unitCost - Number(line.unitCost)) < 0.005) continue;
        const ok = await restateReceiptLine(tx, line, cost.unitCost, {
          summary: `${line.receiving.number}: restated from ${Number(line.unitCost).toFixed(2)} to ${cost.unitCost.toFixed(2)} (PHP) — ${basisWords(cost)} on ${po.number}`,
          after: { basis: cost.basis, rate: cost.rate },
          actorId: me.id,
        });
        if (!ok) throw badRequest(`A report on ${po.number} changed a moment ago — reload and try again`);
        restated++;
      }
      await recalcPo(po.id, tx);
    });
    if (changes.length) {
      await audit(
        {
          entityType: 'purchase_order',
          entityId: po.id,
          action: 'UPDATED',
          summary: `${po.number}: ${changes.join(', ')}${restated ? ` — ${restated} received line${restated === 1 ? '' : 's'} restated in pesos` : ''}${body.reason?.trim() ? ` — ${body.reason.trim()}` : ''}`,
          after: { lines: landed, currency: rate.currency, exchangeRate: rate.exchangeRate === undefined ? undefined : Number(rate.exchangeRate ?? 0) || null, restated },
        },
        req,
      );
    }
    res.json({ ...presentPo((await loadPo(po.id))!, me), restated });
  }),
);

/**
 * The order page's save: header and lines in one transaction (the
 * requisition's `PUT /:id/sheet`). Claimed on DRAFT and on the `version` the
 * page read. The supplier an awarded canvass decided cannot be swapped; a
 * line's request line must be one of the order's request's.
 */
purchaseOrderRoutes.put(
  '/:id/sheet',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const { po, me } = await poForEdit(req, req.params.id);
    const body = parseBody(
      poSchema.omit({ requestId: true, canvassId: true }).extend({
        lines: z.array(poLineSchema).max(500),
        version: z.string().optional().nullable(),
      }),
      req.body,
    );
    const loaded = (await loadPo(po.id))!;
    if (body.supplierId !== po.supplierId) {
      const canvass = awardedCanvass(loaded);
      if (canvass) throw badRequest(`The supplier was awarded on ${canvass.number} and cannot be changed on the order`);
      const supplier = await prisma.supplier.findUnique({ where: { id: body.supplierId }, select: { id: true } });
      if (!supplier) throw badRequest('That supplier does not exist');
    }
    const requestItemIds = po.batch
      ? await batchItemIds(po.id)
      : po.requestId
        ? (await prisma.purchaseRequestItem.findMany({ where: { requestId: po.requestId }, select: { id: true } })).map((i) => i.id)
        : [];
    // A standalone draft may still change what it is for (2026-10-23): the
    // sales order stays as made; a project, a warehouse or neither re-decides
    // the kind, and the lines are checked under it.
    let retarget: { kind: PurchaseKind; jobId: string | null; warehouseId: string | null } | null = null;
    if (!po.requestId && !po.batch && !po.salesOrderId && !po.quotationId && body.office === true) {
      // … or the office budget (2026-11-28): no project and no warehouse.
      if (body.jobId || body.warehouseId) throw badRequest('An order for the office budget names no project or warehouse — choose one');
      retarget = { kind: 'OFFICE', jobId: null, warehouseId: null };
    } else if (!po.requestId && !po.batch && !po.salesOrderId && !po.quotationId && (body.jobId !== undefined || body.warehouseId !== undefined)) {
      const target = await standaloneTarget(null, body.jobId ?? null, body.warehouseId ?? null);
      retarget = { kind: standaloneKind(null, target.jobId), ...target };
    }
    const lines = await checkPoLines(retarget?.kind ?? po.kind, body.lines, loaded.items.map((i) => i.id), requestItemIds);
    const version = body.version ? new Date(body.version) : null;
    if (version && Number.isNaN(version.getTime())) throw badRequest('The version is not a date');

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id: po.id, status: 'DRAFT', ...(version ? { updatedAt: version } : {}) },
        data: {
          supplierId: body.supplierId,
          deliveryDate: asDate(body.deliveryDate),
          deliverTo: body.deliverTo || null,
          deliverAddress: body.deliverAddress || null,
          ...(body.quoteRef !== undefined ? { quoteRef: body.quoteRef || null } : {}),
          ...(await orderRateChange(po, body)),
          ...(retarget ?? {}),
          terms: body.terms || null,
          notes: body.notes || null,
          vatInclusive: body.vatInclusive,
          ...(body.discountPct !== undefined ? { discountPct: D(pct6(body.discountPct)) } : {}),
          ...(await poVat(body.applyVat)),
          ...(body.importation !== undefined ? { importation: body.importation } : {}),
        },
      });
      if (!claimed.count) throw badRequest(`${po.number} changed a moment ago — reload it and make the change again`);
      await writePoLines(tx, po.id, lines);
      const totals = await recalcPo(po.id, tx);
      await audit(
        {
          entityType: 'purchase_order',
          entityId: po.id,
          action: 'UPDATED',
          summary: `Modified ${po.number}: ${lines.length} line${lines.length === 1 ? '' : 's'}, ${formatMoney(num(totals?.total))} in all`,
        },
        req,
        tx,
      );
    });
    res.json(presentPo((await loadPo(po.id))!, me));
  }),
);

purchaseOrderRoutes.post(
  '/:id/submit',
  require_('gchain.purchase_orders.create'),
  handler(async (req, res) => {
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: { items: true, supplier: true, job: true, salesOrder: { select: { number: true } } },
    });
    if (!po) throw notFound('Purchase order not found');
    if (po.status !== 'DRAFT') throw badRequest('This order has already been submitted');
    if (!po.items.length) throw badRequest('Add at least one line before submitting');
    // A foreign order is valued, routed and received in pesos (2026-10-23):
    // without a rate it cannot be, so it is not sent.
    const totalPesos = orderInPesos(po, num(po.total));
    if (totalPesos === null) throw badRequest(noRateMessage(po));

    // Claimed on DRAFT, so two presses cannot both submit it.
    const claimed = await prisma.purchaseOrder.updateMany({
      where: { id: po.id, status: 'DRAFT' },
      data: { status: 'PENDING_APPROVAL' },
    });
    if (!claimed.count) throw badRequest('This order has already been submitted');

    try {
      await submitForApproval({
        documentType: 'purchase_order',
        documentId: po.id,
        documentNumber: po.number,
        subject: `${po.supplier.name}${po.job ? ` — ${po.job.number}` : po.salesOrder ? ` — ${po.salesOrder.number}` : po.kind === 'OFFICE' ? ' — Office budget' : ''}`,
        amount: totalPesos,
        link: `/g-chain/purchase-orders/${po.id}`,
        // An importation goes to the Purchasing Manager (Importation), the
        // owner's chart of 2026-10-17 — the order says so, never its VAT alone.
        importation: isImportationOrder(po),
        // Filed in the BUYER's name whoever presses Submit, as a purchase
        // request is in its requester's: the self-approval rule then keeps
        // the person who raised the order off its route, and the route the
        // paper prints for a draft is the route it takes.
        requesterId: po.createdById,
      });
    } catch (err) {
      // Refused (no workflow, nobody to approve, already open): back to a
      // draft, never PENDING with no approval behind it.
      await prisma.purchaseOrder.updateMany({
        where: { id: po.id, status: 'PENDING_APPROVAL' },
        data: { status: 'DRAFT' },
      });
      throw err;
    }

    await audit(
      { entityType: 'purchase_order', entityId: po.id, action: 'SUBMITTED', summary: `${po.number} sent for approval` },
      req,
    );
    res.json({ ok: true, status: 'PENDING_APPROVAL' });
  }),
);

/**
 * Pulling an order back from its approver to change it (2026-10-16, the
 * owner's call), the purchase request's rule: the buyer (or edit_all) claims
 * PENDING_APPROVAL → DRAFT and the open request is withdrawn through the
 * engine in the same transaction, telling the approvers. A decision that
 * landed first wins — the claim rolls back and the route says so. The same
 * order, the same number, comes back to change and send again.
 */
purchaseOrderRoutes.post(
  '/:id/withdraw',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const po = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id } });
    if (!po) throw notFound('Purchase order not found');
    if (!mayEditPo(me, po)) throw forbidden('This order belongs to someone else');
    if (po.status !== 'PENDING_APPROVAL') throw badRequest('This order is not with the approver — nothing to pull back');
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseOrder.updateMany({ where: { id: po.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      if (!claimed.count) throw badRequest('It was decided a moment ago — reload to see where it stands');
      const withdrawn = await cancelOpenRequest('purchase_order', po.id, tx, `pulled back to draft by ${me.name}`, me.id);
      if (!withdrawn.length) {
        const last = await tx.approvalRequest.findFirst({
          where: { documentType: 'purchase_order', documentId: po.id },
          orderBy: { createdAt: 'desc' },
          select: { status: true, actions: { where: { action: 'RETURNED' }, select: { id: true }, take: 1 } },
        });
        if (last && (last.status === 'APPROVED' || last.status === 'REJECTED' || last.actions.length)) {
          throw badRequest('It was decided a moment ago — reload to see where it stands');
        }
      }
    });
    await audit({ entityType: 'purchase_order', entityId: po.id, action: 'UPDATED', summary: `Pulled ${po.number} back to draft` }, req);
    res.json({ ok: true, status: 'DRAFT' });
  }),
);

/**
 * An approved order is placed — and, from a request, MOVES NO BUDGET.
 *
 * Since 2026-10-22 (the owner's call: "the declared value in the purchase
 * request should be the one to subtract in budget monitoring — the purchaser
 * or importer is the one who manually inputs the price") the request's
 * commitment at its DECLARED estimate is what Budget Monitoring counts until
 * the goods arrive; the order's typed price never replaces it. Before, the
 * issue released the request's estimate and committed the order's price. An
 * order raised with NO request behind it still commits its own figure —
 * nothing else declared that money.
 *
 * Claimed on PENDING_APPROVAL with a conditional update, so a decision that
 * finds the order no longer waiting (already issued by a repeated settle, or
 * back in draft) commits nothing twice and the trail says so. A rejection
 * returns it to DRAFT for the buyer to change. Exported for the test.
 */
export async function settlePurchaseOrder(documentId: string, outcome: ApprovalOutcome) {
  const po = await prisma.purchaseOrder.findUnique({ where: { id: documentId } });
  if (!po) return;

  if (outcome !== 'APPROVED') {
    const claimed = await prisma.purchaseOrder.updateMany({
      where: { id: po.id, status: 'PENDING_APPROVAL' },
      data: { status: 'DRAFT' },
    });
    if (!claimed.count) {
      const now = await prisma.purchaseOrder.findUnique({ where: { id: po.id }, select: { status: true } });
      await notApplied('purchase_order', po.id, po.number, now?.status ?? po.status, outcome);
    }
    return;
  }

  const applied = await prisma.$transaction(async (tx) => {
    const claimed = await tx.purchaseOrder.updateMany({
      where: { id: po.id, status: 'PENDING_APPROVAL' },
      data: { status: 'ISSUED', approvedAt: new Date(), issuedAt: new Date() },
    });
    if (!claimed.count) return false;

    const items = await tx.purchaseOrderItem.findMany({ where: { orderId: po.id } });

    // Mark the ordered quantities back on the request.
    for (const line of items) {
      if (!line.requestItemId) continue;
      const reqItem = await tx.purchaseRequestItem.findUnique({ where: { id: line.requestItemId } });
      if (!reqItem) continue;
      await tx.purchaseRequestItem.update({
        where: { id: line.requestItemId },
        data: { orderedQty: D(num(reqItem.orderedQty) + num(line.quantity)) },
      });
    }

    // Every request the order's lines name says how far it is ordered — one
    // for an ordinary order, several for a batch (2026-11-10).
    await refreshRequestsOrdered(tx, po.id, po.requestId);

    if (po.kind !== 'DIRECT_TO_JOB' || !po.jobId) return true;

    // From a request: its declared value stays committed; the order's price
    // is the supplier's business and touches no budget line.
    if (po.requestId || po.batch) return true;

    // Committed in PESOS (2026-10-23): a foreign order's lines at its rate.
    const byCategory = new Map<string, number>();
    for (const line of items) {
      if (!line.costCategoryId) continue;
      byCategory.set(
        line.costCategoryId,
        (byCategory.get(line.costCategoryId) ?? 0) + (orderInPesos(po, num(line.amount) * discountFactor(po)) ?? num(line.amount) * discountFactor(po)),
      );
    }
    for (const [costCategoryId, amount] of byCategory) {
      await postJobCost(tx, {
        jobId: po.jobId,
        costCategoryId,
        state: 'COMMITTED',
        amount,
        sourceType: 'purchase_order',
        sourceId: po.id,
        sourceNumber: po.number,
        description: 'Order issued',
        createdById: po.createdById,
      });
    }
    return true;
  });

  if (!applied) {
    const now = await prisma.purchaseOrder.findUnique({ where: { id: po.id }, select: { status: true } });
    await notApplied('purchase_order', po.id, po.number, now?.status ?? po.status, outcome);
    return;
  }

  await audit({
    entityType: 'purchase_order',
    entityId: po.id,
    action: 'APPROVED',
    summary: `${po.number} issued${
      po.kind === 'DIRECT_TO_JOB' && po.jobId
        ? po.requestId
          ? ' — the request’s declared value stays committed'
          : ' — budget committed at order price'
        : ''
    }`,
  });
}

onApprovalSettled('purchase_order', async (request, outcome) => {
  await settlePurchaseOrder(request.documentId, outcome);
});

/**
 * Pulled back after approval (2026-10-16): ISSUED → DRAFT, everything the
 * issue did undone in reverse — the request's ordered quantities and status
 * put back and, for an order that committed its own figure (one with no
 * request, or one issued before 2026-10-22), that commitment reversed and
 * the request's restored by exactly what the issue released. Refused once
 * goods are received against it or a supplier bill names it, and — where
 * its issue released the request's commitment — while a later order on the
 * same request still stands (restoring it then would count that order twice).
 */
onApprovalReopened('purchase_order', {
  may: async (actor, id) => {
    const po = await prisma.purchaseOrder.findUnique({ where: { id }, select: { status: true, createdById: true } });
    return !!po && mayEditPo(actor, po);
  },
  reopen: async ({ documentId, tx, actor, reason }) => {
    const po = await tx.purchaseOrder.findUnique({
      where: { id: documentId },
      include: {
        items: true,
        receivings: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
        bills: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
      },
    });
    if (!po) throw notFound('Purchase order not found');
    if (po.receivings.length) {
      throw badRequest(`Goods are received against ${po.number} on ${po.receivings.map((r) => r.number).join(', ')} — pull that back or cancel it first`);
    }
    if (po.items.some((i) => num(i.receivedQty) > 0)) throw badRequest(`Goods were received against ${po.number} — it cannot be pulled back`);
    if (po.bills.length) throw badRequest(`Supplier bill ${po.bills.map((b) => b.number).join(', ')} is matched to ${po.number} — cancel it first`);
    if (po.status !== 'ISSUED') throw badRequest(`${po.number} is ${statusLabel(po.status).toLowerCase()} — only an issued order is pulled back`);

    const claimed = await tx.purchaseOrder.updateMany({
      where: { id: po.id, status: 'ISSUED' },
      data: { status: 'DRAFT', approvedAt: null, issuedAt: null },
    });
    if (!claimed.count) throw badRequest(`${po.number} changed a moment ago — reload to see where it stands`);

    const supersededWords = `Superseded by order ${po.number}`;
    if (po.kind === 'DIRECT_TO_JOB' && po.jobId && po.requestId) {
      const released = await tx.jobCostEntry.aggregate({
        where: { sourceType: 'purchase_request', sourceId: po.requestId, description: { in: [supersededWords, supersededWords + ' — pulled back'] } },
        _sum: { amount: true },
      });
      if (released._sum.amount && !released._sum.amount.isZero()) {
        const others = await tx.purchaseOrder.findMany({
          where: { requestId: po.requestId, id: { not: po.id }, status: { in: ['PENDING_APPROVAL', 'ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'] } },
          select: { number: true },
        });
        if (others.length) {
          throw badRequest(`${others.map((o) => o.number).join(', ')} was ordered on the same request after ${po.number} — pull that back first`);
        }
      }
    }

    for (const line of po.items) {
      if (!line.requestItemId) continue;
      const reqItem = await tx.purchaseRequestItem.findUnique({ where: { id: line.requestItemId } });
      if (!reqItem) continue;
      await tx.purchaseRequestItem.update({
        where: { id: reqItem.id },
        data: { orderedQty: D(Math.max(0, Math.round((num(reqItem.orderedQty) - num(line.quantity)) * 1000) / 1000)) },
      });
    }
    await refreshRequestsOrdered(tx, po.id, po.requestId);

    if (po.kind === 'DIRECT_TO_JOB' && po.jobId) {
      const why = `${po.number} pulled back to draft by ${actor.name}: ${reason}`;
      await reverseJobCost(tx, { sourceType: 'purchase_order', sourceId: po.id, states: ['COMMITTED'], reason: why, sourceNumber: po.number, createdById: actor.id });
      if (po.requestId) {
        await reverseJobCost(tx, { sourceType: 'purchase_request', sourceId: po.requestId, states: ['COMMITTED'], description: supersededWords, reason: why, createdById: actor.id });
      }
    }
  },
});

/**
 * Cancels a draft or pending order (2026-10-19, the owner's call: "allow
 * deleting a cancelled purchase order" — and nothing could cancel one): its
 * buyer or edit_all, the reason kept. A pending one's approval request is
 * withdrawn in the same transaction, refused if a decision landed first.
 * Neither state has committed, ordered or received anything, so nothing is
 * released. An issued order is pulled back to draft first, which undoes what
 * issuing did, then cancelled.
 */
purchaseOrderRoutes.post(
  '/:id/cancel',
  requireAny(...PO_EDIT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why it is cancelled').max(2000) }), req.body);
    const po = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id } });
    if (!po) throw notFound('Purchase order not found');
    if (!mayEditPo(me, po)) throw forbidden('This order belongs to someone else');
    if (po.status === 'CANCELLED') throw badRequest('This order is already cancelled');
    if (po.status !== 'DRAFT' && po.status !== 'PENDING_APPROVAL') {
      throw badRequest(`${po.number} is ${statusLabel(po.status).toLowerCase()} — pull it back to draft first, then cancel it`);
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id: po.id, status: po.status },
        data: { status: 'CANCELLED', cancelReason: body.reason },
      });
      if (!claimed.count) throw badRequest('It changed a moment ago — reload to see where it stands');
      if (po.status === 'PENDING_APPROVAL') {
        const withdrawn = await cancelOpenRequest('purchase_order', po.id, tx, `cancelled by ${me.name}: ${body.reason}`, me.id);
        if (!withdrawn.length) {
          const last = await tx.approvalRequest.findFirst({
            where: { documentType: 'purchase_order', documentId: po.id },
            orderBy: { createdAt: 'desc' },
            select: { status: true },
          });
          if (last && (last.status === 'APPROVED' || last.status === 'REJECTED')) {
            throw badRequest('It was decided a moment ago — reload to see where it stands');
          }
        }
      }
    });
    await audit({ entityType: 'purchase_order', entityId: po.id, action: 'CANCELLED', summary: `${po.number} cancelled — ${body.reason}` }, req);
    res.json({ ok: true, status: 'CANCELLED' });
  }),
);

/**
 * Deletes a draft or a CANCELLED order (2026-10-19): the delete right, and
 * its buyer or edit_all; never one with a live incoming report (draft,
 * pending or received) or a live supplier bill. Its lines cascade; its
 * CANCELLED incoming reports — which posted nothing — go with it in the
 * same transaction, each audited; the files go after the commit.
 */
purchaseOrderRoutes.delete(
  '/:id',
  require_('gchain.purchase_orders.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: {
        receivings: { select: { id: true, number: true, status: true } },
        bills: { where: { status: { not: 'CANCELLED' } }, select: { number: true } },
      },
    });
    if (!po) throw notFound('Purchase order not found');
    assertMayDelete(me, po.createdById, po.number);
    const liveReports = po.receivings.filter((r) => r.status !== 'CANCELLED');
    if (liveReports.length) {
      throw badRequest(`Incoming report ${liveReports.map((r) => r.number).join(', ')} stands on ${po.number} — cancel it first`);
    }
    const goneReports = po.receivings;
    if (po.bills.length) throw badRequest(`Supplier bill ${po.bills.map((b) => b.number).join(', ')} is matched to ${po.number} — cancel it first`);
    if (po.status !== 'DRAFT' && po.status !== 'CANCELLED') throw badRequest('Only a draft or a cancelled order can be deleted — cancel it first');

    await deleteOrRefuse(po.number, () =>
      prisma.$transaction(async (tx) => {
        if (goneReports.length) await tx.receiving.deleteMany({ where: { id: { in: goneReports.map((r) => r.id) }, status: 'CANCELLED' } });
        await tx.purchaseOrder.delete({ where: { id: po.id } });
      }),
    );
    await deleteAttachmentsOf('purchase_order', [po.id]);
    if (goneReports.length) {
      await deleteAttachmentsOf('receiving', goneReports.map((r) => r.id));
      for (const r of goneReports) {
        await audit({ entityType: 'receiving', entityId: r.id, action: 'DELETED', summary: `Deleted cancelled ${r.number} with ${po.number}` }, req);
      }
    }
    await audit(
      { entityType: 'purchase_order', entityId: po.id, action: 'DELETED', summary: `Deleted ${po.status === 'CANCELLED' ? 'cancelled ' : ''}${po.number}` },
      req,
    );
    res.json({ ok: true });
  }),
);

// ── PDFs ─────────────────────────────────────────────────────────────────────

purchaseOrderRoutes.get(
  '/:id/pdf',
  requireAny('gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own'),
  handler(async (req, res) => {
    const po = await loadPo(req.params.id);
    if (!po) throw notFound('Purchase order not found');

    const view = presentPo(po);
    const currency = await companyCurrency();
    // The stored rate as stored — 12.5% prints 12.5%, never a rounded 13%.
    const rate = ratePct(po.vatRate);

    // Whom the supplier's side is reached through (2026-10-14, the owner's
    // call): the supplier's primary contact, else its first, else the
    // supplier's own telephone and email.
    const contact = await prisma.supplierContact.findFirst({
      where: { supplierId: po.supplierId },
      orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
      select: { name: true, position: true, phone: true, mobile: true, email: true },
    });
    const tel = contact?.mobile ?? contact?.phone ?? po.supplier.phone;
    const mail = contact?.email ?? po.supplier.email;

    // The owner's layout of 2026-10-14 (docs/mockups/purchase-order-
    // layout.pptx): Supplier and Delivery and terms side by side, each an
    // address block with no labels. No "For" (internal), no supplier TIN,
    // no purchase request or status.
    const company = await prisma.company.findUnique({ where: { id: 'company' } });
    const buyer = await prisma.user.findUnique({ where: { id: po.createdById }, select: { position: true, email: true } });
    const stripName = (text: string, names: (string | null | undefined)[]) => {
      let out = text;
      for (const n of names) if (n && out.toLowerCase().startsWith(n.toLowerCase())) out = out.slice(n.length).replace(/^[\s,\n-]+/, '');
      return out.trim();
    };
    const place = (...parts: (string | null | undefined)[]) => parts.filter((p) => p?.trim()).join(', ');
    const supplierLines = [
      po.supplier.name,
      place(po.supplier.address, po.supplier.city),
      tel ?? '',
      po.supplier.email ?? '',
      contact ? [contact.name, contact.position].filter(Boolean).join(', ') : '',
      contact?.email && contact.email !== po.supplier.email ? contact.email : '',
    ].filter((l) => l.trim());
    const deliveryLines = [
      company?.legalName || company?.name || '',
      // Deliver to without the company's own name typed in front of it again.
      stripName(po.deliverTo?.trim() ?? '', [company?.legalName, company?.name]) || place(company?.address, company?.city) || po.warehouse?.name || '',
      company?.phone ?? '',
      company?.email ?? '',
      // Whom the supplier asks for at delivery: the buyer who prepared it.
      [po.createdBy.name, buyer?.position?.toUpperCase()].filter(Boolean).join(', '),
      buyer?.email ?? '',
    ].filter((l) => l.trim());
    const sections: PdfSection[] = [
      {
        kind: 'blocks',
        titleSize: 11,
        blocks: [
          { title: 'Supplier', lines: supplierLines },
          { title: 'Ship to', lines: deliveryLines },
        ],
      },
      {
        kind: 'table',
        // No widths: each column from its content, the description taking what is left (rule 6).
        head: ['No.', 'Part No.', 'Description', 'Qty', 'Unit', `Unit price (${po.currency})`, `Amount (${po.currency})`],
        align: ['right', 'left', 'left', 'right', 'left', 'right', 'right'],
        rows: view.items.map((i, n) => [
          String(n + 1),
          i.partNumber ?? '',
          // The bold name over its description, or the description alone on a line typed before the order page.
          i.name && i.description !== i.name ? { title: i.name, body: i.description } : (i.name ?? i.description),
          formatQuantity(i.quantity),
          i.unit,
          formatAmount(i.unitPrice),
          formatAmount(i.amount),
        ]),
      },
      // The quotation's money block: on an inclusive order the subtotal
      // already carries the VAT, and the line says so.
      {
        kind: 'totals',
        rows: [
          { label: 'Subtotal', value: formatAmount(view.subtotal) },
          ...(num(po.discountPct) > 0
            ? [
                { label: `Less: discount (${num(po.discountPct).toLocaleString('en-PH', { maximumFractionDigits: 6 })}%)`, value: formatAmount(num(po.discountAmount)) },
                { label: 'Sum after discount', value: formatAmount(cents(view.subtotal - num(po.discountAmount))) },
              ]
            : []),
          num(po.vatRate) === 0
            ? { label: 'VAT — not applied', value: formatAmount(0) }
            : { label: po.vatInclusive ? `VAT included (${rate})` : `VAT (${rate})`, value: formatAmount(view.vatAmount) },
          { label: `Total (${po.currency})`, value: formatAmount(view.total), bold: true },
        ],
      },
    ];

    if (po.notes) sections.push({ kind: 'text', title: 'Notes', body: po.notes });
    // The standard terms for what the order buys: goods, services or both (2026-10-21).
    sections.push(...(await termsSections(po.items.map((i) => i.nature))));

    // Prepared by the buyer, with how to reach them (read for the paper
    // only — the order's JSON carries no mobile), then every step of the
    // route through the engine's one mapping (rule 6) — the project manager
    // and finance, who signed and when, "Pending" until they do. A draft
    // prints the route submitting it would take, in the buyer's name as the
    // submit files it (a rejection returns the order to draft, so it reads
    // as one; a pulled-back order's old signatures sign nothing now). A
    // cancelled order prints only the steps that did sign — no approval is
    // coming. One open "Approved by" only while an approval may still come
    // and no workflow covers orders at all. Receiving is its own document,
    // so no slot waits for it here.
    const slots = await approvalSlots(
      'purchase_order',
      po.id,
      po.status === 'DRAFT' ? { amount: view.total, requesterId: po.createdById, importation: isImportationOrder(po) } : undefined,
    );
    const signatories: Signatory[] = [
      // A Purchasing Manager's own order: step 1 signed at submit, one timestamp.
      { role: 'Prepared by', name: po.createdBy.name, ...(await contactOf(po.createdById)), at: preparedAt(slots) ?? po.createdAt },
      // Each signer under their highest role, once (2026-10-21): the CEO
      // signing an importation as its Purchasing Manager prints as the CEO,
      // and a step he co-signs with it is not printed again. The preparer's
      // own signed steps stay beside their Prepared by (2026-10-13).
      ...(slots.length ? slotSignatories(withoutCoSignedRepeats(await byHighestRole(slots))) : po.status === 'CANCELLED' ? [] : [{ role: 'Approved by' }]),
    ];

    const bare = await renderDocument({
      title: 'Purchase Order',
      documentNumber: po.number,
      date: po.orderDate,
      // The P.O. date under the number, and DETAILS the supplier's
      // quotation it answers and when it is due (2026-10-14, the owner's call).
      numberNote: `Date: ${formatDate(po.orderDate)}`,
      titleBold: true,
      detailsTitle: 'Order details',
      detailsTitleSize: 11,
      details: [
        [
          ['Quotation reference', po.quoteRef ?? '—'],
          ['Delivery date', po.deliveryDate ? formatDate(po.deliveryDate) : '—'],
        ],
        [
          ['Payment Terms', po.terms ?? po.supplier.paymentTerms ?? '—'],
          ['Currency', po.currency],
        ],
      ],
      sections,
      signatories,
      signoffNote: 'The name, date and time are considered a digital signature of approval.',
      // The status line went with the owner's layout; a draft still never
      // leaves the building looking like an order.
      footerNote: po.status === 'DRAFT' || po.status === 'PENDING_APPROVAL' ? 'DRAFT — NOT YET ISSUED.' : po.status === 'CANCELLED' ? 'CANCELLED.' : undefined,
    });

    // The paper goes to the supplier, so it prints bare; `?attachments=1`
    // puts the order's files (their quotation, a drawing) behind it.
    const files = req.query.attachments === '1' ? await attachedFiles('purchase_order', po.id) : [];
    const { pdf, listed } = await withAttachments(bare, files, { title: 'Purchase Order', number: po.number, reference: po.supplier.name });

    await audit(
      {
        entityType: 'purchase_order',
        entityId: po.id,
        action: 'EXPORTED',
        summary: `Printed ${po.number}${listed ? ` with ${listed} attachment${listed === 1 ? '' : 's'}` : ''}`,
      },
      req,
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Purchase Order', number: po.number, author: po.createdBy.name, date: po.orderDate })));
    res.send(pdf);
  }),
);

purchaseRequestRoutes.get(
  '/:id/pdf',
  requireAny('gchain.purchase_requests.view_all', 'gchain.purchase_requests.view_own'),
  handler(async (req, res) => {
    const pr = await loadPr(req.params.id);
    if (!pr) throw notFound('Purchase request not found');

    // Reads straight off the loaded record — the presented shape widens its
    // item type and loses the fields the table needs.
    const currency = await companyCurrency();
    const estimatedTotal = cents(pr.items.reduce((s, i) => s + num(i.estimatedAmount), 0));

    // Requested by the requester, then every step of the route (a request of
    // ₱50,000 or more takes three), who signed it and when — "Pending" until
    // they do. A draft prints the route submitting would take, every step
    // open: pulled back, its last request keeps the steps that had signed,
    // and those are nobody's signature now. A rejected or cancelled request
    // prints only the steps that signed before it closed — nobody signs the
    // rest — and no open "Approved by", which is only for a request an
    // approval may still come to with no workflow covering it.
    const closed = pr.status === 'REJECTED' || pr.status === 'CANCELLED';
    const slots = await approvalSlots(
      'purchase_request',
      pr.id,
      pr.status === 'DRAFT'
        ? { amount: estimatedTotal, requesterId: pr.requestedById, jobId: pr.jobId, optionId: (await stockRequestRoute(pr.kind, pr.items.map((i) => i.itemId))).optionId }
        : undefined,
    );
    const signatories: Signatory[] = [
      { role: 'Requested by', name: pr.requestedBy.name, ...(await contactOf(pr.requestedById)), at: preparedAt(slots) ?? pr.createdAt },
      ...(slots.length ? slotSignatories(slots) : closed ? [] : [{ role: 'Approved by' }]),
    ];

    const pdf = await renderDocument({
      title: 'Purchase Request',
      documentNumber: pr.number,
      date: pr.createdAt,
      reference: pr.purpose,
      sections: [
        {
          kind: 'fields',
          columns: 3,
          fields: [
            { label: 'Type', value: purchaseKindLabel(pr.kind) },
            pr.kind === 'SALES_ORDER'
              ? { label: 'Sales order', value: pr.salesOrder ? `${pr.salesOrder.number} — ${pr.salesOrder.customer.name}` : '—' }
              : { label: 'Project', value: pr.job ? `${pr.job.number} — ${pr.job.name}` : '—' },
            { label: 'Warehouse', value: pr.warehouse?.name ?? '—' },
            { label: 'Requested by', value: pr.requestedBy.name },
            { label: 'Needed by', value: pr.neededBy ? formatDate(pr.neededBy) : '—' },
            { label: 'Status', value: statusLabel(pr.status) },
            ...(pr.preferredSupplier ? [{ label: 'Preferred supplier', value: pr.preferredSupplier }] : []),
          ],
        },
        {
          kind: 'table',
          title: 'Items requested',
          head: ['No.', 'Budget line', 'Part No.', 'Item', 'Qty', 'Unit', `Est. cost (${currency})`, `Est. amount (${currency})`],
          align: ['right', 'left', 'left', 'left', 'right', 'left', 'right', 'right'],
          rows: pr.items.map((i, n) => [
            String(n + 1),
            i.costCategory?.name ?? '—',
            i.partNumber ?? '',
            // The bold name over its description (the costing's cell), or
            // the description alone on a line typed before the page editor.
            i.name && i.description !== i.name ? { title: i.name, body: i.description } : (i.name ?? i.description),
            formatQuantity(num(i.quantity)),
            i.unit,
            formatAmount(num(i.estimatedCost)),
            formatAmount(num(i.estimatedAmount)),
          ]),
        },
        { kind: 'totals', rows: [{ label: 'Estimated total', value: formatMoney(estimatedTotal, currency), bold: true }] },
        ...(pr.notes ? [{ kind: 'text' as const, title: 'Notes', body: pr.notes }] : []),
      ],
      signatories,
    });

    // The supplier quotations, specifications and drawings filed on it go
    // behind the request (2026-10-20, the owner's call); `?attachments=0` bare.
    const files = req.query.attachments === '0' ? [] : await attachedFiles('purchase_request', pr.id);
    const { pdf: withFiles, listed } = await withAttachments(pdf, files, { title: 'Purchase Request', number: pr.number, reference: pr.purpose ?? undefined });

    await audit(
      {
        entityType: 'purchase_request',
        entityId: pr.id,
        action: 'EXPORTED',
        summary: `Printed ${pr.number}${listed ? ` with ${listed} attachment${listed === 1 ? '' : 's'}` : ''}`,
      },
      req,
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Purchase Request', number: pr.number, author: pr.requestedBy.name, date: pr.createdAt })));
    res.send(withFiles);
  }),
);

/**
 * Files on a purchase request (2026-10-20, the owner's call: "Purchase Request
 * can add attachment") — the supplier's quotation, a specification, a
 * drawing. Read as the request is read (its register's rights, or whoever may
 * decide its open request); written while it is a draft or waits for approval
 * by whoever may change it — what the approvers decide on is what it carries.
 */
registerAttachmentGuard(
  'purchase_request',
  async (user, id) => {
    const pr = await prisma.purchaseRequest.findUnique({ where: { id }, select: { requestedById: true } });
    if (!pr) return false;
    if (can(user, 'gchain.purchase_requests.view_all') || can(user, 'gops.purchase_requests.view_all')) return true;
    if (pr.requestedById === user.id) return true;
    if (can(user, 'gchain.purchase_requests.view_own') || can(user, 'gops.purchase_requests.view_own')) return true;
    return mayDecide(user.id, 'purchase_request', [id]);
  },
  {
    write: async (user, id) => {
      const pr = await prisma.purchaseRequest.findUnique({ where: { id }, select: { status: true, requestedById: true } });
      return !!pr && (pr.status === 'DRAFT' || pr.status === 'PENDING_APPROVAL') && mayEditPr(user, pr);
    },
  },
);

/**
 * A purchase order's files (the supplier's quotation, a drawing, a signed
 * copy): read by whoever reads the order — its register's View keys, its
 * buyer, or whoever may decide its open request; written by whoever may
 * change it, while it is not cancelled.
 */
registerAttachmentGuard(
  'purchase_order',
  async (user, id) => {
    const po = await prisma.purchaseOrder.findUnique({ where: { id }, select: { createdById: true } });
    if (!po) return false;
    if (can(user, 'gchain.purchase_orders.view_all') || po.createdById === user.id) return true;
    if (can(user, 'gchain.purchase_orders.view_own')) return true;
    return mayDecide(user.id, 'purchase_order', [id]);
  },
  {
    write: async (user, id) => {
      const po = await prisma.purchaseOrder.findUnique({ where: { id }, select: { status: true, createdById: true } });
      return !!po && po.status !== 'CANCELLED' && mayEditPo(user, po);
    },
  },
);

// ── Global search ────────────────────────────────────────────────────────────
// Ctrl+K finds a procurement document by its number — "PO-2026-0142" is the
// example the palette itself promises. Numbers and names only; each hit links
// to the record, never to the list.

registerSearch({
  kind: 'purchase_request',
  label: 'Purchase requests',
  permission: ['gchain.purchase_requests.view_all', 'gchain.purchase_requests.view_own'],
  // The list's own rule (procurement.ts, GET /): own-scope sees what it raised.
  ownWhere: (user) => ({ requestedById: user.id }),
  async search(term, _user, limit, own) {
    const rows = await prisma.purchaseRequest.findMany({
      where: {
        ...(own ?? {}),
        OR: [
          { number: { contains: term, mode: 'insensitive' } },
          { purpose: { contains: term, mode: 'insensitive' } },
          { job: { number: { contains: term, mode: 'insensitive' } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, number: true, purpose: true, status: true, job: { select: { number: true } } },
    });
    return rows.map((r) => ({
      kind: 'purchase_request',
      id: r.id,
      title: `${r.number} — ${r.purpose}`,
      subtitle: [r.job?.number, r.status.toLowerCase().replace(/_/g, ' ')].filter(Boolean).join(' · '),
      link: `/g-chain/purchase-requests/${r.id}`,
    }));
  },
});

registerSearch({
  kind: 'canvass',
  label: 'Canvass',
  permission: ['gchain.canvass.view_all', 'gchain.canvass.view_own'],
  ownWhere: (user) => ({ createdById: user.id }),
  async search(term, _user, limit, own) {
    const rows = await prisma.canvass.findMany({
      where: {
        ...(own ?? {}),
        OR: [
          { number: { contains: term, mode: 'insensitive' } },
          { request: { number: { contains: term, mode: 'insensitive' } } },
          { request: { purpose: { contains: term, mode: 'insensitive' } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, number: true, status: true, request: { select: { number: true, purpose: true } } },
    });
    return rows.map((r) => ({
      kind: 'canvass',
      id: r.id,
      title: `${r.number} — ${r.request.purpose}`,
      subtitle: `${r.request.number} · ${r.status.toLowerCase()}`,
      link: `/g-chain/canvass/${r.id}`,
    }));
  },
});

registerSearch({
  kind: 'purchase_order',
  label: 'Purchase orders',
  permission: ['gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own'],
  ownWhere: (user) => ({ createdById: user.id }),
  async search(term, _user, limit, own) {
    const rows = await prisma.purchaseOrder.findMany({
      where: {
        ...(own ?? {}),
        OR: [
          { number: { contains: term, mode: 'insensitive' } },
          { supplier: { name: { contains: term, mode: 'insensitive' } } },
          { job: { number: { contains: term, mode: 'insensitive' } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        number: true,
        status: true,
        supplier: { select: { name: true } },
        job: { select: { number: true } },
      },
    });
    return rows.map((r) => ({
      kind: 'purchase_order',
      id: r.id,
      title: `${r.number} — ${r.supplier.name}`,
      subtitle: [r.job?.number ?? 'Stock', r.status.toLowerCase().replace(/_/g, ' ')].join(' · '),
      link: `/g-chain/purchase-orders/${r.id}`,
    }));
  },
});
