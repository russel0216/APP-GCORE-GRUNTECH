import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { DataList, type Column, type FilterDef } from '../../components/DataList';
import { Stat } from '../../components/charts';
import { ProductPicture, formatDate, formatDateTime, formatMoney } from '../../components/ui';

/**
 * G-CHAIN › Warehouse › Stock Availability (2026-11-29, the owner's call: a
 * Gas Ion employee checks whether Gruntech has stock they can buy). What the
 * COMPANY holds and what it sells for, and — as a second view
 * (`?view=movements`) — the company stock's movements. Read only; the API
 * sends no cost, supplier, customer or document, so there is none to draw.
 */

const BASE = '/g-chain/stock-availability';

interface StockRow {
  id: string;
  code: string;
  partNumber: string | null;
  name: string;
  description: string | null;
  brand: string | null;
  productGroup: string | null;
  unit: string;
  photoId: string | null;
  available: number;
  inStock: boolean;
  sellingPrice: number | null;
  currency: string | null;
  priceAsOf: string | null;
}

interface MoveRow {
  id: string;
  occurredAt: string;
  type: string;
  what: string;
  item: { id: string; code: string; name: string; partNumber: string | null; brand: string | null; productGroup: string | null; unit: string };
  quantity: number;
  balanceBefore: number;
  balanceAfter: number;
}

interface Options {
  brands: string[];
  groups: string[];
}

const qty = (n: number) => n.toLocaleString('en-PH', { maximumFractionDigits: 3 });
const dash = <span className="faint">—</span>;

const STOCK_COLUMNS: Column<StockRow>[] = [
  {
    key: 'item',
    label: 'Item',
    sortKey: 'name',
    render: (r) => (
      <span className="asset-type-cell">
        <ProductPicture photoId={r.photoId} name={r.name} toneKey={r.productGroup ?? r.brand} className="asset-thumb" />
        <span>
          <strong>{r.name}</strong>
          {r.description && <div className="faint">{r.description}</div>}
        </span>
      </span>
    ),
  },
  { key: 'partNumber', label: 'Part number', sortKey: 'partNumber', render: (r) => (r.partNumber ? <span className="mono">{r.partNumber}</span> : dash) },
  { key: 'brand', label: 'Brand', sortKey: 'brand', render: (r) => r.brand ?? dash },
  { key: 'group', label: 'Product group', sortKey: 'productGroup', render: (r) => r.productGroup ?? dash },
  { key: 'code', label: 'Code', sortKey: 'code', optional: true, render: (r) => <span className="mono">{r.code}</span> },
  {
    key: 'available',
    label: 'Available',
    align: 'right',
    render: (r) => (
      <span className="mono nowrap">
        {qty(r.available)} {r.unit}
      </span>
    ),
  },
  {
    key: 'price',
    label: 'Selling price',
    sortKey: 'listPrice',
    align: 'right',
    render: (r) =>
      r.sellingPrice == null ? (
        <span className="faint">Ask sales</span>
      ) : (
        <span className="mono nowrap" title={r.priceAsOf ? `As of ${formatDate(r.priceAsOf)}` : undefined}>
          {formatMoney(r.sellingPrice, r.currency ?? 'PHP')}
        </span>
      ),
  },
  { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.inStock ? 'ok' : ''}`}>{r.inStock ? 'In stock' : 'Not in stock'}</span> },
];

const MOVE_COLUMNS: Column<MoveRow>[] = [
  { key: 'when', label: 'When', sortKey: 'occurredAt', render: (r) => <span className="muted nowrap">{formatDateTime(r.occurredAt)}</span> },
  {
    key: 'item',
    label: 'Item',
    render: (r) => (
      <>
        {r.item.name} <span className="faint mono">({r.item.code})</span>
      </>
    ),
  },
  { key: 'partNumber', label: 'Part number', render: (r) => (r.item.partNumber ? <span className="mono">{r.item.partNumber}</span> : dash) },
  { key: 'brand', label: 'Brand', optional: true, render: (r) => r.item.brand ?? dash },
  { key: 'group', label: 'Product group', optional: true, render: (r) => r.item.productGroup ?? dash },
  { key: 'what', label: 'Movement', render: (r) => <span className={`badge ${r.quantity > 0 ? 'ok' : r.type === 'BORROW' ? 'warn' : ''}`}>{r.what}</span> },
  {
    key: 'quantity',
    label: 'In / out',
    align: 'right',
    render: (r) => (
      <span className={`mono nowrap ${r.quantity > 0 ? 'proc-best' : 'proc-over'}`}>
        {r.quantity > 0 ? '+' : ''}
        {qty(r.quantity)} {r.item.unit}
      </span>
    ),
  },
  { key: 'before', label: 'Before', align: 'right', render: (r) => <span className="mono">{qty(r.balanceBefore)}</span> },
  { key: 'after', label: 'After', align: 'right', render: (r) => <span className="mono">{qty(r.balanceAfter)}</span> },
];

export function StockAvailability() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'movements' ? 'movements' : 'stock';
  const [options, setOptions] = useState<Options | null>(null);
  useEffect(() => {
    api.get<Options>('/stock-availability/options').then(setOptions).catch(() => setOptions(null));
  }, []);

  /** The other view starts clean: its filters are its own. */
  function choose(next: 'stock' | 'movements', itemId?: string) {
    if (next === view && !itemId) return;
    setParams(next === 'movements' ? { view: 'movements', ...(itemId ? { itemId } : {}) } : {}, { replace: !itemId });
  }

  const groupBrand: FilterDef[] = useMemo(
    () => [
      {
        key: 'group',
        label: 'Product group',
        options: [...(options?.groups ?? []).map((g) => ({ value: g, label: g })), { value: 'none', label: 'No product group' }],
      },
      { key: 'brand', label: 'Brand', options: [...(options?.brands ?? []).map((b) => ({ value: b, label: b })), { value: 'none', label: 'No brand' }] },
    ],
    [options],
  );

  const stockFilters: FilterDef[] = useMemo(
    () => [
      {
        key: 'onHand',
        label: 'In stock',
        options: [
          { value: 'yes', label: 'In stock only' },
          { value: 'no', label: 'Not in stock' },
        ],
      },
      ...groupBrand,
      {
        key: 'priced',
        label: 'Selling price',
        options: [
          { value: 'yes', label: 'Has a selling price' },
          { value: 'no', label: 'None yet — ask sales' },
        ],
      },
    ],
    [groupBrand],
  );

  const moveFilters: FilterDef[] = useMemo(
    () => [
      {
        key: 'itemId',
        label: 'Item',
        type: 'lookup',
        placeholder: 'Type a name, code or part number',
        search: (term) => api.get<{ value: string; label: string }[]>(`/stock-availability/items${qs({ q: term })}`),
        describe: async (value) => (await api.get<{ value: string; label: string }[]>(`/stock-availability/items${qs({ id: value })}`))[0]?.label ?? null,
      },
      { key: 'from', toKey: 'to', label: 'Date', type: 'dateRange' },
      {
        key: 'direction',
        label: 'In or out',
        options: [
          { value: 'in', label: 'In' },
          { value: 'out', label: 'Out' },
        ],
      },
      ...groupBrand,
    ],
    [groupBrand],
  );

  const switcher = (
    <div className="scope-switch" role="group" aria-label="Stock or its movements">
      <button type="button" className={view === 'stock' ? 'active' : ''} aria-pressed={view === 'stock'} onClick={() => choose('stock')}>
        Stock
      </button>
      <button type="button" className={view === 'movements' ? 'active' : ''} aria-pressed={view === 'movements'} onClick={() => choose('movements')}>
        Movements
      </button>
    </div>
  );

  return (
    <div>
      <h1 className="visually-hidden">Stock Availability</h1>
      {view === 'movements' ? (
        <DataList<MoveRow>
          key="movements"
          printButton
          exportable={false}
          listKey="stock-availability-movements"
          endpoint="/stock-availability/movements"
          printPath="/api/stock-availability/pdf"
          initialFilters={{ view: 'movements' }}
          columns={MOVE_COLUMNS}
          rowKey={(r) => r.id}
          searchPlaceholder="Search item, part number or brand — several, separated by commas…"
          emptyTitle="No movements"
          emptyHint="Every time company stock is received, released, lent or returned, it is listed here."
          actions={switcher}
          filters={moveFilters}
          summary={(raw, total) => {
            const sum = raw as { items?: number; in?: number; out?: number };
            return (
              <>
                <Stat label="Movements" value={total.toLocaleString('en-PH')} />
                <Stat label="Items moved" value={(sum.items ?? 0).toLocaleString('en-PH')} />
                <Stat label="Movements in" value={(sum.in ?? 0).toLocaleString('en-PH')} accent="quiet" />
                <Stat label="Movements out" value={(sum.out ?? 0).toLocaleString('en-PH')} accent="quiet" />
              </>
            );
          }}
        />
      ) : (
        <DataList<StockRow>
          key="stock"
          printButton
          exportable={false}
          listKey="stock-availability"
          endpoint="/stock-availability"
          printPath="/api/stock-availability/pdf"
          columns={STOCK_COLUMNS}
          rowKey={(r) => r.id}
          onRowClick={(r) => choose('movements', r.id)}
          defaultFilters={{ onHand: 'yes' }}
          searchPlaceholder="Search item, part number or brand — several, separated by commas…"
          emptyTitle="Nothing listed"
          emptyHint="No item matches. Remove the In stock filter to see items the company carries but has none of right now."
          actions={switcher}
          filters={stockFilters}
          summary={(raw) => {
            const sum = raw as { listed?: number; inStock?: number; notInStock?: number; priced?: number };
            return (
              <>
                <Stat label="In stock" value={(sum.inStock ?? 0).toLocaleString('en-PH')} accent="ok" sub="items the company can supply now" to={`${BASE}?onHand=yes`} />
                <Stat label="Not in stock" value={(sum.notInStock ?? 0).toLocaleString('en-PH')} accent="quiet" sub="carried, none on the shelf" to={`${BASE}?onHand=no`} />
                <Stat label="With a selling price" value={(sum.priced ?? 0).toLocaleString('en-PH')} sub="the rest: ask sales for a quotation" />
              </>
            );
          }}
        />
      )}
      <p className="faint">
        The company’s own stock only — goods held for a project or a sales order are not counted. A selling price is a guide before VAT; ask Gruntech sales for a
        quotation to buy.
      </p>
    </div>
  );
}
