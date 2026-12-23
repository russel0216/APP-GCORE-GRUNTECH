import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { JOB_COMMISSION_POOL, JOB_ROLE_RATES, jobCommissionFigures, type JobRole } from '../../lib/commission';
import { ApprovalStepper, previewSteps } from '../../components/ApprovalStepper';
import { NumberInput } from '../../components/NumberInput';
import { useBackLink, useUnsavedChanges } from '../../components/Navigation';
import { PersonSelect, usePeople } from '../../components/People';
import { SearchSelect } from '../../components/SearchSelect';
import { ErrorBox, Field, Loading, formatDate, formatMoney, useToast } from '../../components/ui';
import type { CommissionDetail } from './Commissions';

/**
 * The service and project teams' commission (2026-12-23, the owner's rate
 * list): raised on a finished job order, each role paid its fixed rate of 70%
 * of the job order's cost, people in one role sharing its rate. A person's rate
 * may be typed over (a custom rate, said to the approvers); the others in the
 * role share what it leaves. The
 * arithmetic is `lib/commission.ts`, the API's own copy.
 */

interface Advance {
  id: string;
  number: string;
  free: number;
}
interface JobSource {
  jobOrder: { id: string; number: string; title: string; category: 'PROJECT' | 'SERVICE'; completedAt: string | null };
  customer: { id: string; name: string };
  job: { id: string; number: string; name: string } | null;
  team: { id: string; code: string; name: string } | null;
  cost: number;
  problem: string | null;
  people: { id: string; name: string; position: string | null; isActive: boolean; role: JobRole }[];
  advances: Record<string, Advance[]>;
}
interface Line {
  userId: string;
  name: string;
  role: JobRole | '';
  /** Percent of the pool typed by hand; null follows the role's rate. */
  customRate: number | null;
  taxPct: number;
  caDeduction: number;
  cashAdvanceId: string | null;
}

const pct = (fraction: number) => `${Math.round(fraction * 1_000_000) / 10_000}%`;
const fractionOf = (percent: number | null) => (percent == null ? null : Math.round(percent * 10_000) / 1_000_000);
const rolesOf = (category: string) => (Object.keys(JOB_ROLE_RATES) as JobRole[]).filter((k) => JOB_ROLE_RATES[k].team === category);

export function JobCommissionEditor({ basisSwitch }: { basisSwitch?: React.ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { me } = useAuth();
  const { people } = usePeople();
  const [existing, setExisting] = useState<CommissionDetail | null>(null);
  const [orders, setOrders] = useState<{ id: string; number: string; title: string; customer: string }[]>([]);
  const [jobOrderId, setJobOrderId] = useState(params.get('jobOrder') ?? '');
  const [source, setSource] = useState<JobSource | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [notes, setNotes] = useState('');
  const [pick, setPick] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useUnsavedChanges(dirty);
  useBackLink(id ? `/g-fin/commissions/${id}` : null, existing ? `Back to ${existing.number}` : null);

  useEffect(() => {
    if (!id) {
      api.get<typeof orders>('/commissions/eligible-job-orders').then(setOrders).catch(setError);
      return;
    }
    api
      .get<CommissionDetail>(`/commissions/${id}`)
      .then((row) => {
        setExisting(row);
        setJobOrderId(row.jobOrder?.id ?? '');
        setNotes(row.notes ?? '');
        setLines(
          row.shares.map((s) => ({
            userId: s.user.id,
            name: s.user.name,
            role: (s.role ?? '') as JobRole | '',
            customRate: s.customRatePct == null ? null : Math.round(s.customRatePct * 1_000_000) / 10_000,
            taxPct: Math.round(s.taxPct * 10_000) / 100,
            caDeduction: s.caDeduction,
            cashAdvanceId: s.cashAdvance?.id ?? null,
          })),
        );
      })
      .catch(setError);
  }, [id]);

  const extraIds = [...new Set((lines ?? []).map((l) => l.userId))].join(',');
  useEffect(() => {
    if (!jobOrderId) return setSource(null);
    let live = true;
    api
      .get<JobSource>(`/commissions/job-source?jobOrderId=${jobOrderId}${id ? `&requestId=${id}` : ''}${extraIds ? `&userIds=${extraIds}` : ''}`)
      .then((s) => {
        if (!live) return;
        setSource(s);
        // A new request starts with everyone named on the job order, in the role they did.
        setLines((cur) => cur ?? s.people.map((p) => ({ userId: p.id, name: p.name, role: p.role, customRate: null, taxPct: 10, caDeduction: 0, cashAdvanceId: null })));
      })
      .catch((e) => live && setError(e));
    return () => {
      live = false;
    };
  }, [jobOrderId, id, extraIds]);

  const rows = lines ?? [];
  const complete = rows.length > 0 && rows.every((l) => l.role);
  const figures = useMemo(
    () => (source && complete ? jobCommissionFigures(source.cost, rows.map((l) => ({ role: l.role as JobRole, customRatePct: fractionOf(l.customRate), taxPct: l.taxPct / 100, caDeduction: l.caDeduction }))) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, lines],
  );

  const [route, setRoute] = useState<Parameters<typeof previewSteps>[0] | null>(null);
  const gross = figures?.grossCommission ?? 0;
  useEffect(() => {
    if (!source) return;
    let live = true;
    const t = setTimeout(() => {
      api
        .get<{ route: typeof route }>(`/commissions/route?amount=${gross}&userIds=${encodeURIComponent(extraIds)}`)
        .then((r) => live && setRoute(r.route))
        .catch(() => live && setRoute(null));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [source, gross, extraIds]);

  function change(next: Line[]) {
    setLines(next);
    setDirty(true);
  }
  const setLine = (i: number, patch: Partial<Line>) => change(rows.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const problems: string[] = [];
  if (!jobOrderId) problems.push('choose the job order');
  if (source?.problem) problems.push(source.problem);
  if (source && !rows.length) problems.push('add the people the commission is for');
  rows.forEach((l, i) => {
    if (!l.role) problems.push(`choose what ${l.name} did on the job`);
    if (rows.some((x, j) => j < i && x.userId === l.userId && x.role === l.role)) problems.push(`${l.name} is named twice in the same role`);
    if (figures && figures.shares[i]?.net < -0.004) problems.push(`${l.name}'s deductions are more than their share`);
  });
  if (figures && !(figures.grossCommission > 0)) problems.push('nobody is paid anything — check the rates');
  if (figures && figures.ratePct > 1) problems.push('the rates add up to more than 100%');
  const custom = rows.filter((l) => l.customRate != null);
  const unnamed = source ? rows.filter((l) => l.role && !source.people.some((p) => p.id === l.userId && p.role === l.role)) : [];

  async function save(andSubmit: boolean) {
    if (problems.length) return setError(new Error(`Not saved yet — ${problems.join('; ')}.`));
    setBusy(true);
    setError(null);
    try {
      const body = {
        jobOrderId,
        notes: notes || null,
        version: existing?.updatedAt,
        shares: rows.map((l) => ({
          userId: l.userId,
          role: l.role,
          customRatePct: fractionOf(l.customRate),
          taxPct: Math.round(l.taxPct * 10_000) / 1_000_000,
          caDeduction: l.caDeduction,
          cashAdvanceId: l.caDeduction > 0 ? (l.cashAdvanceId ?? source?.advances[l.userId]?.[0]?.id ?? null) : null,
        })),
      };
      const saved = existing ? await api.put<CommissionDetail>(`/commissions/${existing.id}`, body) : await api.post<CommissionDetail>('/commissions', body);
      setDirty(false);
      if (andSubmit) {
        try {
          await api.post(`/commissions/${saved.id}/submit`);
          toast('ok', `${saved.number} sent for approval`);
        } catch (err) {
          toast('error', `${saved.number} saved as a draft — ${err instanceof Error ? err.message : 'it could not be submitted'}`);
        }
      } else toast('ok', existing ? 'Saved' : `${saved.number} saved as a draft`);
      navigate(`/g-fin/commissions/${saved.id}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (id && !existing) return error ? <ErrorBox error={error} /> : <Loading />;
  if (existing && !existing.canEdit) {
    return (
      <div className="card">
        <p className="muted">{existing.number} is not a draft you may change. A pending request is pulled back to draft from ⋯ on its page.</p>
      </div>
    );
  }

  const actions = (
    <>
      <button type="button" className="btn" onClick={() => void save(false)} disabled={busy}>
        {busy ? 'Saving…' : 'Save'}
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void save(true)} disabled={busy || !!source?.problem}>
        Submit for approval
      </button>
    </>
  );

  return (
    <div className="stack">
      <section className="card qe-card">
        <div className="qe-head">
          <div>
            <h1 className="qe-heading">{existing ? `Modify commission request ${existing.number}` : 'New commission request'}</h1>
            <p className="muted qe-lead">Service and project teams. Each role is paid its listed rate of {pct(JOB_COMMISSION_POOL)} of the job order cost.</p>
          </div>
          <div className="row qe-actions">{actions}</div>
        </div>
        <ErrorBox error={error} />
        {source?.problem && <div className="alert warn">{source.problem}</div>}
        {unnamed.length > 0 && (
          <div className="alert warn">Not named on {source!.jobOrder.number} in that role: {[...new Set(unnamed.map((l) => l.name))].join(', ')}. The approvers are told so.</div>
        )}
        {custom.length > 0 && (
          <div className="alert warn">Custom rate for {custom.map((l) => l.name).join(', ')}. The approvers are told so.</div>
        )}
        <div className="qe-rows">
          {!existing && basisSwitch}
          <Field label="Job order" required hint={existing ? 'The job order a commission is on does not change.' : 'Finished job orders with no commission yet.'}>
            {existing ? (
              <input value={existing.jobOrder?.number ?? ''} disabled />
            ) : (
              <SearchSelect
                value={jobOrderId}
                onChange={(e) => {
                  setJobOrderId(e.target.value);
                  setLines(null);
                  setSource(null);
                  setError(null);
                  setParams(e.target.value ? { jobOrder: e.target.value } : { basis: 'job' }, { replace: true });
                }}
              >
                <option value="">— choose —</option>
                {jobOrderId && !orders.some((o) => o.id === jobOrderId) && source && <option value={jobOrderId}>{source.jobOrder.number}</option>}
                {orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.number} — {o.customer} — {o.title}
                  </option>
                ))}
              </SearchSelect>
            )}
          </Field>
        </div>
        {source && (
          <dl className="kv">
            <dt>Company name</dt>
            <dd>{source.customer.name}</dd>
            <dt>Work</dt>
            <dd>{source.jobOrder.title}</dd>
            {source.job && (
              <>
                <dt>Project</dt>
                <dd>
                  <span className="mono">{source.job.number}</span> {source.job.name}
                </dd>
              </>
            )}
            {source.team && (
              <>
                <dt>Team</dt>
                <dd>{source.team.code}</dd>
              </>
            )}
            {source.jobOrder.completedAt && (
              <>
                <dt>Completed</dt>
                <dd>{formatDate(source.jobOrder.completedAt)}</dd>
              </>
            )}
            <dt>Job order cost</dt>
            <dd>{formatMoney(source.cost)}</dd>
            <dt>{pct(JOB_COMMISSION_POOL)} of the cost</dt>
            <dd>
              <b>{formatMoney(jobCommissionFigures(source.cost, []).pool)}</b>
            </dd>
          </dl>
        )}
      </section>

      {source && (
        <section className="card">
          <h2 className="card-title">Who did the work</h2>
          <p className="muted">People in the same role share its rate. A role with nobody in it is not paid. Type over a rate to customize it; the others in that role share what is left.</p>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role on the job</th>
                  <th className="num">Rate</th>
                  <th className="num">Commission</th>
                  <th className="num">Tax %</th>
                  <th className="num">Tax deduction</th>
                  <th className="num">CA deduction</th>
                  <th className="num">Total net comm.</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((l, i) => {
                  const f = figures?.shares[i];
                  const advances = source.advances[l.userId] ?? [];
                  const chosen = advances.find((a) => a.id === l.cashAdvanceId) ?? advances[0];
                  return (
                    <tr key={i}>
                      <td>
                        <b>{l.name}</b>
                      </td>
                      <td>
                        <select value={l.role} onChange={(e) => setLine(i, { role: e.target.value as JobRole, customRate: null })} aria-label={`${l.name} role`}>
                          <option value="">— choose —</option>
                          {rolesOf(source.jobOrder.category).map((k) => (
                            <option key={k} value={k}>
                              {JOB_ROLE_RATES[k].label} — {pct(JOB_ROLE_RATES[k].rate)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="num">
                        {l.role ? (
                          <>
                            <NumberInput
                              kind="percent"
                              min={0}
                              max={100}
                              value={l.customRate ?? (f ? Math.round(f.ratePct * 1_000_000) / 10_000 : 0)}
                              onChange={(e) => setLine(i, { customRate: e.target.value === '' ? null : Number(e.target.value) })}
                              aria-label={`${l.name} rate percent`}
                            />
                            {l.customRate != null && (
                              <button type="button" className="btn btn-sm" onClick={() => setLine(i, { customRate: null })}>
                                Use list rate
                              </button>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="num">{f ? formatMoney(f.share) : '—'}</td>
                      <td className="num">
                        <NumberInput kind="percent" min={0} max={100} value={l.taxPct} onChange={(e) => setLine(i, { taxPct: Number(e.target.value) })} aria-label={`${l.name} tax percent`} />
                      </td>
                      <td className="num">{f ? formatMoney(f.tax) : '—'}</td>
                      <td className="num">
                        {chosen ? (
                          <>
                            <NumberInput
                              kind="money"
                              min={0}
                              max={chosen.free}
                              value={l.caDeduction}
                              onChange={(e) => setLine(i, { caDeduction: Number(e.target.value), cashAdvanceId: chosen.id })}
                              aria-label={`${l.name} cash advance deduction`}
                            />
                            {advances.length > 1 ? (
                              <SearchSelect value={chosen.id} onChange={(e) => setLine(i, { cashAdvanceId: e.target.value })} aria-label={`${l.name} cash advance`}>
                                {advances.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.number} — {formatMoney(a.free)} open
                                  </option>
                                ))}
                              </SearchSelect>
                            ) : (
                              <div className="faint">
                                {chosen.number}: {formatMoney(chosen.free)} open
                              </div>
                            )}
                          </>
                        ) : (
                          <span className="faint">No open advance</span>
                        )}
                      </td>
                      <td className="num">
                        <b>{f ? formatMoney(f.net) : '—'}</b>
                      </td>
                      <td>
                        <button type="button" className="btn btn-sm btn-icon" title="Remove" aria-label={`Remove line ${i + 1}`} onClick={() => change(rows.filter((_, j) => j !== i))}>
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
                <tr>
                  <td>
                    <b>Totals</b>
                  </td>
                  <td />
                  <td className="num">{figures ? pct(figures.ratePct) : '—'}</td>
                  <td className="num">
                    <b>{formatMoney(gross)}</b>
                  </td>
                  <td />
                  <td className="num">
                    <b>{formatMoney(figures?.totalTax ?? 0)}</b>
                  </td>
                  <td className="num">
                    <b>{formatMoney(figures?.totalCa ?? 0)}</b>
                  </td>
                  <td className="num">
                    <b>{formatMoney(figures?.totalNet ?? 0)}</b>
                  </td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
          <div className="card-foot">
            <Field label="Add someone">
              <PersonSelect
                value={pick}
                onChange={(userId) => {
                  const p = people.find((x) => x.id === userId);
                  setPick('');
                  if (p) change([...rows, { userId: p.id, name: p.name, role: '', customRate: null, taxPct: 10, caDeduction: 0, cashAdvanceId: null }]);
                }}
                people={people}
                self={me?.user.id}
              />
            </Field>
          </div>
        </section>
      )}

      {source && (
        <section className="card">
          <Field label="Notes for the approvers and finance">
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                setDirty(true);
              }}
            />
          </Field>
          {route && route.steps.length > 0 ? (
            <div className="qd-route">
              <span className="qd-route-label">Submit for approval sends it to</span>
              <ApprovalStepper steps={previewSteps(route)} />
            </div>
          ) : (
            <p className="muted">No approval route is set up for commissions — Admin › Approval Workflows.</p>
          )}
          <p className="muted">Nobody approves a commission that pays them.</p>
        </section>
      )}

      <div className="page-foot">{actions}</div>
    </div>
  );
}
