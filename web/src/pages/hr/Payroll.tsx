import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DataList, type Column } from '../../components/DataList';
import { Empty, ErrorBox, Field, PdfButton, Loading, Modal, ModalFoot, StatusBadge, formatDate, formatMoney, useToast } from '../../components/ui';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import { useBackLink } from '../../components/Navigation';
import { Stat } from '../../components/charts';
import { NumberInput } from '../../components/NumberInput';
import { ApprovalStepper, DecisionNote, DocumentApproval, previewSteps, type PreviewRoute } from '../../components/ApprovalStepper';
import { dayKeyOf } from '../../lib/day';

/**
 * G-HR › Payroll › Payroll Runs (2026-12-03, push 2): a run per cutoff — the
 * people checked against the records, then a payslip each, worked out from
 * attendance, approved leave and overtime, the holidays and Payroll Settings.
 * `docs/notes/P-payroll-2026-12-03.md`.
 */

const BASE = '/g-hr/payroll/runs';

interface RunRow {
  id: string;
  number: string;
  cutoffKey: string;
  cutoffLabel: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  people: number;
  payslips: number;
  gross: number;
  net: number;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
}

interface CutoffChoice {
  key: string;
  label: string;
  run: string | null;
}

const RUN_STATUSES = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PENDING_APPROVAL', label: 'Pending approval' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'RELEASED', label: 'Released' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export function PayrollRuns() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [cutoffs, setCutoffs] = useState<CutoffChoice[]>([]);
  const [opening, setOpening] = useState(false);

  const columns: Column<RunRow>[] = [
    { key: 'number', label: 'Number', sortKey: 'number', render: (r) => <span className="mono">{r.number}</span> },
    { key: 'cutoff', label: 'Cutoff', sortKey: 'cutoffKey', render: (r) => r.cutoffLabel },
    { key: 'people', label: 'People', align: 'right', render: (r) => r.people.toLocaleString() },
    { key: 'payslips', label: 'Payslips', align: 'right', render: (r) => r.payslips.toLocaleString() },
    { key: 'gross', label: 'Gross', align: 'right', render: (r) => formatMoney(r.gross) },
    { key: 'net', label: 'Net pay', align: 'right', render: (r) => formatMoney(r.net) },
    { key: 'by', label: 'Prepared by', optional: true, render: (r) => r.createdBy?.name ?? '—' },
    { key: 'status', label: 'Status', sortKey: 'status', render: (r) => <StatusBadge status={r.status} /> },
  ];

  return (
    <div>
      <h1 className="visually-hidden">Payroll Runs</h1>
      <DataList<RunRow>
        printButton
        exportable={false}
        listKey="payroll-runs"
        endpoint="/payroll/runs"
        printPath="/api/payroll/runs/pdf"
        columns={columns}
        rowKey={(r) => r.id}
        scoped
        searchPlaceholder="Search number or cutoff…"
        emptyTitle="No payroll run yet"
        emptyHint="Open one for a cutoff: the people are checked against their records, then a payslip is generated for each."
        onRowClick={(r) => navigate(`${BASE}/${r.id}`)}
        onSummary={(s) => setCutoffs(((s as { cutoffs?: CutoffChoice[] }).cutoffs ?? []) as CutoffChoice[])}
        filters={[{ key: 'status', label: 'Status', options: RUN_STATUSES }]}
        actions={
          can('ghr.payroll_runs.create') ? (
            <button className="btn btn-primary btn-sm" onClick={() => setOpening(true)}>
              + New payroll run
            </button>
          ) : null
        }
      />
      {opening && <NewRunModal cutoffs={cutoffs} onClose={() => setOpening(false)} onSaved={(id) => navigate(`${BASE}/${id}`)} />}
    </div>
  );
}

function NewRunModal({ cutoffs, onClose, onSaved }: { cutoffs: CutoffChoice[]; onClose: () => void; onSaved: (id: string) => void }) {
  const free = cutoffs.filter((c) => !c.run);
  const [cutoffKey, setCutoffKey] = useState(free[1]?.key ?? free[0]?.key ?? '');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const saved = await api.post<{ id: string }>('/payroll/runs', { cutoffKey, notes: notes.trim() || null });
      onSaved(saved.id);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New payroll run"
      onClose={onClose}
      footer={
        <ModalFoot onCancel={onClose} busy={busy}>
          <button className="btn btn-primary" onClick={save} disabled={busy || !cutoffKey}>
            {busy ? 'Opening…' : 'Open the run'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />
      <Field label="Cutoff" required hint="Everyone employed for a day of it is put on the run; you tick who is paid at checking.">
        <select value={cutoffKey} onChange={(e) => setCutoffKey(e.target.value)} required>
          {cutoffs.map((c) => (
            <option key={c.key} value={c.key} disabled={!!c.run}>
              {c.label}
              {c.run ? ` — ${c.run}` : ''}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Notes">
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </Modal>
  );
}

// ── The run ───────────────────────────────────────────────────────────────────

interface Problem {
  code: string;
  words: string;
  dates: string[];
  notice: boolean;
}

interface RunPerson {
  payslipId: string;
  employeeId: string;
  employeeNo: string | null;
  name: string;
  position: string | null;
  team: { id: string; code: string; name: string } | null;
  employmentType: string;
  payBasis: 'DAILY' | 'MONTHLY' | null;
  included: boolean;
  excludeReason: string | null;
  problems: Problem[];
  generatedAt: string | null;
  daysWorked: number;
  overtimeHours: number;
  grossPay: number;
  deductions: number;
  netPay: number;
}

interface RunDetail {
  id: string;
  number: string;
  status: string;
  cutoffLabel: string;
  periodStart: string;
  periodEnd: string;
  cutoffOpen: boolean;
  notes: string | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  generatedAt: string | null;
  people: RunPerson[];
  problems: { code: string; words: string; people: number; notice: boolean }[];
  totals: { people: number; included: number; payslips: number; gross: number; deductions: number; net: number; employerShare: number };
  approvedAt: string | null;
  approvedBy: { id: string; name: string } | null;
  payDate: string | null;
  releasedAt: string | null;
  releasedBy: { id: string; name: string } | null;
  cancelReason: string | null;
  approvalRoute: PreviewRoute | null;
  canEdit: boolean;
  canWithdraw: boolean;
  canCancel: boolean;
  canRelease: boolean;
  canDelete: boolean;
}

const BASIS_WORDS: Record<string, string> = { DAILY: 'Daily', MONTHLY: 'Monthly' };
const shortDate = (k: string) => {
  const [, m, d] = k.split('-').map(Number);
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}`;
};

export function PayrollRunPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [run, setRun] = useState<RunDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [team, setTeam] = useState('');
  const [basis, setBasis] = useState('');
  const [problem, setProblem] = useState('');
  const [shown, setShown] = useState<'all' | 'in' | 'out'>('all');
  const [releasing, setReleasing] = useState(false);
  const [reload, setReload] = useState(0);

  const load = useCallback(() => {
    api
      .get<RunDetail>(`/payroll/runs/${id}`)
      .then((r) => {
        setRun(r);
        setReload((n) => n + 1);
      })
      .catch(setError);
  }, [id]);
  useEffect(load, [load]);

  const teams = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of run?.people ?? []) if (p.team) seen.set(p.team.id, p.team.code);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [run]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (run?.people ?? []).filter(
      (p) =>
        (!needle || p.name.toLowerCase().includes(needle) || (p.employeeNo ?? '').toLowerCase().includes(needle)) &&
        (!team || (team === 'none' ? !p.team : p.team?.id === team)) &&
        (!basis || (basis === 'none' ? !p.payBasis : p.payBasis === basis)) &&
        (!problem || (problem === 'any' ? p.problems.some((x) => !x.notice) : p.problems.some((x) => x.code === problem))) &&
        (shown === 'all' || (shown === 'in' ? p.included : !p.included)),
    );
  }, [run, q, team, basis, problem, shown]);

  if (error && !run) return <ErrorBox error={error} />;
  if (!run) return <Loading />;

  async function generate() {
    if (!run) return;
    setBusy(true);
    setError(null);
    try {
      const out = await api.post<{ generated: number; skipped: { name: string; why: string }[] }>(`/payroll/runs/${run.id}/generate`, {});
      toast(
        out.skipped.length ? 'error' : 'ok',
        `${out.generated} payslip${out.generated === 1 ? '' : 's'} generated${out.skipped.length ? ` — ${out.skipped.length} left without one: ${out.skipped.map((s) => s.name).join(', ')} (no pay rate)` : ''}`,
      );
      load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function setIncluded(ids: string[], included: boolean, reason?: string) {
    if (!run) return;
    await api.put(`/payroll/runs/${run.id}/include`, { employeeIds: ids, included, reason: reason || null });
    setTicked(new Set());
    load();
  }

  async function submit() {
    if (!run) return;
    await api.post(`/payroll/runs/${run.id}/submit`);
    toast('ok', 'Sent for approval');
    load();
  }

  const fixable = run.problems.filter((p) => !p.notice).reduce((t, p) => t + p.people, 0);
  const allShownTicked = rows.length > 0 && rows.every((r) => ticked.has(r.employeeId));

  return (
    <div className="stack">
      <RecordHeader
        type="PAYROLL RUN"
        code={run.number}
        status={run.status}
        title={run.cutoffLabel}
        meta={`Prepared by ${run.createdBy?.name ?? '—'} · ${formatDate(run.createdAt)}${run.generatedAt ? ` · payslips generated ${formatDate(run.generatedAt)}` : ''}`}
        amount={formatMoney(run.totals.net)}
        amountLabel="Net pay"
        confirm={confirm}
        print={run.totals.payslips ? `/api/payroll/runs/${run.id}/register.pdf` : undefined}
        actions={
          run.canEdit ? (
            <>
              <button className={`btn${run.totals.payslips ? '' : ' btn-primary'}`} onClick={generate} disabled={busy || run.totals.included === 0}>
                {busy ? 'Generating…' : run.totals.payslips ? 'Generate payslips again' : 'Generate payslips'}
              </button>
              {run.totals.payslips > 0 && (
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    confirm.ask({
                      title: `Submit ${run.number} for approval?`,
                      body: `${run.totals.payslips} payslips.${fixable ? ` ${fixable} ${fixable === 1 ? 'person still has' : 'people still have'} a problem in their records.` : ''} If a record was corrected since the payslips were generated, generate them again first.`,
                      confirmLabel: 'Submit for approval',
                      tone: 'primary',
                      onConfirm: submit,
                    })
                  }
                >
                  Submit for approval
                </button>
              )}
            </>
          ) : run.canRelease && !releasing ? (
            <button className="btn btn-primary" onClick={() => setReleasing(true)}>
              Release payslips
            </button>
          ) : null
        }
        more={[
          run.canWithdraw && {
            label: 'Pull back to draft',
            confirm: {
              title: `Pull ${run.number} back to draft?`,
              body: 'It is withdrawn from the approver, who is told.',
              confirmLabel: 'Pull back',
              tone: 'primary',
              onConfirm: async () => {
                await api.post(`/payroll/runs/${run.id}/withdraw`);
                toast('ok', 'Pulled back to draft');
                load();
              },
            },
          },
          run.totals.payslips > 0 && {
            label: 'Register in Excel',
            onSelect: () => registerExcel(run.id).catch(setError),
          },
          run.canEdit && {
            label: 'Add people new to the cutoff',
            onSelect: async () => {
              const out = await api.post<{ added: number }>(`/payroll/runs/${run.id}/people`, {});
              toast('ok', out.added ? `${out.added} added` : 'Everyone employed in the cutoff is already on the run');
              load();
            },
          },
          run.canCancel && {
            label: 'Cancel payroll run',
            danger: true,
            confirm: {
              title: `Cancel ${run.number}?`,
              body: 'Nobody is paid from it, and a new run may be opened for the cutoff.',
              reason: 'required',
              minReason: 3,
              confirmLabel: 'Cancel payroll run',
              onConfirm: async (reason: string) => {
                await api.post(`/payroll/runs/${run.id}/cancel`, { reason });
                toast('ok', 'Cancelled');
                load();
              },
            },
          },
          run.canDelete && {
            label: 'Delete',
            danger: true,
            confirm: {
              title: `Delete ${run.number}?`,
              body: 'The run and every payslip generated on it go. Nothing was paid from a draft.',
              confirmLabel: 'Delete',
              onConfirm: async () => {
                await api.del(`/payroll/runs/${run.id}`);
                navigate(BASE);
              },
            },
          },
        ]}
      />
      {confirm.bar}
      <ErrorBox error={error} />
      {releasing && run.canRelease && (
        <ReleasePanel
          run={run}
          onClose={() => setReleasing(false)}
          onDone={() => {
            setReleasing(false);
            load();
          }}
        />
      )}
      {run.status === 'APPROVED' && (
        <div className="alert info">
          Approved by {run.approvedBy?.name ?? '—'} — not released yet. Employees see their payslips, and cash advance deductions are recorded, only on release.
        </div>
      )}
      {run.status === 'RELEASED' && (
        <div className="alert ok">
          Released by {run.releasedBy?.name ?? '—'} · paid {run.payDate ? formatDate(run.payDate) : '—'}. Each employee reads their own payslip under My Records › Payslips.
        </div>
      )}
      {run.status === 'CANCELLED' && <div className="alert warn">Cancelled — {run.cancelReason}</div>}
      <DecisionNote documentType="payroll_run" documentId={run.id} reloadToken={reload} />
      {run.status === 'DRAFT' && run.approvalRoute && (
        <div className="card">
          <h3 className="card-title">Submit for approval sends it to</h3>
          <ApprovalStepper steps={previewSteps(run.approvalRoute)} />
        </div>
      )}
      {run.status !== 'DRAFT' && <DocumentApproval documentType="payroll_run" documentId={run.id} reloadToken={reload} />}
      {run.status === 'DRAFT' && run.cutoffOpen && (
        <div className="alert warn">The cutoff is not over yet ({shortDate(run.periodEnd)}): days still to come are not counted as absences, and the records may still change.</div>
      )}

      <div className="kpi-grid">
        <Stat label="People on the run" value={run.totals.people.toLocaleString()} hint={`${run.totals.included} to be paid`} />
        <Stat label="To fix first" value={fixable.toLocaleString()} accent={fixable ? 'warn' : 'ok'} hint="people with a problem in their records" />
        <Stat label="Payslips" value={run.totals.payslips.toLocaleString()} />
        <Stat label="Gross" value={formatMoney(run.totals.gross)} />
        <Stat label="Employer share" value={formatMoney(run.totals.employerShare)} hint="SSS, PhilHealth, Pag-IBIG — the company’s cost" />
      </div>

      {run.totals.payslips > 0 && <RegisterCard runId={run.id} stamp={run.generatedAt ?? ''} />}

      <div className="card stack">
        <div className="card-head">
          <h3 className="card-title">Checking</h3>
        </div>
        <div className="row">
          <button type="button" className={`btn btn-sm${problem === '' ? ' btn-primary' : ''}`} onClick={() => setProblem('')}>
            Everyone
          </button>
          <button type="button" className={`btn btn-sm${problem === 'any' ? ' btn-primary' : ''}`} onClick={() => setProblem('any')}>
            Anything to fix ({fixable})
          </button>
          {run.problems
            .filter((p) => p.people)
            .map((p) => (
              <button key={p.code} type="button" className={`btn btn-sm${problem === p.code ? ' btn-primary' : ''}`} onClick={() => setProblem(p.code)}>
                {p.words} ({p.people})
              </button>
            ))}
        </div>
        <div className="rep-grid">
          <input type="search" placeholder="Search name or employee no.…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" />
          <select value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team">
            <option value="">Every team</option>
            {teams.map(([tid, code]) => (
              <option key={tid} value={tid}>
                {code}
              </option>
            ))}
            <option value="none">No team</option>
          </select>
          <select value={basis} onChange={(e) => setBasis(e.target.value)} aria-label="Paid by">
            <option value="">Daily and monthly</option>
            <option value="DAILY">Daily-paid</option>
            <option value="MONTHLY">Monthly-paid</option>
            <option value="none">No pay basis</option>
          </select>
          <select value={shown} onChange={(e) => setShown(e.target.value as typeof shown)} aria-label="Included">
            <option value="all">Included and left out</option>
            <option value="in">Included</option>
            <option value="out">Left out</option>
          </select>
        </div>
        {run.canEdit && ticked.size > 0 && (
          <div className="list-bulk">
            <span>{ticked.size} ticked</span>
            <button type="button" className="btn btn-sm" onClick={() => setIncluded([...ticked], true)}>
              Include
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                confirm.ask({
                  title: `Leave ${ticked.size} ${ticked.size === 1 ? 'person' : 'people'} out of this run?`,
                  body: 'They get no payslip on it. Their records are untouched.',
                  confirmLabel: 'Leave out',
                  reason: 'optional',
                  onConfirm: (reason) => setIncluded([...ticked], false, reason),
                })
              }
            >
              Leave out…
            </button>
          </div>
        )}
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                {run.canEdit && (
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Tick everyone shown"
                      checked={allShownTicked}
                      onChange={() => setTicked(allShownTicked ? new Set() : new Set(rows.map((r) => r.employeeId)))}
                    />
                  </th>
                )}
                <th>Employee</th>
                <th>Team</th>
                <th>Paid by</th>
                <th>What the records say</th>
                <th className="right">Days</th>
                <th className="right">OT hrs</th>
                <th className="right">Gross</th>
                <th className="right">Net pay</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={run.canEdit ? 9 : 8} className="muted">
                    Nobody matches.
                  </td>
                </tr>
              )}
              {rows.map((p) => (
                <tr key={p.employeeId} className={p.included ? undefined : 'muted'}>
                  {run.canEdit && (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Tick ${p.name}`}
                        checked={ticked.has(p.employeeId)}
                        onChange={() =>
                          setTicked((t) => {
                            const next = new Set(t);
                            if (next.has(p.employeeId)) next.delete(p.employeeId);
                            else next.add(p.employeeId);
                            return next;
                          })
                        }
                      />
                    </td>
                  )}
                  <td>
                    <div>
                      <strong>{p.name}</strong>
                    </div>
                    <div className="muted">
                      {[p.employeeNo, p.position].filter(Boolean).join(' · ')}
                      {!p.included && ` · left out${p.excludeReason ? `: ${p.excludeReason}` : ''}`}
                    </div>
                  </td>
                  <td>{p.team?.code ?? '—'}</td>
                  <td>{p.payBasis ? BASIS_WORDS[p.payBasis] : '—'}</td>
                  <td>
                    {p.problems.length === 0 ? (
                      <span className="badge ok">Clear</span>
                    ) : (
                      p.problems.map((x) => (
                        <div key={x.code}>
                          <span className={`badge ${x.notice ? 'info' : 'warn'}`}>{x.words}</span>
                          {x.dates.length > 0 && <span className="muted"> {x.dates.slice(0, 4).map(shortDate).join(', ')}{x.dates.length > 4 ? ` +${x.dates.length - 4}` : ''}</span>}
                        </div>
                      ))
                    )}
                  </td>
                  <td className="right">{p.generatedAt ? p.daysWorked : '—'}</td>
                  <td className="right">{p.generatedAt ? p.overtimeHours : '—'}</td>
                  <td className="right">{p.generatedAt ? formatMoney(p.grossPay) : '—'}</td>
                  <td className="right">
                    {p.generatedAt ? <Link to={`${BASE}/${run.id}/payslips/${p.payslipId}`}>{formatMoney(p.netPay)}</Link> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** The day paid, then the release: payslips open, cash advance deductions recorded. */
function ReleasePanel({ run, onClose, onDone }: { run: RunDetail; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const today = dayKeyOf(new Date());
  const [payDate, setPayDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function release() {
    setBusy(true);
    setError(null);
    try {
      const out = await api.post<{ released: number; told: number; repayments: number }>(`/payroll/runs/${run.id}/release`, { payDate });
      toast('ok', `${out.released} payslips released — ${out.told} told${out.repayments ? `, ${out.repayments} cash advance repayments recorded` : ''}`);
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="card-title">Release {run.totals.payslips} payslips</h3>
      </div>
      <ErrorBox error={error} />
      <Field label="Pay date" required hint="Printed on the payslips; cash advance deductions are recorded as repayments on this day.">
        <input type="date" value={payDate} min={run.periodStart} max={today} onChange={(e) => setPayDate(e.target.value)} />
      </Field>
      <p className="muted">Each employee is told and can open their payslip. A released run is final: put a mistake right as an adjustment on the next one.</p>
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={onClose} disabled={busy}>
          Not yet
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={release} disabled={busy || !payDate}>
          {busy ? 'Releasing…' : 'Release'}
        </button>
      </div>
    </div>
  );
}

// ── The register (push 3) ────────────────────────────────────────────────────

type RegisterKey =
  | 'basic'
  | 'lateUndertime'
  | 'overtime'
  | 'allowances'
  | 'adjustments'
  | 'gross'
  | 'sss'
  | 'philhealth'
  | 'pagibig'
  | 'tax'
  | 'otherDeductions'
  | 'net'
  | 'employer';
type RegisterFigures = Record<RegisterKey, number>;
interface RegisterRow extends RegisterFigures {
  payslipId: string;
  employeeNo: string | null;
  name: string;
  position: string | null;
  daysWorked: number;
  overtimeHours: number;
  overridden: boolean;
}
interface Register {
  run: { number: string; cutoffLabel: string };
  columns: { key: RegisterKey; label: string }[];
  groups: { team: { id: string; code: string; name: string } | null; rows: RegisterRow[]; total: RegisterFigures }[];
  total: RegisterFigures;
  people: number;
}

/** The register as an .xlsx, written in the browser: a row a person, a subtotal a team, the total. */
async function registerExcel(runId: string) {
  const reg = await api.get<Register>(`/payroll/runs/${runId}/register?export=xlsx`);
  const { downloadWorkbook } = await import('../../lib/spreadsheetWrite');
  const head = ['Team', 'Employee no.', 'Employee', 'Position', 'Days worked', 'OT hours', ...reg.columns.map((c) => c.label), 'Changed by HR'];
  const money = (r: RegisterFigures) => reg.columns.map((c) => r[c.key]);
  const rows: (string | number | null)[][] = [];
  for (const g of reg.groups) {
    const team = g.team?.code ?? 'No team';
    for (const r of g.rows) rows.push([team, r.employeeNo, r.name, r.position, r.daysWorked, r.overtimeHours, ...money(r), r.overridden ? 'Yes' : '']);
    rows.push([team, null, `Subtotal — ${team} (${g.rows.length})`, null, null, null, ...money(g.total), null]);
  }
  rows.push([null, null, `Total (${reg.people})`, null, null, null, ...money(reg.total), null]);
  downloadWorkbook(`Payroll Register ${reg.run.number}.xlsx`, 'Register', head, rows, [8, 14, 28, 22, 10, 9, ...reg.columns.map(() => 14), 12]);
}

/** The run's figures by team — the register's subtotals. */
function RegisterCard({ runId, stamp }: { runId: string; stamp: string }) {
  const [reg, setReg] = useState<Register | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api.get<Register>(`/payroll/runs/${runId}/register`).then(setReg).catch(setError);
  }, [runId, stamp]);
  if (error) return <ErrorBox error={error} />;
  if (!reg) return null;
  const deductions = (r: RegisterFigures) => r.gross - r.net;
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="card-title">Summary by team</h3>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Team</th>
              <th className="right">Payslips</th>
              <th className="right">Basic pay</th>
              <th className="right">Overtime & premiums</th>
              <th className="right">Gross</th>
              <th className="right">Deductions</th>
              <th className="right">Net pay</th>
              <th className="right">Employer share</th>
            </tr>
          </thead>
          <tbody>
            {reg.groups.map((g) => (
              <tr key={g.team?.id ?? 'none'}>
                <td>{g.team ? `${g.team.code} — ${g.team.name}` : 'No team'}</td>
                <td className="right">{g.rows.length}</td>
                <td className="right">{formatMoney(g.total.basic)}</td>
                <td className="right">{formatMoney(g.total.overtime)}</td>
                <td className="right">{formatMoney(g.total.gross)}</td>
                <td className="right">{formatMoney(deductions(g.total))}</td>
                <td className="right">{formatMoney(g.total.net)}</td>
                <td className="right">{formatMoney(g.total.employer)}</td>
              </tr>
            ))}
            <tr>
              <th>Total</th>
              <th className="right">{reg.people}</th>
              <th className="right">{formatMoney(reg.total.basic)}</th>
              <th className="right">{formatMoney(reg.total.overtime)}</th>
              <th className="right">{formatMoney(reg.total.gross)}</th>
              <th className="right">{formatMoney(deductions(reg.total))}</th>
              <th className="right">{formatMoney(reg.total.net)}</th>
              <th className="right">{formatMoney(reg.total.employer)}</th>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── One payslip ──────────────────────────────────────────────────────────────

interface Line {
  id: string;
  kind: 'EARNING' | 'DEDUCTION' | 'CONTRIBUTION' | 'TAX' | 'EMPLOYER';
  code: string;
  label: string;
  quantity: number | null;
  unit: string | null;
  rate: number | null;
  amount: number;
  computedAmount: number;
  overridden: boolean;
  overrideReason: string | null;
  taxable: boolean;
  manual: boolean;
  cashAdvance: { id: string; number: string } | null;
}

interface OpenAdvance {
  id: string;
  number: string;
  balance: number;
  free: number;
}

interface PayslipDetail {
  id: string;
  run: { id: string; number: string; status: string; cutoffLabel: string; payDate: string | null };
  employee: { id: string; employeeNo: string | null; name: string; position: string | null; team: { code: string } | null };
  generatedAt: string | null;
  payBasis: string | null;
  dailyRate: number | null;
  hourlyRate: number | null;
  monthlyRate: number | null;
  daysWorked: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  holidayDays: number;
  restDaysWorked: number;
  overtimeHours: number;
  lateMinutes: number;
  undertimeMinutes: number;
  grossPay: number;
  taxableIncome: number;
  contributions: number;
  /** Left out of the employee's own reading, as canEdit and advances are. */
  employerShare?: number;
  withholdingTax: number;
  deductions: number;
  netPay: number;
  canEdit?: boolean;
  advances?: OpenAdvance[];
  lines: Line[];
}

const UNIT: Record<string, [string, string]> = { day: ['day', 'days'], hour: ['hr', 'hrs'], min: ['min', 'min'] };
const qty = (l: Line) => (l.quantity == null ? '' : `${l.quantity.toLocaleString('en-PH', { maximumFractionDigits: 2 })} ${l.unit ? UNIT[l.unit]?.[l.quantity === 1 ? 0 : 1] ?? l.unit : ''}`);

/** What a change to a line sends: an override, or a line added by hand. */
type LineEdit =
  | { line: Line; amount: string; reason: string }
  | { add: 'EARNING' | 'DEDUCTION'; label: string; amount: string; taxable: boolean; reason: string; advanceId: string };

function LineTable({
  title,
  lines,
  total,
  totalLabel,
  canEdit,
  add,
  base,
  advances = [],
  onChanged,
}: {
  title: string;
  lines: Line[];
  total: number;
  totalLabel: string;
  canEdit?: boolean;
  /** The kind a line added by hand on this card is. */
  add?: 'EARNING' | 'DEDUCTION';
  base?: string;
  /** The person's cash advances still being repaid, for a deduction. */
  advances?: OpenAdvance[];
  onChanged?: () => void;
}) {
  const confirm = useConfirm();
  const [edit, setEdit] = useState<LineEdit | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!edit || !base) return;
    setBusy(true);
    setError(null);
    try {
      if ('line' in edit) await api.put(`${base}/lines/${edit.line.id}`, { amount: Number(edit.amount), reason: edit.reason });
      else await api.post(`${base}/lines`, { kind: edit.add, label: edit.label, amount: Number(edit.amount), taxable: edit.taxable, reason: edit.reason, cashAdvanceId: edit.advanceId || null });
      setEdit(null);
      onChanged?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const repaying = edit && 'add' in edit ? advances.find((a) => a.id === edit.advanceId) : undefined;
  const panel = edit && (
    <tr>
      <td colSpan={canEdit ? 5 : 4}>
        <div className="stack">
          <ErrorBox error={error} />
          <div className="grid grid-2">
            {'add' in edit && edit.add === 'DEDUCTION' && advances.length > 0 && (
              <Field label="Repays a cash advance" hint="Recorded as its repayment when the payroll is released">
                <select
                  value={edit.advanceId}
                  onChange={(e) => {
                    const a = advances.find((x) => x.id === e.target.value);
                    setEdit({ ...edit, advanceId: a?.id ?? '', label: a ? `Cash advance ${a.number}` : '', amount: a ? String(a.free) : '', reason: a ? `Repayment of ${a.number}` : '' });
                  }}
                >
                  <option value="">— no, another deduction —</option>
                  {advances.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.number} — {formatMoney(a.free)} left to deduct
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {'add' in edit && !repaying && (
              <Field label={edit.add === 'EARNING' ? 'Adjustment paid' : 'Deduction'} required>
                <input value={edit.label} maxLength={80} placeholder={edit.add === 'EARNING' ? 'Salary adjustment, refund …' : 'Loan, uniform …'} onChange={(e) => setEdit({ ...edit, label: e.target.value })} />
              </Field>
            )}
            <Field label={'line' in edit ? `Amount — the rules give ${formatMoney(edit.line.computedAmount)}` : 'Amount'} required>
              <NumberInput kind="money" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} />
            </Field>
            <Field label="Why" required hint="HR’s record — the employee does not see it">
              <input value={edit.reason} maxLength={500} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} />
            </Field>
            {'add' in edit && edit.add === 'EARNING' && (
              <Field label="Taxable">
                <label className="row">
                  <input type="checkbox" checked={edit.taxable} onChange={(e) => setEdit({ ...edit, taxable: e.target.checked })} /> Added to the pay the tax is worked on
                </label>
              </Field>
            )}
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => setEdit(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={busy || edit.amount === '' || edit.reason.trim().length < 3 || ('add' in edit && edit.label.trim().length < 2)}>
              Save
            </button>
          </div>
        </div>
      </td>
    </tr>
  );

  return (
    <div className="card">
      <div className="card-head">
        <h3 className="card-title">{title}</h3>
        {canEdit && add && !edit && (
          <button type="button" className="btn btn-sm" onClick={() => setEdit({ add, label: '', amount: '', taxable: false, reason: '', advanceId: '' })}>
            + Add line
          </button>
        )}
      </div>
      {confirm.bar}
      <table className="data">
        <thead>
          <tr>
            <th>Item</th>
            <th className="right">Quantity</th>
            <th className="right">Rate</th>
            <th className="right">Amount</th>
            {canEdit && <th aria-label="Change" />}
          </tr>
        </thead>
        <tbody>
          {lines.length === 0 && (
            <tr>
              <td colSpan={canEdit ? 5 : 4} className="muted">
                None.
              </td>
            </tr>
          )}
          {lines.map((l) => (
            <Fragment key={l.id}>
              <tr>
                <td>
                  {l.label}
                  {l.kind === 'EARNING' && !l.taxable && <span className="muted"> · not taxable</span>}
                  {l.manual ? (
                    <div className="muted">Added by hand{l.overrideReason ? ` — ${l.overrideReason}` : ''}</div>
                  ) : (
                    l.overridden && <div className="muted">Changed from {formatMoney(l.computedAmount)}{l.overrideReason ? ` — ${l.overrideReason}` : ''}</div>
                  )}
                </td>
                <td className="right">{qty(l)}</td>
                <td className="right">{l.rate == null ? '' : formatMoney(l.rate)}</td>
                <td className="right">{formatMoney(l.amount)}</td>
                {canEdit && (
                  <td className="right">
                    {l.manual ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          confirm.ask({
                            title: `Remove "${l.label}"?`,
                            body: 'The payslip is worked out again without it.',
                            confirmLabel: 'Remove',
                            onConfirm: async () => {
                              await api.del(`${base}/lines/${l.id}`);
                              onChanged?.();
                            },
                          })
                        }
                      >
                        Remove
                      </button>
                    ) : l.overridden ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          await api.put(`${base}/lines/${l.id}`, { amount: null });
                          onChanged?.();
                        }}
                      >
                        Put back {formatMoney(l.computedAmount)}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" disabled={!!edit} onClick={() => setEdit({ line: l, amount: String(l.amount), reason: '' })}>
                        Change
                      </button>
                    )}
                  </td>
                )}
              </tr>
              {edit && 'line' in edit && edit.line.id === l.id && panel}
            </Fragment>
          ))}
          {edit && 'add' in edit && panel}
          <tr>
            <th>{totalLabel}</th>
            <td />
            <td />
            <th className="right">{formatMoney(total)}</th>
            {canEdit && <td />}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function PayslipPage() {
  const { id = '', payslipId = '' } = useParams();
  const [slip, setSlip] = useState<PayslipDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  useBackLink(`${BASE}/${id}`, slip ? slip.run.number : 'the run');

  const load = useCallback(() => {
    api.get<PayslipDetail>(`/payroll/runs/${id}/payslips/${payslipId}`).then(setSlip).catch(setError);
  }, [id, payslipId]);
  useEffect(load, [load]);
  const base = `/payroll/runs/${id}/payslips/${payslipId}`;

  if (error && !slip) return <ErrorBox error={error} />;
  if (!slip) return <Loading />;
  return <PayslipView slip={slip} base={base} print={slip.generatedAt ? `/api${base}/pdf` : undefined} onChanged={load} />;
}

/** The employee's own payslip, once released (My Records › Payslips): no right needed, nobody else's opens. */
export function MyPayslipPage() {
  const { payslipId = '' } = useParams();
  const [slip, setSlip] = useState<PayslipDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  useBackLink('/g-hr/my-records?tab=payslips', 'My Records');
  useEffect(() => {
    setSlip(null);
    api.get<PayslipDetail>(`/payroll/mine/${payslipId}`).then(setSlip).catch(setError);
  }, [payslipId]);
  if (error) return <ErrorBox error={error} />;
  if (!slip) return <Loading />;
  return <PayslipView slip={slip} print={`/api/payroll/mine/${slip.id}/pdf`} />;
}

interface MyPayslipRow {
  id: string;
  number: string;
  cutoffLabel: string;
  payDate: string | null;
  grossPay: number;
  deductions: number;
  netPay: number;
}

/** My Records › Payslips: the caller's own released payslips, the newest first. */
export function MyPayslips() {
  const [rows, setRows] = useState<MyPayslipRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api.get<{ rows: MyPayslipRow[] }>('/payroll/mine').then((r) => setRows(r.rows)).catch(setError);
  }, []);
  if (error) return <ErrorBox error={error} />;
  if (!rows) return <Loading />;
  if (!rows.length) return <Empty title="No payslip yet" hint="Your payslip appears here once HR releases the payroll of a cutoff." />;
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="card-title">Payslips</h3>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Cutoff</th>
              <th>Paid on</th>
              <th className="right">Gross</th>
              <th className="right">Deductions</th>
              <th className="right">Net pay</th>
              <th>Payroll</th>
              <th>PDF</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link to={`/g-hr/my-records/payslips/${r.id}`}>{r.cutoffLabel}</Link>
                </td>
                <td>{r.payDate ? formatDate(r.payDate) : '—'}</td>
                <td className="right">{formatMoney(r.grossPay)}</td>
                <td className="right">{formatMoney(r.deductions)}</td>
                <td className="right">
                  <strong>{formatMoney(r.netPay)}</strong>
                </td>
                <td className="mono">{r.number}</td>
                <td>
                  <PdfButton path={`/api/payroll/mine/${r.id}/pdf`} label={`Payslip for ${r.cutoffLabel}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PayslipView({ slip, base, print, onChanged: load }: { slip: PayslipDetail; base?: string; print?: string; onChanged?: () => void }) {
  const of = (...kinds: Line['kind'][]) => slip.lines.filter((l) => kinds.includes(l.kind));
  return (
    <div className="stack">
      <RecordHeader
        type="PAYSLIP"
        code={slip.run.number}
        title={slip.employee.name}
        meta={`${slip.run.cutoffLabel} · ${[slip.employee.employeeNo, slip.employee.position, slip.employee.team?.code].filter(Boolean).join(' · ')}`}
        amount={formatMoney(slip.netPay)}
        amountLabel="Net pay"
        print={print}
      />
      {!slip.generatedAt && <div className="alert info">Not generated yet — generate the payslips on the run.</div>}
      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Pay</h3>
          </div>
          <dl className="kv">
            {slip.run.payDate && (
              <>
                <dt>Paid on</dt>
                <dd>{formatDate(slip.run.payDate)}</dd>
              </>
            )}
            <dt>Paid by</dt>
            <dd>{slip.payBasis ? BASIS_WORDS[slip.payBasis] : '—'}</dd>
            {slip.monthlyRate != null && (
              <>
                <dt>Monthly salary</dt>
                <dd>{formatMoney(slip.monthlyRate)}</dd>
              </>
            )}
            <dt>Daily rate</dt>
            <dd>{slip.dailyRate == null ? '—' : formatMoney(slip.dailyRate)}</dd>
            <dt>Hourly rate</dt>
            <dd>{slip.hourlyRate == null ? '—' : formatMoney(slip.hourlyRate)}</dd>
          </dl>
        </div>
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Days</h3>
          </div>
          <dl className="kv">
            <dt>Days worked</dt>
            <dd>{slip.daysWorked}</dd>
            <dt>Rest days or holidays on rest days worked</dt>
            <dd>{slip.restDaysWorked}</dd>
            <dt>Paid leave</dt>
            <dd>{slip.paidLeaveDays}</dd>
            <dt>Unpaid leave</dt>
            <dd>{slip.unpaidLeaveDays}</dd>
            <dt>Absences</dt>
            <dd>{slip.absentDays}</dd>
            <dt>Regular holidays not worked</dt>
            <dd>{slip.holidayDays}</dd>
            <dt>Overtime (approved)</dt>
            <dd>{slip.overtimeHours} hrs</dd>
            <dt>Late / undertime</dt>
            <dd>
              {slip.lateMinutes} / {slip.undertimeMinutes} min
            </dd>
          </dl>
        </div>
      </div>
      {slip.canEdit && (
        <div className="alert info">
          Change a line where the records cannot say it, with the reason. Generating again keeps what you changed and added; the withholding tax is worked out
          again on what is paid unless you change the tax line itself.
        </div>
      )}
      <LineTable title="Earnings" lines={of('EARNING')} total={slip.grossPay} totalLabel="Gross pay" canEdit={slip.canEdit} add="EARNING" base={base} onChanged={load} />
      <LineTable
        title="Deductions"
        lines={of('CONTRIBUTION', 'TAX', 'DEDUCTION')}
        total={slip.deductions}
        totalLabel="Total deductions"
        canEdit={slip.canEdit}
        add="DEDUCTION"
        base={base}
        advances={slip.advances}
        onChanged={load}
      />
      <div className="card">
        <dl className="kv">
          <dt>Taxable income</dt>
          <dd>{formatMoney(slip.taxableIncome)}</dd>
          <dt>
            <strong>Net pay</strong>
          </dt>
          <dd>
            <strong>{formatMoney(slip.netPay)}</strong>
          </dd>
        </dl>
      </div>
      {slip.employerShare != null && (
        <LineTable title="Employer share (not deducted — the company’s cost)" lines={of('EMPLOYER')} total={slip.employerShare} totalLabel="Employer share" />
      )}
    </div>
  );
}
