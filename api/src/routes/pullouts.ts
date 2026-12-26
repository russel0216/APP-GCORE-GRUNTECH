import { Router } from 'express';
import { z } from 'zod';
import { Prisma, PulloutKind, PulloutPurpose, PulloutStatus } from '@prisma/client';
import { prisma } from '../prisma';
import { handler, parseBody, listQuery, listResult, orderBy, notFound, badRequest, forbidden, idsFilter, deleteOrRefuse, type ListQuery, assertMayDelete, mayDeleteDocument } from '../http/kit';
import { authenticate, require_, requireAny, requireAnyOrDecider, currentUser } from '../auth/middleware';
import { can, type ResolvedUser } from '../permissions/resolve';
import { audit } from '../shared/audit';
import { registerSearch } from '../shared/search';
import { availableOf } from '../shared/chain';
import { nextNumber } from '../shared/numbering';
import { notify } from '../shared/notifications';
import {
  contactOf,
  submitForApproval,
  onApprovalSettled,
  cancelOpenRequest,
  pickWorkflow,
  routeBrief,
  approvalSlots,
  slotSignatories,
  preparedAt,
  mayDecide,
  onApprovalReopened,
  type ApprovalOutcome,
} from '../shared/approvals';
import { registerAttachmentGuard, deleteAttachmentsOf } from '../shared/attachments';
import { attachedFiles, withAttachments } from '../shared/pdfAttachments';
import { renderDocument, formatMoney, formatDate, formatShortDate, statusLabel, type PdfSection, type Signatory } from '../shared/pdf';
import { manilaDate } from '../shared/day';
import { LIST_CAP, listReference, recordNamed, choice, sendListPdf } from '../shared/listPaper';
import { issueProjectStock, projectHoldings, receiveProjectStock } from '../shared/projectStock';
import { issueOrderStock, orderHoldings, receiveOrderStock } from '../shared/orderStock';
import { issueStock, postJobCost, releaseCommitment, returnIssuedStock, reverseJobCost } from '../shared/inventory';
import { contentDisposition, paperFileName } from '../shared/paperName';
import { projectBudgetByLine } from '../shared/projectBudget';

/**
 * Pull-out slips (2026-10-14, the owner's call: "Pull-out Slip — approved
 * Sales Order, or from Purchase Request"; "if no project was created, the
 * sales order is enough"). Stock leaves a warehouse against the document
 * that asked for it:
 *
 * - an ISSUED sales order — the customer's delivery. A sales order line names
 *   a product, not an item, so the warehouse picks the item (the form offers
 *   the one whose part number or code matches). When the order's quotation
 *   built a project, that project is charged as a stock issue charges it;
 *   otherwise the order is the whole reference and no job bears a cost.
 * - an APPROVED direct-to-project purchase request — the project takes from
 *   the shelf what it asked to buy. The request line's quantity pulled
 *   (`pulledQty`) is no longer offered to a purchase order, the request's
 *   commitment for it is released at its estimate, and the project is
 *   charged INCURRED + CONSUMED at the warehouse's average, the stock
 *   issue's rule.
 *
 * - no source document at all (2026-10-15, the owner's call: "yes" — a
 *   supplier return, testing, a repair): the reason is kept, the lines are
 *   whatever the warehouse holds, and no project is charged.
 *
 * It is the INTERNAL release slip (the owner's call: "Pull-out Slip — internal,
 * allowing the warehouse to release the item; no customer involved"): what it
 * is for, who asked for it (sales or the project — their manager approves),
 * the references written on it, the authorized person or courier and their
 * vehicle, where it goes and when it is expected back, each line's serial and
 * condition, and on paper the gate clearance for the guard.
 *
 * DRAFT → PENDING_APPROVAL → PULLED_OUT, or CANCELLED with a reason. The route
 * is the REQUESTER's "Reports to" (else a Warehouse Supervisor) — the
 * preparer's when nobody else asked; with it switched off "Pull out" posts at
 * once, the Outgoing rule.
 */
export const pulloutRoutes = Router();
pulloutRoutes.use(authenticate);

const DOC = 'pullout_slip';
const VIEW = 'gchain.pullout_slips.view_all';
/** Anyone may raise a pull-out (2026-10-18): View Own reads the slips one prepared or asked for. */
const VIEW_OWN = 'gchain.pullout_slips.view_own';
const EDIT_OWN = 'gchain.pullout_slips.edit_own';
const EDIT_ALL = 'gchain.pullout_slips.edit_all';

/** A View Own holder's slips: the ones they prepared or asked for. */
const ownSlips = (me: ResolvedUser): Prisma.PulloutSlipWhereInput =>
  can(me, VIEW) ? {} : { OR: [{ preparedById: me.id }, { requestedById: me.id }] };
const SORTS = ['number', 'pulloutDate', 'createdAt'];

const D = (v: number | string | null | undefined) => (v === null || v === undefined ? new Prisma.Decimal(0) : new Prisma.Decimal(v));
const num = (v: Prisma.Decimal | number | null | undefined) => (v == null ? 0 : Number(v));
const cents = (n: number) => Math.round(n * 100) / 100;
const today = () => manilaDate(new Date());
const qty = (v: number) => new Intl.NumberFormat('en-PH', { maximumFractionDigits: 3 }).format(v);

/** A request whose lines may be pulled: approved, direct to a project, not yet wholly ordered. */
const PULLABLE_PR = ['APPROVED', 'PARTIALLY_ORDERED'] as const;

/** What a pull-out is for, as the slip prints it (the owner's "purpose / transaction type"). */
export const PULLOUT_PURPOSES: Record<PulloutPurpose, string> = {
  SALES_ORDER: 'Sales order fulfilment',
  PROJECT_USE: 'Project / site use',
  SITE_INSTALLATION: 'Site installation',
  TESTING_AUDIT: 'Testing / audit',
  REPAIR_SERVICE: 'Repair / service',
  WARRANTY_CLAIM: 'Warranty claim',
  SUPPLIER_RETURN: 'Supplier return',
  OTHER: 'Other',
};
/**
 * The purposes a slip with no source document may carry — a sales order has
 * its document. Project / site use is among them since 2026-10-22 (the
 * owner's report: the warehouse could not pull out what it had received on
 * a STOCK order for a project, which no request names): such a slip names
 * the project it charges.
 */
const OTHER_PURPOSES: PulloutPurpose[] = ['PROJECT_USE', 'SITE_INSTALLATION', 'TESTING_AUDIT', 'REPAIR_SERVICE', 'WARRANTY_CLAIM', 'SUPPLIER_RETURN', 'OTHER'];
/** A slip's purpose: its own, else what its kind means (a slip from before the purposes). */
export const purposeOf = (slip: { purpose: PulloutPurpose | null; kind: PulloutKind }): PulloutPurpose =>
  slip.purpose ??
  (slip.kind === 'SALES_ORDER' ? 'SALES_ORDER' : slip.kind === 'PURCHASE_REQUEST' || slip.kind === 'PROJECT_STOCK' ? 'PROJECT_USE' : 'OTHER');

// ── The source document ──────────────────────────────────────────────────────

export interface SourceLine {
  id: string;
  title: string;
  description: string;
  partNumber: string | null;
  unit: string;
  quantity: number;
  /** Still to pull: the line less what is out on, or waiting on, other slips (and, for a request, what was ordered). */
  left: number;
  /** The item the line names (a request line), or the one whose part number or code matches (a sales order line). */
  itemId: string | null;
  /** The budget line a project is charged under (a request line's own). */
  costCategoryId: string | null;
  estimatedCost: number;
  /** A service line (testing, commissioning) — nothing on a shelf; the form leaves it unticked (2026-11-25). */
  service: boolean;
  /** The parts the same product left as last time — each part's quantity for one unit of the line (2026-11-25). */
  parts: { itemId: string; perUnit: number }[] | null;
}

interface Source {
  kind: PulloutKind;
  salesOrderId: string | null;
  requestId: string | null;
  number: string;
  /** "SO-… · ACME Hospital" / "GT-PR-… · GT-PRJ-…". */
  label: string;
  jobId: string | null;
  job: { id: string; number: string; name: string } | null;
  customerName: string | null;
  /** Who asked for it: the sales order's author, the request's requester — the slip's "Requested by" to start with. */
  owner: { id: string; name: string } | null;
  /** The references the source carries: the customer's PO and the DR on a sales order. */
  poReference: string | null;
  drReference: string | null;
  lines: SourceLine[];
}

/** A slip with no source document: nothing to answer, no project. */
const NO_SOURCE: Source = {
  kind: 'OTHER',
  salesOrderId: null,
  requestId: null,
  number: '',
  label: 'No source document',
  jobId: null,
  job: null,
  customerName: null,
  owner: null,
  poReference: null,
  drReference: null,
  lines: [],
};

/** A slip with no source document whose company stock is charged to a project (2026-10-22). */
const chargedTo = (job: { id: string; number: string; name: string }): Source => ({
  ...NO_SOURCE,
  jobId: job.id,
  job: { id: job.id, number: job.number, name: job.name },
  label: `No source document — charged to ${job.number}`,
});

/**
 * What each source line already gave: the quantities on other slips that are
 * waiting for approval or went out (a draft holds nothing — it is checked
 * again at submit and at posting).
 */
async function pulledBySource(lineIds: string[], exceptSlipId?: string, statuses: PulloutStatus[] = ['PENDING_APPROVAL', 'PULLED_OUT']) {
  const out = new Map<string, number>();
  if (!lineIds.length) return out;
  const rows = await prisma.pulloutItem.findMany({
    where: { sourceLineId: { in: lineIds }, slip: { status: { in: statuses }, ...(exceptSlipId ? { id: { not: exceptSlipId } } : {}) } },
    select: { sourceLineId: true, quantity: true, sourceQty: true },
  });
  // A row covers its `sourceQty` of the line where it says one (a part of a lot), else its quantity.
  for (const r of rows) out.set(r.sourceLineId!, (out.get(r.sourceLineId!) ?? 0) + num(r.sourceQty ?? r.quantity));
  return out;
}

/** The quotation groups whose lines are services — nothing on a shelf to pull out (2026-11-25). */
const SERVICE_GROUPS = new Set(['gruntech services', 'other services']);
const squash = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
export const isServiceGroup = (group: string | null) => !!group && SERVICE_GROUPS.has(squash(group));

/**
 * The parts each sales order line left as the last time the same product went
 * out (2026-11-25): the newest slip, waiting or out, that answered a line of
 * another order with the same part number (else the same title) and said how
 * much of it it covered — each part's quantity per unit of the line. A
 * suggestion only; the form shows it and the person changes it.
 */
async function lastParts(lines: { id: string; partNumber: string | null; title: string | null }[]) {
  const out = new Map<string, { itemId: string; perUnit: number }[]>();
  const keyOf = (l: { partNumber: string | null; title: string | null }) =>
    l.partNumber?.trim() ? `p:${squash(l.partNumber)}` : l.title?.trim() ? `t:${squash(l.title)}` : '';
  const wanted = new Map<string, string[]>();
  for (const l of lines) {
    const k = keyOf(l);
    if (k) wanted.set(k, [...(wanted.get(k) ?? []), l.id]);
  }
  if (!wanted.size) return out;
  const parts = [...new Set(lines.map((l) => l.partNumber?.trim()).filter((p): p is string => !!p))];
  const titles = [...new Set(lines.filter((l) => !l.partNumber?.trim()).map((l) => l.title?.trim()).filter((t): t is string => !!t))];
  const others = await prisma.salesOrderLine.findMany({
    where: {
      id: { notIn: lines.map((l) => l.id) },
      OR: [
        ...(parts.length ? [{ partNumber: { in: parts, mode: 'insensitive' as const } }] : []),
        ...(titles.length ? [{ title: { in: titles, mode: 'insensitive' as const } }] : []),
      ],
    },
    select: { id: true, partNumber: true, title: true },
  });
  if (!others.length) return out;
  const keyById = new Map(others.map((o) => [o.id, keyOf(o)]));
  const rows = await prisma.pulloutItem.findMany({
    where: { sourceLineId: { in: others.map((o) => o.id) }, sourceQty: { not: null }, slip: { status: { in: ['PENDING_APPROVAL', 'PULLED_OUT'] } } },
    select: { slipId: true, sourceLineId: true, itemId: true, quantity: true, sourceQty: true },
    orderBy: [{ slip: { createdAt: 'desc' } }, { sortOrder: 'asc' }],
  });
  const done = new Set<string>();
  for (const r of rows) {
    const k = keyById.get(r.sourceLineId!)!;
    if (done.has(k)) continue;
    const group = rows.filter((x) => x.slipId === r.slipId && x.sourceLineId === r.sourceLineId);
    const covers = group.reduce((sum, x) => sum + num(x.sourceQty), 0);
    if (!(covers > 0)) continue;
    done.add(k);
    const found = group.map((x) => ({ itemId: x.itemId, perUnit: Math.round((num(x.quantity) / covers) * 1000) / 1000 }));
    for (const id of wanted.get(k) ?? []) out.set(id, found);
  }
  return out;
}

/** The source a slip pulls against, with what is left on each line. Refuses one that cannot be pulled against. */
async function loadSource(kind: PulloutKind, id: string, exceptSlipId?: string): Promise<Source> {
  if (kind === 'OTHER') return NO_SOURCE;
  if (kind === 'PROJECT_STOCK') {
    // A project's own stock (2026-10-18): the project is the source; its lines
    // are whatever it holds at the warehouse, checked in checkSheet.
    const job = await prisma.job.findUnique({
      where: { id },
      select: {
        id: true,
        number: true,
        name: true,
        status: true,
        customer: { select: { name: true } },
        projectManager: { select: { id: true, name: true } },
      },
    });
    if (!job) throw badRequest('That project does not exist');
    if (job.status === 'CANCELLED') throw badRequest(`${job.number} was cancelled`);
    return {
      kind,
      salesOrderId: null,
      requestId: null,
      number: job.number,
      label: `${job.number} · ${job.name} — project stock`,
      jobId: job.id,
      job: { id: job.id, number: job.number, name: job.name },
      customerName: job.customer?.name ?? null,
      owner: job.projectManager,
      poReference: null,
      drReference: null,
      lines: [],
    };
  }
  if (kind === 'SALES_ORDER') {
    const so = await prisma.salesOrder.findUnique({
      where: { id },
      include: {
        customer: { select: { name: true } },
        owner: { select: { id: true, name: true } },
        lines: { where: { isHeading: false }, orderBy: { sortOrder: 'asc' } },
      },
    });
    if (!so) throw notFound('Sales order not found');
    if (so.status !== 'ISSUED') throw badRequest(`${so.number} is ${statusLabel(so.status).toLowerCase()} — stock is pulled out against an issued sales order`);
    // The project built from the order's quotation, when there is one.
    const job = await prisma.job.findFirst({
      where: { quotationRevision: { quotationId: so.quotationId }, status: { not: 'CANCELLED' } },
      select: { id: true, number: true, name: true },
      orderBy: { createdAt: 'asc' },
    });
    const parts = [...new Set(so.lines.map((l) => l.partNumber?.trim()).filter((p): p is string => !!p))];
    const matches = parts.length
      ? await prisma.item.findMany({
          where: { isActive: true, OR: [{ partNumber: { in: parts, mode: 'insensitive' } }, { code: { in: parts, mode: 'insensitive' } }] },
          select: { id: true, partNumber: true, code: true },
        })
      : [];
    const itemFor = (part: string | null) => {
      const p = part?.trim().toLowerCase();
      if (!p) return null;
      return matches.find((m) => m.partNumber?.toLowerCase() === p)?.id ?? matches.find((m) => m.code.toLowerCase() === p)?.id ?? null;
    };
    const pulled = await pulledBySource(so.lines.map((l) => l.id), exceptSlipId);
    const suggested = await lastParts(so.lines);
    return {
      kind,
      salesOrderId: so.id,
      requestId: null,
      number: so.number,
      label: `${so.number} · ${so.customer.name}`,
      jobId: job?.id ?? null,
      job,
      customerName: so.customer.name,
      owner: so.owner,
      poReference: so.poNumber,
      drReference: so.drNumber,
      lines: so.lines.map((l) => ({
        id: l.id,
        title: l.title || l.description || 'Line',
        description: l.title && l.description !== l.title ? l.description : '',
        partNumber: l.partNumber,
        unit: l.unit,
        quantity: num(l.quantity),
        left: Math.max(0, cents(num(l.quantity) - (pulled.get(l.id) ?? 0))),
        itemId: itemFor(l.partNumber),
        costCategoryId: null,
        estimatedCost: 0,
        service: isServiceGroup(l.group),
        parts: suggested.get(l.id) ?? null,
      })),
    };
  }
  const pr = await prisma.purchaseRequest.findUnique({
    where: { id },
    include: {
      items: { orderBy: { sortOrder: 'asc' } },
      job: { select: { id: true, number: true, name: true } },
      requestedBy: { select: { id: true, name: true } },
    },
  });
  if (!pr) throw notFound('Purchase request not found');
  if (pr.kind !== 'DIRECT_TO_JOB' || !pr.job) throw badRequest(`${pr.number} buys for warehouse stock — only a project's request is pulled from the shelf`);
  if (!(PULLABLE_PR as readonly string[]).includes(pr.status)) {
    throw badRequest(`${pr.number} is ${statusLabel(pr.status).toLowerCase()} — stock is pulled out against an approved request`);
  }
  // A request line's pulled-out quantity is on the line (`pulledQty`); only
  // what waits for approval is counted from the slips.
  const pending = await pulledBySource(pr.items.map((i) => i.id), exceptSlipId, ['PENDING_APPROVAL']);
  return {
    kind,
    salesOrderId: null,
    requestId: pr.id,
    number: pr.number,
    label: `${pr.number} · ${pr.job.number}`,
    jobId: pr.job.id,
    job: pr.job,
    customerName: null,
    owner: pr.requestedBy,
    poReference: null,
    drReference: null,
    lines: pr.items.map((i) => ({
      id: i.id,
      title: i.name || i.description,
      description: i.name && i.description !== i.name ? i.description : '',
      partNumber: i.partNumber,
      unit: i.unit,
      quantity: num(i.quantity),
      left: Math.max(0, cents(num(i.quantity) - num(i.orderedQty) - num(i.pulledQty) - (pending.get(i.id) ?? 0))),
      itemId: i.itemId,
      costCategoryId: i.costCategoryId,
      estimatedCost: num(i.estimatedCost),
      service: i.nature === 'SERVICE',
      parts: null,
    })),
  };
}

// ── The sheet ────────────────────────────────────────────────────────────────

const lineSchema = z.object({
  /** The source line it answers — none on a slip with no source document. */
  sourceLineId: z.string().optional().nullable(),
  itemId: z.string().min(1, 'Which item?'),
  quantity: z.number().positive(),
  /** On a sales order slip: how much of the line this row covers — the lots on its first part, 0 on the others (2026-11-25). */
  sourceQty: z.number().min(0).optional().nullable(),
  serialNo: z.string().trim().max(120).optional().nullable(),
  condition: z.string().trim().max(80).optional().nullable(),
  /** The project budget line it is charged to (2026-12-25) — the item's own when left out; a request line keeps the request's. */
  costCategoryId: z.string().optional().nullable(),
});

const text = (max: number) => z.string().trim().max(max).optional().nullable();

const sheetSchema = z
  .object({
    kind: z.nativeEnum(PulloutKind),
    salesOrderId: z.string().optional().nullable(),
    requestId: z.string().optional().nullable(),
    /** The project whose own stock a PROJECT_STOCK slip releases — or the one a slip with no source document charges (optional there; required for project / site use). */
    jobId: z.string().optional().nullable(),
    warehouseId: z.string().min(1, 'Which warehouse?'),
    pulloutDate: z.string().optional().nullable(),
    purpose: z.nativeEnum(PulloutPurpose).optional().nullable(),
    requestedById: z.string().optional().nullable(),
    receivedByName: text(200),
    courierCompany: text(200),
    courierContact: text(80),
    vehicle: text(120),
    destination: text(300),
    poReference: text(120),
    drReference: text(120),
    returnBy: z.string().optional().nullable(),
    reason: text(2000),
    notes: z.string().max(4000).optional().nullable(),
    lines: z.array(lineSchema).min(1, 'Pull out at least one line'),
  })
  .refine(
    (b) =>
      b.kind === 'SALES_ORDER' ? !!b.salesOrderId : b.kind === 'PURCHASE_REQUEST' ? !!b.requestId : b.kind === 'PROJECT_STOCK' ? !!b.jobId : true,
    { message: 'Name the sales order, the request or the project it pulls against' },
  )
  .refine((b) => b.kind !== 'OTHER' || (b.reason ?? '').trim().length >= 3, { message: 'Say why there is no source document', path: ['reason'] })
  .refine((b) => b.kind !== 'OTHER' || (!!b.purpose && OTHER_PURPOSES.includes(b.purpose)), {
    message: 'Say what it is for — project use, site installation, testing, a repair, a supplier return or other',
    path: ['purpose'],
  })
  .refine((b) => b.kind !== 'OTHER' || b.purpose !== 'PROJECT_USE' || !!b.jobId, {
    message: 'Name the project the stock is for',
    path: ['jobId'],
  });

function asDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest(`"${v}" is not a valid date`);
  return d;
}

/**
 * One rule for what a slip may say, on create, modify and submit: every line
 * answers a line of its source and takes no more than is left on it; the
 * item exists, matches a request line that names one, and the warehouse
 * holds enough AVAILABLE now; a project charged knows each line's budget
 * line (the request line's, else the item's) — refused naming the item.
 */
async function checkSheet(body: z.infer<typeof sheetSchema>, exceptSlipId?: string) {
  const sourceId =
    body.kind === 'SALES_ORDER' ? body.salesOrderId! : body.kind === 'PURCHASE_REQUEST' ? body.requestId! : body.kind === 'PROJECT_STOCK' ? body.jobId! : '';
  let source = await loadSource(body.kind, sourceId, exceptSlipId);
  if (body.kind === 'OTHER' && body.jobId) {
    // Company stock charged to a project with no request behind it (2026-10-22).
    const job = await prisma.job.findUnique({ where: { id: body.jobId }, select: { id: true, number: true, name: true, status: true } });
    if (!job) throw badRequest('That project does not exist');
    if (job.status === 'CANCELLED') throw badRequest(`${job.number} was cancelled`);
    source = chargedTo(job);
  }
  const free = body.kind === 'OTHER' || body.kind === 'PROJECT_STOCK';
  // Expected back is a day on or after the slip's own (2026-11-24: a year
  // typed half-way read "Dec 31, 1" on the page).
  {
    const out = asDate(body.pulloutDate) ?? today();
    const back = asDate(body.returnBy);
    if (back && (back.getUTCFullYear() < 2000 || back.getTime() < out.getTime() - 86_400_000)) {
      throw badRequest('Expected back must be on or after the pull-out date');
    }
  }
  if (body.requestedById && !(await prisma.user.findUnique({ where: { id: body.requestedById }, select: { id: true } }))) {
    throw badRequest('The person who asked for it is not on file');
  }
  const warehouse = await prisma.warehouse.findUnique({ where: { id: body.warehouseId }, select: { isActive: true, isSite: true, name: true } });
  // "Delivered to site" holds a project's goods only (2026-11-06): its own-stock slip is the one way out of it.
  const usable = warehouse && (warehouse.isSite ? body.kind === 'PROJECT_STOCK' : warehouse.isActive);
  if (!usable) throw badRequest('That warehouse is not available');
  const byLine = new Map(source.lines.map((l) => [l.id, l]));
  const items = await prisma.item.findMany({
    where: { id: { in: [...new Set(body.lines.map((l) => l.itemId))] } },
    select: { id: true, name: true, isActive: true, costCategoryId: true },
  });
  const itemById = new Map(items.map((i) => [i.id, i]));
  const picked = [...new Set(body.lines.map((l) => l.costCategoryId).filter((c): c is string => !!c))];
  const categories = new Map(
    (picked.length ? await prisma.costCategory.findMany({ where: { id: { in: picked } }, select: { id: true, name: true, isActive: true } }) : []).map((c) => [c.id, c]),
  );
  /** The budget line a row is charged to: a request line's own (its commitment is held there), else the one picked, else the item's. */
  const categoryOf = (l: { sourceLineId?: string | null; itemId: string; costCategoryId?: string | null }): string | null => {
    if (!source.jobId || body.kind === 'PROJECT_STOCK') return null;
    const usual = itemById.get(l.itemId)?.costCategoryId ?? null;
    const held = l.sourceLineId ? (byLine.get(l.sourceLineId)?.costCategoryId ?? null) : null;
    if (held) return held;
    if (!l.costCategoryId || l.costCategoryId === usual) return usual;
    const c = categories.get(l.costCategoryId);
    if (!c) throw badRequest('That budget line does not exist');
    if (!c.isActive) throw badRequest(`The budget line ${c.name} is switched off — choose another`);
    return c.id;
  };
  const perLine = new Map<string, number>();
  const perItem = new Map<string, number>();
  for (const l of body.lines) {
    if (free) {
      if (l.sourceLineId) throw badRequest('This slip answers no source line');
      const item = itemById.get(l.itemId);
      if (!item || !item.isActive) throw badRequest('One of the items is not in the item master');
      if (body.kind === 'OTHER' && source.jobId && !categoryOf(l)) {
        throw badRequest(`Choose the budget line for ${item.name} — ${source.job!.number} is charged by budget line`);
      }
      perItem.set(item.id, (perItem.get(item.id) ?? 0) + l.quantity);
      continue;
    }
    const src = l.sourceLineId ? byLine.get(l.sourceLineId) : undefined;
    if (!src) throw badRequest(`One of the lines is not on ${source.number}`);
    const item = itemById.get(l.itemId);
    if (!item || !item.isActive) throw badRequest(`The item for "${src.title}" is not in the item master`);
    if (src.itemId && body.kind === 'PURCHASE_REQUEST' && src.itemId !== l.itemId) {
      throw badRequest(`"${src.title}" names its item — pull out that item`);
    }
    if (source.jobId && !categoryOf(l)) {
      throw badRequest(`Choose the budget line for ${item.name} — ${source.job!.number} is charged by budget line`);
    }
    if (l.sourceQty != null && body.kind !== 'SALES_ORDER') throw badRequest('Only a sales order line is pulled out in parts');
    perLine.set(src.id, (perLine.get(src.id) ?? 0) + (l.sourceQty ?? l.quantity));
    perItem.set(item.id, (perItem.get(item.id) ?? 0) + l.quantity);
  }
  for (const [lineId, q] of perLine) {
    const src = byLine.get(lineId)!;
    if (q > src.left + 0.0005) {
      throw badRequest(
        `Only ${qty(src.left)} ${src.unit} of "${src.title}" is left to pull out` +
          (body.kind === 'SALES_ORDER' ? ' — if it leaves in parts, add them under the line and say in "Completes" how much it completes' : ''),
      );
    }
  }
  if (body.kind === 'PROJECT_STOCK') {
    // What the project holds at that warehouse — its own goods, at their own average.
    const own = await projectHoldings(prisma, source.jobId!, body.warehouseId);
    for (const [itemId, q] of perItem) {
      const held = own.get(itemId);
      const onHand = held ? num(held.quantity) : 0;
      if (onHand < q - 0.0005) {
        throw badRequest(`${source.job!.number} holds only ${qty(onHand)} of ${itemById.get(itemId)!.name} in ${warehouse.name}`);
      }
    }
    const balByItem = new Map([...own].map(([k, v]) => [k, { averageCost: v.averageCost }]));
    return { source, balByItem, orderItems: new Set<string>(), categoryOf, pulloutDate: asDate(body.pulloutDate) ?? today(), returnBy: asDate(body.returnBy) };
  }
  // What the sales order bought for itself and holds at this warehouse
  // (2026-10-21): an item it holds comes from ITS stock — all of it, never
  // half from the company's — and posts nothing again.
  const held = body.kind === 'SALES_ORDER' && source.salesOrderId ? await orderHoldings(prisma, source.salesOrderId, body.warehouseId) : new Map();
  const orderItems = new Set<string>();
  for (const [itemId, q] of perItem) {
    const h = held.get(itemId);
    if (!h) continue;
    if (num(h.quantity) < q - 0.0005) {
      throw badRequest(`${source.number} holds only ${qty(num(h.quantity))} of ${itemById.get(itemId)!.name} in ${warehouse.name} — pull out what it holds`);
    }
    orderItems.add(itemId);
  }
  const balances = await prisma.inventoryBalance.findMany({
    where: { warehouseId: body.warehouseId, itemId: { in: [...perItem.keys()].filter((i) => !orderItems.has(i)) } },
    include: { item: { select: { name: true } } },
  });
  const balByItem = new Map<string, { averageCost: Prisma.Decimal }>(balances.map((b) => [b.itemId, b]));
  for (const [itemId, q] of perItem) {
    if (orderItems.has(itemId)) {
      balByItem.set(itemId, { averageCost: held.get(itemId)!.averageCost });
      continue;
    }
    const b = balances.find((x) => x.itemId === itemId);
    const free = b ? availableOf(b) : 0;
    if (free < q - 0.0005) throw badRequest(`Only ${qty(free)} of ${itemById.get(itemId)!.name} is available in ${warehouse.name} now`);
  }
  return { source, balByItem, orderItems, categoryOf, pulloutDate: asDate(body.pulloutDate) ?? today(), returnBy: asDate(body.returnBy) };
}

/** The header a sheet writes, beyond its source and warehouse. */
function headerData(body: z.infer<typeof sheetSchema>, returnBy: Date | null) {
  const t = (v: string | null | undefined) => v?.trim() || null;
  return {
    purpose:
      body.purpose ??
      (body.kind === 'SALES_ORDER' ? ('SALES_ORDER' as const) : body.kind === 'PURCHASE_REQUEST' || body.kind === 'PROJECT_STOCK' ? ('PROJECT_USE' as const) : null),
    receivedByName: t(body.receivedByName),
    courierCompany: t(body.courierCompany),
    courierContact: t(body.courierContact),
    vehicle: t(body.vehicle),
    destination: t(body.destination),
    poReference: t(body.poReference),
    drReference: t(body.drReference),
    returnBy,
    reason: body.kind === 'OTHER' ? t(body.reason) : null,
    notes: t(body.notes),
  };
}

/** Writes the lines of a draft, each priced at the warehouse's average now — an estimate until it goes out. */
async function writeLines(
  tx: Prisma.TransactionClient,
  slipId: string,
  lines: z.infer<typeof lineSchema>[],
  balByItem: Map<string, { averageCost: Prisma.Decimal }>,
  orderItems: Set<string>,
  categoryOf: (l: z.infer<typeof lineSchema>) => string | null,
) {
  await tx.pulloutItem.deleteMany({ where: { slipId } });
  await tx.pulloutItem.createMany({
    data: lines.map((l, n) => {
      const avg = num(balByItem.get(l.itemId)?.averageCost);
      return {
        slipId,
        itemId: l.itemId,
        sourceLineId: l.sourceLineId || null,
        quantity: D(l.quantity),
        sourceQty: l.sourceQty == null ? null : D(l.sourceQty),
        unitCost: D(avg),
        amount: D(cents(avg * l.quantity)),
        sortOrder: n,
        serialNo: l.serialNo?.trim() || null,
        condition: l.condition?.trim() || null,
        orderStock: orderItems.has(l.itemId),
        // The order's own goods charge no project again, so they name no line.
        costCategoryId: orderItems.has(l.itemId) ? null : categoryOf(l),
      };
    }),
  });
}

// ── Reading ──────────────────────────────────────────────────────────────────

/** Which slips a list query means — one rule for the list, its cards and its paper. */
function listWhere(q: ListQuery, me: ResolvedUser) {
  const base: Prisma.PulloutSlipWhereInput[] = [ownSlips(me)];
  const f = q.filters;
  if (f.salesOrderId) base.push({ salesOrderId: f.salesOrderId });
  if (f.requestId) base.push({ requestId: f.requestId });
  if (f.jobId) base.push({ jobId: f.jobId });
  const kind = choice(f.kind, PulloutKind, 'Kind');
  if (kind) base.push({ kind });
  const purpose = choice(f.purpose, PulloutPurpose, 'Purpose');
  // A slip from before the purposes reads its purpose from its kind.
  if (purpose === 'SALES_ORDER') base.push({ OR: [{ purpose }, { purpose: null, kind: 'SALES_ORDER' }] });
  else if (purpose === 'PROJECT_USE') base.push({ OR: [{ purpose }, { purpose: null, kind: 'PURCHASE_REQUEST' }] });
  else if (purpose) base.push({ purpose });
  if (q.search) {
    base.push({
      OR: [
        { number: { contains: q.search, mode: 'insensitive' } },
        { receivedByName: { contains: q.search, mode: 'insensitive' } },
        { destination: { contains: q.search, mode: 'insensitive' } },
        { courierCompany: { contains: q.search, mode: 'insensitive' } },
        { poReference: { contains: q.search, mode: 'insensitive' } },
        { drReference: { contains: q.search, mode: 'insensitive' } },
        { reason: { contains: q.search, mode: 'insensitive' } },
        { salesOrder: { number: { contains: q.search, mode: 'insensitive' } } },
        { salesOrder: { customer: { name: { contains: q.search, mode: 'insensitive' } } } },
        { request: { number: { contains: q.search, mode: 'insensitive' } } },
        { job: { number: { contains: q.search, mode: 'insensitive' } } },
      ],
    });
  }
  const ids = idsFilter(f.ids);
  if (ids) base.push({ id: { in: ids } });
  const and = [...base];
  const status = choice(f.status, PulloutStatus, 'Status');
  if (status) and.push({ status });
  const join = (parts: Prisma.PulloutSlipWhereInput[]): Prisma.PulloutSlipWhereInput => (parts.length ? { AND: parts } : {});
  return { base: join(base), where: join(and) };
}

const LIST_INCLUDE = {
  salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
  request: { select: { id: true, number: true } },
  job: { select: { id: true, number: true, name: true } },
  warehouse: { select: { id: true, name: true } },
  preparedBy: { select: { id: true, name: true } },
  requestedBy: { select: { id: true, name: true } },
  items: { select: { quantity: true } },
} satisfies Prisma.PulloutSlipInclude;

pulloutRoutes.get(
  '/',
  requireAny(VIEW, VIEW_OWN),
  handler(async (req, res) => {
    const q = listQuery(req);
    const { base, where } = listWhere(q, currentUser(req));
    const count = (extra: Prisma.PulloutSlipWhereInput) => prisma.pulloutSlip.count({ where: { AND: [base, extra] } });
    const [rows, total, pending, pulledOut, drafts] = await Promise.all([
      prisma.pulloutSlip.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: orderBy(q, SORTS, { createdAt: 'desc' }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.pulloutSlip.count({ where }),
      count({ status: 'PENDING_APPROVAL' }),
      count({ status: 'PULLED_OUT' }),
      count({ status: 'DRAFT' }),
    ]);
    res.json({
      ...listResult(
        rows.map((r) => ({
          id: r.id,
          number: r.number,
          kind: r.kind,
          status: r.status,
          pulloutDate: r.pulloutDate,
          releasedAt: r.releasedAt,
          receivedByName: r.receivedByName,
          purpose: purposeOf(r),
          purposeLabel: PULLOUT_PURPOSES[purposeOf(r)],
          destination: r.destination,
          returnBy: r.returnBy,
          salesOrder: r.salesOrder,
          request: r.request,
          job: r.job,
          warehouse: r.warehouse,
          preparedBy: r.preparedBy,
          requestedBy: r.requestedBy ?? r.preparedBy,
          lineCount: r.items.length,
          quantity: cents(r.items.reduce((s, i) => s + num(i.quantity), 0)),
        })),
        total,
        q,
      ),
      summary: { pending, pulledOut, drafts },
    });
  }),
);

/** The list on paper, through `listWhere` (`?ids=` for the rows ticked). Above `/:id`. */
pulloutRoutes.get(
  '/pdf',
  requireAny(VIEW, VIEW_OWN),
  handler(async (req, res) => {
    const q = listQuery(req);
    const { where } = listWhere(q, currentUser(req));
    const f = q.filters;
    const [rows, count, so, pr, project] = await Promise.all([
      prisma.pulloutSlip.findMany({ where, include: LIST_INCLUDE, orderBy: orderBy(q, SORTS, { createdAt: 'desc' }), take: LIST_CAP }),
      prisma.pulloutSlip.count({ where }),
      recordNamed('sales order', f.salesOrderId),
      recordNamed('purchase request', f.requestId, 'request'),
      recordNamed('project', f.jobId),
    ]);
    const reference = listReference(count, rows.length, ['pull-out slip', 'pull-out slips'], [
      q.search && `search "${q.search}"`,
      f.status && `status ${statusLabel(f.status)}`,
      f.kind && (f.kind === 'SALES_ORDER' ? 'against sales orders' : f.kind === 'PURCHASE_REQUEST' ? 'against purchase requests' : f.kind === 'PROJECT_STOCK' ? 'from project stock' : 'with no source document'),
      f.purpose && `for ${PULLOUT_PURPOSES[f.purpose as PulloutPurpose].toLowerCase()}`,
      so,
      pr,
      project,
      f.ids && 'the rows selected',
    ]);
    const pdf = await renderDocument({
      title: 'Pull-out Slips',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Against', 'Purpose', 'Destination', 'Warehouse', 'Date', 'Lines', 'Requested by', 'Courier / received by', 'Status'],
          align: ['left', 'left', 'left', 'left', 'left', 'left', 'right', 'left', 'left', 'left'],
          rows: rows.map((r) => [
            r.number,
            r.salesOrder
              ? { title: r.salesOrder.number, body: r.job?.number }
              : r.request
                ? { title: r.request.number, body: r.job?.number }
                : r.kind === 'PROJECT_STOCK' && r.job
                  ? { title: r.job.number, body: 'Project stock' }
                  : 'No source document',
            PULLOUT_PURPOSES[purposeOf(r)],
            r.destination ?? '',
            r.warehouse.name,
            formatShortDate(r.pulloutDate),
            String(r.items.length),
            (r.requestedBy ?? r.preparedBy).name,
            r.receivedByName ?? '',
            statusLabel(r.status),
          ]),
        },
      ],
    });
    await audit({ entityType: 'pullout_slip', entityId: 'list', action: 'EXPORTED', summary: `Exported the pull-out slip list as PDF (${rows.length} slip(s))` }, req);
    sendListPdf(res, pdf, 'pullout-slips.pdf');
  }),
);

/**
 * The documents a slip may be raised against (above `/:id`), for the form's
 * "Against" picker: ISSUED sales orders, or APPROVED direct-to-project
 * requests not yet wholly ordered — numbers, customers and projects only.
 */
/**
 * A WAREHOUSE STOCK request's goods, to start a "Something else" slip from
 * (2026-11-24, the owner's call, on GT-PR-2026-0037 / GT-PO-2026-0025: the
 * request's "Pull out from stock…" refused a stock request). Its warehouse,
 * who asked, why, and per line the item its order received — the request
 * line's own item, else the one its order lines were filed under — with the
 * quantity received. Fills the form; the slip still decides nothing here.
 */
pulloutRoutes.get(
  '/from-request/:requestId',
  require_('gchain.pullout_slips.create'),
  handler(async (req, res) => {
    const pr = await prisma.purchaseRequest.findUnique({
      where: { id: req.params.requestId },
      select: {
        id: true,
        number: true,
        kind: true,
        status: true,
        purpose: true,
        warehouseId: true,
        requestedById: true,
        items: {
          orderBy: { sortOrder: 'asc' },
          select: {
            itemId: true,
            quantity: true,
            nature: true,
            orderItems: { where: { order: { status: { not: 'CANCELLED' } } }, select: { itemId: true, receivedQty: true } },
          },
        },
      },
    });
    if (!pr) throw notFound('Purchase request not found');
    if (pr.kind !== 'STOCK_REPLENISHMENT') throw badRequest(`${pr.number} is not a warehouse stock request`);
    const lines: { itemId: string; quantity: number }[] = [];
    for (const l of pr.items) {
      if (l.nature === 'SERVICE') continue;
      const received = new Map<string, number>();
      for (const o of l.orderItems) if (o.itemId && Number(o.receivedQty) > 0) received.set(o.itemId, (received.get(o.itemId) ?? 0) + Number(o.receivedQty));
      if (received.size) for (const [itemId, quantity] of received) lines.push({ itemId, quantity });
      else if (l.itemId) lines.push({ itemId: l.itemId, quantity: Number(l.quantity) });
    }
    res.json({ id: pr.id, number: pr.number, purpose: pr.purpose, warehouseId: pr.warehouseId, requestedById: pr.requestedById, lines });
  }),
);

pulloutRoutes.get(
  '/sources',
  require_('gchain.pullout_slips.create'),
  handler(async (req, res) => {
    const kind = req.query.kind === 'PURCHASE_REQUEST' ? 'PURCHASE_REQUEST' : req.query.kind === 'PROJECT_STOCK' ? 'PROJECT_STOCK' : 'SALES_ORDER';
    const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    // Every word typed, in the number or the name — a pasted "GT-PRJ-… — name" finds its project (2026-12-26).
    const words = term.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, 12);
    const projectWords: Prisma.JobWhereInput[] = words.map((w) => ({
      OR: [{ number: { contains: w, mode: 'insensitive' } }, { name: { contains: w, mode: 'insensitive' } }],
    }));
    if (req.query.kind === 'PROJECT') {
      // Running projects that may take company stock with no request behind
      // them; one with an approved request says so, since a pull-out against
      // the request also frees what it holds of the budget (2026-12-26).
      const rows = await prisma.job.findMany({
        where: { status: { notIn: ['CANCELLED', 'COMPLETED', 'TURNED_OVER'] }, AND: projectWords },
        select: {
          id: true,
          number: true,
          name: true,
          createdAt: true,
          purchaseRequests: { where: { kind: 'DIRECT_TO_JOB', status: { in: [...PULLABLE_PR] } }, select: { number: true }, orderBy: { createdAt: 'desc' } },
        },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      res.json(rows.map((r) => ({ id: r.id, number: r.number, label: r.name, requests: r.purchaseRequests.map((p) => p.number), date: r.createdAt })));
      return;
    }
    if (kind === 'PROJECT_STOCK') {
      // Projects holding goods of their own in a warehouse.
      const rows = await prisma.job.findMany({
        where: {
          projectStock: { some: { quantity: { gt: 0 } } },
          AND: projectWords,
        },
        select: {
          id: true,
          number: true,
          name: true,
          createdAt: true,
          projectStock: { where: { quantity: { gt: 0 } }, select: { itemId: true, warehouse: { select: { name: true, isSite: true } } } },
        },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      // Where each project's goods are, in words (2026-11-06): "3 items delivered to site · 1 in Main Office Warehouse".
      const where = (stock: { itemId: string; warehouse: { name: string; isSite: boolean } }[]) => {
        const by = new Map<string, { site: boolean; items: Set<string> }>();
        for (const s of stock) {
          const w = by.get(s.warehouse.name) ?? { site: s.warehouse.isSite, items: new Set<string>() };
          w.items.add(s.itemId);
          by.set(s.warehouse.name, w);
        }
        return [...by.entries()]
          .sort((a, b) => Number(b[1].site) - Number(a[1].site))
          .map(([name, w]) => `${w.items.size} item${w.items.size === 1 ? '' : 's'} ${w.site ? 'delivered to site' : `in ${name}`}`)
          .join(' · ');
      };
      res.json(rows.map((r) => ({ id: r.id, number: r.number, label: r.name, held: where(r.projectStock), date: r.createdAt })));
      return;
    }
    if (kind === 'SALES_ORDER') {
      const rows = await prisma.salesOrder.findMany({
        where: {
          status: 'ISSUED',
          ...(term
            ? { OR: [{ number: { contains: term, mode: 'insensitive' } }, { customer: { name: { contains: term, mode: 'insensitive' } } }, { poNumber: { contains: term, mode: 'insensitive' } }] }
            : {}),
        },
        select: { id: true, number: true, orderDate: true, customer: { select: { name: true } } },
        orderBy: { orderDate: 'desc' },
        take: 30,
      });
      res.json(rows.map((r) => ({ id: r.id, number: r.number, label: r.customer.name, date: r.orderDate })));
      return;
    }
    const rows = await prisma.purchaseRequest.findMany({
      where: {
        kind: 'DIRECT_TO_JOB',
        status: { in: [...PULLABLE_PR] },
        jobId: { not: null },
        AND: words.map((w) => ({
          OR: [
            { number: { contains: w, mode: 'insensitive' as const } },
            { job: { number: { contains: w, mode: 'insensitive' as const } } },
            { job: { name: { contains: w, mode: 'insensitive' as const } } },
            { purpose: { contains: w, mode: 'insensitive' as const } },
          ],
        })),
      },
      select: { id: true, number: true, purpose: true, createdAt: true, job: { select: { number: true } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json(rows.map((r) => ({ id: r.id, number: r.number, label: `${r.job?.number ?? ''} — ${r.purpose}`, date: r.createdAt })));
  }),
);

/**
 * What the form starts from (above `/:id`): the source document with what is
 * left on each line, the warehouses, and — with `?warehouseId=` — that
 * warehouse's items with what is available (names, codes, part numbers,
 * units; never a cost).
 */
pulloutRoutes.get(
  '/source',
  require_('gchain.pullout_slips.create'),
  handler(async (req, res) => {
    const salesOrderId = typeof req.query.salesOrderId === 'string' ? req.query.salesOrderId : '';
    const requestId = typeof req.query.requestId === 'string' ? req.query.requestId : '';
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : '';
    const warehouseId = typeof req.query.warehouseId === 'string' ? req.query.warehouseId : '';
    const exceptSlipId = typeof req.query.slipId === 'string' ? req.query.slipId : undefined;
    const none = req.query.kind === 'OTHER';
    const ownStock = req.query.kind === 'PROJECT_STOCK';
    if (ownStock && !jobId) throw badRequest('Name the project');
    if (!none && !ownStock && !salesOrderId && !requestId) throw badRequest('Name the sales order or the request');
    // The project a slip with no source document charges, read for the form; the save is what checks it.
    const charged = none && jobId ? await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, number: true, name: true } }) : null;
    const source = none
      ? charged
        ? chargedTo(charged)
        : NO_SOURCE
      : ownStock
        ? await loadSource('PROJECT_STOCK', jobId)
        : await loadSource(salesOrderId ? 'SALES_ORDER' : 'PURCHASE_REQUEST', salesOrderId || requestId, exceptSlipId);
    if (ownStock) {
      // The project's own goods: which warehouses hold any, and what it holds at the one asked.
      const [held, warehouses] = await Promise.all([
        warehouseId ? projectHoldings(prisma, jobId, warehouseId) : Promise.resolve(new Map()),
        prisma.warehouse.findMany({
          where: { OR: [{ isActive: true }, { isSite: true }], projectStock: { some: { jobId, quantity: { gt: 0 } } } },
          select: { id: true, code: true, name: true, isSite: true, _count: { select: { projectStock: { where: { jobId, quantity: { gt: 0 } } } } } },
          orderBy: { name: 'asc' },
        }),
      ]);
      res.json({
        source,
        purposes: Object.entries(PULLOUT_PURPOSES).map(([key, label]) => ({ key, label, noSource: OTHER_PURPOSES.includes(key as PulloutPurpose) })),
        // Where the project's goods are, with how many items each place holds — "Delivered to site" first (2026-11-06).
        warehouses: warehouses
          .map((w) => ({ id: w.id, code: w.code, name: w.name, isSite: w.isSite, items: w._count.projectStock }))
          .sort((a, b) => Number(b.isSite) - Number(a.isSite) || a.name.localeCompare(b.name)),
        items: [...held.values()].map((r) => ({
          id: r.item.id,
          code: r.item.code,
          partNumber: r.item.partNumber,
          brand: null,
          name: r.item.name,
          unit: r.item.unit,
          available: num(r.quantity),
        })),
      });
      return;
    }
    const [warehouses, categories, stock] = await Promise.all([
      prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true }, orderBy: { name: 'asc' } }),
      // The project budget lines a row may be charged to (2026-12-25).
      prisma.costCategory.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      warehouseId
        ? prisma.inventoryBalance.findMany({
            where: { warehouseId, item: { isActive: true } },
            include: { item: { select: { id: true, code: true, partNumber: true, brand: true, name: true, unit: true, costCategoryId: true } } },
            orderBy: { item: { name: 'asc' } },
          })
        : [],
    ]);
    // What the sales order holds of its own at the warehouse comes first, in place of the company's (2026-10-21).
    const orderHeld = salesOrderId && warehouseId ? await orderHoldings(prisma, salesOrderId, warehouseId) : new Map();
    const companyItems = stock.filter((b) => !orderHeld.has(b.itemId)).map((b) => ({ ...b.item, available: availableOf(b), orderStock: false }));
    const orderItems = [...orderHeld.values()].map((r) => ({
      id: r.item.id,
      code: r.item.code,
      partNumber: r.item.partNumber,
      brand: null,
      name: r.item.name,
      unit: r.item.unit,
      available: num(r.quantity),
      orderStock: true,
    }));
    // A project request pulls from the COMPANY's shelf. Goods already bought
    // for the project sit apart, as its own stock — said, so the person is
    // pointed at "Goods bought for a project" rather than an empty shelf (2026-11-06).
    const held = (source.kind === 'PURCHASE_REQUEST' || source.kind === 'OTHER') && source.jobId
      ? await prisma.projectStock.findMany({
          where: { jobId: source.jobId, quantity: { gt: 0 } },
          select: { itemId: true, warehouse: { select: { name: true } } },
        })
      : [];
    res.json({
      source,
      purposes: Object.entries(PULLOUT_PURPOSES).map(([key, label]) => ({ key, label, noSource: OTHER_PURPOSES.includes(key as PulloutPurpose) })),
      warehouses,
      categories,
      items: [...orderItems, ...companyItems],
      projectHolds: held.length
        ? { items: new Set(held.map((h) => h.itemId)).size, itemIds: [...new Set(held.map((h) => h.itemId))], places: [...new Set(held.map((h) => h.warehouse.name))] }
        : null,
    });
  }),
);

async function loadSlip(id: string) {
  return prisma.pulloutSlip.findUnique({
    where: { id },
    include: {
      salesOrder: { select: { id: true, number: true, ownerId: true, customer: { select: { name: true } } } },
      request: { select: { id: true, number: true, requestedById: true } },
      job: { select: { id: true, number: true, name: true } },
      warehouse: { select: { id: true, name: true } },
      preparedBy: { select: { id: true, name: true } },
      releasedBy: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, name: true, position: true } },
      items: { include: { item: { select: { id: true, code: true, partNumber: true, brand: true, name: true, description: true, unit: true, costCategoryId: true } } }, orderBy: { sortOrder: 'asc' } },
    },
  });
}
type LoadedSlip = NonNullable<Awaited<ReturnType<typeof loadSlip>>>;

/** The register's right; or — through `requireAnyOrDecider` — whoever may decide its open request, only while it waits on them. */
async function visibleSlip(me: ResolvedUser, id: string, deciderOnly: boolean): Promise<LoadedSlip> {
  const slip = await loadSlip(id);
  if (!slip) throw notFound('Pull-out slip not found');
  // Who asked for it reads it — sales or the project, who may hold no warehouse right.
  // View Own reads the slips one prepared or asked for.
  const ownOnly = deciderOnly || !can(me, VIEW);
  if (ownOnly && slip.requestedById !== me.id && slip.preparedById !== me.id && !(await mayDecide(me.id, DOC, [slip.id]))) {
    throw notFound('Pull-out slip not found');
  }
  return slip;
}

/** In whose name it goes for approval: who asked for it, else who prepared it. */
const requesterOf = (slip: { requestedById: string | null; preparedById: string }) => slip.requestedById ?? slip.preparedById;

/** Whoever may move a slip on — modify, submit, pull back, cancel, pull out: who prepared it, or edit_all. */
const mayHandle = (me: ResolvedUser, slip: { preparedById: string }) =>
  can(me, EDIT_ALL) || (can(me, EDIT_OWN) && slip.preparedById === me.id);

/** What each source line says, for the record page and the paper. */
async function sourceLinesOf(slip: LoadedSlip) {
  const ids = slip.items.map((i) => i.sourceLineId).filter((x): x is string => !!x);
  if (!ids.length) return new Map<string, { title: string; unit: string }>();
  if (slip.kind === 'SALES_ORDER') {
    const rows = await prisma.salesOrderLine.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, description: true, unit: true } });
    return new Map(rows.map((r) => [r.id, { title: r.title || r.description, unit: r.unit }]));
  }
  const rows = await prisma.purchaseRequestItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, description: true, unit: true } });
  return new Map(rows.map((r) => [r.id, { title: r.name || r.description, unit: r.unit }]));
}

/**
 * What a slip takes from its project's budget, by budget line (2026-12-25,
 * help ticket GT-HT-2026-0063: "there's no option to deduct these expenses
 * from the project budget" — they were, and nothing said so). Before it goes
 * out: each line as Budget Monitoring reads it, what the request it answers
 * already holds there, this slip at the warehouse's average, and what is
 * left; over is said, never refused. Once out: what the ledger carries.
 * Null where no project is charged — the project's own goods were charged on
 * arrival.
 */
async function slipBudget(slip: LoadedSlip) {
  const names = await prisma.costCategory.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } });
  const nameOf = (id: string | null) => (id ? (names.find((c) => c.id === id)?.name ?? null) : null);
  const charges = !!slip.jobId && slip.kind !== 'PROJECT_STOCK';
  const answered = charges && slip.kind === 'PURCHASE_REQUEST' ? slip.items.map((i) => i.sourceLineId).filter((x): x is string => !!x) : [];
  const prLines = new Map(
    (answered.length ? await prisma.purchaseRequestItem.findMany({ where: { id: { in: answered } }, select: { id: true, costCategoryId: true, estimatedCost: true } }) : []).map((l) => [l.id, l]),
  );
  /** The row's budget line: its own, else — a slip from before — the request line's, else the item's. */
  const lineOf = new Map(
    slip.items.map((i) => {
      const id = !charges || i.orderStock ? null : (i.costCategoryId ?? (i.sourceLineId ? prLines.get(i.sourceLineId)?.costCategoryId : null) ?? i.item.costCategoryId);
      return [i.id, id ? { id, name: nameOf(id) ?? '' } : null] as const;
    }),
  );
  if (!charges || slip.status === 'CANCELLED') return { lineOf, budget: null };
  const pool = await projectBudgetByLine(slip.jobId!);
  const poolOf = (id: string) => pool.lines.find((l) => l.id === id);
  const order = (a: { id: string }, b: { id: string }) => names.findIndex((n) => n.id === a.id) - names.findIndex((n) => n.id === b.id);
  if (slip.status === 'PULLED_OUT') {
    const posted = await prisma.jobCostEntry.groupBy({
      by: ['costCategoryId'],
      where: { jobId: slip.jobId!, sourceType: DOC, sourceId: slip.id, state: 'INCURRED' },
      _sum: { amount: true },
    });
    const lines = posted
      .map((p) => ({ id: p.costCategoryId, name: nameOf(p.costCategoryId) ?? '', budgeted: poolOf(p.costCategoryId)?.budgeted ?? 0, thisSlip: num(p._sum.amount), after: poolOf(p.costCategoryId)?.available ?? 0 }))
      .filter((l) => l.thisSlip !== 0)
      .sort(order);
    return { lineOf, budget: { charged: true as const, lines: lines.map((l) => ({ ...l, before: null, held: 0, over: l.after < 0 })) } };
  }
  const takes = new Map<string, { slip: number; held: number }>();
  for (const i of slip.items) {
    const line = lineOf.get(i.id);
    if (!line) continue;
    const t = takes.get(line.id) ?? { slip: 0, held: 0 };
    t.slip += num(i.amount);
    const pr = i.sourceLineId ? prLines.get(i.sourceLineId) : undefined;
    if (pr) t.held += num(i.quantity) * num(pr.estimatedCost);
    takes.set(line.id, t);
  }
  const lines = [...takes]
    .map(([id, t]) => {
      const before = poolOf(id)?.available ?? 0;
      const after = cents(before + t.held - t.slip);
      return { id, name: nameOf(id) ?? '', budgeted: poolOf(id)?.budgeted ?? 0, before, held: cents(t.held), thisSlip: cents(t.slip), after, over: after < 0 };
    })
    .sort(order);
  return { lineOf, budget: { charged: false as const, lines } };
}

/** The approvers' bell: each budget line and what the slip leaves on it. */
const budgetWords = (b: Awaited<ReturnType<typeof slipBudget>>['budget']) =>
  (b?.lines ?? []).map((l) => (l.over ? `${l.name} over by ${formatMoney(-l.after)}` : `${l.name} ${formatMoney(l.after)} left`)).join('; ');

async function presentSlip(slip: LoadedSlip, me: ResolvedUser) {
  const draft = slip.status === 'DRAFT';
  const handles = mayHandle(me, slip);
  const route = draft ? await pickWorkflow(DOC, null, { requesterId: requesterOf(slip) }) : null;
  const lines = await sourceLinesOf(slip);
  const { lineOf, budget } = await slipBudget(slip);
  return {
    ...slip,
    budget,
    purpose: purposeOf(slip),
    purposeLabel: PULLOUT_PURPOSES[purposeOf(slip)],
    requestedBy: slip.requestedBy ?? { ...slip.preparedBy, position: null },
    canEdit: draft && handles,
    needsApproval: draft ? !!route : null,
    canSubmit: draft && handles && !!route && slip.items.length > 0,
    canPullOut: draft && handles && !route && slip.items.length > 0,
    canWithdraw: slip.status === 'PENDING_APPROVAL' && handles,
    canCancel: (draft || slip.status === 'PENDING_APPROVAL') && handles,
    canDelete: (draft || slip.status === 'CANCELLED') && mayDeleteDocument(me, slip.preparedById) && can(me, 'gchain.pullout_slips.delete'),
    approvalRoute: draft && route ? await routeBrief(DOC, null, requesterOf(slip)) : null,
    items: slip.items.map((i) => ({
      ...i,
      costCategory: lineOf.get(i.id) ?? null,
      quantity: num(i.quantity),
      sourceQty: i.sourceQty == null ? null : num(i.sourceQty),
      unitCost: num(i.unitCost),
      amount: num(i.amount),
      sourceLine: i.sourceLineId ? (lines.get(i.sourceLineId) ?? null) : null,
    })),
  };
}

pulloutRoutes.get(
  '/:id',
  requireAnyOrDecider(VIEW, VIEW_OWN),
  handler(async (req, res) => {
    const me = currentUser(req);
    res.json(await presentSlip(await visibleSlip(me, req.params.id, res.locals.deciderOnly === true), me));
  }),
);

/**
 * The slip on paper — the internal release slip (2026-10-15, the owner's
 * pull-out slip as the guide), what goes out, never what it cost: the
 * references (sales order, purchase request, PO and DR refs, the purpose and
 * the project), the authorized person or courier beside where it goes, the
 * items with their serial and condition, the reason (no source document),
 * the instructions, and the gate clearance the guard signs on paper. Then
 * REQUESTED BY (who asked, dated when the slip was raised), the route's step
 * ("Pending" until signed; a draft prints the route submitting would take),
 * WAREHOUSE RELEASED BY and PULLED OUT / RECEIVED BY — the name written on the
 * slip, dated when it went out. Attachments follow it (`?attachments=0` bare).
 */
pulloutRoutes.get(
  '/:id/pdf',
  requireAnyOrDecider(VIEW, VIEW_OWN),
  handler(async (req, res) => {
    const me = currentUser(req);
    const slip = await visibleSlip(me, req.params.id, res.locals.deciderOnly === true);
    const lines = await sourceLinesOf(slip);
    const { lineOf } = await slipBudget(slip);
    const requesterId = requesterOf(slip);
    const requester = slip.requestedBy ?? slip.preparedBy;
    const slots =
      slip.status === 'DRAFT'
        ? await approvalSlots(DOC, slip.id, { amount: null, requesterId })
        : await approvalSlots(DOC, slip.id);
    const out = slip.status === 'PULLED_OUT';
    const signatories: Signatory[] = [
      { role: 'Requested by', name: requester.name, ...(await contactOf(requester.id)), at: preparedAt(slots) ?? slip.createdAt },
      ...slotSignatories(slots),
    ];
    if (out && slip.releasedBy) {
      signatories.push({ role: 'Warehouse released by', name: slip.releasedBy.name, ...(await contactOf(slip.releasedBy.id)), at: slip.releasedAt });
    }
    if (slip.receivedByName && slip.status !== 'CANCELLED') {
      signatories.push({ role: 'Pulled out / received by', name: slip.receivedByName, at: out ? slip.releasedAt : null });
    }
    const purpose = PULLOUT_PURPOSES[purposeOf(slip)];
    const against = slip.salesOrder?.number ?? slip.request?.number ?? purpose;
    const courierLines = [
      slip.receivedByName ?? '—',
      slip.courierCompany ?? '',
      slip.courierContact ? `Contact: ${slip.courierContact}` : '',
      slip.vehicle ? `Vehicle: ${slip.vehicle}` : '',
    ].filter((l) => l.trim());
    const destinationLines = [
      slip.destination ?? (slip.job ? `${slip.job.number} — ${slip.job.name}` : '—'),
      `Warehouse source: ${slip.warehouse.name}`,
      slip.returnBy ? `Expected back: ${formatDate(slip.returnBy)}` : '',
    ].filter((l) => l.trim());
    const sections: PdfSection[] = [
      { kind: 'blocks', titleSize: 11, blocks: [{ title: 'Authorized person / courier', lines: courierLines }, { title: 'Destination', lines: destinationLines }] },
      {
        kind: 'table',
        title: 'Authorized warehouse items to pull out',
        head: ['Item', 'Part / SKU no.', 'Item description & specifications', 'Serial / batch no.', 'Qty', 'Unit', 'Condition'],
        align: ['right', 'left', 'left', 'left', 'right', 'left', 'left'],
        rows: slip.items.map((i, n) => {
          const line = i.sourceLineId ? lines.get(i.sourceLineId) : undefined;
          // A part of a lot says how much of its line the slip completes (2026-11-25).
          const answers = line
            ? i.sourceQty == null
              ? line.title
              : num(i.sourceQty) > 0
                ? `${line.title} — completes ${qty(num(i.sourceQty))} ${line.unit}`
                : `${line.title} — part`
            : undefined;
          return [
            String(n + 1),
            i.item.partNumber ?? i.item.code,
            { title: i.item.name, body: [i.item.description && !i.item.name.toLowerCase().includes(i.item.description.toLowerCase()) ? i.item.description : null, i.item.brand, answers && answers !== i.item.name ? `For: ${answers}` : null, lineOf.get(i.id) ? `Budget line: ${lineOf.get(i.id)!.name}` : null].filter(Boolean).join(' · ') || undefined },
            i.serialNo ?? '',
            qty(num(i.quantity)),
            i.item.unit,
            i.condition ?? '',
          ];
        }),
      },
    ];
    if (slip.reason) sections.push({ kind: 'text', title: 'Why there is no source document', body: slip.reason });
    if (slip.notes) sections.push({ kind: 'text', title: 'Special instructions / remarks / accessories included', body: slip.notes });
    if (slip.status === 'CANCELLED' && slip.cancelReason) sections.push({ kind: 'text', title: 'Cancelled', body: slip.cancelReason });
    if (slip.status !== 'CANCELLED') {
      sections.push({
        kind: 'text',
        title: 'Warehouse gate clearance & inspection',
        body: 'Security must check the item serial numbers and count against this slip before the vehicle is released.\n\nGuard on duty: ______________________________    Time out: ______________',
      });
    }
    const pdf = await renderDocument({
      title: 'Pull-out Slip',
      titleBold: true,
      documentNumber: slip.number,
      date: slip.pulloutDate,
      numberNote: `Date: ${formatDate(slip.pulloutDate)}`,
      detailsTitle: 'References',
      detailsTitleSize: 11,
      details: [
        [
          ['Sales order (SO)', slip.salesOrder?.number ?? '—'],
          ['Purchase request (PR)', slip.request?.number ?? '—'],
        ],
        [
          ['PO ref.', slip.poReference ?? '—'],
          ['DR ref.', slip.drReference ?? '—'],
        ],
        [
          ['Purpose', purpose],
          ['Project', slip.job ? slip.job.number : '—'],
        ],
      ],
      sections,
      signatories,
      signoffNote: 'The name, date and time are considered a digital signature.',
      footerNote:
        slip.status === 'DRAFT' || slip.status === 'PENDING_APPROVAL' ? 'DRAFT — NOT YET RELEASED.' : slip.status === 'CANCELLED' ? 'CANCELLED.' : undefined,
    });
    const files = req.query.attachments === '0' ? [] : await attachedFiles('pullout_slip', slip.id);
    const { pdf: withFiles, listed } = await withAttachments(pdf, files, { title: 'Pull-out Slip', number: slip.number, reference: against });
    await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'EXPORTED', summary: `Printed ${slip.number}${listed ? ` with ${listed} attachment${listed === 1 ? '' : 's'}` : ''}` }, req);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Pull-out Slip', number: slip.number, author: requester.name, date: slip.pulloutDate })));
    res.send(withFiles);
  }),
);

// ── Writing ──────────────────────────────────────────────────────────────────

pulloutRoutes.post(
  '/',
  require_('gchain.pullout_slips.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(sheetSchema, req.body);
    const { source, balByItem, orderItems, categoryOf, pulloutDate, returnBy } = await checkSheet(body);
    const slip = await prisma.$transaction(async (tx) => {
      const number = await nextNumber(DOC, tx);
      const created = await tx.pulloutSlip.create({
        data: {
          number,
          kind: body.kind,
          salesOrderId: source.salesOrderId,
          requestId: source.requestId,
          jobId: source.jobId,
          warehouseId: body.warehouseId,
          preparedById: me.id,
          requestedById: body.requestedById || null,
          pulloutDate,
          ...headerData(body, returnBy),
        },
      });
      await writeLines(tx, created.id, body.lines, balByItem, orderItems, categoryOf);
      return created;
    });
    await audit(
      {
        entityType: 'pullout_slip',
        entityId: slip.id,
        action: 'CREATED',
        summary: `${slip.number} raised ${source.number ? `against ${source.number}` : `with no source document — ${PULLOUT_PURPOSES[slip.purpose ?? 'OTHER'].toLowerCase()}`}`,
      },
      req,
    );
    const routed = !!(await pickWorkflow(DOC, null, { requesterId: slip.requestedById ?? me.id }));
    res.status(201).json({ ...slip, needsApproval: routed });
  }),
);

/** Modify a draft whole — header and lines in one save, claimed on DRAFT and the `version` read. */
pulloutRoutes.put(
  '/:id/sheet',
  requireAny(EDIT_OWN, EDIT_ALL),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(sheetSchema.and(z.object({ version: z.string().optional() })), req.body);
    const slip = await prisma.pulloutSlip.findUnique({ where: { id: req.params.id } });
    if (!slip) throw notFound('Pull-out slip not found');
    if (!mayHandle(me, slip)) throw forbidden('This slip is someone else’s');
    if (slip.status !== 'DRAFT') throw badRequest(`${slip.number} is ${statusLabel(slip.status).toLowerCase()}${slip.status === 'PENDING_APPROVAL' ? ' — pull it back first' : ''}`);
    if (
      body.kind !== slip.kind ||
      (body.salesOrderId ?? null) !== slip.salesOrderId ||
      (body.requestId ?? null) !== slip.requestId ||
      (slip.kind === 'PROJECT_STOCK' && (body.jobId ?? null) !== slip.jobId)
    ) {
      throw badRequest('A slip keeps the document it pulls against — raise another for a different one');
    }
    if (body.version && new Date(body.version).getTime() !== slip.updatedAt.getTime()) throw badRequest(`${slip.number} changed a moment ago — reload to see it`);
    const { source, balByItem, orderItems, categoryOf, pulloutDate, returnBy } = await checkSheet(body, slip.id);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.pulloutSlip.updateMany({
        where: { id: slip.id, status: 'DRAFT', updatedAt: slip.updatedAt },
        data: {
          warehouseId: body.warehouseId,
          pulloutDate,
          requestedById: body.requestedById || null,
          // A slip with no source document may change the project it charges while a draft.
          ...(slip.kind === 'OTHER' ? { jobId: source.jobId } : {}),
          ...headerData(body, returnBy),
        },
      });
      if (!claimed.count) throw badRequest(`${slip.number} changed a moment ago — reload to see it`);
      await writeLines(tx, slip.id, body.lines, balByItem, orderItems, categoryOf);
    });
    await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'UPDATED', summary: `Modified ${slip.number}` }, req);
    res.json(await presentSlip((await loadSlip(slip.id))!, me));
  }),
);

/** The sheet a slip says, re-read as the check takes it — submit and posting check again what the draft was saved with. */
async function recheck(slip: LoadedSlip) {
  return checkSheet(
    {
      kind: slip.kind,
      salesOrderId: slip.salesOrderId,
      requestId: slip.requestId,
      jobId: slip.jobId,
      warehouseId: slip.warehouseId,
      pulloutDate: slip.pulloutDate.toISOString().slice(0, 10),
      purpose: slip.purpose,
      reason: slip.reason,
      receivedByName: slip.receivedByName,
      notes: slip.notes,
      lines: slip.items.map((i) => ({ sourceLineId: i.sourceLineId, itemId: i.itemId, quantity: num(i.quantity), sourceQty: i.sourceQty == null ? null : num(i.sourceQty), costCategoryId: i.costCategoryId })),
    },
    slip.id,
  );
}

/**
 * Submit for approval: the slip is checked again (what is left on the source,
 * what the shelf holds), claimed on DRAFT and its `updatedAt`, and filed in
 * the PREPARER's name — their supervisor decides. A refused submit puts it
 * back to a draft.
 */
pulloutRoutes.post(
  '/:id/submit',
  requireAny(EDIT_OWN, EDIT_ALL),
  handler(async (req, res) => {
    const me = currentUser(req);
    const slip = await loadSlip(req.params.id);
    if (!slip) throw notFound('Pull-out slip not found');
    if (!mayHandle(me, slip)) throw forbidden('This slip is someone else’s');
    if (slip.status !== 'DRAFT') throw badRequest(`${slip.number} is ${statusLabel(slip.status).toLowerCase()}`);
    if (!slip.items.length) throw badRequest('Add at least one line before submitting');
    await recheck(slip);
    const claimed = await prisma.pulloutSlip.updateMany({ where: { id: slip.id, status: 'DRAFT', updatedAt: slip.updatedAt }, data: { status: 'PENDING_APPROVAL' } });
    if (!claimed.count) throw badRequest(`${slip.number} changed a moment ago — reload to see where it stands`);
    const position = budgetWords((await slipBudget(slip)).budget);
    try {
      await submitForApproval({
        documentType: DOC,
        documentId: slip.id,
        documentNumber: slip.number,
        subject: `${slip.salesOrder ? `${slip.salesOrder.number} — ${slip.salesOrder.customer.name}` : (slip.request?.number ?? PULLOUT_PURPOSES[purposeOf(slip)])} · ${slip.warehouse.name}${slip.job && position ? ` · ${slip.job.number}: ${position}` : ''}`,
        amount: null,
        link: `/g-chain/pullout-slips/${slip.id}`,
        requesterId: requesterOf(slip),
      });
    } catch (err) {
      await prisma.pulloutSlip.updateMany({ where: { id: slip.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      throw err;
    }
    await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'SUBMITTED', summary: `${slip.number} submitted for approval` }, req);
    res.json(await presentSlip((await loadSlip(slip.id))!, me));
  }),
);

pulloutRoutes.post(
  '/:id/withdraw',
  requireAny(EDIT_OWN, EDIT_ALL),
  handler(async (req, res) => {
    const me = currentUser(req);
    const slip = await prisma.pulloutSlip.findUnique({ where: { id: req.params.id } });
    if (!slip) throw notFound('Pull-out slip not found');
    if (!mayHandle(me, slip)) throw forbidden('This slip is someone else’s');
    if (slip.status !== 'PENDING_APPROVAL') throw badRequest(`${slip.number} is not waiting for approval`);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.pulloutSlip.updateMany({ where: { id: slip.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      if (!claimed.count) throw badRequest(`${slip.number} was decided a moment ago — reload to see where it stands`);
      const withdrawn = await cancelOpenRequest(DOC, slip.id, tx, `pulled back by ${me.name}`, me.id);
      if (!withdrawn.length) throw badRequest(`${slip.number} was decided a moment ago — reload to see where it stands`);
    });
    await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'UPDATED', summary: `${slip.number} pulled back to a draft` }, req);
    res.json(await presentSlip((await loadSlip(slip.id))!, me));
  }),
);

/** Cancels a draft or a pending slip, the reason kept — nothing had gone out; its open request is withdrawn. */
pulloutRoutes.post(
  '/:id/cancel',
  requireAny(EDIT_OWN, EDIT_ALL),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(z.object({ reason: z.string().trim().min(3, 'Say why it is cancelled').max(2000) }), req.body);
    const slip = await prisma.pulloutSlip.findUnique({ where: { id: req.params.id } });
    if (!slip) throw notFound('Pull-out slip not found');
    if (!mayHandle(me, slip)) throw forbidden('This slip is someone else’s');
    if (slip.status !== 'DRAFT' && slip.status !== 'PENDING_APPROVAL') {
      throw badRequest(`${slip.number} is ${statusLabel(slip.status).toLowerCase()} — ${slip.status === 'PULLED_OUT' ? 'the stock has gone out' : 'nothing to cancel'}`);
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.pulloutSlip.updateMany({ where: { id: slip.id, status: slip.status }, data: { status: 'CANCELLED', cancelReason: body.reason } });
      if (!claimed.count) throw badRequest(`${slip.number} changed a moment ago — reload to see where it stands`);
      if (slip.status === 'PENDING_APPROVAL') await cancelOpenRequest(DOC, slip.id, tx, `cancelled by ${me.name}: ${body.reason}`, me.id);
    });
    await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'CANCELLED', summary: `${slip.number} cancelled — ${body.reason}` }, req);
    res.json({ ok: true, status: 'CANCELLED' });
  }),
);

/**
 * A draft or a CANCELLED slip is deleted (2026-10-19, the owner's call):
 * nothing went out on either. The delete right, and whoever may change it;
 * its files go after the commit.
 */
pulloutRoutes.delete(
  '/:id',
  require_('gchain.pullout_slips.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const slip = await prisma.pulloutSlip.findUnique({ where: { id: req.params.id } });
    if (!slip) throw notFound('Pull-out slip not found');
    assertMayDelete(me, slip.preparedById, slip.number);
    if (slip.status !== 'DRAFT' && slip.status !== 'CANCELLED') {
      throw badRequest(`Only a draft or a cancelled slip can be deleted — ${slip.number} is ${statusLabel(slip.status).toLowerCase()}`);
    }
    const gone = await deleteOrRefuse(slip.number, () =>
      prisma.pulloutSlip.deleteMany({ where: { id: slip.id, status: { in: ['DRAFT', 'CANCELLED'] } } }),
    );
    if (!gone.count) throw badRequest(`${slip.number} changed a moment ago — it stays on record`);
    await deleteAttachmentsOf(DOC, [slip.id]);
    await audit(
      { entityType: 'pullout_slip', entityId: slip.id, action: 'DELETED', summary: `Deleted ${slip.status === 'CANCELLED' ? 'cancelled' : 'draft'} ${slip.number}` },
      req,
    );
    res.json({ ok: true });
  }),
);

/**
 * The stock goes out, inside the caller's transaction (the slip already
 * claimed): every line at the warehouse's average as it stands, re-checked
 * against what is left on its source. A request's lines take their pulled
 * quantity, the request's commitment for them is released at its estimate,
 * and its status follows what is now covered; a project is charged INCURRED
 * and CONSUMED by budget line, the stock issue's rule.
 */
async function postPullout(tx: Prisma.TransactionClient, slipId: string, actorId: string) {
  const slip = await tx.pulloutSlip.findUniqueOrThrow({
    where: { id: slipId },
    include: { items: { include: { item: { select: { costCategoryId: true, name: true } } } }, request: { include: { items: true } } },
  });
  const prLines = new Map((slip.request?.items ?? []).map((i) => [i.id, i]));
  const incurred = new Map<string, number>();
  const release = new Map<string, number>();
  // The project's own stock: charged at receiving, so only CONSUMED is posted.
  const own = slip.kind === 'PROJECT_STOCK';
  for (const line of slip.items) {
    const move = {
      itemId: line.itemId,
      warehouseId: slip.warehouseId,
      quantity: num(line.quantity),
      sourceType: DOC,
      sourceId: slip.id,
      sourceNumber: slip.number,
      createdById: actorId,
    };
    if (own && !slip.jobId) throw badRequest(`${slip.number} names no project`);
    if (line.orderStock && !slip.salesOrderId) throw badRequest(`${slip.number} names no sales order`);
    const moved = own
      ? await issueProjectStock(tx, { ...move, jobId: slip.jobId! })
      : line.orderStock
        ? await issueOrderStock(tx, { ...move, salesOrderId: slip.salesOrderId! })
        : await issueStock(tx, move);
    await tx.pulloutItem.update({ where: { id: line.id }, data: { unitCost: D(moved.unitCost), amount: D(moved.amount) } });
    let category = line.costCategoryId ?? line.item.costCategoryId;
    if (slip.kind === 'PURCHASE_REQUEST' && line.sourceLineId) {
      const pr = prLines.get(line.sourceLineId);
      if (!pr) throw badRequest(`A line of ${slip.number} is no longer on its request`);
      const left = num(pr.quantity) - num(pr.orderedQty) - num(pr.pulledQty);
      if (num(line.quantity) > left + 0.0005) throw badRequest(`Only ${qty(Math.max(0, left))} ${pr.unit} of "${pr.name || pr.description}" is left on ${slip.request!.number}`);
      await tx.purchaseRequestItem.update({ where: { id: pr.id }, data: { pulledQty: D(num(pr.pulledQty) + num(line.quantity)) } });
      pr.pulledQty = D(num(pr.pulledQty) + num(line.quantity));
      category = pr.costCategoryId ?? category;
      if (category) release.set(category, (release.get(category) ?? 0) + cents(num(line.quantity) * num(pr.estimatedCost)));
    }
    // The sales order's own goods were the deal's cost when received: no project is charged for them again.
    if (slip.jobId && category && !line.orderStock) incurred.set(category, (incurred.get(category) ?? 0) + moved.amount);
  }
  if (slip.jobId) {
    if (slip.requestId) {
      for (const [costCategoryId, amount] of release) {
        if (amount > 0) {
          await releaseCommitment(tx, {
            jobId: slip.jobId,
            sourceType: 'purchase_request',
            sourceId: slip.requestId,
            costCategoryId,
            amount,
            reason: `Taken from stock on ${slip.number}`,
            createdById: actorId,
          });
        }
      }
    }
    for (const [costCategoryId, amount] of incurred) {
      for (const state of own ? (['CONSUMED'] as const) : (['INCURRED', 'CONSUMED'] as const)) {
        await postJobCost(tx, {
          jobId: slip.jobId,
          costCategoryId,
          state,
          amount,
          sourceType: DOC,
          sourceId: slip.id,
          sourceNumber: slip.number,
          description: own ? `Pulled out from the project's own stock — ${slip.number}` : `Pulled out from stock — ${slip.number}`,
          createdById: actorId,
        });
      }
    }
  }
  if (slip.request) {
    const items = [...prLines.values()];
    const covered = items.every((i) => num(i.orderedQty) + num(i.pulledQty) >= num(i.quantity) - 0.0005);
    await tx.purchaseRequest.update({ where: { id: slip.request.id }, data: { status: covered ? 'ORDERED' : 'PARTIALLY_ORDERED' } });
  }
}

/** Tells who asked — the sales order's owner or the request's requester — that the stock went out. */
async function tellPulledOut(slipId: string, actorId: string | null) {
  const slip = await loadSlip(slipId);
  if (!slip) return;
  // Who asked for it, and the owner of the document it answers — once each.
  const to = [...new Set([slip.requestedById, slip.salesOrder?.ownerId, slip.request?.requestedById].filter((u): u is string => !!u && u !== actorId))];
  for (const userId of to) {
    await notify({
      userId,
      type: 'pullout.done',
      title: `${slip.number} pulled out — ${slip.salesOrder?.number ?? slip.request?.number ?? PULLOUT_PURPOSES[purposeOf(slip)]}`,
      body: `${slip.items.length} line${slip.items.length === 1 ? '' : 's'} from ${slip.warehouse.name}${slip.receivedByName ? `, received by ${slip.receivedByName}` : ''}`,
      link: `/g-chain/pullout-slips/${slip.id}`,
    });
  }
}

/** Without a route (switched off), the preparer pulls it out at once — the Outgoing rule. */
pulloutRoutes.post(
  '/:id/pull-out',
  requireAny(EDIT_OWN, EDIT_ALL),
  handler(async (req, res) => {
    const me = currentUser(req);
    const slip = await loadSlip(req.params.id);
    if (!slip) throw notFound('Pull-out slip not found');
    if (!mayHandle(me, slip)) throw forbidden('This slip is someone else’s');
    if (slip.status !== 'DRAFT') throw badRequest(`${slip.number} is ${statusLabel(slip.status).toLowerCase()}`);
    if (await pickWorkflow(DOC, null, { requesterId: requesterOf(slip) })) {
      throw badRequest(`${slip.number} goes for approval — Submit for approval, and its approval pulls it out`);
    }
    await recheck(slip);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.pulloutSlip.updateMany({
        where: { id: slip.id, status: 'DRAFT', updatedAt: slip.updatedAt },
        data: { status: 'PULLED_OUT', releasedById: me.id, releasedAt: new Date() },
      });
      if (!claimed.count) throw badRequest(`${slip.number} was changed or pulled out a moment ago — reload to see where it stands`);
      await postPullout(tx, slip.id, me.id);
    });
    await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'EXECUTED', summary: `${slip.number} pulled out` }, req);
    await tellPulledOut(slip.id, me.id);
    res.json(await presentSlip((await loadSlip(slip.id))!, me));
  }),
);

/**
 * The route's decision. Approved: claims PENDING_APPROVAL → PULLED_OUT and
 * posts in the same transaction — once, whatever calls it twice — released
 * by the preparer at that instant. A shelf or a source that can no longer
 * honour it sends the slip back to a draft, said on its trail and by a bell,
 * never half posted. Returned or rejected: back to a draft. A decision that
 * finds the slip no longer pending changes nothing, and says so.
 */
export async function settlePullout(documentId: string, outcome: ApprovalOutcome) {
  const slip = await prisma.pulloutSlip.findUnique({ where: { id: documentId } });
  if (!slip) return;
  const notApplied = async (status: string) =>
    audit({
      entityType: 'pullout_slip',
      entityId: slip.id,
      action: outcome === 'APPROVED' ? 'APPROVED' : 'REJECTED',
      summary: `${slip.number} ${outcome.toLowerCase()} after it was ${status.toLowerCase().replace(/_/g, ' ')} — not applied`,
      actorName: 'system',
    });
  if (outcome !== 'APPROVED') {
    const back = await prisma.pulloutSlip.updateMany({ where: { id: slip.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
    if (!back.count) await notApplied(slip.status);
    return;
  }
  let posted = false;
  try {
    posted = await prisma.$transaction(async (tx) => {
      const claimed = await tx.pulloutSlip.updateMany({
        where: { id: slip.id, status: 'PENDING_APPROVAL' },
        data: { status: 'PULLED_OUT', releasedById: slip.preparedById, releasedAt: new Date() },
      });
      if (!claimed.count) return false;
      await postPullout(tx, slip.id, slip.preparedById);
      return true;
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'the stock could not be moved';
    const back = await prisma.pulloutSlip.updateMany({ where: { id: slip.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
    if (back.count) {
      await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'UPDATED', summary: `${slip.number} approved, but not pulled out — ${reason}; back to a draft`, actorName: 'system' });
      await notify({
        userId: slip.preparedById,
        type: 'warehouse.not_posted',
        title: `${slip.number} approved but not pulled out`,
        body: `${reason}. It is a draft again — change it and submit it again.`,
        link: `/g-chain/pullout-slips/${slip.id}`,
      });
    }
    return;
  }
  if (!posted) {
    const now = await prisma.pulloutSlip.findUnique({ where: { id: slip.id }, select: { status: true } });
    await notApplied(now?.status ?? slip.status);
    return;
  }
  await audit({ entityType: 'pullout_slip', entityId: slip.id, action: 'EXECUTED', summary: `${slip.number} pulled out — approved`, actorName: 'system' });
  await tellPulledOut(slip.id, null);
}

onApprovalSettled(DOC, async (request, outcome) => {
  await settlePullout(request.documentId, outcome);
});

/**
 * Pulled back after approval (2026-10-16, the owner's call): PULLED_OUT →
 * DRAFT, `postPullout` undone by movements of its own — the stock put back
 * at the cost each line left at, a request's pulled quantities and status
 * put back and its commitment restored by what the slip released, the
 * project's cost reversed. A request no longer open (cancelled meanwhile)
 * refuses it.
 */
onApprovalReopened(DOC, {
  may: async (actor, id) => {
    const slip = await prisma.pulloutSlip.findUnique({ where: { id }, select: { preparedById: true } });
    return !!slip && mayHandle(actor, slip);
  },
  reopen: async ({ documentId, tx, actor, reason }) => {
    const slip = await tx.pulloutSlip.findUnique({ where: { id: documentId }, include: { items: true, request: { include: { items: true } } } });
    if (!slip) throw notFound('Pull-out slip not found');
    if (slip.status !== 'PULLED_OUT') throw badRequest(`${slip.number} is ${statusLabel(slip.status).toLowerCase()} — only a pulled-out slip is pulled back`);
    if (slip.request && !['APPROVED', 'PARTIALLY_ORDERED', 'ORDERED'].includes(slip.request.status)) {
      throw badRequest(`${slip.request.number} is ${statusLabel(slip.request.status).toLowerCase()} — ${slip.number} cannot be pulled back`);
    }
    const claimed = await tx.pulloutSlip.updateMany({
      where: { id: slip.id, status: 'PULLED_OUT' },
      data: { status: 'DRAFT', releasedById: null, releasedAt: null },
    });
    if (!claimed.count) throw badRequest(`${slip.number} changed a moment ago — reload to see where it stands`);
    const why = `${slip.number} pulled back to draft by ${actor.name}: ${reason}`;
    const prLines = new Map((slip.request?.items ?? []).map((i) => [i.id, i]));
    for (const line of slip.items) {
      const back = {
        itemId: line.itemId,
        warehouseId: slip.warehouseId,
        quantity: num(line.quantity),
        unitCost: num(line.unitCost),
        sourceType: DOC,
        sourceId: slip.id,
        sourceNumber: slip.number,
        notes: why,
        createdById: actor.id,
      };
      if (slip.kind === 'PROJECT_STOCK' && slip.jobId) await receiveProjectStock(tx, { ...back, jobId: slip.jobId });
      else if (line.orderStock && slip.salesOrderId) await receiveOrderStock(tx, { ...back, salesOrderId: slip.salesOrderId });
      else await returnIssuedStock(tx, back);
      const pr = slip.kind === 'PURCHASE_REQUEST' && line.sourceLineId ? prLines.get(line.sourceLineId) : undefined;
      if (pr) {
        const left = Math.max(0, Math.round((num(pr.pulledQty) - num(line.quantity)) * 1000) / 1000);
        await tx.purchaseRequestItem.update({ where: { id: pr.id }, data: { pulledQty: D(left) } });
        pr.pulledQty = D(left);
      }
    }
    if (slip.request) {
      const items = [...prLines.values()];
      const none = items.every((i) => num(i.orderedQty) + num(i.pulledQty) < 0.0005);
      const covered = items.every((i) => num(i.orderedQty) + num(i.pulledQty) >= num(i.quantity) - 0.0005);
      await tx.purchaseRequest.update({ where: { id: slip.request.id }, data: { status: none ? 'APPROVED' : covered ? 'ORDERED' : 'PARTIALLY_ORDERED' } });
      await reverseJobCost(tx, {
        sourceType: 'purchase_request',
        sourceId: slip.request.id,
        states: ['COMMITTED'],
        description: `Taken from stock on ${slip.number}`,
        reason: why,
        createdById: actor.id,
      });
    }
    await reverseJobCost(tx, { sourceType: DOC, sourceId: slip.id, reason: why, sourceNumber: slip.number, createdById: actor.id });
  },
});

// The delivery receipt or photos: read as the slip is read, added while it
// is a draft or pending by whoever may move it on.
registerAttachmentGuard(
  'pullout_slip',
  async (user, id) => {
    if (can(user, VIEW)) return !!(await prisma.pulloutSlip.findUnique({ where: { id }, select: { id: true } }));
    if ((await prisma.pulloutSlip.count({ where: { id, OR: [{ requestedById: user.id }, { preparedById: user.id }] } })) > 0) return true;
    return mayDecide(user.id, DOC, [id]);
  },
  {
    write: async (user, id) => {
      const r = await prisma.pulloutSlip.findUnique({ where: { id }, select: { status: true, preparedById: true } });
      return !!r && (r.status === 'DRAFT' || r.status === 'PENDING_APPROVAL') && mayHandle(user, r);
    },
  },
);

registerSearch({
  kind: 'pullout_slip',
  label: 'Pull-out slips',
  permission: VIEW,
  async search(term, _user, limit) {
    const rows = await prisma.pulloutSlip.findMany({
      where: {
        OR: [
          { number: { contains: term, mode: 'insensitive' } },
          { salesOrder: { number: { contains: term, mode: 'insensitive' } } },
          { request: { number: { contains: term, mode: 'insensitive' } } },
          { destination: { contains: term, mode: 'insensitive' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        number: true,
        status: true,
        kind: true,
        purpose: true,
        destination: true,
        salesOrder: { select: { number: true, customer: { select: { name: true } } } },
        request: { select: { number: true } },
      },
    });
    return rows.map((r) => ({
      kind: 'pullout_slip',
      id: r.id,
      title: `${r.number} — ${r.salesOrder ? r.salesOrder.customer.name : (r.request?.number ?? PULLOUT_PURPOSES[purposeOf(r)])}`,
      subtitle: `${r.salesOrder ? `Against ${r.salesOrder.number}` : r.request ? `Against ${r.request.number}` : r.kind === 'PROJECT_STOCK' ? `Project stock` : `No source document${r.destination ? ` · ${r.destination}` : ''}`} · ${statusLabel(r.status)}`,
      link: `/g-chain/pullout-slips/${r.id}`,
    }));
  },
});
