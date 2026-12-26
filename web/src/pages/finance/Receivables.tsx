import { useCallback, useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, openPdf, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DataList, type Column, type FilterDef } from '../../components/DataList';
import { Stat, teamCards, noTeamNote, type TeamShare } from '../../components/charts';
import { Attachments, openAttachment } from '../../components/Attachments';
import { CustomerPicker, type CustomerRef } from '../../components/CustomerPicker';
import { PersonSelect, usePeople } from '../../components/People';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import {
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
import { addDays, todayLocal } from '../../lib/day';
import { NumberInput } from '../../components/NumberInput';
import { SearchSelect } from '../../components/SearchSelect';

/**
 * Accounts Receivable.
 *
 * The number on every screen here is **outstanding against net collectible**,
 * not against the invoice total. EWT is withheld by the customer at source and
 * comes back as a BIR 2307 certificate rather than as cash, so an invoice paid
 * in full still shows a gap against its printed total — and treating that gap
 * as a debt makes every customer look like a late payer (model §5.4).
 */

export const INVOICE_STATUSES = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'ISSUED', label: 'Issued' },
  { value: 'PARTIALLY_PAID', label: 'Partly paid' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export interface Invoice {
  id: string;
  /** Edit All, or Edit Own on an invoice the viewer raised (2026-10-18) — the API's word. */
  canEdit?: boolean;
  canDelete?: boolean;
  /** Its details may be corrected after issue (2026-11-13). */
  canAmend?: boolean;
  /** Whether its AMOUNTS may be corrected too — a SCORO import no G-CORE collection settles — and why not. */
  amounts?: { ok: boolean; why: string | null };
  importedFrom?: string | null;
  updatedAt?: string;
  number: string;
  status: string;
  invoiceDate: string;
  dueDate: string;
  terms: string | null;
  poReference: string | null;
  siNumber: string | null;
  drNumber?: string | null;
  grossAmount: number;
  vatRate: number;
  vatAmount: number;
  ewtRate: number;
  ewtAmount: number;
  invoiceTotal: number;
  netCollectible: number;
  amountCollected: number;
  outstanding: number;
  daysOverdue: number;
  ewtCertificateNo: string | null;
  ewtCertificateAt: string | null;
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  /** The day the customer received it; null while awaiting countering. */
  counteredDate: string | null;
  termsDays: number | null;
  termsLabel: string;
  awaitingCounter: boolean;
  /** Paid, its withheld EWT waiting for the customer's BIR 2307 (on the list only, 2026-12-02). */
  ewtAwaiting2307?: boolean;
  /** Files on the invoice — the list's "Invoice copy" column. */
  attachments?: number;
  customer: { id: string; code: string; name: string };
  job: { id: string; number: string; name: string } | null;
  progressBilling: { id: string; number: string; billingNo: number } | null;
  jobOrder: { id: string; number: string } | null;
  salesOrder: { id: string; number: string; poNumber: string | null } | null;
  salesperson: { id: string; name: string } | null;
  team: { id: string; code: string; name: string } | null;
  lines: { id: string; description: string; detail: string | null; amount: number }[];
  allocations?: {
    id: string;
    amount: number;
    payment: {
      id: string;
      number: string;
      paymentDate: string;
      method: string;
      reference: string | null;
      clearedAt: string | null;
    };
  }[];
}

interface UninvoicedBilling {
  id: string;
  number: string;
  billingNo: number;
  billingDate: string;
  job: { id: string; number: string; name: string; customer: { id: string; name: string } };
  grossAmount: number;
  invoiceTotal: number;
  netCollectible: number;
  waitingDays: number;
}

/**
 * A link inside a clickable table row. The row opens its own record on click
 * and on Enter; without this the link's own click and keypress would bubble
 * up and open the row's record as well, or be swallowed by it.
 */
export function CellLink({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const stop = (e: MouseEvent | KeyboardEvent) => e.stopPropagation();
  return (
    <Link to={to} className={className} onClick={stop} onKeyDown={stop}>
      {children}
    </Link>
  );
}

/** Where a payment's number opens: the register, with that payment's sheet up. */
export const paymentLink = (id: string) => `/g-fin/payments/${id}`;

interface ReceivablesSummary {
  receivable: number;
  active: number;
  overdue: number;
  overdueCount: number;
  awaiting: number;
  awaitingCount: number;
  collected: number;
  /** Paid invoices whose withheld EWT waits for the customer's BIR 2307 (2026-12-02). */
  ewtAwaiting?: { amount: number; count: number };
  teams: TeamShare[];
}

/** The terms the form offers as chips (`TERMS_CHOICES` on the server); any other is typed. */
export const TERMS_CHOICES = [15, 30, 45, 60];

/** The active teams — the Industry master, KAT, HIT, UIT, GIB, SIT. */
export function useTeams() {
  const [teams, setTeams] = useState<{ id: string; code: string; name: string }[]>([]);
  useEffect(() => {
    api
      .get<{ id: string; code: string; name: string; isActive: boolean }[]>('/reference/industries')
      .then((rows) => setTeams(rows.filter((t) => t.isActive)))
      .catch(() => setTeams([]));
  }, []);
  return teams;
}

/** The first file on an invoice, opened from its row — the sample's PDF column. */
function InvoiceCopy({ row }: { row: Invoice }) {
  const toast = useToast();
  if (!row.attachments) return <span className="faint">—</span>;
  return (
    <button
      type="button"
      className="btn btn-sm"
      aria-label={`Open the invoice copy of ${row.number}`}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          const files = await api.get<{ id: string; fileName: string; mimeType: string }[]>(`/attachments/invoice/${row.id}`);
          if (!files.length || !(await openAttachment(files[0]))) toast('error', 'The file could not be opened');
        } catch {
          toast('error', 'The file could not be opened');
        }
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      PDF{row.attachments > 1 ? ` +${row.attachments - 1}` : ''}
    </button>
  );
}

/**
 * Accounts Receivable, laid out on the owner's sample (2026-10-15): SI No.,
 * company, amount, countered date, payment terms, expected collection, sales
 * personnel, team and the invoice copy; cards for the receivable, what is
 * overdue, what is awaiting countering, what was collected and each team's
 * share. Approved billings waiting to be invoiced stay a queue over the list.
 */
export function Receivables() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [queue, setQueue] = useState<UninvoicedBilling[] | null>(null);
  const [raising, setRaising] = useState<UninvoicedBilling | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const { people } = usePeople('gops.quotations.create');
  const teams = useTeams();

  const loadQueue = useCallback(async () => {
    try {
      setQueue(await api.get<UninvoicedBilling[]>('/invoices/queue/uninvoiced'));
    } catch {
      setQueue([]);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue, reload]);

  // `?raise=<billingId>` — the billing page's "Raise invoice" lands here with
  // the modal already open, rather than on a list to hunt through.
  const raiseId = params.get('raise');
  useEffect(() => {
    if (!raiseId || !queue) return;
    const match = queue.find((b) => b.id === raiseId);
    if (match && can('gfin.ar.create')) setRaising(match);
    else if (!match) {
      setNotice('That billing is not waiting to be invoiced — it may already have an invoice, or not be approved yet.');
    }
    const next = new URLSearchParams(params);
    next.delete('raise');
    setParams(next, { replace: true });
  }, [raiseId, queue, can, params, setParams]);

  const columns: Column<Invoice>[] = [
    {
      key: 'number',
      label: 'SI No.',
      sortKey: 'number',
      width: '170px',
      render: (r) => (
        <>
          <span className="mono">{r.siNumber ?? r.number}</span>
          {/* A printed SI set aside before the customer counters it (2026-10-20). */}
          {r.siNumber && !r.counteredDate && <div className="faint">Reserved SI</div>}
          {r.siNumber && <div className="faint mono">{r.number}</div>}
        </>
      ),
    },
    {
      key: 'customer',
      label: 'Company',
      render: (r) => (
        <div>
          <div>{r.customer.name}</div>
          <div className="faint">
            {r.job
              ? `${r.job.number} — ${r.job.name}`
              : r.salesOrder
                ? `Sales order ${r.salesOrder.number}`
                : r.jobOrder
                  ? `Job order ${r.jobOrder.number}`
                  : 'No project'}
          </div>
        </div>
      ),
    },
    {
      key: 'invoiceTotal',
      label: 'Amount',
      align: 'right',
      render: (r) => (
        <div>
          <div className="mono">{formatMoney(r.invoiceTotal)}</div>
          {r.status === 'PAID' ? (
            <div className="faint">paid</div>
          ) : r.outstanding > 0 && r.status !== 'DRAFT' && r.status !== 'CANCELLED' ? (
            <div className={r.daysOverdue > 0 ? 'faint warn' : 'faint'}>{formatMoney(r.outstanding)} to collect</div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'counteredDate',
      label: 'Countered',
      render: (r) =>
        r.counteredDate ? (
          formatDate(r.counteredDate)
        ) : r.awaitingCounter ? (
          <StatusBadge status="AWAITING" extra={{ AWAITING: 'warn' }} label="awaiting" />
        ) : (
          <span className="faint">—</span>
        ),
    },
    {
      key: 'terms',
      label: 'Terms',
      render: (r) => <span className="badge">{r.termsLabel}</span>,
    },
    {
      key: 'dueDate',
      label: 'Expected collection',
      sortKey: 'dueDate',
      render: (r) =>
        r.awaitingCounter || r.status === 'DRAFT' ? (
          <span className="faint">once countered</span>
        ) : (
          <div>
            <div>{formatDate(r.dueDate)}</div>
            {r.daysOverdue > 0 && <div className="faint warn">{r.daysOverdue} days late</div>}
          </div>
        ),
    },
    {
      key: 'salesperson',
      label: 'Sales personnel',
      render: (r) => r.salesperson?.name ?? <span className="faint">—</span>,
    },
    {
      key: 'team',
      label: 'Team',
      render: (r) => (r.team ? <span title={r.team.name}>{r.team.code}</span> : <span className="faint">—</span>),
    },
    {
      key: 'copy',
      label: 'Invoice copy',
      align: 'center',
      render: (r) => <InvoiceCopy row={r} />,
    },
    {
      key: 'status',
      label: 'Status',
      render: (r) => (
        <>
          <StatusBadge status={r.status} />
          {r.ewtAwaiting2307 && <div className="warn">EWT {formatMoney(r.ewtAmount)} — awaiting 2307</div>}
        </>
      ),
    },
    { key: 'invoiceDate', label: 'Dated', sortKey: 'invoiceDate', render: (r) => formatDate(r.invoiceDate), optional: true },
    {
      key: 'netCollectible',
      label: 'Collectible',
      align: 'right',
      optional: true,
      render: (r) => (
        <div>
          <div className="mono">{formatMoney(r.netCollectible)}</div>
          {r.ewtAmount > 0 && (
            <div className="faint" title="Withheld at source — comes back as a BIR 2307, not as cash">
              less {formatMoney(r.ewtAmount)} EWT
            </div>
          )}
        </div>
      ),
    },
  ];

  const filters: FilterDef[] = [
    // One tab at a time (2026-11-13): the list opens on what is still to
    // collect; a paid invoice is its collection's, under Collections.
    {
      key: 'stage',
      label: 'Stage',
      options: [
        { value: 'open', label: 'To collect — draft, issued, partly paid, EWT awaiting 2307' },
        { value: 'closed', label: 'Paid or cancelled' },
      ],
    },
    { key: 'status', label: 'Status', options: INVOICE_STATUSES },
    { key: 'outstanding', label: 'Balance', options: [{ value: 'true', label: 'Outstanding only' }] },
    { key: 'overdue', label: 'Overdue', options: [{ value: 'true', label: 'Overdue only' }] },
    { key: 'ewt', label: 'EWT', options: [{ value: 'awaiting', label: 'Paid — EWT awaiting the BIR 2307' }] },
    {
      key: 'countered',
      label: 'Countered',
      options: [
        { value: 'yes', label: 'Countered' },
        { value: 'no', label: 'Awaiting countering' },
      ],
    },
    {
      key: 'salespersonId',
      label: 'Sales personnel',
      options: [{ value: 'none', label: 'Nobody named' }, ...people.map((p) => ({ value: p.id, label: p.name }))],
    },
    {
      key: 'teamId',
      label: 'Team',
      options: [...teams.map((t) => ({ value: t.id, label: `${t.code} — ${t.name}` })), { value: 'none', label: 'No team' }],
    },
    {
      key: 'termsDays',
      label: 'Payment terms',
      options: [0, ...TERMS_CHOICES].map((d) => ({ value: String(d), label: d === 0 ? 'Due on receipt' : `Net ${d}` })),
    },
    {
      key: 'customerId',
      label: 'Customer',
      type: 'lookup',
      placeholder: 'Type a customer name or code…',
      search: async (term: string) =>
        (await api.get<{ id: string; code: string; name: string }[]>(`/customers/lookup${qs({ q: term })}`)).map((c) => ({
          value: c.id,
          label: `${c.name} · ${c.code}`,
        })),
      describe: async (id: string) => {
        const c = await api.get<{ name: string; code: string }>(`/customers/${id}`);
        return `${c.name} · ${c.code}`;
      },
    },
    { key: 'from', toKey: 'to', label: 'Dated', type: 'dateRange' },
    { key: 'dueFrom', toKey: 'dueTo', label: 'Expected collection', type: 'dateRange' },
  ];

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">Accounts Receivable</h1>

      {notice && <div className="alert warn">{notice}</div>}

      {queue && queue.length > 0 && (
        <div className="card">
          <h3 className="card-title">
            {queue.length} approved billing{queue.length === 1 ? '' : 's'} waiting to be invoiced
          </h3>
          <p className="muted">
            The work is approved and the figures are settled. Raising the invoice carries them
            across — nothing is retyped.
          </p>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Billing</th>
                  <th>Project</th>
                  <th className="right">Invoice total</th>
                  <th className="right">Collectible</th>
                  <th className="right">Waiting</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {queue.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <Link to={`/g-ops/billings/${b.id}`} className="mono">
                        {b.number}
                      </Link>
                      <div className="faint">Billing #{b.billingNo}</div>
                    </td>
                    <td>
                      <div>{b.job.customer.name}</div>
                      <div className="faint">
                        <Link to={`/g-ops/projects/${b.job.id}`} className="mono">
                          {b.job.number}
                        </Link>{' '}
                        — {b.job.name}
                      </div>
                    </td>
                    <td className="right mono">{formatMoney(b.invoiceTotal)}</td>
                    <td className="right mono">{formatMoney(b.netCollectible)}</td>
                    <td className="right">
                      <span className={b.waitingDays > 7 ? 'warn' : 'faint'}>{b.waitingDays}d</span>
                    </td>
                    <td className="right">
                      {can('gfin.ar.create') && (
                        <button className="btn btn-sm btn-primary" onClick={() => setRaising(b)}>
                          Raise invoice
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

      <DataList<Invoice>
        printButton
        exportable={false}
        listKey="invoices"
        endpoint="/invoices"
        printPath="/api/invoices/pdf"
        reportPath="/g-fin/reports?kind=receivables"
        menuItems={[
          { label: 'Forecast collection', onSelect: () => navigate('/g-fin/reports?kind=collection-forecast') },
          { label: 'Statements of account', onSelect: () => navigate('/g-fin/ar/statements') },
          { label: 'Aging report', onSelect: () => navigate('/g-fin/reports?kind=aging') },
        ]}
        columns={columns}
        rowKey={(r) => r.id}
        reloadToken={reload}
        searchPlaceholder="Search SI no., customer, PO, sales order, salesperson…"
        emptyTitle="No invoices yet"
        onRowClick={(r) => navigate(`/g-fin/ar/${r.id}`)}
        selectable
        filters={filters}
        defaultFilters={{ stage: 'open' }}
        summary={(raw) => {
          const sum = raw as unknown as ReceivablesSummary | undefined;
          if (!sum) return null;
          return (
            <>
              <Stat
                label="Total receivables"
                value={formatMoney(sum.receivable)}
                figure
                sub={[`${sum.active} active invoice${sum.active === 1 ? '' : 's'} pending collection`, noTeamNote(sum.teams)].filter(Boolean).join(' · ')}
                to="/g-fin/ar?outstanding=true"
              />
              <Stat
                label="Overdue"
                value={formatMoney(sum.overdue)}
                figure
                accent={sum.overdue > 0 ? 'warn' : undefined}
                sub={`${sum.overdueCount} invoice${sum.overdueCount === 1 ? '' : 's'}, countered and past due`}
                to="/g-fin/ar?overdue=true"
              />
              <Stat
                label="Awaiting countering"
                value={formatMoney(sum.awaiting)}
                figure
                sub={`${sum.awaitingCount} not yet received by the customer`}
                to="/g-fin/ar?countered=no"
              />
              <Stat label="Collected" value={formatMoney(sum.collected)} figure accent="ok" sub="actual money received on the invoices listed" />
              {sum.ewtAwaiting && (
                <Stat
                  label="EWT awaiting 2307"
                  value={formatMoney(sum.ewtAwaiting.amount)}
                  figure
                  accent={sum.ewtAwaiting.count > 0 ? 'warn' : undefined}
                  sub={`${sum.ewtAwaiting.count} paid invoice${sum.ewtAwaiting.count === 1 ? '' : 's'} — the customer's certificate still to come`}
                  to="/g-fin/ar?ewt=awaiting"
                />
              )}
              {teamCards(sum.teams, formatMoney, 'invoice')}
            </>
          );
        }}
        actions={
          can('gfin.ar.create') ? (
            <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
              + New invoice
            </button>
          ) : null
        }
      />

      {raising && (
        <InvoiceModal
          billing={raising}
          onClose={() => setRaising(null)}
          onSaved={(id) => {
            setRaising(null);
            setReload((r) => r + 1);
            navigate(`/g-fin/ar/${id}`);
          }}
        />
      )}
      {creating && (
        <InvoiceModal
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            setReload((r) => r + 1);
            navigate(`/g-fin/ar/${id}`);
          }}
        />
      )}
    </div>
  );
}

/** Whole days from one stored date to another — terms, read back off an invoice's dates. */
function daysFrom(from: string, to: string): number {
  const ms = Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 86_400_000)) : 0;
}

const toCents = (n: number) => Math.round(n * 100) / 100;

const EWT_CHOICES = [0, 0.01, 0.02];

/**
 * The withholding tax an invoice carries (2026-10-16, the owner's call:
 * "editable withholding tax, e.g. 1% or 2%"): 0%, 1% or 2% as chips, or any
 * rate up to 15% typed. EWT is withheld on the amount before VAT.
 */
export function EwtPicker({ value, onChange }: { value: number; onChange: (rate: number) => void }) {
  const [custom, setCustom] = useState(!EWT_CHOICES.some((c) => Math.abs(c - value) < 0.00005));
  return (
    <div className="ar-terms">
      <div className="scope-switch" role="group" aria-label="Withholding tax">
        {EWT_CHOICES.map((c) => (
          <button
            key={c}
            type="button"
            className={!custom && Math.abs(c - value) < 0.00005 ? 'active' : ''}
            aria-pressed={!custom && Math.abs(c - value) < 0.00005}
            onClick={() => {
              setCustom(false);
              onChange(c);
            }}
          >
            {c * 100}%
          </button>
        ))}
        <button type="button" className={custom ? 'active' : ''} aria-pressed={custom} onClick={() => setCustom(true)}>
          Other
        </button>
      </div>
      {custom && (
        <NumberInput
          kind="percent"
          min={0}
          max={15}
          aria-label="Withholding tax in percent"
          value={String(Math.round(value * 10000) / 100)}
          onChange={(e) => onChange(Math.min(15, Math.max(0, Number(e.target.value) || 0)) / 100)}
        />
      )}
    </div>
  );
}

/**
 * The payment terms as the owner's sample offers them: Net 15, 30, 45 or 60
 * as chips, or any number of days typed. The terms run from the day the
 * customer counters the invoice.
 */
export function TermsPicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  const [custom, setCustom] = useState(!TERMS_CHOICES.includes(value));
  return (
    <div className="ar-terms">
      <div className="scope-switch" role="group" aria-label="Payment terms">
        {TERMS_CHOICES.map((d) => (
          <button
            key={d}
            type="button"
            className={!custom && value === d ? 'active' : ''}
            aria-pressed={!custom && value === d}
            onClick={() => {
              setCustom(false);
              onChange(d);
            }}
          >
            Net {d}
          </button>
        ))}
        <button type="button" className={custom ? 'active' : ''} aria-pressed={custom} onClick={() => setCustom(true)}>
          Other
        </button>
      </div>
      {custom && (
        <NumberInput kind="count" min={0} max={365} aria-label="Payment terms in days" value={value} onChange={(e) => onChange(Number(e.target.value))} />
      )}
    </div>
  );
}

interface OrderOption {
  id: string;
  number: string;
  orderDate: string;
  poNumber: string | null;
  termsDays: number;
  vatRate: number;
  subject: string | null;
  owner: { id: string; name: string };
  net: number;
  invoiced: number;
  left: number;
}

/**
 * The invoice form — the owner's "Add New Sale Invoice": a new invoice
 * (standalone, or billing an issued sales order), one raised from an
 * approved billing, or — with `existing` — a draft modified
 * (`PUT /invoices/:id`). A billing's invoice carries the billing's figures,
 * so only its dates, terms, PO reference and notes are offered. A manual one
 * is entered whole: its lines here, its tax worked out by the server at the
 * company's rates (the sales order's VAT rate when it bills one). The
 * salesperson and team are its source's unless picked; the invoice copy, a
 * PDF, is attached once it is saved.
 */
function InvoiceModal({
  billing,
  existing,
  onClose,
  onSaved,
}: {
  billing?: UninvoicedBilling;
  /** A draft invoice to modify. */
  existing?: Invoice;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const isNew = !billing && !existing;
  const [terms, setTerms] = useState(existing ? existing.termsDays ?? daysFrom(existing.invoiceDate, existing.dueDate) : 30);

  // The countered date stands in for the invoice date (2026-10-16, the
  // owner's call): the day the customer received it, the terms running from
  // it; blank, it is dated today and countered later. The printed sales
  // invoice number stands in for the PO reference, which the order lends.
  const [form, setForm] = useState({
    // The BIR invoice's own date (2026-12-02): back-entering this year's
    // invoices on imported sales orders. Blank: the countered day, else today.
    invoiceDate: existing?.invoiceDate?.slice(0, 10) ?? '',
    counteredDate: existing?.counteredDate?.slice(0, 10) ?? '',
    siNumber: existing?.siNumber ?? '',
    poReference: existing?.poReference ?? '',
    notes: existing?.notes ?? '',
  });
  const [customer, setCustomer] = useState<CustomerRef | null>(null);
  const [orders, setOrders] = useState<OrderOption[] | null>(null);
  const [orderId, setOrderId] = useState('');
  const [copy, setCopy] = useState<File | null>(null);
  // Sales personnel and team are never typed: the person who raised the
  // order's invoice request, else whoever sold it — the server fills them,
  // and this shows who.
  const [credit, setCredit] = useState<{ salesperson: { name: string } | null; team: { code: string; name: string } | null } | null>(
    existing ? { salesperson: existing.salesperson, team: existing.team } : null,
  );
  useEffect(() => {
    if (existing) return;
    const source = billing ? { jobId: billing.job.id } : orderId ? { salesOrderId: orderId } : null;
    if (!source) {
      setCredit(null);
      return;
    }
    let live = true;
    api
      .get<NonNullable<typeof credit>>(`/invoices/credit${qs(source)}`)
      .then((c) => live && setCredit(c))
      .catch(() => live && setCredit(null));
    return () => {
      live = false;
    };
  }, [existing, billing, orderId]);
  // A manual invoice's lines are its figures; a billing's are the billing's.
  const manual = isNew || (!!existing && !existing.progressBilling);
  const [lines, setLines] = useState(
    existing
      ? existing.lines.map((l) => ({ description: l.description, detail: l.detail ?? '', amount: l.amount }))
      : isNew
        ? [{ description: '', detail: '', amount: 0 }]
        : [],
  );

  // The customer's issued sales orders, for "Bills".
  useEffect(() => {
    if (!isNew || !customer) {
      setOrders(null);
      return;
    }
    let live = true;
    api
      .get<OrderOption[]>(`/invoices/sales-orders${qs({ customerId: customer.id })}`)
      .then((rows) => live && setOrders(rows))
      .catch(() => live && setOrders([]));
    return () => {
      live = false;
    };
  }, [isNew, customer]);
  const order = orders?.find((o) => o.id === orderId) ?? null;

  function pickOrder(id: string) {
    setOrderId(id);
    const o = orders?.find((x) => x.id === id);
    if (!o) return;
    setTerms(o.termsDays);
    setForm((f) => ({ ...f, poReference: o.poNumber ?? f.poReference }));
    setLines([{ description: `Sales order ${o.number}${o.subject ? ` — ${o.subject}` : ''}`, detail: o.poNumber ? `PO ${o.poNumber}` : '', amount: o.left }]);
  }

  const gross = toCents(lines.reduce((s, l) => s + (l.amount || 0), 0));
  // Each line shows its VAT and its amount with VAT (2026-10-16, the owner's
  // call), at the rate the invoice will carry: the order's, the draft's own,
  // else the company's. Either amount may be typed; the other follows.
  const [companyVat, setCompanyVat] = useState(0.12);
  useEffect(() => {
    api
      .get<{ vatRate: number }>('/finance-settings')
      .then((s) => {
        if (typeof s.vatRate === 'number') setCompanyVat(s.vatRate);
      })
      .catch(() => {});
  }, []);
  // No EWT on an invoice (2026-12-02, the owner's call): what the customer
  // withholds is stated on the collection. A draft raised with one keeps it
  // until it is marked received.
  const ewtRate = existing ? existing.ewtRate : 0;
  const lineVatRate = existing?.vatRate ?? order?.vatRate ?? companyVat;
  const withVat = (before: number) => toCents(before + toCents(before * lineVatRate));
  const beforeVat = (incl: number) => toCents(incl / (1 + lineVatRate));
  const figures = existing
    ? manual
      ? (() => {
          const vat = toCents(gross * existing.vatRate);
          const ewt = toCents(gross * ewtRate);
          return { invoiceTotal: toCents(gross + vat), netCollectible: toCents(gross + vat - ewt) };
        })()
      : { invoiceTotal: existing.invoiceTotal, netCollectible: toCents(existing.invoiceTotal - toCents(existing.grossAmount * ewtRate)) }
    : billing
      ? {
          invoiceTotal: billing.invoiceTotal,
          netCollectible: billing.invoiceTotal,
        }
      : null;
  const overOrder = !!order && gross > order.left + 0.005;
  const valid =
    (!isNew || !!customer) && !overOrder && (!manual || (gross > 0 && lines.every((l) => !l.amount || l.description.trim())));

  async function save() {
    setBusy(true);
    setError(null);
    const header = {
      ...(form.invoiceDate && (!existing || form.invoiceDate !== existing.invoiceDate.slice(0, 10)) ? { invoiceDate: form.invoiceDate } : {}),
      counteredDate: form.counteredDate || null,
      siNumber: form.siNumber.trim() || null,
      termsDays: terms,
      ...(existing ? {} : { poReference: form.poReference || null }),
      notes: form.notes || null,
    };
    const payloadLines = lines
      .filter((l) => l.description.trim() && l.amount)
      .map((l) => ({ description: l.description, detail: l.detail || null, amount: l.amount }));
    try {
      let id: string;
      if (existing) {
        await api.put(`/invoices/${existing.id}`, manual ? { ...header, lines: payloadLines } : header);
        id = existing.id;
      } else if (billing) {
        id = (await api.post<{ id: string }>(`/invoices/from-billing/${billing.id}`, header)).id;
      } else {
        id = (
          await api.post<{ id: string }>('/invoices', {
            ...header,
            customerId: customer!.id,
            salesOrderId: orderId || null,
            lines: payloadLines,
          })
        ).id;
      }
      if (copy) {
        const form = new FormData();
        form.append('files', copy);
        try {
          await api.post(`/attachments/invoice/${id}`, form);
        } catch {
          toast('error', 'Saved, but the invoice copy could not be attached — add it on the invoice');
        }
      }
      toast('ok', existing ? 'Saved' : 'Invoice raised — issue it when it goes to the customer');
      onSaved(id);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const customerName = existing?.customer.name ?? billing?.job.customer.name ?? '';
  const project = existing?.job ?? billing?.job ?? null;

  return (
    <Modal
      title={existing ? `Modify invoice ${existing.number}` : billing ? `New invoice from ${billing.number}` : 'New invoice'}
      onClose={onClose}
      wide={manual}
      footer={
        <ModalFoot onCancel={onClose} busy={busy}>
          <button className="btn btn-primary" onClick={save} disabled={busy || !valid}>
            {existing ? (busy ? 'Saving…' : 'Save') : busy ? 'Raising…' : 'Raise invoice'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />
      {isNew ? (
        <div className="alert info">
          VAT is added at the company's rate when it is saved, EWT at the rate picked below
          {order ? <> — {(order.vatRate * 100).toFixed(0)}% VAT, the sales order's rate</> : null}. It stays a draft until
          you issue it; its terms start when the customer counters it.
        </div>
      ) : manual && existing ? (
        <div className="alert info">
          VAT is recomputed from the lines at the rate this invoice was raised with ({(existing.vatRate * 100).toFixed(0)}%), EWT at the rate picked below.
          {existing.jobOrder && <> It bills job order {existing.jobOrder.number}, which does not change.</>}
          {existing.salesOrder && <> It bills sales order {existing.salesOrder.number}, which does not change.</>}
        </div>
      ) : existing ? (
        <div className="alert info">
          The figures are {existing.progressBilling?.number ?? 'the billing'}&rsquo;s and do not change here —
          only the dates, terms, PO reference, notes and the withholding rate do.
        </div>
      ) : (
        <div className="alert info">
          Every figure is carried from the billing — the gross, the VAT and the line breakdown; only the withholding rate may be picked again. Nothing is recomputed, so an invoice raised months later still prints the tax it
          was billed under.
        </div>
      )}

      {isNew ? (
        <div className="grid grid-2">
          <Field label="Company" required>
            <CustomerPicker
              value={customer}
              allowCreate={false}
              onChange={(c) => {
                setCustomer(c);
                setOrderId('');
              }}
            />
          </Field>
          <Field
            label="Bills"
            hint={
              order
                ? `${formatMoney(order.left)} of ${formatMoney(order.net)} is left to invoice (before VAT)`
                : customer && orders && !orders.length
                  ? 'No issued sales order for this customer — a standalone invoice'
                  : undefined
            }
          >
            <select value={orderId} onChange={(e) => pickOrder(e.target.value)} disabled={!customer}>
              <option value="">Nothing else — a standalone invoice</option>
              {(orders ?? []).map((o) => (
                <option key={o.id} value={o.id} disabled={o.left <= 0}>
                  {o.number} · {formatMoney(o.left)} left{o.subject ? ` · ${o.subject}` : ''}
                </option>
              ))}
            </select>
          </Field>
        </div>
      ) : (
        <dl className="kv">
          <dt>Customer</dt>
          <dd>{customerName}</dd>
          <dt>Project</dt>
          <dd>
            {project ? (
              <>
                <span className="mono">{project.number}</span> — {project.name}
              </>
            ) : (
              <span className="faint">none</span>
            )}
          </dd>
          {figures && (
            <>
              <dt>Invoice total</dt>
              <dd className="mono">{formatMoney(figures.invoiceTotal)}</dd>
              <dt>Collectible</dt>
              <dd className="mono">{formatMoney(figures.netCollectible)}</dd>
            </>
          )}
        </dl>
      )}

      <div className="grid grid-2 fin-gap-top">
        <Field
          label="Countered date"
          hint={
            form.counteredDate
              ? terms === 0
                ? `Due ${formatDate(form.counteredDate)}`
                : `Due ${formatDate(addDays(form.counteredDate, terms))} — ${terms} days after it`
              : 'The day the customer received it. Blank: not yet — record it on the invoice later'
          }
        >
          <input type="date" value={form.counteredDate} max={todayLocal()} onChange={(e) => setForm({ ...form, counteredDate: e.target.value })} />
        </Field>
        <Field label="Payment terms" hint={terms === 0 ? 'Due when the customer counters it' : `Due ${terms} days after the customer counters it`}>
          <TermsPicker value={terms} onChange={setTerms} />
        </Field>
        <Field label="Invoice date" hint="The date on the BIR invoice. Blank: the countered date, else today">
          <input type="date" value={form.invoiceDate} max={todayLocal()} onChange={(e) => setForm({ ...form, invoiceDate: e.target.value })} />
        </Field>
        <p className="faint">
          No EWT is set on an invoice — when the customer pays less because they withheld tax, record the shortfall as EWT on the
          collection, with their BIR 2307.
        </p>
      </div>

      <div className="grid grid-2">
        <Field
          label="Invoice no."
          hint={`The BIR sales invoice number — leave it empty for a DR sale (the G-CORE invoice is countered instead)${form.poReference ? ` · Customer PO ${form.poReference} (from the order)` : ''}`}
        >
          <input value={form.siNumber} maxLength={60} onChange={(e) => setForm({ ...form, siNumber: e.target.value })} placeholder="e.g. 0012345" />
        </Field>
        {!existing && (
          <Field label="Attach invoice copy (PDF)" hint="Optional — the paper the customer receives">
            <input type="file" accept="application/pdf,image/*" onChange={(e) => setCopy(e.target.files?.[0] ?? null)} />
          </Field>
        )}
      </div>

      <dl className="kv">
        <dt>Sales personnel</dt>
        <dd>
          {credit?.salesperson?.name ?? <span className="faint">{existing ? '—' : 'Filled in on save — the person who raised the invoice request, else whoever sold it'}</span>}
        </dd>
        <dt>Team</dt>
        <dd>{credit?.team ? `${credit.team.code} — ${credit.team.name}` : <span className="faint">{existing ? '—' : 'Their team'}</span>}</dd>
      </dl>

      {manual && (
        <>
          <h4 className="fin-section-title">Lines</h4>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Detail</th>
                  <th className="right">Amount (before VAT)</th>
                  <th className="right">VAT ({(lineVatRate * 100).toFixed(0)}%)</th>
                  <th className="right">Amount incl. VAT</th>
                  <th className="fin-col-tight" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const update = (patch: Partial<typeof l>) => {
                    const next = [...lines];
                    next[i] = { ...l, ...patch };
                    setLines(next);
                  };
                  return (
                    <tr key={i}>
                      <td>
                        <input aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => update({ description: e.target.value })} />
                      </td>
                      <td>
                        <input aria-label={`Line ${i + 1} detail`} value={l.detail} onChange={(e) => update({ detail: e.target.value })} />
                      </td>
                      <td>
                        <NumberInput
                          kind="money"
                          step="0.01"
                          aria-label={`Line ${i + 1} amount`}
                          className="fin-amount-input"
                          value={l.amount}
                          onChange={(e) => update({ amount: Number(e.target.value) })}
                        />
                      </td>
                      <td className="right mono">{formatMoney(toCents((l.amount || 0) * lineVatRate))}</td>
                      <td>
                        <NumberInput
                          kind="money"
                          step="0.01"
                          aria-label={`Line ${i + 1} amount including VAT`}
                          className="fin-amount-input"
                          value={withVat(l.amount || 0)}
                          onChange={(e) => update({ amount: beforeVat(Number(e.target.value)) })}
                        />
                      </td>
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
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={2} className="right">
                    Gross · VAT · Total
                  </th>
                  <th className="right mono">{formatMoney(gross)}</th>
                  <th className="right mono">{formatMoney(toCents(gross * lineVatRate))}</th>
                  <th className="right mono">{formatMoney(withVat(gross))}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
          {overOrder && order && (
            <div className="alert error fin-gap-top fin-flush">
              Only {formatMoney(order.left)} of {order.number} is left to invoice — {formatMoney(gross)} is more than that.
            </div>
          )}
          <button className="btn btn-sm fin-gap-top-sm" onClick={() => setLines([...lines, { description: '', detail: '', amount: 0 }])}>
            + Add line
          </button>
        </>
      )}

      <Field label="Notes">
        <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </Field>
    </Modal>
  );
}

// ── One invoice ──────────────────────────────────────────────────────────────

export function InvoiceDetail() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const navigate = useNavigate();
  const { can } = useAuth();
  const [row, setRow] = useState<Invoice | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [paying, setPaying] = useState(false);
  const [certificate, setCertificate] = useState(false);
  const [editing, setEditing] = useState(false);
  const [panel, setPanel] = useState<'counter' | 'credit' | 'amend' | null>(null);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setRow(await api.get<Invoice>(`/invoices/${id}`));
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (error && !row) return <ErrorBox error={error} />;
  if (!row) return <Loading />;

  async function cancel(reason: string) {
    await api.post(`/invoices/${id}/cancel`, { reason });
    toast('ok', 'Cancelled');
    await load();
  }

  async function remove() {
    await api.del(`/invoices/${id}`);
    toast('ok', `${row?.number} deleted`);
    navigate('/g-fin/ar');
  }

  // Mirror the routes: Modify a draft; cancel anything not cancelled with no
  // money applied to it — both for whoever may edit this invoice: Edit All,
  // or Edit Own on one the viewer raised (2026-10-18, `canEdit` from the API).
  const editable = row.canEdit ?? false;
  const canModify = row.status === 'DRAFT' && editable;
  const owed = row.status === 'ISSUED' || row.status === 'PARTIALLY_PAID';
  const canCounter = (owed || row.status === 'PAID') && editable;
  const canCollect = owed && can('gfin.ar.create');
  const canCancel = row.status !== 'CANCELLED' && !row.allocations?.length && editable;
  // A draft or a cancelled invoice is deleted by whoever raised it or Edit All
  // with the delete right, or a super admin (2026-10-22) — the API's `canDelete`.
  const canDelete = (row.status === 'CANCELLED' || row.status === 'DRAFT') && !row.allocations?.length && (row.canDelete ?? false);
  const releases = row.progressBilling
    ? ` ${row.progressBilling.number} goes back to be invoiced again.`
    : row.jobOrder
      ? ` Job order ${row.jobOrder.number} can be invoiced again.`
      : '';

  return (
    <div>
      <RecordHeader
        type="Sales Invoice"
        code={row.number}
        title={row.customer.name}
        status={row.status}
        amount={formatMoney(row.netCollectible)}
        // What will actually arrive, not what the invoice prints — see the
        // header of this file.
        amountLabel="Net collectible"
        meta={
          <>
            <Link to={`/g-ops/customers/${row.customer.id}`}>{row.customer.name}</Link>
            {row.job && (
              <>
                {' · '}
                <Link to={`/g-ops/projects/${row.job.id}`} className="mono">
                  {row.job.number}
                </Link>{' '}
                {row.job.name}
              </>
            )}
            {row.progressBilling && (
              <>
                {' · from '}
                <Link to={`/g-ops/billings/${row.progressBilling.id}`} className="mono">
                  {row.progressBilling.number}
                </Link>
              </>
            )}
            {row.jobOrder && (
              <>
                {' · for job order '}
                <Link to={`/g-ops/job-orders/${row.jobOrder.id}`} className="mono">
                  {row.jobOrder.number}
                </Link>
              </>
            )}
            {row.salesOrder && (
              <>
                {' · bills sales order '}
                <Link to={`/g-ops/sales-orders/${row.salesOrder.id}`} className="mono">
                  {row.salesOrder.number}
                </Link>
              </>
            )}
          </>
        }
        actions={
          <>
            {/* One primary: until the customer has it, "Mark as received"
                (issues a draft and records the day it was received); after
                that, collecting is. G-CORE sends nothing to the customer. */}
            {(row.status === 'DRAFT' ? editable : row.awaitingCounter && canCounter) && (
              <button className="btn btn-primary" onClick={() => setPanel('counter')}>
                Mark as received
              </button>
            )}
            {canCollect && (
              <button className={`btn ${row.awaitingCounter && canCounter ? '' : 'btn-primary'}`} onClick={() => setPaying(true)}>
                Record collection
              </button>
            )}
          </>
        }
        print={`/api/invoices/${row.id}/pdf`}
        more={[
          !row.awaitingCounter &&
            !!row.counteredDate &&
            canCounter && {
              label: 'Change countered date',
              hint: 'The expected collection moves with it',
              onSelect: () => setPanel('counter'),
            },
          row.status !== 'CANCELLED' &&
            editable && {
              label: 'Change salesperson or team',
              onSelect: () => setPanel('credit'),
            },
          {
            label: 'Print without attachments',
            onSelect: () => openPdf(`/api/invoices/${row.id}/pdf?attachments=0`, () => toast('error', 'The invoice could not be printed')),
          },
          {
            label: 'Print statement of account (unsigned)',
            hint: 'The customer’s open invoices as of today and the last 90 days’ collections',
            onSelect: () => openPdf(`/api/invoices/statement/${row.customer.id}/pdf`, () => toast('error', 'The statement could not be printed')),
          },
          can('gfin.ar.create') && {
            label: 'New statement for signature',
            hint: 'Signed by the salesperson, Princess and the Finance Manager',
            to: `/g-fin/ar/statements/new${qs({ customerId: row.customer.id, customer: row.customer.name })}`,
          },
          row.ewtAmount > 0 &&
            editable && {
              label: row.ewtCertificateNo ? 'Modify BIR 2307' : 'Record BIR 2307',
              hint: 'The certificate for the EWT withheld at source',
              onSelect: () => setCertificate(true),
            },
          canCancel && {
            label: 'Cancel invoice',
            danger: true,
            confirm: {
              title: `Cancel ${row.number}?`,
              body: `${row.status === 'DRAFT' ? 'It was never issued.' : 'It stops being a receivable.'}${releases}`,
              confirmLabel: 'Cancel invoice',
              reason: 'required',
              reasonLabel: 'Why? (kept on the invoice)',
              minReason: 3,
              onConfirm: cancel,
            },
          },
          canDelete && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${row.number}?`,
              body: `${row.status === 'DRAFT' ? 'It was never issued.' : 'It is cancelled and nothing was collected on it.'} Its lines and files go with it; the audit trail keeps the record.`,
              confirmLabel: 'Delete invoice',
              onConfirm: remove,
            },
          },
        ]}
        modify={canModify ? () => setEditing(true) : row.canAmend ? () => setPanel('amend') : undefined}
        confirm={confirm}
      />

      <ErrorBox error={error} />

      {panel === 'amend' && (
        <AmendPanel
          invoice={row}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            load();
          }}
        />
      )}

      {panel === 'counter' && (
        <CounterPanel
          invoice={row}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            load();
          }}
        />
      )}
      {panel === 'credit' && (
        <CreditPanel
          invoice={row}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            load();
          }}
        />
      )}
      {row.awaitingCounter && panel !== 'counter' && (
        <div className="alert info">
          Issued and awaiting countering — its {row.termsLabel.toLowerCase()} terms start when the customer receives it, so it
          is not overdue whatever its date.
        </div>
      )}

      {row.status === 'CANCELLED' && (
        <div className="alert warn">
          Cancelled{row.voidedAt && <> on {formatDate(row.voidedAt)}</>}
          {row.voidReason && <> — {row.voidReason}</>}.
        </div>
      )}
      {row.status !== 'CANCELLED' && row.outstanding > 0 && row.daysOverdue > 0 && (
        <div className="alert warn">
          {row.daysOverdue} days past due. {formatMoney(row.outstanding)} outstanding.
        </div>
      )}

      <div className="grid grid-2">
        <div className="card">
          <h3 className="card-title">What was invoiced</h3>
          <div className="table-wrap">
            <table className="data">
              <tbody>
                {row.lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <div>{l.description}</div>
                      {l.detail && <div className="faint">{l.detail}</div>}
                    </td>
                    <td className="right mono">{formatMoney(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <dl className="kv fin-gap-top">
            <dt>Gross</dt>
            <dd className="mono">{formatMoney(row.grossAmount)}</dd>
            <dt>Add: VAT {(row.vatRate * 100).toFixed(0)}%</dt>
            <dd className="mono">{formatMoney(row.vatAmount)}</dd>
            <dt>
              <strong>Invoice total</strong>
            </dt>
            <dd className="mono">
              <strong>{formatMoney(row.invoiceTotal)}</strong>
            </dd>
            {row.ewtAmount > 0 && (
              <>
                <dt>Less: EWT withheld by the customer</dt>
                <dd className="mono">({formatMoney(row.ewtAmount)})</dd>
                <dt>
                  <strong>Net collectible</strong>
                </dt>
                <dd className="mono">
                  <strong>{formatMoney(row.netCollectible)}</strong>
                </dd>
              </>
            )}
          </dl>

          {row.ewtAmount > 0 && (
            <div className={`alert ${row.ewtCertificateNo ? 'ok' : 'warn'} fin-gap-top fin-flush`}>
              {row.ewtCertificateNo ? (
                <>
                  BIR 2307 <span className="mono">{row.ewtCertificateNo}</span> received
                  {row.ewtCertificateAt && <> on {formatDate(row.ewtCertificateAt)}</>} —{' '}
                  {formatMoney(row.ewtAmount)} is creditable.
                </>
              ) : (
                <>
                  {formatMoney(row.ewtAmount)} was withheld at source and no BIR 2307 has been
                  recorded. That is a tax credit sitting with the customer — worth chasing, but it
                  is <strong>not</strong> an unpaid balance.
                </>
              )}
            </div>
          )}
        </div>

        <div>
          <div className="card">
            <h3 className="card-title">Where it stands</h3>
            <dl className="kv">
              <dt>Invoice no.</dt>
              <dd className="mono">
                {row.siNumber ?? <span className="faint">not yet typed — Modify to add it</span>}
                {row.siNumber && !row.counteredDate && <span className="faint"> · reserved until it is countered</span>}
              </dd>
              {row.drNumber && (
                <>
                  <dt>DR no.</dt>
                  <dd className="mono">{row.drNumber}</dd>
                </>
              )}
              <dt>Dated</dt>
              <dd>{formatDate(row.invoiceDate)}</dd>
              <dt>Countered</dt>
              <dd>{row.counteredDate ? formatDate(row.counteredDate) : row.awaitingCounter ? <span className="warn">Awaiting countering</span> : '—'}</dd>
              <dt>Payment terms</dt>
              <dd>
                <span className="badge">{row.termsLabel}</span>
              </dd>
              <dt>Expected collection</dt>
              <dd>
                {row.awaitingCounter ? (
                  <span className="faint">{row.termsDays ?? 0} days after it is countered</span>
                ) : (
                  <>
                    {formatDate(row.dueDate)}
                    {row.daysOverdue > 0 && <span className="warn"> · {row.daysOverdue} days late</span>}
                  </>
                )}
              </dd>
              <dt>Sales personnel</dt>
              <dd>{row.salesperson?.name ?? <span className="faint">—</span>}</dd>
              <dt>Team</dt>
              <dd>{row.team ? `${row.team.code} — ${row.team.name}` : <span className="faint">—</span>}</dd>
              <dt>Collected</dt>
              <dd className="mono">{formatMoney(row.amountCollected)}</dd>
              <dt>Outstanding</dt>
              <dd className="mono">
                <strong>{formatMoney(row.outstanding)}</strong>
              </dd>
              {row.poReference && (
                <>
                  <dt>Their PO</dt>
                  <dd className="mono">{row.poReference}</dd>
                </>
              )}
            </dl>
          </div>

          <div className="card">
            <h3 className="card-title">Collections</h3>
            {!row.allocations?.length ? (
              <p className="muted fin-flush">Nothing collected yet.</p>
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
                            {a.payment.reference && ` · ${a.payment.reference}`}
                          </div>
                        </td>
                        <td className="right">
                          <div className="mono">{formatMoney(a.amount)}</div>
                          {!a.payment.clearedAt && (
                            <div className="faint warn" title="Not cash until it clears">
                              uncleared
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      <Attachments
        entityType="invoice"
        entityId={row.id}
        title="Invoice copy and files"
        hint="The invoice as issued, the customer's countered copy, the signed delivery receipt — printed behind the invoice"
        canEdit={can('gfin.ar.create') || editable}
      />

      {paying && (
        <RecordPaymentModal
          kind="RECEIPT"
          party={{ id: row.customer.id, name: row.customer.name }}
          target={{ kind: 'invoice', id: row.id, number: row.number, outstanding: row.outstanding, grossAmount: row.grossAmount, siNumber: row.siNumber }}
          onClose={() => setPaying(false)}
          onSaved={() => {
            setPaying(false);
            load();
          }}
        />
      )}

      {editing && (
        <InvoiceModal
          existing={row}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            load();
          }}
        />
      )}

      {certificate && (
        <CertificateModal
          invoice={row}
          onClose={() => setCertificate(false)}
          onSaved={() => {
            setCertificate(false);
            load();
          }}
        />
      )}
    </div>
  );
}

/**
 * "Mark countered" — the day the customer received the invoice, in the page
 * (never a dialog). The expected collection is that day plus the terms,
 * which may be changed here too.
 */
function CounterPanel({ invoice, onClose, onSaved }: { invoice: Invoice; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [day, setDay] = useState(invoice.counteredDate?.slice(0, 10) ?? todayLocal());
  const [terms, setTerms] = useState(invoice.termsDays ?? daysFrom(invoice.invoiceDate, invoice.dueDate));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const expected = (() => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + terms);
    return d.toISOString().slice(0, 10);
  })();
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/invoices/${invoice.id}/counter`, { counteredDate: day, termsDays: terms });
      toast('ok', invoice.status === 'DRAFT' ? `Received — now a receivable, expected ${formatDate(expected)}` : `Countered — expected ${formatDate(expected)}`);
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  return (
    <section className="card" aria-labelledby="ar-counter">
      <h3 id="ar-counter" className="card-title">
        {invoice.status === 'DRAFT' || !invoice.counteredDate ? 'Mark as received' : 'Change the countered date'}
      </h3>
      <ErrorBox error={error} />
      <div className="grid grid-2">
        <Field label="Received by the customer on">
          <input type="date" value={day} min={invoice.invoiceDate.slice(0, 10)} max={todayLocal()} onChange={(e) => setDay(e.target.value)} />
        </Field>
        <Field label="Payment terms" hint={`Expected collection: ${formatDate(expected)}`}>
          <TermsPicker value={terms} onChange={setTerms} />
        </Field>
      </div>
      <div className="card-foot">
        <button className="btn btn-sm" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-sm btn-primary" onClick={save} disabled={busy || !day}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </section>
  );
}

/**
 * Correcting an invoice that is already out (2026-11-13, the owner's call:
 * the SCORO import's invoices are editable) — in the page, like countering.
 * Every issued invoice takes its details; one the SCORO import brought
 * across also takes its invoice date, lines and VAT while no collection
 * recorded in G-CORE settles it (`amounts` from the API says which, and why
 * not). Only what was changed is sent.
 */
function AmendPanel({ invoice, onClose, onSaved }: { invoice: Invoice; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const amounts = invoice.amounts?.ok ?? false;
  const [siNumber, setSiNumber] = useState(invoice.siNumber ?? '');
  const [invoiceDate, setInvoiceDate] = useState(invoice.invoiceDate.slice(0, 10));
  const [countered, setCountered] = useState(invoice.counteredDate?.slice(0, 10) ?? '');
  const [terms, setTerms] = useState(invoice.termsDays ?? daysFrom(invoice.invoiceDate, invoice.dueDate));
  const [po, setPo] = useState(invoice.poReference ?? '');
  const [notes, setNotes] = useState(invoice.notes ?? '');
  // The EWT is the collections' to state (2026-12-02) — never changed here.
  const ewtRate = invoice.ewtRate;
  const [vatPct, setVatPct] = useState(String(Math.round(invoice.vatRate * 10000) / 100));
  const [lines, setLines] = useState(invoice.lines.map((l) => ({ description: l.description, detail: l.detail ?? '', amount: String(l.amount) })));
  const [linesTouched, setLinesTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const vatRate = Math.round((Number(vatPct) || 0) * 100) / 10000;
  const gross = toCents(lines.reduce((t, l) => t + (Number(l.amount) || 0), 0));
  const grossNow = amounts ? gross : invoice.grossAmount;
  const vat = toCents(grossNow * (amounts ? vatRate : invoice.vatRate));
  const ewt = toCents(grossNow * ewtRate);
  const collectible = toCents(grossNow + vat - ewt);

  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => {
    setLinesTouched(true);
    setLines((rows) => rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { version: invoice.updatedAt };
      if (siNumber.trim() !== (invoice.siNumber ?? '')) body.siNumber = siNumber.trim() || null;
      if (countered !== (invoice.counteredDate?.slice(0, 10) ?? '')) body.counteredDate = countered || null;
      if (terms !== invoice.termsDays) body.termsDays = terms;
      if (po.trim() !== (invoice.poReference ?? '')) body.poReference = po.trim() || null;
      if (notes.trim() !== (invoice.notes ?? '')) body.notes = notes.trim() || null;
      if (amounts) {
        if (invoiceDate !== invoice.invoiceDate.slice(0, 10)) body.invoiceDate = invoiceDate;
        if (Math.abs(vatRate - invoice.vatRate) > 0.000001) body.vatRate = vatRate;
        if (linesTouched) {
          body.lines = lines.map((l) => ({ description: l.description.trim(), detail: l.detail.trim() || null, amount: Number(l.amount) || 0 }));
        }
      }
      await api.put(`/invoices/${invoice.id}/amend`, body);
      toast('ok', 'Invoice corrected');
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="ar-amend">
      <h3 id="ar-amend" className="card-title">
        Modify invoice {invoice.siNumber ?? invoice.number}
      </h3>
      <p className="faint">
        {amounts
          ? 'Brought across from SCORO: its details and its amounts can be corrected here until a collection is recorded on it in G-CORE.'
          : `Its details can be corrected here. ${invoice.amounts?.why ?? 'Its amounts are fixed.'}`}
      </p>
      <ErrorBox error={error} />
      <div className="grid grid-2">
        <Field label="Invoice no." hint="The printed sales invoice number">
          <input value={siNumber} onChange={(e) => setSiNumber(e.target.value)} maxLength={60} />
        </Field>
        <Field label="PO reference">
          <input value={po} onChange={(e) => setPo(e.target.value)} />
        </Field>
        {amounts && (
          <Field label="Invoice date">
            <input type="date" value={invoiceDate} max={todayLocal()} onChange={(e) => setInvoiceDate(e.target.value)} />
          </Field>
        )}
        <Field label="Received by the customer on" hint={countered ? undefined : 'Empty: awaiting countering'}>
          <input type="date" value={countered} min={invoiceDate} max={todayLocal()} onChange={(e) => setCountered(e.target.value)} />
        </Field>
        <Field label="Payment terms">
          <TermsPicker value={terms} onChange={setTerms} />
        </Field>
        {amounts && (
          <Field label="VAT rate (%)">
            <NumberInput kind="percent" min={0} max={100} value={vatPct} onChange={(e) => setVatPct(e.target.value)} />
          </Field>
        )}
      </div>
      <Field label="Notes">
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      {amounts && (
        <>
          <h4 className="svc-subhead">Lines — amounts before VAT</h4>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Detail</th>
                  <th className="right">Amount before VAT</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i}>
                    <td>
                      <input aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                    </td>
                    <td>
                      <input aria-label={`Line ${i + 1} detail`} value={l.detail} onChange={(e) => setLine(i, { detail: e.target.value })} />
                    </td>
                    <td className="right">
                      <NumberInput kind="money" aria-label={`Line ${i + 1} amount`} value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} />
                    </td>
                    <td className="right">
                      {lines.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setLinesTouched(true);
                            setLines((rows) => rows.filter((_, n) => n !== i));
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card-foot">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setLinesTouched(true);
                setLines((rows) => [...rows, { description: '', detail: '', amount: '' }]);
              }}
            >
              + Add line
            </button>
          </div>
        </>
      )}

      <dl className="kv">
        <dt>Before VAT</dt>
        <dd className="mono">{formatMoney(grossNow)}</dd>
        <dt>VAT</dt>
        <dd className="mono">{formatMoney(vat)}</dd>
        <dt>Invoice total</dt>
        <dd className="mono">{formatMoney(toCents(grossNow + vat))}</dd>
        <dt>Less EWT</dt>
        <dd className="mono">{formatMoney(ewt)}</dd>
        <dt>Net collectible</dt>
        <dd className="mono">
          <strong>{formatMoney(collectible)}</strong>
          {invoice.amountCollected > 0 && <span className="faint"> · {formatMoney(invoice.amountCollected)} already collected</span>}
        </dd>
      </dl>
      <div className="card-foot">
        <button className="btn btn-sm" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-sm btn-primary" onClick={save} disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </section>
  );
}

/** Who is credited with the invoice — in the page, like countering. */
function CreditPanel({ invoice, onClose, onSaved }: { invoice: Invoice; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { people } = usePeople('gops.quotations.create');
  const teams = useTeams();
  const [salespersonId, setSalespersonId] = useState(invoice.salesperson?.id ?? '');
  const [teamId, setTeamId] = useState(invoice.team?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/invoices/${invoice.id}/credit`, { salespersonId: salespersonId || null, teamId: teamId || null });
      toast('ok', 'Saved');
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  return (
    <section className="card" aria-labelledby="ar-credit">
      <h3 id="ar-credit" className="card-title">
        Salesperson and team
      </h3>
      <ErrorBox error={error} />
      <div className="grid grid-2">
        <Field label="Sales personnel">
          <PersonSelect value={salespersonId} onChange={setSalespersonId} people={people} current={invoice.salesperson} />
        </Field>
        <Field label="Team">
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">— none —</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} — {t.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="card-foot">
        <button className="btn btn-sm" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-sm btn-primary" onClick={save} disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </section>
  );
}

function CertificateModal({
  invoice,
  onClose,
  onSaved,
}: {
  invoice: Invoice;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({
    ewtCertificateNo: invoice.ewtCertificateNo ?? '',
    ewtCertificateAt: invoice.ewtCertificateAt?.slice(0, 10) ?? todayLocal(),
  });

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/invoices/${invoice.id}/certificate`, {
        ewtCertificateNo: form.ewtCertificateNo || null,
        ewtCertificateAt: form.ewtCertificateNo ? form.ewtCertificateAt : null,
      });
      toast('ok', 'Certificate recorded');
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={
        invoice.ewtCertificateNo
          ? `Modify BIR 2307 ${invoice.ewtCertificateNo}`
          : `Record BIR 2307 for ${invoice.number}`
      }
      onClose={onClose}
      footer={
        <ModalFoot onCancel={onClose} busy={busy}>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />
      <p className="muted">
        {formatMoney(invoice.ewtAmount)} was withheld on this invoice. The certificate is what
        makes it creditable against Gruntech's own tax — without it the money is simply gone.
      </p>
      <Field label="Certificate number">
        <input
          value={form.ewtCertificateNo}
          onChange={(e) => setForm({ ...form, ewtCertificateNo: e.target.value })}
          placeholder="As printed on the form"
        />
      </Field>
      <Field label="Received on">
        <input
          type="date"
          value={form.ewtCertificateAt}
          onChange={(e) => setForm({ ...form, ewtCertificateAt: e.target.value })}
        />
      </Field>
    </Modal>
  );
}

// ── Recording money ──────────────────────────────────────────────────────────

/**
 * What a payment settles.
 *
 * `advance` is the release of a cash advance (money out, all of it in one
 * voucher); `advance_refund` is unspent advance money coming back (money in —
 * but never a customer collection). `budget_request` and
 * `budget_request_refund` are the same two movements on project cash.
 */
export interface PayTarget {
  kind: 'invoice' | 'bill' | 'claim' | 'advance' | 'advance_refund' | 'budget_request' | 'budget_request_refund';
  id: string;
  number: string;
  outstanding: number;
  /** On an invoice: its amount before VAT (the EWT's percentage is of it) and its printed SI no. */
  grossAmount?: number;
  siNumber?: string | null;
}

/** Cash handed to a person, all of it in one voucher. */
const RELEASE_KINDS: PayTarget['kind'][] = ['advance', 'budget_request'];
/** Unspent cash coming back from a person — money in, never a collection. */
const REFUND_KINDS: PayTarget['kind'][] = ['advance_refund', 'budget_request_refund'];
/** The counterparty is a person, not a customer or a supplier. */
const PERSON_KINDS: PayTarget['kind'][] = ['claim', ...RELEASE_KINDS, ...REFUND_KINDS];

/** Who the counterparty is, by what is being settled. */
function partyFields(kind: PayTarget['kind'], partyId: string | undefined) {
  return {
    customerId: kind === 'invoice' ? partyId ?? null : null,
    supplierId: kind === 'bill' ? partyId ?? null : null,
    // A person: a reimbursement, cash handed over, or unspent cash back.
    payeeUserId: PERSON_KINDS.includes(kind) ? partyId ?? null : null,
  };
}

/**
 * One payment, allocated across the documents it settles.
 *
 * Opened against one document but able to take on others, because a customer
 * paying three billings with one cheque is the normal case, not the exception.
 */
/**
 * The EWT a customer withheld on one invoice of a collection, as a VALUE and
 * as a PERCENTAGE of the invoice's amount before VAT (2026-12-02, the owner's
 * call) — either may be typed. "Rest is EWT" takes what is still owed after
 * the amount received as the EWT. Blank says nothing (none withheld).
 */
function EwtCell({
  target,
  applying,
  value,
  onChange,
}: {
  target: PayTarget;
  applying: number;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
}) {
  const gross = target.grossAmount ?? 0;
  const amount = value === undefined || value === '' ? null : Number(value);
  const pct = amount != null && gross > 0 ? Math.round((amount / gross) * 10000) / 100 : null;
  const rest = toCents(target.outstanding - applying);
  return (
    <div className="fin-ewt-cell">
      <NumberInput
        kind="money"
        min={0}
        aria-label={`EWT withheld on ${target.number}`}
        className="fin-amount-input"
        placeholder="none"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      />
      {gross > 0 && (
        <NumberInput
          kind="percent"
          min={0}
          max={15}
          aria-label={`EWT on ${target.number} as a percentage`}
          className="fin-amount-input"
          placeholder="%"
          value={pct == null ? '' : String(pct)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : String(toCents((Number(e.target.value) / 100) * gross)))}
        />
      )}
      {applying > 0 && rest > 0.005 && (
        <button type="button" className="btn btn-sm" onClick={() => onChange(String(rest))} title="The rest still owed is tax the customer withheld">
          Rest is EWT ({formatMoney(rest)})
        </button>
      )}
    </div>
  );
}

export function RecordPaymentModal({
  kind,
  party: givenParty,
  target,
  onClose,
  onSaved,
}: {
  kind: 'RECEIPT' | 'DISBURSEMENT';
  party?: { id: string; name: string };
  /** The document it was opened on; none — "+ Record collection" — asks the customer first. */
  target?: PayTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [others, setOthers] = useState<PayTarget[]>([]);
  const [picked, setPicked] = useState<CustomerRef | null>(null);
  const party = givenParty ?? (picked ? { id: picked.id, name: picked.name } : undefined);
  const targetKind: PayTarget['kind'] = target?.kind ?? 'invoice';
  const person = PERSON_KINDS.includes(targetKind);
  // A collection is typed at what was ACTUALLY received (2026-12-02, the
  // owner's call: "amount collected should be actual") — never pre-filled
  // with what the invoice says is owed. Everything else starts at what is owed.
  const startsBlank = kind === 'RECEIPT' && targetKind === 'invoice';
  const [allocations, setAllocations] = useState<Record<string, number>>(target && !startsBlank ? { [target.id]: target.outstanding } : {});
  const release = RELEASE_KINDS.includes(targetKind);
  const refund = REFUND_KINDS.includes(targetKind);
  const collection = kind === 'RECEIPT' && targetKind === 'invoice';
  const cashWord = targetKind.startsWith('budget_request') ? 'budget request' : 'advance';
  const [form, setForm] = useState({
    // Releases and refunds are usually cash across a desk; everything else a transfer.
    method: release || refund ? 'CASH' : 'BANK_TRANSFER',
    paymentDate: todayLocal(),
    reference: '',
    bank: '',
    notes: '',
  });

  const partyId = party?.id;
  useEffect(() => {
    // With no document to start from, nothing is listed until the customer is named.
    if (!target && !partyId) {
      setOthers([]);
      return;
    }
    api
      .get<{ id: string; number: string; outstanding: number; grossAmount?: number; siNumber?: string | null }[]>(`/payments/open/${targetKind}${partyId ? `?partyId=${partyId}` : ''}`)
      .then((rows) =>
        setOthers(
          rows
            .filter((r) => r.id !== target?.id)
            .map((r) => ({ kind: targetKind, id: r.id, number: r.number, outstanding: r.outstanding, grossAmount: r.grossAmount, siNumber: r.siNumber })),
        ),
      )
      .catch(() => {});
  }, [targetKind, target, partyId]);

  const rows = target ? [target, ...others] : others;
  // A collection may carry lines typed by hand (2026-10-16, the owner's call):
  // money received on account, against no invoice on file yet.
  const [manual, setManual] = useState<{ reference: string; amount: number }[]>([]);
  // The EWT the customer withheld on this collection, per invoice (2026-10-20):
  // blank says nothing; typed, it becomes the invoice's EWT and what is owed
  // moves with it — the server checks the amount against that.
  const [ewt, setEwt] = useState<Record<string, string>>({});
  const manualTotal = manual.reduce((s, l) => s + (l.amount || 0), 0);
  const manualIncomplete = manual.some((l) => (l.amount > 0) !== !!l.reference.trim());
  const total = Object.values(allocations).reduce((s, v) => s + (v || 0), 0) + manualTotal;
  const overApplied = rows.some((t) => ewt[t.id] === undefined && (allocations[t.id] ?? 0) > t.outstanding + 0.005);
  // An advance or a budget request goes out in one voucher: all of it, or none of it.
  const partialRelease =
    release &&
    rows.some((t) => {
      const v = allocations[t.id] ?? 0;
      return v > 0 && Math.abs(v - t.outstanding) > 0.005;
    });

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post('/payments', {
        kind,
        method: form.method,
        paymentDate: form.paymentDate,
        ...partyFields(targetKind, party?.id),
        reference: form.reference || null,
        bank: form.bank || null,
        notes: form.notes || null,
        allocations: Object.entries(allocations)
          .filter(([, amount]) => amount > 0)
          .map(([id, amount]) => ({
            kind: targetKind,
            id,
            amount,
            ...(collection && ewt[id] !== undefined && ewt[id] !== '' ? { ewtWithheld: Number(ewt[id]) } : {}),
          })),
        lines: manual.filter((l) => l.amount > 0 && l.reference.trim()).map((l) => ({ reference: l.reference.trim(), amount: l.amount })),
      }).then((p) => {
        toast(
          'ok',
          release
            ? 'Released — the liquidation clock has started'
            : refund
              ? 'Refund recorded'
              : kind === 'RECEIPT'
                ? `Collection recorded${(p as { orNumber?: string | null }).orNumber ? ` — OR ${(p as { orNumber?: string }).orNumber}` : ''}`
                : 'Payment recorded',
        );
      });
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const title = release
    ? `Release a ${cashWord === 'advance' ? 'cash advance' : 'budget request'}`
    : refund
      ? 'Record unspent cash returned'
      : kind === 'RECEIPT'
        ? 'Record a collection'
        : 'Record a payment';

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <ModalFoot onCancel={onClose} busy={busy}>
          <button
            className="btn btn-primary"
            onClick={save}
            disabled={busy || total <= 0 || overApplied || partialRelease || manualIncomplete}
          >
            {busy ? 'Recording…' : `Record ${formatMoney(total)}`}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />

      {givenParty ? (
        <p className="muted">
          {kind === 'RECEIPT' ? 'From' : 'To'} <strong>{givenParty.name}</strong>
        </p>
      ) : !target ? (
        <Field label="Company" required>
          <CustomerPicker
            value={picked}
            allowCreate={false}
            onChange={(c) => {
              setPicked(c);
              setAllocations({});
            }}
          />
        </Field>
      ) : null}
      {collection && (
        <div className="alert info">An official receipt number is issued when it is saved — G-CORE numbers it.</div>
      )}
      {release && (
        <div className="alert info">
          {cashWord === 'advance' ? 'An advance' : 'A budget request'} is released in one voucher, for the whole amount. The
          person then has a set number of days from this payment date to file the receipts as a
          liquidation.
        </div>
      )}
      {refund && (
        <div className="alert info">
          Unspent {cashWord} money coming back. It is cash in, but it is not a collection — it never
          counts towards what customers have paid.
        </div>
      )}

      <div className="grid grid-2">
        <Field label="Date">
          <input
            type="date"
            value={form.paymentDate}
            onChange={(e) => setForm({ ...form, paymentDate: e.target.value })}
          />
        </Field>
        <Field label="Method">
          <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
            <option value="BANK_TRANSFER">Bank transfer</option>
            <option value="CHECK">Cheque</option>
            <option value="CASH">Cash</option>
            <option value="ONLINE">Online</option>
            <option value="CREDIT_CARD">Credit card</option>
            <option value="OFFSET">Offset</option>
            {/* A cash advance repaid out of the person's pay (2026-10-15). */}
            {targetKind === 'advance_refund' && <option value="SALARY_DEDUCTION">Salary deduction</option>}
          </select>
        </Field>
      </div>

      <div className="grid grid-2">
        <Field label={collection ? 'Cheque no. / reference' : 'Reference'} hint="Cheque number, transfer reference or voucher number">
          <input
            value={form.reference}
            onChange={(e) => setForm({ ...form, reference: e.target.value })}
          />
        </Field>
        <Field label="Bank">
          <input value={form.bank} onChange={(e) => setForm({ ...form, bank: e.target.value })} />
        </Field>
      </div>

      {form.method === 'CHECK' && (
        <div className="alert warn">
          A cheque is recorded now but stays uncleared until you say it has cleared. Cash flow
          counts cleared money only — a position that counts promises is the one that bounces.
        </div>
      )}

      <h4 className="fin-section-title">What it settles</h4>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Document</th>
              <th className="right">Outstanding</th>
              {collection && <th className="right">EWT withheld (value · %)</th>}
              <th className="right">{collection ? 'Amount received' : 'Applying'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <td className="mono">
                  {t.number}
                  {t.siNumber && <div className="faint">SI {t.siNumber}</div>}
                </td>
                <td className="right mono">{formatMoney(t.outstanding)}</td>
                {collection && (
                  <td className="right">
                    <EwtCell
                      target={t}
                      applying={allocations[t.id] ?? 0}
                      value={ewt[t.id]}
                      onChange={(v) =>
                        setEwt((w) => {
                          const next = { ...w };
                          if (v === undefined) delete next[t.id];
                          else next[t.id] = v;
                          return next;
                        })
                      }
                    />
                  </td>
                )}
                <td className="right">
                  <NumberInput
                    kind="money"
                    step="0.01"
                    // An advance is all-or-nothing, so its only non-zero value is the whole of it.
                    min={0}
                    max={t.outstanding}
                    aria-label={`Amount applied to ${t.number}`}
                    className="fin-amount-input"
                    value={allocations[t.id] ?? ''}
                    onChange={(e) =>
                      setAllocations({ ...allocations, [t.id]: Number(e.target.value) })
                    }
                  />
                </td>
              </tr>
            ))}
            {manual.map((l, i) => (
              <tr key={`manual-${i}`}>
                <td>
                  <input
                    aria-label={`Line ${i + 1} reference`}
                    value={l.reference}
                    placeholder="SI no. or what it is for"
                    onChange={(e) => setManual(manual.map((m, j) => (j === i ? { ...m, reference: e.target.value } : m)))}
                  />
                </td>
                <td className="right faint">
                  On account{' '}
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    title="Remove"
                    aria-label={`Remove line ${i + 1}`}
                    onClick={() => setManual(manual.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                </td>
                {collection && <td />}
                <td className="right">
                  <NumberInput
                    kind="money"
                    min={0}
                    aria-label={`Line ${i + 1} amount`}
                    className="fin-amount-input"
                    value={l.amount || ''}
                    onChange={(e) => setManual(manual.map((m, j) => (j === i ? { ...m, amount: Number(e.target.value) } : m)))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={collection ? 3 : 2} className="right">
                Total
              </th>
              <th className="right mono">{formatMoney(total)}</th>
            </tr>
          </tfoot>
        </table>
      </div>
      {collection && party && (
        <button type="button" className="btn btn-sm fin-gap-top-sm" onClick={() => setManual([...manual, { reference: '', amount: 0 }])}>
          + Add line
        </button>
      )}
      {collection && (
        <p className="faint fin-gap-top">
          Type what was actually received. When the customer paid less because they withheld tax (₱980 of a ₱1,000 invoice), put
          the difference as EWT — “Rest is EWT” does it — and the invoice is settled, its EWT waiting on Accounts Receivable until
          their BIR 2307 is scanned onto this collection. Attach the OR/CR and the cheque or deposit slip on the collection’s page.
        </p>
      )}
      {manual.length > 0 && (
        <p className="faint fin-gap-top">
          A line added by hand is received on account — it settles no invoice yet, and is applied to one from the payment once the invoice is on file.
        </p>
      )}

      {overApplied && (
        <div className="alert error fin-gap-top fin-flush">
          One of these is being over-applied. A document cannot be paid more than it still owes.
        </div>
      )}
      {partialRelease && (
        <div className="alert error fin-gap-top fin-flush">
          {cashWord === 'advance' ? 'An advance' : 'A budget request'} is released in one voucher — release the whole amount
          or leave it at zero.
        </div>
      )}
      {!target && !party ? (
        <p className="faint fin-gap-top">Name the company to list its open invoices.</p>
      ) : rows.length === 0 && !manual.length ? (
        <p className="faint fin-gap-top">Nothing is open for this customer{collection ? ' — add a line by hand to record it on account' : ''}.</p>
      ) : rows.length === 1 && target ? (
        <p className="faint fin-gap-top">
          Nothing else is open for this {kind === 'RECEIPT' && !person ? 'customer' : person ? 'person' : 'payee'}.
        </p>
      ) : null}
    </Modal>
  );
}

// ── The payments register ────────────────────────────────────────────────────

interface Allocation {
  /** The EWT the customer withheld on this collection, where it was typed (2026-10-20). */
  ewtWithheld?: number | null;
  id: string;
  amount: number;
  invoice: { id: string; number: string } | null;
  bill: { id: string; number: string } | null;
  claim: { id: string; number: string } | null;
  advance: { id: string; number: string } | null;
  budgetRequest: { id: string; number: string } | null;
  /** A commission's payout (2026-10-16). */
  commission?: { id: string; number: string } | null;
}

interface PaymentRow {
  id: string;
  number: string;
  /** Lines typed by hand: received on account, settling no invoice yet. */
  lines?: { id: string; reference: string; amount: number }[];
  /** The official receipt a collection was given (G-CORE's numbering). */
  orNumber: string | null;
  importedFrom?: string | null;
  /** Read off the invoices it settled. */
  salespeople: { id: string; name: string }[];
  teams: { id: string; code: string; name: string }[];
  kind: string;
  method: string;
  paymentDate: string;
  amount: number;
  reference: string | null;
  bank: string | null;
  clearedAt: string | null;
  notes?: string | null;
  customer: { id: string; name: string } | null;
  supplier: { id: string; name: string } | null;
  payeeUser: { id: string; name: string } | null;
  recordedBy: { id: string; name: string };
  allocations: Allocation[];
  /**
   * The EWT the customer withheld on this collection and whether its BIR 2307
   * is in (2026-11-13): UNCOLLECTED until the scanned certificate is recorded,
   * PAID after; null where nothing was withheld.
   */
  ewt?: { amount: number; status: 'UNCOLLECTED' | 'PAID' | null };
  ewtCertificateNo?: string | null;
  /** A company-card charge (2026-11-21): the card's last four digits, its statement month, and when it was ticked off. */
  cardLast4?: string | null;
  statementMonth?: string | null;
  statementMatchedAt?: string | null;
  ewtCertificateAt?: string | null;
  ewtCertificateRecordedAt?: string | null;
  ewtCertificateBy?: { id: string; name: string } | null;
  canRecordEwt?: boolean;
  canClearEwt?: boolean;
  /** Whoever may correct it (2026-12-11): money in by A/R's Edit All, money out by A/P's. */
  canModify?: boolean;
}

/** The one pill for a collection's EWT. */
function EwtBadge({ status }: { status: 'UNCOLLECTED' | 'PAID' | null | undefined }) {
  if (!status) return <span className="faint">—</span>;
  return <StatusBadge status={status} extra={{ UNCOLLECTED: 'warn', PAID: 'ok' }} label={status === 'PAID' ? 'Paid' : 'Uncollected'} />;
}

/** Where one allocation's document lives, and what to call it. */
function allocationTarget(a: Allocation, paymentKind: string): { to: string; number: string; what: string } | null {
  if (a.invoice) return { to: `/g-fin/ar/${a.invoice.id}`, number: a.invoice.number, what: 'Invoice' };
  if (a.bill) return { to: `/g-fin/ap/${a.bill.id}`, number: a.bill.number, what: 'Supplier bill' };
  if (a.claim) return { to: `/g-fin/expenses/${a.claim.id}`, number: a.claim.number, what: 'Expense claim' };
  if (a.advance) {
    return {
      to: `/g-fin/cash-advances/${a.advance.id}`,
      number: a.advance.number,
      what: paymentKind === 'RECEIPT' ? 'Advance refund' : 'Advance release',
    };
  }
  if (a.budgetRequest) {
    return {
      to: `/g-ops/budget-requests/${a.budgetRequest.id}`,
      number: a.budgetRequest.number,
      what: paymentKind === 'RECEIPT' ? 'Budget request refund' : 'Budget request release',
    };
  }
  if (a.commission) return { to: `/g-fin/commissions/${a.commission.id}`, number: a.commission.number, what: 'Commission payout' };
  return null;
}

function AllocationLinks({ row }: { row: PaymentRow }) {
  return (
    <span className="fin-links">
      {row.allocations.map((a) => {
        const t = allocationTarget(a, row.kind);
        return t ? (
          <CellLink key={a.id} to={t.to} className="mono">
            {t.number}
          </CellLink>
        ) : null;
      })}
    </span>
  );
}

const partyName = (r: PaymentRow) => r.customer?.name ?? r.supplier?.name ?? r.payeeUser?.name ?? '—';

interface PaymentsSummary {
  collected: number;
  collections: number;
  uncleared: number;
  unclearedCount: number;
  paidOut: number;
  disbursements: number;
  cheques: number;
  chequesCleared: number;
  chequesClearedPct: number | null;
  teams: TeamShare[];
  history?: { count: number; amount: number };
  repaid: number;
  repayments: number;
  /** Every payment in the list not cleared yet, either way. */
  unclearedAll: number;
  /** EWT withheld on collections whose certificate is not in yet; SCORO's apart. */
  ewtUncollected?: { amount: number; count: number; historyAmount: number; historyCount: number };
}

/**
 * The payments register, laid out on the owner's Payment & Collection
 * sample: SI No., company, amount paid, date of collection, cheque no., OR
 * number, sales personnel and team, cleared.
 */
/**
 * One register over the payments table, two screens (2026-10-20, the owner's
 * call: "the collection is intended for monitoring accounts receivable only").
 * Collections lists money in FROM CUSTOMERS; Money out › Payments &
 * Repayments lists money out and money a person pays back — a cash advance's
 * repayment, a salary or commission deduction, unspent budget returned. The
 * register is a preset (`initialFilters`), so each menu entry keeps its path.
 */
/** The last eighteen months, newest first — the card statement filter's choices. */
function statementMonths(): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i < 18; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function Payments({ register = 'collections' }: { register?: 'collections' | 'other' }) {
  const collections = register === 'collections';
  const base = collections ? '/g-fin/payments' : '/g-fin/payments-out';
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { can } = useAuth();
  const toast = useToast();
  const [recording, setRecording] = useState(false);
  const [reload, setReload] = useState(0);
  const { people } = usePeople('gops.quotations.create');
  const teams = useTeams();

  // A payment has a page of its own; links written before it (a notification,
  // a bookmark) said `?payment=<id>` and still land there.
  const legacyId = params.get('payment');
  if (legacyId) return <Navigate to={paymentLink(legacyId)} replace />;

  const columns: Column<PaymentRow>[] = [
    {
      key: 'number',
      label: 'Number',
      sortKey: 'number',
      width: '170px',
      render: (r) => <span className="mono">{r.number}</span>,
    },
    {
      key: 'allocations',
      label: collections ? 'SI No. / settles' : 'Settles',
      render: (r) => <AllocationLinks row={r} />,
    },
    {
      key: 'party',
      label: collections ? 'Company' : 'Paid to / by',
      render: (r) => (
        <div>
          <div>{partyName(r)}</div>
          <div className="faint">{r.kind === 'RECEIPT' ? (collections ? null : 'paid back') : 'money out'}</div>
        </div>
      ),
    },
    {
      key: 'amount',
      label: 'Amount paid',
      sortKey: 'amount',
      align: 'right',
      render: (r) => <span className={`mono ${r.kind === 'RECEIPT' ? '' : 'faint'}`}>{formatMoney(r.amount)}</span>,
    },
    {
      key: 'paymentDate',
      label: collections ? 'Date of collection' : 'Date',
      sortKey: 'paymentDate',
      render: (r) => formatDate(r.paymentDate),
    },
    {
      key: 'reference',
      label: 'Cheque no. / ref.',
      render: (r) => (
        <div>
          <div className="mono">{r.reference ?? '—'}</div>
          <div className="faint">{humanise(r.method)}</div>
        </div>
      ),
    },
    {
      key: 'orNumber',
      label: 'OR No.',
      width: '160px',
      render: (r) =>
        r.orNumber ? (
          <span className="mono">{r.orNumber}</span>
        ) : r.importedFrom ? (
          <span className="faint">SCORO history</span>
        ) : (
          <span className="faint">—</span>
        ),
    },
    {
      key: 'salesperson',
      label: 'Sales personnel',
      render: (r) => (r.salespeople.length ? r.salespeople.map((p) => p.name).join(', ') : <span className="faint">—</span>),
    },
    {
      key: 'team',
      label: 'Team',
      render: (r) => (r.teams.length ? r.teams.map((t) => t.code).join(', ') : <span className="faint">—</span>),
    },
    {
      key: 'cleared',
      label: 'Cleared',
      // Marking a payment cleared is done on its page (the row opens it),
      // where it asks first: it cannot be undone.
      render: (r) =>
        r.clearedAt ? (
          <span className="faint">{formatDate(r.clearedAt)}</span>
        ) : (
          <StatusBadge status="UNCLEARED" extra={{ UNCLEARED: 'warn' }} label="uncleared" />
        ),
    },
    {
      key: 'ewt',
      label: 'EWT',
      align: 'right',
      render: (r) => (r.ewt?.status ? <span className="mono">{formatMoney(r.ewt.amount)}</span> : <span className="faint">—</span>),
    },
    {
      key: 'ewtStatus',
      label: 'EWT status',
      render: (r) => <EwtBadge status={r.ewt?.status} />,
    },
    {
      key: 'card',
      label: 'Card statement',
      render: (r) =>
        r.method === 'CREDIT_CARD' ? (
          <div>
            <div className="mono">
              {r.cardLast4 ? `•••• ${r.cardLast4}` : 'Card'}
              {r.statementMonth ? ` · ${r.statementMonth}` : ''}
            </div>
            {r.statementMatchedAt ? (
              <div className="faint">ticked off {formatDate(r.statementMatchedAt)}</div>
            ) : (
              <StatusBadge status="UNMATCHED" extra={{ UNMATCHED: 'warn' }} label="not yet on the statement" />
            )}
          </div>
        ) : (
          <span className="faint">—</span>
        ),
    },
    {
      key: 'kind',
      label: 'Direction',
      optional: collections,
      render: (r) => (
        <StatusBadge status={r.kind} extra={{ RECEIPT: 'ok', DISBURSEMENT: '' }} label={r.kind === 'RECEIPT' ? 'money in' : 'money out'} />
      ),
    },
  ];

  const allFilters: FilterDef[] = [
    {
      key: 'kind',
      label: 'Direction',
      options: [
        { value: 'RECEIPT', label: 'Money in' },
        { value: 'DISBURSEMENT', label: 'Money out' },
      ],
    },
    { key: 'uncleared', label: 'Cleared', options: [{ value: 'true', label: 'Uncleared only' }] },
    {
      key: 'ewt',
      label: 'EWT status',
      options: [
        { value: 'uncollected', label: 'Uncollected — certificate not in yet' },
        { value: 'paid', label: 'Paid — certificate on file' },
        { value: 'none', label: 'No EWT withheld' },
      ],
    },
    {
      key: 'method',
      label: 'Method',
      options: [
        { value: 'BANK_TRANSFER', label: 'Bank transfer' },
        { value: 'CHECK', label: 'Cheque' },
        { value: 'CASH', label: 'Cash' },
        { value: 'ONLINE', label: 'Online' },
        { value: 'CREDIT_CARD', label: 'Credit card' },
        { value: 'OFFSET', label: 'Offset' },
        ...(collections
          ? []
          : [
              { value: 'SALARY_DEDUCTION', label: 'Salary deduction' },
              { value: 'COMMISSION_DEDUCTION', label: 'Commission deduction' },
            ]),
      ],
    },
    {
      key: 'salespersonId',
      label: 'Sales personnel',
      options: [{ value: 'none', label: 'Nobody named' }, ...people.map((p) => ({ value: p.id, label: p.name }))],
    },
    {
      key: 'teamId',
      label: 'Team',
      options: [...teams.map((t) => ({ value: t.id, label: `${t.code} — ${t.name}` })), { value: 'none', label: 'No team' }],
    },
    {
      key: 'customerId',
      label: 'Customer',
      type: 'lookup',
      placeholder: 'Type a customer name or code…',
      search: async (term: string) =>
        (await api.get<{ id: string; code: string; name: string }[]>(`/customers/lookup${qs({ q: term })}`)).map((c) => ({
          value: c.id,
          label: `${c.name} · ${c.code}`,
        })),
      describe: async (id: string) => {
        const c = await api.get<{ name: string; code: string }>(`/customers/${id}`);
        return `${c.name} · ${c.code}`;
      },
    },
    { key: 'from', toKey: 'to', label: collections ? 'Date of collection' : 'Date', type: 'dateRange' },
    // The company card's monthly statement (2026-11-21): a month's charges, ticked off or not.
    { key: 'statement', label: 'Card statement month', options: statementMonths().map((m) => ({ value: m, label: m })) },
    {
      key: 'matched',
      label: 'On the card statement',
      options: [
        { value: 'no', label: 'Not yet ticked off' },
        { value: 'yes', label: 'Ticked off' },
      ],
    },
  ];
  // Collections are money in from customers: no direction to pick. The other
  // register has no salesperson, team or customer to narrow by; only it holds card charges.
  const filters = allFilters.filter((d) =>
    collections ? !['kind', 'statement', 'matched'].includes(d.key) : !['salespersonId', 'teamId', 'customerId', 'ewt'].includes(d.key),
  );

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">{collections ? 'Collections' : 'Payments & Repayments'}</h1>

      <DataList<PaymentRow>
        printButton
        exportable={false}
        key={register}
        listKey={collections ? 'payments' : 'payments-out'}
        endpoint="/payments"
        printPath="/api/payments/pdf"
        reportPath={collections ? '/g-fin/reports?kind=collections' : '/g-fin/reports?kind=payments'}
        columns={columns.filter((c) => (collections ? c.key !== 'card' : !['orNumber', 'salesperson', 'team', 'ewt', 'ewtStatus'].includes(c.key)))}
        rowKey={(r) => r.id}
        reloadToken={reload}
        searchPlaceholder={collections ? 'Search number, OR no., SI no., cheque, customer…' : 'Search number, reference, payee, document…'}
        emptyTitle={collections ? 'No collections recorded yet' : 'No payments or repayments recorded yet'}
        emptyHint="An uncleared cheque is recorded but counts as cash only once it clears."
        onRowClick={(r) => navigate(paymentLink(r.id))}
        selectable
        initialFilters={{ register }}
        filters={filters}
        bulkActions={
          !collections && (can('gfin.ap.create') || can('gfin.ap.edit_all'))
            ? (ctx) => {
                const cards = ctx.rows.filter((r) => r.method === 'CREDIT_CARD');
                if (!cards.length) return null;
                const tick = async (matched: boolean) => {
                  try {
                    const res = await api.post<{ changed: number }>('/payments/statement-match', { ids: cards.map((r) => r.id), matched });
                    toast('ok', `${res.changed} card charge${res.changed === 1 ? '' : 's'} ${matched ? 'ticked off' : 'taken off'} the statement`);
                    ctx.clear();
                    ctx.reload();
                  } catch (err) {
                    toast('error', err instanceof Error ? err.message : 'Could not change the statement ticks');
                  }
                };
                return (
                  <>
                    <button type="button" className="btn btn-sm" onClick={() => void tick(true)}>
                      Tick off the card statement ({cards.length})
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void tick(false)}>
                      Take off the statement
                    </button>
                  </>
                );
              }
            : undefined
        }
        summary={(raw) => {
          const sum = raw as unknown as PaymentsSummary | undefined;
          if (!sum) return null;
          if (!collections) {
            return (
              <>
                <Stat
                  label="Money out"
                  value={formatMoney(sum.paidOut)}
                  figure
                  sub={`${sum.disbursements} payment${sum.disbursements === 1 ? '' : 's'}`}
                  to={`${base}?kind=DISBURSEMENT`}
                />
                <Stat
                  label="Repayments received"
                  value={formatMoney(sum.repaid)}
                  figure
                  accent="ok"
                  sub={`${sum.repayments} paid back — cash advances and unspent budget, never a collection`}
                  to={`${base}?kind=RECEIPT`}
                />
                <Stat
                  label="Uncleared"
                  value={formatMoney(sum.unclearedAll)}
                  figure
                  accent={sum.unclearedAll > 0 ? 'warn' : undefined}
                  sub="not cash until the bank clears it"
                  to={`${base}?uncleared=true`}
                />
              </>
            );
          }
          return (
            <>
              <Stat
                label="Total collections"
                value={formatMoney(sum.collected)}
                figure
                accent="ok"
                sub={[
                  `${sum.collections} collection${sum.collections === 1 ? '' : 's'}`,
                  noTeamNote(sum.teams),
                  sum.history?.count ? `${sum.history.count} from SCORO kept as history, not counted` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
              <Stat
                label="Uncleared cheques"
                value={formatMoney(sum.uncleared)}
                figure
                accent={sum.uncleared > 0 ? 'warn' : undefined}
                sub={`${sum.unclearedCount} not cash until the bank clears ${sum.unclearedCount === 1 ? 'it' : 'them'}`}
                to="/g-fin/payments?uncleared=true"
              />
              <Stat
                label="Cleared cheques"
                value={sum.chequesClearedPct === null ? '—' : `${sum.chequesClearedPct.toFixed(1)}%`}
                sub={sum.cheques ? `${sum.chequesCleared} of ${sum.cheques} cheque${sum.cheques === 1 ? '' : 's'}, by value` : 'no cheques received'}
                to="/g-fin/payments?method=CHECK"
              />
              {sum.ewtUncollected && (
                <Stat
                  label="EWT uncollected"
                  value={formatMoney(sum.ewtUncollected.amount)}
                  figure
                  accent={sum.ewtUncollected.amount > 0 ? 'warn' : undefined}
                  sub={[
                    `${sum.ewtUncollected.count} collection${sum.ewtUncollected.count === 1 ? '' : 's'} awaiting the certificate`,
                    sum.ewtUncollected.historyCount ? `${sum.ewtUncollected.historyCount} from SCORO not counted` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  to="/g-fin/payments?ewt=uncollected"
                />
              )}
              {teamCards(sum.teams, formatMoney, 'collection')}
            </>
          );
        }}
        actions={
          collections && can('gfin.ar.create') ? (
            <button className="btn btn-primary btn-sm" onClick={() => setRecording(true)}>
              + Record collection
            </button>
          ) : null
        }
      />
      {recording && (
        <RecordPaymentModal
          kind="RECEIPT"
          onClose={() => setRecording(false)}
          onSaved={() => {
            setRecording(false);
            setReload((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

/**
 * One payment: `/g-fin/payments/:id` — where a notification, a report row or
 * an invoice's collection list points. Every record has a page (rule 19); this
 * one used to open as a modal over the list.
 *
 * A payment is not modified: what it settled is the record. It is cleared once
 * the bank says so, or — by whoever may delete receivables or payables —
 * deleted, which the API answers by re-deriving every document it settled.
 */
export function PaymentDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  const confirm = useConfirm();
  const [row, setRow] = useState<PaymentRow | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [modifying, setModifying] = useState(false);

  const load = useCallback(async () => {
    try {
      setRow(await api.get<PaymentRow>(`/payments/${id}`));
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (error && !row) return <ErrorBox error={error} />;
  if (!row) return <Loading />;

  // The API clears on either edit right and deletes on either delete right;
  // the buttons follow the same rules.
  const canClear = !row.clearedAt && (can('gfin.ar.edit_all') || can('gfin.ap.edit_all'));
  const canDelete = can('gfin.ar.delete') || can('gfin.ap.delete');
  const direction = row.kind === 'RECEIPT' ? 'money in' : 'money out';

  // Thrown, not caught: the confirm bar shows the refusal and stays open.
  async function clear() {
    await api.post(`/payments/${id}/clear`);
    toast('ok', 'Marked cleared');
    await load();
  }

  async function remove() {
    await api.del(`/payments/${id}`);
    toast('ok', `${row!.number} deleted — what it settled is owed again`);
    navigate('/g-fin/payments', { replace: true });
  }

  const party = row.customer ? (
    <Link to={`/g-ops/customers/${row.customer.id}`}>{row.customer.name}</Link>
  ) : row.supplier ? (
    <Link to={`/g-chain/suppliers/${row.supplier.id}`}>{row.supplier.name}</Link>
  ) : (
    partyName(row)
  );

  return (
    <div>
      <RecordHeader
        type="Payment"
        code={row.number}
        title={`${row.kind === 'RECEIPT' ? 'From' : 'To'} ${partyName(row)}`}
        status={row.clearedAt ? 'CLEARED' : 'UNCLEARED'}
        statusLabel={row.clearedAt ? 'cleared' : 'uncleared'}
        statusExtra={{ CLEARED: 'ok', UNCLEARED: 'warn' }}
        amount={formatMoney(row.amount)}
        amountLabel={row.kind === 'RECEIPT' ? 'Received' : 'Paid out'}
        meta={
          <>
            {row.orNumber && (
              <>
                <span className="mono">OR {row.orNumber}</span>
                {' · '}
              </>
            )}
            {direction} · {formatDate(row.paymentDate)} · {humanise(row.method)}
            {row.reference && (
              <>
                {' · '}
                <span className="mono">{row.reference}</span>
              </>
            )}
          </>
        }
        print={`/api/payments/${row.id}/pdf`}
        modify={row.canModify ? () => setModifying(true) : undefined}
        actions={
          canClear && (
            <button
              className="btn btn-primary"
              onClick={() =>
                confirm.ask({
                  title: `Mark ${row.number} cleared?`,
                  body: 'From today it counts as cash. It cannot be set back to uncleared.',
                  confirmLabel: 'Mark cleared',
                  tone: 'primary',
                  onConfirm: clear,
                })
              }
            >
              Mark cleared
            </button>
          )
        }
        more={[
          !!row.canClearEwt && {
            label: 'Take off EWT certificate',
            danger: true,
            confirm: {
              title: 'Take the EWT certificate off this collection?',
              body: `The record and its scanned file are removed, and the ${formatMoney(row.ewt?.amount ?? 0)} withheld reads Uncollected again.`,
              confirmLabel: 'Take it off',
              onConfirm: async () => {
                await api.del(`/payments/${id}/ewt-certificate`);
                toast('ok', 'EWT certificate taken off — uncollected again');
                await load();
              },
            },
          },
          canDelete && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${row.number}?`,
              body: `${formatMoney(row.amount)} comes off ${
                row.allocations.length === 1 ? 'the document it settled' : `the ${row.allocations.length} documents it settled`
              }, and each goes back to owing what it owed before. Kept in the audit trail.`,
              confirmLabel: 'Delete payment',
              onConfirm: remove,
            },
          },
        ]}
        confirm={confirm}
      />

      <ErrorBox error={error} />

      {!row.clearedAt && (
        <div className="alert warn">Not cleared yet — it does not count as cash until the bank says it has.</div>
      )}

      <div className="grid grid-2">
        <div className="card">
          <h3 className="card-title">Payment</h3>
          <dl className="kv">
            <dt>Direction</dt>
            <dd>
              <StatusBadge status={row.kind} extra={{ RECEIPT: 'ok', DISBURSEMENT: '' }} label={direction} />
            </dd>
            <dt>{row.kind === 'RECEIPT' ? 'From' : 'To'}</dt>
            <dd>{party}</dd>
            <dt>Date</dt>
            <dd>{formatDate(row.paymentDate)}</dd>
            <dt>Amount</dt>
            <dd className="mono">
              <strong>{formatMoney(row.amount)}</strong>
            </dd>
            {row.orNumber && (
              <>
                <dt>OR No.</dt>
                <dd className="mono">{row.orNumber}</dd>
              </>
            )}
            <dt>Method</dt>
            <dd>{humanise(row.method)}</dd>
            <dt>{row.method === 'CHECK' ? 'Cheque no.' : 'Reference'}</dt>
            <dd className="mono">{row.reference ?? '—'}</dd>
            {row.salespeople.length > 0 && (
              <>
                <dt>Sales personnel</dt>
                <dd>{row.salespeople.map((p) => p.name).join(', ')}</dd>
              </>
            )}
            {row.teams.length > 0 && (
              <>
                <dt>Team</dt>
                <dd>{row.teams.map((t) => `${t.code} — ${t.name}`).join(', ')}</dd>
              </>
            )}
            <dt>Bank</dt>
            <dd>{row.bank ?? '—'}</dd>
            <dt>Cleared</dt>
            <dd>{row.clearedAt ? formatDate(row.clearedAt) : '—'}</dd>
            <dt>Recorded by</dt>
            <dd>{row.recordedBy.name}</dd>
            {row.notes && (
              <>
                <dt>Notes</dt>
                <dd>{row.notes}</dd>
              </>
            )}
          </dl>
        </div>

        <div className="card">
          <h3 className="card-title">What it settled</h3>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Kind</th>
                  <th className="right">Applied</th>
                </tr>
              </thead>
              <tbody>
                {row.allocations.map((a) => {
                  const t = allocationTarget(a, row.kind);
                  return (
                    <tr key={a.id}>
                      <td>
                        {t ? (
                          <Link to={t.to} className="mono">
                            {t.number}
                          </Link>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="faint">
                        {t?.what ?? '—'}
                        {a.ewtWithheld != null && <div>EWT withheld {formatMoney(a.ewtWithheld)}</div>}
                      </td>
                      <td className="right mono">{formatMoney(a.amount)}</td>
                    </tr>
                  );
                })}
                {(row.lines ?? []).map((l) => (
                  <OnAccountRow key={l.id} payment={row} line={l} canApply={can('gfin.ar.create')} onApplied={load} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {row.ewt?.status && <EwtCertificateCard row={row} onChanged={load} />}

      {modifying && (
        <ModifyPaymentModal
          row={row}
          onClose={() => setModifying(false)}
          onSaved={async () => {
            setModifying(false);
            toast('ok', `${row.number} saved`);
            await load();
          }}
        />
      )}

      {/* Every paper of the money (2026-12-02, the owner's call: "OR/CR, cheque or deposit slip … attached for traceability"). */}
      <Attachments
        entityType="payment"
        entityId={row.id}
        title={row.kind === 'RECEIPT' ? 'Official receipt, cheque and deposit slip' : 'Voucher and proof of payment'}
        hint={
          row.kind === 'RECEIPT'
            ? 'Scan the OR / collection receipt issued, the customer’s cheque and the bank’s deposit slip.'
            : 'Scan the signed voucher and the bank’s proof of transfer or the cheque issued.'
        }
        canEdit={row.kind === 'RECEIPT' ? can('gfin.ar.create') || can('gfin.ar.edit_all') : can('gfin.ap.create') || can('gfin.ap.edit_all') || can('gfin.ar.create')}
      />
    </div>
  );
}

/**
 * Correcting a recorded payment (2026-12-11, Princess's ask: "edit payment
 * details in case they need a change"): its date, method, cheque no. /
 * reference, bank, cleared date, OR no. and notes, and on a customer's
 * collection what it applied to each invoice and the EWT withheld there.
 * `PATCH /payments/:id`; what each invoice owes follows.
 */
function ModifyPaymentModal({ row, onClose, onSaved }: { row: PaymentRow; onClose: () => void; onSaved: () => Promise<void> | void }) {
  const collection = row.kind === 'RECEIPT' && !!row.customer;
  const moneyEditable = collection && !row.importedFrom;
  const [form, setForm] = useState({
    paymentDate: row.paymentDate.slice(0, 10),
    method: row.method,
    reference: row.reference ?? '',
    bank: row.bank ?? '',
    clearedAt: row.clearedAt ? row.clearedAt.slice(0, 10) : '',
    orNumber: row.orNumber ?? '',
    notes: row.notes ?? '',
    reason: '',
  });
  const [lines, setLines] = useState(
    row.allocations
      .filter((a) => a.invoice)
      .map((a) => ({ id: a.id, number: a.invoice!.number, amount: a.amount, ewt: a.ewtWithheld == null ? '' : String(a.ewtWithheld) })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const salary = row.method === 'SALARY_DEDUCTION';
  const total =
    row.allocations.reduce((s, a) => s + (lines.find((l) => l.id === a.id)?.amount ?? a.amount), 0) +
    (row.lines ?? []).reduce((s, l) => s + l.amount, 0);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/payments/${row.id}`, {
        paymentDate: form.paymentDate,
        method: form.method,
        reference: form.reference,
        bank: form.bank,
        clearedAt: form.clearedAt || null,
        notes: form.notes,
        ...(row.orNumber ? { orNumber: form.orNumber.trim() } : {}),
        ...(form.reason.trim() ? { reason: form.reason.trim() } : {}),
        allocations: moneyEditable
          ? lines.map((l) => ({ id: l.id, amount: l.amount, ewtWithheld: l.ewt === '' ? null : Number(l.ewt) }))
          : [],
      });
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Modify payment ${row.number}`}
      onClose={onClose}
      wide={moneyEditable && lines.length > 0}
      footer={
        <ModalFoot onCancel={onClose} busy={busy}>
          <button className="btn btn-primary" onClick={save} disabled={busy || !form.paymentDate || lines.some((l) => !(l.amount > 0))}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />
      <div className="grid grid-2">
        <Field label="Date">
          <input type="date" required value={form.paymentDate} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} />
        </Field>
        <Field label="Method">
          <select value={form.method} disabled={salary} onChange={(e) => setForm({ ...form, method: e.target.value })}>
            <option value="BANK_TRANSFER">Bank transfer</option>
            <option value="CHECK">Cheque</option>
            <option value="CASH">Cash</option>
            <option value="ONLINE">Online</option>
            <option value="CREDIT_CARD">Credit card</option>
            <option value="OFFSET">Offset</option>
            {salary && <option value="SALARY_DEDUCTION">Salary deduction</option>}
          </select>
        </Field>
      </div>
      <div className="grid grid-2">
        <Field label={collection ? 'Cheque no. / reference' : 'Reference'}>
          <input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
        </Field>
        <Field label="Bank">
          <input value={form.bank} onChange={(e) => setForm({ ...form, bank: e.target.value })} />
        </Field>
      </div>
      <div className="grid grid-2">
        <Field
          label="Cleared on"
          hint={form.method === 'CHECK' ? 'Leave empty while the cheque has not cleared' : 'Anything but a cheque is cash on the day it was received'}
        >
          <input type="date" value={form.clearedAt} onChange={(e) => setForm({ ...form, clearedAt: e.target.value })} />
        </Field>
        {row.orNumber && (
          <Field label="OR No.">
            <input required value={form.orNumber} onChange={(e) => setForm({ ...form, orNumber: e.target.value })} />
          </Field>
        )}
      </div>

      {moneyEditable && lines.length > 0 && (
        <>
          <h4 className="fin-section-title">What it applied</h4>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th className="right">Applied</th>
                  <th className="right">EWT withheld</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.id}>
                    <td className="mono">{l.number}</td>
                    <td>
                      <NumberInput
                        kind="money"
                        step="0.01"
                        className="fin-amount-input"
                        aria-label={`${l.number} applied`}
                        value={l.amount}
                        onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)))}
                      />
                    </td>
                    <td>
                      <NumberInput
                        kind="money"
                        step="0.01"
                        className="fin-amount-input"
                        aria-label={`${l.number} EWT withheld`}
                        placeholder="as billed"
                        disabled={!!row.ewtCertificateAt}
                        value={l.ewt}
                        onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, ewt: e.target.value } : x)))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="faint">
            Payment total {formatMoney(total)}. What each invoice owes follows; one collected past what it is owed is refused.
            {row.ewtCertificateAt && ' Its EWT certificate is recorded, so the EWT is fixed — take the certificate off first to change it.'}
          </p>
        </>
      )}
      {collection && row.importedFrom && <div className="alert info">A SCORO history collection keeps its amounts; its details may still be corrected.</div>}
      {!collection && <div className="alert info">The amounts of money out stay as recorded — reverse the payment and record it again to change them.</div>}

      <Field label="Notes">
        <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </Field>
      <Field label="Why the change" hint="Kept in the audit trail">
        <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
      </Field>
    </Modal>
  );
}

/**
 * The EWT a collection withheld and its BIR 2307 (2026-11-13, the owner's
 * call): Uncollected until the scanned certificate is attached and recorded,
 * Paid after. The scan goes on first — the server refuses to mark it paid
 * without one — then the day it was received and, where known, its number.
 */
function EwtCertificateCard({ row, onChanged }: { row: PaymentRow; onChanged: () => Promise<void> | void }) {
  const toast = useToast();
  const [receivedOn, setReceivedOn] = useState(todayLocal());
  const [certificateNo, setCertificateNo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const paid = row.ewt?.status === 'PAID';

  async function record() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/payments/${row.id}/ewt-certificate`, { receivedOn, certificateNo: certificateNo.trim() || null });
      toast('ok', 'EWT certificate recorded — paid');
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-2">
      <div className="card">
        <div className="card-head">
          <h3 className="card-title">EWT certificate (BIR 2307)</h3>
        </div>
        <dl className="kv">
          <dt>EWT withheld</dt>
          <dd className="mono">
            <strong>{formatMoney(row.ewt?.amount ?? 0)}</strong>
          </dd>
          <dt>Status</dt>
          <dd>
            <EwtBadge status={row.ewt?.status} />
          </dd>
          {paid && (
            <>
              <dt>Received on</dt>
              <dd>{row.ewtCertificateAt ? formatDate(row.ewtCertificateAt) : '—'}</dd>
              <dt>Certificate no.</dt>
              <dd className="mono">{row.ewtCertificateNo ?? '—'}</dd>
              <dt>Recorded by</dt>
              <dd>{row.ewtCertificateBy?.name ?? '—'}</dd>
            </>
          )}
        </dl>
        {!paid && (
          <p className="faint">
            The customer kept this amount back as withholding tax and owes its certificate. It reads Paid once the scanned certificate
            is attached and recorded here.
          </p>
        )}
        {row.canRecordEwt && (
          <>
            <ErrorBox error={error} />
            <div className="grid grid-2">
              <Field label="Date received" required>
                <input type="date" value={receivedOn} max={todayLocal()} onChange={(e) => setReceivedOn(e.target.value)} />
              </Field>
              <Field label="Certificate no." hint="Optional">
                <input value={certificateNo} onChange={(e) => setCertificateNo(e.target.value)} maxLength={80} />
              </Field>
            </div>
            <div className="card-foot">
              <button className="btn btn-primary btn-sm" disabled={busy || !receivedOn} onClick={record}>
                {busy ? 'Recording…' : 'Record EWT certificate'}
              </button>
            </div>
          </>
        )}
      </div>
      <Attachments
        key={`${row.id}-${row.ewt?.status}`}
        entityType="payment_ewt"
        entityId={row.id}
        title="Scanned certificate"
        hint={paid ? 'The scan the EWT was marked paid with.' : 'Attach the scanned BIR 2307 here first, then record it.'}
        canEdit={!!row.canRecordEwt}
      />
    </div>
  );
}

/**
 * A line typed by hand on a collection — money received on account — and,
 * for whoever records collections, applying it to one of the customer's open
 * invoices once that invoice is on file (`POST /payments/:id/lines/:lineId/apply`).
 */
function OnAccountRow({
  payment,
  line,
  canApply,
  onApplied,
}: {
  payment: PaymentRow;
  line: { id: string; reference: string; amount: number };
  canApply: boolean;
  onApplied: () => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [invoices, setInvoices] = useState<{ id: string; number: string; outstanding: number }[] | null>(null);
  const [invoiceId, setInvoiceId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !payment.customer) return;
    api
      .get<{ id: string; number: string; outstanding: number }[]>(`/payments/open/invoice?partyId=${payment.customer.id}`)
      .then(setInvoices)
      .catch(setError);
  }, [open, payment.customer]);
  async function apply() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/payments/${payment.id}/lines/${line.id}/apply`, { invoiceId });
      toast('ok', 'Applied to the invoice');
      setOpen(false);
      onApplied();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <tr>
        <td>{line.reference}</td>
        <td className="faint">
          On account
          {canApply && payment.customer && !open && (
            <>
              {' '}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
                Apply to an invoice…
              </button>
            </>
          )}
        </td>
        <td className="right mono">{formatMoney(line.amount)}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={3}>
            <ErrorBox error={error} />
            {invoices === null ? (
              <Loading />
            ) : invoices.length === 0 ? (
              <p className="faint">{payment.customer?.name} has no open invoice yet.</p>
            ) : (
              <div className="fin-line-stack">
                <SearchSelect value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} aria-label="Invoice to apply it to">
                  <option value="">— choose the invoice —</option>
                  {invoices.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.number} — {formatMoney(i.outstanding)} outstanding
                    </option>
                  ))}
                </SearchSelect>
              </div>
            )}
            <div className="card-foot">
              <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-sm btn-primary" disabled={!invoiceId || busy} onClick={apply}>
                Apply {formatMoney(line.amount)}
              </button>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
