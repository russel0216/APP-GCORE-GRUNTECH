import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, openPdf } from '../../lib/api';
import { Attachments } from '../../components/Attachments';
import { useAuth } from '../../lib/auth';
import { DataList, type Column } from '../../components/DataList';
import {
  Empty,
  ErrorBox,
  Field,
  Loading,
  StatusBadge,
  formatDate,
  formatMoney,
  useToast,
} from '../../components/ui';
import { Stat } from '../../components/charts';
import { DocumentApproval, DecisionNote } from '../../components/ApprovalStepper';
import { RecordHeader } from '../../components/RecordHeader';
import { ProgressBar } from '../delivery/Projects';
import { NumberInput } from '../../components/NumberInput';
import { PO_CURRENCIES } from './PurchaseOrderEditor';

// ════════════════════════════════════════════════════════════════════
//  PURCHASE ORDERS
// ════════════════════════════════════════════════════════════════════

interface PoRow {
  currency?: string;
  id: string;
  number: string;
  kind: string;
  status: string;
  orderDate: string;
  deliveryDate: string | null;
  total: number;
  /** What its goods come to in pesos — landed, declared or converted; null while a line has no rate. */
  landedTotal?: number | null;
  receivedPct: number;
  supplier: { id: string; name: string };
  job: { id: string; number: string; name: string } | null;
  request: { id: string; number: string } | null;
  batch?: boolean;
  salesOrder?: { id: string; number: string } | null;
  quotation?: { id: string; number: string } | null;
}

export function PurchaseOrders() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [params] = useSearchParams();
  const [batching, setBatching] = useState(false);
  // An old `?fromRequest=` / `?fromCanvass=` link opens the order page with the same preset.
  if (params.has('fromRequest') || params.has('fromCanvass')) {
    return <Navigate to={`/g-chain/purchase-orders/new?${params.toString()}`} replace />;
  }

  const columns: Column<PoRow>[] = [
    { key: 'number', label: 'Number', sortKey: 'number', width: '160px', render: (o) => <span className="mono">{o.number}</span> },
    {
      key: 'supplier',
      label: 'Supplier',
      render: (o) => (
        <div>
          <div>{o.supplier.name}</div>
          <div className="faint">
            {o.job
              ? `${o.job.number} — ${o.job.name}`
              : o.salesOrder
                ? `Sales order ${o.salesOrder.number}`
                : o.quotation
                  ? `Quotation ${o.quotation.number}`
                  : o.batch && o.kind === 'DIRECT_TO_JOB'
                    ? 'Several projects'
                    : 'Stock'}
          </div>
        </div>
      ),
    },
    { key: 'orderDate', label: 'Ordered', sortKey: 'orderDate', render: (o) => formatDate(o.orderDate) },
    { key: 'deliveryDate', label: 'Required', render: (o) => formatDate(o.deliveryDate) },
    {
      key: 'total',
      label: 'Total',
      sortKey: 'total',
      align: 'right',
      render: (o) => <span className="mono">{formatMoney(o.total, o.currency ?? 'PHP')}</span>,
    },
    {
      // In the order's own currency above; what the goods come to in pesos here (2026-10-23).
      key: 'landed',
      label: 'Landed (PHP)',
      align: 'right',
      render: (o) =>
        o.landedTotal == null ? <span className="faint">no rate</span> : <span className="mono">{formatMoney(o.landedTotal)}</span>,
    },
    {
      key: 'received',
      label: 'Received',
      width: '120px',
      render: (o) => <ProgressBar pct={o.receivedPct} />,
    },
    { key: 'request', label: 'From', render: (o) => o.request ? <span className="mono faint">{o.request.number}</span> : o.batch ? <span className="faint">several requests</span> : <span className="faint">—</span>, optional: true },
    {
      key: 'status',
      label: 'Status',
      render: (o) => <StatusBadge status={o.status} />,
    },
  ];

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">Purchase Orders</h1>

      {batching && <BatchRequestsPanel onClose={() => setBatching(false)} />}

      <DataList<PoRow>
        printButton
        exportable={false}
        listKey="purchase-orders"
        endpoint="/purchase-orders"
        printPath="/api/purchase-orders/pdf"
        reportPath="/g-chain/reports?kind=purchase-orders"
        columns={columns}
        rowKey={(o) => o.id}
        searchPlaceholder="Search number, supplier, project…"
        onRowClick={(o) => navigate(`/g-chain/purchase-orders/${o.id}`)}
        emptyTitle="No purchase orders yet"
        filters={[
          {
            key: 'status',
            label: 'Status',
            options: [
              { value: 'DRAFT', label: 'Draft' },
              { value: 'PENDING_APPROVAL', label: 'Pending' },
              { value: 'ISSUED', label: 'Issued' },
              { value: 'PARTIALLY_RECEIVED', label: 'Partly received' },
              { value: 'RECEIVED', label: 'Received' },
            ],
          },
          // The G-CHAIN dashboard's "Orders awaiting delivery" opens this —
          // issued or part-received, the pair it counts.
          { key: 'awaiting', label: 'Delivery', options: [{ value: 'true', label: 'Awaiting delivery' }] },
        ]}
        actions={
          can('gchain.purchase_orders.create') ? (
            <>
              <Link className="btn btn-primary btn-sm" to="/g-chain/purchase-orders/new">
                + New purchase order
              </Link>
              <button type="button" className="btn btn-sm" onClick={() => setBatching((v) => !v)} aria-expanded={batching}>
                From purchase requests…
              </button>
            </>
          ) : null
        }
      />

    </div>
  );
}

/**
 * ONE order from SEVERAL approved requests (2026-11-10, the owner's call:
 * "if there are multiple purchase requests allow to create a batch purchase
 * order … also mixed projects, this is only for one supplier"). The requests
 * ticked must be of one kind — projects mix freely, each line charged to its
 * own request's project; a sales order's, a quotation's or a warehouse's
 * requests share that one target (`groupKey`). Nothing is written here: the
 * order page opens with their lines.
 */
interface Batchable {
  id: string;
  number: string;
  kind: string;
  purpose: string;
  requestedBy: string;
  neededBy: string | null;
  for: string;
  groupKey: string;
  linesLeft: number;
  amountLeft: number;
}

/**
 * `startWith` (2026-11-23, the owner's call: "on Purchase Order can we have
 * multiple Purchase Request batch"): opened from the new order page, the
 * requests already on the order start ticked, and another is added to them.
 */
export function BatchRequestsPanel({ onClose, startWith }: { onClose: () => void; startWith?: string[] }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<Batchable[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Batchable[]>([]);
  const started = useRef(false);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      api
        .get<Batchable[]>(`/purchase-orders/batchable?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          if (!live) return;
          setRows(r);
          if (!started.current && startWith?.length) {
            started.current = true;
            setPicked(r.filter((x) => startWith.includes(x.id)));
          }
        })
        .catch((e) => live && setError(e));
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [q]);

  const group = picked[0]?.groupKey ?? null;
  const total = Math.round(picked.reduce((t, r) => t + r.amountLeft * 100, 0)) / 100;
  const toggle = (r: Batchable) => setPicked((p) => (p.some((x) => x.id === r.id) ? p.filter((x) => x.id !== r.id) : [...p, r]));

  return (
    <section className="card" aria-labelledby="po-batch">
      <div className="card-head">
        <h2 id="po-batch" className="card-title">One order from several purchase requests</h2>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="muted">
        Tick the approved requests this supplier will fill. Requests for different projects may share one order — each line is charged
        to its own request's project. Requests for a sales order, a quotation or warehouse stock share an order only with requests for
        the same one.
      </p>
      <input
        type="search"
        aria-label="Search approved requests"
        placeholder="Search number, purpose, project…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ErrorBox error={error} />
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty title="No approved request is waiting to be ordered" hint="A request appears here once approved, while any of its lines is still to order." />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th aria-label="Tick" />
                <th>Request</th>
                <th>For</th>
                <th>Requested by</th>
                <th>Needed by</th>
                <th className="num">Lines left</th>
                <th className="num">Estimate left</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = picked.some((x) => x.id === r.id);
                const blocked = !on && group !== null && r.groupKey !== group;
                return (
                  <tr key={r.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Order ${r.number}`}
                        checked={on}
                        disabled={blocked}
                        title={blocked ? 'Of another kind than the requests ticked — it needs an order of its own' : undefined}
                        onChange={() => toggle(r)}
                      />
                    </td>
                    <td>
                      <div className="mono">{r.number}</div>
                      <div className="faint">{r.purpose}</div>
                    </td>
                    <td>{r.for}</td>
                    <td>{r.requestedBy}</td>
                    <td>{r.neededBy ? formatDate(r.neededBy) : '—'}</td>
                    <td className="num">{r.linesLeft}</td>
                    <td className="num mono">{formatMoney(r.amountLeft)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="row card-foot">
        <span className="muted">
          {picked.length ? `${picked.length} request${picked.length === 1 ? '' : 's'} ticked · ${formatMoney(total)} at their estimates` : 'Nothing ticked yet'}
        </span>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!picked.length}
          onClick={() =>
            navigate(
              picked.length === 1
                ? `/g-chain/purchase-orders/new?fromRequest=${picked[0].id}`
                : `/g-chain/purchase-orders/new?fromRequests=${picked.map((p) => p.id).join(',')}`,
            )
          }
        >
          Raise one order
        </button>
      </div>
    </section>
  );
}

interface PoDetailData {
  currency?: string;
  id: string;
  number: string;
  kind: string;
  status: string;
  orderDate: string;
  deliveryDate: string | null;
  quoteRef: string | null;
  deliverTo: string | null;
  terms: string | null;
  notes: string | null;
  vatRate: number;
  /** Local or importation (2026-12-02). */
  importation?: boolean;
  vatInclusive: boolean;
  subtotal: number;
  /** The order's discount (2026-10-23): a percentage, and what it takes off the subtotal. */
  discountPct?: number;
  discountAmount?: number;
  vatAmount: number;
  total: number;
  supplier: { id: string; name: string; paymentTerms: string | null };
  job: { id: string; number: string; name: string } | null;
  warehouse: { id: string; name: string } | null;
  request: { id: string; number: string; purpose: string } | null;
  batch?: boolean;
  quotation?: { id: string; number: string; customer: { name: string } } | null;
  requests?: { id: string; number: string; job: { id: string; number: string; name: string } | null }[];
  createdBy: { id: string; name: string };
  items: PoLine[];
  receivings: { id: string; number: string; status: string; receivedDate: string; receivedBy: { name: string } }[];
  /** Empty unless the caller holds gfin.ap.view_all — see `billsVisible`. */
  bills: { id: string; number: string; status: string; total: number; dueDate: string }[];
  billsVisible: boolean;
  /** DRAFT and the caller may change it (edit_all, or its author with edit_own). */
  canEdit: boolean;
  canWithdraw?: boolean;
  canCancel?: boolean;
  canDelete?: boolean;
  cancelReason?: string | null;
  /** Placed from this awarded canvass: the supplier is decided. */
  fromCanvass: { id: string; number: string } | null;
  /** The approver's reason, when the latest submission was rejected back to draft. */
  returned: { by: string | null; comment: string | null; at: string | null } | null;
  exchangeRate?: number | null;
  /** What the goods come to in pesos; null while a line has no peso cost. */
  landedTotal?: number | null;
  /** The buyer (or Edit All) sets the landed cost and corrects the currency. */
  canSetLanded?: boolean;
}

/** Where a line's peso cost comes from (shared/receiptCost.ts). */
const BASIS_WORDS: Record<string, string> = {
  landed: 'landed cost',
  request: "request's declared",
  order: "order's price",
  converted: 'at the rate',
  no_rate: 'no rate to PHP',
};

interface PoLine {
  id: string;
  nature?: 'GOODS' | 'SERVICE';
  name: string | null;
  partNumber: string | null;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  amount: number;
  receivedQty: number;
  outstandingQty: number;
  item: { id: string; code: string; name: string } | null;
  costCategory: { id: string; name: string } | null;
  officeBudgetLine?: { id: string; code: string; name: string; budget: { name: string } } | null;
  landedUnitCost?: number | null;
  pesoUnitCost?: number | null;
  pesoBasis?: string;
  fromRequest?: { id: string; number: string; job: { id: string; number: string; name: string } | null } | null;
}

export function PurchaseOrderDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { can, me } = useAuth();
  const toast = useToast();

  const [po, setPo] = useState<PoDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  // Bumped on every load so the approval chain re-reads after a submit.
  const [reload, setReload] = useState(0);
  const [landedOpen, setLandedOpen] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setPo(await api.get<PoDetailData>(`/purchase-orders/${id}`));
      setReload((n) => n + 1);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <Loading />;
  if (!po) return <ErrorBox error={error ?? new Error('Order not found')} />;

  async function submit() {
    if (!po) return;
    try {
      await api.post(`/purchase-orders/${po.id}/submit`);
      toast('ok', 'Submitted for approval');
      await load();
    } catch (err) {
      setError(err);
    }
  }

  const outstanding = po.items.reduce((s, i) => s + i.outstandingQty, 0);
  const isDraft = po.status === 'DRAFT';
  const billable = ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'].includes(po.status);
  // The API's own rule: a draft or a cancelled order, nothing received against it.
  const mayDelete = !!po.canDelete;

  /** Asked in the confirm bar, which shows a refusal — so this throws rather than catching. */
  async function remove() {
    if (!po) return;
    await api.del(`/purchase-orders/${po.id}`);
    toast('ok', `${po.number} deleted`);
    navigate('/g-chain/purchase-orders');
  }

  // The lines change on the order page, with the header — Modify.
  const addLineButton = po.canEdit ? (
    <Link className="btn btn-sm" to={`/g-chain/purchase-orders/${po.id}/edit`}>
      Add lines
    </Link>
  ) : null;

  return (
    <div>
      <RecordHeader
        type="Purchase Order"
        code={po.number}
        title={po.supplier.name}
        status={po.status}
        amount={formatMoney(po.total, po.currency ?? 'PHP')}
        amountLabel="Order total"
        meta={
          <>
            <Link to={`/g-chain/suppliers/${po.supplier.id}`}>{po.supplier.name}</Link> ·{' '}
            {po.job ? (
              <Link to={`/g-ops/projects/${po.job.id}`}>
                {po.job.number} — {po.job.name}
              </Link>
            ) : po.quotation ? (
              <>
                bought ahead for quotation{' '}
                <Link to={`/g-ops/quotations/${po.quotation.id}`}>
                  {po.quotation.number} — {po.quotation.customer.name}
                </Link>
              </>
            ) : po.batch && po.kind === 'DIRECT_TO_JOB' ? (
              'Several projects — each line charged to its own request’s project'
            ) : (
              po.kind === 'DIRECT_TO_JOB'
                ? 'Direct to project — no project named'
                : po.kind === 'SALES_ORDER'
                  ? 'For a sales order'
                  : po.kind === 'OFFICE'
                    ? 'For the office budget — received for office use'
                    : `Stock replenishment${po.warehouse ? ` for ${po.warehouse.name}` : ''}`
            )}
            {po.batch && (po.requests ?? []).length > 0 && (
              <>
                {' '}
                · from{' '}
                {(po.requests ?? []).map((r, i) => (
                  <span key={r.id}>
                    {i > 0 && ', '}
                    <Link to={`/g-chain/purchase-requests/${r.id}`}>{r.number}</Link>
                  </span>
                ))}
              </>
            )}
            {po.request && (
              <>
                {' '}
                · from <Link to={`/g-chain/purchase-requests/${po.request.id}`}>{po.request.number}</Link>
              </>
            )}{' '}
            · ordered {formatDate(po.orderDate)}
            {po.deliveryDate ? ` · required by ${formatDate(po.deliveryDate)}` : ''}
            {po.quoteRef ? ` · quotation ${po.quoteRef}` : ''}
            {po.fromCanvass && (
              <>
                {' '}
                · awarded on <Link to={`/g-chain/canvass/${po.fromCanvass.id}`}>{po.fromCanvass.number}</Link>
              </>
            )}
          </>
        }
        actions={
          <>
            {isDraft && can('gchain.purchase_orders.create') && po.items.length > 0 && (
              <button className="btn btn-primary" onClick={submit}>
                Submit for approval
              </button>
            )}
            {(po.status === 'ISSUED' || po.status === 'PARTIALLY_RECEIVED') &&
              can('gchain.receiving.create') && (
                <Link className="btn btn-primary" to={`/g-chain/incoming/new?order=${po.id}`}>
                  Receive goods
                </Link>
              )}
          </>
        }
        print={`/api/purchase-orders/${po.id}/pdf`}
        more={[
          {
            label: 'Print with attachments',
            hint: 'The order with its files behind it',
            onSelect: () => openPdf(`/api/purchase-orders/${po.id}/pdf?attachments=1`, (e) => setError(e)),
          },
          po.canWithdraw && {
            label: 'Pull back to draft',
            confirm: {
              title: `Pull ${po.number} back to draft?`,
              body: 'The approval request is withdrawn and the approvers are told. It comes back as the same draft to modify and submit again.',
              confirmLabel: 'Pull it back',
              onConfirm: async () => {
                await api.post(`/purchase-orders/${po.id}/withdraw`);
                toast('ok', 'Back to draft');
                await load();
              },
            },
          },
          po.canCancel && {
            label: 'Cancel order',
            danger: true,
            confirm: {
              title: `Cancel ${po.number}?`,
              body:
                po.status === 'PENDING_APPROVAL'
                  ? 'The approval request is withdrawn and the approvers are told. A cancelled order can then be deleted.'
                  : 'It is kept as cancelled, with the reason. A cancelled order can then be deleted.',
              confirmLabel: 'Cancel order',
              reason: 'required',
              minReason: 3,
              onConfirm: async (reason: string) => {
                await api.post(`/purchase-orders/${po.id}/cancel`, { reason });
                toast('ok', `${po.number} cancelled`);
                await load();
              },
            },
          },
          mayDelete && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${po.number}?`,
              body: 'It cannot be undone.',
              confirmLabel: 'Delete',
              onConfirm: remove,
            },
          },
        ]}
        modify={po.canEdit ? `/g-chain/purchase-orders/${po.id}/edit` : undefined}
      />

      <DecisionNote documentType="purchase_order" documentId={po.id} reloadToken={reload} />
      <DocumentApproval documentType="purchase_order" documentId={po.id} reloadToken={reload} />

      <ErrorBox error={error} />

      {po.status === 'CANCELLED' && (
        <div className="alert info" role="status">
          <strong>Cancelled</strong>
          {po.cancelReason ? `: ${po.cancelReason}` : '.'}
        </div>
      )}
      {isDraft && po.returned && (
        <div className="alert error" role="status">
          <strong>Returned by {po.returned.by ?? 'the approver'}</strong>
          {po.returned.comment ? `: ${po.returned.comment}` : ' — no reason was given.'} Change what
          they asked for, then submit it again.
        </div>
      )}
      {isDraft && po.request && po.items.length > 0 && (
        <div className="alert info">
          Lines came over from {po.request.number} at its <strong>estimated</strong> prices. Set each
          one to the price actually agreed with {po.supplier.name} before submitting. Budget Monitoring
          keeps counting the request's declared value; the order's prices move no budget line.
        </div>
      )}
      {po.status === 'PENDING_APPROVAL' && (
        <div className="alert info">With the approvers. It cannot be changed until they decide.</div>
      )}

      {po.status === 'ISSUED' && po.kind === 'SALES_ORDER' && (
        <div className="alert ok">
          Issued for a sales order — {formatMoney(po.subtotal - (po.discountAmount ?? 0), po.currency ?? 'PHP')} is committed against the order's quoted cost. No project is charged.
        </div>
      )}
      {po.status === 'ISSUED' && po.kind === 'DIRECT_TO_JOB' && (
        <div className="alert ok">
          Issued — {formatMoney(po.subtotal - (po.discountAmount ?? 0))} is committed against the project at the agreed price.
          The request's estimate has been released, so it is not counted twice.
        </div>
      )}

      <div className="kpi-grid proc-stats">
        <Stat
          label="Subtotal"
          value={formatMoney(po.subtotal, po.currency ?? 'PHP')}
          sub={
            po.discountAmount
              ? `less ${Number(po.discountPct ?? 0).toLocaleString('en-PH', { maximumFractionDigits: 6 })}% discount: −${formatMoney(po.discountAmount, po.currency ?? 'PHP')}`
              : undefined
          }
          figure
        />
        <Stat
          label={po.vatRate > 0 ? `VAT ${(po.vatRate * 100).toFixed(0)}%` : 'VAT'}
          value={formatMoney(po.vatAmount, po.currency ?? 'PHP')}
          sub={po.vatRate > 0 ? (po.vatInclusive ? 'included in the prices' : 'added to the prices') : po.importation ? 'not applied (importation)' : 'not applied (local, non-VAT supplier)'}
          figure
        />
        <Stat label="Total" value={formatMoney(po.total, po.currency ?? 'PHP')} accent="neon" figure />
        <Stat
          label="Landed (PHP)"
          value={po.landedTotal == null ? '—' : formatMoney(po.landedTotal)}
          sub={po.landedTotal == null ? `no rate to PHP for ${po.currency}` : 'what the goods are stocked at'}
          figure
        />
        <Stat
          label="Outstanding"
          value={`${outstanding} units`}
          sub={outstanding > 0 && !isDraft ? 'still to be delivered' : undefined}
          figure
        />
      </div>

      <div className="card proc-card">
        <div className="card-head">
          <h3 className="card-title">Order lines</h3>
          {po.canSetLanded && po.items.length > 0 && !landedOpen && (
            <div className="card-actions">
              <button className="btn btn-sm" onClick={() => setLandedOpen(true)}>
                Set landed cost (PHP)
              </button>
            </div>
          )}
        </div>
        {landedOpen && (
          <LandedPanel
            po={po}
            onClose={() => setLandedOpen(false)}
            onSaved={async (restated) => {
              setLandedOpen(false);
              toast('ok', restated ? `Landed cost saved — ${restated} received line${restated === 1 ? '' : 's'} restated in pesos` : 'Landed cost saved');
              await load();
            }}
          />
        )}
        {po.items.length === 0 ? (
          <Empty
            title="No lines yet"
            hint={
              po.canEdit
                ? 'An order cannot be submitted empty. Add what is being bought, at the agreed price.'
                : 'Nothing has been added to this order.'
            }
            action={addLineButton ?? undefined}
          />
        ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Budget line</th>
                <th>Part No.</th>
                <th>Item</th>
                <th className="right">Qty</th>
                <th>Unit</th>
                <th className="right">Unit price</th>
                <th className="right">Amount</th>
                <th className="right">Landed unit (PHP)</th>
                <th className="right">Received</th>
                <th className="right">Outstanding</th>
              </tr>
            </thead>
            <tbody>
              {po.items.map((i) => (
                <tr key={i.id}>
                  <td>
                    {i.officeBudgetLine ? (
                      <>
                        {i.officeBudgetLine.code} {i.officeBudgetLine.name}
                        <div className="faint">{i.officeBudgetLine.budget.name}</div>
                      </>
                    ) : (
                      (i.costCategory?.name ?? <span className="faint">—</span>)
                    )}
                  </td>
                  <td className="mono">{i.partNumber ?? (i.item ? i.item.code : '')}</td>
                  <td>
                    {i.name && i.name !== i.description ? (
                      <>
                        <strong>{i.name}</strong>
                        <div className="faint">{i.description}</div>
                      </>
                    ) : (
                      <strong>{i.name ?? i.description}</strong>
                    )}
                      {i.nature === 'SERVICE' && <div className="faint">Service</div>}
                      {po.batch && i.fromRequest && (
                        <div className="faint">
                          For <Link to={`/g-chain/purchase-requests/${i.fromRequest.id}`}>{i.fromRequest.number}</Link>
                          {i.fromRequest.job ? ` · ${i.fromRequest.job.number} — ${i.fromRequest.job.name}` : ''}
                        </div>
                      )}
                  </td>
                  <td className="right mono">{i.quantity}</td>
                  <td>{i.unit}</td>
                  <td className="right mono">{formatMoney(i.unitPrice, po.currency ?? 'PHP')}</td>
                  <td className="right mono">{formatMoney(i.amount, po.currency ?? 'PHP')}</td>
                  <td className="right">
                    <span className="mono">{i.pesoUnitCost == null ? '—' : formatMoney(i.pesoUnitCost)}</span>
                    {i.pesoBasis && <div className="faint">{BASIS_WORDS[i.pesoBasis] ?? i.pesoBasis}</div>}
                  </td>
                  <td className="right mono">{i.receivedQty || <span className="faint">—</span>}</td>
                  <td className={`right mono${i.outstandingQty > 0 && !isDraft ? ' proc-short' : ''}`}>
                    {i.outstandingQty || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {(po.receivings.length > 0 || (po.billsVisible && (po.bills.length > 0 || billable))) && (
        <div className="grid grid-2">
          {po.receivings.length > 0 && (
            <div className="card">
              <h3 className="card-title">Receiving reports</h3>
              <div className="proc-links">
                {po.receivings.map((r) => (
                  <Link key={r.id} to={`/g-chain/incoming/${r.id}`} className="proc-link-row">
                    <span className="mono">{r.number}</span>
                    <span>{formatDate(r.receivedDate)}</span>
                    <span className="faint">{r.receivedBy.name}</span>
                    {r.status !== 'RECEIVED' && <StatusBadge status={r.status} />}
                  </Link>
                ))}
              </div>
            </div>
          )}
          {po.billsVisible && (po.bills.length > 0 || billable) && (
            <div className="card">
              <h3 className="card-title">Supplier bills</h3>
              {po.bills.length === 0 ? (
                <Empty
                  title="Not billed yet"
                  hint="Enter the supplier's invoice from the receiving report it covers."
                />
              ) : (
                <div className="proc-links">
                  {po.bills.map((b) => (
                    <Link key={b.id} to={`/g-fin/ap/${b.id}`} className="proc-link-row">
                      <span className="mono">{b.number}</span>
                      <StatusBadge status={b.status} />
                      <span className="faint">due {formatDate(b.dueDate)}</span>
                      <span className="mono proc-push">{formatMoney(b.total)}</span>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <Attachments
        entityType="purchase_order"
        entityId={po.id}
        title="Attachments"
        hint="The supplier's quotation, a drawing or the signed copy. Print leaves them out; ⋯ › Print with attachments puts them behind the order."
        canEdit={po.status !== 'CANCELLED' && (can('gchain.purchase_orders.edit_all') || (po.createdBy.id === me?.user.id && can('gchain.purchase_orders.edit_own')))}
      />
    </div>
  );
}


/**
 * The landed cost in pesos (2026-10-23): per line, by the unit or the line's
 * total, and the order's currency and rate put right — on any order not
 * cancelled. Goods already received at the old figure are restated by the
 * server. A panel in the card, never a dialog.
 */
function LandedPanel({ po, onClose, onSaved }: { po: PoDetailData; onClose: () => void; onSaved: (restated: number) => void | Promise<void> }) {
  const [currency, setCurrency] = useState(po.currency ?? 'PHP');
  const [rate, setRate] = useState(po.exchangeRate != null ? String(po.exchangeRate) : '');
  const [units, setUnits] = useState<Record<string, string>>(() =>
    Object.fromEntries(po.items.map((i) => [i.id, i.landedUnitCost != null ? String(i.landedUnitCost) : ''])),
  );
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const issued = !['DRAFT', 'PENDING_APPROVAL'].includes(po.status);
  const currencyChanged = currency !== (po.currency ?? 'PHP');
  const lineTotal = (id: string, qty: number) => (units[id] === '' ? '' : String(Math.round(Number(units[id]) * qty * 100) / 100));
  const sum = po.items.reduce((s, i) => s + (units[i.id] === '' ? 0 : Math.round(Number(units[i.id]) * i.quantity * 100)), 0) / 100;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.put<{ restated: number }>(`/purchase-orders/${po.id}/landed`, {
        ...(currencyChanged ? { currency } : {}),
        ...(currency !== 'PHP' && Number(rate) > 0 && Number(rate) !== po.exchangeRate ? { exchangeRate: Number(rate) } : {}),
        lines: po.items.map((i) => ({ id: i.id, landedUnitCost: units[i.id] === '' || Number(units[i.id]) === 0 ? null : Number(units[i.id]) })),
        reason: reason.trim() || null,
      });
      await onSaved(res.restated);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="prq-panel">
      <p className="faint">
        What each unit really costs in pesos, freight, duties and charges in. The Incoming report, the inventory and a
        sales order's spend take it; a project's budget keeps the request's declared value. Goods already received are
        restated. Blank keeps the order's own figure ({currency === 'PHP' ? 'its price' : `its price at the rate to PHP`}, or the request's declared cost).
      </p>
      <div className="grid grid-2">
        <Field label="Currency" hint="What the supplier's prices are in — correct it if it was saved wrong">
          <select value={currency} onChange={(e) => { setCurrency(e.target.value); setRate(''); }}>
            {PO_CURRENCIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </Field>
        {currency !== 'PHP' && (
          <Field label="Rate to PHP" hint={`Pesos per ${currency}; blank takes Company Settings' rate`}>
            <NumberInput kind="decimal" value={rate} min={0} onChange={(e) => setRate(e.target.value)} />
          </Field>
        )}
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Item</th>
              <th className="right">Qty</th>
              <th className="right">Unit price ({po.currency ?? 'PHP'})</th>
              <th className="right">Landed unit (PHP)</th>
              <th className="right">Landed line total (PHP)</th>
            </tr>
          </thead>
          <tbody>
            {po.items.map((i) => (
              <tr key={i.id}>
                <td>{i.name ?? i.description}</td>
                <td className="right mono">{i.quantity}</td>
                <td className="right mono">{formatMoney(i.unitPrice, po.currency ?? 'PHP')}</td>
                <td className="right">
                  <NumberInput
                    kind="money"
                    value={units[i.id]}
                    min={0}
                    aria-label={`Landed unit cost of ${i.name ?? i.description}`}
                    onChange={(e) => setUnits((u) => ({ ...u, [i.id]: e.target.value }))}
                  />
                </td>
                <td className="right">
                  <NumberInput
                    kind="money"
                    value={lineTotal(i.id, i.quantity)}
                    min={0}
                    aria-label={`Landed total of ${i.name ?? i.description}`}
                    onChange={(e) =>
                      setUnits((u) => ({
                        ...u,
                        [i.id]: e.target.value === '' ? '' : String(Math.round((Number(e.target.value) / i.quantity) * 100) / 100),
                      }))
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="right">
        Landed total typed: <strong className="mono">{formatMoney(sum)}</strong>
      </p>
      {(issued || currencyChanged) && (
        <Field label="Why" hint={currencyChanged && issued ? 'Required: the currency changes after the order was issued' : 'Kept on the order’s trail'}>
          <input value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
      <ErrorBox error={error} />
      <div className="row prq-panel-foot">
        <span className="spacer" />
        <button className="btn btn-sm" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-primary btn-sm" onClick={save} disabled={busy || (currencyChanged && issued && reason.trim().length < 3)}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
