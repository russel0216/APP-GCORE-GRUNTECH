import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, api, qs } from '../../lib/api';
import { Attachments } from '../../components/Attachments';
import { useAuth } from '../../lib/auth';
import { addDays, dayKeyOf, parseDay } from '../../lib/day';
import { DataList, type BulkContext, type Column, type FilterDef } from '../../components/DataList';
import { yearStartKey } from '../../lib/listUrl';
import { Stat, noTeamNote, teamCards, type TeamShare } from '../../components/charts';
import { allHeld, ApprovalStepper, DocumentApproval, DecisionNote, previewSteps, type PreviewRoute } from '../../components/ApprovalStepper';
import { ActivityLog } from '../../components/ActivityLog';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import { SO_TONES, type SalesOrderRow } from './SalesOrders';
import { taxText } from './editorParts';
import { loadPeople } from '../../components/People';
import { NumberInput } from '../../components/NumberInput';
import { Checkbox, Empty, ErrorBox, Loading, PdfButton, StatusBadge, formatDate, formatDateTime, formatMoney, formatWholeMoney, initials, useToast, type Tone } from '../../components/ui';
import type { CostPanel } from '../../lib/quotationMath';
import { RecordBudgetRequests } from '../delivery/BudgetRequests';
import { QuotationBuying, type QuotationBuyingData } from './QuotationBuying';

export const OUTCOMES = [
  { value: 'OPEN', label: 'Open' },
  { value: 'SUBMITTED', label: 'Submitted' },
  { value: 'NEGOTIATION', label: 'Negotiation' },
  { value: 'WON', label: 'Won' },
  { value: 'LOST', label: 'Lost' },
  { value: 'ON_HOLD', label: 'On hold' },
];

/**
 * A quotation's outcome on the shared pill (rule 12). OPEN reads as "somebody
 * owes an answer" rather than the built-in neutral — what the old local
 * `outcomeTone` said — and the rest are the built-in lifecycle colours.
 */
export const QUOTATION_OUTCOME_TONES: Record<string, Tone> = { OPEN: 'warn' };

/** A superseded revision is history, not a failure — neutral, not red. */
const REVISION_TONES: Record<string, Tone> = { SUPERSEDED: '' };

/**
 * Where an outcome may go from here — the legal moves only, so the page never
 * offers a button the server will refuse. The server holds the same rules
 * (`assertOutcomeChange` in api/src/shared/pipeline.ts); WON additionally
 * needs an approved revision and LOST a reason, both handled below.
 */
export const NEXT_OUTCOMES: Record<string, string[]> = {
  OPEN: ['SUBMITTED', 'NEGOTIATION', 'ON_HOLD', 'LOST'],
  SUBMITTED: ['NEGOTIATION', 'WON', 'ON_HOLD', 'LOST'],
  NEGOTIATION: ['WON', 'ON_HOLD', 'LOST'],
  // On hold (2026-10-13): resumed by moving back to an open stage, or lost — never straight to Won.
  ON_HOLD: ['OPEN', 'SUBMITTED', 'NEGOTIATION', 'LOST'],
  // Reopening is allowed until a project exists (see the WON block).
  WON: ['NEGOTIATION'],
  LOST: ['OPEN', 'NEGOTIATION'],
};

/**
 * "The customer has it" — entering one of these from outside needs an approved
 * revision (2026-11-16; the server's `SENT_OUTCOMES` in shared/pipeline.ts).
 */
const SENT_OUTCOMES = ['SUBMITTED', 'NEGOTIATION', 'WON'];
export function needsApprovalFirst(from: string, to: string, approved: boolean): boolean {
  return !approved && (to === 'SUBMITTED' || to === 'NEGOTIATION') && !SENT_OUTCOMES.includes(from);
}

interface QuotationRow {
  id: string;
  number: string;
  subject: string;
  outcome: string;
  /** The pipeline stage it stands in — the board's band, worked out by the server — and its name. */
  stage: string;
  stageLabel: string | null;
  probability: number;
  expectedClosing: string | null;
  /** The quotation's own currency (PHP unless another was picked). */
  currency: string;
  customer: { id: string; name: string };
  contact: { id: string; name: string } | null;
  owner: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
  /** `quotationValue()`: the approved revision's total, else the latest's. */
  value: number;
  /** The revision the value comes from — and the one the PDF icon prints. */
  valueRevision: { id: string; revision: number; status: string } | null;
  latest: { revision: number; status: string; total: number; updatedAt: string } | null;
  salesOrderCount: number;
  /** The sales orders still standing on it — the S.O. column beside PDF. */
  salesOrders: { id: string; number: string; status: string }[];
  /** Only for a viewer who may see this quotation's cost; null otherwise or when no line is costed. */
  margin: { amount: number; pct: number | null; costedLines: number; lineCount: number } | null;
  /** What Change status plans with; the PATCH still decides. */
  canEdit: boolean;
  /** Who may move its status (2026-11-14): its owner, their Team Leader or Sales Manager, the CEO, the System Administrator. */
  canMove?: boolean;
  hasApprovedRevision: boolean;
  hasJob: boolean;
}

/**
 * A stage on the shared pill (rule 12). The colour of each stage is the
 * administrator's (it tints the tab); the pill keeps the lifecycle tones so
 * it reads the same as every other status in the app.
 */
export const STAGE_TONES: Record<string, Tone> = {
  OPPORTUNITY: '',
  NEGOTIATION: 'warn',
  CLOSING: 'info',
  CONFIRMED: 'ok',
  COMPLETED: 'ok',
  LOST: 'danger',
  HOLD: '',
};

/** SCORO's statuses, for the tabs before the list's first answer names them. */
const STAGE_TABS = [
  { value: 'OPPORTUNITY', label: 'Opportunity' },
  { value: 'NEGOTIATION', label: 'Negotiation' },
  { value: 'CLOSING', label: 'Closing' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'LOST', label: 'Lost' },
  { value: 'HOLD', label: 'On hold' },
];

/**
 * The stage each fine outcome stands in — the board's band and the list's
 * tab, which the quotation page prints as its status too (2026-10-08, the
 * owner's call: a drag on the board and the quotation must say the same
 * word). Fixed: an administrator renames and recolours stages, never which
 * statuses they gather (`quotationStage` in api/src/shared/pipeline.ts). The
 * names come from the server where it sends them (`quotationStages`), so a
 * renamed stage is renamed here; SCORO's defaults otherwise.
 */
export const OUTCOME_STAGE: Record<string, string> = {
  OPEN: 'OPPORTUNITY',
  SUBMITTED: 'NEGOTIATION',
  NEGOTIATION: 'CLOSING',
  WON: 'CONFIRMED',
  LOST: 'LOST',
  ON_HOLD: 'HOLD',
};

/** A stage as `GET /quotations/:id` sends it: named by Admin › Pipeline Stages, with the outcomes it gathers. */
export interface StageOption {
  key: string;
  label: string;
  color?: string;
  outcomes?: string[];
}

/** The stage key an outcome stands in (unbooked — a won quotation with an order is Completed, which the server says). */
export function stageKeyFor(outcome: string, stages?: StageOption[] | null): string {
  return stages?.find((s) => s.outcomes?.includes(outcome))?.key ?? OUTCOME_STAGE[outcome] ?? outcome;
}

/** The stage's name for an outcome — "Closing" for NEGOTIATION — as the server names it, else SCORO's default. */
export function stageLabelFor(outcome: string, stages?: StageOption[] | null): string {
  const key = stageKeyFor(outcome, stages);
  return stages?.find((s) => s.key === key)?.label ?? STAGE_TABS.find((t) => t.value === key)?.label ?? outcomeLabel(outcome);
}

interface QuotationSummary {
  count?: number;
  value?: number;
  /** Only where the viewer may see every listed quotation's cost. */
  margin?: { amount: number; pct: number | null; costed: number };
  /** The viewer's team's share of the set; only for a viewer with a team. */
  team?: { count: number; value: number };
  /** The set split by the owner's team — every active team, "No team" last while anybody has none. */
  teams?: TeamShare[];
  /** The stages as Admin › Pipeline Stages names them — the Stage filter's choices. */
  tabs?: { value: string; label: string }[];
}

/**
 * The list of quotations, after SCORO's (2026-10-08): the summary cards over
 * the table — the count, the sum, the margin and the quotes by team — one
 * Filters panel (the stage among them), the customer and status in columns
 * of their own. The cards, the filters and the printed list all come from
 * the server's one list query.
 */
export function Quotations() {
  const { me, can } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [owners, setOwners] = useState<{ value: string; label: string }[]>([]);
  // The stages as the server names them (Admin › Pipeline Stages); the
  // defaults stand in until the first answer arrives.
  const [stageOptions, setStageOptions] = useState<{ value: string; label: string }[]>(STAGE_TABS);
  // SCORO's quotes export, as it comes (2026-10-11, the owner's file): the
  // customer list's import, with the SCORO entity.
  const [reload] = useState(0);

  const seesAll = can('gops.quotations.view_all');
  // The owner's call: whoever may edit quotations opens on their own; a
  // reader (finance, an executive) opens on all of them. A link's ?scope= wins.
  const mayEdit = can('gops.quotations.edit_own') || can('gops.quotations.edit_all');
  const seesCost = mayEdit || can('gops.costing.view_all');

  useEffect(() => {
    if (!seesAll) return;
    loadPeople('gops.quotations.create')
      .then((people) => setOwners(people.map((p) => ({ value: p.id, label: p.name }))))
      .catch(() => setOwners([]));
  }, [seesAll]);

  /*
    `?new=1&leadId=&costingId=&customerId=` is the old hand-off to the create
    dialog. The dialog is gone — a quotation is written on its own page — but
    a bookmark or an old link still lands somewhere sensible: the editor, with
    the same preset. Replace, so Back does not bounce through this redirect.
  */
  if (params.get('new') && can('gops.quotations.create')) {
    return (
      <Navigate
        replace
        to={`/g-ops/quotations/new${qs({
          leadId: params.get('leadId'),
          costingId: params.get('costingId'),
          customerId: params.get('customerId'),
        })}`}
      />
    );
  }

  const columns: Column<QuotationRow>[] = [
    {
      key: 'number',
      label: 'No.',
      sortKey: 'number',
      width: '140px',
      render: (q) => (
        <span className="mono">{q.number}</span>
      ),
    },
    {
      key: 'subject',
      label: 'Quote / Project',
      sortKey: 'subject',
      render: (q) => (
        <div>
          <div>{q.subject}</div>
          {q.contact && <div className="faint">{q.contact.name}</div>}
        </div>
      ),
    },
    { key: 'customer', label: 'Customer', sortKey: 'customer', render: (q) => q.customer.name },
    {
      key: 'stage',
      label: 'Status',
      render: (q) => <StatusBadge status={q.stage || q.outcome} extra={STAGE_TONES} label={q.stageLabel ?? undefined} />,
    },
    {
      key: 'revision',
      label: 'Revision',
      render: (q) =>
        q.latest ? (
          <span>
            R{q.latest.revision} <StatusBadge status={q.latest.status} extra={REVISION_TONES} />
          </span>
        ) : (
          <span className="faint">—</span>
        ),
    },
    {
      key: 'total',
      label: 'Total',
      align: 'right',
      render: (q) => (q.valueRevision ? <span className="mono">{formatMoney(q.value, q.currency)}</span> : '—'),
    },
    ...(seesCost
      ? [
          {
            key: 'margin',
            label: 'Margin',
            align: 'right' as const,
            render: (q: QuotationRow) =>
              q.margin ? (
                <span title={`${q.margin.costedLines} of ${q.margin.lineCount} lines costed`}>
                  <span className="mono">{formatMoney(q.margin.amount, q.currency)}</span>
                  {q.margin.pct !== null && <div className="faint">{q.margin.pct}%</div>}
                </span>
              ) : (
                <span className="faint">—</span>
              ),
          },
        ]
      : []),
    { key: 'probability', label: 'Probability', sortKey: 'probability', align: 'right', optional: true, render: (q) => `${q.probability}%` },
    // The owner's heads (2026-10-09): Author as initials only, the full name in the tooltip.
    {
      key: 'owner',
      label: 'Author',
      width: '72px',
      render: (q) => (
        <abbr title={q.owner.name} className="mono">
          {initials(q.owner.name)}
        </abbr>
      ),
    },
    {
      key: 'expectedClosing',
      label: 'Closing',
      sortKey: 'expectedClosing',
      render: (q) => (q.expectedClosing ? formatDate(q.expectedClosing) : <span className="faint">—</span>),
    },
    { key: 'createdAt', label: 'Issue date', sortKey: 'createdAt', render: (q) => formatDate(q.createdAt) },
    { key: 'updatedAt', label: 'Modified', sortKey: 'updatedAt', optional: true, render: (q) => formatDate(q.updatedAt) },
    {
      key: 'pdf',
      label: 'PDF',
      align: 'center',
      width: '56px',
      render: (q) =>
        q.valueRevision ? (
          <PdfButton path={`/api/quotations/${q.id}/revisions/${q.valueRevision.id}/pdf`} label={`Open the PDF of ${q.number}`} />
        ) : null,
    },
    {
      // The sales orders booked on it, beside the PDF (2026-10-09, the owner's call).
      key: 'salesOrders',
      label: 'S.O.',
      width: '110px',
      render: (q) =>
        q.salesOrders.length ? (
          <div className="mono">
            {q.salesOrders.map((o) => (
              <div key={o.id}>
                <Link to={`/g-ops/sales-orders/${o.id}`} onClick={(e) => e.stopPropagation()} title={`Sales order ${o.number} · ${o.status.toLowerCase().replace(/_/g, ' ')}`}>
                  {o.number}
                </Link>
              </div>
            ))}
          </div>
        ) : (
          <span className="faint">—</span>
        ),
    },
  ];

  const filters: FilterDef[] = [
    { key: 'stage', label: 'Stage', options: stageOptions },
    // Declared before its people arrive, so a linked ?ownerId= is read on mount (rule 16).
    ...(seesAll ? [{ key: 'ownerId', label: 'Owner', options: owners }] : []),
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
    { key: 'createdFrom', toKey: 'createdTo', label: 'Raised', type: 'dateRange' },
    { key: 'closingFrom', toKey: 'closingTo', label: 'Expected closing', type: 'dateRange' },
    {
      key: 'revision',
      label: 'Revision',
      options: [
        { value: 'DRAFT', label: 'Has a draft' },
        { value: 'PENDING_APPROVAL', label: 'Pending approval' },
        { value: 'APPROVED', label: 'Has an approved revision' },
      ],
    },
    {
      key: 'salesOrder',
      label: 'Sales order',
      options: [
        { value: 'yes', label: 'Booked in a sales order' },
        { value: 'no', label: 'No sales order yet' },
      ],
    },
    {
      // The G-OPS dashboard's Lost card opens `lostKind=lost` (2026-11-18).
      key: 'lostKind',
      label: 'Lost or cancelled',
      options: [
        { value: 'lost', label: 'Lost' },
        { value: 'cancelled', label: 'Cancelled' },
      ],
    },
  ];

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">Quotations</h1>

      <DataList<QuotationRow>
        printButton
        exportable={false}
        listKey="quotations"
        // Year to date on a bare visit (2026-10-11, the owner's call); a link that filters keeps its own set.
        defaultFilters={{ createdFrom: yearStartKey(new Date()) }}
        endpoint="/quotations"
        columns={columns}
        rowKey={(q) => q.id}
        scoped
        defaultScope={mayEdit ? 'mine' : 'all'}
        searchPlaceholder="Search number, name, customer, contact…"
        onRowClick={(q) => navigate(`/g-ops/quotations/${q.id}`)}
        emptyTitle="No quotations yet"
        filters={filters}
        printPath="/api/quotations/pdf"
        selectable
        rowLabel={(q) => `${q.number} ${q.subject}`}
        reloadToken={reload}
        bulkActions={(ctx) => <QuotationBulkStatus ctx={ctx} />}
        teamScope={seesAll && !!me?.user.team}
        onSummary={(raw) => {
          const named = (raw as QuotationSummary).tabs;
          if (named?.length) setStageOptions(named.map((t) => ({ value: t.value, label: t.label })));
        }}
        summary={(raw, total) => {
          const s = raw as QuotationSummary;
          return (
            <>
              <Stat
                label="Quotations"
                value={total}
                sub={noTeamNote(s.teams)}
              />
              <Stat label="Sum" value={formatWholeMoney(s.value ?? 0)} figure />
              {s.margin && (
                <Stat
                  label="Margin"
                  value={formatWholeMoney(s.margin.amount)}
                  figure
                  sub={`${s.margin.pct !== null ? `${s.margin.pct}% · ` : ''}${s.margin.costed} costed`}
                />
              )}
              {teamCards(s.teams, formatWholeMoney)}
            </>
          );
        }}
        actions={
          can('gops.quotations.create') ? (
            <Link className="btn btn-primary btn-sm" to="/g-ops/quotations/new">
              + New quotation
            </Link>
          ) : null
        }
      />

    </div>
  );
}

// ── Mass actions: Change status ──────────────────────────────────────────────

/** The statuses a quotation can be moved to — the detail page's Change status, for many. */
const BULK_TARGETS = ['SUBMITTED', 'NEGOTIATION', 'ON_HOLD', 'WON', 'LOST', 'CANCELLED'];
/** CANCELLED is Lost with its kind (2026-10-13): the outcome the PATCH takes, and the words the bar says. */
const bulkOutcome = (target: string) => (target === 'CANCELLED' ? 'LOST' : target);
const bulkLabel = (target: string) => (target === 'CANCELLED' ? 'Cancelled' : stageLabelFor(target));

/**
 * Which ticked quotations a move would take, and why the rest stay — the same
 * rules as the detail page's menu (NEXT_OUTCOMES, Won needs an approved
 * revision, a quotation built into a project stays won), so the button says
 * what will happen before anything is sent. The PATCH still decides each one.
 */
export function planMove(
  rows: QuotationRow[],
  target: string,
): { go: QuotationRow[]; stay: { row: QuotationRow; why: string }[] } {
  const go: QuotationRow[] = [];
  const stay: { row: QuotationRow; why: string }[] = [];
  const label = bulkLabel(target);
  target = bulkOutcome(target);
  for (const r of rows) {
    if (r.outcome === target) stay.push({ row: r, why: `already in ${label}` });
    else if (!(r.canMove ?? r.canEdit)) stay.push({ row: r, why: 'only its owner, their team leader or sales manager, or the CEO moves it' });
    else if (r.outcome === 'WON' && r.hasJob) stay.push({ row: r, why: 'a project was built from it' });
    else if (!(NEXT_OUTCOMES[r.outcome] ?? []).includes(target)) {
      stay.push({ row: r, why: `${r.stageLabel ?? stageLabelFor(r.outcome)} cannot go to ${label}` });
    } else if (target === 'WON' && !r.hasApprovedRevision) stay.push({ row: r, why: 'needs an approved revision first' });
    else if (needsApprovalFirst(r.outcome, target, r.hasApprovedRevision)) stay.push({ row: r, why: 'is approved before it is sent' });
    else go.push(r);
  }
  return { go, stay };
}

/**
 * Change status on the ticked quotations, one ordinary PATCH each — the move
 * rules, the lead that follows, the stage's odds and the audit row are the
 * PATCH's, exactly as when one quotation is moved from its page. Lost asks
 * its reason once, in the bar. Whatever did not move stays ticked, with why.
 */
function QuotationBulkStatus({ ctx }: { ctx: BulkContext<QuotationRow> }) {
  const toast = useToast();
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [refused, setRefused] = useState<{ number: string; why: string }[]>([]);

  const plan = target ? planMove(ctx.rows, target) : null;
  const needsReason = target === 'LOST' || target === 'CANCELLED';

  async function apply() {
    if (!plan || !plan.go.length || (needsReason && !reason.trim())) return;
    const failed: { row: QuotationRow; why: string }[] = [];
    let moved = 0;
    setRefused([]);
    for (let i = 0; i < plan.go.length; i++) {
      setProgress({ done: i, of: plan.go.length });
      const row = plan.go[i];
      try {
        await api.patch(
          `/quotations/${row.id}`,
          needsReason
            ? { outcome: 'LOST', lostReason: reason.trim(), lostKind: target === 'CANCELLED' ? 'CANCELLED' : 'LOST' }
            : { outcome: target },
        );
        moved++;
      } catch (err) {
        failed.push({ row, why: err instanceof ApiError ? err.message : 'could not be moved' });
      }
    }
    setProgress(null);
    const left = [...plan.stay, ...failed];
    toast(
      moved > 0 ? 'ok' : 'error',
      `${moved} quotation${moved === 1 ? '' : 's'} moved to ${bulkLabel(target)}` +
        (left.length ? `; ${left.length} did not move` : ''),
    );
    setRefused(left.map((l) => ({ number: l.row.number, why: l.why })));
    setTarget('');
    setReason('');
    ctx.reload();
    if (left.length) ctx.keep(left.map((l) => l.row.id));
    else ctx.clear();
  }

  return (
    <>
      <select
        aria-label="Change status of the selected quotations"
        value={target}
        disabled={!!progress}
        onChange={(e) => {
          setTarget(e.target.value);
          setRefused([]);
        }}
      >
        <option value="">Change status…</option>
        {BULK_TARGETS.map((o) => (
          <option key={o} value={o}>
            {bulkLabel(o)}
            {o === 'LOST' || o === 'CANCELLED' ? '…' : ''}
          </option>
        ))}
      </select>
      {needsReason && (
        <input
          type="text"
          className="list-bulk-reason"
          aria-label={target === 'CANCELLED' ? 'Why were they cancelled? One reason for all of them' : 'Why were they lost? One reason for all of them'}
          placeholder={target === 'CANCELLED' ? 'Why were they cancelled? (one reason for all)' : 'Why were they lost? (one reason for all)'}
          value={reason}
          disabled={!!progress}
          onChange={(e) => setReason(e.target.value)}
        />
      )}
      {plan && (
        <button
          type="button"
          className={`btn btn-sm ${needsReason ? 'btn-danger' : 'btn-primary'}`}
          disabled={!plan.go.length || !!progress || (needsReason && !reason.trim())}
          onClick={() => void apply()}
        >
          {progress
            ? `Moving ${progress.done + 1} of ${progress.of}…`
            : plan.go.length
              ? `Move ${plan.go.length} to ${bulkLabel(target)}`
              : 'None can move there'}
        </button>
      )}
      {plan && plan.stay.length > 0 && !progress && (
        <p className="list-bulk-result">
          {plan.stay.length} will stay as they are:{' '}
          {plan.stay
            .slice(0, 6)
            .map((st) => `${st.row.number} (${st.why})`)
            .join(', ')}
          {plan.stay.length > 6 ? `, and ${plan.stay.length - 6} more` : ''}.
        </p>
      )}
      {!plan && refused.length > 0 && (
        <div className="list-bulk-result" role="status">
          Still selected — these did not move:
          <ul>
            {refused.map((r) => (
              <li key={r.number}>
                <span className="mono">{r.number}</span>: {r.why}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// ── Detail ───────────────────────────────────────────────────────────────────

export interface Person {
  id: string;
  name: string;
  position?: string | null;
}

export interface SupplierRef {
  id: string;
  code?: string;
  name: string;
}

/**
 * A SCORO-style line. The cost half (unitCost … marginPct) is present only
 * when the server decided this viewer may see cost — the keys are stripped
 * server-side otherwise, so the screen never has them to hide.
 */
export interface Item {
  id: string;
  group: string | null;
  /** A subheading: its title is the heading; no quantity, price or cost. */
  isHeading?: boolean;
  title: string | null;
  /** The three boxes (2026-10-08); `title` is their sentence, or the title typed before them. */
  brand?: string | null;
  productType?: string | null;
  partNumber?: string | null;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  amount: number;
  sortOrder: number;
  unitCost?: number | null;
  costAmount?: number | null;
  margin?: number | null;
  marginPct?: number | null;
  /** After the discount, VAT taken out — what the line Margin column shows. */
  netMargin?: number | null;
  netMarginPct?: number | null;
  providerSupplierId?: string | null;
  providerSupplier?: SupplierRef | null;
  providerUserId?: string | null;
  providerUser?: Person | null;
  costNote?: string | null;
}

/** Every costing a revision is quoted from, the first first (2026-10-19: one or several). */
export function costingsOf(rev: Pick<Revision, 'costing' | 'costings'>) {
  return rev.costings?.length ? rev.costings : rev.costing ? [rev.costing] : [];
}

export interface Revision {
  id: string;
  revision: number;
  status: string;
  validityDays: number;
  terms: string | null;
  notes: string | null;
  /** Σ line amount, BEFORE the discount. */
  subtotal: number;
  discountPct: number;
  discountAmount: number;
  /** subtotal − discount. */
  net: number;
  /** SCORO's "Sum without tax" — net, less the tax when prices include it. */
  netOfTax?: number;
  vatAmount: number;
  total: number;
  vatRate: number;
  /** Which Tax option, where two share a rate ("0% DR sale only"). */
  taxKind?: string | null;
  vatInclusive: boolean;
  /** SCORO's "Hide total": the PDF leaves the totals off. */
  hideTotal?: boolean;
  /** As imported from SCORO and unchanged since: no approval until a change is saved. */
  importedUnchanged?: boolean;
  prNumber: string | null;
  delivery: string | null;
  paymentTerms: string | null;
  approvedAt: string | null;
  createdAt: string;
  items: Item[];
  costPanel?: CostPanel;
  /** totalCost is absent when this viewer may not see cost. */
  costing: { id: string; number: string; title: string; contractValue: number; totalCost?: number } | null;
  /** Every costing the revision is quoted from, the first first (2026-10-19). */
  costings?: { id: string; number: string; title: string; contractValue: number; totalCost?: number; scope?: 'WHOLE' | 'INSTALLATION' }[];
  /** Equipment against installation, by costing — internal, never printed; only for a viewer who may see cost. */
  costMakeup?: CostMakeup;
  approvedBy: { id: string; name: string } | null;
  /** The project this revision became, if any (Job.quotationRevisionId). */
  jobs: { id: string; number: string; name: string; status: string }[];
}

/** One move of the outcome, off the audit trail (outcomeChanges in api/src/shared/pipeline.ts). */
export interface StatusChange {
  from: string;
  to: string;
  at: string;
  by: { id: string | null; name: string } | null;
}

/** Days spent in one outcome — SCORO's "Opportunity 46 days". */
export interface OutcomeStage {
  outcome: string;
  days: number;
  current: boolean;
}

export interface QuotationDetail {
  id: string;
  number: string;
  subject: string;
  outcome: string;
  probability: number;
  lostReason: string | null;
  /** LOST or CANCELLED while lost (2026-10-13). */
  lostKind?: 'LOST' | 'CANCELLED' | null;
  submittedAt: string | null;
  decidedAt?: string | null;
  expectedClosing: string | null;
  createdAt?: string;
  /** Every figure's currency — PHP unless another was picked (2026-10-11). */
  currency: string;
  currencies?: { code: string; label: string }[];
  /** Pesos per unit of `currency` (2026-10-17): what summaries convert at. Null for PHP. */
  exchangeRate?: number | null;
  /** Settings' rates, the default when the currency changes. */
  exchangeRates?: Record<string, number>;
  canEdit: boolean;
  /** Raised in the author's name by somebody else: theirs to acknowledge before it goes anywhere. */
  authorAck?: { pending: boolean; at: string | null; by: string | null; canAcknowledge: boolean } | null;
  /** Who may move its status — not the same as who may edit it (2026-11-14). */
  canMove?: boolean;
  /** Whether the server sent the cost half of each line. */
  canSeeCost: boolean;
  /** Bought ahead for it, and — lost — what must be re-allocated (2026-11-10). */
  buying?: QuotationBuyingData;
  customer: {
    id: string;
    name: string;
    code: string;
    paymentTerms: string | null;
    legalName?: string | null;
    /** The first active site's address — a customer keeps its addresses on its sites. */
    address?: string | null;
    phone?: string | null;
  };
  contact: {
    id: string;
    name: string;
    position?: string | null;
    email?: string | null;
    phone?: string | null;
    mobile?: string | null;
  } | null;
  site: { id: string; name: string; address?: string | null; city?: string | null } | null;
  lead: { id: string; number: string; companyName: string } | null;
  owner: { id: string; name: string };
  /** The team picked on it (the author's at creation, or the SCORO import's tag); absent, it follows the author's team. */
  team?: { id: string; code: string; name: string } | null;
  revisions: Revision[];
  /** Oldest first. */
  statusHistory?: StatusChange[];
  stages?: OutcomeStage[];
  /** Issue to decision, once the quotation is won or lost. */
  closedInDays?: number | null;
  /** The pipeline stage it stands in — the word the board and the list use — and its name. Booked-aware (Completed). */
  stage?: string;
  stageLabel?: string | null;
  /** The stages a quotation can stand in, as Admin › Pipeline Stages names them, each with the outcomes it gathers. */
  quotationStages?: StageOption[];
  /** The company's VAT rate. */
  companyVatRate?: number;
  /** What the Tax dropdown offers: the company rate, 8%, 6% (Government), 0%. */
  taxOptions?: { key: string; rate: number; label: string; taxKind: string | null }[];
  /** Optional approval routes for the draft at its total — "Add the CEO as approver". */
  approvalOptions?: { id: string; label: string }[];
  /** Where "Submit for approval" goes from here — the standard route and each option's — and who decides each step. */
  approvalRoutes?: { standard: ApprovalRoute | null; options: { id: string; route: ApprovalRoute | null }[] } | null;
}

type ApprovalRoute = PreviewRoute;

/**
 * The lines as the page shows them: a subheading is a wide heading row; every
 * other line is numbered, its group in its own column as SCORO lists it.
 */
export function displayRows(items: Item[]): ({ kind: 'heading'; key: string; text: string } | { kind: 'line'; item: Item; n: number })[] {
  const rows: ({ kind: 'heading'; key: string; text: string } | { kind: 'line'; item: Item; n: number })[] = [];
  let n = 0;
  for (const item of items) {
    if (item.isHeading) rows.push({ kind: 'heading', key: item.id, text: item.title ?? '' });
    else rows.push({ kind: 'line', item, n: ++n });
  }
  return rows;
}

const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)}%`);

export function QuotationDetail() {
  const { id } = useParams<{ id: string }>();
  // `?order=1` opens the Create Sales Order panel: the sales order list's
  // "+ New sales order" lands here with the quotation chosen (2026-10-09).
  const [params] = useSearchParams();
  const { me, can, mayDelete } = useAuth();
  const toast = useToast();
  // Delete, Lost and the rarer moves ask here, in the bar under the header.
  const confirm = useConfirm();
  // Another record opened in this same page (a bell, Ctrl+K) withdraws a question about the last one.
  const closeConfirm = confirm.close;
  useEffect(() => closeConfirm(), [id, closeConfirm]);

  const [quotation, setQuotation] = useState<QuotationDetail | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [optionId, setOptionId] = useState<string | null>(null);
  const [bookingOrder, setBookingOrder] = useState(params.get('order') === '1');
  const [reload, setReload] = useState(0);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const q = await api.get<QuotationDetail>(`/quotations/${id}`);
      setQuotation(q);
      setSelected((prev) => prev ?? q.revisions[0]?.id ?? null);
      setError(null);
      setReload((r) => r + 1);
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
  if (!quotation) return <ErrorBox error={error ?? new Error('Quotation not found')} />;

  const revision = quotation.revisions.find((r) => r.id === selected) ?? quotation.revisions[0];
  // SCORO's panel beside the totals, once there is a line to cost.
  const showPanel = quotation.canSeeCost && !!revision?.costPanel && revision.items.length > 0;
  const editable = quotation.canEdit && revision?.status === 'DRAFT';
  const approved = quotation.revisions.find((r) => r.status === 'APPROVED') ?? null;
  // A draft as imported from SCORO and unchanged since needs no approval
  // (2026-10-11, the owner's call): it may go to Won, and nothing asks for a
  // route until a change is saved from Modify (`standsApproved` on the server).
  const unchangedImport = quotation.revisions.find((r) => r.status === 'DRAFT' && r.importedUnchanged) ?? null;
  const standing = approved ?? unchangedImport;
  // The quotation's value: the approved revision, else the latest (`quotationValue()` on the server).
  const valueRevision =
    approved ??
    quotation.revisions.reduce<Revision | null>((best, r) => (best === null || r.revision > best.revision ? r : best), null);
  const jobs = quotation.revisions.flatMap((r) => r.jobs ?? []);
  const showCost = quotation.canSeeCost;
  // Everything is changed on the full-page editor — a draft's lines and terms,
  // or, once no revision is a draft, the quotation's own details.
  const editHref = `/g-ops/quotations/${quotation.id}/edit`;
  const canDelete =
    mayDelete(quotation.owner.id) &&
    can('gops.quotations.delete') &&
    quotation.outcome !== 'WON' &&
    jobs.length === 0 &&
    !quotation.revisions.some((r) => r.status === 'PENDING_APPROVAL');

  /** Does it, says so, reloads — and throws, so a confirm bar can show the refusal. */
  async function run(fn: () => Promise<unknown>, message: string) {
    await fn();
    toast('ok', message);
    await load();
  }

  /** The same, for a button that acts at once: a refusal goes to the page's error box. */
  async function act(fn: () => Promise<unknown>, message: string) {
    try {
      await run(fn, message);
    } catch (err) {
      setError(err);
    }
  }

  async function markLost(reason: string, kind: 'LOST' | 'CANCELLED' = 'LOST') {
    await api.patch(`/quotations/${quotation!.id}`, { outcome: 'LOST', lostReason: reason, lostKind: kind });
    toast('ok', `${quotation!.number} ${kind === 'CANCELLED' ? 'cancelled' : 'marked lost'}`);
    await load();
  }

  async function purge() {
    const r = await api.del<{ projects: number; salesOrders: number; jobOrders: number }>(`/quotations/${quotation!.id}/purge`);
    toast('ok', `${quotation!.number} purged — ${r.projects} project(s), ${r.salesOrders} sales order(s), ${r.jobOrders} job order(s) with it`);
    navigate('/g-ops/quotations');
  }

  async function remove() {
    await api.del(`/quotations/${quotation!.id}`);
    toast('ok', `${quotation!.number} deleted`);
    navigate('/g-ops/quotations');
  }

  // The option ticked under the header ("Add the CEO as approver") routes the
  // submit and the draft's PDF alike; one that no longer applies is dropped.
  const chosenOption = optionId && (quotation.approvalOptions ?? []).some((o) => o.id === optionId) ? optionId : null;

  // The page speaks in STAGES (2026-10-08) — the board's and the list's
  // words — while every value stays the fine outcome the PATCH takes.
  const stageLabelOf = (o: string) => stageLabelFor(o, quotation!.quotationStages);
  // A quotation that became a project stays won — no moves at all.
  const moves = (quotation.outcome === 'WON' && jobs.length > 0 ? [] : (NEXT_OUTCOMES[quotation.outcome] ?? [])).map(
    (o) => ({ value: o, label: stageLabelOf(o) }),
  );
  const reopening = quotation.outcome === 'WON' || quotation.outcome === 'LOST';

  // SCORO's status block, off the audit trail: the last move says what the
  // status was before, and who moved it when.
  const history = quotation.statusHistory ?? [];
  const lastMove = history.length ? history[history.length - 1] : null;
  const lastTo = (outcome: string) => [...history].reverse().find((c) => c.to === outcome) ?? null;
  const won = quotation.outcome === 'WON' ? lastTo('WON') : null;
  const lost = quotation.outcome === 'LOST' ? lastTo('LOST') : null;
  const sent = lastTo('SUBMITTED');

  const issued = revision ? dayKeyOf(new Date(revision.createdAt)) : null;
  const due = revision && issued ? addDays(issued, revision.validityDays) : null;
  const canSubmit = editable && !!revision && revision.items.length > 0 && !revision.importedUnchanged;
  const canMove = quotation.canMove ?? quotation.canEdit;
  // Sent only once approved (2026-11-14): a draft or one still with its approver is not the customer's yet.
  const canSend = canMove && moves.some((m) => m.value === 'SUBMITTED') && (!!approved || !!unchangedImport);
  const address = quotation.site?.address
    ? [quotation.site.address, quotation.site.city].filter(Boolean).join(', ')
    : quotation.customer.address;
  const contactLine = quotation.contact
    ? [quotation.contact.mobile || quotation.contact.phone, quotation.contact.email].filter(Boolean).join(' · ')
    : '';

  // Lost is the ⋯ menu's "Mark lost" (red, asking why in the bar under the
  // header); the Change status select carries only the moves that destroy nothing.
  const canMarkLost = canMove && moves.some((m) => m.value === 'LOST');
  const statusMoves = moves.filter(
    (m) => m.value !== 'LOST' && !needsApprovalFirst(quotation!.outcome, m.value, !!approved || !!unchangedImport),
  );

  function changeOutcome(next: string) {
    if (!next) return;
    void act(
      () => api.patch(`/quotations/${quotation!.id}`, { outcome: next }),
      reopening ? 'Reopened' : `Moved to ${stageLabelOf(next)}`,
    );
  }

  // ── The header's buttons ──────────────────────────────────────────────────
  const hasPricedLine = quotation.revisions.some((r) => r.items.some((i) => !i.isHeading));
  const canOrder = can('gops.sales_orders.create');
  // Any quotation still on may be ordered (2026-10-09, the owner's call: one
  // under negotiation included); approval of the order builds the project.
  const canRequestJobOrder = quotation.outcome !== 'LOST' && jobs.length === 0 && can('gops.job_orders.create');
  // A won quotation not yet delivered becomes a project from its approved revision's costing.
  const canCreateProject = quotation.outcome === 'WON' && !!approved && jobs.length === 0 && can('gops.projects.create');
  // ONE main next step, in the order a quotation lives them: approve the
  // draft, send it, then book the won work.
  // Awarded (2026-11-14, the owner's flow: sent, then Confirmed (Won), then
  // the job order for Project Management): offered once it is with the customer.
  const canWin =
    canMove && ['SUBMITTED', 'NEGOTIATION'].includes(quotation.outcome) && moves.some((m) => m.value === 'WON') && (!!approved || !!unchangedImport);
  const primary = canSubmit
    ? 'submit'
    : canSend
      ? 'send'
      : canWin
        ? 'win'
        : quotation.outcome === 'WON' && canRequestJobOrder
          ? 'jobOrder'
          : quotation.outcome === 'WON' && canOrder && hasPricedLine
            ? 'order'
            : null;
  // Modify only while the latest revision is a draft the customer has not
  // been sent: once sent or approved it is pulled back first, or — sent — a
  // new revision is raised and that one is modified.
  const latestRevision = quotation.revisions[0] ?? null;
  const draftToModify =
    latestRevision?.status === 'DRAFT' &&
    (quotation.outcome === 'OPEN' || (!!quotation.submittedAt && new Date(latestRevision.createdAt) > new Date(quotation.submittedAt)));
  const canModify = quotation.canEdit && draftToModify;
  const sentDraft = latestRevision?.status === 'DRAFT' && !draftToModify && ['SUBMITTED', 'NEGOTIATION', 'ON_HOLD'].includes(quotation.outcome);
  const pendingLatest = quotation.revisions[0]?.status === 'PENDING_APPROVAL' ? quotation.revisions[0] : null;
  const raiseRevision = () =>
    run(
      () => api.post(`/quotations/${quotation.id}/revisions`),
      // The server withdraws a pending revision's approval request as it
      // supersedes it; say so, since the approver is told.
      pendingLatest ? `New revision raised — R${pendingLatest.revision} is withdrawn from approval` : 'New revision raised',
    );
  const fillFromCosting = () =>
    run(
      () => api.post(`/quotations/${quotation.id}/revisions/${revision!.id}/from-costing`),
      'Filled from the costing scope of work',
    );

  return (
    <div>
      <RecordHeader
        type="Quotation"
        code={`${quotation.number}${revision ? ` R${revision.revision}` : ''}`}
        title={quotation.subject}
        // The STAGE — the word the board and the list use.
        status={quotation.stage || stageKeyFor(quotation.outcome, quotation.quotationStages)}
        statusLabel={quotation.stageLabel ?? stageLabelOf(quotation.outcome)}
        statusExtra={STAGE_TONES}
        amount={valueRevision ? formatMoney(valueRevision.total, quotation.currency) : undefined}
        amountLabel={valueRevision ? `Total · R${valueRevision.revision}${valueRevision.status === 'APPROVED' ? ' approved' : ''}` : undefined}
        meta={
          <>
            <Link to={`/g-ops/customers/${quotation.customer.id}`}>{quotation.customer.name}</Link>
            {quotation.contact && ` · ${quotation.contact.name}`}
            {quotation.lead && (
              <>
                {' '}
                · from <Link to={`/g-ops/leads/${quotation.lead.id}`}>{quotation.lead.number}</Link>
              </>
            )}
            {revision?.costing && (
              <>
                {' '}
                · costing{costingsOf(revision).length > 1 ? 's' : ''}{' '}
                {costingsOf(revision).map((c, i) => (
                  <span key={c.id}>
                    {i > 0 && ', '}
                    <Link to={`/g-ops/costing/${c.id}`}>{c.number}</Link>
                  </span>
                ))}
              </>
            )}
            {jobs.map((j) => (
              <span key={j.id}>
                {' '}
                · project <Link to={`/g-ops/projects/${j.id}`}>{j.number}</Link>
              </span>
            ))}
          </>
        }
        actions={
          <>
            {canSubmit && (
              <button
                className={`btn${primary === 'submit' ? ' btn-primary' : ''}`}
                onClick={() =>
                  act(
                    () => api.post(`/quotations/${quotation.id}/revisions/${revision!.id}/submit`, { optionId: chosenOption }),
                    'Submitted for approval',
                  )
                }
              >
                Submit for approval
              </button>
            )}
            {canSend && (
              <button
                className={`btn${primary === 'send' ? ' btn-primary' : ''}`}
                title="Records that the customer has it. Email the PDF as you always have."
                onClick={() => act(() => api.patch(`/quotations/${quotation.id}`, { outcome: 'SUBMITTED' }), 'Marked as sent')}
              >
                Mark as sent
              </button>
            )}
            {canWin && (
              <button
                className={`btn${primary === 'win' ? ' btn-primary' : ''}`}
                title="The customer awarded it: the quotation is confirmed (won), and its job order for Project Management comes next"
                onClick={() => act(() => api.patch(`/quotations/${quotation.id}`, { outcome: 'WON' }), 'Confirmed — won')}
              >
                Mark won
              </button>
            )}
            {canOrder && (
              <button
                className={`btn${primary === 'order' ? ' btn-primary' : ''}`}
                aria-expanded={bookingOrder}
                aria-controls="qd-create-so"
                onClick={() => setBookingOrder((v) => !v)}
                disabled={!hasPricedLine}
                title="Book this quotation in operations — SCORO's Create invoice"
              >
                Create sales order
              </button>
            )}
            {canRequestJobOrder && (
              <Link
                className={`btn${primary === 'jobOrder' ? ' btn-primary' : ''}`}
                to={`/g-ops/job-orders${qs({
                  new: 1,
                  customerId: quotation.customer.id,
                  siteId: quotation.site?.id,
                  quotationId: quotation.id,
                })}`}
              >
                Request job order
              </Link>
            )}
          </>
        }
        print={revision ? `/api/quotations/${quotation.id}/revisions/${revision.id}/pdf${qs({ option: chosenOption })}` : undefined}
        more={[
          // The paper never carries the attached files (2026-11-14): they show what the supplies cost.
          // A project is built by the job order's approval; building one directly stays here for the rare case.
          canCreateProject &&
            approved && {
              label: 'Create project directly',
              hint: `Without a job order — from R${approved.revision}'s costing`,
              to: `/g-ops/projects${qs({ new: 1, costingIds: costingsOf(approved).map((c) => c.id).join(',') || undefined, quotationRevisionId: approved.id })}`,
            },
          // What was sent is not edited; the facts beside it still are.
          quotation.canEdit &&
            !canModify && {
              label: 'Closing date, contact and status…',
              hint: 'The details that are not on the customer’s paper — to change the lines or terms, raise a new revision',
              to: editHref,
            },
          can('gops.quotations.create') &&
            revision && {
              label: 'Duplicate',
              hint: "A new quotation with this one's customer, terms and lines — numbered when you save it",
              to: `/g-ops/quotations/new${qs({ duplicate: quotation.id, revision: revision.id })}`,
            },
          // The sales order's own item, in the same place: the same revision
          // back to draft, no number burned on what the customer never saw.
          quotation.canEdit &&
            pendingLatest && {
              label: 'Pull back to draft',
              hint: 'Withdraw it from the approvers and return it to draft',
              confirm: {
                title: `Pull R${pendingLatest.revision} back to draft?`,
                body: 'It is withdrawn from the approvers — they are told — and nothing can be approved until you submit it again.',
                confirmLabel: 'Pull back',
                tone: 'primary' as const,
                onConfirm: () =>
                  run(
                    () => api.post(`/quotations/${quotation.id}/revisions/${pendingLatest.id}/withdraw`),
                    `R${pendingLatest.revision} pulled back to draft`,
                  ),
              },
            },
          quotation.canEdit &&
            (revision?.status !== 'DRAFT' || sentDraft) &&
            (pendingLatest
              ? {
                  label: 'New revision',
                  hint: `R${pendingLatest.revision} is withdrawn from approval`,
                  confirm: {
                    title: `Raise a new revision of ${quotation.number}?`,
                    body: `R${pendingLatest.revision} is withdrawn from approval — its approvers are told — and the new revision starts as a draft.`,
                    confirmLabel: 'Raise new revision',
                    tone: 'primary' as const,
                    onConfirm: raiseRevision,
                  },
                }
              : { label: 'New revision', hint: 'A draft copy of the latest revision, to change and send again', onSelect: () => void raiseRevision().catch(setError) }),
          editable &&
            revision?.costing && {
              label: 'Fill lines from costing',
              hint: `Replace the lines with ${costingsOf(revision).map((c) => c.number).join(' and ')}'s scope of work`,
              ...(revision.items.length
                ? {
                    confirm: {
                      title: `Replace R${revision.revision}'s lines with ${costingsOf(revision).map((c) => c.number).join(' and ')}'s scope of work?`,
                      body: `The ${revision.items.length} line${revision.items.length === 1 ? '' : 's'} there now are deleted. The costing is not changed.`,
                      confirmLabel: 'Replace lines',
                      onConfirm: fillFromCosting,
                    },
                  }
                : { onSelect: () => void fillFromCosting().catch(setError) }),
            },
          canMarkLost && {
            label: 'Mark lost',
            danger: true,
            confirm: {
              title: `Mark ${quotation.number} lost?`,
              body: 'Its lead moves with it, so the pipeline stays honest. Sales Analytics reports the reasons.',
              confirmLabel: 'Mark lost',
              reason: 'required' as const,
              reasonLabel: 'Why was it lost?',
              // A quotation lost before and reopened offers the reason it was lost with.
              initialReason: quotation.lostReason ?? '',
              onConfirm: (reason: string) => markLost(reason, 'LOST'),
            },
          },
          // Cancel (2026-10-13): the customer dropped it — Lost with its kind,
          // neither won nor lost in a win rate.
          canMarkLost && {
            label: 'Cancel quotation',
            danger: true,
            confirm: {
              title: `Cancel ${quotation.number}?`,
              body: 'The customer dropped it. Its lead moves with it; a win rate counts it as neither won nor lost.',
              confirmLabel: 'Cancel quotation',
              reason: 'required' as const,
              reasonLabel: 'Why was it cancelled?',
              onConfirm: (reason: string) => markLost(reason, 'CANCELLED'),
            },
          },
          canDelete && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${quotation.number}?`,
              body: 'It cannot be undone. A lead left with no quotation steps back to costing or qualified.',
              confirmLabel: 'Delete',
              onConfirm: remove,
            },
          },
          !canDelete &&
            me?.user.isSuperAdmin && {
              label: 'Delete sample with everything on it',
              danger: true,
              confirm: {
                title: `Delete ${quotation.number} and everything on it?`,
                body: `Removes the quotation with its sales orders, job orders and the project built from it${jobs.length ? ` (${jobs.map((j) => j.number).join(', ')})` : ''}. For sample and test data — refused if an invoice, bill, PR, PO, stock issue, claim or advance is filed against the project. It cannot be undone.`,
                confirmLabel: 'Delete everything',
                onConfirm: purge,
              },
            },
        ]}
        modify={canModify ? editHref : undefined}
        confirm={confirm}
      />

      <ErrorBox error={error} />

      {quotation.authorAck?.pending && (
        <div className="card sales-card-gap" role="note">
          <div className="card-head">
            <p>
              <strong>Waiting for {quotation.owner.name} to acknowledge it.</strong> {quotation.authorAck.by ?? 'Somebody else'} raised this quotation in
              their name; it cannot be sent for approval or to the customer until they acknowledge it.
            </p>
            {quotation.authorAck.canAcknowledge && (
              <button className="btn btn-sm btn-primary" onClick={() => act(() => api.post(`/quotations/${quotation.id}/acknowledge`), 'Acknowledged')}>
                Acknowledge
              </button>
            )}
          </div>
        </div>
      )}

      {editable && revision?.importedUnchanged && (
        <div className="card sales-card-gap" role="note">
          <p className="faint">
            Imported from SCORO as it was issued there, so it needs no approval and its PDF is signed by the person who
            prepared it alone. Once a change is saved from Modify, it goes through approval like any other quotation.
          </p>
        </div>
      )}

      {canSubmit &&
        (() => {
          // The route the submit would take — the option's when it is
          // ticked — with who decides each step, named before anybody
          // presses Submit. The submitter is never among them.
          const chosen = chosenOption ? quotation.approvalRoutes?.options.find((o) => o.id === chosenOption)?.route : null;
          const route = chosen ?? quotation.approvalRoutes?.standard;
          const options = quotation.approvalOptions ?? [];
          // A route with no steps: the preparer's role needs nobody (the
          // CEO / President's own quotation) — Submit approves it at once.
          if (route && (!route.steps.length || allHeld(route)) && !options.length) {
            return (
              <div className="card qd-route sales-card-gap" role="note">
                <span className="qd-route-label">
                  {route.steps.length
                    ? `No one else's approval needed — you hold ${route.steps.map((st) => st.name).join(' and ')}, so Submit for approval approves it at once`
                    : 'No approval needed — Submit for approval approves it at once'}
                </span>
              </div>
            );
          }
          if (!route?.steps.length && !options.length) return null;
          return (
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
          );
        })()}
      {bookingOrder && <CreateSalesOrderPanel quotation={quotation} onClose={() => setBookingOrder(false)} />}

      {/*
        SCORO's "Quote details": the same labels in the same two columns, so a
        salesperson coming from SCORO finds each thing where they left it.
      */}
      <section className="card qd-card" aria-labelledby="qd-title">
        <div className="qd-head">
          <h2 id="qd-title" className="card-title qd-title">
            Quote details
          </h2>
        </div>

        <div className="qd-grid">
          <div className="qd-col">
            <dl className="qd-group">
              <Detail label="Quote No.">
                <span className="mono">{quotation.number}</span>
              </Detail>
              {quotation.revisions.length > 0 && (
                <Detail label="Revision">
                  {/* Every revision, newest first. Choosing one shows what was sent then. */}
                  <div className="row qd-revisions">
                    {quotation.revisions.map((r) => (
                      <button
                        key={r.id}
                        className={`btn btn-sm qd-revision${r.id === revision?.id ? ' btn-primary is-selected' : ''}`}
                        onClick={() => setSelected(r.id)}
                        aria-pressed={r.id === revision?.id}
                      >
                        R{r.revision} <StatusBadge status={r.status} extra={REVISION_TONES} />
                      </button>
                    ))}
                  </div>
                </Detail>
              )}
              <Detail label="Date of issue">{revision ? formatDate(revision.createdAt) : null}</Detail>
              <Detail label="Quote name">{quotation.subject}</Detail>
            </dl>

            <dl className="qd-group">
              <Detail label="Customer">
                <Link className="qd-strong" to={`/g-ops/customers/${quotation.customer.id}`}>
                  {quotation.customer.legalName || quotation.customer.name}
                </Link>
                {address && <div className="qd-sub">{address}</div>}
                {quotation.customer.phone && <div className="qd-sub">{quotation.customer.phone}</div>}
              </Detail>
              <Detail label="Contact person">
                {quotation.contact && (
                  <>
                    <span className="qd-strong">{quotation.contact.name}</span>
                    {quotation.contact.position && <span className="qd-sub"> · {quotation.contact.position}</span>}
                    {contactLine && <div className="qd-sub">{contactLine}</div>}
                  </>
                )}
              </Detail>
              {quotation.site && <Detail label="Site">{quotation.site.name}</Detail>}
            </dl>

            <dl className="qd-group">
              <Detail label="Project">
                <ProjectCell approved={approved} jobs={jobs} outcome={quotation.outcome} can={can} />
              </Detail>
              {quotation.lead && (
                <Detail label="Lead">
                  <Link to={`/g-ops/leads/${quotation.lead.id}`}>
                    {quotation.lead.number} — {quotation.lead.companyName}
                  </Link>
                </Detail>
              )}
              {revision?.costing &&
                costingsOf(revision).map((c, i, all) => (
                  <Detail key={c.id} label={all.length > 1 ? `Costing ${i + 1}` : 'Costing'}>
                    <Link to={`/g-ops/costing/${c.id}`}>
                      {c.number} — {c.title}
                    </Link>
                  </Detail>
                ))}
            </dl>

            <dl className="qd-group">
              <Detail label="Comment">{revision?.notes ? <span className="qd-pre">{revision.notes}</span> : null}</Detail>
              {revision?.terms && (
                <Detail label="Terms">
                  <span className="qd-pre">{revision.terms}</span>
                </Detail>
              )}
            </dl>
          </div>

          <div className="qd-col">
            <dl className="qd-group">
              <Detail label="Author">{quotation.owner.name}</Detail>
              {quotation.team && (
                <Detail label="Team">
                  {quotation.team.code} <span className="qd-sub">{quotation.team.name}</span>
                </Detail>
              )}
              <Detail label="Due date">
                {due && revision ? (
                  <>
                    {formatDate(parseDay(due))}{' '}
                    <span className="qd-sub">
                      ({revision.validityDays} day{revision.validityDays === 1 ? '' : 's'})
                    </span>
                  </>
                ) : null}
              </Detail>
              <Detail label="Estimated closing date">{quotation.expectedClosing ? formatDate(quotation.expectedClosing) : null}</Detail>
            </dl>

            <dl className="qd-group">
              <Detail label="Previous status">
                {lastMove ? (
                  <StatusBadge status={stageKeyFor(lastMove.from, quotation.quotationStages)} extra={STAGE_TONES} label={stageLabelOf(lastMove.from)} />
                ) : null}
              </Detail>
              <Detail label="Status">
                <span className="qd-status">
                  {/* The STAGE — the word the board and the list use — with the fine step under it. */}
                  <StatusBadge
                    status={quotation.stage || stageKeyFor(quotation.outcome, quotation.quotationStages)}
                    extra={STAGE_TONES}
                    label={quotation.stageLabel ?? stageLabelOf(quotation.outcome)}
                  />
                  <Stamp at={lastMove?.at ?? quotation.createdAt} by={lastMove?.by} />
                </span>
                <div className="qd-sub qd-step">Step: {outcomeLabel(quotation.outcome)}</div>
                {/* SCORO's days-in-status, as one quiet line rather than a row of tiles. */}
                {((quotation.stages?.length ?? 0) > 0 || quotation.closedInDays != null) && (
                  <div className="qd-sub qd-days">
                    {(quotation.stages ?? [])
                      .map((st) => `${stageLabelOf(st.outcome)} ${dayCount(st.days)}${st.current ? ' so far' : ''}`)
                      .join(' · ')}
                    {quotation.closedInDays != null ? ` · ${quotation.outcome === 'WON' ? 'won' : 'lost'} in ${dayCount(quotation.closedInDays)}` : ''}
                  </div>
                )}
                {canMove && statusMoves.length > 0 && (
                  <div className="qd-status-change">
                    <select
                      aria-label="Change status"
                      aria-describedby="qd-status-hint"
                      value=""
                      onChange={(e) => changeOutcome(e.target.value)}
                    >
                      <option value="">Change status…</option>
                      {statusMoves.map((o) => {
                        const needsApproval = o.value === 'WON' && !standing;
                        return (
                          <option key={o.value} value={o.value} disabled={needsApproval}>
                            {reopening ? `Reopen — ${o.label}` : o.label}
                            {needsApproval ? ' (needs an approved revision)' : ''}
                          </option>
                        );
                      })}
                    </select>
                    <p id="qd-status-hint" className="faint sales-hint">
                      Moving it here also moves its lead, so the pipeline stays honest.
                      {quotation.outcome !== 'WON' && !standing
                        ? ' Won is available once a revision is approved — only the approved revision becomes a project.'
                        : ''}
                    </p>
                  </div>
                )}
              </Detail>
              {quotation.outcome === 'WON' && (
                <Detail label="Date confirmed">
                  <Stamp at={won?.at ?? quotation.decidedAt} by={won?.by} />
                </Detail>
              )}
              {quotation.outcome === 'LOST' && (
                <>
                  <Detail label={quotation.lostKind === 'CANCELLED' ? 'Date cancelled' : 'Date lost'}>
                    <Stamp at={lost?.at ?? quotation.decidedAt} by={lost?.by} />
                  </Detail>
                  <Detail label={quotation.lostKind === 'CANCELLED' ? 'Cancelled because' : 'Lost because'}>{quotation.lostReason}</Detail>
                </>
              )}
              <Detail label="Sent">
                {quotation.submittedAt || sent ? (
                  <span className="qd-status">
                    Yes <Stamp at={sent?.at ?? quotation.submittedAt} by={sent?.by} />
                  </span>
                ) : (
                  'No'
                )}
              </Detail>
            </dl>

            {revision && (
              <dl className="qd-group">
                <Detail label="PR Number">{revision.prNumber}</Detail>
                <Detail label="Payment Terms">{revision.paymentTerms}</Detail>
                <Detail label="Delivery">{revision.delivery}</Detail>
                <Detail label="VAT">
                  {revision.vatRate === 0
                    ? revision.taxKind
                      ? taxText(0, revision.taxKind)
                      : '0% — zero-rated'
                    : `${Number((revision.vatRate * 100).toFixed(2))}% — ${revision.vatInclusive ? 'included in the prices' : 'added on top of the prices'}`}
                </Detail>
                {revision.hideTotal && <Detail label="Hide total">Yes — the PDF prints the lines without the totals</Detail>}
              </dl>
            )}
          </div>
        </div>

      </section>

      {revision && (
        <>
          {revision.status === 'PENDING_APPROVAL' && (
            <div className="alert info">
              Revision {revision.revision} is with the approver. It cannot be edited until they
              decide — ⋯ › Pull back to draft returns it to draft, or raise a new revision if
              something must change; either way it is withdrawn from their queue.
            </div>
          )}
          {revision.status === 'APPROVED' && (
            <div className="alert ok">
              Approved{revision.approvedBy ? ` by ${revision.approvedBy.name}` : ''}
              {revision.approvedAt ? ` on ${formatDateTime(revision.approvedAt)}` : ''}. This is the
              revision a project will be created from.
            </div>
          )}
          {revision.status === 'SUPERSEDED' && (
            <div className="alert info">
              Superseded by a later revision. Kept because it is what the customer was sent.
            </div>
          )}

          {/* Who has this revision, and since when — the one approval rail. */}
          <DecisionNote documentType="quotation" documentId={revision.id} reloadToken={reload} />
          <DocumentApproval documentType="quotation" documentId={revision.id} reloadToken={reload} />

          <div className="card sales-card-gap">
            <div className="card-head">
              <h2 className="card-title">Lines</h2>
            </div>

            {revision.items.length === 0 ? (
              <Empty
                title="No lines yet"
                hint={
                  !editable
                    ? 'Nothing was quoted on this revision.'
                    : revision.costing
                      ? 'Modify to type the lines in, or ⋯ › Fill lines from costing to bring in the scope sections you already priced.'
                      : 'Modify to type the lines in, or to link a costing and fill them from its scope of work.'
                }
              />
            ) : (
              <div className="table-wrap">
                <table className="data quote-lines">
                  <thead>
                    <tr>
                      <th className="sales-col-num">#</th>
                      <th>Group</th>
                      <th className="qd-col-product">Product | Description</th>
                      <th className="right">Qty | Unit</th>
                      <th className="right">Unit price</th>
                      <th className="right">Amount</th>
                      {showCost && <th>Cost &amp; provider</th>}
                      {showCost && <th className="right">Margin</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {displayRows(revision.items).map((row) =>
                      row.kind === 'heading' ? (
                        <tr key={row.key} className="quote-heading-row">
                          <td />
                          <td colSpan={5 + (showCost ? 2 : 0)}>{row.text}</td>
                        </tr>
                      ) : (
                      <tr key={row.item.id}>
                        <td className="mono">{row.n}</td>
                        <td>{row.item.group || <span className="faint">—</span>}</td>
                        <td>
                          {row.item.title && <div className="quote-line-title">{row.item.title}</div>}
                          {row.item.description && <div className="quote-line-desc">{row.item.description}</div>}
                        </td>
                        <td className="right mono">
                          {row.item.quantity} <span className="faint">{row.item.unit}</span>
                        </td>
                        <td className="right mono">{formatMoney(row.item.unitPrice, quotation.currency)}</td>
                        <td className="right mono">{formatMoney(row.item.amount, quotation.currency)}</td>
                        {showCost && (
                          <td>
                            <LineCost item={row.item} currency={quotation.currency} />
                          </td>
                        )}
                        {showCost && (
                          <td className="right mono">
                            {row.item.netMargin == null ? (
                              <span className="faint">—</span>
                            ) : (
                              <>
                                <div className={row.item.netMargin < 0 ? 'quote-negative' : undefined}>{formatMoney(row.item.netMargin, quotation.currency)}</div>
                                <div className="faint">{pct(row.item.netMarginPct)}</div>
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
            )}

            <div className={`quote-summary${showPanel ? '' : ' quote-summary-single'}`}>
              <TotalsBlock revision={revision} currency={quotation.currency} />
              {showPanel && revision.costPanel && <CostPanelBlock panel={revision.costPanel} currency={quotation.currency} />}
              {quotation.canSeeCost && revision.costMakeup && <CostMakeupBlock makeup={revision.costMakeup} />}
            </div>
          </div>

          {(can('gops.sales_orders.view_all') || can('gops.sales_orders.view_own')) && (
            <QuotationSalesOrders
              quotationId={quotation.id}
              quotationNet={Number(valueRevision?.netOfTax ?? valueRevision?.net ?? 0)}
              quotationTotal={Number(valueRevision?.total ?? 0)}
              currency={quotation.currency}
              reloadToken={reload}
            />
          )}

          {quotation.buying && <QuotationBuying quotationId={quotation.id} buying={quotation.buying} onChanged={() => void load()} />}

          {/* Cash on an open or won quotation (2026-10-26), checked against its costing. */}
          <RecordBudgetRequests
            wrapClassName="sales-card-gap"
            record={{ key: 'quotationId', id: quotation.id }}
            open={['OPEN', 'SUBMITTED', 'NEGOTIATION', 'WON'].includes(quotation.outcome)}
          />

          {/* After the related documents, before the activity — every record
              page's place for its files (the audit of 2026-11-13). A PO, a
              drawing, a photo — printed behind the quotation, and copied onto
              every sales order raised from it. */}
          <div className="sales-card-gap">
            <Attachments
              entityType="quotation"
              entityId={quotation.id}
              hint="A purchase order, a drawing, a photo — printed after the quotation, and copied onto the sales order raised from it."
              canEdit={quotation.canEdit || can('gops.sales_orders.create')}
            />
          </div>

          <div className="sales-card-gap">
            <ActivityLog quotationId={quotation.id} canEdit={quotation.canEdit} />
          </div>
        </>
      )}

    </div>
  );
}

/**
 * The sales orders booked from this quotation, listed under it the way SCORO
 * lists a quote's invoices (2026-10-07, the owner's call). The list is the
 * ordinary `/sales-orders?quotationId=` query, so it shows exactly what the
 * reader may open there — a `view_own` holder sees only their own.
 */
function QuotationSalesOrders({
  quotationId,
  quotationNet,
  quotationTotal,
  currency,
  reloadToken,
}: {
  quotationId: string;
  /** The quotation before VAT — what an invoice's share of it is measured against. */
  quotationNet: number;
  quotationTotal: number;
  currency: string;
  reloadToken: number;
}) {
  const [rows, setRows] = useState<SalesOrderRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { can } = useAuth();
  const navigate = useNavigate();
  // Invoicing several orders on ONE S.I. (2026-11-14, the owner's call: "A + A
  // + B = progress billing 65% — request an invoice by batch, in a single
  // S.I."): tick the orders, set what to bill of each, raise one request.
  const [picked, setPicked] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [askError, setAskError] = useState<unknown>(null);
  const mayAsk = can('gfin.invoice_requests.create');
  const round = (n: number) => Math.round(n * 100) / 100;
  const leftOf = (r: SalesOrderRow) => Math.max(0, round(r.net - (r.invoiced ?? 0)));
  const billable = (r: SalesOrderRow) => r.status === 'ISSUED' && leftOf(r) > 0;
  const chosen = (rows ?? []).filter((r) => picked.includes(r.id) && billable(r));
  const amountOf = (r: SalesOrderRow) => Number(amounts[r.id] ?? leftOf(r)) || 0;
  const askTotal = round(chosen.reduce((n, r) => n + amountOf(r), 0));
  const askProblem = chosen.find((r) => amountOf(r) <= 0 || amountOf(r) > leftOf(r) + 0.005);

  async function raise() {
    if (!chosen.length || askProblem) return;
    setBusy(true);
    setAskError(null);
    try {
      const body =
        chosen.length === 1
          ? { salesOrderId: chosen[0].id, grossAmount: amountOf(chosen[0]) }
          : { salesOrderId: chosen[0].id, orders: chosen.map((r) => ({ salesOrderId: r.id, grossAmount: amountOf(r) })) };
      const made = await api.post<{ id: string }>('/invoice-requests', body);
      navigate(`/g-fin/invoice-requests/${made.id}`);
    } catch (err) {
      setAskError(err);
      setBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    api
      .get<{ rows: SalesOrderRow[] }>(`/sales-orders${qs({ quotationId, pageSize: 100, sort: 'number', dir: 'asc' })}`)
      .then((r) => alive && setRows(r.rows))
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
  }, [quotationId, reloadToken]);

  // Booked is what live orders carry; a cancelled order books nothing. An
  // order's lines that answer no line of this quotation are ADDITIONAL to it
  // (2026-11-14: a follow-on booked by another salesperson, an add-on) — said
  // apart, so the quotation's own figure is never overstated.
  const live = (rows ?? []).filter((r) => r.status !== 'CANCELLED');
  const sum = (pick: (r: SalesOrderRow) => number) => Math.round(live.reduce((n, r) => n + pick(r), 0) * 100) / 100;
  const booked = sum((r) => r.fromQuotation ?? r.total);
  const additional = sum((r) => r.additional ?? 0);
  const outstanding = Math.max(0, Math.round((quotationTotal - booked) * 100) / 100);
  const over = Math.round((booked - quotationTotal) * 100) / 100;

  return (
    <div className="card sales-card-gap">
      <div className="card-head">
        <h2 className="card-title">Sales orders</h2>
      </div>
      {rows && rows.length > 0 && (
        <div className="so-sum" aria-label="Booking against the quotation">
          <dl>
            <dt>Quotation total</dt>
            <dd className="mono">{formatMoney(quotationTotal, currency)}</dd>
          </dl>
          <dl>
            <dt>Booked from this quotation ({live.length} order{live.length === 1 ? '' : 's'})</dt>
            <dd className="mono">{formatMoney(booked, currency)}</dd>
          </dl>
          {additional > 0 && (
            <dl>
              <dt>Additional orders — not in the quotation</dt>
              <dd className="mono">{formatMoney(additional, currency)}</dd>
            </dl>
          )}
          <dl>
            <dt>Not booked yet</dt>
            <dd className="mono">{formatMoney(outstanding, currency)}</dd>
          </dl>
          <dl>
            <dt>Invoiced (before VAT)</dt>
            <dd className="mono">{formatMoney(sum((r) => r.invoiced ?? 0), currency)}</dd>
          </dl>
          <dl>
            <dt>Left to invoice (before VAT)</dt>
            <dd className="mono">{formatMoney(sum((r) => (r.status === 'ISSUED' ? leftOf(r) : 0)), currency)}</dd>
          </dl>
        </div>
      )}
      {rows && rows.length > 0 && over <= 1 && outstanding > 1 && (
        <p className="faint">
          {formatMoney(outstanding, currency)} of this quotation is not booked by a sales order yet — the orders must add up to the quotation before it is
          fully invoiced.
        </p>
      )}
      {mayAsk && (rows ?? []).some(billable) && !asking && (
        <div className="row">
          <button type="button" className="btn btn-sm btn-primary" disabled={!chosen.length} onClick={() => setAsking(true)}>
            {chosen.length > 1 ? `Request one invoice for ${chosen.length} orders` : chosen.length === 1 ? 'Request invoice for 1 order' : 'Request invoice'}
          </button>
          <span className="faint">
            {chosen.length ? 'One request, one approval, one S.I. — a line per order.' : 'Tick the issued orders to bill together on one S.I., then press this.'}
          </span>
        </div>
      )}
      {asking && (
        <section className="card" aria-label="Request one invoice">
          <h3 className="card-title">One invoice for {chosen.length === 1 ? '1 sales order' : `${chosen.length} sales orders`}</h3>
          <ErrorBox error={askError} />
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Sales order</th>
                  <th>Booked by</th>
                  <th className="num">Left to invoice</th>
                  <th className="num">Bill now (before VAT)</th>
                </tr>
              </thead>
              <tbody>
                {chosen.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.number}</td>
                    <td>
                      {r.owner.name}
                      {r.team ? <span className="faint"> · {r.team.code}</span> : null}
                    </td>
                    <td className="num mono">{formatMoney(leftOf(r), currency)}</td>
                    <td className="num">
                      <NumberInput
                        kind="money"
                        aria-label={`Bill now of ${r.number}`}
                        value={amounts[r.id] ?? String(leftOf(r))}
                        min={0.01}
                        max={leftOf(r)}
                        onChange={(e) => setAmounts((a) => ({ ...a, [r.id]: e.target.value }))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>
                    This invoice, before VAT
                    {quotationNet > 0 && <span className="faint"> — {round((askTotal / quotationNet) * 100)}% of the quotation</span>}
                  </td>
                  <td className="num mono">{formatMoney(askTotal, currency)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {askProblem && <p className="alert warn">Bill between 0.01 and what is left of {askProblem.number}.</p>}
          <p className="faint">
            It is saved as a draft request and opened: check it there, then Submit for approval. Once approved it becomes one invoice in Accounts Receivable,
            and each order is credited to whoever booked it.
          </p>
          <div className="panel-foot">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy || !chosen.length || !!askProblem} onClick={() => void raise()}>
              {busy ? 'Saving…' : 'Create invoice request'}
            </button>
          </div>
        </section>
      )}
      {over > 1 && (
        <p className="alert warn" role="alert">
          Its orders book {formatMoney(over, currency)} more than the quotation is worth. Check for an order entered twice — or cancel the one that should
          not stand.
        </p>
      )}
      <ErrorBox error={error} />
      {rows === null && !error ? (
        <Loading />
      ) : !rows?.length ? (
        <Empty title="No sales order yet" hint="Nothing has been booked from this quotation — Create sales order, above, books it." />
      ) : (
        <div className="table-wrap">
          <table className="data so-table">
            <thead>
              <tr>
                {mayAsk && <th aria-label="Bill together" />}
                <th>Number</th>
                <th>Date</th>
                <th>Status</th>
                <th>Customer PO</th>
                <th className="num">Total</th>
                <th className="num">Invoiced</th>
                <th className="num">Left to invoice</th>
                <th>Booked by</th>
                <th>Team</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  {mayAsk && (
                    <td>
                      {billable(r) && (
                        <input
                          type="checkbox"
                          aria-label={`Bill ${r.number} on this invoice`}
                          checked={picked.includes(r.id)}
                          onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))}
                        />
                      )}
                    </td>
                  )}
                  <td>
                    <Link className="mono" to={`/g-ops/sales-orders/${r.id}`}>
                      {r.number}
                    </Link>
                  </td>
                  <td>{formatDate(r.orderDate)}</td>
                  <td>
                    <StatusBadge status={r.status} extra={SO_TONES} />
                  </td>
                  <td>{r.poNumber ?? <span className="faint">—</span>}</td>
                  <td className="num mono">
                    {formatMoney(r.total, currency)}
                    {r.status !== 'CANCELLED' && (r.additional ?? 0) > 0 && (
                      <div className="faint">{(r.fromQuotation ?? 0) > 0 ? `${formatMoney(r.additional, currency)} additional` : 'additional'}</div>
                    )}
                  </td>
                  <td className="num mono">
                    {(r.invoiced ?? 0) > 0 ? formatMoney(r.invoiced, currency) : <span className="faint">—</span>}
                    {r.invoiceNumbers?.length ? <div className="faint">{r.invoiceNumbers.join(', ')}</div> : null}
                  </td>
                  <td className="num mono">{r.status === 'ISSUED' ? formatMoney(leftOf(r), currency) : <span className="faint">—</span>}</td>
                  <td>{r.owner.name}</td>
                  <td>{r.team?.code ?? <span className="faint">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Who carries a line's cost, and what it is — the cost column's cell. */
function LineCost({ item, currency }: { item: Item; currency: string }) {
  const who = item.providerUser
    ? { kind: 'In-house', name: item.providerUser.name }
    : item.providerSupplier
      ? { kind: 'Supplier', name: item.providerSupplier.name }
      : null;
  if (item.costAmount == null && !who) return <span className="faint">not costed</span>;
  return (
    <div className="quote-line-cost">
      <div className="mono">{item.costAmount == null ? '—' : formatMoney(item.costAmount, currency)}</div>
      {who && (
        <div className="faint">
          {who.kind} · {who.name}
        </div>
      )}
      {item.costNote && <div className="faint quote-line-desc">{item.costNote}</div>}
    </div>
  );
}

/**
 * SCORO's totals: subtotal, the discount, the sum without tax, the tax and the
 * total. Read only — the discount is changed with the rest of the draft through
 * Modify, where the discount calculator is. The figures are the server's — it
 * recomputes them on every save with the one `quotationTotals`.
 */
function TotalsBlock({ revision, currency }: { revision: Revision; currency: string }) {
  const rate = revision.taxKind ? taxText(revision.vatRate, revision.taxKind) : `${(revision.vatRate * 100).toFixed(0)}%`;
  return (
    <dl className="quote-totals" aria-label="Totals">
      <div>
        <dt>Subtotal</dt>
        <dd className="mono">{formatMoney(revision.subtotal, currency)}</dd>
      </div>
      <div>
        <dt>{`Discount ${revision.discountPct ? `${revision.discountPct}%` : ''}`}</dt>
        <dd className="mono">{revision.discountAmount > 0 ? `−${formatMoney(revision.discountAmount, currency)}` : formatMoney(0, currency)}</dd>
      </div>
      <div>
        <dt>Sum without tax</dt>
        <dd className="mono">{formatMoney(revision.netOfTax ?? revision.net, currency)}</dd>
      </div>
      <div>
        <dt>{revision.vatInclusive ? `Tax included (${rate})` : `Tax (${rate})`}</dt>
        <dd className="mono">{formatMoney(revision.vatAmount, currency)}</dd>
      </div>
      <div className="quote-totals-grand">
        <dt>Total</dt>
        <dd className="mono">{formatMoney(revision.total, currency)}</dd>
      </div>
    </dl>
  );
}

/** SCORO's right-hand panel: cost and margin, in-house against outsourced. */
export interface CostMakeup {
  costings: { number: string; scope: string; supply: number; installation: number; leftOut: number }[];
  supply: number;
  installation: number;
  supplierLines: number;
  lineCost: number;
  doubleCount: boolean;
}

/**
 * Where the cost comes from (2026-11-14): equipment (A) against installation
 * (B), costing by costing, beside the equipment sales quotes on its own
 * lines. Internal — the customer's paper never carries it. Costings are in
 * pesos, as costed.
 */
function CostMakeupBlock({ makeup }: { makeup: CostMakeup }) {
  return (
    <div className="card qd-makeup" role="group" aria-label="Cost make-up">
      <h3 className="card-title">Cost make-up — internal, never printed</h3>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>From</th>
              <th className="right">Equipment (A)</th>
              <th className="right">Installation (B)</th>
            </tr>
          </thead>
          <tbody>
            {makeup.costings.map((c) => (
              <tr key={c.number}>
                <td>
                  <span className="mono">{c.number}</span>
                  <div className="faint">
                    {c.scope === 'INSTALLATION'
                      ? `Installation only${c.leftOut > 0 ? ` — its ${formatMoney(c.leftOut)} of equipment is left out` : ''}`
                      : 'Counts whole'}
                  </div>
                </td>
                <td className="right mono">{c.scope === 'INSTALLATION' ? '—' : formatMoney(c.supply)}</td>
                <td className="right mono">{formatMoney(c.installation)}</td>
              </tr>
            ))}
            <tr>
              <td>
                Supplier lines on this quotation
                <div className="faint">Equipment sales quotes itself</div>
              </td>
              <td className="right mono">{formatMoney(makeup.supplierLines)}</td>
              <td className="right mono">—</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>Together</td>
              <td className="right mono">{formatMoney(makeup.supply + makeup.supplierLines)}</td>
              <td className="right mono">{formatMoney(makeup.installation)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {makeup.doubleCount && (
        <p className="alert warn" role="alert">
          Check the equipment is not counted twice: a costing counted whole already holds equipment, and this quotation also has lines costed from a
          supplier. If sales quotes the equipment, set that costing to “Installation only” under Modify.
        </p>
      )}
    </div>
  );
}

export function CostPanelBlock({ panel, currency = 'PHP' }: { panel: CostPanel; currency?: string }) {
  const row = (label: string, value: number, share: number | null, strong = false) => (
    <div className={strong ? 'quote-totals-grand' : undefined}>
      <dt>{label}</dt>
      <dd className="mono">
        <span className={value < 0 ? 'quote-negative' : undefined}>{formatMoney(value, currency)}</span>{' '}
        <span className="faint">{pct(share)}</span>
      </dd>
    </div>
  );
  return (
    <div className="quote-cost-panel">
      <h4 className="quote-panel-title">Cost and margin</h4>
      <dl className="quote-totals">
        {row('Total cost', panel.totalCost, panel.totalCostPct)}
        {row('In-house cost', panel.inHouseCost, panel.inHouseCostPct)}
        {row('Outsourced cost', panel.outsourcedCost, panel.outsourcedCostPct)}
        {panel.unassignedCost > 0 && row('Unassigned cost', panel.unassignedCost, null)}
        {row('Total margin', panel.totalMargin, panel.totalMarginPct, true)}
        {row('In-house margin', panel.inHouseMargin, panel.inHouseMarginPct)}
        {row('Outsourced margin', panel.outsourcedMargin, panel.outsourcedMarginPct)}
      </dl>
      <p className="faint sales-hint">
        {panel.costedLines} of {panel.lineCount} line{panel.lineCount === 1 ? '' : 's'} costed. Percentages
        are of the sum without tax. Internal — never printed.
      </p>
    </div>
  );
}

type JobRef = { id: string; number: string; name: string; status: string };

/**
 * SCORO's Project row. A quotation that became a project links to it; a won
 * one not yet delivered says "Create project" (in the header) builds it from
 * the approved revision's costing; before that the row says when a project
 * becomes possible — so a won quotation waiting on somebody reads differently
 * from one already delivered.
 */
function ProjectCell({
  approved,
  jobs,
  outcome,
  can,
}: {
  approved: Revision | null;
  jobs: JobRef[];
  outcome: string;
  can: (permission: string) => boolean;
}) {
  if (jobs.length > 0) {
    return (
      <>
        {jobs.map((j, i) => (
          <span key={j.id}>
            {i > 0 && ', '}
            <Link to={`/g-ops/projects/${j.id}`} className="mono">
              {j.number}
            </Link>{' '}
            {j.name} <StatusBadge status={j.status} />
          </span>
        ))}
        <div className="qd-sub">It stays won while the project exists.</div>
      </>
    );
  }
  if (outcome !== 'WON') return <span className="faint">Created once the quotation is won</span>;
  if (!approved) return <span className="faint">No revision is approved, so there is nothing to build a project from yet</span>;
  if (!can('gops.projects.create')) return <span className="faint">Won — waiting for a project to be created</span>;
  return (
    <>
      <span className="faint">Not created yet — Create project, above, builds it</span>
      <div className="qd-sub">
        R{approved.revision} is the approved revision — its costing carries the budget and the schedule of values
        into the project.
      </div>
    </>
  );
}

/** A SCORO label / value line: "Quote No.:  0012609061". An empty value reads as a dash. */
function Detail({ label, children }: { label: string; children?: ReactNode }) {
  const empty = children === null || children === undefined || children === '' || children === false;
  return (
    <div className="qd-row">
      <dt>{label}:</dt>
      <dd>{empty ? <span className="faint">—</span> : children}</dd>
    </div>
  );
}

/** "Sep 28, 2026, 02:28 PM | RA" — when a status was set, and by whom, as SCORO shows it. */
function Stamp({ at, by }: { at: string | null | undefined; by?: { name: string } | null }) {
  if (!at) return null;
  return (
    <span className="qd-stamp">
      {formatDateTime(at)}
      {by && (
        <>
          {' '}
          <span aria-hidden="true">|</span>{' '}
          <span title={by.name} aria-hidden="true">
            {initials(by.name)}
          </span>
          <span className="visually-hidden">by {by.name}</span>
        </>
      )}
    </span>
  );
}

const outcomeLabel = (o: string) => OUTCOMES.find((x) => x.value === o)?.label ?? o;
const dayCount = (n: number) => `${n} day${n === 1 ? '' : 's'}`;



interface BookingLineRow {
  id: string;
  group: string | null;
  title: string | null;
  description: string;
  isHeading: boolean;
  quantity: number;
  unit: string;
  unitPrice: number;
  amount: number;
  booked: number;
  available: number;
}

interface BookingData {
  quotationId: string;
  number: string;
  subject: string;
  revisionId: string;
  revision: number;
  revisionStatus: string;
  discountPct: number;
  vatRate: number;
  vatInclusive: boolean;
  net: number;
  total: number;
  bookedNet: number;
  availableNet: number;
  lines: BookingLineRow[];
}

/**
 * "Create Sales Order", in the page (no dialog): one choice, SCORO's
 * "Transfer all details" (2026-10-07, the owner's call) — the order books
 * what is left of every line of the quotation's VALUE revision, and a second
 * order later books what is left after that. What is left is the server's
 * figure (`/sales-orders/booking`); a line booked in part is adjusted on the
 * order itself, in the editor, and the create route refuses to book what is
 * not there.
 */
function CreateSalesOrderPanel({ quotation, onClose }: { quotation: QuotationDetail; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [booking, setBooking] = useState<BookingData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    api
      .get<BookingData>(`/sales-orders/booking${qs({ quotationId: quotation.id })}`)
      .then((b) => alive && setBooking(b))
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
  }, [quotation.id]);

  async function proceed() {
    setBusy(true);
    setError(null);
    try {
      const made = await api.post<{ id: string; number: string }>('/sales-orders', { quotationId: quotation.id, mode: 'all' });
      toast('ok', `Sales order ${made.number} created`);
      navigate(`/g-ops/sales-orders/${made.id}/edit`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const lines = booking?.lines.filter((l) => !l.isHeading) ?? [];
  const left = lines.filter((l) => l.available > 0);
  const nothingLeft = !!booking && left.length === 0;
  const partial = lines.some((l) => l.booked > 0 && l.available > 0);
  const net = booking?.availableNet ?? 0;
  const total = booking ? (booking.vatInclusive ? net : Math.round(net * (1 + booking.vatRate) * 100) / 100) : 0;

  return (
    <div id="qd-create-so" className="card qd-route so-create sales-card-gap" role="group" aria-label="Create sales order">
      <ErrorBox error={error} />
      {!booking && !error && <Loading />}
      {booking && (
        <>
          <p className="qd-route-label">
            Transfer all details: books R{booking.revision}
            {booking.revisionStatus === 'APPROVED' ? '' : ' (no revision is approved yet — the latest is used)'} in operations. A second
            order on this quotation gets a .1, .2 number.
          </p>
          {nothingLeft ? (
            <p>Everything on this quotation is already on a sales order. Cancel an order to give its lines back.</p>
          ) : (
            <dl className="so-sum">
              <div>
                <dt>Lines</dt>
                <dd>
                  {left.length} of {lines.length}
                  {partial ? ' (some in part)' : ''}
                </dd>
              </div>
              <div>
                <dt>Sum without tax</dt>
                <dd className="mono">{formatMoney(net, quotation.currency)}</dd>
              </div>
              <div>
                <dt>Total ({booking.vatInclusive ? 'VAT included' : 'with VAT'})</dt>
                <dd className="mono">{formatMoney(total, quotation.currency)}</dd>
              </div>
              {booking.bookedNet > 0 && (
                <div>
                  <dt>Already booked</dt>
                  <dd className="mono">{formatMoney(booking.bookedNet, quotation.currency)}</dd>
                </div>
              )}
            </dl>
          )}
          <div className="row so-create-actions">
            <button className="btn btn-sm" onClick={onClose} disabled={busy}>
              {nothingLeft ? 'Close' : 'Cancel'}
            </button>
            {!nothingLeft && (
              <button className="btn btn-primary btn-sm" onClick={() => void proceed()} disabled={busy}>
                {busy ? 'Creating…' : 'Proceed'}
              </button>
            )}
          </div>
        </>
      )}
      {!!error && !booking && (
        <button className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      )}
    </div>
  );
}
