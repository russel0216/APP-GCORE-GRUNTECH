import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadBlob, openPdf } from '../../lib/api';
import { recordLink } from '../../lib/links';
import { ErrorBox, Loading, StatusBadge, formatDate, formatMoney, useToast } from '../../components/ui';

/**
 * The project cost drilldown (2026-12-07, after Builk's "Project Cost
 * Drilldown Report"): every budget line with its budget, what is committed,
 * incurred and waiting for approval, and the items behind them — under their
 * product group, each naming its document. AMOUNT is the document line in
 * full; ALLOCATED is what it holds on the budget line now, so a line's items
 * add up to Budget Monitoring's own figures (`GET /jobs/:id/drilldown`).
 */

type Stage = 'REQUESTED' | 'COMMITTED' | 'INCURRED' | 'CONSUMED';

interface DrillItem {
  key: string;
  stage: Stage;
  productGroup: string | null;
  name: string;
  partNumber: string | null;
  description: string | null;
  quantity: number | null;
  unit: string | null;
  unitCost: number | null;
  amount: number;
  allocated: number;
  date: string;
  by: string | null;
  supplier: string | null;
  note: string | null;
  doc: { type: string; id: string | null; number: string | null; label: string };
}

interface DrillLine {
  id: string;
  code: string;
  name: string;
  budgeted: number;
  committed: number;
  incurred: number;
  consumed: number;
  requested: number;
  available: number;
  shown: { committed: number; incurred: number; consumed: number; requested: number };
  documents: number;
  items: DrillItem[];
}

const STAGE_TONES = { REQUESTED: '', COMMITTED: 'info', INCURRED: 'warn', CONSUMED: '' } as const;
const STAGES: { value: '' | Stage; label: string }[] = [
  { value: '', label: 'Every stage' },
  { value: 'REQUESTED', label: 'Requested' },
  { value: 'COMMITTED', label: 'Committed' },
  { value: 'INCURRED', label: 'Incurred' },
  { value: 'CONSUMED', label: 'Consumed' },
];
const qty = (n: number) => n.toLocaleString('en-PH', { maximumFractionDigits: 3 });

export function CostDrilldownCard({
  jobId,
  jobNumber,
  lines: choices,
  line,
  setLine,
  reloadToken,
}: {
  jobId: string;
  jobNumber: string;
  lines: { costCategoryId: string; name: string }[];
  line: string;
  setLine: (id: string) => void;
  reloadToken: number;
}) {
  const toast = useToast();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [stage, setStage] = useState<'' | Stage>('');
  const [data, setData] = useState<{ lines: DrillLine[]; ranged: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [folded, setFolded] = useState<Set<string>>(new Set());

  const query = [line && `costCategoryId=${line}`, from && `from=${from}`, to && `to=${to}`].filter(Boolean).join('&');

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .get<{ lines: DrillLine[]; ranged: boolean }>(`/jobs/${jobId}/drilldown${query ? `?${query}` : ''}`)
      .then((r) => {
        if (!live) return;
        setData(r);
        setError(null);
      })
      .catch((err) => live && setError(err))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [jobId, query, reloadToken]);

  const toggle = (id: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className="card" id="cost-drilldown">
      <div className="card-head">
        <h3 className="card-title">Cost drilldown</h3>
        <div className="card-actions">
          <select aria-label="Budget line" value={line} onChange={(e) => setLine(e.target.value)}>
            <option value="">Every budget line</option>
            {choices.map((p) => (
              <option key={p.costCategoryId} value={p.costCategoryId}>
                {p.name}
              </option>
            ))}
          </select>
          <select aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value as '' | Stage)}>
            {STAGES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <input type="date" aria-label="From" title="Moved from" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" aria-label="To" title="Moved to" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              downloadBlob(`/jobs/${jobId}/drilldown/csv${query ? `?${query}` : ''}`, `Project Cost Drilldown ${jobNumber}.csv`).catch((e: unknown) =>
                toast('error', e instanceof Error ? e.message : 'Could not download'),
              )
            }
          >
            CSV
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => openPdf(`/api/jobs/${jobId}/drilldown/pdf${query ? `?${query}` : ''}`, (m) => toast('error', m))}
          >
            Print
          </button>
        </div>
      </div>
      <p className="muted del-lede">
        Every item charged to the project, under its budget line and product group. <strong>Amount</strong> is
        the document line in full; <strong>Allocated</strong> is what it holds on the budget line now — at
        the declared value the budget subtracts, the supplier&apos;s own price noted where it differs.
        Requested is waiting for approval and is not subtracted.
        {from || to ? ' The dates narrow what moved in that range; the budget and remaining stay whole.' : ''}
      </p>
      <ErrorBox error={error} />
      {!data && loading ? (
        <Loading />
      ) : data && data.lines.length === 0 ? (
        <p className="faint del-note">Nothing charged{line || from || to ? ' for that choice' : ' yet'}.</p>
      ) : (
        data && (
          <div className="stack">
            {data.lines.map((l) => {
              const items = stage ? l.items.filter((i) => i.stage === stage) : l.items;
              const open = !folded.has(l.id);
              const used = l.shown.committed + l.shown.incurred;
              let group: string | null | undefined;
              return (
                <div key={l.id} className="cd-line">
                  <button type="button" className="cd-line-head" aria-expanded={open} onClick={() => toggle(l.id)}>
                    <span className="cd-caret" aria-hidden="true">
                      {open ? '▾' : '▸'}
                    </span>
                    <strong>
                      {l.code} {l.name}
                    </strong>
                    <span className="cd-figures">
                      <span>Budget {formatMoney(l.budgeted)}</span>
                      <span>Committed {formatMoney(l.committed)}</span>
                      <span>Incurred {formatMoney(l.incurred)}</span>
                      {l.requested ? <span className="faint">Requested {formatMoney(l.requested)}</span> : null}
                      <span className={l.available < 0 ? 'del-danger' : ''}>
                        <strong>Remaining {formatMoney(l.available)}</strong>
                      </span>
                    </span>
                  </button>
                  {open && (
                    <>
                      {items.length === 0 ? (
                        <p className="faint del-note">Nothing {stage ? `${stage.toLowerCase()} ` : ''}on this line{data.ranged ? ' in the range' : ''}.</p>
                      ) : (
                        <div className="table-wrap">
                          <table className="data cd-table">
                            <thead>
                              <tr>
                                <th>Stage</th>
                                <th>Item</th>
                                <th className="right">Qty</th>
                                <th className="right">Unit cost</th>
                                <th className="right">Amount</th>
                                <th className="right">Allocated</th>
                                <th>Date</th>
                                <th>By</th>
                                <th>Supplier</th>
                                <th>Document</th>
                              </tr>
                            </thead>
                            <tbody>
                              {items.map((i) => {
                                const heads = i.productGroup !== group;
                                group = i.productGroup;
                                const link = i.doc.id ? recordLink(i.doc.type, i.doc.id) : null;
                                return (
                                  <Fragment key={i.key}>
                                    {heads && (
                                      <tr className="del-ledger-head">
                                        <td colSpan={10}>
                                          <strong>{i.productGroup ?? 'No product group'}</strong>
                                        </td>
                                      </tr>
                                    )}
                                    <tr>
                                      <td>
                                        <StatusBadge status={i.stage} extra={STAGE_TONES} />
                                      </td>
                                      <td>
                                        <strong>{i.name}</strong>
                                        {(i.partNumber || i.description) && (
                                          <div className="muted del-small">{[i.partNumber, i.description].filter(Boolean).join(' · ')}</div>
                                        )}
                                        {i.note && <div className="faint del-small">{i.note}</div>}
                                      </td>
                                      <td className="right mono nowrap">{i.quantity == null ? '—' : `${qty(i.quantity)} ${i.unit ?? ''}`}</td>
                                      <td className="right mono">{i.unitCost == null ? '—' : formatMoney(i.unitCost)}</td>
                                      <td className="right mono">{formatMoney(i.amount)}</td>
                                      <td className={`right mono${i.allocated < 0 ? ' faint' : ''}`}>
                                        <strong>{formatMoney(i.allocated)}</strong>
                                      </td>
                                      <td className="muted nowrap">{formatDate(i.date)}</td>
                                      <td>{i.by ?? <span className="faint">—</span>}</td>
                                      <td>{i.supplier ?? <span className="faint">—</span>}</td>
                                      <td>
                                        {link ? (
                                          <Link className="mono" to={link}>
                                            {i.doc.number ?? i.doc.label}
                                          </Link>
                                        ) : (
                                          <span className="mono">{i.doc.number ?? i.doc.label}</span>
                                        )}
                                        <div className="faint del-small">{i.doc.label}</div>
                                      </td>
                                    </tr>
                                  </Fragment>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <div className="cd-foot">
                        <span>
                          {l.items.length} item{l.items.length === 1 ? '' : 's'} · {l.documents} document{l.documents === 1 ? '' : 's'}
                        </span>
                        <span>
                          {data.ranged ? 'Allocated in the range' : 'Allocated'} <strong className="mono">{formatMoney(used)}</strong>
                        </span>
                        {l.shown.requested ? (
                          <span>
                            Requested <span className="mono">{formatMoney(l.shown.requested)}</span>
                          </span>
                        ) : null}
                        <span>
                          Budget <span className="mono">{formatMoney(l.budgeted)}</span>
                        </span>
                        <span className={l.available < 0 ? 'del-danger' : ''}>
                          Remaining <strong className="mono">{formatMoney(l.available)}</strong>
                        </span>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}
    </section>
  );
}
