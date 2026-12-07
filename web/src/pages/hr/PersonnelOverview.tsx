import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { parseDay } from '../../lib/day';
import { PeoplePicker, type Person } from '../../components/PeoplePicker';
import { Stat } from '../../components/charts';
import {
  Avatar,
  Empty,
  ErrorBox,
  Loading,
  StatusBadge,
  durationLabel,
  formatDate,
  formatMoney,
  formatTime,
  type Tone,
} from '../../components/ui';

/**
 * G-HR › People › PERSONNEL OVERVIEW (2026-12-03, the owner's call: "Team
 * Leader can view attendance, leave, calendar, C.A. — downline; upline can
 * view attendance; same view as the help ticket where you can select
 * person"). The people under the viewer are picked with the help ticket's
 * `PeoplePicker` (searchable, grouped by team, with faces); their records are
 * read by `GET /personnel/overview`, which decides who may be seen and what.
 */

interface PickRow {
  id: string;
  name: string;
  position: string | null;
  photoPath: string | null;
  reportsTo: string | null;
  team: { code: string; name: string } | null;
  hasEmployee: boolean;
  direct: boolean;
  depth: number | null;
  onTeam: boolean;
}
type DtrStatus = 'NOT_EMPLOYED' | 'PRESENT' | 'LATE' | 'HALF_DAY' | 'OPEN' | 'ON_LEAVE' | 'REST_DAY' | 'DAY_OFF' | 'HOLIDAY' | 'ABSENT' | 'UPCOMING';
interface DtrDay {
  date: string;
  weekday: string;
  status: DtrStatus;
  note: string | null;
  timeIn: string | null;
  timeOut: string | null;
  lateMinutes: number;
  undertimeMinutes: number;
  workedMinutes: number;
  open: boolean;
}
interface Totals {
  present: number;
  late: number;
  lateMinutes: number;
  undertimeMinutes: number;
  workedMinutes: number;
  absent: number;
  onLeave: number;
  noClockOut: number;
}
interface Overview {
  full: boolean;
  range: { from: string; to: string; cutoff: { key: string; from: string; to: string; label: string } };
  people: { id: string; name: string; position: string | null; photoPath: string | null; team: { code: string } | null }[];
  attendance: { userId: string; employee: boolean; days: DtrDay[]; totals: Totals | null }[];
  leave:
    | {
        id: string;
        number: string;
        userId: string | null;
        type: string;
        status: string;
        statusLabel: string;
        startDate: string;
        startTime: string | null;
        endDate: string;
        endTime: string | null;
        days: number;
        reason: string;
      }[]
    | null;
  calendar:
    | {
        id: string;
        kind: 'activity' | 'meeting';
        title: string;
        type: string | null;
        status: string;
        startsAt: string;
        endsAt: string;
        allDay: boolean;
        where: string | null;
        masked: boolean;
        userIds: string[];
      }[]
    | null;
  cashAdvances:
    | {
        id: string;
        number: string;
        userId: string;
        status: string;
        statusLabel: string;
        requestDate: string;
        purpose: string;
        project: string | null;
        amount: number;
        released: number;
        settled: number;
        balance: number;
        repayable: boolean;
      }[]
    | null;
}

const DTR_LABEL: Record<DtrStatus, string> = {
  NOT_EMPLOYED: 'Not yet hired',
  PRESENT: 'Present',
  LATE: 'Late',
  HALF_DAY: 'Half day',
  OPEN: 'In progress',
  ON_LEAVE: 'On leave',
  REST_DAY: 'Rest day',
  DAY_OFF: 'Day off',
  HOLIDAY: 'Holiday',
  ABSENT: 'Absent',
  UPCOMING: 'Upcoming',
};
const DTR_TONES: Record<string, Tone> = {
  PRESENT: 'ok',
  LATE: 'warn',
  HALF_DAY: 'warn',
  OPEN: 'info',
  ON_LEAVE: 'info',
  HOLIDAY: 'info',
  ABSENT: 'danger',
  REPAYING: 'warn',
};

const TABS = ['summary', 'attendance', 'leave', 'calendar', 'advances'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  summary: 'Summary',
  attendance: 'Attendance',
  leave: 'Leave',
  calendar: 'Calendar',
  advances: 'Cash advances',
};
const FULL_ONLY: Tab[] = ['leave', 'calendar', 'advances'];

const minutes = (m: number) => (m > 0 ? durationLabel(m) : '—');
const pad = (n: number) => String(n).padStart(2, '0');
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function presets(cutoff: Overview['range']['cutoff'] | null) {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
  const thirty = new Date(now.getTime() - 29 * 86_400_000);
  const list = [
    { label: 'This month', from: keyOf(monthStart), to: keyOf(now) },
    { label: 'Last month', from: keyOf(lastMonthStart), to: keyOf(lastMonthEnd) },
    { label: 'Last 30 days', from: keyOf(thirty), to: keyOf(now) },
  ];
  if (cutoff) list.unshift({ label: 'This cutoff', from: cutoff.from, to: cutoff.to });
  return list;
}

export function PersonnelOverview() {
  const [params, setParams] = useSearchParams();
  const chosen = useMemo(() => (params.get('people') ?? '').split(',').filter(Boolean), [params]);
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const tabParam = params.get('tab') as Tab | null;

  const [pick, setPick] = useState<{ full: boolean; people: PickRow[] } | null>(null);
  const [pickError, setPickError] = useState<unknown>(null);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  function patch(next: Record<string, string | null>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  }

  useEffect(() => {
    api
      .get<{ full: boolean; people: PickRow[] }>('/personnel/people')
      .then(setPick)
      .catch(setPickError);
  }, []);

  const chosenKey = chosen.join(',');
  useEffect(() => {
    if (!chosenKey) {
      setData(null);
      return;
    }
    let live = true;
    setLoading(true);
    api
      .get<Overview>(`/personnel/overview${qs({ userIds: chosenKey, from: from || undefined, to: to || undefined })}`)
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e) => live && setError(e))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [chosenKey, from, to]);

  const people: Person[] = useMemo(
    () =>
      (pick?.people ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        sub: [p.position, p.direct ? 'reports to you' : p.reportsTo ? `reports to ${p.reportsTo}` : null].filter(Boolean).join(' · ') || undefined,
        group: p.team ? `${p.team.code} — ${p.team.name}` : 'No team',
        photoId: p.photoPath,
      })),
    [pick],
  );

  if (pickError) return <ErrorBox error={pickError} />;
  if (!pick) return <Loading />;

  const full = pick.full;
  const tabs = TABS.filter((t) => full || !FULL_ONLY.includes(t));
  const tab: Tab = tabParam && tabs.includes(tabParam) ? tabParam : 'summary';
  const direct = pick.people.filter((p) => p.direct).map((p) => p.id);

  return (
    <div>
      <div className="page-head">
        <h1>Personnel Overview</h1>
      </div>
      <p className="faint personnel-lead">
        {full
          ? 'The people under you and on your team — their attendance, leave, calendar and cash advances.'
          : 'The people who report to you, at every level — their attendance.'}
      </p>

      {pick.people.length === 0 ? (
        <Empty title="Nobody reports to you" hint='People appear here once their "Reports to" names you (Admin › Users).' />
      ) : (
        <div className="personnel-layout">
          <section className="card personnel-pick">
            <div className="card-head">
              <h3 className="card-title">People</h3>
            </div>
            <div className="personnel-quick">
              {direct.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => patch({ people: direct.slice(0, 30).join(',') })}>
                  My direct reports ({direct.length})
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => patch({ people: pick.people.slice(0, 30).map((p) => p.id).join(',') })}>
                {pick.people.length > 30 ? 'First 30' : `Everyone (${pick.people.length})`}
              </button>
              {chosen.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => patch({ people: null })}>
                  Clear
                </button>
              )}
            </div>
            <PeoplePicker people={people} value={chosen} onChange={(ids) => patch({ people: ids.join(',') || null })} max={30} />
          </section>

          <div className="stack">
            <section className="card">
              <div className="personnel-range">
                <label className="field-label-text" htmlFor="pv-from">
                  From
                </label>
                <input id="pv-from" type="date" value={from || data?.range.from || ''} onChange={(e) => patch({ from: e.target.value || null })} />
                <label className="field-label-text" htmlFor="pv-to">
                  To
                </label>
                <input id="pv-to" type="date" value={to || data?.range.to || ''} onChange={(e) => patch({ to: e.target.value || null })} />
                {presets(data?.range.cutoff ?? null).map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="btn btn-sm"
                    aria-pressed={(from || data?.range.from) === p.from && (to || data?.range.to) === p.to}
                    onClick={() => patch({ from: p.from, to: p.to })}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </section>

            {chosen.length === 0 ? (
              <Empty title="Choose the people to view" hint="Tick names on the left, or use My direct reports." />
            ) : (
              <>
                <div className="scope-switch" role="group" aria-label="What to show">
                  {tabs.map((t) => (
                    <button key={t} type="button" className={t === tab ? 'active' : ''} aria-pressed={t === tab} onClick={() => patch({ tab: t === 'summary' ? null : t })}>
                      {TAB_LABEL[t]}
                    </button>
                  ))}
                </div>
                <ErrorBox error={error} />
                {loading && !data ? <Loading /> : data ? <Body data={data} tab={tab} /> : null}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PersonCell({ person }: { person?: Overview['people'][number] }) {
  if (!person) return <span className="faint">—</span>;
  return (
    <span className="personnel-person">
      <Avatar name={person.name} photoId={person.photoPath} size={26} />
      <span>
        <strong>{person.name}</strong>
        {(person.position || person.team) && <div className="faint">{[person.team?.code, person.position].filter(Boolean).join(' · ')}</div>}
      </span>
    </span>
  );
}

function Body({ data, tab }: { data: Overview; tab: Tab }) {
  const byId = new Map(data.people.map((p) => [p.id, p]));
  const sum = (k: keyof Totals) => data.attendance.reduce((t, a) => t + (a.totals?.[k] ?? 0), 0);
  const range = `${formatDate(parseDay(data.range.from))} – ${formatDate(parseDay(data.range.to))}`;

  if (tab === 'summary') {
    return (
      <div className="stack">
        <div className="kpi-grid">
          <Stat label="Days present" value={sum('present')} sub={`${data.people.length} ${data.people.length === 1 ? 'person' : 'people'} · ${range}`} />
          <Stat label="Late" value={sum('late')} sub={sum('lateMinutes') ? `${durationLabel(sum('lateMinutes'))} in all` : 'nobody late'} accent={sum('late') ? 'warn' : undefined} />
          <Stat label="Absent" value={sum('absent')} accent={sum('absent') ? 'danger' : undefined} sub={sum('onLeave') ? `${sum('onLeave')} on leave` : undefined} />
          <Stat label="No clock-out" value={sum('noClockOut')} accent={sum('noClockOut') ? 'warn' : undefined} />
          {data.cashAdvances && (
            <Stat
              label="Cash advances owed"
              value={formatMoney(data.cashAdvances.reduce((t, a) => t + a.balance, 0))}
              figure
              sub={`${data.cashAdvances.filter((a) => a.balance > 0).length} open`}
            />
          )}
        </div>
        <section className="card">
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Person</th>
                  <th className="right">Present</th>
                  <th className="right">Late</th>
                  <th className="right">Absent</th>
                  <th className="right">On leave</th>
                  <th className="right">No clock-out</th>
                  <th className="right">Undertime</th>
                  <th className="right">Rendered</th>
                  {data.leave && <th className="right">Leave filed</th>}
                  {data.calendar && <th className="right">Calendar</th>}
                  {data.cashAdvances && <th className="right">C.A. balance</th>}
                </tr>
              </thead>
              <tbody>
                {data.attendance.map((a) => {
                  const t = a.totals;
                  return (
                    <tr key={a.userId}>
                      <td>
                        <PersonCell person={byId.get(a.userId)} />
                      </td>
                      {t ? (
                        <>
                          <td className="right mono">{t.present}</td>
                          <td className="right mono">{t.late ? `${t.late} (${durationLabel(t.lateMinutes)})` : '—'}</td>
                          <td className="right mono">{t.absent || '—'}</td>
                          <td className="right mono">{t.onLeave || '—'}</td>
                          <td className="right mono">{t.noClockOut || '—'}</td>
                          <td className="right mono">{minutes(t.undertimeMinutes)}</td>
                          <td className="right mono">{minutes(t.workedMinutes)}</td>
                        </>
                      ) : (
                        <td colSpan={7} className="faint">
                          No employee record — no attendance
                        </td>
                      )}
                      {data.leave && <td className="right mono">{data.leave.filter((l) => l.userId === a.userId).length || '—'}</td>}
                      {data.calendar && <td className="right mono">{data.calendar.filter((c) => c.userIds.includes(a.userId)).length || '—'}</td>}
                      {data.cashAdvances && (
                        <td className="right mono">
                          {(() => {
                            const owed = data.cashAdvances.filter((c) => c.userId === a.userId).reduce((s, c) => s + c.balance, 0);
                            return owed ? formatMoney(owed) : '—';
                          })()}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  if (tab === 'attendance') {
    return (
      <div className="stack">
        {data.attendance.map((a) => (
          <section key={a.userId} className="card">
            <div className="card-head">
              <PersonCell person={byId.get(a.userId)} />
              {a.totals && (
                <span className="faint">
                  {a.totals.present} present · {a.totals.late} late · {a.totals.absent} absent · {minutes(a.totals.workedMinutes)} rendered
                </span>
              )}
            </div>
            {!a.employee ? (
              <p className="faint">No employee record — this login clocks nothing.</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Time in</th>
                      <th>Time out</th>
                      <th className="right">Late</th>
                      <th className="right">Undertime</th>
                      <th className="right">Rendered</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.days.map((d) => (
                      <tr key={d.date}>
                        <td>
                          <strong>{formatDate(parseDay(d.date))}</strong>
                          <div className="faint">{d.weekday}</div>
                        </td>
                        <td className="mono">{d.timeIn ? formatTime(d.timeIn) : <span className="faint">– : –</span>}</td>
                        <td className="mono">{d.timeOut ? formatTime(d.timeOut) : <span className="faint">– : –</span>}</td>
                        <td className="right mono">{d.lateMinutes ? `${d.lateMinutes} min` : <span className="faint">—</span>}</td>
                        <td className="right mono">{d.undertimeMinutes ? `${d.undertimeMinutes} min` : <span className="faint">—</span>}</td>
                        <td className="right mono">{minutes(d.workedMinutes)}</td>
                        <td>
                          <StatusBadge status={d.status} extra={DTR_TONES} label={d.status === 'OPEN' && !d.open ? 'No clock-out' : DTR_LABEL[d.status]} />
                          {d.note && <div className="faint">{d.note}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </div>
    );
  }

  if (tab === 'leave' && data.leave) {
    if (!data.leave.length) return <Empty title="No leave in this range" hint={range} />;
    return (
      <section className="card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Person</th>
                <th>Leave</th>
                <th>From</th>
                <th>To</th>
                <th className="right">Days</th>
                <th>Reason</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.leave.map((l) => (
                <tr key={l.id}>
                  <td>
                    <PersonCell person={l.userId ? byId.get(l.userId) : undefined} />
                  </td>
                  <td>
                    <strong>{l.type}</strong>
                    <div className="faint">{l.number}</div>
                  </td>
                  <td>
                    {formatDate(parseDay(l.startDate))}
                    {l.startTime && <div className="faint">{l.startTime}</div>}
                  </td>
                  <td>
                    {formatDate(parseDay(l.endDate))}
                    {l.endTime && <div className="faint">{l.endTime}</div>}
                  </td>
                  <td className="right mono">{l.days}</td>
                  <td>{l.reason}</td>
                  <td>
                    <StatusBadge status={l.status} label={l.statusLabel} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  if (tab === 'calendar' && data.calendar) {
    if (!data.calendar.length) return <Empty title="Nothing on the calendar in this range" hint={range} />;
    return (
      <section className="card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>Where</th>
                <th>Who</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.calendar.map((c) => (
                <tr key={`${c.kind}-${c.id}`}>
                  <td>
                    <strong>{formatDate(c.startsAt)}</strong>
                    <div className="faint">{c.allDay ? 'All day' : `${formatTime(c.startsAt)} – ${formatTime(c.endsAt)}`}</div>
                  </td>
                  <td>
                    <strong>{c.title}</strong>
                    <div className="faint">{c.kind === 'meeting' ? 'Meeting' : c.masked ? 'Private' : (c.type ?? '').replace(/_/g, ' ').toLowerCase()}</div>
                  </td>
                  <td>{c.where ?? <span className="faint">—</span>}</td>
                  <td>{c.userIds.map((id) => byId.get(id)?.name).filter(Boolean).join(', ')}</td>
                  <td>
                    <StatusBadge status={c.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  if (tab === 'advances' && data.cashAdvances) {
    if (!data.cashAdvances.length) return <Empty title="No cash advances" hint="None open, and none requested in this range." />;
    return (
      <section className="card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Person</th>
                <th>Cash advance</th>
                <th>Purpose</th>
                <th className="right">Amount</th>
                <th className="right">Released</th>
                <th className="right">Repaid / liquidated</th>
                <th className="right">Balance</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.cashAdvances.map((a) => (
                <tr key={a.id}>
                  <td>
                    <PersonCell person={byId.get(a.userId)} />
                  </td>
                  <td>
                    <strong>{a.number}</strong>
                    <div className="faint">{formatDate(parseDay(a.requestDate))}</div>
                  </td>
                  <td>
                    {a.purpose}
                    {a.project && <div className="faint">{a.project}</div>}
                  </td>
                  <td className="right mono">{formatMoney(a.amount)}</td>
                  <td className="right mono">{a.released ? formatMoney(a.released) : '—'}</td>
                  <td className="right mono">{a.settled ? formatMoney(a.settled) : '—'}</td>
                  <td className="right mono">{a.balance ? <strong>{formatMoney(a.balance)}</strong> : '—'}</td>
                  <td>
                    <StatusBadge status={a.statusLabel === 'Repaying' ? 'REPAYING' : a.status} extra={DTR_TONES} label={a.statusLabel} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }
  return null;
}
