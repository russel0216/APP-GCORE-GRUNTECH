import { useCallback, useEffect, useState } from 'react';
import { OfficeLineAdvice, OfficeLineSelect, useOfficeLines, type CurrentOfficeLine } from '../../components/OfficeLine';
import { BudgetCard, type RequestBudget } from '../../components/BudgetCard';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DataList, type Column } from '../../components/DataList';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import { DocumentApproval, DecisionNote } from '../../components/ApprovalStepper';
import {
  Checkbox,
  ErrorBox,
  Field,
  Loading,
  Modal,
  ModalFoot,
  StatusBadge,
  formatDate,
  formatMoney,
  humanise,
  useToast,
} from '../../components/ui';
import { RecordPaymentModal, CellLink, paymentLink, TermsPicker } from './Receivables';
import { Stat } from '../../components/charts';
import { PersonSelect, usePeople } from '../../components/People';
import type { FilterDef } from '../../components/DataList';
import { qs } from '../../lib/api';
import { todayLocal } from '../../lib/day';
import { NumberInput } from '../../components/NumberInput';
import { SupplierPicker, type SupplierRef } from '../../components/SupplierPicker';
import { Attachments } from '../../components/Attachments';
import { SearchSelect } from '../../components/SearchSelect';
import { PendingFiles } from '../../components/PendingFiles';
import { uploadFiles, failedSummary, type FileState } from '../../lib/uploads';

/**
 * Accounts Payable — supplier bills and expense claims.
 *
 * The rule that shapes this screen: **a bill matched to a receiving posts no
 * job cost**. Receiving already incurred it when the goods arrived; posting
 * again would charge the project twice for the same peso. A bill with nothing
 * received behind it — a subcontractor's certificate, a service call — is the
 * first time that cost appears, so that one does post.
 */

const BILL_STATUSES = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PENDING_APPROVAL', label: 'Pending approval' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'PARTIALLY_PAID', label: 'Partly paid' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

interface Bill {
  id: string;
  /** Edit All, or Edit Own on a bill the viewer entered (2026-10-18) — the API's word. */
  canEdit?: boolean;
  /** Pending, and the viewer entered it, sent it or may edit it. */
  canWithdraw?: boolean;
  number: string;
  status: string;
  supplierInvoiceNo: string | null;
  billDate: string;
  dueDate: string;
  terms: string | null;
  deliveryDate: string | null;
  termsDays: number | null;
  termsLabel: string;
  purchaser: { id: string; name: string } | null;
  /** A purchaser with no login, typed by name. */
  purchaserName?: string | null;
  subtotal: number;
  vatRate: number;
  vatAmount: number;
  total: number;
  ewtRate: number;
  ewtAmount: number;
  netPayable: number;
  amountPaid: number;
  outstanding: number;
  daysOverdue: number;
  postedToJob: boolean;
  postedAt: string | null;
  notes: string | null;
  supplier: { id: string; code: string; name: string };
  order: { id: string; number: string; kind: string } | null;
  receiving: { id: string; number: string; receivedDate: string } | null;
  job: { id: string; number: string; name: string } | null;
  /** The API's word on where the cost goes; kind NONE is "Not allocated" (2026-12-25). */
  chargedTo?: { kind: string; label: string; places: { label: string; link: string | null }[] };
  costCategory: { id: string; name: string } | null;
  /** An office budget line — a bill with no purchase order and no project (2026-11-10). */
  officeBudgetLine?: CurrentOfficeLine | null;
  /** Where that line stands (GET /:id). */
  budget?: RequestBudget | null;
  lines: {
    id: string;
    description: string;
    quantity: number;
    unitPrice: number;
    amount: number;
    /** On a bill in another currency: the price and amount as the supplier billed them. */
    foreignUnitPrice?: number | null;
    foreignAmount?: number | null;
  }[];
  /** The currency the supplier billed in (2026-12-01); the money above is in pesos. */
  currency?: string;
  exchangeRate?: number | null;
  foreign?: { currency: string; subtotal: number; vatAmount: number; total: number; ewtAmount: number; netPayable: number } | null;
  allocations?: {
    id: string;
    amount: number;
    payment: { id: string; number: string; paymentDate: string; method: string; reference: string | null };
  }[];
}

interface PayablesSummary {
  payable: number;
  payableCount: number;
  pendingCount: number;
  pending: number;
  dueSoon: number;
  dueSoonCount: number;
  dueSoonDays: number;
  overdue: number;
  overdueCount: number;
  unallocated: number;
  unallocatedCount: number;
}

/** What a bill is charged to — each place a link, or a red "Not allocated". */
function ChargedTo({ charge }: { charge: Bill['chargedTo'] }) {
  if (!charge || charge.kind === 'NONE') {
    return <StatusBadge status="NOT_ALLOCATED" extra={{ NOT_ALLOCATED: 'danger' }} label="Not allocated" />;
  }
  return (
    <>
      {charge.places.map((p) => (
        <div key={p.label}>{p.link ? <CellLink to={p.link}>{p.label}</CellLink> : p.label}</div>
      ))}
    </>
  );
}

/** What is commonly withheld from a supplier; the BIR's highest rate is the most a bill may take. */
const COMMON_EWT_RATES = [0.005, 0.01, 0.02, 0.05, 0.1];
const MAX_EWT_RATE = 0.35;
/** "0.5%", "2%" — a fraction as a percentage, two decimals at most. */
const ratePct = (rate: number) => `${Number((rate * 100).toFixed(2))}%`;

/** The terms the A/P form offers as chips, and the filter's choices. */
const BILL_TERMS = [7, 15, 30, 45, 60];
const termsWords = (d: number) => (d === 0 ? 'On delivery' : `${d} Day${d === 1 ? '' : 's'}`);

/** A quantity as a bill line's note prints it: thousands separators, three decimals at most. */
const qtyWords = (n: number) => n.toLocaleString('en-PH', { maximumFractionDigits: 3 });

/** A line on the bill form; one taken from the purchase order says what was ordered and received. */
interface BillLine {
  description: string;
  quantity: number;
  unitPrice: number;
  fromOrder?: { unit: string; ordered: number; receivedHere: number; receivedAll: number };
}

/** GET /supplier-bills/order-lines — the order's lines for a bill against it. */
interface OrderLines {
  orderId: string;
  orderNumber: string;
  currency: string;
  exchangeRate: number | null;
  rateMissing: boolean;
  vatRate: number;
  vatInclusive: boolean;
  discountPct: number;
  lines: {
    orderItemId: string;
    description: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    /** The order's own price, in its currency. */
    orderUnitPrice: number;
    receivedHere: number;
    receivedAll: number;
  }[];
}

/** GET /supplier-bills/orders — a supplier's issued orders a bill may name. */
interface SupplierOrder {
  id: string;
  number: string;
  status: string;
  currency: string;
  total: number;
  job: { number: string; name: string } | null;
  /** Live bills already naming it. */
  bills: string[];
}

/** GET /supplier-bills/currencies — what the bill form's Currency offers. */
interface BillCurrencies {
  company: string;
  currencies: { code: string; label: string }[];
  rates: Record<string, number>;
}

interface UnbilledReceiving {
  id: string;
  number: string;
  receivedDate: string;
  invoiceRefNo: string | null;
  order: {
    id: string;
    number: string;
    total: number;
    supplier: { id: string; name: string };
    job: { id: string; number: string; name: string } | null;
  };
  receivedValue: number;
  waitingDays: number;
}

export function Payables() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [queue, setQueue] = useState<UnbilledReceiving[] | null>(null);
  const [creating, setCreating] = useState<UnbilledReceiving | 'blank' | null>(null);
  const [reload, setReload] = useState(0);
  const fromReceiving = params.get('fromReceiving');

  const loadQueue = useCallback(async () => {
    try {
      setQueue(await api.get<UnbilledReceiving[]>('/supplier-bills/queue/unbilled'));
    } catch {
      setQueue([]);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue, reload]);

  function clearHandoff() {
    if (!params.has('fromReceiving')) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('fromReceiving');
        return next;
      },
      { replace: true },
    );
  }

  /*
    `?fromReceiving=<id>` — the receiving's "Enter supplier bill" lands here.
    It opens the same form as the queue's "Enter bill", taken from the queue
    so the figures are the ones the queue would have offered. A receiving that
    is not in the queue has been billed already (or is not ours to bill), and
    saying so beats opening a blank form that would bill it twice.
  */
  useEffect(() => {
    if (!fromReceiving || !queue) return;
    const match = queue.find((r) => r.id === fromReceiving);
    if (match && can('gfin.ap.create')) setCreating(match);
    else if (!match) toast('error', 'That receiving is not waiting on a bill — it may already have one');
    clearHandoff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromReceiving, queue]);

  const { people: buyers } = usePeople('gchain.purchase_orders.create');

  const columns: Column<Bill>[] = [
    {
      key: 'number',
      label: 'Bill No.',
      sortKey: 'number',
      width: '160px',
      render: (r) => (
        <div>
          <span className="mono">{r.number}</span>
          {r.supplierInvoiceNo && <div className="faint mono">{r.supplierInvoiceNo}</div>}
        </div>
      ),
    },
    {
      key: 'supplier',
      label: 'Company / Vendor',
      render: (r) => (
        <div>
          <div>
            <CellLink to={`/g-chain/suppliers/${r.supplier.id}`}>{r.supplier.name}</CellLink>
          </div>
          <div className="faint">
            {r.order && `Order ${r.order.number}`}
            {r.receiving && (
              <>
                {r.order && ' · '}
                <CellLink to={`/g-chain/incoming/${r.receiving.id}`} className="mono">
                  {r.receiving.number}
                </CellLink>
              </>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'chargedTo',
      label: 'Charged to',
      render: (r) => (
        <div className="fin-charged">
          <ChargedTo charge={r.chargedTo} />
        </div>
      ),
    },
    {
      key: 'netPayable',
      label: 'Amount',
      align: 'right',
      render: (r) => (
        <div>
          <div className="mono">{formatMoney(r.netPayable)}</div>
          {r.status === 'PAID' ? (
            <div className="faint">paid</div>
          ) : r.outstanding > 0 && (r.status === 'APPROVED' || r.status === 'PARTIALLY_PAID') && r.outstanding < r.netPayable ? (
            <div className="faint">{formatMoney(r.outstanding)} left</div>
          ) : r.ewtAmount > 0 ? (
            <div className="faint">less {formatMoney(r.ewtAmount)} withheld</div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'deliveryDate',
      label: 'Date of delivery',
      sortKey: 'deliveryDate',
      render: (r) => (r.deliveryDate ? formatDate(r.deliveryDate) : <span className="faint">—</span>),
    },
    {
      key: 'terms',
      label: 'Payment terms',
      render: (r) => <span className="badge">{r.termsLabel}</span>,
    },
    {
      key: 'dueDate',
      label: 'Due date',
      sortKey: 'dueDate',
      render: (r) => (
        <div>
          <div>{formatDate(r.dueDate)}</div>
          {r.outstanding > 0 && r.daysOverdue > 0 && (r.status === 'APPROVED' || r.status === 'PARTIALLY_PAID') && (
            <div className="faint warn">{r.daysOverdue} days late</div>
          )}
        </div>
      ),
    },
    {
      key: 'purchaser',
      label: 'Purchaser / Buyer',
      render: (r) => r.purchaser?.name ?? r.purchaserName ?? <span className="faint">—</span>,
    },
    {
      key: 'status',
      label: 'Status',
      render: (r) => <StatusBadge status={r.status} />,
    },
    { key: 'billDate', label: 'Bill date', sortKey: 'billDate', optional: true, render: (r) => formatDate(r.billDate) },
    {
      key: 'total',
      label: 'Billed',
      align: 'right',
      optional: true,
      render: (r) => <span className="mono faint">{formatMoney(r.total)}</span>,
    },
    {
      key: 'posted',
      label: 'Job cost',
      optional: true,
      render: (r) =>
        r.postedToJob ? (
          <span title="This bill was the first time that cost appeared">
            <StatusBadge status="CHARGED" extra={{ CHARGED: 'ok' }} label="charged" />
          </span>
        ) : r.receiving ? (
          <span title={`${r.receiving.number} already incurred it`}>
            <StatusBadge status="INCURRED" extra={{ INCURRED: '' }} label="already incurred" />
          </span>
        ) : (
          <span className="faint">—</span>
        ),
    },
  ];

  const filters: FilterDef[] = [
    { key: 'status', label: 'Status', options: BILL_STATUSES },
    { key: 'outstanding', label: 'Balance', options: [{ value: 'true', label: 'Outstanding only' }] },
    { key: 'overdue', label: 'Overdue', options: [{ value: 'true', label: 'Overdue only' }] },
    { key: 'dueSoon', label: 'Due soon', options: [{ value: 'true', label: 'Due in the next 7 days' }] },
    { key: 'pending', label: 'Pending', options: [{ value: 'true', label: 'Draft or pending approval' }] },
    { key: 'allocation', label: 'Charged to', options: [{ value: 'none', label: 'Not allocated' }] },
    {
      key: 'purchaserId',
      label: 'Purchaser / Buyer',
      options: [{ value: 'none', label: 'Nobody named' }, ...buyers.map((p) => ({ value: p.id, label: p.name }))],
    },
    {
      key: 'supplierId',
      label: 'Supplier / Vendor',
      type: 'lookup',
      placeholder: 'Type a supplier name…',
      search: async (term: string) =>
        (await api.get<{ id: string; code: string; name: string }[]>(`/suppliers/lookup${qs({ q: term })}`)).map((c) => ({
          value: c.id,
          label: `${c.name} · ${c.code}`,
        })),
      describe: async (id: string) => {
        const c = await api.get<{ name: string; code: string }>(`/suppliers/${id}`);
        return `${c.name} · ${c.code}`;
      },
    },
    { key: 'termsDays', label: 'Payment terms', options: [0, ...BILL_TERMS].map((d) => ({ value: String(d), label: termsWords(d) })) },
    { key: 'dueFrom', toKey: 'dueTo', label: 'Due date', type: 'dateRange' },
    { key: 'deliveredFrom', toKey: 'deliveredTo', label: 'Date of delivery', type: 'dateRange' },
  ];

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">Accounts Payable</h1>

      {queue && queue.length > 0 && (
        <div className="card">
          <h3 className="card-title">
            {queue.length} receiving{queue.length === 1 ? '' : 's'} with no bill yet
          </h3>
          <p className="muted">
            Goods arrived and were charged to the project. The supplier's invoice is what turns
            that into something payable.
          </p>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Receiving</th>
                  <th>Supplier</th>
                  <th>Project</th>
                  <th className="right">Value received</th>
                  <th className="right">Waiting</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {queue.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/g-chain/incoming/${r.id}`} className="mono">
                        {r.number}
                      </Link>
                      <div className="faint">{formatDate(r.receivedDate)}</div>
                    </td>
                    <td>
                      <Link to={`/g-chain/suppliers/${r.order.supplier.id}`}>{r.order.supplier.name}</Link>
                    </td>
                    <td className="faint">
                      {r.order.job ? `${r.order.job.number} — ${r.order.job.name}` : 'Stock'}
                    </td>
                    <td className="right mono">{formatMoney(r.receivedValue)}</td>
                    <td className="right">
                      <span className={r.waitingDays > 30 ? 'warn' : 'faint'}>{r.waitingDays}d</span>
                    </td>
                    <td className="right">
                      {can('gfin.ap.create') && (
                        <button className="btn btn-sm btn-primary" onClick={() => setCreating(r)}>
                          Enter bill
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <DataList<Bill>
        printButton
        exportable={false}
        listKey="supplier-bills"
        endpoint="/supplier-bills"
        printPath="/api/supplier-bills/pdf"
        reportPath="/g-fin/reports?kind=payables"
        menuItems={[{ label: 'Payables aging', onSelect: () => navigate('/g-fin/reports?kind=payables-aging') }]}
        columns={columns}
        rowKey={(r) => r.id}
        reloadToken={reload}
        selectable
        summary={(raw) => {
          const sum = raw as unknown as PayablesSummary | undefined;
          if (!sum) return null;
          return (
            <>
              <Stat
                label="Sum of all payables"
                value={formatMoney(sum.payable)}
                figure
                sub={`${sum.payableCount} approved bill${sum.payableCount === 1 ? '' : 's'} to pay`}
                to="/g-fin/ap?outstanding=true"
              />
              <Stat
                label="Pending bills"
                value={String(sum.pendingCount)}
                sub={`${formatMoney(sum.pending)} draft or awaiting approval`}
                to="/g-fin/ap?pending=true"
              />
              <Stat
                label={`Due in ${sum.dueSoonDays} days`}
                value={formatMoney(sum.dueSoon)}
                figure
                accent={sum.dueSoon > 0 ? 'warn' : undefined}
                sub={`${sum.dueSoonCount} bill${sum.dueSoonCount === 1 ? '' : 's'}`}
                to="/g-fin/ap?dueSoon=true"
              />
              <Stat
                label="Overdue"
                value={formatMoney(sum.overdue)}
                figure
                accent={sum.overdue > 0 ? 'warn' : undefined}
                sub={`${sum.overdueCount} past the due date`}
                to="/g-fin/ap?overdue=true"
              />
              {sum.unallocatedCount > 0 && (
                <Stat
                  label="Not allocated"
                  value={formatMoney(sum.unallocated)}
                  figure
                  accent="danger"
                  sub={`${sum.unallocatedCount} bill${sum.unallocatedCount === 1 ? '' : 's'} with no project, order or office budget`}
                  to="/g-fin/ap?allocation=none"
                />
              )}
            </>
          );
        }}
        searchPlaceholder="Search bill no., supplier, their invoice, purchaser, PO…"
        emptyTitle="No supplier bills yet"
        emptyHint="A bill matched to a receiving charges the project nothing further; one with nothing received behind it is charged when approved."
        onRowClick={(r) => navigate(`/g-fin/ap/${r.id}`)}
        filters={filters}
        actions={
          can('gfin.ap.create') ? (
            <button className="btn btn-primary btn-sm" onClick={() => setCreating('blank')}>
              + New supplier bill
            </button>
          ) : null
        }
      />

      {creating && (
        <NewBillModal
          from={creating === 'blank' ? null : creating}
          onClose={() => setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            setReload((r) => r + 1);
            navigate(`/g-fin/ap/${id}`);
          }}
        />
      )}
    </div>
  );
}

/** Whole days from one stored date to another — a bill's terms, read back off its dates. */
function daysFrom(from: string, to: string): number {
  const ms = Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 86_400_000)) : 0;
}

/**
 * Entering a supplier bill — blank, or from a receiving in the queue — or,
 * with `existing`, modifying a draft one (`PUT /supplier-bills/:id`). A bill
 * against an order keeps its order and receiving: that receiving is what
 * stops approval charging the project a second time.
 */
function NewBillModal({
  from,
  existing,
  onClose,
  onCreated,
}: {
  from: UnbilledReceiving | null;
  /** A draft bill to modify. */
  existing?: Bill;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [jobs, setJobs] = useState<{ id: string; number: string; name: string }[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [settings, setSettings] = useState<{
    defaultTermsDays: number;
    supplierEwtGoods: number;
    supplierEwtServices: number;
    vatRate: number;
  } | null>(null);

  const today = todayLocal();
  // A bill entered VAT-inclusive stores its lines as typed and its subtotal
  // with the VAT backed out — so the two differ exactly when it was.
  const existingLineTotal = existing ? existing.lines.reduce((s, l) => s + l.amount, 0) : 0;
  // The draft's own supplier, or the order's behind the receiving; else picked.
  const [supplier, setSupplier] = useState<SupplierRef | null>(
    existing
      ? { id: existing.supplier.id, name: existing.supplier.name }
      : from
        ? { id: from.order.supplier.id, name: from.order.supplier.name }
        : null,
  );
  const officeBudgets = useOfficeLines();
  const [form, setForm] = useState({
    jobId: existing?.job?.id ?? from?.order.job?.id ?? '',
    costCategoryId: existing?.costCategory?.id ?? '',
    officeBudgetLineId: existing?.officeBudgetLine?.id ?? '',
    supplierInvoiceNo: existing?.supplierInvoiceNo ?? from?.invoiceRefNo ?? '',
    billDate: existing?.billDate.slice(0, 10) ?? today,
    // The receiving's date, else typed: the terms run from it.
    deliveryDate: existing?.deliveryDate?.slice(0, 10) ?? from?.receivedDate.slice(0, 10) ?? '',
    terms: existing ? existing.termsDays ?? daysFrom(existing.billDate, existing.dueDate) : 30,
    purchaserId: existing?.purchaser?.id ?? '',
    // A purchaser with no login is typed (2026-10-16, the owner's call).
    purchaserName: existing?.purchaserName ?? '',
    typingPurchaser: !!existing?.purchaserName,
    vatInclusive: existing ? Math.abs(existing.subtotal - existingLineTotal) > 0.005 : false,
    ewtRate: existing?.ewtRate ?? 0,
    notes: existing?.notes ?? '',
  });
  const [typingEwt, setTypingEwt] = useState(false);
  // The currency the supplier billed in (2026-12-01): the lines are typed in
  // it and the API converts them to pesos at the rate.
  const [currencies, setCurrencies] = useState<BillCurrencies | null>(null);
  const [currency, setCurrency] = useState<string>(existing?.currency ?? 'PHP');
  const [rate, setRate] = useState<number | ''>(existing?.exchangeRate ?? '');
  const [lines, setLines] = useState<BillLine[]>(
    existing
      ? existing.lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.foreignUnitPrice ?? l.unitPrice }))
      : [
          {
            description: from ? `Goods received on ${from.number}` : '',
            quantity: 1,
            unitPrice: from?.receivedValue ?? 0,
          },
        ],
  );
  // A bill against a receiving starts from its purchase order's lines
  // (2026-11-11, the owner's call): every line at the ordered quantity and
  // price, what was received beside it, and the order's discount and VAT.
  const [orderLines, setOrderLines] = useState<OrderLines | null>(null);
  // Files picked on the form, filed on the bill when it is saved (2026-11-11).
  const [files, setFiles] = useState<File[]>([]);
  const [fileStates, setFileStates] = useState<Record<number, FileState>>({});
  // The purchase order the bill names (2026-12-09, help tickets
  // GT-HT-2026-0048 / 0050 / 0053): the queue's receiving's order, the draft's
  // own, or one of the supplier's issued orders picked here — a bill that
  // arrives before the goods (a downpayment, a proforma) names its order too.
  const [orderId, setOrderId] = useState<string>(existing?.order?.id ?? from?.order.id ?? '');
  const [supplierOrders, setSupplierOrders] = useState<SupplierOrder[] | null>(null);
  // VAT (2026-12-09, GT-HT-2026-0057): an imported bill carries none. A bill on
  // an order takes the order's; the tick switches it off by hand.
  const [applyVat, setApplyVat] = useState<boolean>(existing ? existing.vatRate > 0 : true);
  /** Fill the bill from an order: its lines, currency, rate, VAT and "prices include VAT". */
  function fillFromOrder(o: OrderLines) {
    setOrderLines(o);
    setApplyVat(o.vatRate > 0);
    if (o.lines.length === 0) return;
    // An order in another currency is billed in it, at the order's own rate.
    const foreignOrder = o.exchangeRate != null || o.rateMissing;
    if (foreignOrder) {
      setCurrency(o.currency);
      if (o.exchangeRate) setRate(o.exchangeRate);
    }
    setLines(
      o.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: foreignOrder ? l.orderUnitPrice : l.unitPrice,
        fromOrder: { unit: l.unit, ordered: l.quantity, receivedHere: l.receivedHere, receivedAll: l.receivedAll },
      })),
    );
    setForm((f) => ({ ...f, vatInclusive: o.vatInclusive }));
  }
  useEffect(() => {
    if (existing || !from) return;
    api
      .get<OrderLines>(`/supplier-bills/order-lines?orderId=${from.order.id}&receivingId=${from.id}`)
      .then(fillFromOrder)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The supplier's orders a bill may name — not on a bill from the receivings queue.
  const supplierId = supplier?.id ?? null;
  useEffect(() => {
    if (from || !supplierId) {
      setSupplierOrders(null);
      return;
    }
    api
      .get<SupplierOrder[]>(`/supplier-bills/orders?supplierId=${supplierId}`)
      .then(setSupplierOrders)
      .catch(() => setSupplierOrders([]));
  }, [from, supplierId]);
  /** Picking an order fills the bill from it; "none" leaves the lines as they are. */
  function pickOrder(id: string) {
    setOrderId(id);
    if (!id) {
      setOrderLines(null);
      return;
    }
    api
      .get<OrderLines>(`/supplier-bills/order-lines?orderId=${id}`)
      .then(fillFromOrder)
      .catch((err) => setError(err));
  }
  // What the bill is matched to: the queue's receiving, or the draft's own
  // (while it still names the order that receiving was against).
  const keepsReceiving = !!existing?.receiving && orderId === (existing.order?.id ?? '');
  const matchedTo = from?.number ?? (keepsReceiving ? existing?.receiving?.number : null) ?? null;
  const onOrder = !!orderId;
  const pickedOrder = supplierOrders?.find((o) => o.id === orderId) ?? null;

  useEffect(() => {
    api.get<typeof jobs>('/jobs/lookup?includeClosed=true').then(setJobs).catch(() => {});
    api.get<{ id: string; name: string }[]>('/reference/cost-categories').then(setCategories).catch(() => {});
    api
      .get<BillCurrencies>('/supplier-bills/currencies')
      .then((c) => {
        setCurrencies(c);
        if (!existing) setCurrency((cur) => (cur === 'PHP' ? c.company : cur));
      })
      .catch(() => {});
    api
      .get<{ defaultTermsDays: number; supplierEwtGoods: number; supplierEwtServices: number; vatRate: number }>(
        '/finance-settings',
      )
      .then((s) => {
        setSettings(s);
        // A draft keeps the terms its own dates say.
        if (!existing) setForm((f) => ({ ...f, terms: s.defaultTermsDays }));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A draft keeps the VAT rate it was entered with; a new bill takes the
  // order's, else today's. "Apply VAT" unticked makes it 0% (an import).
  const fullRate =
    (existing && existing.vatRate > 0 ? existing.vatRate : null) ??
    (orderLines && orderLines.vatRate > 0 ? orderLines.vatRate : null) ??
    settings?.vatRate ??
    0.12;
  const vatRate = applyVat ? fullRate : 0;
  const goodsRate = settings?.supplierEwtGoods ?? 0.01;
  const servicesRate = settings?.supplierEwtServices ?? 0.02;
  // The rates offered (help tickets GT-HT-2026-0064 and 0069): the common ones
  // and the two Finance Settings names. Any other, one already on the draft
  // included, is typed under "Other".
  const ewtRates = [...new Set([...COMMON_EWT_RATES, goodsRate, servicesRate])].filter((x) => x > 0).sort((a, b) => a - b);
  const otherEwt = typingEwt || (form.ewtRate > 0 && !ewtRates.includes(form.ewtRate));
  const ewtTooHigh = form.ewtRate > MAX_EWT_RATE;
  const linesGross = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  // The order's discount, on what is left of its lines: a line of its own.
  const discountPct = orderLines?.discountPct ?? 0;
  const discount = discountPct > 0 ? Math.round(linesGross * discountPct) / 100 : 0;
  const discountLine =
    discount > 0
      ? { description: `Less: discount (${+(discountPct).toFixed(4)}%) per ${orderLines?.orderNumber}`, quantity: 1, unitPrice: -discount }
      : null;
  const lineTotal = linesGross - discount;
  const subtotal = form.vatInclusive ? lineTotal / (1 + vatRate) : lineTotal;
  const vatAmount = subtotal * vatRate;
  const total = subtotal + vatAmount;
  const ewtAmount = subtotal * form.ewtRate;
  const netPayable = total - ewtAmount;

  const company = currencies?.company ?? 'PHP';
  const foreign = currency !== company;
  const cm = (n: number) => formatMoney(n, currency);
  /** Switching the currency on a bill from an order puts the order's prices back in that currency. */
  function changeCurrency(next: string) {
    setCurrency(next);
    if (next !== company && !rate) {
      const r = orderLines?.currency === next && orderLines.exchangeRate ? orderLines.exchangeRate : currencies?.rates[next];
      if (r) setRate(r);
    }
    if (!orderLines) return;
    setLines((ls) =>
      ls.map((l, i) => {
        const src = orderLines.lines[i];
        if (!src || !l.fromOrder) return l;
        return { ...l, unitPrice: next === orderLines.currency ? src.orderUnitPrice : next === company ? src.unitPrice : l.unitPrice };
      }),
    );
  }

  const { people: buyers } = usePeople('gchain.purchase_orders.create');
  const dueDate = (() => {
    const d = new Date(`${form.deliveryDate || form.billDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + form.terms);
    return d.toISOString().slice(0, 10);
  })();

  async function create() {
    if (!supplier) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        supplierId: supplier.id,
        orderId: orderId || null,
        receivingId: from ? from.id : keepsReceiving ? existing?.receiving?.id ?? null : null,
        jobId: form.jobId || null,
        costCategoryId: form.costCategoryId || null,
        officeBudgetLineId: onOrder || form.jobId ? null : form.officeBudgetLineId || null,
        supplierInvoiceNo: form.supplierInvoiceNo || null,
        billDate: form.billDate,
        deliveryDate: form.deliveryDate || null,
        termsDays: form.terms,
        // Left empty on a bill against an order, the order's author is the purchaser.
        purchaserId: form.typingPurchaser ? null : form.purchaserId || null,
        purchaserName: form.typingPurchaser ? form.purchaserName.trim() || null : null,
        vatRate,
        vatInclusive: applyVat && form.vatInclusive,
        ewtRate: form.ewtRate,
        currency,
        exchangeRate: foreign && rate ? Number(rate) : null,
        notes: form.notes || null,
        lines: [
          ...lines
            .filter((l) => l.description.trim() && l.unitPrice !== 0 && l.quantity !== 0)
            .map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice })),
          ...(discountLine ? [discountLine] : []),
        ],
      };
      const saved = existing
        ? await api.put<{ id: string }>(`/supplier-bills/${existing.id}`, body)
        : await api.post<{ id: string }>('/supplier-bills', body);
      if (files.length) {
        // One file at a time; a file not filed is named with the reason
        // (2026-12-09, GT-HT-2026-0055/0058). The bill stands either way.
        setFileStates({});
        const outcome = await uploadFiles('supplier_bill', saved.id, files, (i, st) => setFileStates((cur) => ({ ...cur, [i]: st })));
        const notFiled = failedSummary(outcome);
        if (notFiled) {
          toast('error', `Bill saved. ${notFiled}. Add it on the bill's page`);
          onCreated(saved.id);
          return;
        }
      }
      toast('ok', existing ? 'Saved' : 'Bill entered — submit it for approval next');
      onCreated(saved.id);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={
        existing
          ? `Modify supplier bill ${existing.number}`
          : from
            ? `New supplier bill for ${from.number}`
            : 'New supplier bill'
      }
      onClose={onClose}
      wide
      footer={
        <ModalFoot onCancel={onClose} busy={busy}>
          <button
            className="btn btn-primary"
            onClick={create}
            disabled={busy || !supplier || lineTotal <= 0 || ewtTooHigh}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />

      {matchedTo ? (
        <div className="alert info">
          This bill is matched to <span className="mono">{matchedTo}</span>. The goods were
          already charged to the project when they arrived, so approving this bill makes it
          payable and charges nothing further.
        </div>
      ) : onOrder ? (
        <div className="alert info">
          This bill names a purchase order. Approving it makes it payable and charges nothing —
          the goods are charged to the project when the Incoming report receives them.
        </div>
      ) : (
        <div className="alert warn">
          A bill with no receiving behind it — a subcontractor's certificate, a service call —
          <strong> is</strong> charged to the project it names when approved. Leave the project
          empty if it belongs to overheads.
        </div>
      )}

      <div className="grid grid-2">
        <Field label="Supplier" required>
          {/* The order fixes the supplier. */}
          <SupplierPicker
            value={supplier}
            onChange={setSupplier}
            onError={setError}
            disabled={onOrder}
            autoFocus={!onOrder}
          />
        </Field>
        <Field label="Their invoice number">
          <input
            value={form.supplierInvoiceNo}
            onChange={(e) => setForm({ ...form, supplierInvoiceNo: e.target.value })}
          />
        </Field>
      </div>

      {!from && supplier && (
        <Field
          label="Purchase order"
          hint={
            supplierOrders === null
              ? 'Listing the supplier’s orders…'
              : supplierOrders.length === 0 && !orderId
                ? 'This supplier has no issued purchase order'
                : pickedOrder?.bills.length
                  ? `Already named by ${pickedOrder.bills.join(', ')}`
                  : 'Picking one fills the bill from it: its lines, currency, rate and VAT'
          }
        >
          <SearchSelect value={orderId} onChange={(e) => pickOrder(e.target.value)}>
            <option value="">— none —</option>
            {existing?.order && !supplierOrders?.some((o) => o.id === existing.order?.id) && (
              <option value={existing.order.id}>{existing.order.number}</option>
            )}
            {(supplierOrders ?? []).map((o) => (
              <option key={o.id} value={o.id}>
                {o.number} — {formatMoney(o.total, o.currency)}
                {o.job ? ` · ${o.job.number}` : ''} · {o.status === 'ISSUED' ? 'not yet received' : o.status === 'RECEIVED' ? 'received' : 'partly received'}
              </option>
            ))}
          </SearchSelect>
        </Field>
      )}

      <div className="grid grid-2">
        <Field label="Bill date">
          <input
            type="date"
            value={form.billDate}
            onChange={(e) => setForm({ ...form, billDate: e.target.value })}
          />
        </Field>
        <Field
          label="Date of delivery"
          hint={matchedTo ? `Received on ${matchedTo}` : 'When the goods or the work were delivered — the terms run from it'}
        >
          <input
            type="date"
            value={form.deliveryDate}
            onChange={(e) => setForm({ ...form, deliveryDate: e.target.value })}
          />
        </Field>
      </div>

      <div className="grid grid-2">
        <Field label="Payment terms" hint={`Due ${formatDate(dueDate)} — the ${form.deliveryDate ? 'delivery' : 'bill date'} plus the terms`}>
          <TermsPicker value={form.terms} onChange={(d) => setForm({ ...form, terms: d })} />
        </Field>
        <Field
          label="Purchaser / Buyer"
          hint={
            <>
              {form.typingPurchaser
                ? 'Someone with no login, by name. '
                : onOrder && !form.purchaserId
                  ? "Left empty, the order's author. "
                  : ''}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setForm({ ...form, typingPurchaser: !form.typingPurchaser })}
              >
                {form.typingPurchaser ? 'Pick from the list' : 'Not on the list? Type a name'}
              </button>
            </>
          }
        >
          {form.typingPurchaser ? (
            <input
              value={form.purchaserName}
              maxLength={120}
              placeholder="The purchaser's name"
              onChange={(e) => setForm({ ...form, purchaserName: e.target.value })}
            />
          ) : (
            <PersonSelect
              value={form.purchaserId}
              onChange={(id) => setForm({ ...form, purchaserId: id })}
              people={buyers}
              current={existing?.purchaser ?? null}
              placeholder={onOrder ? "— the order's author —" : '— none —'}
            />
          )}
        </Field>
      </div>

      <div className="grid grid-2">
        <Field label="Project" hint={onOrder ? 'Carried from the order' : 'For office costs, leave empty and choose the office budget line'}>
          <SearchSelect value={form.jobId} onChange={(e) => setForm({ ...form, jobId: e.target.value })}>
            <option value="">— none —</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.number} — {j.name}
              </option>
            ))}
          </SearchSelect>
        </Field>
        <Field label="Budget line">
          <select
            value={form.costCategoryId}
            onChange={(e) => setForm({ ...form, costCategoryId: e.target.value })}
          >
            <option value="">— none —</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {!onOrder && !form.jobId && (officeBudgets.length > 0 || form.officeBudgetLineId) && (
        <Field
          label="Office budget line"
          hint={<OfficeLineAdvice budgets={officeBudgets} value={form.officeBudgetLineId} amount={subtotal} onPick={(lineId) => setForm({ ...form, officeBudgetLineId: lineId })} />}
        >
          <OfficeLineSelect
            budgets={officeBudgets}
            value={form.officeBudgetLineId}
            current={existing?.officeBudgetLine}
            none="— none (not charged to an office budget) —"
            onChange={(lineId) => setForm({ ...form, officeBudgetLineId: lineId })}
          />
        </Field>
      )}
      {!onOrder && !form.jobId && !form.officeBudgetLineId && (
        <div className="alert warn">
          Not allocated: choose the purchase order, project or office budget line this is for. You can still save it, and
          the approver will see that it is not allocated.
        </div>
      )}

      <div className="grid grid-2">
        <Field label="Currency" hint={foreign ? `Type the lines in ${currency}, as the supplier billed them` : undefined}>
          <select value={currency} onChange={(e) => changeCurrency(e.target.value)}>
            {(currencies?.currencies ?? [{ code: currency, label: currency }]).map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        {foreign && (
          <Field
            label={`Rate to ${company}`}
            required
            hint={
              rate
                ? `${company} ${Number(rate).toLocaleString('en-PH', { maximumFractionDigits: 6 })} to one ${currency} — Accounts Payable owes the pesos`
                : `${company} per one ${currency}; left empty, Company Settings › Exchange rates`
            }
          >
            <NumberInput kind="decimal" value={rate} onChange={(e) => setRate(e.target.value === '' ? '' : Number(e.target.value))} />
          </Field>
        )}
      </div>

      <h4 className="fin-section-title">Lines</h4>
      {orderLines && (
        <p className="muted">
          The lines of {orderLines.orderNumber}, at the ordered quantity and price
          {foreign ? ` in ${currency}` : orderLines.exchangeRate ? ` — ${orderLines.currency} prices in pesos at ${orderLines.exchangeRate} to one ${orderLines.currency}` : ''}
          . Remove a cancelled item, and change a quantity to what the supplier invoices.
        </p>
      )}
      {orderLines?.rateMissing && !rate && (
        <div className="alert warn">
          {orderLines.orderNumber} is in {orderLines.currency} with no rate to {company} — type the rate above.
        </div>
      )}
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Description</th>
              <th className="right">Qty</th>
              <th className="right">Unit price{foreign ? ` (${currency})` : ''}</th>
              <th className="right">Amount</th>
              <th className="right">VAT ({(vatRate * 100).toFixed(0)}%)</th>
              <th className="right">Amount incl. VAT</th>
              <th className="fin-col-tight" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <input
                    value={l.description}
                    onChange={(e) => {
                      const next = [...lines];
                      next[i] = { ...l, description: e.target.value };
                      setLines(next);
                    }}
                  />
                  {l.fromOrder && (
                    <div className={`hint fin-line-note${l.fromOrder.receivedAll > 0 ? '' : ' is-missing'}`}>
                      {l.fromOrder.receivedAll > 0
                        ? `Ordered ${qtyWords(l.fromOrder.ordered)} ${l.fromOrder.unit}` +
                          (l.fromOrder.receivedHere > 0 ? ` · ${qtyWords(l.fromOrder.receivedHere)} received on ${from?.number}` : '') +
                          (l.fromOrder.receivedAll !== l.fromOrder.receivedHere
                            ? ` · ${qtyWords(l.fromOrder.receivedAll)} received in all`
                            : '')
                        : `Ordered ${qtyWords(l.fromOrder.ordered)} ${l.fromOrder.unit} · nothing received — remove it if the item was cancelled`}
                    </div>
                  )}
                </td>
                <td>
                  <NumberInput
                    kind="quantity"
                    step="0.01"
                    value={l.quantity}
                    onChange={(e) => {
                      const next = [...lines];
                      next[i] = { ...l, quantity: Number(e.target.value) };
                      setLines(next);
                    }}
                    className="fin-amount-input"
                  />
                </td>
                <td>
                  <NumberInput
                    kind="money"
                    step="0.01"
                    value={l.unitPrice}
                    onChange={(e) => {
                      const next = [...lines];
                      next[i] = { ...l, unitPrice: Number(e.target.value) };
                      setLines(next);
                    }}
                    className="fin-amount-input"
                  />
                </td>
                <td className="right mono">{cm(l.quantity * l.unitPrice)}</td>
                {/* Each line's VAT and amount with VAT (2026-10-16): backed out
                    of the line when their prices include it, added otherwise. */}
                {(() => {
                  const amount = l.quantity * l.unitPrice;
                  const incl = form.vatInclusive ? amount : amount * (1 + vatRate);
                  const vat = form.vatInclusive ? amount - amount / (1 + vatRate) : amount * vatRate;
                  return (
                    <>
                      <td className="right mono">{cm(vat)}</td>
                      <td className="right mono">{cm(incl)}</td>
                    </>
                  );
                })()}
                <td className="right">
                  {lines.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      title="Remove"
                      aria-label={`Remove line ${i + 1}`}
                      onClick={() => setLines(lines.filter((_, j) => j !== i))}
                    >
                      ✕
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {discountLine && (
              <tr>
                <td>{discountLine.description}</td>
                <td className="right mono">1</td>
                <td className="right mono">{cm(discountLine.unitPrice)}</td>
                <td className="right mono">{cm(discountLine.unitPrice)}</td>
                <td className="right mono">
                  {cm(form.vatInclusive ? discountLine.unitPrice - discountLine.unitPrice / (1 + vatRate) : discountLine.unitPrice * vatRate)}
                </td>
                <td className="right mono">
                  {cm(form.vatInclusive ? discountLine.unitPrice : discountLine.unitPrice * (1 + vatRate))}
                </td>
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <button
        className="btn btn-sm fin-gap-top-sm"
        onClick={() => setLines([...lines, { description: '', quantity: 1, unitPrice: 0 }])}
      >
        + Add line
      </button>

      <div className="grid grid-2 fin-gap-top">
        <div>
          <Checkbox
            checked={applyVat}
            onChange={setApplyVat}
            label={`Apply VAT (${(fullRate * 100).toFixed(0)}%) — untick for an import or a supplier that bills no VAT`}
          />
          {applyVat && (
            <Checkbox
              checked={form.vatInclusive}
              onChange={(v) => setForm({ ...form, vatInclusive: v })}
              label="Their prices already include VAT"
            />
          )}
          <Field
            label="Withhold from this supplier"
            hint="Withheld on the subtotal, never on the VAT. Zero unless you are sure."
          >
            <select
              value={otherEwt ? 'other' : form.ewtRate}
              onChange={(e) => {
                const other = e.target.value === 'other';
                setTypingEwt(other);
                if (!other) setForm({ ...form, ewtRate: Number(e.target.value) });
              }}
            >
              <option value={0}>None</option>
              {ewtRates.map((x) => (
                <option key={x} value={x}>
                  {ratePct(x)}
                  {x === goodsRate ? ' — goods' : x === servicesRate ? ' — services / subcontract' : ''}
                </option>
              ))}
              <option value="other">Other…</option>
            </select>
          </Field>
          {otherEwt && (
            <Field
              label="Withholding rate (%)"
              error={ewtTooHigh ? `Enter ${ratePct(MAX_EWT_RATE)} or less` : undefined}
            >
              <NumberInput
                kind="percent"
                min={0}
                max={MAX_EWT_RATE * 100}
                value={form.ewtRate ? Number((form.ewtRate * 100).toFixed(2)) : ''}
                onChange={(e) => setForm({ ...form, ewtRate: Number((Number(e.target.value) / 100).toFixed(4)) || 0 })}
              />
            </Field>
          )}
          <Field label="Notes">
            <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
        </div>

        <dl className="kv">
          <dt>Subtotal</dt>
          <dd className="mono">{cm(subtotal)}</dd>
          <dt>VAT {(vatRate * 100).toFixed(0)}%</dt>
          <dd className="mono">{cm(vatAmount)}</dd>
          <dt>
            <strong>Total</strong>
          </dt>
          <dd className="mono">
            <strong>{cm(total)}</strong>
          </dd>
          <dt>Less: withheld</dt>
          <dd className="mono">({cm(ewtAmount)})</dd>
          <dt>
            <strong>Net payable</strong>
          </dt>
          <dd className="mono">
            <strong>{cm(netPayable)}</strong>
          </dd>
          {foreign && rate ? (
            <>
              <dt>In {company}, at {Number(rate).toLocaleString('en-PH', { maximumFractionDigits: 6 })}</dt>
              <dd className="mono">{formatMoney(netPayable * Number(rate), company)}</dd>
            </>
          ) : null}
        </dl>
      </div>

      <h4 className="fin-section-title">Attachments</h4>
      <p className="muted">
        The supplier's invoice, the delivery receipt or anything that supports the bill — filed with the bill when you
        save, so the approvers see them from the first step.
        {existing ? ' Files already on it stay; add more here or on its page.' : ''}
      </p>
      <PendingFiles entityType="supplier_bill" files={files} onChange={setFiles} states={fileStates} accept="image/*,application/pdf,.xlsx,.xls,.csv,.docx,.doc" label="Attach supporting papers" />
    </Modal>
  );
}

// ── One bill ─────────────────────────────────────────────────────────────────

export function BillDetail() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const { can } = useAuth();
  const [row, setRow] = useState<Bill | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [paying, setPaying] = useState(false);
  const [editing, setEditing] = useState(false);
  // Bumped after a submit, so the approval chain under the header shows the new request.
  const [reload, setReload] = useState(0);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setRow(await api.get<Bill>(`/supplier-bills/${id}`));
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // An APPROVED bill is pulled back through the engine (2026-12-21, finance
  // could not find the Approval panel's button): offered in ⋯ too, read off
  // the same history the panel reads (`canReopen`).
  const [canReopen, setCanReopen] = useState(false);
  const status = row?.status;
  useEffect(() => {
    let live = true;
    if (status !== 'APPROVED') {
      setCanReopen(false);
      return;
    }
    api
      .get<{ status: string; canReopen?: boolean }[]>(`/approvals/history/supplier_bill/${id}`)
      .then((rows) => live && setCanReopen(rows[0]?.status === 'APPROVED' && !!rows[0]?.canReopen))
      .catch(() => live && setCanReopen(false));
    return () => {
      live = false;
    };
  }, [id, status, reload]);

  if (error && !row) return <ErrorBox error={error} />;
  if (!row) return <Loading />;

  const unallocated = row.chargedTo?.kind === 'NONE';

  async function send() {
    await api.post(`/supplier-bills/${id}/submit`);
    toast('ok', 'Submitted for approval');
    setReload((r) => r + 1);
    await load();
  }

  // A bill charged to nothing is asked about first, never refused (2026-12-25).
  function submit() {
    if (!unallocated) {
      send().catch(setError);
      return;
    }
    confirm.ask({
      title: `Submit ${row!.number} with no allocation?`,
      body: 'It names no project, purchase order or office budget line, so its cost will not show in any budget. The approver will see "Not allocated". To set one, choose Modify first.',
      confirmLabel: 'Submit anyway',
      tone: 'primary',
      onConfirm: send,
    });
  }

  // Thrown, not caught: the confirm bar shows the refusal and stays open.
  async function cancel(reason: string) {
    await api.post(`/supplier-bills/${id}/cancel`, { reason });
    toast('ok', 'Cancelled');
    await load();
  }

  async function withdraw() {
    await api.post(`/supplier-bills/${id}/withdraw`);
    toast('ok', 'Pulled back to draft');
    setReload((r) => r + 1);
    await load();
  }

  // Thrown, not caught: the confirm bar shows the refusal (paid, …) and stays open.
  async function reopen(reason: string) {
    await api.post(`/approvals/reopen/supplier_bill/${id}`, { reason });
    toast('ok', 'Pulled back to draft — modify it and submit it again');
    setReload((r) => r + 1);
    await load();
  }

  // Both mirror the routes: a draft, by whoever may edit this bill — Edit
  // All, or Edit Own on one the viewer entered (2026-10-18, `canEdit`).
  const canModify = row.status === 'DRAFT' && !!row.canEdit;
  const canCancel = row.status === 'DRAFT' && !!row.canEdit;

  return (
    <div>
      <RecordHeader
        type="Supplier Bill"
        code={row.number}
        title={row.supplier.name}
        status={row.status}
        amount={formatMoney(row.netPayable)}
        // What leaves the bank, after whatever Gruntech withholds.
        amountLabel="Net payable"
        meta={
          <>
            <Link to={`/g-chain/suppliers/${row.supplier.id}`}>{row.supplier.name}</Link>
            {row.supplierInvoiceNo && <> · their ref {row.supplierInvoiceNo}</>}
          </>
        }
        actions={
          <>
            {row.status === 'DRAFT' && can('gfin.ap.create') && (
              <button className="btn btn-primary" onClick={submit}>
                Submit for approval
              </button>
            )}
            {(row.status === 'APPROVED' || row.status === 'PARTIALLY_PAID') && can('gfin.ap.create') && (
              <button className="btn btn-primary" onClick={() => setPaying(true)}>
                Record payment
              </button>
            )}
          </>
        }
        // The bill's paper is the Request for Payment, its files behind it (2026-11-23).
        print={`/api/supplier-bills/${row.id}/pdf`}
        more={[
          !!row.canWithdraw && {
            label: 'Pull back to draft',
            confirm: {
              title: `Pull ${row.number} back to draft?`,
              body: 'Its approval is withdrawn and the approvers are told. You can change it and submit it again.',
              confirmLabel: 'Pull back to draft',
              onConfirm: withdraw,
            },
          },
          canReopen && {
            label: 'Pull back to draft',
            confirm: {
              title: `Pull ${row.number} back to draft?`,
              body: 'Its approval is withdrawn and the approvers are told. Modify it (the EWT, the lines…) and submit it again — it goes through the same approvals. A bill with a payment recorded is not pulled back.',
              confirmLabel: 'Pull back to draft',
              reason: 'required',
              reasonLabel: 'Why?',
              minReason: 3,
              onConfirm: reopen,
            },
          },
          canCancel && {
            label: 'Cancel bill',
            danger: true,
            confirm: {
              title: `Cancel ${row.number}?`,
              body: 'Nothing has been approved, charged or paid on it. The reason is kept on its notes.',
              confirmLabel: 'Cancel bill',
              reason: 'required',
              reasonLabel: 'Why?',
              minReason: 3,
              onConfirm: cancel,
            },
          },
        ]}
        modify={canModify ? () => setEditing(true) : undefined}
        confirm={confirm}
      />

      <DecisionNote documentType="supplier_bill" documentId={row.id} reloadToken={reload} />
      <DocumentApproval documentType="supplier_bill" documentId={row.id} reloadToken={reload} />
      {row.budget && <BudgetCard budget={row.budget} lineName={row.budget.line?.name ?? ''} noun="This bill" />}

      <ErrorBox error={error} />

      {unallocated && row.status !== 'CANCELLED' && (
        <div className="alert warn">
          Not allocated: this bill names no project, purchase order or office budget line, so its cost shows in no
          project or office budget.
        </div>
      )}

      {row.receiving ? (
        <div className="alert info">
          Matched to{' '}
          <Link to={`/g-chain/incoming/${row.receiving.id}`} className="mono">
            {row.receiving.number}
          </Link>
          , received{' '}
          {formatDate(row.receiving.receivedDate)}. The project was charged then — approving this
          bill makes it payable and charges nothing further.
        </div>
      ) : row.postedToJob ? (
        <div className="alert ok">
          Nothing was received against this bill, so it was the first time this cost appeared:{' '}
          {formatMoney(row.subtotal)} was charged to {row.job?.number} on{' '}
          {row.postedAt ? formatDate(row.postedAt) : 'approval'}.
        </div>
      ) : row.job && !row.order && !row.costCategory && row.status !== 'CANCELLED' ? (
        <div className="alert warn">
          It names {row.job.number} but no budget line, so {row.status === 'DRAFT' || row.status === 'PENDING_APPROVAL' ? 'approving it charges' : 'its approval charged'}{' '}
          nothing to the project's cost.
        </div>
      ) : null}

      <div className="grid grid-2">
        <div className="card">
          <h3 className="card-title">What was billed</h3>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Description</th>
                  <th className="right">Qty</th>
                  <th className="right">Unit{row.foreign ? ` (${row.foreign.currency})` : ''}</th>
                  <th className="right">Amount{row.foreign ? ` (${row.foreign.currency})` : ''}</th>
                  {row.foreign && <th className="right">In PHP</th>}
                </tr>
              </thead>
              <tbody>
                {row.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.description}</td>
                    <td className="right mono">{l.quantity}</td>
                    <td className="right mono">{formatMoney(l.foreignUnitPrice ?? l.unitPrice, row.foreign?.currency)}</td>
                    <td className="right mono">{formatMoney(l.foreignAmount ?? l.amount, row.foreign?.currency)}</td>
                    {row.foreign && <td className="right mono">{formatMoney(l.amount)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {row.foreign && (
            <dl className="kv fin-gap-top">
              <dt>Billed in</dt>
              <dd>
                {row.foreign.currency}, at {row.exchangeRate} PHP to one {row.foreign.currency}
              </dd>
              <dt>Total ({row.foreign.currency})</dt>
              <dd className="mono">{formatMoney(row.foreign.total, row.foreign.currency)}</dd>
              <dt>
                <strong>Net payable ({row.foreign.currency})</strong>
              </dt>
              <dd className="mono">
                <strong>{formatMoney(row.foreign.netPayable, row.foreign.currency)}</strong>
              </dd>
            </dl>
          )}
          <dl className="kv fin-gap-top">
            <dt>Subtotal{row.foreign ? ' (PHP)' : ''}</dt>
            <dd className="mono">{formatMoney(row.subtotal)}</dd>
            <dt>VAT {(row.vatRate * 100).toFixed(0)}%</dt>
            <dd className="mono">{formatMoney(row.vatAmount)}</dd>
            <dt>
              <strong>Total</strong>
            </dt>
            <dd className="mono">
              <strong>{formatMoney(row.total)}</strong>
            </dd>
            {row.ewtAmount > 0 && (
              <>
                <dt>Less: withheld {ratePct(row.ewtRate)}</dt>
                <dd className="mono">({formatMoney(row.ewtAmount)})</dd>
              </>
            )}
            <dt>
              <strong>Net payable</strong>
            </dt>
            <dd className="mono">
              <strong>{formatMoney(row.netPayable)}</strong>
            </dd>
          </dl>
        </div>

        <div>
          <div className="card">
            <h3 className="card-title">Where it stands</h3>
            <dl className="kv">
              <dt>Charged to</dt>
              <dd>
                <ChargedTo charge={row.chargedTo} />
              </dd>
              <dt>Bill date</dt>
              <dd>{formatDate(row.billDate)}</dd>
              <dt>Date of delivery</dt>
              <dd>{row.deliveryDate ? formatDate(row.deliveryDate) : '—'}</dd>
              <dt>Payment terms</dt>
              <dd>{row.termsLabel}</dd>
              <dt>Purchaser / Buyer</dt>
              <dd>{row.purchaser?.name ?? row.purchaserName ?? '—'}</dd>
              <dt>Due</dt>
              <dd>
                {formatDate(row.dueDate)}
                {row.outstanding > 0 && row.daysOverdue > 0 && (
                  <span className="warn"> · {row.daysOverdue} days late</span>
                )}
              </dd>
              <dt>Order</dt>
              <dd>
                {row.order ? (
                  <Link to={`/g-chain/purchase-orders/${row.order.id}`} className="mono">
                    {row.order.number}
                  </Link>
                ) : (
                  <span className="faint">none</span>
                )}
              </dd>
              <dt>Budget line</dt>
              <dd>
                {row.officeBudgetLine ? (
                  <Link to={`/g-fin/operations-budget?budget=${row.officeBudgetLine.budget.id}&line=${row.officeBudgetLine.id}`}>
                    Office · {row.officeBudgetLine.code} {row.officeBudgetLine.name}
                  </Link>
                ) : (
                  (row.costCategory?.name ?? <span className="faint">none</span>)
                )}
              </dd>
              <dt>Paid</dt>
              <dd className="mono">{formatMoney(row.amountPaid)}</dd>
              <dt>Outstanding</dt>
              <dd className="mono">
                <strong>{formatMoney(row.outstanding)}</strong>
              </dd>
              {row.notes && (
                <>
                  <dt>Notes</dt>
                  <dd>
                    {row.notes.split('\n').map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </dd>
                </>
              )}
            </dl>
          </div>

          <div className="card">
            <h3 className="card-title">Payments</h3>
            {!row.allocations?.length ? (
              <p className="muted fin-flush">Nothing paid yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <tbody>
                    {row.allocations.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <Link to={paymentLink(a.payment.id)} className="mono">
                            {a.payment.number}
                          </Link>
                          <div className="faint">
                            {formatDate(a.payment.paymentDate)} · {humanise(a.payment.method)}
                          </div>
                        </td>
                        <td className="right mono">{formatMoney(a.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* The supplier's invoice, the delivery receipt (2026-11-11): changed
          while a draft or with the approvers, by whoever may edit the bill. */}
      <Attachments
        entityType="supplier_bill"
        entityId={row.id}
        hint="The supplier's invoice, the delivery receipt or anything that supports the bill."
        canEdit={(row.status === 'DRAFT' || row.status === 'PENDING_APPROVAL') && !!row.canEdit}
      />

      {editing && (
        <NewBillModal
          from={null}
          existing={row}
          onClose={() => setEditing(false)}
          onCreated={() => {
            setEditing(false);
            load();
          }}
        />
      )}

      {paying && (
        <RecordPaymentModal
          kind="DISBURSEMENT"
          party={{ id: row.supplier.id, name: row.supplier.name }}
          target={{ kind: 'bill', id: row.id, number: row.number, outstanding: row.outstanding }}
          onClose={() => setPaying(false)}
          onSaved={() => {
            setPaying(false);
            load();
          }}
        />
      )}
    </div>
  );
}
