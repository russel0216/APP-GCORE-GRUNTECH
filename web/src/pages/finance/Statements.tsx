import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { todayLocal } from '../../lib/day';
import { ApprovalStepper, DecisionNote, DocumentApproval, previewSteps, type PreviewRoute } from '../../components/ApprovalStepper';
import { useConfirm } from '../../components/Confirm';
import { CustomerPicker } from '../../components/CustomerPicker';
import { DataList, type Column } from '../../components/DataList';
import { useBackLink, useUnsavedChanges } from '../../components/Navigation';
import { PersonSelect, usePeople } from '../../components/People';
import { RecordHeader } from '../../components/RecordHeader';
import { ErrorBox, Field, Loading, StatusBadge, formatDate, formatMoney, useToast } from '../../components/ui';

/**
 * Statements of account sent for signature (2026-12-26): the salesperson,
 * Princess Martinez and the Finance Manager each approve one, and their names
 * print on it with the date and time. Reached from Accounts Receivable, a
 * customer and an invoice. The record page has no web Guard: a salesperson
 * signs with no Accounts Receivable right, and the API decides.
 */

const BASE = '/g-fin/ar/statements';
const TONES = { APPROVED: 'ok', PENDING_APPROVAL: 'warn' } as const;

interface Row {
  id: string;
  number: string;
  asOf: string;
  total: number;
  status: string;
  createdAt: string;
  customer: { id: string; code: string; name: string };
  salesperson: { id: string; name: string };
  createdBy: { id: string; name: string };
}

interface Detail extends Row {
  data: {
    total: number;
    overdue: number;
    awaiting: number;
    open: { number: string; siNumber: string | null; invoiceDate: string; countered: string | null; dueDate: string | null; late: number; collected: number; balance: number }[];
    collections: { date: string; or: string; how: string; applied: string; amount: number }[];
  };
  canSubmit: boolean;
  canWithdraw: boolean;
  canDelete: boolean;
  approvalRoute: PreviewRoute | null;
}

export function Statements() {
  const navigate = useNavigate();
  const { can } = useAuth();
  useBackLink('/g-fin/ar', 'Accounts Receivable');
  const columns: Column<Row>[] = [
    { key: 'number', label: 'Number', sortKey: 'number', render: (r) => <span className="mono">{r.number}</span> },
    { key: 'customer', label: 'Customer', render: (r) => r.customer.name },
    { key: 'asOf', label: 'As of', sortKey: 'asOf', render: (r) => formatDate(r.asOf) },
    { key: 'salesperson', label: 'Sales personnel', render: (r) => r.salesperson.name },
    { key: 'total', label: 'Total due', sortKey: 'total', align: 'right', render: (r) => formatMoney(r.total) },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} extra={TONES} /> },
  ];
  return (
    <div>
      <h1 className="visually-hidden">Statements of Account</h1>
      <DataList<Row>
        printButton
        exportable={false}
        listKey="statements"
        endpoint="/statements"
        printPath="/api/statements/pdf"
        columns={columns}
        rowKey={(r) => r.id}
        searchPlaceholder="Search number, customer…"
        emptyTitle="No statement sent for signature yet"
        onRowClick={(r) => navigate(`${BASE}/${r.id}`)}
        filters={[
          {
            key: 'status',
            label: 'Status',
            options: [
              { value: 'DRAFT', label: 'Draft' },
              { value: 'PENDING_APPROVAL', label: 'Waiting for signatures' },
              { value: 'APPROVED', label: 'Signed' },
            ],
          },
        ]}
        actions={
          can('gfin.ar.create') ? (
            <Link className="btn btn-primary btn-sm" to={`${BASE}/new`}>
              + New statement
            </Link>
          ) : null
        }
      />
    </div>
  );
}

export function StatementNew() {
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const presetId = params.get('customerId');
  const presetName = params.get('customer');
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(presetId ? { id: presetId, name: presetName ?? 'Customer' } : null);
  const [asOf, setAsOf] = useState(todayLocal());
  const [seller, setSeller] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { people } = usePeople('gops.quotations.create');
  useBackLink(BASE, 'Statements of Account');
  useUnsavedChanges(!!customer && customer.id !== presetId && !busy);

  // Whose account it is, from the customer's latest invoice.
  const customerId = customer?.id;
  useEffect(() => {
    if (!customerId) return;
    let live = true;
    api
      .get<{ salesperson: { id: string } | null }>(`/statements/salesperson${qs({ customerId })}`)
      .then((r) => live && setSeller(r.salesperson?.id ?? ''))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [customerId]);

  async function save() {
    if (!customer) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api.post<Detail>('/statements', { customerId: customer.id, salespersonId: seller, asOf });
      toast('ok', `${made.number} saved as a draft`);
      navigate(`${BASE}/${made.id}`, { replace: true });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="page-head">
        <h1>New statement of account</h1>
        <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || !customer || !seller || !asOf}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
      <ErrorBox error={error} />
      <div className="card">
        <div className="grid grid-2">
          <Field label="Customer" required>
            <CustomerPicker value={customer} onChange={(c) => setCustomer(c ? { id: c.id, name: c.name } : null)} allowCreate={false} />
          </Field>
          <Field label="As of" required>
            <input type="date" value={asOf} max={todayLocal()} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
          <Field label="Sales personnel" required hint="Signs it first. Filled from the customer’s latest invoice.">
            <PersonSelect value={seller} onChange={setSeller} people={people} placeholder="— choose —" required />
          </Field>
        </div>
      </div>
    </div>
  );
}

export function StatementPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const [row, setRow] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [sending, setSending] = useState(false);
  const reader = can('gfin.ar.view_all');
  useBackLink(reader ? BASE : '/my-work', reader ? 'Statements of Account' : 'My Work');

  const load = useCallback(async () => {
    try {
      setRow(await api.get<Detail>(`/statements/${id}`));
      setReload((n) => n + 1);
    } catch (err) {
      setError(err);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error && !row) return <ErrorBox error={error} />;
  if (!row) return <Loading />;

  async function submit() {
    setSending(true);
    setError(null);
    try {
      await api.post(`/statements/${id}/submit`);
      toast('ok', 'Sent for signature');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  }

  return (
    <div>
      <RecordHeader
        type="Statement of Account"
        code={row.number}
        title={row.customer.name}
        status={row.status}
        statusExtra={TONES}
        amount={formatMoney(row.total)}
        amountLabel="Total due"
        meta={
          <>
            As of {formatDate(row.asOf)} · prepared by {row.createdBy.name} · sales personnel {row.salesperson.name}
          </>
        }
        actions={
          row.canSubmit && (
            <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={sending}>
              {sending ? 'Sending…' : 'Submit for approval'}
            </button>
          )
        }
        print={`/api/statements/${row.id}/pdf`}
        more={[
          row.canWithdraw && {
            label: 'Pull back to draft',
            confirm: {
              title: `Pull ${row.number} back to draft?`,
              body: 'Signatures already given are withdrawn, and whoever it waits on is told.',
              confirmLabel: 'Pull back',
              tone: 'primary',
              onConfirm: async () => {
                await api.post(`/statements/${row.id}/withdraw`);
                toast('ok', 'Pulled back to draft');
                await load();
              },
            },
          },
          row.canDelete && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${row.number}?`,
              body: 'The draft is removed. The invoices are not touched.',
              confirmLabel: 'Delete',
              onConfirm: async () => {
                await api.del(`/statements/${row.id}`);
                toast('ok', 'Deleted');
                navigate(BASE);
              },
            },
          },
        ]}
        confirm={confirm}
      />
      <ErrorBox error={error} />
      {row.status === 'DRAFT' && row.approvalRoute && (
        <div className="card">
          <h3 className="card-title">Submit for approval sends it to</h3>
          <ApprovalStepper steps={previewSteps(row.approvalRoute)} />
        </div>
      )}
      {row.status === 'APPROVED' && <div className="alert ok">Signed by everyone. The names, dates and times print on the statement.</div>}
      <DecisionNote documentType="statement" documentId={row.id} reloadToken={reload} />
      {row.status !== 'DRAFT' && <DocumentApproval documentType="statement" documentId={row.id} reloadToken={reload} />}
      <div className="card">
        <h3 className="card-title">Open invoices</h3>
        <p className="faint">
          {formatMoney(row.data.overdue)} overdue
          {row.data.awaiting > 0 && <> · {formatMoney(row.data.awaiting)} awaiting countering</>}
          {row.status !== 'DRAFT' && ' · figures kept as they were when it was sent'}
        </p>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>SI No.</th>
                <th>Dated</th>
                <th>Due</th>
                <th className="right">Days late</th>
                <th className="right">Collected</th>
                <th className="right">Balance</th>
              </tr>
            </thead>
            <tbody>
              {row.data.open.map((i) => (
                <tr key={i.number}>
                  <td className="mono">{i.siNumber ?? i.number}</td>
                  <td>{formatDate(i.invoiceDate)}</td>
                  <td>{i.countered && i.dueDate ? formatDate(i.dueDate) : 'Once countered'}</td>
                  <td className="right">{i.late > 0 ? i.late : ''}</td>
                  <td className="right">{formatMoney(i.collected)}</td>
                  <td className="right">{formatMoney(i.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="card">
        <h3 className="card-title">Collections of the last 90 days</h3>
        {row.data.collections.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>OR No.</th>
                  <th>Method / reference</th>
                  <th>Applied to</th>
                  <th className="right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {row.data.collections.map((c, n) => (
                  <tr key={n}>
                    <td>{formatDate(c.date)}</td>
                    <td className="mono">{c.or}</td>
                    <td>{c.how}</td>
                    <td>{c.applied}</td>
                    <td className="right">{formatMoney(c.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
