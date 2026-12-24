import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { projectBudgetByLine, waitingDocuments } from './projectBudget';

/**
 * The project cost drilldown (2026-12-07, the owner's call after Builk's
 * "Project Cost Drilldown Report": "so it can easily check what is the total
 * budget available and what cost allocated or request link to it"; his
 * answers: pending purchase requests count under Requested, the product
 * group heads the items, the Budget Monitoring View All right, and the
 * declared value with the supplier's price beside it).
 *
 * Budget line → product group → item, every item naming its document. Two
 * columns per item, as Builk's: AMOUNT is the document line in full, and
 * ALLOCATED is what that line holds on the budget line NOW — the document's
 * net ledger figure (COMMITTED, INCURRED, CONSUMED; releases are negative
 * rows on the same document, so they net out) or its REQUESTED figure
 * (`requestedByLine()`'s documents, one by one), spread over its lines in
 * proportion (a purchase request's by what is still to receive). The
 * allocations of a document add up to its own figure to the centavo, so each
 * budget line's items add up to Budget Monitoring's Committed, Incurred,
 * Consumed and Requested for that line (verify-delivery asserts it).
 *
 * Nothing is stored: every figure is read off the ledger and the documents.
 * A date range narrows the LEDGER rows by when they happened and a requested
 * document by when it was raised; a line's budget and available stay whole.
 */

const num = (v: Prisma.Decimal | number | null | undefined) => (v == null ? 0 : Number(v));
const toCents = (n: number) => Math.round(n * 100);
const fromCents = (c: number) => c / 100;

export type DrillStage = 'REQUESTED' | 'COMMITTED' | 'INCURRED' | 'CONSUMED';

export interface DrillItem {
  key: string;
  stage: DrillStage;
  productGroup: string | null;
  name: string;
  partNumber: string | null;
  description: string | null;
  quantity: number | null;
  unit: string | null;
  /** The declared unit cost — what the budget subtracts. */
  unitCost: number | null;
  /** The document line in full. */
  amount: number;
  /** What it holds on this budget line now. */
  allocated: number;
  date: string;
  by: string | null;
  supplier: string | null;
  /** The supplier's own figure where it differs from the declared value. */
  note: string | null;
  doc: { type: string; id: string | null; number: string | null; label: string };
}

export interface DrillLine {
  id: string;
  code: string;
  name: string;
  budgeted: number;
  committed: number;
  incurred: number;
  consumed: number;
  requested: number;
  available: number;
  /** The items' allocations by stage (in the range, when one is given). */
  shown: { committed: number; incurred: number; consumed: number; requested: number };
  documents: number;
  items: DrillItem[];
}

/** A document's own line, before it is allocated. */
interface Src {
  categoryId: string | null;
  productGroup: string | null;
  name: string;
  partNumber: string | null;
  description: string | null;
  quantity: number | null;
  unit: string | null;
  unitCost: number | null;
  amount: number;
  /** What the allocation is spread by (the amount, unless said). */
  weight?: number;
  supplier?: string | null;
  note?: string | null;
}

interface Head {
  number: string | null;
  label: string;
  by: string | null;
  supplier: string | null;
  date: Date;
  /** Requested: the stage figure is all on one line, unless split. */
}

const DOC_WORDS: Record<string, string> = {
  purchase_request: 'Purchase request',
  purchase_order: 'Purchase order',
  receiving: 'Incoming report',
  stock_issue: 'Outgoing slip',
  pullout_slip: 'Pull-out slip',
  expense_claim: 'Reimbursement',
  budget_request: 'Budget request',
  supplier_bill: 'Supplier bill',
  cash_advance: 'Cash advance',
  overtime_request: 'Overtime',
  borrow_slip: 'Borrow slip',
};
export const docWords = (type: string) => DOC_WORDS[type] ?? type.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const ITEM_SELECT = { name: true, partNumber: true, productGroup: true } as const;
const personName = (e: { firstName: string; lastName: string; suffix?: string | null }) => [e.firstName, e.lastName, e.suffix].filter(Boolean).join(' ');

/**
 * Spread `total` centavos over the weights, exactly: each its share rounded
 * down, the remainder a centavo at a time to the largest fractions. All
 * weights zero → by the amounts; still zero → all on the first.
 */
export function spreadCents(total: number, weights: number[]): number[] {
  if (!weights.length) return [];
  const w = weights.map((x) => Math.max(0, x));
  const sum = w.reduce((s, x) => s + x, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const raw = w.map((x) => (abs * x) / sum);
  const out = raw.map((r) => Math.floor(r));
  let left = abs - out.reduce((s, x) => s + x, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k].i] += 1;
  return out.map((x) => x * sign);
}

// ── Loading the documents' own lines, by type, a query each ──────────────────

async function loadDocs(ids: Map<string, Set<string>>): Promise<Map<string, { head: Head; lines: Src[] }>> {
  const out = new Map<string, { head: Head; lines: Src[] }>();
  const key = (type: string, id: string) => `${type}|${id}`;
  const list = (type: string) => [...(ids.get(type) ?? [])];
  const tasks: Promise<void>[] = [];

  const pr = list('purchase_request');
  if (pr.length)
    tasks.push(
      prisma.purchaseRequest
        .findMany({
          where: { id: { in: pr } },
          select: {
            id: true, number: true, purpose: true, preferredSupplier: true, createdAt: true,
            requestedBy: { select: { name: true } },
            items: {
              orderBy: { sortOrder: 'asc' },
              select: {
                costCategoryId: true, name: true, partNumber: true, description: true, quantity: true, unit: true,
                estimatedCost: true, estimatedAmount: true, pulledQty: true,
                item: { select: ITEM_SELECT },
                orderItems: { select: { receivedQty: true, unitPrice: true, order: { select: { status: true, currency: true, supplier: { select: { name: true } } } } } },
              },
            },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('purchase_request', r.id), {
              head: { number: r.number, label: r.purpose, by: r.requestedBy.name, supplier: r.preferredSupplier, date: r.createdAt },
              lines: r.items.map((i) => {
                const live = i.orderItems.filter((o) => o.order.status !== 'CANCELLED');
                const received = live.reduce((s, o) => s + num(o.receivedQty), 0);
                const toCome = Math.max(0, num(i.quantity) - received - num(i.pulledQty));
                const ordered = live[0];
                const est = num(i.estimatedCost);
                return {
                  categoryId: i.costCategoryId,
                  productGroup: i.item?.productGroup ?? null,
                  name: i.name ?? i.item?.name ?? i.description,
                  partNumber: i.partNumber ?? i.item?.partNumber ?? null,
                  description: i.name ? i.description : null,
                  quantity: num(i.quantity),
                  unit: i.unit,
                  unitCost: est,
                  amount: num(i.estimatedAmount),
                  weight: toCome * est,
                  supplier: ordered?.order.supplier.name ?? null,
                  note: ordered && Math.abs(num(ordered.unitPrice) - est) >= 0.005 ? `Ordered at ${ordered.order.currency} ${num(ordered.unitPrice).toFixed(2)} a unit` : null,
                } satisfies Src;
              }),
            });
        }),
    );

  const po = list('purchase_order');
  if (po.length)
    tasks.push(
      prisma.purchaseOrder
        .findMany({
          where: { id: { in: po } },
          select: {
            id: true, number: true, notes: true, orderDate: true, currency: true, exchangeRate: true,
            createdBy: { select: { name: true } }, supplier: { select: { name: true } },
            items: { orderBy: { sortOrder: 'asc' }, select: { costCategoryId: true, name: true, partNumber: true, description: true, quantity: true, unit: true, unitPrice: true, amount: true, receivedQty: true, item: { select: ITEM_SELECT } } },
          },
        })
        .then((rows) => {
          for (const r of rows) {
            const rate = r.currency === 'PHP' ? 1 : num(r.exchangeRate) || 1;
            out.set(key('purchase_order', r.id), {
              head: { number: r.number, label: `Order from ${r.supplier.name}`, by: r.createdBy.name, supplier: r.supplier.name, date: r.orderDate },
              lines: r.items.map((i) => ({
                categoryId: i.costCategoryId,
                productGroup: i.item?.productGroup ?? null,
                name: i.name ?? i.item?.name ?? i.description,
                partNumber: i.partNumber ?? i.item?.partNumber ?? null,
                description: i.name ? i.description : null,
                quantity: num(i.quantity),
                unit: i.unit,
                unitCost: Math.round(num(i.unitPrice) * rate * 100) / 100,
                amount: Math.round(num(i.amount) * rate * 100) / 100,
                weight: Math.max(0, num(i.quantity) - num(i.receivedQty)) * num(i.unitPrice),
                supplier: r.supplier.name,
                note: r.currency === 'PHP' ? null : `${r.currency} ${num(i.unitPrice).toFixed(2)} a unit`,
              })),
            });
          }
        }),
    );

  const rr = list('receiving');
  if (rr.length)
    tasks.push(
      prisma.receiving
        .findMany({
          where: { id: { in: rr } },
          select: {
            id: true, number: true, receivedDate: true, sourceName: true,
            receivedBy: { select: { name: true } }, supplier: { select: { name: true } },
            order: { select: { number: true, supplier: { select: { name: true } } } },
            items: {
              select: {
                itemId: true, partNumber: true, description: true, unit: true, productGroup: true, quantity: true, unitCost: true,
                item: { select: ITEM_SELECT },
                orderItem: { select: { costCategoryId: true, name: true, unit: true, requestItem: { select: { estimatedCost: true, costCategoryId: true } } } },
              },
            },
          },
        })
        .then((rows) => {
          for (const r of rows) {
            const supplier = r.order?.supplier.name ?? r.supplier?.name ?? r.sourceName ?? null;
            out.set(key('receiving', r.id), {
              head: { number: r.number, label: r.order ? `Received on ${r.order.number}` : 'Received', by: r.receivedBy.name, supplier, date: r.receivedDate },
              lines: r.items.map((i) => {
                const declared = i.orderItem?.requestItem ? num(i.orderItem.requestItem.estimatedCost) : num(i.unitCost);
                const cost = num(i.unitCost);
                return {
                  categoryId: i.orderItem?.requestItem?.costCategoryId ?? i.orderItem?.costCategoryId ?? null,
                  productGroup: i.item?.productGroup ?? i.productGroup ?? null,
                  name: i.orderItem?.name ?? i.item?.name ?? i.description ?? 'Item',
                  partNumber: i.partNumber ?? i.item?.partNumber ?? null,
                  description: i.description && i.description !== (i.orderItem?.name ?? i.item?.name) ? i.description : null,
                  quantity: num(i.quantity),
                  unit: i.unit ?? i.orderItem?.unit ?? null,
                  unitCost: declared,
                  amount: Math.round(num(i.quantity) * declared * 100) / 100,
                  supplier,
                  note: Math.abs(cost - declared) >= 0.005 ? `Supplier cost PHP ${cost.toFixed(2)} a unit` : null,
                } satisfies Src;
              }),
            });
          }
        }),
    );

  const si = list('stock_issue');
  if (si.length)
    tasks.push(
      prisma.stockIssue
        .findMany({
          where: { id: { in: si } },
          select: {
            id: true, number: true, purpose: true, issueDate: true, issuedBy: { select: { name: true } },
            items: { orderBy: { sortOrder: 'asc' }, select: { costCategoryId: true, quantity: true, unitCost: true, amount: true, item: { select: { ...ITEM_SELECT, unit: true } } } },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('stock_issue', r.id), {
              head: { number: r.number, label: r.purpose, by: r.issuedBy.name, supplier: null, date: r.issueDate },
              lines: r.items.map((i) => ({
                categoryId: i.costCategoryId,
                productGroup: i.item.productGroup,
                name: i.item.name,
                partNumber: i.item.partNumber,
                description: null,
                quantity: num(i.quantity),
                unit: i.item.unit,
                unitCost: num(i.unitCost),
                amount: num(i.amount),
              })),
            });
        }),
    );

  const ps = list('pullout_slip');
  if (ps.length)
    tasks.push(
      prisma.pulloutSlip
        .findMany({
          where: { id: { in: ps } },
          select: {
            id: true, number: true, pulloutDate: true, reason: true, preparedBy: { select: { name: true } },
            items: { orderBy: { sortOrder: 'asc' }, select: { quantity: true, unitCost: true, amount: true, costCategoryId: true, item: { select: { ...ITEM_SELECT, unit: true } } } },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('pullout_slip', r.id), {
              head: { number: r.number, label: r.reason ?? 'Pulled out from stock', by: r.preparedBy.name, supplier: null, date: r.pulloutDate },
              lines: r.items.map((i) => ({
                categoryId: i.costCategoryId,
                productGroup: i.item.productGroup,
                name: i.item.name,
                partNumber: i.item.partNumber,
                description: null,
                quantity: num(i.quantity),
                unit: i.item.unit,
                unitCost: num(i.unitCost),
                amount: num(i.amount),
              })),
            });
        }),
    );

  const ec = list('expense_claim');
  if (ec.length)
    tasks.push(
      prisma.expenseClaim
        .findMany({
          where: { id: { in: ec } },
          select: {
            id: true, number: true, purpose: true, claimDate: true, split: true, costCategoryId: true, claimedBy: { select: { name: true } },
            lines: { orderBy: { sortOrder: 'asc' }, select: { description: true, vendor: true, receiptNo: true, amount: true, costCategoryId: true } },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('expense_claim', r.id), {
              head: { number: r.number, label: r.purpose, by: r.claimedBy.name, supplier: null, date: r.claimDate },
              lines: r.lines.map((l) => ({
                categoryId: r.split ? l.costCategoryId : r.costCategoryId,
                productGroup: null,
                name: l.description,
                partNumber: null,
                description: l.receiptNo ? `Receipt ${l.receiptNo}` : null,
                quantity: null,
                unit: null,
                unitCost: null,
                amount: num(l.amount),
                supplier: l.vendor,
              })),
            });
        }),
    );

  const br = list('budget_request');
  if (br.length)
    tasks.push(
      prisma.budgetRequest
        .findMany({
          where: { id: { in: br } },
          select: {
            id: true, number: true, reason: true, createdAt: true, split: true, costCategoryId: true, amount: true, requestedBy: { select: { name: true } },
            items: { orderBy: { sortOrder: 'asc' }, select: { name: true, description: true, quantity: true, unit: true, unitCost: true, amount: true, costCategoryId: true } },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('budget_request', r.id), {
              head: { number: r.number, label: r.reason, by: r.requestedBy.name, supplier: null, date: r.createdAt },
              lines: r.items.length
                ? r.items.map((i) => ({
                    categoryId: r.split ? i.costCategoryId : r.costCategoryId,
                    productGroup: null,
                    name: i.name,
                    partNumber: null,
                    description: i.description,
                    quantity: num(i.quantity),
                    unit: i.unit,
                    unitCost: num(i.unitCost),
                    amount: num(i.amount),
                  }))
                : [{ categoryId: r.costCategoryId, productGroup: null, name: r.reason, partNumber: null, description: null, quantity: null, unit: null, unitCost: null, amount: num(r.amount) }],
            });
        }),
    );

  const ca = list('cash_advance');
  if (ca.length)
    tasks.push(
      prisma.cashAdvance
        .findMany({
          where: { id: { in: ca } },
          select: {
            id: true, number: true, purpose: true, requestDate: true, costCategoryId: true, amount: true, requestedBy: { select: { name: true } },
            items: { orderBy: { sortOrder: 'asc' }, select: { name: true, description: true, quantity: true, unit: true, unitCost: true, amount: true } },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('cash_advance', r.id), {
              head: { number: r.number, label: r.purpose, by: r.requestedBy.name, supplier: null, date: r.requestDate },
              lines: r.items.length
                ? r.items.map((i) => ({ categoryId: r.costCategoryId, productGroup: null, name: i.name, partNumber: null, description: i.description, quantity: num(i.quantity), unit: i.unit, unitCost: num(i.unitCost), amount: num(i.amount) }))
                : [{ categoryId: r.costCategoryId, productGroup: null, name: r.purpose, partNumber: null, description: null, quantity: null, unit: null, unitCost: null, amount: num(r.amount) }],
            });
        }),
    );

  const sb = list('supplier_bill');
  if (sb.length)
    tasks.push(
      prisma.supplierBill
        .findMany({
          where: { id: { in: sb } },
          select: {
            id: true, number: true, supplierInvoiceNo: true, billDate: true, costCategoryId: true,
            supplier: { select: { name: true } }, createdBy: { select: { name: true } },
            lines: { orderBy: { sortOrder: 'asc' }, select: { description: true, quantity: true, unitPrice: true, amount: true } },
          },
        })
        .then((rows) => {
          for (const r of rows)
            out.set(key('supplier_bill', r.id), {
              head: { number: r.number, label: r.supplierInvoiceNo ? `Invoice ${r.supplierInvoiceNo}` : `Bill from ${r.supplier.name}`, by: r.createdBy.name, supplier: r.supplier.name, date: r.billDate },
              lines: r.lines.map((l) => ({ categoryId: r.costCategoryId, productGroup: null, name: l.description, partNumber: null, description: null, quantity: num(l.quantity), unit: null, unitCost: num(l.unitPrice), amount: num(l.amount), supplier: r.supplier.name })),
            });
        }),
    );

  const ot = list('overtime_request');
  if (ot.length)
    tasks.push(
      prisma.overtimeRequest
        .findMany({
          where: { id: { in: ot } },
          // Never the rate: the posted amount alone (Phase 4's rule).
          select: { id: true, number: true, date: true, reason: true, actualHours: true, estimatedHours: true, amount: true, costCategoryId: true, employee: { select: { firstName: true, lastName: true, suffix: true } } },
        })
        .then((rows) => {
          for (const r of rows) {
            const who = personName(r.employee);
            out.set(key('overtime_request', r.id), {
              head: { number: r.number, label: r.reason, by: who, supplier: null, date: r.date },
              lines: [{ categoryId: r.costCategoryId, productGroup: null, name: `Overtime — ${who}`, partNumber: null, description: r.reason, quantity: num(r.actualHours ?? r.estimatedHours), unit: 'hrs', unitCost: null, amount: num(r.amount) }],
            });
          }
        }),
    );

  await Promise.all(tasks);
  return out;
}

// ── The drilldown ────────────────────────────────────────────────────────────

export interface DrilldownOptions {
  costCategoryId?: string;
  /** Manila day keys, both inclusive. */
  from?: Date;
  to?: Date;
}

export async function projectCostDrilldown(jobId: string, opts: DrilldownOptions = {}) {
  const at: Prisma.DateTimeFilter | undefined = opts.from || opts.to ? { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lte: opts.to } : {}) } : undefined;
  const [pool, groups, waiting] = await Promise.all([
    projectBudgetByLine(jobId),
    prisma.jobCostEntry.groupBy({
      by: ['costCategoryId', 'state', 'sourceType', 'sourceId', 'sourceNumber'],
      where: {
        jobId,
        state: { in: ['COMMITTED', 'INCURRED', 'CONSUMED'] },
        ...(opts.costCategoryId ? { costCategoryId: opts.costCategoryId } : {}),
        ...(at ? { occurredAt: at } : {}),
      },
      _sum: { amount: true },
      _max: { occurredAt: true, description: true },
    }),
    waitingDocuments(jobId),
  ]);

  // Every document named, by type.
  const ids = new Map<string, Set<string>>();
  const note = (type: string, id: string | null) => {
    if (!id) return;
    if (!ids.has(type)) ids.set(type, new Set());
    ids.get(type)!.add(id);
  };
  for (const g of groups) note(g.sourceType, g.sourceId);
  const waits = waiting.filter((w) => (!opts.costCategoryId || w.categoryId === opts.costCategoryId) && (!opts.from || w.date >= opts.from) && (!opts.to || w.date <= opts.to));
  for (const w of waits) note(w.type, w.id);
  const docs = await loadDocs(ids);

  // A movement on a line: its stage, its document, its cents.
  interface Move {
    stage: DrillStage;
    categoryId: string;
    type: string;
    id: string | null;
    number: string | null;
    cents: number;
    date: Date;
    description: string | null;
  }
  const moves: Move[] = [];
  for (const g of groups) {
    const cents = toCents(num(g._sum.amount));
    if (cents === 0) continue;
    moves.push({ stage: g.state as DrillStage, categoryId: g.costCategoryId, type: g.sourceType, id: g.sourceId, number: g.sourceNumber, cents, date: g._max.occurredAt ?? new Date(), description: g._max.description });
  }
  for (const w of waits) moves.push({ stage: 'REQUESTED', categoryId: w.categoryId, type: w.type, id: w.id, number: null, cents: w.cents, date: w.date, description: null });

  const itemsByLine = new Map<string, DrillItem[]>();
  const docsByLine = new Map<string, Set<string>>();
  for (const m of moves) {
    const doc = m.id ? docs.get(`${m.type}|${m.id}`) : undefined;
    // The document's lines on THIS budget line, else all of them (a document
    // charged to one line whose lines name none).
    let lines = doc?.lines ?? [];
    if (lines.some((l) => l.categoryId)) {
      const mine = lines.filter((l) => l.categoryId === m.categoryId);
      lines = mine.length ? mine : lines;
    }
    if (!lines.length)
      lines = [{ categoryId: m.categoryId, productGroup: null, name: m.description ?? docWords(m.type), partNumber: null, description: null, quantity: null, unit: null, unitCost: null, amount: fromCents(m.cents) }];
    let weights = lines.map((l) => l.weight ?? l.amount);
    if (weights.every((w) => w <= 0)) weights = lines.map((l) => l.amount);
    const shares = spreadCents(m.cents, weights);
    const head = doc?.head;
    const docRef = { type: m.type, id: m.id, number: head?.number ?? m.number, label: docWords(m.type) };
    const list = itemsByLine.get(m.categoryId) ?? [];
    lines.forEach((l, i) => {
      // A line holding nothing of a document that holds something stays off.
      if (shares[i] === 0 && lines.length > 1) return;
      list.push({
        key: `${m.stage}|${m.type}|${m.id ?? m.number}|${i}`,
        stage: m.stage,
        productGroup: l.productGroup,
        name: l.name,
        partNumber: l.partNumber,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        unitCost: l.unitCost,
        amount: l.amount,
        allocated: fromCents(shares[i]),
        date: (m.stage === 'REQUESTED' ? (head?.date ?? m.date) : m.date).toISOString(),
        by: head?.by ?? null,
        supplier: l.supplier ?? head?.supplier ?? null,
        note: l.note ?? null,
        doc: docRef,
      });
    });
    itemsByLine.set(m.categoryId, list);
    if (!docsByLine.has(m.categoryId)) docsByLine.set(m.categoryId, new Set());
    docsByLine.get(m.categoryId)!.add(`${m.type}|${m.id ?? m.number}`);
  }

  const groupOrder = (g: string | null) => (g == null ? '￿' : g.toLowerCase());
  const lines: DrillLine[] = pool.lines
    .filter((l) => (opts.costCategoryId ? l.id === opts.costCategoryId : l.budgeted || l.committed || l.incurred || l.consumed || l.requested || itemsByLine.has(l.id)))
    .map((l) => {
      const items = (itemsByLine.get(l.id) ?? []).sort(
        (a, b) => groupOrder(a.productGroup).localeCompare(groupOrder(b.productGroup)) || b.date.localeCompare(a.date) || a.key.localeCompare(b.key),
      );
      const sum = (stage: DrillStage) => fromCents(items.filter((i) => i.stage === stage).reduce((s, i) => s + toCents(i.allocated), 0));
      return {
        id: l.id,
        code: l.code,
        name: l.name,
        budgeted: l.budgeted,
        committed: l.committed,
        incurred: l.incurred,
        consumed: l.consumed,
        requested: l.requested,
        available: l.available,
        shown: { committed: sum('COMMITTED'), incurred: sum('INCURRED'), consumed: sum('CONSUMED'), requested: sum('REQUESTED') },
        documents: docsByLine.get(l.id)?.size ?? 0,
        items,
      };
    });
  return { lines, total: pool.total, ranged: !!at };
}
