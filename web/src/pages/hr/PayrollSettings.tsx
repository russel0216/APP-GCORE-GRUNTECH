import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth, mayEditPage } from '../../lib/auth';
import { ErrorBox, Field, Loading, useToast } from '../../components/ui';
import { NumberInput } from '../../components/NumberInput';

interface Bracket {
  over: number;
  base: number;
  rate: number;
}
interface Settings {
  workDaysPerMonth: number;
  contributionsOn: 'SECOND' | 'SPLIT';
  deductLateUndertime: boolean;
  premiums: {
    overtime: number;
    restDay: number;
    specialDay: number;
    specialRestDay: number;
    regularHoliday: number;
    regularHolidayRestDay: number;
    overtimeOnPremium: number;
    nightDiff: number;
    nightStart: string;
    nightEnd: string;
    unworkedRegularHolidayPaid: boolean;
  };
  sss: { employeeRate: number; employerRate: number; mscFloor: number; mscCeiling: number; mscStep: number; ecLow: number; ecHigh: number; ecThreshold: number };
  philhealth: { rate: number; floor: number; ceiling: number; employeeShare: number };
  pagibig: { employeeRate: number; employeeRateLow: number; lowCeiling: number; employerRate: number; maxFundSalary: number };
  tax: { semiMonthly: Bracket[]; monthly: Bracket[] };
}
interface Answer {
  settings: Settings;
  defaults: Settings;
  hoursPerDay: number;
}

/** A rate kept as a fraction (0.05) is typed as a percentage (5). */
const toPct = (f: number) => String(Math.round(f * 1_000_000) / 10_000);
const fromPct = (v: string) => (v === '' ? 0 : Number(v) / 100);

const PREMIUMS: { key: keyof Settings['premiums']; label: string }[] = [
  { key: 'overtime', label: 'Overtime, ordinary day' },
  { key: 'restDay', label: 'Rest day (Sunday) worked' },
  { key: 'specialDay', label: 'Special non-working day worked' },
  { key: 'specialRestDay', label: 'Special day on the rest day, worked' },
  { key: 'regularHoliday', label: 'Regular holiday worked' },
  { key: 'regularHolidayRestDay', label: 'Regular holiday on the rest day, worked' },
  { key: 'overtimeOnPremium', label: 'Overtime on a rest day or holiday (× that day’s rate)' },
];

function TaxTable({ rows, set, title, editable }: { rows: Bracket[]; set: (list: Bracket[]) => void; title: string; editable: boolean }) {
  const num = (v: string) => (v === '' ? 0 : Number(v));
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="card-title">{title}</h3>
      </div>
      <table className="data">
        <thead>
          <tr>
            <th className="right">Over (PHP)</th>
            <th className="right">Tax on the floor (PHP)</th>
            <th className="right">Rate on the excess (%)</th>
            {editable && <th aria-label="Remove" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((b, i) => {
            const change = (patch: Partial<Bracket>) => set(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <tr key={i}>
                <td>
                  <NumberInput kind="money" value={String(b.over)} aria-label="Over" onChange={(e) => change({ over: num(e.target.value) })} />
                </td>
                <td>
                  <NumberInput kind="money" value={String(b.base)} aria-label="Tax on the floor" onChange={(e) => change({ base: num(e.target.value) })} />
                </td>
                <td>
                  <NumberInput kind="percent" value={toPct(b.rate)} aria-label="Rate on the excess" onChange={(e) => change({ rate: fromPct(e.target.value) })} />
                </td>
                {editable && (
                  <td>
                    <button type="button" className="btn btn-sm" disabled={i === 0} onClick={() => set(rows.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable && (
        <div className="card-foot">
          <button type="button" className="btn btn-sm" onClick={() => set([...rows, { over: (rows[rows.length - 1]?.over ?? 0) + 1, base: 0, rate: 0 }])}>
            + Add bracket
          </button>
        </div>
      )}
    </div>
  );
}


/**
 * G-HR › Payroll › Payroll Settings (2026-12-03): the rules a payslip is
 * computed by — the premiums HR typed by hand as "OT RATE" on the Attendance
 * Excel, the SSS, PhilHealth and Pag-IBIG tables and the BIR withholding
 * tables. Seeded from what G-CORE knows; the HR Officer checks them against
 * the current circulars before the first run.
 */
export function PayrollSettings() {
  const { can } = useAuth();
  const toast = useToast();
  const editable = mayEditPage(can, 'ghr', 'payroll_settings');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<Answer>('/payroll/settings')
      .then((a) => {
        setAnswer(a);
        setS(a.settings);
      })
      .catch(setError);
  }, []);

  if (error && !s) return <ErrorBox error={error} />;
  if (!s || !answer) return <Loading />;

  async function save(reset = false) {
    if (!s) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await api.put<Answer>('/payroll/settings', reset ? { reset: true } : s);
      setAnswer(saved);
      setS(saved.settings);
      toast('ok', reset ? 'Payroll settings put back to the defaults' : 'Payroll settings saved');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const premium = (key: keyof Settings['premiums'], value: unknown) => setS({ ...s, premiums: { ...s.premiums, [key]: value } });
  const sss = (key: keyof Settings['sss'], value: number) => setS({ ...s, sss: { ...s.sss, [key]: value } });
  const ph = (key: keyof Settings['philhealth'], value: number) => setS({ ...s, philhealth: { ...s.philhealth, [key]: value } });
  const pi = (key: keyof Settings['pagibig'], value: number) => setS({ ...s, pagibig: { ...s.pagibig, [key]: value } });
  const num = (v: string) => (v === '' ? 0 : Number(v));

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Payroll Settings</h1>
          <p>
            The rules every payslip is computed by. Check the government tables against the current SSS, PhilHealth, Pag-IBIG and
            BIR issues before the first payroll run.
          </p>
        </div>
        {editable && (
          <div className="row">
            <button className="btn" onClick={() => save(true)} disabled={busy}>
              Put the defaults back
            </button>
            <button className="btn btn-primary" onClick={() => save()} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
      </div>

      <ErrorBox error={error} />

      <fieldset disabled={!editable} className="fin-fieldset stack">
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Pay</h3>
          </div>
          <div className="grid grid-2">
            <Field
              label="Working days a month"
              hint={`A monthly salary ÷ this is the daily rate; the daily ÷ ${answer.hoursPerDay} hours (HR Settings) is the hourly rate.`}
            >
              <NumberInput kind="count" value={String(s.workDaysPerMonth)} onChange={(e) => setS({ ...s, workDaysPerMonth: num(e.target.value) })} />
            </Field>
            <Field label="Government contributions taken">
              <select value={s.contributionsOn} onChange={(e) => setS({ ...s, contributionsOn: e.target.value as Settings['contributionsOn'] })}>
                <option value="SECOND">Whole month on the second cutoff (16–end)</option>
                <option value="SPLIT">Half on each cutoff</option>
              </select>
            </Field>
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={s.deductLateUndertime} onChange={(e) => setS({ ...s, deductLateUndertime: e.target.checked })} />
            <span>Take late and undertime off at the hourly rate</span>
          </label>
        </div>

        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Premiums</h3>
          </div>
          <p className="muted">The rate of a day or an hour that is paid — 125% is the hourly rate × 1.25.</p>
          <div className="grid grid-2">
            {PREMIUMS.map((p) => (
              <Field key={p.key} label={`${p.label} (%)`}>
                <NumberInput kind="percent" value={toPct(s.premiums[p.key] as number)} onChange={(e) => premium(p.key, fromPct(e.target.value))} />
              </Field>
            ))}
            <Field label="Night differential (% on top of the hourly rate)">
              <NumberInput kind="percent" value={toPct(s.premiums.nightDiff)} onChange={(e) => premium('nightDiff', fromPct(e.target.value))} />
            </Field>
            <Field label="Night differential from">
              <input type="time" value={s.premiums.nightStart} onChange={(e) => premium('nightStart', e.target.value)} />
            </Field>
            <Field label="Night differential until">
              <input type="time" value={s.premiums.nightEnd} onChange={(e) => premium('nightEnd', e.target.value)} />
            </Field>
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={s.premiums.unworkedRegularHolidayPaid}
              onChange={(e) => premium('unworkedRegularHolidayPaid', e.target.checked)}
            />
            <span>A regular holiday not worked is still paid</span>
          </label>
        </div>

        <div className="grid grid-2">
          <div className="card">
            <div className="card-head">
              <h3 className="card-title">SSS</h3>
            </div>
            <div className="grid grid-2">
              <Field label="Employee (%)">
                <NumberInput kind="percent" value={toPct(s.sss.employeeRate)} onChange={(e) => sss('employeeRate', fromPct(e.target.value))} />
              </Field>
              <Field label="Employer (%)">
                <NumberInput kind="percent" value={toPct(s.sss.employerRate)} onChange={(e) => sss('employerRate', fromPct(e.target.value))} />
              </Field>
              <Field label="Salary credit floor">
                <NumberInput kind="money" value={String(s.sss.mscFloor)} onChange={(e) => sss('mscFloor', num(e.target.value))} />
              </Field>
              <Field label="Salary credit ceiling">
                <NumberInput kind="money" value={String(s.sss.mscCeiling)} onChange={(e) => sss('mscCeiling', num(e.target.value))} />
              </Field>
              <Field label="Salary credit step">
                <NumberInput kind="money" value={String(s.sss.mscStep)} onChange={(e) => sss('mscStep', num(e.target.value))} />
              </Field>
              <Field label="EC from this salary credit">
                <NumberInput kind="money" value={String(s.sss.ecThreshold)} onChange={(e) => sss('ecThreshold', num(e.target.value))} />
              </Field>
              <Field label="Employer EC below it">
                <NumberInput kind="money" value={String(s.sss.ecLow)} onChange={(e) => sss('ecLow', num(e.target.value))} />
              </Field>
              <Field label="Employer EC from it">
                <NumberInput kind="money" value={String(s.sss.ecHigh)} onChange={(e) => sss('ecHigh', num(e.target.value))} />
              </Field>
            </div>
          </div>

          <div className="stack">
            <div className="card">
              <div className="card-head">
                <h3 className="card-title">PhilHealth</h3>
              </div>
              <div className="grid grid-2">
                <Field label="Premium (% of basic pay)">
                  <NumberInput kind="percent" value={toPct(s.philhealth.rate)} onChange={(e) => ph('rate', fromPct(e.target.value))} />
                </Field>
                <Field label="Employee’s share (%)">
                  <NumberInput kind="percent" value={toPct(s.philhealth.employeeShare)} onChange={(e) => ph('employeeShare', fromPct(e.target.value))} />
                </Field>
                <Field label="Floor">
                  <NumberInput kind="money" value={String(s.philhealth.floor)} onChange={(e) => ph('floor', num(e.target.value))} />
                </Field>
                <Field label="Ceiling">
                  <NumberInput kind="money" value={String(s.philhealth.ceiling)} onChange={(e) => ph('ceiling', num(e.target.value))} />
                </Field>
              </div>
            </div>
            <div className="card">
              <div className="card-head">
                <h3 className="card-title">Pag-IBIG</h3>
              </div>
              <div className="grid grid-2">
                <Field label="Employee (%)">
                  <NumberInput kind="percent" value={toPct(s.pagibig.employeeRate)} onChange={(e) => pi('employeeRate', fromPct(e.target.value))} />
                </Field>
                <Field label="Employer (%)">
                  <NumberInput kind="percent" value={toPct(s.pagibig.employerRate)} onChange={(e) => pi('employerRate', fromPct(e.target.value))} />
                </Field>
                <Field label="Employee (%) at or under">
                  <NumberInput kind="percent" value={toPct(s.pagibig.employeeRateLow)} onChange={(e) => pi('employeeRateLow', fromPct(e.target.value))} />
                </Field>
                <Field label="That compensation">
                  <NumberInput kind="money" value={String(s.pagibig.lowCeiling)} onChange={(e) => pi('lowCeiling', num(e.target.value))} />
                </Field>
                <Field label="Contributions on pay up to">
                  <NumberInput kind="money" value={String(s.pagibig.maxFundSalary)} onChange={(e) => pi('maxFundSalary', num(e.target.value))} />
                </Field>
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-2">
          <TaxTable
            rows={s.tax.semiMonthly}
            set={(list) => setS({ ...s, tax: { ...s.tax, semiMonthly: list } })}
            title="Withholding tax — per cutoff (semi-monthly)"
            editable={editable}
          />
          <TaxTable
            rows={s.tax.monthly}
            set={(list) => setS({ ...s, tax: { ...s.tax, monthly: list } })}
            title="Withholding tax — monthly"
            editable={editable}
          />
        </div>
      </fieldset>
    </div>
  );
}
