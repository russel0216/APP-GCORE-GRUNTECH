import { Prisma } from '@prisma/client';
import { prisma } from '../../prisma';
import { SkipRow, type ImportActor, type ImportSpec } from '../../shared/csv';
import { mainWarehouse } from '../../shared/mainWarehouse';
import { manilaDate } from '../../shared/day';
import { ITEM_MANAGER_REFUSAL, mayManageItems } from '../../shared/itemManagers';
import type { Registered } from '../imports';

/**
 * A warehouse COUNT applied to G-CORE's stock (2026-12-01, the owner's call:
 * the count sheet of the Odoo moves made after G-CORE's opening balance —
 * "Odoo moves after opening balance - for counting.xlsx" — filled in by the
 * warehouse supervisor). Entity `stock_count`, G-CHAIN › Inventory ⋯ "Apply a
 * stock count…". It reads that sheet as it is: each row's G-CORE code, the
 * "G-CORE stock now" the sheet was made with, and the ACTUAL COUNT.
 *
 * For each counted item the company stock at the main warehouse becomes the
 * count, by ONE `ADJUSTMENT` movement (`sourceType` `stock_count`) at the
 * shelf's average cost — the average itself never moves (a count finds
 * goods, it buys nothing). What makes it safe to run:
 *
 * - a row with no count is left alone, said;
 * - an item already AT the count is left alone — a second run of the same
 *   sheet changes nothing;
 * - an item whose G-CORE stock moved since the sheet was made is REFUSED
 *   (the count may already include that movement) — the whole file stops,
 *   as every import does on an error, until the row is recounted or blanked;
 * - an item a project, sales order or quotation also holds on that shelf is
 *   refused: the shelf's count would mix their goods with the company's;
 * - what is lent out (borrow slips) stays owned: the stock becomes the
 *   count plus what is on loan.
 */

const D = (n: number) => new Prisma.Decimal(n);
const num = (v: unknown) => (v == null ? 0 : Number(v));
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const WRITE_TRANSACTION = { maxWait: 20_000, timeout: 120_000 } as const;

const H = {
  code: 'G-CORE code',
  stock: 'G-CORE stock now',
  count: 'ACTUAL COUNT',
  odooIn: 'Odoo in after 25 Oct',
  odooOut: 'Odoo out after 25 Oct',
  remarks: 'Remarks',
} as const;

const COLUMNS = [
  { header: H.code, required: true, example: 'GT-ITM-2026-3632', hint: "The item's G-CORE code" },
  { header: H.stock, required: true, example: '37', hint: "G-CORE's stock when the sheet was made — a row whose stock has moved since is refused" },
  { header: H.count, required: true, example: '22', hint: 'What is on the shelf. Leave it blank to leave the item as it is' },
  { header: H.odooIn, example: '', hint: 'From the count sheet — only to say which counts match neither figure' },
  { header: H.odooOut, example: '15' },
  { header: H.remarks, example: 'Recounted twice', hint: "Kept on the movement's note" },
];

/** A figure as Excel shows it: "6,384", "22", "" — blank is null. */
export function countFigure(text: string | undefined, header: string): number | null {
  const v = (text ?? '').replace(/,/g, '').trim();
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${header} "${text}" is not a number`);
  if (n < 0) throw new Error(`${header} cannot be below zero`);
  return round3(n);
}

export interface StockCountRecord {
  itemId: string;
  code: string;
  name: string;
  unit: string | null;
  warehouseId: string;
  sheetStock: number;
  /** On hand now (lent out included). */
  onHand: number;
  borrowed: number;
  counted: number;
  /** The new on-hand figure: the count and what is lent out. */
  target: number;
  change: number;
  unitCost: number;
  /** G-CORE stock + Odoo in − Odoo out, when the sheet carries them. */
  expected: number | null;
  remarks: string | null;
}

let warehouseOf: { at: number; wh: Promise<{ id: string; code: string; name: string } | null> } | null = null;
function theWarehouse() {
  if (!warehouseOf || Date.now() - warehouseOf.at > 30_000) warehouseOf = { at: Date.now(), wh: mainWarehouse() };
  return warehouseOf.wh;
}

async function build(row: Record<string, string>): Promise<StockCountRecord> {
  const code = (row[H.code] ?? '').trim();
  if (!code) throw new SkipRow('No G-CORE code', true);
  const counted = countFigure(row[H.count], H.count);
  if (counted == null) throw new SkipRow(`${code}: no count yet — left as it is`);
  const sheetStock = countFigure(row[H.stock], H.stock);
  if (sheetStock == null) throw new Error(`${H.stock} is required`);

  const wh = await theWarehouse();
  if (!wh) throw new Error('There is no main warehouse to count');
  const item = await prisma.item.findUnique({
    where: { code },
    select: { id: true, code: true, name: true, unit: true, standardCost: true, lastCost: true },
  });
  if (!item) throw new Error(`No item ${code} in G-CORE`);
  const [balance, project, order, quote] = await Promise.all([
    prisma.inventoryBalance.findUnique({ where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } } }),
    prisma.projectStock.aggregate({ where: { itemId: item.id, warehouseId: wh.id, quantity: { gt: 0 } }, _sum: { quantity: true } }),
    prisma.salesOrderStock.aggregate({ where: { itemId: item.id, warehouseId: wh.id, quantity: { gt: 0 } }, _sum: { quantity: true } }),
    prisma.quotationStock.aggregate({ where: { itemId: item.id, warehouseId: wh.id, quantity: { gt: 0 } }, _sum: { quantity: true } }),
  ]);
  const onHand = round3(num(balance?.quantity));
  const borrowed = round3(num(balance?.borrowedQty));
  const target = round3(counted + borrowed);
  if (Math.abs(onHand - target) < 0.0005) throw new SkipRow(`${code}: G-CORE already shows ${counted} — nothing to change`);
  if (Math.abs(onHand - sheetStock) >= 0.0005) {
    throw new Error(`${code}: G-CORE's stock moved since the sheet was made (sheet ${sheetStock}, now ${onHand}) — recount it, or blank its count`);
  }
  const held = round3(num(project._sum.quantity) + num(order._sum.quantity) + num(quote._sum.quantity));
  if (held > 0) {
    throw new Error(`${code}: ${held} of it on that shelf belongs to a project, sales order or quotation — count the company's own goods by a pull-out or Incoming instead`);
  }
  const average = num(balance?.averageCost);
  const unitCost = average > 0 ? average : num(item.standardCost) || num(item.lastCost);
  const odooIn = countFigure(row[H.odooIn], H.odooIn);
  const odooOut = countFigure(row[H.odooOut], H.odooOut);
  const expected = row[H.odooIn] != null || row[H.odooOut] != null ? round3(sheetStock + (odooIn ?? 0) - (odooOut ?? 0)) : null;
  return {
    itemId: item.id,
    code: item.code,
    name: item.name,
    unit: item.unit,
    warehouseId: wh.id,
    sheetStock,
    onHand,
    borrowed,
    counted,
    target,
    change: round3(target - onHand),
    unitCost,
    expected,
    remarks: (row[H.remarks] ?? '').trim() || null,
  };
}

const qty = (n: number) => n.toLocaleString('en-PH', { maximumFractionDigits: 3 });
const signed = (n: number) => `${n > 0 ? '+' : '−'}${qty(Math.abs(n))}`;
const peso = (n: number) => `PHP ${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const stockCountSpec: ImportSpec<StockCountRecord> = {
  entity: 'stock_count',
  label: 'Stock count',
  columns: COLUMNS,
  existing: async (row) => (row[H.code] ?? '').trim() || null,
  build: async (row) => build(row),
  describe: (r) =>
    [`${qty(r.onHand)} → ${qty(r.target)} (${signed(r.change)}${r.unit ? ` ${r.unit}` : ''})`, r.borrowed ? `${qty(r.borrowed)} on loan kept` : null]
      .filter(Boolean)
      .join(' · '),
  summarize: async (records) => {
    const up = records.filter((r) => r.change > 0);
    const down = records.filter((r) => r.change < 0);
    const value = (list: StockCountRecord[]) => list.reduce((s, r) => s + r.change * r.unitCost, 0);
    const neither = records.filter((r) => r.expected != null && Math.abs(r.counted - r.expected) >= 0.0005);
    const wh = await theWarehouse();
    return {
      facts: [
        { label: 'What this does', value: `Sets each counted item's company stock at ${wh?.name ?? 'the main warehouse'} to the count, by one stock adjustment each (Stock Movements, "Stock count"). Costs are not changed.` },
        { label: 'Up', value: `${up.length} item(s) · worth ${peso(value(up))} at their average cost` },
        { label: 'Down', value: `${down.length} item(s) · worth ${peso(-value(down))} at their average cost` },
        ...(neither.length
          ? [{ label: 'Check first', value: `${neither.length} count(s) match neither G-CORE nor what the Odoo moves expected — listed below. Blank a count to leave that item as it is.` }]
          : []),
      ],
      tables: [
        ...(neither.length
          ? [
              {
                title: `Counts matching neither figure (${neither.length})`,
                head: ['Item', 'Description', 'G-CORE', 'Expected', 'Counted'],
                rows: neither.map((r) => [r.code, r.name, qty(r.onHand), qty(r.expected!), qty(r.counted)]),
              },
            ]
          : []),
        {
          title: `The changes, largest first (${records.length})`,
          head: ['Item', 'Description', 'G-CORE', 'Counted', 'Change', 'Value'],
          rows: [...records]
            .sort((a, b) => Math.abs(b.change * b.unitCost) - Math.abs(a.change * a.unitCost))
            .slice(0, 80)
            .map((r) => [r.code, r.name, qty(r.onHand), qty(r.counted), signed(r.change), peso(r.change * r.unitCost)]),
        },
      ],
    };
  },
};

export async function stockCountWrite(records: { record: StockCountRecord; existingId: string | null }[], actor?: ImportActor): Promise<void> {
  const label = `Stock count ${manilaDate(new Date()).toISOString().slice(0, 10)}`;
  await prisma.$transaction(async (tx) => {
    for (const { record: r } of records) {
      // Read again inside the transaction: the check may be minutes old.
      const balance = await tx.inventoryBalance.findUnique({ where: { itemId_warehouseId: { itemId: r.itemId, warehouseId: r.warehouseId } } });
      const onHand = round3(num(balance?.quantity));
      if (Math.abs(onHand - r.onHand) >= 0.0005) {
        throw new Error(`${r.code}: its stock moved while the count was being applied (now ${onHand}) — check the file again`);
      }
      const average = num(balance?.averageCost);
      const newAverage = average > 0 ? average : r.unitCost;
      await tx.inventoryBalance.upsert({
        where: { itemId_warehouseId: { itemId: r.itemId, warehouseId: r.warehouseId } },
        create: { itemId: r.itemId, warehouseId: r.warehouseId, quantity: D(r.target), averageCost: D(newAverage) },
        update: { quantity: D(r.target), averageCost: D(Math.round(newAverage * 10000) / 10000) },
      });
      const note = `Stock count: G-CORE had ${qty(r.onHand - r.borrowed)} on the shelf, counted ${qty(r.counted)}${r.remarks ? ` — ${r.remarks}` : ''}`;
      await tx.inventoryTransaction.create({
        data: {
          itemId: r.itemId,
          warehouseId: r.warehouseId,
          type: 'ADJUSTMENT',
          quantity: D(r.change),
          unitCost: D(r.unitCost),
          balanceAfter: D(r.target),
          sourceType: 'stock_count',
          sourceNumber: label,
          notes: note.slice(0, 500),
          createdById: actor?.id ?? null,
        },
      });
      await tx.auditLog.create({
        data: {
          entityType: 'item',
          entityId: r.itemId,
          action: 'UPDATED',
          summary: `${r.code} stock set to the count: ${qty(r.onHand)} → ${qty(r.target)} (${signed(r.change)})`,
          before: { quantity: r.onHand },
          after: { quantity: r.target, counted: r.counted, source: label },
          actorId: actor?.id ?? null,
          actorName: actor?.name ?? null,
        },
      });
    }
  }, WRITE_TRANSACTION);
}

export const stockCountImport: Registered = {
  spec: stockCountSpec as ImportSpec<never>,
  permission: 'gchain.inventory.edit_all',
  allow: async (me) => ((await mayManageItems(me)) ? null : ITEM_MANAGER_REFUSAL),
  write: stockCountWrite as unknown as Registered['write'],
};
