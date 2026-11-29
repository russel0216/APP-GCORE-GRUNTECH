import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { handler, listQuery, listResult, idsFilter, orderBy, type ListQuery } from '../http/kit';
import { authenticate, require_ } from '../auth/middleware';
import { audit } from '../shared/audit';
import { manilaDayEnd, manilaDayStart } from '../shared/day';
import { itemSearchWhere } from '../shared/itemSearch';
import { LIST_CAP, choice, filterDay, listReference, rangeNamed, sendListPdf } from '../shared/listPaper';
import { companyCurrency, formatAmount, formatQuantity, formatShortDate, renderDocument } from '../shared/pdf';

/**
 * G-CHAIN › Warehouse › Stock Availability (2026-11-29, the owner's call: a
 * Gas Ion employee checks whether Gruntech has stock they can buy; his
 * answers: "Company stock only, and movement" and "they should see selling
 * price also").
 *
 * READ ONLY, and built to be shown to someone outside the company: what the
 * COMPANY holds (never a project's, a sales order's or a quotation's own
 * goods), each item's SELLING price (`Item.listPrice`) and the company
 * stock's movements. Nothing here carries a cost, a stock value, a supplier,
 * a customer, a document number or a colleague's name — every query below is
 * a strict `select`, never an `include`, so a column added to Item or to a
 * movement later does not leak by itself. verify-chain reads the response
 * bytes for the cost keys.
 */
export const stockAvailabilityRoutes = Router();
stockAvailabilityRoutes.use(authenticate, require_('gchain.stock_availability.view_all'));

const num = (v: unknown) => Number(v ?? 0);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

const YES_NO = { yes: 'yes', no: 'no' } as const;
const DIRECTIONS = { in: 'in', out: 'out' } as const;

/** Company stock only: no project, sales order or quotation behind the movement. */
const COMPANY_MOVES: Prisma.InventoryTransactionWhereInput = { jobId: null, salesOrderId: null, quotationId: null };

const ITEM_SELECT = {
  id: true,
  code: true,
  partNumber: true,
  name: true,
  description: true,
  brand: true,
  productGroup: true,
  unit: true,
  photoId: true,
  listPrice: true,
  listPriceCurrency: true,
  listPriceAsOf: true,
} as const;

/**
 * What the company can hand over, per item: on the shelf less what is out on
 * loan, across its warehouses (the "delivered to site" place holds only
 * project goods and is left out).
 */
async function availableByItem(itemIds?: string[]): Promise<Map<string, number>> {
  const rows = await prisma.inventoryBalance.findMany({
    where: { warehouse: { isSite: false }, ...(itemIds ? { itemId: { in: itemIds } } : {}) },
    select: { itemId: true, quantity: true, borrowedQty: true },
  });
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.itemId, round3((out.get(r.itemId) ?? 0) + num(r.quantity) - num(r.borrowedQty)));
  return out;
}

function groupBrand(q: ListQuery): Prisma.ItemWhereInput[] {
  const f = q.filters;
  const and: Prisma.ItemWhereInput[] = [];
  if (f.group) and.push(f.group === 'none' ? { OR: [{ productGroup: null }, { productGroup: '' }] } : { productGroup: { equals: f.group, mode: 'insensitive' } });
  if (f.brand) and.push(f.brand === 'none' ? { OR: [{ brand: null }, { brand: '' }] } : { brand: { equals: f.brand, mode: 'insensitive' } });
  return and;
}

/** The catalogue as the screen filters it: active, stocked items. `base` leaves the In stock filter out, for the cards. */
async function stockWhere(q: ListQuery): Promise<{ base: Prisma.ItemWhereInput; where: Prisma.ItemWhereInput; available: Map<string, number> }> {
  const f = q.filters;
  const and: Prisma.ItemWhereInput[] = [{ isActive: true, isStocked: true }, ...groupBrand(q)];
  const search = itemSearchWhere(q.search);
  if (search) and.push(search);
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  const priced = choice(f.priced, YES_NO, 'Selling price', (v) => (v === 'yes' ? 'Has one' : 'None yet'));
  if (priced) and.push({ listPrice: priced === 'yes' ? { not: null } : null });
  const base: Prisma.ItemWhereInput = { AND: and };

  const available = await availableByItem();
  const inStock = [...available].filter(([, n]) => n > 0).map(([id]) => id);
  const onHand = choice(f.onHand, YES_NO, 'In stock', (v) => (v === 'yes' ? 'In stock' : 'Not in stock'));
  const where: Prisma.ItemWhereInput = onHand ? { AND: [...and, onHand === 'yes' ? { id: { in: inStock } } : { id: { notIn: inStock } }] } : base;
  return { base, where, available };
}

type ItemRow = Prisma.ItemGetPayload<{ select: typeof ITEM_SELECT }>;

function present(item: ItemRow, available: Map<string, number>, currency: string) {
  const qty = Math.max(0, available.get(item.id) ?? 0);
  return {
    id: item.id,
    code: item.code,
    partNumber: item.partNumber,
    name: item.name,
    description: item.description && item.description !== item.name ? item.description : null,
    brand: item.brand,
    productGroup: item.productGroup,
    unit: item.unit,
    photoId: item.photoId,
    available: qty,
    inStock: qty > 0,
    // The SELLING price — a price, never a cost. None set: sales quotes it.
    sellingPrice: item.listPrice == null ? null : num(item.listPrice),
    currency: item.listPrice == null ? null : item.listPriceCurrency || currency,
    priceAsOf: item.listPriceAsOf,
  };
}

const SORTABLE = ['name', 'partNumber', 'brand', 'productGroup', 'listPrice', 'code'];

/** What the filters offer: the product groups and brands of the items the company stocks. */
stockAvailabilityRoutes.get(
  '/options',
  handler(async (_req, res) => {
    const stocked: Prisma.ItemWhereInput = { isActive: true, isStocked: true };
    const [brands, groups] = await Promise.all([
      prisma.item.findMany({ where: { ...stocked, brand: { not: null } }, distinct: ['brand'], select: { brand: true }, orderBy: { brand: 'asc' } }),
      prisma.item.findMany({ where: { ...stocked, productGroup: { not: null } }, distinct: ['productGroup'], select: { productGroup: true }, orderBy: { productGroup: 'asc' } }),
    ]);
    res.json({
      brands: brands.map((b) => b.brand!).filter((b) => b.trim()),
      groups: groups.map((g) => g.productGroup!).filter((g) => g.trim()),
    });
  }),
);

/** The movements' item filter: pick as you type, and the name behind an id in the address. */
stockAvailabilityRoutes.get(
  '/items',
  handler(async (req, res) => {
    const label = (i: { code: string; name: string; partNumber: string | null }) => `${i.name}${i.partNumber ? ` — ${i.partNumber}` : ''} (${i.code})`;
    const select = { id: true, code: true, name: true, partNumber: true } as const;
    if (typeof req.query.id === 'string' && req.query.id) {
      const item = await prisma.item.findFirst({ where: { id: req.query.id, isStocked: true }, select });
      res.json(item ? [{ value: item.id, label: label(item) }] : []);
      return;
    }
    const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const search = itemSearchWhere(term);
    const items = await prisma.item.findMany({
      where: { AND: [{ isActive: true, isStocked: true }, ...(search ? [search] : [])] },
      select,
      orderBy: { name: 'asc' },
      take: 20,
    });
    res.json(items.map((i) => ({ value: i.id, label: label(i) })));
  }),
);

// ── Movements of the company's stock ─────────────────────────────────────────

function movementWhere(q: ListQuery): Prisma.InventoryTransactionWhereInput {
  const f = q.filters;
  const and: Prisma.InventoryTransactionWhereInput[] = [COMPANY_MOVES, { warehouse: { isSite: false } }];
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  const search = itemSearchWhere(q.search);
  if (search) and.push({ item: search });
  if (f.itemId) and.push({ itemId: f.itemId });
  const item = groupBrand(q);
  if (item.length) and.push({ item: { AND: item } });
  const from = filterDay(f.from, 'From');
  const to = filterDay(f.to, 'To');
  if (from || to) and.push({ occurredAt: { ...(from ? { gte: manilaDayStart(from) } : {}), ...(to ? { lte: manilaDayEnd(to) } : {}) } });
  const direction = choice(f.direction, DIRECTIONS, 'Direction', (v) => (v === 'in' ? 'In' : 'Out'));
  if (direction) and.push({ quantity: direction === 'in' ? { gt: 0 } : { lt: 0 } });
  return { AND: and };
}

/** How a movement is named to someone outside: what happened, never the document or the party. */
const MOVE_WORDS: Record<string, string> = { RECEIPT: 'Received', ISSUE: 'Released', BORROW: 'Lent out', RETURN: 'Returned', ADJUSTMENT: 'Adjustment' };

async function movementRows(where: Prisma.InventoryTransactionWhereInput, q: ListQuery, take: number, skip: number) {
  const rows = await prisma.inventoryTransaction.findMany({
    where,
    orderBy: [{ occurredAt: q.sort === 'occurredAt' ? q.dir : 'desc' }, { id: 'desc' }],
    take,
    skip,
    select: {
      id: true,
      occurredAt: true,
      type: true,
      quantity: true,
      balanceAfter: true,
      item: { select: { id: true, code: true, name: true, partNumber: true, brand: true, productGroup: true, unit: true } },
    },
  });
  return rows.map((r) => {
    const quantity = num(r.quantity);
    const after = num(r.balanceAfter);
    return {
      id: r.id,
      occurredAt: r.occurredAt,
      type: r.type,
      what: MOVE_WORDS[r.type] ?? 'Movement',
      item: r.item,
      quantity,
      balanceBefore: round3(after - quantity),
      balanceAfter: after,
    };
  });
}

stockAvailabilityRoutes.get(
  '/movements',
  handler(async (req, res) => {
    const q = listQuery(req);
    const where = movementWhere(q);
    const [rows, total, items, into, out] = await Promise.all([
      movementRows(where, q, q.pageSize, (q.page - 1) * q.pageSize),
      prisma.inventoryTransaction.count({ where }),
      prisma.inventoryTransaction.groupBy({ by: ['itemId'], where }),
      prisma.inventoryTransaction.count({ where: { AND: [where, { quantity: { gt: 0 } }] } }),
      prisma.inventoryTransaction.count({ where: { AND: [where, { quantity: { lt: 0 } }] } }),
    ]);
    res.json({ ...listResult(rows, total, q), summary: { items: items.length, in: into, out } });
  }),
);

// ── On paper ────────────────────────────────────────────────────────────────

const when = (at: Date) => `${formatShortDate(at)} ${at.toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit' })}`;
const sign = (n: number) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${formatQuantity(Math.abs(n))}`;

/** Either list as the screen filters it (`?view=movements` for the movements), or the rows ticked. */
stockAvailabilityRoutes.get(
  '/pdf',
  handler(async (req, res) => {
    const q = listQuery(req);
    const f = q.filters;
    const view = choice(f.view, { stock: 'stock', movements: 'movements' } as const, 'View') ?? 'stock';
    const said = [
      q.search ? `search "${q.search}"` : null,
      f.group ? (f.group === 'none' ? 'no product group' : `product group ${f.group}`) : null,
      f.brand ? (f.brand === 'none' ? 'no brand' : `brand ${f.brand}`) : null,
      f.ids ? 'the rows selected' : null,
    ];
    let pdf: Buffer;
    let reference: string;
    if (view === 'movements') {
      const where = movementWhere(q);
      const [rows, count, item] = await Promise.all([
        movementRows(where, q, LIST_CAP, 0),
        prisma.inventoryTransaction.count({ where }),
        f.itemId ? prisma.item.findUnique({ where: { id: f.itemId }, select: { name: true, code: true } }) : null,
      ]);
      reference = listReference(count, rows.length, ['stock movement', 'stock movements'], [
        ...said,
        f.itemId ? `item ${item ? `${item.name} (${item.code})` : 'not found'}` : null,
        rangeNamed('moved', f.from, f.to),
        f.direction ? (f.direction === 'in' ? 'in only' : 'out only') : null,
      ]);
      pdf = await renderDocument({
        title: 'Stock Availability — Movements',
        date: new Date(),
        reference,
        sections: [
          {
            kind: 'table',
            head: ['When', 'Item', 'Movement', 'In / out', 'Before', 'After'],
            align: ['left', 'left', 'left', 'right', 'right', 'right'],
            rows: rows.map((r) => [
              when(r.occurredAt),
              { title: r.item.name, body: [r.item.partNumber, r.item.code].filter(Boolean).join(' · ') },
              r.what,
              `${sign(r.quantity)} ${r.item.unit}`,
              formatQuantity(r.balanceBefore),
              formatQuantity(r.balanceAfter),
            ]),
          },
          { kind: 'text', body: 'Movements of the company’s own stock. Goods held for a project or a sales order are not listed.' },
        ],
      });
    } else {
      const { where, available } = await stockWhere(q);
      const currency = await companyCurrency();
      const [items, count] = await Promise.all([
        prisma.item.findMany({ where, select: ITEM_SELECT, orderBy: orderBy(q, SORTABLE, { name: 'asc' }), take: LIST_CAP }),
        prisma.item.count({ where }),
      ]);
      const rows = items.map((i) => present(i, available, currency));
      reference = listReference(count, rows.length, ['item', 'items'], [
        ...said,
        f.onHand ? (f.onHand === 'yes' ? 'in stock only' : 'not in stock') : null,
        f.priced ? (f.priced === 'yes' ? 'with a selling price' : 'no selling price yet') : null,
      ]);
      pdf = await renderDocument({
        title: 'Stock Availability',
        date: new Date(),
        reference,
        landscape: true,
        sections: [
          {
            kind: 'table',
            head: ['Part number', 'Item', 'Brand', 'Product group', 'Available', 'Unit', 'Selling price'],
            align: ['left', 'left', 'left', 'left', 'right', 'left', 'right'],
            rows: rows.map((r) => [
              r.partNumber ?? '—',
              { title: r.name, body: [r.description, r.code].filter(Boolean).join(' · ') },
              r.brand ?? '—',
              r.productGroup ?? '—',
              formatQuantity(r.available),
              r.unit,
              r.sellingPrice == null ? 'Ask sales' : `${r.currency} ${formatAmount(r.sellingPrice)}`,
            ]),
          },
          {
            kind: 'text',
            body: 'The company’s own stock as of printing — goods held for a project or a sales order are not counted. A selling price is a guide before VAT; the quotation is the offer.',
          },
        ],
      });
    }
    await audit({ entityType: 'stock_availability', entityId: 'list', action: 'EXPORTED', summary: `Exported stock availability as PDF (${reference})` }, req);
    sendListPdf(res, pdf, view === 'movements' ? 'stock-availability-movements.pdf' : 'stock-availability.pdf');
  }),
);

/** What the company has, item by item, with its selling price. */
stockAvailabilityRoutes.get(
  '/',
  handler(async (req, res) => {
    const q = listQuery(req);
    const { base, where, available } = await stockWhere(q);
    const inStockIds = [...available].filter(([, n]) => n > 0).map(([id]) => id);
    const [items, total, listed, inStock, priced, currency] = await Promise.all([
      prisma.item.findMany({ where, select: ITEM_SELECT, orderBy: orderBy(q, SORTABLE, { name: 'asc' }), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      prisma.item.count({ where }),
      prisma.item.count({ where: base }),
      prisma.item.count({ where: { AND: [base, { id: { in: inStockIds } }] } }),
      prisma.item.count({ where: { AND: [base, { listPrice: { not: null } }] } }),
      companyCurrency(),
    ]);
    res.json({
      ...listResult(
        items.map((i) => present(i, available, currency)),
        total,
        q,
      ),
      // Counted under everything but the In stock filter, so each card equals the list its link opens.
      summary: { listed, inStock, notInStock: listed - inStock, priced },
    });
  }),
);
