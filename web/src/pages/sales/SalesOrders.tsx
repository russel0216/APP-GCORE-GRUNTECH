import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { CommissionsCard } from '../finance/Commissions';
import { ContactPicker, type ContactRef } from '../../components/ContactPicker';
import { CustomerPicker, type CustomerRef } from '../../components/CustomerPicker';
import { MemoryInput, ORDER_MEMORY } from '../../components/MemoryInput';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, openPdf, qs } from '../../lib/api';
import { Attachments } from '../../components/Attachments';
import { ImportModal, loadImportSpec } from '../../components/ImportModal';
import { useAuth } from '../../lib/auth';
import { ApprovalStepper, DocumentApproval, DecisionNote, previewSteps, type PreviewRoute } from '../../components/ApprovalStepper';
import { DataList, type BulkContext, type Column, type FilterDef } from '../../components/DataList';
import { yearStartKey } from '../../lib/listUrl';
import { Stat, noTeamNote, teamCards, type TeamShare } from '../../components/charts';
import { NumberInput } from '../../components/NumberInput';
import { TickPicker, type TickChoice } from '../../components/TickPicker';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import { useBackLink, useUnsavedChanges } from '../../components/Navigation';
import {
  Checkbox,
  ErrorBox,
  Field,
  Loading,
  StatusBadge,
  formatDate,
  formatMoney,
  useToast,
  type Tone,
  PdfButton,
} from '../../components/ui';
import { quotationTotals, type LineMargin } from '../../lib/quotationMath';
import { CostPanelBlock, type Item } from './Quotations';
import { AppendQuotePanel, linesFromItems } from './QuotationEditor';
import { loadPeople } from '../../components/People';
import { PulloutCard } from '../chain/PulloutSlips';
import { OrderSpendPanel, type OrderSpend } from '../chain/PurchaseRequisitionEditor';
import { InvoiceRequestModal, REQUEST_TONES } from '../finance/InvoiceRequests';
import { useTeams } from '../finance/Receivables';
import {
  DiscountCalculator,
  ProductCells,
  partsFromSuggestion,
  productSentence,
  knownGroupOf,
  groupProblem,
  type KnownGroup,
  blankLine,
  CellError,
  DescriptionBox,
  UnitBox,
  CostCell,
  figure,
  isBlank,
  lineField,
  linePayload,
  moneyOf,
  nextKey,
  numberOk,
  pct,
  Static,
  withTax,
  taxKey,
  taxText,
  withOwnTax,
  type Line,
  type ProductSuggestion,
  type TaxOption,
} from './editorParts';
import { RecordBudgetRequests } from '../delivery/BudgetRequests';

/**
 * SALES ORDERS — SCORO's "Create invoice" under its real name: the document
 * that books a quotation's work in Gruntech operations. Raised from the
 * quotation page; numbered 4622, then 4622.1 for later orders on the same
 * quotation (progress booking). Internal: cost and margin show only to those
 * who may see cost, exactly as on the quotation.
 */

export const SO_TONES: Record<string, Tone> = { DRAFT: 'warn', ISSUED: 'ok' };

interface SoLine {
  id: string;
  group: string | null;
  title: string | null;
  /** The three boxes, copied from the quotation line (2026-10-08). */
  brand?: string | null;
  productType?: string | null;
  partNumber?: string | null;
  description: string;
  isHeading: boolean;
  quantity: number;
  unit: string;
  unitPrice: number;
  amount: number;
  unitCost?: number | null;
  costAmount?: number | null;
  costNote?: string | null;
  margin?: number | null;
  marginPct?: number | null;
  /** After the order's discount — what the order's page and paper show (2026-10-12). */
  netUnitPrice?: number;
  netAmount?: number;
  netMargin?: number | null;
  netMarginPct?: number | null;
  providerSupplier?: { id: string; name: string } | null;
  providerUser?: { id: string; name: string } | null;
}

export interface SalesOrderRow {
  id: string;
  number: string;
  status: string;
  orderDate: string;
  termsDays: number;
  paymentMethod: string | null;
  referenceNo: string | null;
  poNumber: string | null;
  comment: string | null;
  siNumber: string | null;
  drNumber: string | null;
  cancelReason: string | null;
  discountPct: number;
  vatRate: number;
  taxKind?: string | null;
  vatInclusive: boolean;
  subtotal: number;
  discountAmount: number;
  net: number;
  vatAmount: number;
  total: number;
  customer: { id: string; code: string; name: string };
  contact: { id: string; name: string; position: string | null } | null;
  /** The order is in its quotation's currency (2026-10-11). */
  quotation: { id: string; number: string; subject: string; currency?: string };
  owner: { id: string; name: string };
  createdAt: string;
  /** The order's own team (2026-11-12). */
  team?: { id: string; code: string; name: string } | null;
  /** A follow-on order (4866.1): the main order it hangs on, and who booked that. */
  followOnOf?: { number: string; id: string | null; owner: { id: string; name: string } | null } | null;
  /** How much of the order books its quotation's own lines, and how much is additional to it. */
  fromQuotation?: number;
  additional?: number;
  /** Before VAT: this order's own share of its invoices, and of what was collected on them (2026-11-14). */
  invoiced?: number;
  collected?: number;
  invoiceNumbers?: string[];
}

type ApprovalRoute = PreviewRoute;

interface SalesOrderDetailRow extends SalesOrderRow {
  lines: SoLine[];
  canEdit: boolean;
  /** May type the SI / BS and DR numbers: the editor, or the Back Support handling its team. */
  canRelease?: boolean;
  /** Its creator (with the delete right) or a super admin: delete a sample with everything on it. */
  canPurge?: boolean;
  canSeeCost: boolean;
  /** A route is active for sales orders: the order is submitted, not issued. */
  needsApproval?: boolean;
  /** Made by the SCORO invoices import: changed and issued again with no approval. */
  importedFromScoro?: boolean;
  /** After it is issued: its invoice requests and invoices, and whether the viewer may ask for one. */
  invoicing?: {
    net: number;
    invoiced: number;
    left: number;
    canRequest: boolean;
    seesRequests: boolean;
    requests: { id: string; number: string; status: string; billing: string | null; grossAmount: number; invoice: { id: string; number: string } | null }[];
    invoices: { id: string; number: string; siNumber: string | null; status: string; invoiceDate: string; grossAmount: number; netCollectible: number }[];
  };
  /** What was bought for the order with no project (2026-10-21). */
  purchasing?: {
    canRequest: boolean;
    canOrder?: boolean;
    spend: OrderSpend | null;
    requests: { id: string; number: string; status: string; purpose: string | null; estimated: number }[];
    orders: { id: string; number: string; status: string; supplier: string; total: number; currency: string | null }[];
    /** Reimbursements charged to it (2026-12-24) — sent only to a cost viewer. */
    claims?: { id: string; number: string; status: string; purpose: string; claimedBy: string; amount: number }[];
  };
  /** Optional routes the submitter may tick — "Add the CEO as approver". */
  approvalOptions?: { id: string; label: string }[];
  approvalRoutes?: { standard: ApprovalRoute | null; options: { id: string; route: ApprovalRoute | null }[] } | null;
  costPanel?: { totalCost: number; inHouseCost: number; outsourcedCost: number; totalMargin: number; netMarginPct?: number | null };
  /** "Total price": after the discount, before VAT. */
  netOfTax?: number;
}

/** The statuses, as the list's tabs — in the order an order lives them. */
const SO_STATUS_TABS = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PENDING_APPROVAL', label: 'Pending approval' },
  { value: 'ISSUED', label: 'Issued' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

interface SalesOrderListRow extends SalesOrderRow {
  /** Only for a viewer who may see this order's cost; null otherwise or when no line is costed. */
  margin: { amount: number; pct: number | null; costedLines: number; lineCount: number } | null;
}

interface SalesOrderSummary {
  count?: number;
  value?: number;
  cancelledCount?: number;
  /** Only where the viewer may see every listed order's cost. */
  margin?: { amount: number; pct: number | null; costed: number };
  /** The viewer's team's share of the booked value; only for a viewer with a team. */
  team?: { count: number; value: number };
  /** The booked value split by the owner's team — a card per team. */
  teams?: TeamShare[];
}

/**
 * The sales order list, in the quotation list's layout (2026-10-08): the
 * statuses as tabs with their counts, one Filters panel, customer, PO and the
 * release references in columns of their own, a totals line of the booked
 * value, the printed list and mass actions. The tabs, the totals and the
 * paper all come from the server's one list query.
 */
export function SalesOrders() {
  const navigate = useNavigate();
  const { me, can } = useAuth();
  const [owners, setOwners] = useState<{ value: string; label: string }[]>([]);
  /** "+ New sales order": which quotation it books, asked in the page (2026-10-09, the owner's call). */
  const [picking, setPicking] = useState(false);
  /** SCORO's invoices export, as sales orders on their quotations (2026-10-17). */
  const [importing, setImporting] = useState<{ label: string; columns: never[] } | null>(null);
  const [reload, setReload] = useState(0);

  const seesAll = can('gops.sales_orders.view_all');
  const teams = useTeams();
  // Whoever may edit sales orders opens on their own; a reader — finance,
  // releasing what was booked — opens on all of them. A link's ?scope= wins.
  const mayEdit = can('gops.sales_orders.edit_own') || can('gops.sales_orders.edit_all');
  const seesCost = mayEdit || can('gops.costing.view_all');

  useEffect(() => {
    if (!seesAll) return;
    loadPeople('gops.sales_orders.create')
      .then((people) => setOwners(people.map((p) => ({ value: p.id, label: p.name }))))
      .catch(() => setOwners([]));
  }, [seesAll]);

  const columns: Column<SalesOrderListRow>[] = [
    {
      key: 'number',
      label: 'Number',
      sortKey: 'number',
      width: '150px',
      render: (r) => (
        <div>
          <span className="mono">{r.number}</span>
          {/* A follow-on (2026-11-14): which order it follows, and whose that is when it is somebody else's. */}
          {r.followOnOf && (
            <div className="faint">
              follows {r.followOnOf.number}
              {r.followOnOf.owner && r.followOnOf.owner.id !== r.owner.id ? ` · ${r.followOnOf.owner.name}` : ''}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'quotation',
      label: 'Quotation',
      render: (r) => (
        <div>
          <div>{r.quotation.subject}</div>
          <div className="faint mono">{r.quotation.number}</div>
        </div>
      ),
    },
    { key: 'customer', label: 'Customer', sortKey: 'customer', render: (r) => r.customer.name },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} extra={SO_TONES} /> },
    { key: 'po', label: 'PO', render: (r) => r.poNumber ?? <span className="faint">—</span> },
    {
      key: 'release',
      label: 'SI / DR',
      optional: true,
      render: (r) => [r.siNumber, r.drNumber].filter(Boolean).join(' / ') || <span className="faint">—</span>,
    },
    {
      key: 'total',
      label: 'Total',
      sortKey: 'total',
      align: 'right',
      render: (r) => (
        <span className={`mono${r.status === 'CANCELLED' ? ' faint' : ''}`} title={r.status === 'CANCELLED' ? 'Cancelled — books nothing' : undefined}>
          {formatMoney(r.total, r.quotation.currency)}
        </span>
      ),
    },
    ...(seesCost
      ? [
          {
            key: 'margin',
            label: 'Margin',
            align: 'right' as const,
            render: (r: SalesOrderListRow) =>
              r.margin ? (
                <span title={`${r.margin.costedLines} of ${r.margin.lineCount} lines costed`}>
                  <span className="mono">{formatMoney(r.margin.amount, r.quotation.currency)}</span>
                  {r.margin.pct !== null && <div className="faint">{r.margin.pct}%</div>}
                </span>
              ) : (
                <span className="faint">—</span>
              ),
          },
        ]
      : []),
    { key: 'owner', label: 'Booked by', render: (r) => r.owner.name },
    { key: 'team', label: 'Team', render: (r) => (r.team ? <span title={r.team.name}>{r.team.code}</span> : <span className="faint">—</span>) },
    { key: 'orderDate', label: 'Date', sortKey: 'orderDate', render: (r) => formatDate(r.orderDate) },
    { key: 'createdAt', label: 'Raised', sortKey: 'createdAt', optional: true, render: (r) => formatDate(r.createdAt) },
    {
      key: 'pdf',
      label: 'PDF',
      align: 'center',
      width: '56px',
      render: (r) => <PdfButton path={`/api/sales-orders/${r.id}/pdf`} label={`Open the PDF of ${r.number}`} />,
    },
  ];

  const filters: FilterDef[] = [
    { key: 'status', label: 'Status', options: SO_STATUS_TABS },
    // Declared before its people arrive, so a linked ?ownerId= is read on mount (rule 16).
    ...(seesAll ? [{ key: 'ownerId', label: 'Booked by', options: owners }] : []),
    ...(can('gops.customers.view_all')
      ? [
          {
            key: 'customerId',
            label: 'Customer',
            type: 'lookup' as const,
            placeholder: 'Type a customer name or code…',
            search: async (term: string) =>
              (await api.get<{ id: string; code: string; name: string }[]>(`/customers/lookup${qs({ q: term })}`)).map(
                (c) => ({ value: c.id, label: `${c.name} · ${c.code}` }),
              ),
            describe: async (id: string) => {
              const c = await api.get<{ name: string; code: string }>(`/customers/${id}`);
              return `${c.name} · ${c.code}`;
            },
          },
        ]
      : []),
    { key: 'dateFrom', toKey: 'dateTo', label: 'Order date', type: 'dateRange' },
    // The team the order counts under — its quotation's (the Sales Order report's rows open on it).
    { key: 'teamId', label: 'Team', options: [...teams.map((t) => ({ value: t.id, label: t.code })), { value: 'none', label: 'No team' }] },
    { key: 'booked', label: 'Booked', options: [{ value: 'yes', label: 'Not cancelled' }] },
    {
      key: 'followOn',
      label: 'Follow-on',
      options: [
        { value: 'yes', label: 'Follow-on orders (.1, .2 …)' },
        { value: 'no', label: 'Main orders only' },
      ],
    },
    { key: 'overQuotation', label: 'Over its quotation', options: [{ value: 'yes', label: 'Booked for more than the quotation' }] },
    // The quotation's team is not the salesperson's own (2026-11-12): what crosses on the dashboard's Sankey.
    { key: 'crossTeam', label: 'Team differs', options: [{ value: 'yes', label: "Not the salesperson's team" }] },
    {
      key: 'released',
      label: 'Released',
      options: [
        { value: 'yes', label: 'SI or DR number filled in' },
        { value: 'no', label: 'Not yet released' },
      ],
    },
  ];

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">Sales Orders</h1>

      {picking && (
        <PickQuotationPanel
          onClose={() => setPicking(false)}
          onPick={(qid) => navigate(`/g-ops/quotations/${qid}?order=1`)}
          onDirect={(id) => navigate(`/g-ops/sales-orders/${id}/edit`)}
        />
      )}

      <DataList<SalesOrderListRow>
        printButton
        exportable={false}
        listKey="sales-orders"
        // Year to date on a bare visit (2026-10-11, the owner's call); a link that filters keeps its own set.
        defaultFilters={{ dateFrom: yearStartKey(new Date()) }}
        endpoint="/sales-orders"
        reportPath="/g-ops/sales-orders/report"
        columns={columns}
        rowKey={(r) => r.id}
        scoped
        defaultScope={mayEdit ? 'mine' : 'all'}
        searchPlaceholder="Search number, PO, SI/DR, customer, quotation…"
        onRowClick={(r) => navigate(`/g-ops/sales-orders/${r.id}`)}
        emptyTitle="Nothing booked yet"
        emptyHint="An order books a quotation: + New sales order asks which, or open the quotation and press Create sales order."
        actions={
          can('gops.sales_orders.create') ? (
            <button className="btn btn-primary btn-sm" aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
              + New sales order
            </button>
          ) : undefined
        }
        filters={filters}
        printPath="/api/sales-orders/pdf"
        selectable
        rowLabel={(r) => `${r.number} ${r.quotation.subject}`}
        bulkActions={
          can('gops.sales_orders.edit_all') || can('gops.quotations.edit_all')
            ? (ctx) => <RetagTeamBulk ctx={ctx} />
            : undefined
        }
        reloadToken={reload}
        // Back on 2026-11-11 for the owner's January SCORO invoices (a quotation
        // not in G-CORE gets a stand-in); Edit All only — the team types orders in.
        menuItems={
          can('gops.sales_orders.edit_all')
            ? [
                {
                  label: 'Import from SCORO…',
                  hint: 'SCORO’s invoices export, as it comes — each invoice a sales order; a quotation not in G-CORE is made as a stand-in. Checked before anything is saved',
                  onSelect: () => {
                    void loadImportSpec('scoro_invoices').then((spec) => {
                      if (spec) setImporting(spec as { label: string; columns: never[] });
                    });
                  },
                },
              ]
            : []
        }
        teamScope={!!me?.user.team && can('gops.sales_orders.view_all')}
        summary={(raw, total) => {
          const s = raw as SalesOrderSummary;
          return (
            <>
              <Stat
                label="Orders"
                value={total}
                sub={[s.cancelledCount ? `${s.cancelledCount} cancelled, not counted` : null, noTeamNote(s.teams)].filter(Boolean).join(' · ') || undefined}
              />
              <Stat label="Booked value" value={formatMoney(s.value ?? 0)} figure />
              {s.margin && (
                <Stat
                  label="Margin"
                  value={formatMoney(s.margin.amount)}
                  figure
                  sub={`${s.margin.pct !== null ? `${s.margin.pct}% · ` : ''}${s.margin.costed} costed`}
                />
              )}
              {teamCards(s.teams, formatMoney, 'order')}
            </>
          );
        }}
      />

      {importing && (
        <ImportModal
          entity="scoro_invoices"
          label={importing.label}
          columns={importing.columns}
          onClose={() => setImporting(null)}
          onImported={() => setReload((r) => r + 1)}
        />
      )}
    </div>
  );
}

/**
 * "+ New sales order" (2026-10-09, the owner's call): an order is raised FROM
 * a quotation, so the button asks which — the quotation list's own search, in
 * the page, in the Append quote panel's dress — and opens that quotation with
 * its Create Sales Order panel already open (`?order=1`). No second create
 * path: the panel on the quotation page is still the one way an order starts.
 */
interface DirectOpen {
  open: boolean;
  until: string;
  currency: string;
  currencies: { code: string; label: string }[];
}

/**
 * A sales order WITHOUT a quotation (2026-11-08, the owner's call for the
 * SCORO migration; open until the API's DIRECT_ORDERS_UNTIL). The customer,
 * what it is for, the team and currency, then the order editor for the lines.
 * The API makes a stand-in quotation behind it (shared/directOrders.ts).
 */
function DirectOrderForm({ door, onCreated, onBack }: { door: DirectOpen; onCreated: (id: string) => void; onBack: () => void }) {
  const teams = useTeams();
  const [customer, setCustomer] = useState<CustomerRef | null>(null);
  const [subject, setSubject] = useState('');
  const [teamId, setTeamId] = useState('');
  const [currency, setCurrency] = useState(door.currency);
  const [rate, setRate] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [poNumber, setPoNumber] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [quotationNumber, setQuotationNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const foreign = currency !== door.currency;

  async function create() {
    setAttempted(true);
    if (!customer || subject.trim().length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api.post<{ id: string; number: string }>('/sales-orders/direct', {
        customerId: customer.id,
        subject: subject.trim(),
        teamId: teamId || null,
        currency,
        exchangeRate: foreign && Number(rate) > 0 ? Number(rate) : null,
        orderDate: orderDate || undefined,
        poNumber: poNumber.trim() || null,
        orderNumber: orderNumber.trim() || null,
        quotationNumber: quotationNumber.trim() || null,
      });
      onCreated(made.id);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="faint">
        For orders brought over from SCORO. G-CORE keeps a stand-in quotation behind the order so its team, currency and reports work; you add the
        lines on the next page, then submit it for approval as usual. Available until {formatDate(door.until)}.
      </p>
      <ErrorBox error={error} />
      <div className="grid-2">
        <Field label="SCORO sales order no." hint="As SCORO numbered it. Blank: G-CORE's next number">
          <input value={orderNumber} maxLength={60} className="mono" onChange={(e) => setOrderNumber(e.target.value)} />
        </Field>
        <Field label="SCORO quotation no." hint="The reference number of SCORO's quotation for this deal. Blank: Q-<order no.>">
          <input value={quotationNumber} maxLength={60} className="mono" onChange={(e) => setQuotationNumber(e.target.value)} />
        </Field>
        <Field label="Customer" required error={attempted && !customer ? 'Choose the customer' : null}>
          <CustomerPicker value={customer} onChange={setCustomer} required />
        </Field>
        <Field label="What it is for" required hint="The order's name — e.g. the project or the SCORO quote name" error={attempted && subject.trim().length < 2 ? 'Say what the order is for' : null}>
          <input value={subject} maxLength={300} className="caps-input" onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field label="Team" hint="Blank: your own team">
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">— my team —</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} — {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Currency">
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {door.currencies.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        {foreign && (
          <Field label={`Rate to ${door.currency}`} hint="Blank: Company Settings' rate">
            <NumberInput kind="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        )}
        <Field label="Order date" hint="Blank: today; never a day to come">
          <input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
        </Field>
        <Field label="Customer PO no.">
          <input value={poNumber} maxLength={120} onChange={(e) => setPoNumber(e.target.value)} />
        </Field>
      </div>
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={onBack}>
          Back to quotations
        </button>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void create()}>
          {busy ? 'Creating…' : 'Create and add lines'}
        </button>
      </div>
    </div>
  );
}

function PickQuotationPanel({ onClose, onPick, onDirect }: { onClose: () => void; onPick: (quotationId: string) => void; onDirect: (orderId: string) => void }) {
  const { can } = useAuth();
  // Someone who may not read quotations cannot pick one (2026-11-11: the
  // search answered "You need one of: gops.quotations.view_all …" over the
  // panel). They go straight to the order without a quotation while that
  // door is open, and are told in words once it has closed.
  const mayPick = can('gops.quotations.view_all') || can('gops.quotations.view_team') || can('gops.quotations.view_own');
  const [door, setDoor] = useState<DirectOpen | null | undefined>(undefined);
  const [direct, setDirect] = useState(false);
  useEffect(() => {
    api
      .get<DirectOpen>('/sales-orders/direct/open')
      .then(setDoor)
      .catch(() => setDoor(null));
  }, []);
  if (!mayPick && !door?.open) {
    return (
      <section className="qe-append so-pick" aria-label="New sales order">
        <div className="row qe-append-head">
          <span className="qe-append-title">New sales order</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
        {door === undefined ? (
          <Loading />
        ) : (
          <p className="muted">
            A sales order is raised from a quotation, and your role cannot read quotations. Ask an administrator for Quotations › View on
            Admin › Roles.
          </p>
        )}
      </section>
    );
  }
  if ((direct || !mayPick) && door?.open) {
    return (
      <section className="qe-append so-pick" aria-label="New sales order without a quotation">
        <div className="row qe-append-head">
          <span className="qe-append-title">New sales order without a quotation</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <DirectOrderForm door={door} onCreated={onDirect} onBack={mayPick ? () => setDirect(false) : onClose} />
      </section>
    );
  }
  return <PickQuotationList onClose={onClose} onPick={onPick} onDirect={door?.open ? () => setDirect(true) : undefined} until={door?.until} />;
}

function PickQuotationList({ onClose, onPick, onDirect, until }: { onClose: () => void; onPick: (quotationId: string) => void; onDirect?: () => void; until?: string }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<QuotationPick[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .get<{ rows: QuotationPick[] }>(`/quotations${qs({ search: text.trim() || undefined, pageSize: 8 })}`)
        .then((r) => setRows(r.rows))
        .catch(setError);
    }, 250);
    return () => clearTimeout(t);
  }, [text]);

  return (
    <section className="qe-append so-pick" aria-label="New sales order">
      <div className="row qe-append-head">
        <label htmlFor="so-pick-find" className="qe-append-title">
          Which quotation does the order book?
        </label>
        <div className="row">
          {onDirect && (
            <button type="button" className="btn btn-sm" onClick={onDirect} title={until ? `For the SCORO migration — until ${formatDate(until)}` : undefined}>
              Without a quotation…
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <ErrorBox error={error} />
      <input
        id="so-pick-find"
        autoFocus
        placeholder="Find by number, name or customer"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      />
      {rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="faint">No quotation matches.</p>
      ) : (
        <ul className="qe-append-list">
          {rows.map((q) => (
            <li key={q.id}>
              <button type="button" className="qe-append-item" onClick={() => onPick(q.id)}>
                <span className="mono">{q.number}</span>
                <span className="qe-append-name">{q.subject}</span>
                <span className="faint">
                  {q.customer.name}
                  {q.latest ? ` · ${formatMoney(q.latest.total)}` : ''}
                  {q.stageLabel ? ` · ${q.stageLabel}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What the picker needs of a quotation list row. */
interface QuotationPick {
  id: string;
  number: string;
  subject: string;
  customer: { name: string };
  latest: { revision: number; total: number } | null;
  stageLabel?: string;
}

// ── One order ────────────────────────────────────────────────────────────────

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="sales-row">
      <span className="sales-row-label">{label}</span>
      <span>{value ?? <span className="faint">—</span>}</span>
    </div>
  );
}

export function SalesOrderDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { can, mayDelete } = useAuth();
  const toast = useToast();
  // Cancel, Delete, Reopen and Pull back ask here, in the bar under the header.
  const confirm = useConfirm();
  // Another record opened in this same page (a bell, Ctrl+K) withdraws a question about the last one.
  const closeConfirm = confirm.close;
  useEffect(() => closeConfirm(), [id, closeConfirm]);
  const [order, setOrder] = useState<SalesOrderDetailRow | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [optionId, setOptionId] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [requesting, setRequesting] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setOrder(await api.get<SalesOrderDetailRow>(`/sales-orders/${id}`));
      setError(null);
      setReload((r) => r + 1);
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!order) return error ? <ErrorBox error={error} /> : <Loading />;

  /** Does it, says so, reloads — and throws, so a confirm bar can show the refusal. */
  async function run(fn: () => Promise<unknown>, done: string) {
    await fn();
    toast('ok', done);
    await load();
  }

  /** The same, for a button that acts at once: a refusal goes to the page's error box. */
  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await run(fn, done);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    await api.del(`/sales-orders/${order!.id}`);
    toast('ok', 'Deleted');
    navigate('/g-ops/sales-orders');
  }

  const showCost = order.canSeeCost;
  const draft = order.status === 'DRAFT';
  const pending = order.status === 'PENDING_APPROVAL';
  const chosenOption = optionId && (order.approvalOptions ?? []).some((o) => o.id === optionId) ? optionId : null;
  const route = (chosenOption ? order.approvalRoutes?.options.find((o) => o.id === chosenOption)?.route : null) ?? order.approvalRoutes?.standard ?? null;
  const options = order.approvalOptions ?? [];

  return (
    <div>
      <RecordHeader
        type="Sales Order"
        code={order.number}
        title={order.customer.name}
        status={order.status}
        statusExtra={SO_TONES}
        amount={formatMoney(order.total, order.quotation.currency)}
        amountLabel="Order total"
        meta={
          <>
            Per{' '}
            <Link to={`/g-ops/quotations/${order.quotation.id}`} className="mono">
              {order.quotation.number}
            </Link>{' '}
            {order.quotation.subject} · booked by {order.owner.name}
          </>
        }
        actions={
          <>
            {order.canEdit && draft && !order.needsApproval && (
              <button className="btn btn-primary" disabled={busy} onClick={() => act(() => api.post(`/sales-orders/${order.id}/issue`), 'Issued — the sale is booked')}>
                Issue
              </button>
            )}
            {order.canEdit && draft && order.needsApproval && (
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => act(() => api.post(`/sales-orders/${order.id}/submit`, { optionId: chosenOption }), 'Submitted for approval')}
              >
                Submit for approval
              </button>
            )}
            {/* After the order, the invoice request (2026-10-16, the owner's call). */}
            {order.status === 'ISSUED' && order.invoicing?.canRequest && order.invoicing.left > 0.005 && (
              <button className="btn btn-primary" onClick={() => setRequesting(true)}>
                Request invoice
              </button>
            )}
            {/* Out of the ⋯ menu (2026-11-25, the owner's audit: people could not find how to pull out). */}
            {order.status === 'ISSUED' && can('gchain.pullout_slips.create') && (
              <button className="btn" onClick={() => navigate(`/g-chain/pullout-slips/new?salesOrder=${order.id}`)}>
                Pull out stock
              </button>
            )}
          </>
        }
        print={`/api/sales-orders/${order.id}/pdf`}
        more={[
          // Print carries the attached files behind the order (2026-10-12); this is the bare paper.
          {
            label: 'Print without attachments',
            hint: 'The order alone, without the files attached to it',
            onSelect: () => openPdf(`/api/sales-orders/${order.id}/pdf?attachments=0`, (e) => setError(e)),
          },
          order.canEdit &&
            pending && {
              label: 'Pull back to draft',
              hint: 'Withdraw it from the approvers and return it to draft',
              confirm: {
                title: `Pull ${order.number} back to draft?`,
                body: 'It is withdrawn from the approvers — they are told — and needs approval again once it is resubmitted.',
                confirmLabel: 'Pull back',
                tone: 'primary',
                onConfirm: () => run(() => api.post(`/sales-orders/${order.id}/withdraw`), 'Pulled back to draft'),
              },
            },
          order.canEdit &&
            order.status === 'ISSUED' && {
              label: 'Reopen',
              hint: 'Back to draft, to change it',
              confirm: {
                title: `Reopen ${order.number}?`,
                body: order.importedFromScoro
                  ? 'It goes back to draft. Imported from SCORO, it is issued again with no approval; its SCORO invoice stays in A/R as SCORO billed it.'
                  : order.needsApproval
                    ? 'It goes back to draft and needs approval again before it is issued.'
                    : 'It goes back to draft.',
                confirmLabel: 'Reopen',
                tone: 'primary',
                onConfirm: () => run(() => api.post(`/sales-orders/${order.id}/reopen`), 'Back to draft'),
              },
            },
          order.canEdit &&
            order.status !== 'CANCELLED' && {
              label: 'Cancel order',
              danger: true,
              confirm: {
                title: `Cancel ${order.number}?`,
                body: 'Cancelling keeps the record and its number, and gives back what it booked of the quotation.',
                confirmLabel: 'Cancel order',
                reason: 'required',
                reasonLabel: 'Why is it cancelled?',
                minReason: 3,
                onConfirm: (reason) => run(() => api.post(`/sales-orders/${order.id}/cancel`, { reason }), 'Cancelled'),
              },
            },
          mayDelete(order.owner.id) &&
            (draft || order.status === 'CANCELLED') &&
            can('gops.sales_orders.delete') && {
              label: 'Delete',
              danger: true,
              confirm: {
                title: `Delete ${order.number}?`,
                body: `This ${order.status === 'CANCELLED' ? 'cancelled order' : 'draft'} goes for good. Its number is not reused.`,
                confirmLabel: 'Delete',
                onConfirm: remove,
              },
            },
          // A SAMPLE order and everything on it (2026-10-21, the owner's call).
          order.canPurge && {
            label: 'Delete sample with everything on it',
            hint: 'Invoices, collections, commissions, invoice requests and buying documents go with it',
            danger: true,
            confirm: {
              title: `Delete ${order.number} and everything on it?`,
              body: 'For sample data only. The order goes for good with its invoices and the collections on them, its invoice and commission requests (their payout vouchers too), and the purchase requests, orders, incoming, outgoing and pull-out slips raised for it. Refused where goods were received or released, a supplier bill stands, or a collection also settles another document.',
              confirmLabel: 'Delete everything',
              onConfirm: async () => {
                await api.del(`/sales-orders/${order.id}/purge`);
                toast('ok', `${order.number} and everything on it deleted`);
                navigate('/g-ops/sales-orders');
              },
            },
          },
        ]}
        modify={order.canEdit && draft ? `/g-ops/sales-orders/${order.id}/edit` : undefined}
        confirm={confirm}
      />

      <ErrorBox error={error} />
      {order.canEdit && draft && order.needsApproval && (!!route?.steps.length || options.length > 0) && (
        // The route the submit would take — the option's when it is ticked —
        // with who decides each step, named before anybody presses Submit,
        // exactly as the quotation page shows it.
        <div className="card qd-route sales-card-gap" role="group" aria-label="Submit for approval">
          {options.map((o) => (
            <Checkbox key={o.id} checked={optionId === o.id} onChange={(v) => setOptionId(v ? o.id : null)} label={o.label} />
          ))}
          {!!route?.steps.length && (
            <>
              <span className="qd-route-label">Submit for approval sends it to</span>
              <ApprovalStepper steps={previewSteps(route)} />
            </>
          )}
        </div>
      )}
      <DecisionNote documentType="sales_order" documentId={order.id} reloadToken={reload} />
      {(pending || order.status === 'ISSUED') && <DocumentApproval documentType="sales_order" documentId={order.id} reloadToken={reload} />}

      {order.status === 'CANCELLED' && order.cancelReason && (
        <div className="alert warn">Cancelled — {order.cancelReason}</div>
      )}

      {/* The same gap as every other card on the page (2026-10-12: the grid sat flush under the Approval card). */}
      <div className="grid grid-2 sales-card-gap">
        <div className="card">
          <h3 className="card-title">Order</h3>
          <Row label="Customer" value={order.customer.name} />
          <Row label="Contact" value={order.contact ? `${order.contact.name}${order.contact.position ? `, ${order.contact.position}` : ''}` : null} />
          {/* The quotation it books is the header's "Per …" line (rule 19: lineage lives in the meta), not a row here too. */}
          <Row label="Date of issue" value={formatDate(order.orderDate)} />
          <Row label="Payment terms" value={`${order.termsDays} days`} />
          <Row label="Payment method" value={order.paymentMethod} />
          <Row label="PO number" value={order.poNumber} />
          <Row label="Reference" value={order.referenceNo} />
          {order.comment && <Row label="Notes" value={order.comment} />}
        </div>
        <ReleaseCard order={order} onSaved={load} />
      </div>

      <div className="card sales-card-gap">
        <h3 className="card-title">Lines</h3>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Group</th>
                <th>Product and description</th>
                <th className="right">Qty</th>
                <th className="right">Unit price</th>
                <th className="right">Amount</th>
                {showCost && <th className="right">Cost + provider</th>}
                {showCost && <th className="right">Margin</th>}
              </tr>
            </thead>
            <tbody>
              {order.lines.map((l) =>
                l.isHeading ? (
                  <tr key={l.id} className="so-heading">
                    <td colSpan={showCost ? 7 : 5}>{l.title}</td>
                  </tr>
                ) : (
                  <tr key={l.id}>
                    <td className="faint">{l.group ?? ''}</td>
                    <td>
                      {l.title && <div className="qe-title">{l.title}</div>}
                      {l.description && <div className={l.title ? 'faint' : ''}>{l.description}</div>}
                    </td>
                    <td className="right mono">
                      {l.quantity} {l.unit}
                    </td>
                    <td className="right mono">{formatMoney(l.netUnitPrice ?? l.unitPrice, order.quotation.currency)}</td>
                    <td className="right mono">{formatMoney(l.netAmount ?? l.amount, order.quotation.currency)}</td>
                    {showCost && (
                      <td className="right mono">
                        {l.costAmount == null ? <span className="faint">—</span> : formatMoney(l.costAmount, order.quotation.currency)}
                        {(l.providerSupplier || l.providerUser) && (
                          <div className="faint">{l.providerSupplier?.name ?? l.providerUser?.name}</div>
                        )}
                        {/* The line's cost note, as the order's paper prints it (2026-11-19). */}
                        {l.costNote?.trim() && <div className="faint so-cost-note">{l.costNote}</div>}
                      </td>
                    )}
                    {showCost && (
                      <td className="right mono">
                        {l.netMargin == null ? (
                          <span className="faint">—</span>
                        ) : (
                          <>
                            {formatMoney(l.netMargin, order.quotation.currency)}
                            {l.netMarginPct != null && <div className="faint">{l.netMarginPct.toFixed(2)}%</div>}
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>

        {/*
          The order's money as its paper prints it (2026-10-12, the owner's
          call): no discount — the lines carry it — Total price, VAT and VAT
          included, and for a cost viewer Total cost, Margin and Margin (%).
        */}
        <div className="so-totals-wrap">
          <dl className="so-totals">
            <dt>Total price</dt>
            <dd className="mono">{formatMoney(order.netOfTax ?? order.net, order.quotation.currency)}</dd>
            <dt>{order.vatInclusive ? `VAT included (${taxText(order.vatRate, order.taxKind)})` : `VAT (${taxText(order.vatRate, order.taxKind)})`}</dt>
            <dd className="mono">{formatMoney(order.vatAmount, order.quotation.currency)}</dd>
            <dt className="so-grand">{order.vatInclusive ? 'Total' : 'VAT included'}</dt>
            <dd className="mono so-grand">{formatMoney(order.total, order.quotation.currency)}</dd>
          </dl>
          {showCost && order.costPanel && (
            <dl className="so-totals">
              <dt>Total cost</dt>
              <dd className="mono">{formatMoney(order.costPanel.totalCost, order.quotation.currency)}</dd>
              <dt>Margin</dt>
              <dd className="mono">{formatMoney(order.costPanel.totalMargin, order.quotation.currency)}</dd>
              <dt className="so-grand">Margin (%)</dt>
              <dd className="mono so-grand">{order.costPanel.netMarginPct == null ? '—' : order.costPanel.netMarginPct.toFixed(2)}</dd>
            </dl>
          )}
        </div>
      </div>

      {order.canEdit && order.status !== 'CANCELLED' && <QuotationLinksCard order={order} reloadToken={reload} />}

      {order.status === 'ISSUED' && order.invoicing && <InvoicingCard order={order} invoicing={order.invoicing} />}

      {order.purchasing && (order.status === 'ISSUED' || order.purchasing.requests.length > 0) && (
        <PurchasingCard orderId={order.id} purchasing={order.purchasing} />
      )}

      <PulloutCard salesOrderId={order.id} />

      <CommissionsCard salesOrderId={order.id} />

      {/* Cash on an issued order (2026-10-26), checked against its quoted cost. */}
      <RecordBudgetRequests record={{ key: 'salesOrderId', id: order.id }} open={order.status === 'ISSUED'} />

      {requesting && (
        <InvoiceRequestModal
          salesOrderId={order.id}
          onClose={() => setRequesting(false)}
          onSaved={(saved) => {
            setRequesting(false);
            navigate(`/g-fin/invoice-requests/${saved.id}`);
          }}
        />
      )}

      {/* Last on the page (2026-10-12, the owner's call): the quotation's files,
          copied when the order was raised, and its own — printed behind the order. */}
      <div className="sales-card-gap">
        <Attachments
          entityType="sales_order"
          entityId={order.id}
          hint="Copied from the quotation when the order was raised, and anything added since — printed after the order."
          canEdit={order.canEdit}
        />
      </div>
    </div>
  );
}

/**
 * Buying for the order with no project (2026-10-21): its quoted cost against
 * what the requests and orders raised for it have committed and received, and
 * the documents themselves. Over the quoted cost is said, never refused.
 */
function PurchasingCard({ orderId, purchasing }: { orderId: string; purchasing: NonNullable<SalesOrderDetailRow['purchasing']> }) {
  return (
    <section className="card sales-card-gap">
      <div className="card-head">
        <h3 className="card-title">Purchasing</h3>
        {(purchasing.canRequest || purchasing.canOrder) && (
          <div className="card-actions">
            {purchasing.canRequest && (
              <Link to={`/g-chain/purchase-requests/new?salesOrder=${orderId}`} className="btn btn-sm">
                + New purchase request
              </Link>
            )}
            {purchasing.canOrder && (
              <Link to={`/g-chain/purchase-orders/new?salesOrder=${orderId}`} className="btn btn-sm">
                + New purchase order
              </Link>
            )}
          </div>
        )}
      </div>
      <OrderSpendPanel spend={purchasing.spend} />
      {purchasing.requests.length === 0 && purchasing.orders.length === 0 && !purchasing.claims?.length ? (
        <p className="muted">Nothing bought for it yet — a purchase request for the order needs no project.</p>
      ) : (
        <div className="table-wrap fin-gap-top">
          <table className="data">
            <thead>
              <tr>
                <th>Document</th>
                <th>For</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {purchasing.requests.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/g-chain/purchase-requests/${r.id}`} className="mono">
                      {r.number}
                    </Link>
                  </td>
                  <td>{r.purpose ?? 'Purchase request'}</td>
                  <td className="num">{formatMoney(r.estimated)}</td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                </tr>
              ))}
              {purchasing.orders.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link to={`/g-chain/purchase-orders/${o.id}`} className="mono">
                      {o.number}
                    </Link>
                  </td>
                  <td>{o.supplier}</td>
                  <td className="num">{formatMoney(o.total, o.currency ?? 'PHP')}</td>
                  <td>
                    <StatusBadge status={o.status} />
                  </td>
                </tr>
              ))}
              {(purchasing.claims ?? []).map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link to={`/g-fin/expenses/${c.id}`} className="mono">
                      {c.number}
                    </Link>
                  </td>
                  <td>
                    {c.purpose} <span className="faint">· reimbursement, {c.claimedBy}</span>
                  </td>
                  <td className="num">{formatMoney(c.amount)}</td>
                  <td>
                    <StatusBadge status={c.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * After the order, its invoicing (2026-10-16): what is left to invoice, the
 * invoice requests raised on it and the invoices they became — the steps from
 * the sales order to Accounts Receivable.
 */
function InvoicingCard({ order, invoicing }: { order: SalesOrderDetailRow; invoicing: NonNullable<SalesOrderDetailRow['invoicing']> }) {
  const currency = order.quotation.currency;
  return (
    <section className="card sales-card-gap">
      <h3 className="card-title">Invoicing</h3>
      <dl className="kv">
        <dt>Order before VAT</dt>
        <dd className="mono">{formatMoney(invoicing.net, currency)}</dd>
        <dt>Invoiced</dt>
        <dd className="mono">{formatMoney(invoicing.invoiced, currency)}</dd>
        <dt>Left to invoice</dt>
        <dd className="mono">
          <b>{formatMoney(invoicing.left, currency)}</b>
        </dd>
      </dl>
      {invoicing.seesRequests && invoicing.requests.length > 0 && (
        <div className="table-wrap fin-gap-top">
          <table className="data">
            <thead>
              <tr>
                <th>Invoice request</th>
                <th>From</th>
                <th className="num">Before VAT</th>
                <th>Status</th>
                <th>Invoice</th>
              </tr>
            </thead>
            <tbody>
              {invoicing.requests.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/g-fin/invoice-requests/${r.id}`} className="mono">
                      {r.number}
                    </Link>
                  </td>
                  <td>{r.billing ? <span className="mono">{r.billing}</span> : 'The sales order'}</td>
                  <td className="num">{formatMoney(r.grossAmount, currency)}</td>
                  <td>
                    <StatusBadge status={r.status} extra={REQUEST_TONES} />
                  </td>
                  <td className="mono">{r.invoice?.number ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {invoicing.invoices.length > 0 && (
        <div className="table-wrap fin-gap-top">
          <table className="data">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Invoice no.</th>
                <th>Dated</th>
                <th className="num">Before VAT</th>
                <th className="num">Net collectible</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {invoicing.invoices.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link to={`/g-fin/ar/${i.id}`} className="mono">
                      {i.number}
                    </Link>
                  </td>
                  <td className="mono">{i.siNumber ?? '—'}</td>
                  <td>{formatDate(i.invoiceDate)}</td>
                  <td className="num">{formatMoney(i.grossAmount, currency)}</td>
                  <td className="num">{formatMoney(i.netCollectible, currency)}</td>
                  <td>
                    <StatusBadge status={i.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!invoicing.requests.length && !invoicing.invoices.length && (
        <p className="faint">Nothing invoiced yet. "Request invoice" sends it to Back Support; its approval raises the invoice in Accounts Receivable.</p>
      )}
    </section>
  );
}

/** SI / BS and DR numbers — filled at release, editable while the order lives. */
function ReleaseCard({ order, onSaved }: { order: SalesOrderDetailRow; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [si, setSi] = useState(order.siNumber ?? '');
  const [dr, setDr] = useState(order.drNumber ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The release door (2026-11-10): Back Support writes these two at any stage but cancelled.
  const editable = (order.canRelease ?? order.canEdit) && order.status !== 'CANCELLED';

  return (
    <div className="card">
      <h3 className="card-title">Released by</h3>
      <p className="faint">
        The sales invoice / billing statement and delivery receipt this order went out under.
        {editable ? ' Entered by whoever may edit the order, or the Back Support handling its team — at any stage.' : ' Entered by whoever may edit the order, or the Back Support handling its team.'}
      </p>
      <ErrorBox error={error} />
      <div className="grid grid-2">
        <Field label="SI / BS No.">
          <input value={si} disabled={!editable} onChange={(e) => setSi(e.target.value)} />
        </Field>
        <Field label="DR No.">
          <input value={dr} disabled={!editable} onChange={(e) => setDr(e.target.value)} />
        </Field>
      </div>
      {/* A card that saves on its own: Save at its foot, on the right. */}
      {editable && (si !== (order.siNumber ?? '') || dr !== (order.drNumber ?? '')) && (
        <div className="row qe-foot">
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await api.post(`/sales-orders/${order.id}/release`, { siNumber: si.trim() || null, drNumber: dr.trim() || null });
                toast('ok', 'Release references saved');
                await onSaved();
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
    </div>
  );
}

interface LinkLine {
  id: string;
  title: string | null;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  amount: number;
  quotationItemId: string | null;
  /** Every quotation line it books — one, or several billed as one line. */
  books: string[];
  suggest: string | null;
}
interface LinkQuotationLine {
  id: string;
  title: string | null;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  bookedBy: string[];
  left: number;
}
interface LinkView {
  quotation: { id: string; number: string; standIn: boolean };
  lines: LinkLine[];
  quotationLines: LinkQuotationLine[];
}

/**
 * Which quotation line each order line books (2026-11-16, the owner's call,
 * after 4866 and 4776: an order whose lines never matched its quotation's left
 * the quotation reading "not booked", and it was booked a second time). The
 * card says how many lines book the quotation and how many are additional to
 * it; "Link lines…" opens the table in the card — a select per line, the
 * likely match offered — and Save sends `PUT /sales-orders/:id/quotation-links`.
 * No money moves. Not drawn for an order with no quotation of its own.
 */
function QuotationLinksCard({ order, reloadToken }: { order: SalesOrderDetailRow; reloadToken: number }) {
  const toast = useToast();
  const [view, setView] = useState<LinkView | null>(null);
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const currency = order.quotation.currency;

  const load = useCallback(async () => {
    try {
      setView(await api.get<LinkView>(`/sales-orders/${order.id}/quotation-links`));
    } catch {
      // A reader who may not edit it gets no card.
      setView(null);
    }
  }, [order.id]);
  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  if (!view || view.quotation.standIn || view.lines.length === 0 || view.quotationLines.length === 0) return null;
  const linkable = view.lines;
  const linked = linkable.filter((l) => l.books.length).length;
  const loose = linkable.length - linked;
  const nameOf = (q: { title: string | null; description: string }) => q.title || q.description;
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const dirty = linkable.some((l) => !sameSet(picks[l.id] ?? [], l.books));
  // One tick links a line one to one; several, where one order line bills several quotation lines.
  const choices: TickChoice[] = view.quotationLines.map((q) => ({
    value: q.id,
    label: nameOf(q),
    hint: `${q.quantity} ${q.unit} × ${formatMoney(q.unitPrice, currency)}${q.bookedBy.length ? ` · ${q.left} left (${q.bookedBy.join(', ')})` : ''}`,
  }));

  function start() {
    // Opens on what is linked, with the likely match offered for the rest.
    setPicks(Object.fromEntries(linkable.map((l) => [l.id, l.books.length ? l.books : l.suggest ? [l.suggest] : []])));
    setError(null);
    setOpen(true);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.put(`/sales-orders/${order.id}/quotation-links`, { links: Object.fromEntries(linkable.map((l) => [l.id, picks[l.id] ?? []])) });
      toast('ok', 'Quotation lines linked');
      setOpen(false);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card sales-card-gap">
      <div className="card-head">
        <h3 className="card-title">Books of quotation {view.quotation.number}</h3>
        {!open && (
          <button className="btn btn-sm" onClick={start}>
            Link lines…
          </button>
        )}
      </div>
      <p className={loose ? '' : 'faint'}>
        {linked} of {linkable.length} {linkable.length === 1 ? 'line books' : 'lines book'} a line of the quotation
        {loose > 0
          ? ` — ${loose} ${loose === 1 ? 'is' : 'are'} counted as additional to it. If ${loose === 1 ? 'it is' : 'they are'} the quotation's own, link ${loose === 1 ? 'it' : 'them'}, so the quotation stops reading as not booked.`
          : '.'}
      </p>
      {open && (
        <>
          <ErrorBox error={error} />
          <div className="table-wrap so-links-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Order line</th>
                  <th className="right">Qty</th>
                  <th className="right">Unit price</th>
                  <th>Books of the quotation</th>
                </tr>
              </thead>
              <tbody>
                {linkable.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <div className="qe-title">{nameOf(l)}</div>
                    </td>
                    <td className="right mono">
                      {l.quantity} {l.unit}
                    </td>
                    <td className="right mono">{formatMoney(l.unitPrice, currency)}</td>
                    <td>
                      <TickPicker
                        choices={choices}
                        value={picks[l.id] ?? []}
                        onChange={(v) => setPicks((p) => ({ ...p, [l.id]: v }))}
                        none="— additional, not in the quotation —"
                        noun="quotation lines"
                        label={`Quotation lines booked by ${nameOf(l)}`}
                        search={choices.length > 8}
                      />
                      {!l.books.length && l.suggest && sameSet(picks[l.id] ?? [], [l.suggest]) && <div className="faint">Suggested — check it before saving</div>}
                      {(picks[l.id] ?? []).length > 1 && <div className="faint">Billed as one line — it books what is left of each line ticked</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="faint">Nothing on the order, its invoices or its totals changes — only what the quotation reads as booked.</p>
          <div className="row card-foot">
            <button className="btn btn-sm" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" disabled={busy || !dirty} onClick={save}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ── The editor — SCORO's invoice edit screen, as a page ──────────────────────

/**
 * SCORO's "Modify" on an invoice, done the way the quotation is modified
 * (2026-10-08, the owner's call): one card, the header in two columns with
 * the labels beside the values, the lines as one row each — group, product
 * over description, quantity beside unit, price, amount with the with-VAT
 * figure under it, cost and provider, margin — the totals beside the cost
 * panel, and Save at both ends; Back is the Shell's line, to the order, and
 * leaving with unsaved changes asks there. The cells, the line arithmetic and
 * the payload are the quotation editor's own (`editorParts.tsx`), so the two
 * cannot drift. One Save sends the header and every line in one PUT; a line
 * sent back with its id keeps what it books of the quotation.
 */
interface SoHeader {
  orderDate: string;
  termsDays: string;
  paymentMethod: string;
  referenceNo: string;
  poNumber: string;
  comment: string;
  contactId: string;
  discountPct: string;
  vatRate: number;
  taxKind: string | null;
  vatInclusive: boolean;
}

function fromSoLine(l: SoLine): Line {
  return {
    key: nextKey(),
    isHeading: l.isHeading,
    group: l.group ?? '',
    brand: l.brand ?? '',
    productType: l.productType ?? (l.brand || l.partNumber ? '' : (l.title ?? '')),
    partNumber: l.partNumber ?? '',
    title: l.title ?? '',
    description: l.description ?? '',
    quantity: String(l.quantity),
    unit: l.unit,
    unitPrice: String(l.unitPrice),
    unitCost: l.unitCost == null ? '' : String(l.unitCost),
    providerKind: l.providerUser ? 'user' : l.providerSupplier ? 'supplier' : 'none',
    provider: l.providerUser ?? l.providerSupplier ?? null,
    costNote: l.costNote ?? '',
  };
}

export function SalesOrderEditor() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const [order, setOrder] = useState<(SalesOrderDetailRow & { taxOptions?: TaxOption[] }) | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  /** The saved line behind each row — sent back so a line keeps its booking. */
  const [idByKey, setIdByKey] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<KnownGroup[]>([]);
  /** SCORO's discount calculator, open under the totals. */
  const [calcOpen, setCalcOpen] = useState(false);
  /** "+ Append quote": another quotation's lines, as on the quotation editor. */
  const [appendOpen, setAppendOpen] = useState(false);
  const [contacts, setContacts] = useState<ContactRef[]>([]);
  const [header, setHeader] = useState<SoHeader>({
    orderDate: '',
    termsDays: '30',
    paymentMethod: '',
    referenceNo: '',
    poNumber: '',
    comment: '',
    contactId: '',
    discountPct: '0',
    vatRate: 0.12,
    taxKind: null,
    vatInclusive: false,
  });

  useEffect(() => {
    api
      .get<KnownGroup[]>('/reference/quotation-groups?active=true')
      .then((rows) => setGroups(rows.map((g) => ({ name: g.name, description: g.description, brand: g.brand }))))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!id) return;
    api
      .get<SalesOrderDetailRow & { taxOptions?: TaxOption[] }>(`/sales-orders/${id}`)
      .then((o) => {
        setOrder(o);
        setHeader({
          orderDate: o.orderDate.slice(0, 10),
          termsDays: String(o.termsDays),
          paymentMethod: o.paymentMethod ?? '',
          referenceNo: o.referenceNo ?? '',
          poNumber: o.poNumber ?? '',
          comment: o.comment ?? '',
          contactId: o.contact?.id ?? '',
          discountPct: String(o.discountPct),
          vatRate: o.vatRate,
          taxKind: o.taxKind ?? null,
          vatInclusive: o.vatInclusive,
        });
        const rows = o.lines.map(fromSoLine);
        setLines(rows.length ? rows : [blankLine()]);
        setIdByKey(Object.fromEntries(rows.map((l, i) => [l.key, o.lines[i].id])));
        api
          .get<{ contacts: ContactRef[] }>(`/customers/${o.customer.id}`)
          .then((c) => setContacts(c.contacts))
          .catch(() => setContacts([]));
      })
      .catch(setLoadError);
  }, [id]);

  // Back goes to the order being modified, and leaving with unsaved changes
  // asks first — in the Shell's bar for a link, through the browser otherwise.
  useBackLink(id ? `/g-ops/sales-orders/${id}` : null, order?.number ?? null);
  useUnsavedChanges(dirty);

  const set = <K extends keyof SoHeader>(k: K, v: SoHeader[K]) => {
    setHeader((h) => ({ ...h, [k]: v }));
    setDirty(true);
  };
  function updateLine(key: string, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
  }
  function addLine(after?: string, heading = false) {
    const fresh = blankLine(heading);
    setLines((ls) => {
      const i = after ? ls.findIndex((l) => l.key === after) : -1;
      return i < 0 ? [...ls, fresh] : [...ls.slice(0, i + 1), fresh, ...ls.slice(i + 1)];
    });
    setDirty(true);
    setTimeout(() => document.getElementById(lineField(fresh.key, 'title'))?.focus(), 0);
  }
  function removeLine(key: string) {
    setLines((ls) => (ls.length === 1 ? [blankLine()] : ls.filter((l) => l.key !== key)));
    setDirty(true);
  }
  /**
   * Another quotation's lines, added under these (2026-10-09, the owner's
   * call) — the quotation editor's rule: empty lines give way to them, and
   * the keyboard lands on the first line appended. An appended line has no
   * saved id, so it books nothing of this order's quotation.
   */
  function appendLines(items: Item[], from: string) {
    setAppendOpen(false);
    if (!items.length) {
      setError(new Error(`${from} has no lines to append`));
      return;
    }
    const added = linesFromItems(items);
    setLines((ls) => [...ls.filter((l) => !isBlank(l)), ...added]);
    setDirty(true);
    setTimeout(() => document.getElementById(lineField(added[0].key, 'title'))?.focus(), 0);
    toast('ok', `Appended ${added.length} line${added.length === 1 ? '' : 's'} from ${from}`);
  }
  function moveLine(key: string, by: -1 | 1) {
    setLines((ls) => {
      const i = ls.findIndex((l) => l.key === key);
      const j = i + by;
      if (i < 0 || j < 0 || j >= ls.length) return ls;
      const next = [...ls];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    setDirty(true);
  }
  /** The dropdown's rows for a line: the master, plus the line's own group when it is not on it. */
  function groupOptions(current: string): KnownGroup[] {
    return current.trim() && !knownGroupOf(groups, current) ? [...groups, { name: current, description: null, brand: null }] : groups;
  }
  function pickGroup(l: Line, name: string) {
    const brand = knownGroupOf(groups, name)?.brand;
    updateLine(l.key, { group: name, ...(brand && !l.brand.trim() ? { brand } : {}) });
  }
  function pickProduct(l: Line, sg: ProductSuggestion) {
    updateLine(l.key, {
      ...partsFromSuggestion(l, sg),
      description: sg.description || l.description,
      unit: sg.unit || l.unit,
      unitPrice: sg.unitPrice != null ? String(sg.unitPrice) : l.unitPrice,
      ...(sg.unitCost != null && l.unitCost.trim() === '' ? { unitCost: String(sg.unitCost) } : {}),
    });
    setTimeout(() => document.getElementById(lineField(l.key, 'quantity'))?.focus(), 0);
  }

  // ── Live figures (the server's arithmetic, mirrored) ──────────────────────
  const priced = useMemo(() => lines.filter((l) => !isBlank(l)), [lines]);
  const totals = useMemo(
    () =>
      quotationTotals({
        lines: priced.map(moneyOf),
        discountPct: figure(header.discountPct),
        vatRate: header.vatRate,
        vatInclusive: header.vatInclusive,
      }),
    [priced, header.discountPct, header.vatRate, header.vatInclusive],
  );
  const marginByKey = new Map<string, LineMargin>(priced.map((l, i) => [l.key, totals.lines[i]]));

  function validate(): { errors: Record<string, string>; first: string | null } {
    const found: Record<string, string> = {};
    const order: string[] = [];
    const flag = (key: string, message: string, fieldId = key) => {
      if (found[key]) return;
      found[key] = message;
      order.push(fieldId);
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(header.orderDate)) flag('orderDate', 'When was it issued?', 'so-orderDate');
    if (!priced.some((l) => !l.isHeading)) flag('lines', 'Add at least one line', lines[0] ? lineField(lines[0].key, 'productType') : 'so-add-line');
    for (const l of priced) {
      if (l.isHeading) continue;
      const groupWrong = groupProblem(l, groups);
      if (groupWrong) flag(lineField(l.key, 'group'), groupWrong);
      if (!productSentence(l) && !l.title.trim() && !l.description.trim()) {
        flag(lineField(l.key, 'productType'), 'Give the line a brand, product type or part number, or a description');
      }
      if (!numberOk(l.quantity)) flag(lineField(l.key, 'quantity'), 'Quantity must be zero or more');
      if (!numberOk(l.unitPrice)) flag(lineField(l.key, 'unitPrice'), 'Price must be zero or more');
      if (l.unitCost.trim() !== '' && !numberOk(l.unitCost)) flag(lineField(l.key, 'unitCost'), 'Cost must be zero or more');
    }
    const disc = Number(header.discountPct || 0);
    if (!Number.isFinite(disc) || disc < 0 || disc > 100) flag('discountPct', 'A discount from 0 to 100%', 'so-discount');
    return { errors: found, first: order[0] ?? null };
  }

  async function save() {
    const check = validate();
    setErrors(check.errors);
    if (check.first) {
      setError(new Error('Some fields need attention — they are marked below.'));
      document.getElementById(check.first)?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api.put(`/sales-orders/${order!.id}`, {
        orderDate: header.orderDate,
        termsDays: Number(header.termsDays) || 0,
        paymentMethod: header.paymentMethod.trim() || null,
        referenceNo: header.referenceNo.trim() || null,
        poNumber: header.poNumber.trim() || null,
        comment: header.comment.trim() || null,
        contactId: header.contactId || null,
        discountPct: Number(header.discountPct || 0),
        vatRate: header.vatRate,
        taxKind: header.taxKind,
        vatInclusive: header.vatInclusive,
        // The cost keys go only where the caller may see cost; the server
        // ignores them otherwise, and a saved line keeps its booking by id.
        lines: priced.map((l) => {
          const payload = linePayload(l);
          const { unitCost, providerUserId, providerSupplierId, costNote, ...plain } = payload as typeof payload & {
            providerUserId?: string | null;
            providerSupplierId?: string | null;
            costNote?: string | null;
          };
          return {
            ...(idByKey[l.key] ? { id: idByKey[l.key] } : {}),
            ...plain,
            ...(showCost ? { unitCost, providerUserId, providerSupplierId, costNote } : {}),
          };
        }),
      });
      setDirty(false);
      toast('ok', `Saved ${order!.number}`);
      navigate(`/g-ops/sales-orders/${order!.id}`);
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (!order) return loadError ? <ErrorBox error={loadError} /> : <Loading />;
  if (!order.canEdit || order.status !== 'DRAFT') {
    // The way back is the Shell's line, to the order (useBackLink above).
    return (
      <div className="card">
        <h3 className="card-title">{order.number} cannot be modified</h3>
        <p className="muted">
          {order.status !== 'DRAFT' ? `It is ${order.status.toLowerCase().replace(/_/g, ' ')} — reopen it first.` : 'Only its author can edit it.'}
        </p>
      </div>
    );
  }

  const showCost = order.canSeeCost;
  const currency = order.quotation.currency ?? 'PHP';
  const pctLabel = (r: number) => `${Number((r * 100).toFixed(2))}%`;
  const serverTax: TaxOption[] = order.taxOptions ?? [
    { key: taxKey(order.vatRate, order.taxKind), rate: order.vatRate, label: pctLabel(order.vatRate), taxKind: order.taxKind ?? null },
  ];
  const taxOptions = withOwnTax(serverTax, header.vatRate, header.taxKind, 'this order');

  return (
    <div className="qe">
      <section className="card qe-card" aria-labelledby="so-title">
        <div className="qe-head">
          <div>
            <h1 id="so-title" className="qe-heading">
              Modify sales order {order.number}
            </h1>
            <p className="faint qe-lead">Draft. Nothing changes until you save.</p>
          </div>
          <div className="row qe-actions">
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>

        <ErrorBox error={error} />

        <div className="qe-header qe-rows">
          <div className="qe-col">
            <Static label="Order No.">
              <span className="mono">{order.number}</span>
            </Static>
            <Field label="Date of issue" required error={errors.orderDate}>
              <input id="so-orderDate" type="date" value={header.orderDate} onChange={(e) => set('orderDate', e.target.value)} />
            </Field>
            {/* SCORO puts the contact beside the customer, on the same line. */}
            <Static label="Customer">
              <div className="qe-client">
                <Link to={`/g-ops/customers/${order.customer.id}`}>{order.customer.name}</Link>
                <ContactPicker
                  customerId={order.customer.id}
                  contacts={contacts}
                  value={header.contactId}
                  onChange={(v) => set('contactId', v)}
                  onAdded={(c) => setContacts((cs) => [...cs, c])}
                  onError={setError}
                />
              </div>
            </Static>
            <Static label="Quotation">
              <Link to={`/g-ops/quotations/${order.quotation.id}`} className="mono">
                {order.quotation.number}
              </Link>{' '}
              {order.quotation.subject}
            </Static>
            <Static label="Author">{order.owner.name}</Static>
            <Field label="Comment" hint="Printed under Notes on the order">
              <MemoryInput multiline source={ORDER_MEMORY} field="comment" rows={3} value={header.comment} onChange={(e) => set('comment', e.target.value)} />
            </Field>
          </div>

          <div className="qe-col">
            <Field label="Payment terms (days)">
              <NumberInput kind="count" min={0} max={365} value={header.termsDays} onChange={(e) => set('termsDays', e.target.value)} />
            </Field>
            <Field label="Payment method">
              <MemoryInput
                source={ORDER_MEMORY}
                field="paymentMethod"
                minChars={0}
                value={header.paymentMethod}
                placeholder="e.g. Bank transfer"
                onChange={(e) => set('paymentMethod', e.target.value)}
              />
            </Field>
            <Field label="PO Number" hint="The customer's purchase order this books against">
              <input value={header.poNumber} onChange={(e) => set('poNumber', e.target.value)} />
            </Field>
            <Field label="Reference No.">
              <input value={header.referenceNo} onChange={(e) => set('referenceNo', e.target.value)} />
            </Field>
            <Static label="Currency">{currency}</Static>
            <Static label="Status">
              <StatusBadge status={order.status} extra={SO_TONES} />
            </Static>
          </div>
        </div>

        {/* ── Lines ── */}
        <h2 className="visually-hidden">Lines</h2>
        {errors.lines && (
          <div className="alert error" role="alert">
            {errors.lines}
          </div>
        )}
        <div className="table-wrap qe-table-wrap">
          <table className={`data qe-lines${showCost ? '' : ' qe-lines-nocost'}`}>
            <thead>
              <tr>
                <th className="qe-col-move">
                  <span className="visually-hidden">Order</span>
                </th>
                <th className="qe-col-group">Group</th>
                <th className="qe-col-product">Brand | Prod. | Part No.</th>
                <th className="qe-col-qty">Quantity | Unit</th>
                <th className="qe-col-price right">Unit price</th>
                <th className="qe-col-amount right">Amount</th>
                {showCost && <th className="qe-col-cost">Cost and provider info</th>}
                {showCost && <th className="qe-col-margin right">Margin</th>}
                <th className="qe-col-remove">
                  <span className="visually-hidden">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const n = i + 1;
                const m = marginByKey.get(l.key);
                const last = i === lines.length - 1;
                const err = (f: string) => errors[lineField(l.key, f)];
                const amount = m?.amount ?? 0;
                const what = l.isHeading ? `subheading ${n}` : `line ${n}`;
                const moveCell = (
                  <td className="qe-col-move">
                    <div className="qe-move">
                      <span className="mono faint">{n}</span>
                      <button type="button" className="btn btn-sm btn-icon btn-ghost" aria-label={`Move ${what} up`} disabled={i === 0} onClick={() => moveLine(l.key, -1)}>
                        ↑
                      </button>
                      <button type="button" className="btn btn-sm btn-icon btn-ghost" aria-label={`Move ${what} down`} disabled={last} onClick={() => moveLine(l.key, 1)}>
                        ↓
                      </button>
                    </div>
                  </td>
                );
                const removeCell = (
                  <td className="qe-col-remove">
                    <button type="button" className="btn btn-sm btn-icon" title="Remove" aria-label={`Remove ${what}`} onClick={() => removeLine(l.key)}>
                      ✕
                    </button>
                  </td>
                );
                if (l.isHeading) {
                  return (
                    <tr key={l.key} id={`line-${n}`} className="qe-line-heading">
                      {moveCell}
                      <td colSpan={showCost ? 7 : 5}>
                        <input
                          id={lineField(l.key, 'title')}
                          className="qe-heading-input"
                          aria-label={`Subheading ${n}`}
                          placeholder="Subheading — e.g. General Requirements"
                          value={l.title}
                          aria-invalid={err('title') ? true : undefined}
                          onChange={(e) => updateLine(l.key, { title: e.target.value })}
                        />
                        <CellError message={err('title')} />
                      </td>
                      {removeCell}
                    </tr>
                  );
                }
                return (
                  <tr key={l.key} id={`line-${n}`}>
                    {moveCell}
                    <td>
                      <select
                        id={lineField(l.key, 'group')}
                        className="qe-group-select"
                        aria-label={`Line ${n} group`}
                        aria-invalid={err('group') ? true : undefined}
                        value={knownGroupOf(groups, l.group)?.name ?? l.group}
                        onChange={(e) => pickGroup(l, e.target.value)}
                      >
                        <option value="">— choose —</option>
                        {groupOptions(l.group).map((g) => (
                          <option key={g.name} value={g.name}>
                            {g.name}
                            {knownGroupOf(groups, g.name) ? '' : ' — not on the list'}
                          </option>
                        ))}
                      </select>
                      {knownGroupOf(groups, l.group)?.description && <span className="qe-group-hint">{knownGroupOf(groups, l.group)?.description}</span>}
                      <CellError message={err('group')} />
                    </td>
                    <td>
                      <ProductCells
                        line={l}
                        n={n}
                        invalid={!!err('productType')}
                        describedBy={err('productType') ? `${lineField(l.key, 'productType')}-error` : undefined}
                        onChange={(patch) => updateLine(l.key, patch)}
                        onPick={(sg) => pickProduct(l, sg)}
                      />
                      <DescriptionBox line={l} n={n} source={ORDER_MEMORY} onChange={(v) => updateLine(l.key, { description: v })} />
                      <CellError id={`${lineField(l.key, 'productType')}-error`} message={err('productType')} />
                    </td>
                    <td>
                      <div className="qe-qty">
                        <NumberInput
                          kind="quantity"
                          id={lineField(l.key, 'quantity')}
                          className="qe-num"
                          min={0}
                          step="any"
                          aria-label={`Line ${n} quantity`}
                          value={l.quantity}
                          aria-invalid={err('quantity') ? true : undefined}
                          onChange={(e) => updateLine(l.key, { quantity: e.target.value })}
                        />
                        <UnitBox line={l} n={n} source={ORDER_MEMORY} onChange={(v) => updateLine(l.key, { unit: v })} />
                      </div>
                      <CellError message={err('quantity')} />
                    </td>
                    <td>
                      <NumberInput
                        kind="money"
                        id={lineField(l.key, 'unitPrice')}
                        className="qe-num"
                        min={0}
                        step="0.01"
                        aria-label={`Line ${n} unit price`}
                        value={l.unitPrice}
                        aria-invalid={err('unitPrice') ? true : undefined}
                        onChange={(e) => updateLine(l.key, { unitPrice: e.target.value })}
                        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                          // Enter on the last row's price starts the next line.
                          if (e.key === 'Enter' && last) {
                            e.preventDefault();
                            addLine(l.key);
                          }
                        }}
                      />
                      <CellError message={err('unitPrice')} />
                    </td>
                    <td className="right mono">
                      {formatMoney(amount, currency)}
                      {!header.vatInclusive && header.vatRate > 0 && amount > 0 && (
                        <div className="faint qe-with-vat" title={`With ${pctLabel(header.vatRate)} VAT`}>
                          <span className="visually-hidden">With VAT: </span>
                          {formatMoney(withTax(amount, header.vatRate), currency)}
                        </div>
                      )}
                    </td>
                    {showCost && (
                      <td>
                        <CostCell line={l} n={n} costError={err('unitCost')} amount={m?.costAmount ?? null} currency={currency} onChange={(patch) => updateLine(l.key, patch)} />
                      </td>
                    )}
                    {showCost && (
                      <td className="right mono">
                        {m?.netMargin == null ? (
                          <span className="faint">—</span>
                        ) : (
                          <>
                            <div className={m.netMargin < 0 ? 'quote-negative' : undefined}>{formatMoney(m.netMargin, currency)}</div>
                            <div className="faint">{pct(m.netMarginPct)}</div>
                          </>
                        )}
                      </td>
                    )}
                    {removeCell}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="row qe-line-actions">
          <button type="button" className="btn btn-sm" onClick={() => addLine(undefined, true)}>
            + Add subheading
          </button>
          <button type="button" id="so-add-line" className="btn btn-sm" onClick={() => addLine()}>
            + Add row
          </button>
          <button type="button" className="btn btn-sm" aria-expanded={appendOpen} onClick={() => setAppendOpen((v) => !v)}>
            + Append quote
          </button>
        </div>
        {appendOpen && <AppendQuotePanel excludeId={order?.quotation.id} onClose={() => setAppendOpen(false)} onPick={appendLines} />}
        <p className="faint sales-hint">
          Type a product and pick from what was quoted before. Enter on the last line’s price adds a line; empty lines are
          left out when you save. A line kept from the quotation keeps what it books of it; a new line books nothing.
          {showCost ? ' Cost, provider and margin are internal — never on the customer’s paper.' : ''}
        </p>

        {/* ── Totals and the cost panel ── */}
        <div className={`quote-summary${showCost && priced.length > 0 ? '' : ' quote-summary-single'}`}>
          <div>
            <dl className="quote-totals" aria-label="Totals">
              <div>
                <dt>Subtotal</dt>
                <dd className="mono">{formatMoney(totals.subtotal, currency)}</dd>
              </div>
              <div>
                <dt>
                  <label className="quote-discount" htmlFor="so-discount">
                    Discount
                    <NumberInput
                      kind="percent"
                      id="so-discount"
                      min={0}
                      max={100}
                      step="any"
                      value={header.discountPct}
                      aria-invalid={errors.discountPct ? true : undefined}
                      onChange={(e) => set('discountPct', e.target.value)}
                    />
                    %
                    <button
                      type="button"
                      className={`btn btn-sm${calcOpen ? ' is-on' : ''}`}
                      aria-label="Discount calculator — set the sum you want"
                      title="Discount calculator — set the sum you want"
                      aria-expanded={calcOpen}
                      onClick={() => setCalcOpen((o) => !o)}
                    >
                      Σ
                    </button>
                  </label>
                </dt>
                <dd className="mono">{totals.discountAmount > 0 ? `−${formatMoney(totals.discountAmount, currency)}` : formatMoney(0, currency)}</dd>
              </div>
              <div>
                <dt>Sum without tax</dt>
                <dd className="mono">{formatMoney(totals.netOfTax, currency)}</dd>
              </div>
              <div>
                <dt>
                  <label className="quote-discount" htmlFor="so-tax">
                    {header.vatInclusive ? 'Tax included' : 'Tax'}
                    <select
                      id="so-tax"
                      value={taxKey(header.vatRate, header.taxKind)}
                      onChange={(e) => {
                        const picked = taxOptions.find((o) => o.key === e.target.value);
                        if (!picked) return;
                        set('vatRate', picked.rate);
                        set('taxKind', picked.taxKind);
                      }}
                    >
                      {taxOptions.map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </dt>
                <dd className="mono">{formatMoney(totals.vatAmount, currency)}</dd>
              </div>
              <div className="quote-totals-grand">
                <dt>Total</dt>
                <dd className="mono">{formatMoney(totals.total, currency)}</dd>
              </div>
            </dl>
            {calcOpen && (
              <DiscountCalculator
                subtotal={totals.subtotal}
                vatRate={header.vatRate}
                vatInclusive={header.vatInclusive}
                currency={currency}
                onInsert={(v) => {
                  set('discountPct', v);
                  setCalcOpen(false);
                }}
                onClose={() => setCalcOpen(false)}
              />
            )}
            {errors.discountPct && <CellError message={errors.discountPct} />}
            <Checkbox checked={header.vatInclusive} onChange={(v) => set('vatInclusive', v)} label="Prices are VAT inclusive — the tax is backed out rather than added on" />
          </div>
          {showCost && priced.length > 0 && <CostPanelBlock panel={totals.cost} />}
        </div>

        <div className="row qe-foot">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </section>
    </div>
  );
}

/**
 * "Fix the tags" (2026-11-12): put each ticked order's quotation under the
 * order's salesperson's own team — `POST /sales-orders/:id/retag-team`, one
 * order at a time; what could not move stays ticked with the reason.
 */
function RetagTeamBulk({ ctx }: { ctx: BulkContext<SalesOrderListRow> }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function apply() {
    setBusy(true);
    let moved = 0;
    const failed: string[] = [];
    for (const row of ctx.rows) {
      try {
        const r = await api.post<{ changed: boolean }>(`/sales-orders/${row.id}/retag-team`, {});
        if (r.changed) moved++;
      } catch (err) {
        failed.push(row.id);
        toast('error', `${row.number}: ${err instanceof ApiError ? err.message : 'could not be changed'}`);
      }
    }
    setBusy(false);
    toast(moved ? 'ok' : 'error', `${moved} order${moved === 1 ? '' : 's'} put under the salesperson's team${failed.length ? `; ${failed.length} unchanged` : ''}`);
    if (failed.length) ctx.keep(failed);
    else ctx.clear();
    ctx.reload();
  }
  return (
    <button className="btn btn-sm" disabled={busy} onClick={() => void apply()} title="Set each ticked order's quotation team to its salesperson's own team">
      {busy ? 'Setting…' : "Set team to the salesperson's"}
    </button>
  );
}
