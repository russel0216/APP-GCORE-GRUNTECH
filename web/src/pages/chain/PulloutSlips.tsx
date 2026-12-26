import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs, openPdf } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DataList, type Column } from '../../components/DataList';
import { Empty, ErrorBox, Field, Loading, StatusBadge, formatDate, formatMoney, useToast } from '../../components/ui';
import { Stat } from '../../components/charts';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import { ApprovalStepper, DocumentApproval, DecisionNote, allHeld, previewSteps, type PreviewRoute } from '../../components/ApprovalStepper';
import { Attachments } from '../../components/Attachments';
import { NumberInput } from '../../components/NumberInput';
import { PersonSelect, usePeople } from '../../components/People';
import { useBackLink, useUnsavedChanges } from '../../components/Navigation';
import { SearchSelect } from '../../components/SearchSelect';

/**
 * Pull-out slips — the INTERNAL release slip (2026-10-14, then the owner's
 * pull-out slip form of 2026-10-15: "internal, allowing the warehouse to
 * release the item; no customer involved"). Stock leaves a warehouse against
 * an issued sales order, an approved project request, or no source document
 * at all (a supplier return, testing, a repair — with the reason). The slip
 * says what it is for, who asked for it (their manager approves), the
 * references written on it, the authorized person or courier, where it goes
 * and when it is expected back, and each line's serial and condition.
 *
 * The list, the slip page (`/new?salesOrder=`, `?request=` or `?kind=other`;
 * `/:id/edit` on a draft) and the record page; the API is `routes/pullouts.ts`.
 */

export const PULLOUT_TONES = { PULLED_OUT: 'ok', PENDING_APPROVAL: 'warn' } as const;

type Kind = 'SALES_ORDER' | 'PURCHASE_REQUEST' | 'OTHER' | 'PROJECT_STOCK';

interface PulloutRow {
  id: string;
  number: string;
  kind: Kind;
  status: string;
  pulloutDate: string;
  receivedByName: string | null;
  purpose: string;
  purposeLabel: string;
  destination: string | null;
  salesOrder: { id: string; number: string; customer: { name: string } } | null;
  request: { id: string; number: string } | null;
  job: { id: string; number: string; name: string } | null;
  warehouse: { id: string; name: string };
  preparedBy: { id: string; name: string };
  requestedBy: { id: string; name: string };
  lineCount: number;
  quantity: number;
}

/** The purposes, as the API prints them — for the list's filter before anything loads. */
const PURPOSE_OPTIONS = [
  { value: 'SALES_ORDER', label: 'Sales order fulfilment' },
  { value: 'PROJECT_USE', label: 'Project / site use' },
  { value: 'SITE_INSTALLATION', label: 'Site installation' },
  { value: 'TESTING_AUDIT', label: 'Testing / audit' },
  { value: 'REPAIR_SERVICE', label: 'Repair / service' },
  { value: 'WARRANTY_CLAIM', label: 'Warranty claim' },
  { value: 'SUPPLIER_RETURN', label: 'Supplier return' },
  { value: 'OTHER', label: 'Other' },
];

export function PulloutSlips() {
  const { can } = useAuth();
  const navigate = useNavigate();

  const columns: Column<PulloutRow>[] = [
    { key: 'number', label: 'Number', sortKey: 'number', width: '160px', render: (r) => <span className="mono">{r.number}</span> },
    {
      key: 'against',
      label: 'For',
      render: (r) =>
        r.salesOrder ? (
          <div>
            <div className="mono">{r.salesOrder.number}</div>
            <div className="faint">Sales order</div>
          </div>
        ) : r.request ? (
          <div>
            <div className="mono">{r.request.number}</div>
            <div className="faint">Purchase request</div>
          </div>
        ) : r.kind === 'PROJECT_STOCK' ? (
          <span className="faint">Goods bought for {r.job?.number ?? 'the project'}</span>
        ) : (
          <span className="faint">Something else</span>
        ),
    },
    { key: 'purpose', label: 'Purpose', render: (r) => r.purposeLabel },
    {
      key: 'destination',
      label: 'Destination',
      render: (r) => r.destination ?? (r.job ? `${r.job.number} — ${r.job.name}` : <span className="faint">—</span>),
    },
    { key: 'warehouse', label: 'From', render: (r) => r.warehouse.name },
    { key: 'pulloutDate', label: 'Date', sortKey: 'pulloutDate', render: (r) => formatDate(r.pulloutDate) },
    { key: 'lines', label: 'Lines', align: 'right', render: (r) => r.lineCount },
    { key: 'requestedBy', label: 'Requested by', render: (r) => r.requestedBy.name },
    { key: 'receivedBy', label: 'Courier / received by', render: (r) => r.receivedByName ?? <span className="faint">—</span>, optional: true },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} extra={PULLOUT_TONES} /> },
  ];

  return (
    <div>
      {/* The open tab names the screen (2026-11-17, the owner's call): the heading is for screen readers alone. */}
      <h1 className="visually-hidden">Pull-out Slips</h1>
      <DataList<PulloutRow>
        printButton
        exportable={false}
        listKey="pullout-slips"
        endpoint="/pullout-slips"
        printPath="/api/pullout-slips/pdf"
        reportPath="/g-chain/reports?kind=pullout"
        columns={columns}
        rowKey={(r) => r.id}
        searchPlaceholder="Search number, document, destination, courier…"
        onRowClick={(r) => navigate(`/g-chain/pullout-slips/${r.id}`)}
        emptyTitle="No pull-out slips yet"
        emptyHint="Raise one for goods bought for a project, company stock for a project, a sales order, or something else."
        selectable
        filters={[
          {
            key: 'status',
            label: 'Status',
            options: [
              { value: 'DRAFT', label: 'Draft' },
              { value: 'PENDING_APPROVAL', label: 'Pending approval' },
              { value: 'PULLED_OUT', label: 'Pulled out' },
              { value: 'CANCELLED', label: 'Cancelled' },
            ],
          },
          {
            key: 'kind',
            label: 'For',
            options: [
              { value: 'PROJECT_STOCK', label: 'Goods bought for a project' },
              { value: 'PURCHASE_REQUEST', label: 'Company stock for a project' },
              { value: 'SALES_ORDER', label: 'Goods for a sales order' },
              { value: 'OTHER', label: 'Something else' },
            ],
          },
          { key: 'purpose', label: 'Purpose', options: PURPOSE_OPTIONS },
        ]}
        summary={(raw, total) => {
          const sum = raw as { pending?: number; pulledOut?: number; drafts?: number };
          return (
            <>
              <Stat label="Pull-out slips" value={total} />
              <Stat label="Waiting for approval" value={sum.pending ?? 0} to="/g-chain/pullout-slips?status=PENDING_APPROVAL" />
              <Stat label="Pulled out" value={sum.pulledOut ?? 0} to="/g-chain/pullout-slips?status=PULLED_OUT" />
              <Stat label="Drafts" value={sum.drafts ?? 0} accent="quiet" to="/g-chain/pullout-slips?status=DRAFT" />
            </>
          );
        }}
        actions={
          can('gchain.pullout_slips.create') ? (
            <button className="btn btn-primary btn-sm" onClick={() => navigate('/g-chain/pullout-slips/new')}>
              + New pull-out slip
            </button>
          ) : null
        }
      />
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
//  THE SLIP PAGE
// ════════════════════════════════════════════════════════════════════

interface SourceLine {
  id: string;
  title: string;
  description: string;
  partNumber: string | null;
  unit: string;
  quantity: number;
  left: number;
  itemId: string | null;
  /** A request line's own budget line. */
  costCategoryId?: string | null;
  /** A service line — nothing on a shelf; left unticked at the foot (2026-11-25). */
  service?: boolean;
  /** The parts the same product left as last time, per unit of the line (2026-11-25). */
  parts?: { itemId: string; perUnit: number }[] | null;
}

interface StockItem {
  id: string;
  code: string;
  partNumber: string | null;
  brand: string | null;
  name: string;
  unit: string;
  available: number;
  /** Bought for the sales order and held for it at this warehouse (2026-10-21). */
  orderStock?: boolean;
  /** The item's usual budget line — where a project's row starts (2026-12-25). */
  costCategoryId?: string | null;
}

interface SourceData {
  source: {
    kind: Kind;
    salesOrderId: string | null;
    requestId: string | null;
    number: string;
    label: string;
    job: { id: string; number: string; name: string } | null;
    owner: { id: string; name: string } | null;
    poReference: string | null;
    drReference: string | null;
    lines: SourceLine[];
  };
  purposes: { key: string; label: string; noSource: boolean }[];
  /** For a project's own goods: where they are, "Delivered to site" first, with how many items each place holds. */
  warehouses: { id: string; code: string; name: string; isSite?: boolean; items?: number }[];
  items: StockItem[];
  /** The project budget lines a row may be charged to. */
  categories?: { id: string; name: string }[];
  /** A project request: goods already bought for its project, kept apart as its own stock (2026-11-06). */
  projectHolds?: { items: number; itemIds: string[]; places: string[] } | null;
}

interface Pick {
  include: boolean;
  itemId: string;
  quantity: string;
  serialNo: string;
  condition: string;
}
/** One shelf item going out for a source line — a lot may leave as several (2026-11-25). */
interface Part {
  key: string;
  itemId: string;
  quantity: string;
  serialNo: string;
  condition: string;
  /** The budget line picked; blank follows the item's own. */
  costCategoryId: string;
}
/** A source line on the slip: ticked or not, how much of it this slip completes, and its parts. */
interface LinePick {
  include: boolean;
  covers: string;
  parts: Part[];
}
let partSeq = 0;
const newPart = (itemId = '', quantity = '', condition = 'Brand new'): Part => ({ key: `p${++partSeq}`, itemId, quantity, serialNo: '', condition, costCategoryId: '' });
const round3 = (n: number) => String(Math.round(n * 1000) / 1000);
/** What a line starts with: the parts it left in last time, scaled to what is left, else the item its part number names. */
const startPick = (l: SourceLine): LinePick => ({
  include: l.left > 0 && !l.service,
  covers: String(l.left),
  parts: l.parts?.length ? l.parts.map((pt) => newPart(pt.itemId, round3(pt.perUnit * l.left))) : [newPart(l.itemId ?? '', String(l.left))],
});

interface FreeLine {
  key: string;
  itemId: string;
  quantity: string;
  serialNo: string;
  condition: string;
  /** The budget line picked; blank follows the item's own. */
  costCategoryId: string;
}

/** The conditions a line usually leaves in; anything else may be typed. */
const CONDITIONS = ['Brand new', 'Good', 'Calibrated', 'Used — good', 'For repair', 'For return'];

let freeSeq = 0;
const blankFree = (): FreeLine => ({ key: `f${++freeSeq}`, itemId: '', quantity: '', serialNo: '', condition: '', costCategoryId: '' });

type Header = {
  warehouseId: string;
  pulloutDate: string;
  purpose: string;
  requestedById: string;
  receivedByName: string;
  courierCompany: string;
  courierContact: string;
  vehicle: string;
  destination: string;
  poReference: string;
  drReference: string;
  returnBy: string;
  reason: string;
  notes: string;
  /** A slip with no source document may charge a project (2026-10-22) — required for project / site use. */
  jobId: string;
};
const BLANK: Header = {
  jobId: '',
  warehouseId: '',
  pulloutDate: '',
  purpose: '',
  requestedById: '',
  receivedByName: '',
  courierCompany: '',
  courierContact: '',
  vehicle: '',
  destination: '',
  poReference: '',
  drReference: '',
  returnBy: '',
  reason: '',
  notes: '',
};

/**
 * The four kinds of pull-out, in words anyone can follow (2026-11-06, the
 * owner's call: "make it user friendly and anyone can follow"). Each names the
 * SHELF the goods come off, not the document behind it.
 */
type PickKind = 'SALES_ORDER' | 'PURCHASE_REQUEST' | 'PROJECT_STOCK';
const CHOICES: { kind: PickKind | 'OTHER'; title: string; text: string }[] = [
  {
    kind: 'PROJECT_STOCK',
    title: 'Goods bought for a project',
    text: 'Materials purchased for a project — kept in the warehouse, or delivered to site. Already charged to the project, so nothing is charged again.',
  },
  {
    kind: 'PURCHASE_REQUEST',
    title: 'Company stock for a project',
    text: 'The project takes items the company already has on its shelf, instead of buying them. Choose the project, or its approved purchase request. The project is charged.',
  },
  {
    kind: 'SALES_ORDER',
    title: 'Goods for a sales order',
    text: 'Items for a customer’s issued sales order. The order shows what went out; a line sold as one lot may leave as several parts.',
  },
  {
    kind: 'OTHER',
    title: 'Something else',
    text: 'A supplier return, testing, a repair, a loan to site — you say why. Not for a sales order: nothing would be recorded against the order.',
  },
];

/** How a pull-out goes, start to finish — shown on the first step and over the form. */
function PulloutSteps({ at }: { at: 1 | 2 }) {
  const steps = ['What is it for?', 'Who takes it, and where', 'Tick the items', 'Save, then submit for approval'];
  return (
    <ol className="po-steps" aria-label="How a pull-out slip goes">
      {steps.map((t, n) => (
        <li key={t} className={n + 1 < at ? 'is-done' : n + 1 === at || (at === 2 && n > 0) ? 'is-now' : ''}>
          <span className="po-step-no">{n + 1}</span>
          {t}
        </li>
      ))}
    </ol>
  );
}

/** Asks what a new slip is for — then which project, request or order. */
function PickSource({ onPick, onNone, start }: { onPick: (kind: PickKind | 'PROJECT', id: string) => void; onNone: () => void; start?: PickKind }) {
  const [kind, setKind] = useState<PickKind>(start ?? 'PROJECT_STOCK');
  const [term, setTerm] = useState('');
  type Row = { id: string; number: string; label: string; held?: string; requests?: string[]; date: string };
  const [rows, setRows] = useState<Row[] | null>(null);
  // Company stock for a project: the running projects too, for one with no purchase request (2026-12-26).
  const [projects, setProjects] = useState<Row[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    setRows(null);
    const t = window.setTimeout(() => {
      const read = (k: string) => api.get<Row[]>(`/pullout-slips/sources${qs({ kind: k, q: term.trim() || undefined })}`);
      Promise.all([read(kind), kind === 'PURCHASE_REQUEST' ? read('PROJECT') : Promise.resolve<Row[]>([])])
        .then(([r, p]) => {
          if (!live) return;
          setError(null);
          setProjects(p);
          setRows(r);
        })
        .catch((err) => live && setError(err));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [kind, term]);
  const choice = CHOICES.find((c) => c.kind === kind)!;
  const table = (list: Row[], as: PickKind | 'PROJECT', label?: string) => (
    <div className="table-wrap">
      <table className="data" aria-label={label}>
        <tbody>
          {list.map((r) => (
            <tr key={r.id}>
              <td className="mono">{r.number}</td>
              <td>
                <div>{r.label}</div>
                {r.held && <div className="faint">{r.held}</div>}
                {!!r.requests?.length && (
                  <div className="faint">Approved request {r.requests.join(', ')} — choose the request below instead if it asks for these items</div>
                )}
              </td>
              <td>{formatDate(r.date)}</td>
              <td className="right">
                <button type="button" className="btn btn-sm btn-primary" aria-label={`Choose ${r.number}`} onClick={() => onPick(as, r.id)}>
                  Choose
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <>
      <section className="card" aria-labelledby="po-pick">
        <h2 id="po-pick" className="card-title">
          1. What is it for?
        </h2>
        <div className="po-choices" role="group" aria-label="What the pull-out is for">
          {CHOICES.map((c) => (
            <button
              key={c.kind}
              type="button"
              className={`po-choice${c.kind === kind ? ' is-active' : ''}`}
              aria-pressed={c.kind === kind}
              onClick={() => (c.kind === 'OTHER' ? onNone() : setKind(c.kind))}
            >
              <span className="po-choice-title">{c.title}</span>
              <span className="po-choice-text">{c.text}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="card" aria-labelledby="po-which">
        <h2 id="po-which" className="card-title">
          {kind === 'PROJECT_STOCK' ? 'Which project?' : kind === 'PURCHASE_REQUEST' ? 'Which project or purchase request?' : 'Which sales order?'}
        </h2>
        <p className="faint">{choice.title}: {choice.text}</p>
        <div className="qe-rows">
          <Field label="Find" hint="The newest 30 are listed — type to find any other">
            <input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={kind === 'SALES_ORDER' ? 'Order number, customer or PO no.' : kind === 'PROJECT_STOCK' ? 'Project number or name' : 'Project number or name, request number or purpose'}
            />
          </Field>
        </div>
        <ErrorBox error={error} />
        {rows === null ? (
          <Loading />
        ) : rows.length === 0 && projects.length === 0 ? (
          <Empty
            title={kind === 'PROJECT_STOCK' ? 'No project has goods waiting to be pulled out' : 'Nothing to pull out against'}
            hint={
              kind === 'SALES_ORDER'
                ? 'Only an issued sales order is pulled out against.'
                : kind === 'PROJECT_STOCK'
                  ? 'A project’s goods appear here once their Incoming report is approved — received into a warehouse, or delivered to site.'
                  : 'Only a running project, or an approved project request not yet wholly ordered.'
            }
          />
        ) : (
          <>
            {projects.length > 0 && (
              <>
                <h3 className="svc-subhead">Projects</h3>
                {table(projects, 'PROJECT', 'Projects')}
              </>
            )}
            {projects.length > 0 && rows.length > 0 && <h3 className="svc-subhead">Approved purchase requests</h3>}
            {rows.length > 0 && table(rows, kind)}
          </>
        )}
      </section>
    </>
  );
}

/**
 * One page for a new slip and a draft one being modified: what it is for,
 * who asked for it, the warehouse and the date, the references, the courier
 * and where it goes, and the lines — for each line of the source still to
 * pull out, the item from what that warehouse holds; with no source
 * document, any item the warehouse holds. Save takes the person to the slip,
 * where it is submitted for approval (or, with the route switched off,
 * pulled out).
 */
export function PulloutEditor() {
  const { id } = useParams<{ id: string }>();
  const editing = !!id;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { me } = useAuth();
  const { people } = usePeople();
  const salesOrderParam = params.get('salesOrder');
  const requestParam = params.get('request');
  const noneParam = params.get('kind') === 'other';
  // A warehouse stock request to fill a "Something else" slip from (2026-11-24).
  const fromRequestParam = noneParam ? params.get('fromRequest') : null;
  // Company stock charged to a project with no request behind it (2026-12-26): `?kind=other&chargeTo=<jobId>`.
  const chargeToParam = noneParam ? params.get('chargeTo') : null;
  // A project's own stock (2026-10-18): `?project=<jobId>`.
  const projectParam = params.get('project');
  const [existing, setExisting] = useState<Record<string, unknown> | null>(null);
  const [data, setData] = useState<SourceData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [form, setForm] = useState<Header>(BLANK);
  const [picks, setPicks] = useState<Record<string, LinePick>>({});
  const [free, setFree] = useState<FreeLine[]>([blankFree()]);
  // A project's own goods are ticked off the list of what it holds, by item (2026-11-06).
  const [ownPicks, setOwnPicks] = useState<Record<string, Pick>>({});
  // The projects a slip with no source document may charge — for whoever may see projects; nothing listed hides the box.
  const [jobs, setJobs] = useState<{ id: string; number: string; name: string }[]>([]);
  useEffect(() => {
    let live = true;
    api.get<typeof jobs>('/jobs/lookup').then((j) => live && setJobs(j)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useBackLink(editing ? `/g-chain/pullout-slips/${id}` : '/g-chain/pullout-slips', editing ? (existing ? String(existing.number) : 'the slip') : 'Pull-out Slips');
  useUnsavedChanges(dirty && !busy);

  const sourceQuery = (soId: string | null, prId: string | null, none: boolean, warehouseId?: string, jobId?: string | null, chargeTo?: string | null) =>
    `/pullout-slips/source${qs({
      kind: jobId ? 'PROJECT_STOCK' : none ? 'OTHER' : undefined,
      jobId: jobId ?? (none ? chargeTo || undefined : undefined),
      salesOrderId: soId ?? undefined,
      requestId: prId ?? undefined,
      slipId: editing ? id : undefined,
      warehouseId: warehouseId || undefined,
    })}`;

  // The slip being modified, then its source; or the source the link names.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        let slip: Record<string, unknown> | null = null;
        let soId = salesOrderParam;
        let prId = requestParam;
        let none = noneParam;
        let jobId = projectParam;
        let chargeTo = chargeToParam;
        let warehouseId = '';
        type FromRequest = { number: string; purpose: string | null; warehouseId: string | null; requestedById: string; lines: { itemId: string; quantity: number }[] };
        const fromReq = !editing && fromRequestParam ? await api.get<FromRequest>(`/pullout-slips/from-request/${fromRequestParam}`) : null;
        if (fromReq?.warehouseId) warehouseId = fromReq.warehouseId;
        if (editing) {
          slip = await api.get<Record<string, unknown>>(`/pullout-slips/${id}`);
          soId = (slip.salesOrderId as string | null) ?? null;
          prId = (slip.requestId as string | null) ?? null;
          none = slip.kind === 'OTHER';
          jobId = slip.kind === 'PROJECT_STOCK' ? ((slip.job as { id: string } | null)?.id ?? null) : null;
          chargeTo = none ? ((slip.job as { id: string } | null)?.id ?? null) : null;
          warehouseId = (slip.warehouse as { id: string }).id;
        }
        if (!soId && !prId && !none && !jobId) return;
        const loaded = await api.get<SourceData>(sourceQuery(soId, prId, none, undefined, jobId, chargeTo));
        if (!live) return;
        warehouseId = warehouseId || (loaded.warehouses.length === 1 ? loaded.warehouses[0].id : '');
        const withStock = warehouseId ? await api.get<SourceData>(sourceQuery(soId, prId, none, warehouseId, jobId, chargeTo)) : loaded;
        if (!live) return;
        setData(withStock);
        const src = withStock.source;
        if (slip) {
          setExisting(slip);
          const str = (k: string) => (typeof slip![k] === 'string' ? (slip![k] as string) : '');
          setForm({
            warehouseId,
            pulloutDate: str('pulloutDate').slice(0, 10),
            purpose: str('purpose'),
            requestedById: (slip.requestedBy as { id: string } | null)?.id ?? '',
            receivedByName: str('receivedByName'),
            courierCompany: str('courierCompany'),
            courierContact: str('courierContact'),
            vehicle: str('vehicle'),
            destination: str('destination'),
            poReference: str('poReference'),
            drReference: str('drReference'),
            returnBy: str('returnBy').slice(0, 10),
            reason: str('reason'),
            notes: str('notes'),
            jobId: none ? ((slip.job as { id: string } | null)?.id ?? '') : '',
          });
          const items = slip.items as {
            sourceLineId: string | null;
            item: { id: string };
            quantity: number;
            sourceQty: number | null;
            serialNo: string | null;
            condition: string | null;
            costCategory: { id: string } | null;
          }[];
          if (jobId) {
            setOwnPicks(
              Object.fromEntries(
                items.map((i) => [i.item.id, { include: true, itemId: i.item.id, quantity: String(i.quantity), serialNo: i.serialNo ?? '', condition: i.condition ?? '' }]),
              ),
            );
          } else if (none) {
            setFree(
              items.length
                ? items.map((i) => ({
                    key: `f${++freeSeq}`,
                    itemId: i.item.id,
                    quantity: String(i.quantity),
                    serialNo: i.serialNo ?? '',
                    condition: i.condition ?? '',
                    costCategoryId: i.costCategory?.id ?? '',
                  }))
                : [blankFree()],
            );
          } else {
            const next: Record<string, LinePick> = {};
            for (const l of src.lines) next[l.id] = { ...startPick(l), include: false };
            const mine = new Map<string, typeof items>();
            for (const i of items) if (i.sourceLineId) mine.set(i.sourceLineId, [...(mine.get(i.sourceLineId) ?? []), i]);
            for (const [lineId, rows] of mine) {
              // A slip from before the parts said no `sourceQty`: each row covered its own quantity.
              const covers = rows.reduce((sum, r) => sum + (r.sourceQty ?? r.quantity), 0);
              next[lineId] = {
                include: true,
                covers: round3(covers),
                parts: rows.map((r) => ({ ...newPart(r.item.id, String(r.quantity), r.condition ?? ''), serialNo: r.serialNo ?? '', costCategoryId: r.costCategory?.id ?? '' })),
              };
            }
            setPicks(next);
          }
        } else {
          setForm({
            ...BLANK,
            warehouseId,
            purpose: src.kind === 'SALES_ORDER' ? 'SALES_ORDER' : src.kind === 'PURCHASE_REQUEST' || src.kind === 'PROJECT_STOCK' || src.job ? 'PROJECT_USE' : '',
            requestedById: src.owner?.id ?? me?.user.id ?? '',
            poReference: src.poReference ?? '',
            drReference: src.drReference ?? '',
            ...(src.kind === 'OTHER' && src.job ? { jobId: src.job.id, reason: 'Company stock for the project — no purchase request' } : {}),
            ...(fromReq
              ? {
                  requestedById: fromReq.requestedById || me?.user.id || '',
                  reason: `Bought on ${fromReq.number}${fromReq.purpose ? ` — ${fromReq.purpose}` : ''}`,
                }
              : {}),
          });
          if (fromReq?.lines.length) {
            setFree(fromReq.lines.map((l) => ({ key: `f${++freeSeq}`, itemId: l.itemId, quantity: String(l.quantity), serialNo: '', condition: 'Brand new', costCategoryId: '' })));
            setDirty(true);
          }
          setPicks(Object.fromEntries(src.lines.map((l) => [l.id, startPick(l)])));
        }
      } catch (err) {
        if (live) setError(err);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, id, salesOrderParam, requestParam, noneParam, projectParam, fromRequestParam, chargeToParam]);

  // A warehouse chosen: what it holds now.
  async function chooseWarehouse(warehouseId: string) {
    setForm((f) => ({ ...f, warehouseId }));
    setDirty(true);
    if (!data || !warehouseId) return;
    try {
      setData(
        await api.get<SourceData>(
          sourceQuery(data.source.salesOrderId, data.source.requestId, data.source.kind === 'OTHER', warehouseId, data.source.kind === 'PROJECT_STOCK' ? data.source.job?.id : null, form.jobId),
        ),
      );
    } catch (err) {
      setError(err);
    }
  }

  const itemById = useMemo(() => new Map((data?.items ?? []).map((i) => [i.id, i])), [data]);

  if (error && !data) return <ErrorBox error={error} />;
  if (!editing && !salesOrderParam && !requestParam && !noneParam && !projectParam) {
    return (
      <div className="prq">
        <section className="card qe-card prq-head-card">
          <div className="qe-head">
            <div>
              <h1 className="qe-heading">New pull-out slip</h1>
              <p className="muted qe-lead">
                The paper that lets the warehouse release goods. Say what it is for, who takes it, tick the items and save — then submit it for
                approval. Once approved, the warehouse releases the goods and prints the slip for the gate.
              </p>
            </div>
          </div>
          <PulloutSteps at={1} />
        </section>
        <PickSource
          start={params.get('kind') === 'project' ? 'PROJECT_STOCK' : undefined}
          onPick={(kind, sid) => setParams(kind === 'SALES_ORDER' ? { salesOrder: sid } : kind === 'PROJECT_STOCK' ? { project: sid } : kind === 'PROJECT' ? { kind: 'other', chargeTo: sid } : { request: sid })}
          onNone={() => setParams({ kind: 'other' })}
        />
      </div>
    );
  }
  if (!data) return <Loading />;
  if (editing && existing && existing.canEdit !== true) {
    return (
      <div className="card">
        <p className="muted">{`${String(existing.number)} is no longer a draft — ${existing.status === 'PENDING_APPROVAL' ? 'pull it back from ⋯ on its page to change it' : 'it holds still'}.`}</p>
      </div>
    );
  }

  const { source } = data;
  const none = source.kind === 'OTHER';
  // A project's own goods are ticked off what it holds (2026-11-06); a slip with no source document picks any item line by line.
  const own = source.kind === 'PROJECT_STOCK';
  const freeMode = none;
  const ownPick = (it: StockItem): Pick => ownPicks[it.id] ?? { include: false, itemId: it.id, quantity: String(it.available), serialNo: '', condition: 'Brand new' };
  const ownChosen = own ? data.items.map(ownPick).filter((p) => p.include) : [];
  const setOwn = (it: StockItem, patch: Partial<Pick>) => {
    setOwnPicks((ps) => ({ ...ps, [it.id]: { ...ownPick(it), ...patch } }));
    setDirty(true);
  };
  const atSite = own && !!data.warehouses.find((w) => w.id === form.warehouseId)?.isSite;
  const purposes = data.purposes.filter((p) => !none || p.noSource);
  const chosen = source.lines.filter((l) => picks[l.id]?.include);
  // A sales order line may leave as several shelf items — a lot's housing, drain and element (2026-11-25).
  const inParts = source.kind === 'SALES_ORDER';
  // Service lines (testing, commissioning) sit at the foot, unticked: nothing on a shelf.
  const shownLines = [...source.lines.filter((l) => !l.service), ...source.lines.filter((l) => l.service)];
  // Company stock charged to a project: each item names the budget line it is charged to (2026-12-25).
  const charging = none ? !!form.jobId : !own && !!source.job;
  const picksLine = charging && source.kind !== 'PURCHASE_REQUEST';
  const lineFor = (l: { itemId: string; costCategoryId: string }) => l.costCategoryId || itemById.get(l.itemId)?.costCategoryId || '';
  const categoryName = (cid?: string | null) => data.categories?.find((c) => c.id === cid)?.name;
  const freeSent = free.filter((l) => l.itemId || l.quantity);
  const problems: string[] = [];
  if (!form.warehouseId) problems.push(own ? 'say where the goods are' : 'choose the warehouse');
  if (!form.purpose) problems.push('say what it is for');
  if (none && form.reason.trim().length < 3) problems.push('say why there is no source document');
  if (none && form.purpose === 'PROJECT_USE' && !form.jobId) problems.push('name the project the stock is for');
  if (own) {
    if (form.warehouseId && !ownChosen.length) problems.push('tick at least one item');
    for (const p of ownChosen) {
      const it = itemById.get(p.itemId);
      const q = Number(p.quantity);
      if (!(q > 0)) problems.push(`give a quantity for ${it?.name ?? 'a ticked item'}`);
      else if (it && q > it.available + 0.0005) problems.push(`only ${it.available} ${it.unit} of ${it.name} is there`);
    }
  } else if (freeMode) {
    if (!freeSent.length) problems.push('add at least one item');
    const asked = new Map<string, number>();
    for (const l of freeSent) asked.set(l.itemId, (asked.get(l.itemId) ?? 0) + (Number(l.quantity) || 0));
    freeSent.forEach((l, n) => {
      const it = itemById.get(l.itemId);
      if (!l.itemId) problems.push(`choose the item on line ${n + 1}`);
      else if (!(Number(l.quantity) > 0)) problems.push(`give a quantity on line ${n + 1}`);
      else if (picksLine && !lineFor(l)) problems.push(`choose the budget line on line ${n + 1}`);
      else if (it && (asked.get(l.itemId) ?? 0) > it.available + 0.0005) problems.push(`only ${it.available} ${it.unit} of ${it.name} is available`);
    });
  } else {
    if (!chosen.length) problems.push('tick at least one line');
    const asked = new Map<string, number>();
    for (const l of chosen) {
      const p = picks[l.id];
      if (inParts) {
        const c = Number(p.covers);
        if (p.covers.trim() === '' || !(c >= 0)) problems.push(`say how much of "${l.title}" this slip completes (0 if only some parts go now)`);
        else if (c > l.left + 0.0005) problems.push(`only ${l.left} ${l.unit} of "${l.title}" is left`);
      }
      p.parts.forEach((pt, n) => {
        const q = Number(pt.quantity);
        const which = p.parts.length > 1 ? `part ${n + 1} of "${l.title}"` : `"${l.title}"`;
        if (!pt.itemId) problems.push(`choose the shelf item for ${which}`);
        else if (!(q > 0)) problems.push(`give a quantity for ${which}`);
        else if (picksLine && !itemById.get(pt.itemId)?.orderStock && !lineFor(pt)) problems.push(`choose the budget line for ${which}`);
        else if (!inParts && q > l.left + 0.0005) problems.push(`only ${l.left} ${l.unit} of "${l.title}" is left`);
        else asked.set(pt.itemId, (asked.get(pt.itemId) ?? 0) + q);
      });
    }
    for (const [itemId, q] of asked) {
      const it = itemById.get(itemId);
      if (it && q > it.available + 0.0005) problems.push(`only ${it.available} ${it.unit} of ${it.name} is available`);
    }
  }

  async function save() {
    setAttempted(true);
    if (problems.length) return;
    setBusy(true);
    setError(null);
    const t = (v: string) => v.trim() || null;
    const body = {
      kind: source.kind,
      salesOrderId: source.salesOrderId,
      requestId: source.requestId,
      jobId: own ? (source.job?.id ?? null) : none ? form.jobId || null : null,
      warehouseId: form.warehouseId,
      pulloutDate: form.pulloutDate || null,
      purpose: form.purpose || null,
      requestedById: form.requestedById || null,
      receivedByName: t(form.receivedByName),
      courierCompany: t(form.courierCompany),
      courierContact: t(form.courierContact),
      vehicle: t(form.vehicle),
      destination: t(form.destination),
      poReference: t(form.poReference),
      drReference: t(form.drReference),
      returnBy: form.returnBy || null,
      reason: none ? t(form.reason) : null,
      notes: t(form.notes),
      lines: own
        ? ownChosen.map((p) => ({ itemId: p.itemId, quantity: Number(p.quantity), serialNo: t(p.serialNo), condition: t(p.condition) }))
        : freeMode
        ? freeSent.map((l) => ({
            itemId: l.itemId,
            quantity: Number(l.quantity),
            serialNo: t(l.serialNo),
            condition: t(l.condition),
            ...(picksLine ? { costCategoryId: lineFor(l) || null } : {}),
          }))
        : chosen.flatMap((l) =>
            picks[l.id].parts.map((pt, n) => ({
              sourceLineId: l.id,
              itemId: pt.itemId,
              quantity: Number(pt.quantity),
              // The lots the slip completes ride on the line's first part; its other parts complete nothing of their own.
              ...(inParts ? { sourceQty: n === 0 ? Number(picks[l.id].covers) : 0 } : {}),
              serialNo: t(pt.serialNo),
              condition: t(pt.condition),
              ...(picksLine ? { costCategoryId: lineFor(pt) || null } : {}),
            })),
          ),
    };
    try {
      if (editing && existing) {
        await api.put(`/pullout-slips/${id}/sheet`, { ...body, version: existing.updatedAt });
        setDirty(false);
        toast('ok', `${String(existing.number)} saved`);
        navigate(`/g-chain/pullout-slips/${id}`);
      } else {
        const created = await api.post<{ id: string; number: string; needsApproval: boolean }>('/pullout-slips', body);
        setDirty(false);
        toast('ok', created.needsApproval ? `${created.number} saved — submit it for approval` : `${created.number} saved — pull it out from its page`);
        navigate(`/g-chain/pullout-slips/${created.id}`);
      }
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const set = (k: keyof Header) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setDirty(true);
  };
  const setPick = (lineId: string, patch: Partial<LinePick>) => {
    setPicks((ps) => ({ ...ps, [lineId]: { ...ps[lineId], ...patch } }));
    setDirty(true);
  };
  const setPart = (lineId: string, key: string, patch: Partial<Part>) => {
    setPicks((ps) => ({ ...ps, [lineId]: { ...ps[lineId], parts: ps[lineId].parts.map((pt) => (pt.key === key ? { ...pt, ...patch } : pt)) } }));
    setDirty(true);
  };
  const setFreeLine = (key: string, patch: Partial<FreeLine>) => {
    setFree((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
  };
  const saveButton = (
    <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
      {busy ? 'Saving…' : 'Save'}
    </button>
  );
  const stock = data.items.filter((i) => i.available > 0);
  const itemOptions = (current: string) => (
    <>
      <option value="">— choose —</option>
      {stock.map((s) => (
        <option key={s.id} value={s.id}>
          {s.partNumber ?? s.code} — {s.name}
        </option>
      ))}
      {current && !stock.some((s) => s.id === current) && <option value={current}>{itemById.get(current)?.name ?? 'Not held in this warehouse'}</option>}
    </>
  );
  const budgetSelect = (label: string, l: { itemId: string; costCategoryId: string }, disabled: boolean, pick: (v: string) => void) => {
    const value = lineFor(l);
    return (
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => pick(e.target.value)}>
        <option value="">— choose —</option>
        {(data.categories ?? []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
        {value && !categoryName(value) && <option value={value}>The item’s own line (switched off)</option>}
      </select>
    );
  };
  const currentRequester = (existing?.requestedBy as { id: string; name: string } | undefined) ?? source.owner;

  return (
    <div className="prq">
      <section className="card qe-card prq-head-card" aria-labelledby="po-heading">
        <div className="qe-head">
          <div>
            <h1 id="po-heading" className="qe-heading">
              {editing && existing ? `Modify pull-out slip ${String(existing.number)}` : 'New pull-out slip'}
            </h1>
            <p className="muted qe-lead">
              {none && source.job && form.jobId === source.job.id ? (
                <>
                  Company stock for <Link to={`/g-ops/projects/${source.job.id}`}>{source.job.number} — {source.job.name}</Link>, charged to it at the
                  warehouse's average cost, on the budget line you choose for each item.
                </>
              ) : none ? (
                'Something else — a supplier return, testing, a repair. Say why below; no project is charged unless you name one.'
              ) : own ? (
                <>
                  Goods bought for {source.job ? <Link to={`/g-ops/projects/${source.job.id}`}>{source.job.number} — {source.job.name}</Link> : 'the project'}. They were
                  charged to the project when they arrived, so releasing them charges nothing again.
                </>
              ) : (
                <>
                  Against{' '}
                  {source.kind === 'SALES_ORDER' ? (
                    <Link to={`/g-ops/sales-orders/${source.salesOrderId}`}>{source.label}</Link>
                  ) : (
                    <Link to={`/g-chain/purchase-requests/${source.requestId}`}>{source.label}</Link>
                  )}
                  {source.job ? (
                    <>
                      {' '}
                      — company stock for {source.job.number}, charged to it at the warehouse's average cost
                    </>
                  ) : source.kind === 'SALES_ORDER' ? (
                    ' — no project was built from its quotation, so the order is the whole reference'
                  ) : null}
                  .
                </>
              )}
            </p>
          </div>
          <div className="row qe-actions">{saveButton}</div>
        </div>
        <PulloutSteps at={2} />
        <ErrorBox error={error} />
        {attempted && problems.length > 0 && (
          <div className="alert error" role="alert">
            Not saved yet:
            <ul className="po-problems">
              {problems.map((p) => (
                <li key={p}>{p[0].toUpperCase() + p.slice(1)}</li>
              ))}
            </ul>
          </div>
        )}
        {(source.kind === 'PURCHASE_REQUEST' || (none && form.jobId === source.job?.id)) && data.projectHolds && source.job && (
          <div className="alert info">
            {source.job.number} already has goods bought for it — {data.projectHolds.items} item{data.projectHolds.items === 1 ? '' : 's'} (
            {data.projectHolds.places.join(', ')}). This slip takes from the <strong>company's</strong> shelf. To release the goods bought for the
            project,{' '}
            <Link to={`/g-chain/pullout-slips/new?project=${source.job.id}`}>pull out “Goods bought for a project” instead</Link>
            .
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="po-details">
        <h2 id="po-details" className="card-title">
          Pull-out details
        </h2>
        <div className="qe-header qe-rows prq-rows">
          <Field label="Purpose" required error={attempted && !form.purpose ? 'Say what it is for' : null}>
            <select value={form.purpose} onChange={set('purpose')}>
              <option value="">— choose —</option>
              {purposes.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Requested by" hint="Who asked for the goods — their superior approves the release">
            <PersonSelect
              value={form.requestedById}
              onChange={(v) => {
                setForm((f) => ({ ...f, requestedById: v }));
                setDirty(true);
              }}
              people={people}
              placeholder="— me —"
              current={currentRequester ?? null}
              self={me?.user.id}
            />
          </Field>
          <Field
            label={own ? 'Where are the goods?' : 'From which warehouse?'}
            required
            hint={own ? (atSite ? 'Delivered to site — this slip confirms the project received them' : 'Kept in the warehouse for the project') : undefined}
            error={attempted && !form.warehouseId ? (own ? 'Say where the goods are' : 'Choose the warehouse') : null}
          >
            <SearchSelect createKind="warehouse" value={form.warehouseId} required onChange={(e) => void chooseWarehouse(e.target.value)}>
              <option value="">— choose —</option>
              {data.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {own && w.items !== undefined ? `${w.name} — ${w.items} item${w.items === 1 ? '' : 's'}` : w.name}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field label="Date">
            <input type="date" value={form.pulloutDate} onChange={set('pulloutDate')} />
          </Field>
          <Field label="PO ref." hint={source.kind === 'SALES_ORDER' ? 'The customer’s PO on the order' : 'A purchase order it relates to'}>
            <input value={form.poReference} maxLength={120} onChange={set('poReference')} />
          </Field>
          <Field label="DR ref." hint="A delivery receipt it relates to">
            <input value={form.drReference} maxLength={120} onChange={set('drReference')} />
          </Field>
        </div>
        {none && (
          <div className="qe-rows">
            {(jobs.length > 0 || form.jobId) && (
              <Field
                label="Charge to project"
                required={form.purpose === 'PROJECT_USE'}
                hint="Company stock going to a project with no requisition behind it — the project is charged at the warehouse's average, to the budget line chosen on each item below"
                error={attempted && form.purpose === 'PROJECT_USE' && !form.jobId ? 'Name the project the stock is for' : null}
              >
                <SearchSelect value={form.jobId} onChange={set('jobId')}>
                  <option value="">— none —</option>
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.number} — {j.name}
                    </option>
                  ))}
                  {form.jobId && !jobs.some((j) => j.id === form.jobId) && source.job && (
                    <option value={form.jobId}>
                      {source.job.number} — {source.job.name}
                    </option>
                  )}
                </SearchSelect>
              </Field>
            )}
            <Field label="Why no source document" required error={attempted && form.reason.trim().length < 3 ? 'Say why there is no source document' : null}>
              <textarea rows={2} value={form.reason} placeholder="e.g. wrong size delivered — back to the supplier; analyzer out for a five-day air audit" onChange={set('reason')} />
            </Field>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="po-courier">
        <h2 id="po-courier" className="card-title">
          Who takes it, and where to
        </h2>
        <div className="qe-header qe-rows prq-rows">
          <Field label="Who takes it out" hint={atSite ? 'The person at site who received the goods — signs Received by' : 'The person or courier collecting it — signs Received by'}>
            <input value={form.receivedByName} maxLength={200} onChange={set('receivedByName')} />
          </Field>
          <Field label="Company / logistics provider">
            <input value={form.courierCompany} maxLength={200} onChange={set('courierCompany')} />
          </Field>
          <Field label="Contact number">
            <input value={form.courierContact} maxLength={80} onChange={set('courierContact')} />
          </Field>
          <Field label="Vehicle plate / type">
            <input value={form.vehicle} maxLength={120} placeholder="e.g. NFK-8921 (Canter truck)" onChange={set('vehicle')} />
          </Field>
          <Field label="Destination / site" hint={source.job ? `Blank prints ${source.job.number}` : 'Where it goes'}>
            <input value={form.destination} maxLength={300} onChange={set('destination')} />
          </Field>
          <Field label="Expected back" hint="Only if it comes back — testing, a repair, a loan">
            <input type="date" value={form.returnBy} onChange={set('returnBy')} />
          </Field>
        </div>
        <div className="qe-rows">
          <Field label="Special instructions / remarks" hint="Accessories included, handling — printed on the slip">
            <textarea rows={2} value={form.notes} onChange={set('notes')} />
          </Field>
        </div>
      </section>

      <section className="card" aria-labelledby="po-lines">
        <div className="card-head">
          <h2 id="po-lines" className="card-title">
            {none ? 'Items to pull out' : own ? 'Tick the items going out' : `Tick the lines of ${source.number} going out`}
          </h2>
          {own && form.warehouseId && data.items.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const all = data.items.every((it) => ownPick(it).include);
                setOwnPicks(Object.fromEntries(data.items.map((it) => [it.id, { ...ownPick(it), include: !all }])));
                setDirty(true);
              }}
            >
              {data.items.every((it) => ownPick(it).include) ? 'Untick all' : 'Tick all'}
            </button>
          )}
        </div>
        {!form.warehouseId ? (
          <Empty
            title={own ? 'Say where the goods are first' : 'Choose the warehouse first'}
            hint={own ? 'Pick "Delivered to site" or the warehouse above — the project’s goods there are listed to tick.' : 'What it holds, and how much is free, appears beside each line.'}
          />
        ) : own ? (
          data.items.length === 0 ? (
            <Empty
              title={`Nothing of ${source.number}'s is there now`}
              hint="Everything received there has already gone out. Pick another place above, or check the project's Incoming reports."
            />
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th aria-label="Pull out" />
                    <th>Item</th>
                    <th className="right">There now</th>
                    <th className="right proc-col-input">Quantity</th>
                    <th>Serial / batch</th>
                    <th>Condition</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((it) => {
                    const p = ownPick(it);
                    return (
                      <tr key={it.id}>
                        <td>
                          <input type="checkbox" aria-label={`Pull out ${it.name}`} checked={p.include} onChange={(e) => setOwn(it, { include: e.target.checked })} />
                        </td>
                        <td>
                          <div>{it.name}</div>
                          <div className="faint">{it.partNumber ?? it.code}</div>
                        </td>
                        <td className="right mono">
                          {it.available} {it.unit}
                        </td>
                        <td>
                          <NumberInput
                            kind="quantity"
                            className="mono proc-cell-input"
                            step="0.001"
                            aria-label={`Quantity of ${it.name}`}
                            value={p.quantity}
                            disabled={!p.include}
                            onChange={(e) => setOwn(it, { quantity: e.target.value })}
                          />
                        </td>
                        <td className="inc-unit-cell">
                          <input aria-label={`Serial or batch of ${it.name}`} value={p.serialNo} maxLength={120} disabled={!p.include} onChange={(e) => setOwn(it, { serialNo: e.target.value })} />
                        </td>
                        <td className="inc-unit-cell">
                          <input
                            aria-label={`Condition of ${it.name}`}
                            list="pullout-conditions"
                            value={p.condition}
                            maxLength={80}
                            disabled={!p.include}
                            onChange={(e) => setOwn(it, { condition: e.target.value })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : freeMode ? (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Item from the shelf</th>
                    <th className="right">Available</th>
                    <th className="right proc-col-input">Quantity</th>
                    {picksLine && <th>Budget line</th>}
                    <th>Serial / batch</th>
                    <th>Condition</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {free.map((l, n) => {
                    const it = itemById.get(l.itemId);
                    return (
                      <tr key={l.key}>
                        <td>{n + 1}</td>
                        <td>
                          <SearchSelect aria-label={`Item — line ${n + 1}`} placeholder="Type a part number or name…" value={l.itemId} onChange={(e) => setFreeLine(l.key, { itemId: e.target.value, costCategoryId: '' })}>
                            {itemOptions(l.itemId)}
                          </SearchSelect>
                        </td>
                        <td className="right mono">
                          {it ? `${it.available} ${it.unit}` : <span className="faint">—</span>}
                          {it?.orderStock && <div className="faint">held for the order</div>}
                        </td>
                        <td>
                          <NumberInput
                            kind="quantity"
                            className="mono proc-cell-input"
                            step="0.001"
                            aria-label={`Quantity — line ${n + 1}`}
                            value={l.quantity}
                            onChange={(e) => setFreeLine(l.key, { quantity: e.target.value })}
                          />
                        </td>
                        {picksLine && (
                          <td className="po-budget-cell">{budgetSelect(`Budget line — line ${n + 1}`, l, !l.itemId, (v) => setFreeLine(l.key, { costCategoryId: v }))}</td>
                        )}
                        <td className="inc-unit-cell">
                          <input aria-label={`Serial or batch — line ${n + 1}`} value={l.serialNo} maxLength={120} onChange={(e) => setFreeLine(l.key, { serialNo: e.target.value })} />
                        </td>
                        <td className="inc-unit-cell">
                          <input aria-label={`Condition — line ${n + 1}`} list="pullout-conditions" value={l.condition} maxLength={80} onChange={(e) => setFreeLine(l.key, { condition: e.target.value })} />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            aria-label={`Remove line ${n + 1}`}
                            onClick={() => {
                              setFree((ls) => {
                                const rest = ls.filter((x) => x.key !== l.key);
                                return rest.length ? rest : [blankFree()];
                              });
                              setDirty(true);
                            }}
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="line-foot">
              <button type="button" className="btn btn-sm" onClick={() => setFree((ls) => [...ls, blankFree()])}>
                + Add line
              </button>
            </div>
          </>
        ) : (
          <>
            {inParts && (
              <p className="faint po-parts-note">
                A line sold as one lot may leave as several shelf items — a filter&rsquo;s housing, drain and element. Pick the first under the line, then{' '}
                <strong>+ Add part</strong> for the rest. <strong>Completes</strong> is how much of the order line this slip finishes: 2 when both lots go
                whole, 0 when only some parts go now and the rest follow on another slip.
              </p>
            )}
            <div className="table-wrap">
              <table className="data po-lines">
                <thead>
                  <tr>
                    <th aria-label="Pull out" />
                    <th>Order line</th>
                    <th className="right">Left</th>
                    {inParts && <th className="right proc-col-input">Completes</th>}
                    <th>Item from the shelf</th>
                    <th className="right">Available</th>
                    <th className="right proc-col-input">Quantity</th>
                    {charging && <th>Budget line</th>}
                    <th>Serial / batch</th>
                    <th>Condition</th>
                    {inParts && <th aria-label="Remove part" />}
                  </tr>
                </thead>
                <tbody>
                  {shownLines.map((l) => {
                    const p = picks[l.id] ?? { include: false, covers: '', parts: [newPart()] };
                    const cols = (inParts ? 10 : 8) + (charging ? 1 : 0);
                    return (
                      <Fragment key={l.id}>
                        {p.parts.map((pt, n) => {
                          const it = itemById.get(pt.itemId);
                          const first = n === 0;
                          const name = p.parts.length > 1 ? `part ${n + 1} of ${l.title}` : l.title;
                          return (
                            <tr key={pt.key} className={!first ? 'po-part-row' : l.service && !p.include ? 'po-service-row' : undefined}>
                              <td>
                                {first && (
                                  <input
                                    type="checkbox"
                                    aria-label={`Pull out ${l.title}`}
                                    checked={p.include}
                                    disabled={l.left <= 0 && !p.include}
                                    onChange={(e) => setPick(l.id, { include: e.target.checked })}
                                  />
                                )}
                              </td>
                              <td>
                                {first ? (
                                  <>
                                    <div>{l.title}</div>
                                    <div className="faint">
                                      {l.service
                                        ? 'Service — nothing to pull out from the shelf'
                                        : [l.partNumber, l.description].filter(Boolean).join(' · ') || `${l.quantity} ${l.unit}`}
                                    </div>
                                    {first && p.include && l.parts?.length && p.parts.length > 1 ? <div className="faint">Parts as last time — change them if they differ</div> : null}
                                  </>
                                ) : (
                                  <div className="faint po-part-label">↳ part {n + 1}</div>
                                )}
                              </td>
                              <td className="right mono">{first ? `${l.left} ${l.unit}` : ''}</td>
                              {inParts && (
                                <td>
                                  {first && (
                                    <NumberInput
                                      kind="quantity"
                                      className="mono proc-cell-input"
                                      step="0.001"
                                      aria-label={`How much of ${l.title} this slip completes`}
                                      value={p.covers}
                                      disabled={!p.include}
                                      onChange={(e) => setPick(l.id, { covers: e.target.value })}
                                    />
                                  )}
                                </td>
                              )}
                              <td>
                                <SearchSelect
                                  aria-label={`Item for ${name}`}
                                  placeholder="Type a part number or name…"
                                  value={pt.itemId}
                                  disabled={!p.include}
                                  onChange={(e) => setPart(l.id, pt.key, { itemId: e.target.value, costCategoryId: '' })}
                                >
                                  {itemOptions(pt.itemId)}
                                </SearchSelect>
                              </td>
                              <td className="right mono">
                                {it ? `${it.available} ${it.unit}` : <span className="faint">—</span>}
                                {it?.orderStock && <div className="faint">held for the order</div>}
                                {/* Said, so an empty company shelf never reads as a fault (2026-11-06). */}
                                {p.include && pt.itemId && (!it || it.available <= 0) && (
                                  <div className="faint">
                                    {source.kind === 'PURCHASE_REQUEST' && data.projectHolds?.itemIds.includes(pt.itemId)
                                      ? 'none on the company shelf — it is in the project’s own goods'
                                      : 'none on the company shelf'}
                                  </div>
                                )}
                              </td>
                              <td>
                                <NumberInput
                                  kind="quantity"
                                  className="mono proc-cell-input"
                                  step="0.001"
                                  aria-label={`Quantity of ${name}`}
                                  value={pt.quantity}
                                  disabled={!p.include}
                                  onChange={(e) => setPart(l.id, pt.key, { quantity: e.target.value })}
                                />
                                {it && <div className="faint">{it.unit}</div>}
                              </td>
                              {charging && (
                                <td className="po-budget-cell">
                                  {it?.orderStock ? (
                                    <span className="faint">not charged again</span>
                                  ) : picksLine ? (
                                    budgetSelect(`Budget line for ${name}`, pt, !p.include || !pt.itemId, (v) => setPart(l.id, pt.key, { costCategoryId: v }))
                                  ) : (
                                    (categoryName(l.costCategoryId ?? it?.costCategoryId) ?? <span className="faint">—</span>)
                                  )}
                                </td>
                              )}
                              <td className="inc-unit-cell">
                                <input
                                  aria-label={`Serial or batch of ${name}`}
                                  value={pt.serialNo}
                                  maxLength={120}
                                  disabled={!p.include}
                                  onChange={(e) => setPart(l.id, pt.key, { serialNo: e.target.value })}
                                />
                              </td>
                              <td className="inc-unit-cell">
                                <input
                                  aria-label={`Condition of ${name}`}
                                  list="pullout-conditions"
                                  value={pt.condition}
                                  maxLength={80}
                                  disabled={!p.include}
                                  onChange={(e) => setPart(l.id, pt.key, { condition: e.target.value })}
                                />
                              </td>
                              {inParts && (
                                <td>
                                  {p.parts.length > 1 && p.include && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-icon"
                                      aria-label={`Remove ${name}`}
                                      onClick={() => setPick(l.id, { parts: p.parts.filter((x) => x.key !== pt.key) })}
                                    >
                                      ✕
                                    </button>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                        {inParts && p.include && (
                          <tr className="po-part-add">
                            <td />
                            <td colSpan={cols - 1}>
                              <button type="button" className="btn btn-sm" onClick={() => setPick(l.id, { parts: [...p.parts, newPart()] })}>
                                + Add part
                              </button>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        <datalist id="pullout-conditions">
          {CONDITIONS.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </section>

      <p className="faint po-next">
        Save keeps it as a draft. On its page, <strong>Submit for approval</strong> — the requester’s superior approves — then the warehouse releases the
        goods and prints the slip for the gate.
      </p>
      <div className="page-foot">{saveButton}</div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
//  THE SLIP
// ════════════════════════════════════════════════════════════════════

/** What the slip takes from its project's budget, by budget line (2026-12-25) — the API's `slipBudget()`. */
interface SlipBudget {
  /** Once out: what was charged. Before: what it would take. */
  charged: boolean;
  lines: { id: string; name: string; budgeted: number; before: number | null; held: number; thisSlip: number; after: number; over: boolean }[];
}

function SlipBudgetCard({ budget, job }: { budget: SlipBudget; job: { id: string; number: string; name: string } }) {
  const over = budget.lines.filter((l) => l.over);
  const held = budget.lines.some((l) => l.held);
  return (
    <section className="card" aria-labelledby="po-budget">
      <h3 id="po-budget" className="card-title">
        {budget.charged ? `Charged to ${job.number}` : `Against the budget of ${job.number}`}
      </h3>
      {!budget.charged && over.length > 0 && (
        <div className="alert warn">
          This slip takes {over.map((l) => `${l.name} ${formatMoney(-l.after)}`).join(' and ')} over budget. It may still be approved.
        </div>
      )}
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Budget line</th>
              <th className="right">Budgeted</th>
              {!budget.charged && <th className="right">Available before</th>}
              {held && <th className="right">Held by the request</th>}
              <th className="right">{budget.charged ? 'This slip charged' : 'This slip'}</th>
              <th className="right">{budget.charged ? 'Available now' : 'Available after'}</th>
            </tr>
          </thead>
          <tbody>
            {budget.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.name}</td>
                <td className="right mono">{formatMoney(l.budgeted)}</td>
                {!budget.charged && <td className="right mono">{formatMoney(l.before ?? 0)}</td>}
                {held && <td className="right mono">+ {formatMoney(l.held)}</td>}
                <td className="right mono">{budget.charged ? formatMoney(l.thisSlip) : `− ${formatMoney(l.thisSlip)}`}</td>
                <td className={`right mono${l.over ? ' del-danger' : ''}`}>
                  <strong>{formatMoney(l.after)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="faint proc-card-note">
        {budget.charged
          ? 'On the project’s cost ledger as spent. Available now is Budget Monitoring’s own figure today.'
          : `Budget Monitoring’s own figures. The project is charged when the slip is approved, at the warehouse’s average cost that day.${held ? ' What the purchase request set aside for these items is given back.' : ''}`}
      </p>
    </section>
  );
}

export function PulloutDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [slip, setSlip] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setSlip(await api.get<Record<string, unknown>>(`/pullout-slips/${id}`));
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
  if (!slip) return <ErrorBox error={error ?? new Error('Not found')} />;

  const number = String(slip.number);
  const status = String(slip.status);
  const isDraft = status === 'DRAFT';
  const pulledOut = status === 'PULLED_OUT';
  const so = slip.salesOrder as { id: string; number: string; customer: { name: string } } | null;
  const pr = slip.request as { id: string; number: string } | null;
  const job = slip.job as { id: string; number: string; name: string } | null;
  const warehouse = slip.warehouse as { id: string; name: string };
  const releasedBy = slip.releasedBy as { name: string } | null;
  const requestedBy = slip.requestedBy as { id: string; name: string; position: string | null };
  const preparedBy = slip.preparedBy as { id: string; name: string };
  const route = (slip.approvalRoute ?? null) as PreviewRoute | null;
  const purposeLabel = String(slip.purposeLabel ?? '');
  const str = (k: string) => (typeof slip[k] === 'string' && slip[k] ? (slip[k] as string) : null);
  const items = slip.items as {
    id: string;
    quantity: number;
    serialNo: string | null;
    condition: string | null;
    unitCost: number;
    amount: number;
    item: { id: string; code: string; partNumber: string | null; brand: string | null; name: string; description?: string | null; unit: string };
    sourceLine: { title: string; unit: string } | null;
    /** The project budget line it is charged to; null where nothing is charged. */
    costCategory: { id: string; name: string } | null;
    /** The sales order's own goods — charged when they were bought. */
    orderStock?: boolean;
    /** How much of its order line the row completes — set on a part of a lot (2026-11-25). */
    sourceQty?: number | null;
  }[];

  async function submit() {
    setSlip(await api.post<Record<string, unknown>>(`/pullout-slips/${id}/submit`));
    setReload((n) => n + 1);
    toast('ok', `${number} submitted for approval`);
  }
  async function pullOut() {
    setSlip(await api.post<Record<string, unknown>>(`/pullout-slips/${id}/pull-out`));
    toast('ok', `${number} pulled out`);
  }
  async function withdraw() {
    setSlip(await api.post<Record<string, unknown>>(`/pullout-slips/${id}/withdraw`));
    setReload((n) => n + 1);
    toast('ok', `${number} pulled back to a draft`);
  }
  async function cancel(reason: string) {
    await api.post(`/pullout-slips/${id}/cancel`, { reason });
    toast('ok', `${number} cancelled`);
    await load();
  }
  async function remove() {
    await api.del(`/pullout-slips/${id}`);
    toast('ok', `${number} deleted`);
    navigate('/g-chain/pullout-slips');
  }

  const budget = (slip.budget ?? null) as SlipBudget | null;
  const overLines = budget && !budget.charged ? budget.lines.filter((l) => l.over) : [];
  const charge = budget
    ? ` ${job!.number} is charged at the warehouse's average cost at that moment.${overLines.length ? ` It takes ${overLines.map((l) => `${l.name} ${formatMoney(-l.after)}`).join(' and ')} over budget.` : ''}`
    : '';

  return (
    <div>
      <RecordHeader
        type="Pull-out Slip"
        code={number}
        title={str('destination') ?? (job ? `${job.number} — ${job.name}` : purposeLabel)}
        status={status}
        statusExtra={PULLOUT_TONES}
        meta={
          <>
            {purposeLabel} ·{' '}
            {so ? (
              <>
                against <Link to={`/g-ops/sales-orders/${so.id}`}>{so.number}</Link>
              </>
            ) : pr ? (
              <>
                against <Link to={`/g-chain/purchase-requests/${pr.id}`}>{pr.number}</Link>
              </>
            ) : String(slip.kind) === 'PROJECT_STOCK' ? (
              'goods bought for the project'
            ) : (
              'something else — no source document'
            )}
            {job && (
              <>
                {' '}
                · <Link to={`/g-ops/projects/${job.id}`}>{job.number}</Link>
              </>
            )}{' '}
            · from {warehouse.name} · {formatDate(String(slip.pulloutDate))}
          </>
        }
        actions={
          slip.canSubmit === true ? (
            <button
              className="btn btn-primary"
              onClick={() =>
                confirm.ask({
                  title: `Submit ${number} for approval?`,
                  body: `Nothing leaves ${warehouse.name} until it is approved.${charge}`,
                  confirmLabel: 'Submit for approval',
                  tone: 'primary',
                  onConfirm: submit,
                })
              }
            >
              Submit for approval
            </button>
          ) : slip.canPullOut === true ? (
            <button
              className="btn btn-primary"
              onClick={() =>
                confirm.ask({
                  title: `Pull out ${number}?`,
                  body: `The stock leaves ${warehouse.name}.${charge} It cannot be taken back.`,
                  confirmLabel: 'Pull out',
                  tone: 'primary',
                  onConfirm: pullOut,
                })
              }
            >
              Pull out
            </button>
          ) : null
        }
        print={`/api/pullout-slips/${id}/pdf`}
        more={[
          {
            label: 'Print without attachments',
            hint: 'The slip alone, without the files attached to it',
            onSelect: () => openPdf(`/api/pullout-slips/${id}/pdf?attachments=0`, (e) => setError(e)),
          },
          slip.canWithdraw === true && {
            label: 'Pull back to draft',
            hint: 'Withdraws it from the approver',
            confirm: {
              title: `Pull ${number} back to a draft?`,
              body: 'Its approval is withdrawn and the approver is told. Change it and submit it again.',
              confirmLabel: 'Pull back',
              tone: 'primary',
              onConfirm: withdraw,
            },
          },
          slip.canCancel === true && {
            label: 'Cancel pull-out slip',
            danger: true,
            confirm: {
              title: `Cancel ${number}?`,
              body: 'Nothing has left the shelf. The reason is kept on the slip.',
              confirmLabel: 'Cancel pull-out slip',
              reason: 'required',
              minReason: 3,
              onConfirm: cancel,
            },
          },
          slip.canDelete === true && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${number}?`,
              body: 'Nothing left the shelf on it. It cannot be undone.',
              confirmLabel: 'Delete',
              onConfirm: remove,
            },
          },
        ]}
        modify={slip.canEdit === true ? `/g-chain/pullout-slips/${id}/edit` : undefined}
        confirm={confirm}
      />

      {isDraft && route && route.steps.length > 0 && (
        <div className="qd-route">
          <span className="qd-route-label">{allHeld(route) ? 'No one else’s approval needed' : 'Submit for approval sends it to'}</span>
          <ApprovalStepper steps={previewSteps(route)} />
        </div>
      )}
      <DecisionNote documentType="pullout_slip" documentId={String(id)} reloadToken={reload} />
      {(status === 'PENDING_APPROVAL' || status === 'PULLED_OUT') && <DocumentApproval documentType="pullout_slip" documentId={String(id)} reloadToken={reload} />}

      <ErrorBox error={error} />
      {isDraft && <div className="alert info">A draft. Nothing has left {warehouse.name} yet.</div>}
      {status === 'PENDING_APPROVAL' && <div className="alert info">Waiting for approval. Nothing has left {warehouse.name} yet — its approval pulls it out.</div>}
      {status === 'CANCELLED' && typeof slip.cancelReason === 'string' && <div className="alert warn">Cancelled — {slip.cancelReason}</div>}

      {budget && job && budget.lines.length > 0 && <SlipBudgetCard budget={budget} job={job} />}
      {String(slip.kind) === 'PROJECT_STOCK' && job && (
        <div className="alert info">These goods were bought for {job.number} and charged to its budget when they arrived. This slip charges nothing more.</div>
      )}

      <div className="card">
        <h3 className="card-title">Release details</h3>
        <dl className="kv">
          <dt>Purpose</dt>
          <dd>{purposeLabel}</dd>
          <dt>Requested by</dt>
          <dd>
            {requestedBy.name}
            {requestedBy.position ? <span className="muted"> · {requestedBy.position}</span> : null}
            {requestedBy.id !== preparedBy.id ? <span className="muted"> · prepared by {preparedBy.name}</span> : null}
          </dd>
          {str('reason') && (
            <>
              <dt>Why no source document</dt>
              <dd>{str('reason')}</dd>
            </>
          )}
          <dt>PO ref. · DR ref.</dt>
          <dd>
            {str('poReference') ?? '—'} · {str('drReference') ?? '—'}
          </dd>
          <dt>Authorized person / courier</dt>
          <dd>{[str('receivedByName'), str('courierCompany'), str('courierContact')].filter(Boolean).join(' · ') || '—'}</dd>
          <dt>Vehicle</dt>
          <dd>{str('vehicle') ?? '—'}</dd>
          <dt>Destination</dt>
          <dd>{str('destination') ?? (job ? `${job.number} — ${job.name}` : '—')}</dd>
          {str('returnBy') && (
            <>
              <dt>Expected back</dt>
              <dd>{formatDate(str('returnBy')!)}</dd>
            </>
          )}
          {str('notes') && (
            <>
              <dt>Special instructions</dt>
              <dd className="activity-notes">{str('notes')}</dd>
            </>
          )}
        </dl>
      </div>

      <div className="card">
        <h3 className="card-title">Items</h3>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Item</th>
                <th>Serial / batch</th>
                <th>Condition</th>
                {!!(so || pr) && <th>Against</th>}
                {!!budget && <th>Budget line</th>}
                <th className="right">Qty</th>
                <th className="right">{pulledOut ? 'Unit cost' : 'Unit cost (est.)'}</th>
                <th className="right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>
                    <div>
                      <strong>{i.item.name}</strong>
                    </div>
                    {i.item.description && !i.item.name.toLowerCase().includes(i.item.description.toLowerCase()) && <div className="muted">{i.item.description}</div>}
                    <div className="faint mono">
                      {i.item.partNumber ?? i.item.code}
                      {i.item.brand ? ` · ${i.item.brand}` : ''}
                    </div>
                  </td>
                  <td>{i.serialNo ?? <span className="faint">—</span>}</td>
                  <td>{i.condition ?? <span className="faint">—</span>}</td>
                  {!!(so || pr) && (
                    <td>
                      {i.sourceLine?.title ?? <span className="faint">—</span>}
                      {i.sourceLine && i.sourceQty != null && (
                        <div className="faint">{i.sourceQty > 0 ? `completes ${i.sourceQty} ${i.sourceLine.unit}` : 'a part — completes nothing by itself'}</div>
                      )}
                    </td>
                  )}
                  {!!budget && <td>{i.costCategory?.name ?? <span className="faint">{i.orderStock ? 'not charged again' : '—'}</span>}</td>}
                  <td className="right mono">
                    {i.quantity} {i.item.unit}
                  </td>
                  <td className="right mono">{formatMoney(i.unitCost)}</td>
                  <td className="right mono">{formatMoney(i.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={(so || pr ? 4 : 3) + (budget ? 1 : 0) + 2} className="right">
                  Total cost
                </th>
                <td className="right mono">
                  <strong>{formatMoney(items.reduce((s, i) => s + Math.round(Number(i.amount) * 100), 0) / 100)}</strong>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="faint proc-card-note">
          {pulledOut
            ? "At the warehouse's average cost when it went out. The cost shows on this page only — never on the printed slip."
            : "An estimate at the warehouse's average cost today; fixed when it is pulled out. The cost shows on this page only — never on the printed slip."}
        </p>
        {releasedBy && typeof slip.releasedAt === 'string' && (
          <p className="faint proc-card-note">
            Released from {warehouse.name} by {releasedBy.name} on {formatDate(slip.releasedAt)}
          </p>
        )}
      </div>

      <Attachments
        entityType="pullout_slip"
        entityId={String(id)}
        title="Gate pass and documents"
        hint="The signed slip, the gate clearance or photos of what left — printed behind the slip"
        canEdit={slip.canEdit === true || slip.canWithdraw === true}
      />
    </div>
  );
}

/**
 * The pull-out slips raised against a sales order or a request — a card on
 * that document's page, for a reader of the register; hidden, never empty,
 * without it (a cross-module card's rule).
 */
export function PulloutCard({ salesOrderId, requestId }: { salesOrderId?: string; requestId?: string }) {
  const { can } = useAuth();
  const [rows, setRows] = useState<PulloutRow[] | null>(null);
  const may = can('gchain.pullout_slips.view_all') || can('gchain.pullout_slips.view_own');
  useEffect(() => {
    if (!may) return;
    let live = true;
    api
      .get<{ rows: PulloutRow[] }>(`/pullout-slips${qs({ salesOrderId, requestId, pageSize: 50 })}`)
      .then((r) => live && setRows(r.rows))
      .catch(() => live && setRows([]));
    return () => {
      live = false;
    };
  }, [may, salesOrderId, requestId]);
  if (!may || !rows || rows.length === 0) return null;
  return (
    <div className="card">
      <h3 className="card-title">Pulled out</h3>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Number</th>
              <th>Warehouse</th>
              <th>Date</th>
              <th className="right">Lines</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link className="mono" to={`/g-chain/pullout-slips/${r.id}`}>
                    {r.number}
                  </Link>
                </td>
                <td>{r.warehouse.name}</td>
                <td>{formatDate(r.pulloutDate)}</td>
                <td className="right">{r.lineCount}</td>
                <td>
                  <StatusBadge status={r.status} extra={PULLOUT_TONES} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
