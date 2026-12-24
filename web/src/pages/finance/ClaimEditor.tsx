import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ErrorBox, Field, Loading, formatMoney, useToast } from '../../components/ui';
import { NumberInput } from '../../components/NumberInput';
import { ApprovalStepper, allHeld, previewSteps } from '../../components/ApprovalStepper';
import { useBackLink, useUnsavedChanges } from '../../components/Navigation';
import { todayLocal } from '../../lib/day';
import type { Route } from '../chain/PurchaseRequisitionEditor';
import type { Claim } from './Expenses';
import { OfficeLineAdvice, OfficeLineSelect, useOfficeLines, type CurrentOfficeLine } from '../../components/OfficeLine';
import { ChargeCell, chargeBody, chargeKey, chargeOf, type LineCharge, type SalesOrderOption } from '../../components/LineCharge';
import { SearchSelect } from '../../components/SearchSelect';
import { MemoryInput } from '../../components/MemoryInput';
import { PendingFiles } from '../../components/PendingFiles';
import { uploadFiles, failedSummary, type FileState } from '../../lib/uploads';

/**
 * The reimbursement as a PAGE (2026-10-19, the owner's call: "do the same for
 * reimbursement" — the budget request's full form, not a popup), in the
 * purchase requisition page's dress. One page for every way a claim is filed:
 *
 * - `/g-fin/expenses/new` — a reimbursement of money spent out of pocket;
 * - `/g-fin/expenses/new?advance=<id>` — liquidating a cash advance (one
 *   raised before advances became loans);
 * - `/g-fin/expenses/new?budgetRequest=<id>` — liquidating a budget request;
 * - `/g-fin/expenses/:id/edit` — modifying a draft.
 *
 * A liquidation takes its project and budget line from what it accounts for
 * and cannot change them: the cost lands where it was approved to land. Every
 * line needs a receipt number before the claim can be submitted, and the
 * receipts picked here are filed with the save, so the checker sees them from
 * the first step.
 */

/** What a liquidation accounts for — an advance or a budget request. */
interface Source {
  kind: 'advance' | 'budgetRequest';
  id: string;
  number: string;
  amountReleased: number;
  purpose: string;
  job: { id: string; number: string; name: string } | null;
  costCategory: { id: string; name: string } | null;
  officeBudgetLine?: CurrentOfficeLine | null;
  to: string;
  /** A budget request charged item by item (2026-11-11): each receipt names its place. */
  split?: boolean;
}

interface Line {
  key: string;
  spentOn: string;
  vendor: string;
  receiptNo: string;
  description: string;
  category: string;
  amount: string;
  /** Its own place (2026-11-11); null takes the claim's "Charge to". */
  charge: LineCharge | null;
  /** A meal at the company's fixed rate: no receipt needed (2026-11-21). */
  perDiem: boolean;
  /** Spent abroad (2026-11-21): the receipt's currency, its figure and the rate taken. */
  foreignCurrency: string;
  foreignAmount: string;
  exchangeRate: string;
}

interface Header {
  claimDate: string;
  purpose: string;
  jobId: string;
  costCategoryId: string;
  officeBudgetLineId: string;
  /** A sales order with no project (2026-12-24) — instead of a project or an office line. */
  salesOrderId: string;
}

let nextKey = 0;
const newKey = () => `cl${++nextKey}`;
const blankLine = (spentOn: string): Line => ({
  key: newKey(),
  spentOn,
  vendor: '',
  receiptNo: '',
  description: '',
  category: '',
  amount: '',
  charge: null,
  perDiem: false,
  foreignCurrency: '',
  foreignAmount: '',
  exchangeRate: '',
});
/** Pesos from a foreign figure and its rate, to the centavo. */
const pesosOf = (foreign: string, rate: string) => {
  const f = Number(foreign);
  const r = Number(rate);
  return f > 0 && r > 0 ? String(Math.round(f * r * 100) / 100) : null;
};
const isBlank = (l: Line) => !l.description.trim() && !l.vendor.trim() && !l.receiptNo.trim() && !(Number(l.amount) > 0);
const cents = (l: Line) => Math.round((Number(l.amount) || 0) * 100);
const snapshot = (h: Header, lines: Line[]) =>
  JSON.stringify([h, lines.filter((l) => !isBlank(l)).map(({ key: _key, ...rest }) => rest)]);

export function ClaimEditor() {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { me, can } = useAuth();
  const editing = Boolean(id);
  const advanceId = params.get('advance');
  const budgetRequestId = params.get('budgetRequest');
  // "Copy to a new draft" (GT-HT-2026-0031): a rejected or cancelled claim's
  // purpose and receipts, on a NEW claim — nothing is written until Save.
  const copyFrom = id ? null : params.get('copyFrom');
  const today = todayLocal();

  const [existing, setExisting] = useState<Claim | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [jobs, setJobs] = useState<{ id: string; number: string; name: string }[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [route, setRoute] = useState<Route | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [header, setHeader] = useState<Header>({ claimDate: today, purpose: '', jobId: '', costCategoryId: '', officeBudgetLineId: '', salesOrderId: '' });
  const [salesOrders, setSalesOrders] = useState<SalesOrderOption[]>([]);
  const officeBudgets = useOfficeLines();
  const [lines, setLines] = useState<Line[]>(() => [blankLine(today)]);
  const [files, setFiles] = useState<File[]>([]);
  const [fileStates, setFileStates] = useState<Record<number, FileState>>({});
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        let h = header;
        let ls = lines;
        let src: Source | null = null;
        if (id || copyFrom) {
          const row = await api.get<Claim>(`/expense-claims/${id ?? copyFrom}`);
          if (!live) return;
          if (id) setExisting(row);
          const from = row.advance ?? row.budgetRequest;
          if (from) {
            src = {
              kind: row.advance ? 'advance' : 'budgetRequest',
              id: from.id,
              number: from.number,
              amountReleased: from.amountReleased,
              purpose: row.purpose,
              job: row.job,
              costCategory: row.costCategory,
              officeBudgetLine: row.officeBudgetLine,
              to: row.advance ? `/g-fin/cash-advances/${from.id}` : `/g-ops/budget-requests/${from.id}`,
              split: !!from.split,
            };
          }
          h = { claimDate: id ? row.claimDate.slice(0, 10) : today, purpose: row.purpose, jobId: row.job?.id ?? '', costCategoryId: row.costCategory?.id ?? '', officeBudgetLineId: row.officeBudgetLine?.id ?? '', salesOrderId: row.salesOrder?.id ?? '' };
          ls = row.lines.length
            ? row.lines.map((l) => ({
                key: newKey(),
                spentOn: l.spentOn.slice(0, 10),
                vendor: l.vendor ?? '',
                receiptNo: l.receiptNo ?? '',
                description: l.description,
                category: l.category ?? '',
                amount: String(l.amount),
                charge: row.split ? chargeOf(l) : null,
                perDiem: !!l.perDiem,
                foreignCurrency: l.foreignCurrency ?? '',
                foreignAmount: l.foreignAmount != null ? String(l.foreignAmount) : '',
                exchangeRate: l.exchangeRate != null ? String(l.exchangeRate) : '',
              }))
            : [blankLine(today)];
        } else if (advanceId) {
          const a = await api.get<{
            id: string;
            number: string;
            amountReleased: number;
            purpose: string;
            job: Source['job'];
            costCategory: Source['costCategory'];
            officeBudgetLine?: CurrentOfficeLine | null;
          }>(`/cash-advances/${advanceId}`);
          src = { kind: 'advance', ...a, to: `/g-fin/cash-advances/${a.id}` };
        } else if (budgetRequestId) {
          const b = await api.get<{
            id: string;
            number: string;
            amountReleased: number;
            reason: string;
            job: { id: string; number: string; name: string } | null;
            costCategory: Source['costCategory'];
            officeBudgetLine?: CurrentOfficeLine | null;
            split?: boolean;
          }>(`/budget-requests/${budgetRequestId}`);
          src = {
            kind: 'budgetRequest',
            id: b.id,
            number: b.number,
            amountReleased: b.amountReleased,
            purpose: b.reason,
            // A request on a sales order, quotation or costing names no project (2026-10-26).
            job: b.job ? { id: b.job.id, number: b.job.number, name: b.job.name } : null,
            costCategory: b.costCategory,
            officeBudgetLine: b.officeBudgetLine,
            to: `/g-ops/budget-requests/${b.id}`,
            split: !!b.split,
          };
        }
        if (src && !id && !copyFrom) h = { ...h, purpose: `Liquidation of ${src.number} — ${src.purpose}` };
        if (!src || src.split) {
          // Not /jobs/lookup: naming the project you spent money on is not the
          // same right as project-management access, and the filing roles hold none.
          const c = await api
            .get<{ jobs: typeof jobs; categories: typeof categories; salesOrders?: SalesOrderOption[] }>('/expense-claims/chargeable')
            .catch(() => ({ jobs: [], categories: [], salesOrders: [] }));
          if (!live) return;
          setJobs(c.jobs);
          setCategories(c.categories);
          // A liquidation is charged where its cash was approved to go, never to an order.
          if (!src) setSalesOrders(c.salesOrders ?? []);
        }
        if (!live) return;
        setSource(src);
        setHeader(h);
        setLines(ls);
        setSaved(snapshot(h, ls));
      } catch (err) {
        if (live) setError(err);
      } finally {
        if (live) setLoaded(true);
      }
    })();
    return () => {
      live = false;
    };
    // Loaded once per page; the header and lines are the page's from then on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, advanceId, budgetRequestId, copyFrom]);

  const sent = lines.filter((l) => !isBlank(l));
  // Each receipt's place (2026-11-11): its own, else the claim's "Charge to".
  // A liquidation of something charged whole keeps that place; one of a
  // request charged item by item names each receipt's.
  const perLine = !source || !!source.split;
  const headerCharge: LineCharge = { jobId: header.jobId, costCategoryId: header.jobId ? header.costCategoryId : '', officeBudgetLineId: header.jobId || header.salesOrderId ? '' : header.officeBudgetLineId, salesOrderId: header.jobId ? '' : header.salesOrderId };
  const placeOf = (l: Line): LineCharge => l.charge ?? headerCharge;
  const places = new Set(sent.map((l) => chargeKey(placeOf(l))));
  const chargedJobIds = [...new Set((perLine ? sent.map(placeOf) : [source?.job ? { jobId: source.job.id } : { jobId: '' }]).map((c) => c.jobId).filter(Boolean))];
  const totalCents = sent.reduce((s, l) => s + cents(l), 0);
  const total = totalCents / 100;
  const missingReceipts = sent.filter((l) => l.description.trim() && !l.receiptNo.trim() && !l.perDiem).length;
  const difference = source ? (totalCents - Math.round(source.amountReleased * 100)) / 100 : 0;
  const liquidating = !!source;
  const cashWord = source?.kind === 'advance' ? 'advance' : 'budget request';
  const kindWord = liquidating ? 'liquidation' : 'reimbursement';

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api
        .get<{ route: Route | null }>(`/expense-claims/route${qs({ amount: String(total), claimId: id ?? '', jobIds: chargedJobIds.join(','), liquidation: liquidating ? 'true' : '' })}`)
        .then((r) => setRoute(r.route))
        .catch(() => setRoute(null));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [total, id, chargedJobIds.join(','), liquidating]);

  const dirty = (saved !== null && snapshot(header, lines) !== saved) || files.length > 0;
  useUnsavedChanges(dirty && !busy);
  useBackLink(
    existing ? `/g-fin/expenses/${existing.id}` : source ? source.to : null,
    existing ? existing.number : source ? source.number : null,
  );

  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const removeLine = (key: string) =>
    setLines((ls) => {
      const rest = ls.filter((l) => l.key !== key);
      return rest.length ? rest : [blankLine(today)];
    });
  // Several blank lines at once, a line copied under itself, a line moved
  // (2026-11-26, the owner's call). A new line takes the last line's date.
  const addLines = (n: number) =>
    setLines((ls) => [...ls, ...Array.from({ length: n }, () => blankLine(ls[ls.length - 1]?.spentOn || today))]);
  const duplicateLine = (key: string) =>
    setLines((ls) => {
      const at = ls.findIndex((l) => l.key === key);
      if (at < 0) return ls;
      const copy = { ...ls[at], key: newKey() };
      return [...ls.slice(0, at + 1), copy, ...ls.slice(at + 1)];
    });
  const moveLine = (key: string, to: number) =>
    setLines((ls) => {
      const from = ls.findIndex((l) => l.key === key);
      if (from < 0 || to < 0 || to >= ls.length || from === to) return ls;
      const next = [...ls];
      const [line] = next.splice(from, 1);
      next.splice(to, 0, line);
      return next;
    });
  const [grab, setGrab] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  const lineProblem = (l: Line): string | null => {
    if (isBlank(l)) return null;
    if (!l.description.trim()) return 'Say what was bought, or what it was for';
    if (!(Number(l.amount) > 0)) return 'The amount must be more than zero';
    if (!l.spentOn) return 'Give the date on the receipt';
    return null;
  };
  const problems: string[] = [];
  if (header.purpose.trim().length < 3) problems.push('Say what it was for');
  if (!source && header.jobId && !header.costCategoryId) problems.push('Choose the budget line');
  if (perLine) {
    sent.forEach((l, i) => {
      const c = placeOf(l);
      if (c.jobId && !c.costCategoryId) problems.push(`Line ${i + 1}: choose the project's budget line`);
      if (source?.split && !c.jobId && !c.officeBudgetLineId) problems.push(`Line ${i + 1}: say where it is charged`);
    });
  }
  if (!sent.length) problems.push('Add at least one receipt');
  sent.forEach((l, i) => {
    const p = lineProblem(l);
    if (p) problems.push(`Line ${i + 1}: ${p}`);
  });

  async function save(submit: boolean) {
    setAttempted(true);
    if (problems.length) return;
    if (submit && missingReceipts > 0) return;
    setBusy(true);
    setError(null);
    const body = {
      claimDate: header.claimDate,
      purpose: header.purpose.trim(),
      advanceId: source?.kind === 'advance' ? source.id : null,
      budgetRequestId: source?.kind === 'budgetRequest' ? source.id : null,
      jobId: source ? source.job?.id ?? null : header.jobId || null,
      costCategoryId: source ? source.costCategory?.id ?? null : header.jobId ? header.costCategoryId || null : null,
      officeBudgetLineId: source ? null : header.jobId || header.salesOrderId ? null : header.officeBudgetLineId || null,
      salesOrderId: source || header.jobId ? null : header.salesOrderId || null,
      lines: sent.map((l) => ({
        spentOn: l.spentOn,
        description: l.description.trim(),
        category: l.category.trim() || null,
        receiptNo: l.receiptNo.trim() || null,
        vendor: l.vendor.trim() || null,
        amount: cents(l) / 100,
        perDiem: l.perDiem,
        foreignCurrency: l.foreignCurrency.trim() && Number(l.foreignAmount) > 0 ? l.foreignCurrency.trim().toUpperCase() : null,
        foreignAmount: l.foreignCurrency.trim() && Number(l.foreignAmount) > 0 ? Number(l.foreignAmount) : null,
        exchangeRate: l.foreignCurrency.trim() && Number(l.exchangeRate) > 0 ? Number(l.exchangeRate) : null,
        ...(perLine ? chargeBody(placeOf(l)) : {}),
      })),
    };
    try {
      const savedId = existing
        ? (await api.put<{ id: string }>(`/expense-claims/${existing.id}`, body)).id
        : (await api.post<{ id: string }>('/expense-claims', body)).id;
      setSaved(snapshot(header, lines));
      // One file at a time, each with its progress; a file not filed is named
      // with the reason, and the document is then NOT submitted, so nobody
      // approves it without its papers (2026-12-09, GT-HT-2026-0055/0058).
      let notFiled: string | null = null;
      if (files.length) {
        setFileStates({});
        const outcome = await uploadFiles('expense_claim', savedId, files, (i, st) => setFileStates((cur) => ({ ...cur, [i]: st })));
        notFiled = failedSummary(outcome);
        if (notFiled) toast('error', `Saved${submit ? ' as a draft — not submitted' : ''}. ${notFiled}. Add it on the ${kindWord}'s page${submit ? ', then submit' : ''}`);
      }
      if (notFiled) {
        /* said above */
      } else if (submit) {
        try {
          await api.post(`/expense-claims/${savedId}/submit`);
          toast('ok', 'Saved and submitted for approval');
        } catch (err) {
          toast('error', `Saved as a draft — not submitted: ${err instanceof Error ? err.message : 'refused'}`);
        }
      } else toast('ok', existing ? `${existing.number} saved` : `${liquidating ? 'Liquidation' : 'Reimbursement'} saved as a draft`);
      navigate(`/g-fin/expenses/${savedId}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (!loaded) return error ? <ErrorBox error={error} /> : <Loading />;
  if (editing && !existing) return <ErrorBox error={error ?? new Error('Claim not found')} />;
  if ((advanceId || budgetRequestId) && !source) return <ErrorBox error={error ?? new Error('Nothing to liquidate')} />;
  const own = !existing || existing.claimedBy.id === me?.user.id;
  if (existing) {
    const editAll = !!me?.user.isSuperAdmin || can('gfin.expenses.edit_all');
    const mayEdit = (own && can('gfin.expenses.edit_own')) || editAll;
    if (existing.status !== 'DRAFT' || !mayEdit) {
      return (
        <div className="card">
          <p className="muted">
            {existing.status !== 'DRAFT'
              ? `${existing.number} is ${existing.status.toLowerCase().replace(/_/g, ' ')} and holds still. A pending claim is pulled back to a draft from its page.`
              : 'Only the person who filed this claim, or someone who may edit every claim, can change it.'}
          </p>
        </div>
      );
    }
  }
  // Only the claimant (or a super admin) submits; finance modifying somebody's draft only saves.
  const mine = own || !!me?.user.isSuperAdmin;

  const actions = (
    <>
      <button type="button" className={mine ? 'btn' : 'btn btn-primary'} onClick={() => void save(false)} disabled={busy}>
        {busy ? 'Saving…' : 'Save'}
      </button>
      {mine && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void save(true)}
          disabled={busy || missingReceipts > 0}
          title={missingReceipts > 0 ? 'Every line needs a receipt number first' : undefined}
        >
          Submit for approval
        </button>
      )}
    </>
  );
  const title = existing
    ? `Modify ${kindWord} ${existing.number}`
    : source
      ? `Liquidate ${source.number}`
      : 'New reimbursement';

  return (
    <div className="prq">
      <section className="card qe-card prq-head-card" aria-labelledby="cl-heading">
        <div className="qe-head">
          <div>
            <h1 id="cl-heading" className="qe-heading">
              {title}
            </h1>
            <p className="muted qe-lead">
              {source ? (
                <>
                  {formatMoney(source.amountReleased)} was released on <Link to={source.to}>{source.number}</Link>. List every receipt
                  against it — it is charged to{' '}
                  {source.job ? (
                    <>
                      <span className="mono">{source.job.number}</span> · {source.costCategory?.name ?? 'no budget line'}
                    </>
                  ) : (
                    'overheads'
                  )}
                  , the project the {cashWord} was approved for.
                </>
              ) : (
                'Money spent out of your own pocket, paid back by finance once approved. Every line needs the receipt it came from.'
              )}
            </p>
          </div>
          <div className="row qe-actions">{actions}</div>
        </div>
        <ErrorBox error={error} />
        {attempted && problems.length > 0 && (
          <div className="alert error" role="alert">
            Not saved yet — {problems.join('; ')}.
          </div>
        )}
      </section>

      <div className="prq-grid prq-grid-solo">
        <div className="prq-main">
          <section className="card" aria-labelledby="cl-details">
            <h2 id="cl-details" className="card-title">{liquidating ? 'Liquidation details' : 'Reimbursement details'}</h2>
            <div className="qe-header qe-rows prq-rows">
              <Field label="Number">
                <div className="qe-static">{existing ? <span className="mono">{existing.number}</span> : <span className="muted">Given on save</span>}</div>
              </Field>
              <Field label={liquidating ? 'Date of liquidation' : 'Date of claim'}>
                <input type="date" value={header.claimDate} onChange={(e) => setHeader((h) => ({ ...h, claimDate: e.target.value }))} />
              </Field>
              <Field label="What was it for?" required error={attempted && header.purpose.trim().length < 3 ? 'Say what it was for' : null}>
                <input
                  value={header.purpose}
                  maxLength={300}
                  autoFocus={!editing && !source}
                  placeholder="e.g. site visit to the Cebu plant"
                  onChange={(e) => setHeader((h) => ({ ...h, purpose: e.target.value }))}
                />
              </Field>
              {source ? (
                <Field label="Charged to">
                  <div className="qe-static">
                    {source.job
                      ? `${source.job.number} — ${source.job.name} · ${source.costCategory?.name ?? 'no budget line'}`
                      : source.officeBudgetLine
                        ? `Office budget — ${source.officeBudgetLine.budget.name} · ${source.officeBudgetLine.code} ${source.officeBudgetLine.name}`
                        : 'Overheads'}
                  </div>
                </Field>
              ) : (
                <>
                  <Field label="Charge to project" hint="Every receipt takes this unless its own line says otherwise. Leave empty for a sales order or an office expense — then choose it below">
                    <SearchSelect
                      value={header.jobId}
                      onChange={(e) => setHeader((h) => ({ ...h, jobId: e.target.value, costCategoryId: e.target.value ? h.costCategoryId : '', officeBudgetLineId: e.target.value ? '' : h.officeBudgetLineId, salesOrderId: e.target.value ? '' : h.salesOrderId }))}
                    >
                      <option value="">— none —</option>
                      {existing?.job && !jobs.some((j) => j.id === existing.job?.id) && (
                        <option value={existing.job.id}>
                          {existing.job.number} — {existing.job.name}
                        </option>
                      )}
                      {jobs.map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.number} — {j.name}
                        </option>
                      ))}
                    </SearchSelect>
                  </Field>
                  {header.jobId && (
                    <Field label="Budget line" required hint="Which part of the project's budget this spends" error={attempted && !header.costCategoryId ? 'Choose the budget line' : null}>
                      <select value={header.costCategoryId} onChange={(e) => setHeader((h) => ({ ...h, costCategoryId: e.target.value }))}>
                        <option value="">— choose —</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  {!header.jobId && (salesOrders.length > 0 || header.salesOrderId) && (
                    <Field label="Sales order" hint="For a supply order with no project. An order that has a project is charged through the project">
                      <SearchSelect value={header.salesOrderId} onChange={(e) => setHeader((h) => ({ ...h, salesOrderId: e.target.value, officeBudgetLineId: e.target.value ? '' : h.officeBudgetLineId }))}>
                        <option value="">— none —</option>
                        {existing?.salesOrder && !salesOrders.some((o) => o.id === existing.salesOrder?.id) && (
                          <option value={existing.salesOrder.id}>
                            {existing.salesOrder.number} — {existing.salesOrder.customer.name}
                          </option>
                        )}
                        {salesOrders.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.number} — {o.sub} — {o.name}
                          </option>
                        ))}
                      </SearchSelect>
                    </Field>
                  )}
                  {!header.jobId && !header.salesOrderId && (officeBudgets.length > 0 || header.officeBudgetLineId) && (
                    <Field
                      label="Office budget line"
                      hint={<OfficeLineAdvice budgets={officeBudgets} value={header.officeBudgetLineId} amount={total} onPick={(id) => setHeader((h) => ({ ...h, officeBudgetLineId: id }))} />}
                    >
                      <OfficeLineSelect
                        budgets={officeBudgets}
                        value={header.officeBudgetLineId}
                        current={existing?.officeBudgetLine}
                        none="— none (overheads, no budget) —"
                        onChange={(id) => setHeader((h) => ({ ...h, officeBudgetLineId: id }))}
                      />
                    </Field>
                  )}
                </>
              )}
            </div>
          </section>

          <section className="card" aria-labelledby="cl-lines">
            <div className="card-head">
              <h2 id="cl-lines" className="card-title">What was spent</h2>
              <div className="row">
                {perLine && lines.some((l) => l.charge) && !source?.split && (
                  <button type="button" className="btn btn-sm" onClick={() => setLines((ls) => ls.map((l) => ({ ...l, charge: null })))}>
                    Apply the default to all lines
                  </button>
                )}
              </div>
            </div>
            {perLine && (
              <p className="prq-hint">
                {source?.split
                  ? `${source.number} was approved for several places — say which one each receipt is charged to.`
                  : 'Each receipt is charged to the claim’s “Charge to” unless you change its own line — a credit card statement can spread over several projects, sales orders and the office.'}
                {places.size > 1 ? ` This claim is charged to ${places.size} places.` : ''}
              </p>
            )}
            <div className="table-wrap qe-table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th aria-label="Move" />
                    <th>#</th>
                    <th>Date</th>
                    <th>Company / receipt</th>
                    <th>Item / purpose</th>
                    {perLine && <th>Charged to</th>}
                    <th className="right">Amount</th>
                    <th aria-label="Duplicate or remove" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const problem = attempted ? lineProblem(l) : null;
                    const noReceipt = !isBlank(l) && l.description.trim() && !l.receiptNo.trim() && !l.perDiem;
                    return (
                      <tr
                        key={l.key}
                        draggable={grab === l.key}
                        className={dragOver === l.key && grab && grab !== l.key ? 'line-drop-target' : undefined}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', l.key);
                        }}
                        onDragOver={(e) => {
                          if (!grab) return;
                          e.preventDefault();
                          if (dragOver !== l.key) setDragOver(l.key);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (grab) moveLine(grab, i);
                          setGrab(null);
                          setDragOver(null);
                        }}
                        onDragEnd={() => {
                          setGrab(null);
                          setDragOver(null);
                        }}
                      >
                        <td>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon line-grip"
                            aria-label={`Move line ${i + 1}: drag, or use the up and down arrow keys`}
                            title="Drag to move (or arrow keys)"
                            onPointerDown={() => setGrab(l.key)}
                            onPointerUp={() => setGrab(null)}
                            onKeyDown={(e) => {
                              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                e.preventDefault();
                                moveLine(l.key, i + (e.key === 'ArrowUp' ? -1 : 1));
                              }
                            }}
                          >
                            ⋮⋮
                          </button>
                        </td>
                        <td className="mono">{i + 1}</td>
                        <td>
                          <input type="date" aria-label={`Line ${i + 1} date`} value={l.spentOn} onChange={(e) => setLine(l.key, { spentOn: e.target.value })} />
                        </td>
                        <td>
                          <div className="fin-line-stack">
                            <MemoryInput
                              source="/expense-claims/suggest/fields"
                              field="vendor"
                              minChars={0}
                              aria-label={`Line ${i + 1} company`}
                              value={l.vendor}
                              maxLength={200}
                              placeholder="Company / store"
                              onChange={(e) => setLine(l.key, { vendor: e.target.value })}
                            />
                            <input
                              aria-label={`Line ${i + 1} receipt number`}
                              aria-invalid={(attempted && noReceipt) || undefined}
                              value={l.receiptNo}
                              maxLength={100}
                              placeholder={l.perDiem ? 'Per diem — no receipt' : 'OR / SI no.'}
                              onChange={(e) => setLine(l.key, { receiptNo: e.target.value })}
                            />
                            <label className="fin-line-check">
                              <input type="checkbox" checked={l.perDiem} onChange={(e) => setLine(l.key, { perDiem: e.target.checked })} /> Per diem (fixed rate, no receipt)
                            </label>
                          </div>
                        </td>
                        <td>
                          <div className="fin-line-stack">
                            <MemoryInput
                              source="/expense-claims/suggest/fields"
                              field="description"
                              aria-label={`Line ${i + 1} item or purpose`}
                              value={l.description}
                              maxLength={500}
                              placeholder="Item bought, or what it was for"
                              onChange={(e) => setLine(l.key, { description: e.target.value })}
                            />
                            <MemoryInput
                              source="/expense-claims/suggest/fields"
                              field="category"
                              minChars={0}
                              aria-label={`Line ${i + 1} kind`}
                              value={l.category}
                              maxLength={100}
                              placeholder="Kind: fare, meals, materials…"
                              onChange={(e) => setLine(l.key, { category: e.target.value })}
                            />
                          </div>
                          {problem && <div className="field-error">{problem}</div>}
                        </td>
                        {perLine && (
                          <td>
                            <ChargeCell
                              label={`Line ${i + 1}`}
                              value={placeOf(l)}
                              isDefault={!l.charge && !source?.split}
                              invalid={attempted && ((!!placeOf(l).jobId && !placeOf(l).costCategoryId) || (!!source?.split && !placeOf(l).jobId && !placeOf(l).officeBudgetLineId))}
                              choices={{
                                jobs,
                                categories,
                                officeBudgets,
                                salesOrders,
                                allowNone: !source,
                                kept: existing?.lines.flatMap((x) => [
                                  ...(x.job ? [{ value: `p:${x.job.id}`, label: `${x.job.number} — ${x.job.name}` }] : []),
                                  ...(x.officeBudgetLine ? [{ value: `o:${x.officeBudgetLine.id}`, label: `${x.officeBudgetLine.code} ${x.officeBudgetLine.name} (closed)` }] : []),
                                  ...(x.salesOrder ? [{ value: `s:${x.salesOrder.id}`, label: `${x.salesOrder.number} — ${x.salesOrder.customer.name}` }] : []),
                                ]),
                              }}
                              onChange={(c) => setLine(l.key, { charge: c })}
                            />
                          </td>
                        )}
                        <td>
                          <div className="fin-line-stack">
                            <NumberInput kind="money" min={0} aria-label={`Line ${i + 1} amount`} value={l.amount} onChange={(e) => setLine(l.key, { amount: e.target.value })} />
                            <div className="fin-line-foreign">
                              <input
                                aria-label={`Line ${i + 1} foreign currency`}
                                value={l.foreignCurrency}
                                maxLength={3}
                                placeholder="SGD"
                                onChange={(e) => setLine(l.key, { foreignCurrency: e.target.value.replace(/[^A-Za-z]/g, '').toUpperCase() })}
                              />
                              <NumberInput
                                kind="money"
                                min={0}
                                aria-label={`Line ${i + 1} amount in that currency`}
                                placeholder="Spent in it"
                                value={l.foreignAmount}
                                onChange={(e) => {
                                  const pesos = pesosOf(e.target.value, l.exchangeRate);
                                  setLine(l.key, { foreignAmount: e.target.value, ...(pesos ? { amount: pesos } : {}) });
                                }}
                              />
                              <NumberInput
                                kind="decimal"
                                min={0}
                                aria-label={`Line ${i + 1} rate to pesos`}
                                placeholder="Rate"
                                value={l.exchangeRate}
                                onChange={(e) => {
                                  const pesos = pesosOf(l.foreignAmount, e.target.value);
                                  setLine(l.key, { exchangeRate: e.target.value, ...(pesos ? { amount: pesos } : {}) });
                                }}
                              />
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="line-tools">
                            <button type="button" className="btn btn-sm btn-icon" aria-label={`Duplicate line ${i + 1}`} title="Duplicate" onClick={() => duplicateLine(l.key)}>
                              ⧉
                            </button>
                            <button type="button" className="btn btn-sm btn-icon" aria-label={`Remove line ${i + 1}`} title="Remove" onClick={() => removeLine(l.key)}>
                              ✕
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="line-foot">
              <button type="button" className="btn btn-sm" onClick={() => addLines(1)}>
                + Add line
              </button>
              <button type="button" className="btn btn-sm" onClick={() => addLines(5)}>
                + Add 5 lines
              </button>
            </div>
            {missingReceipts > 0 && (
              <div className="alert warn">
                {missingReceipts} line{missingReceipts === 1 ? ' has' : 's have'} no receipt number. You can save this as a draft, but it cannot
                be submitted until every peso has an OR against it — or tick “Per diem” on a meal at the fixed rate.
              </div>
            )}
          </section>

          <section className="card" aria-labelledby="cl-summary">
            <h2 id="cl-summary" className="card-title">Summary</h2>
            <dl className="prq-total">
              <dt>No. of receipts</dt>
              <dd>{sent.length}</dd>
              {source && (
                <>
                  <dt>Released</dt>
                  <dd className="mono">{formatMoney(source.amountReleased)}</dd>
                </>
              )}
              <dt className="prq-total-big">Total spent</dt>
              <dd className="prq-total-big mono">{formatMoney(total)}</dd>
            </dl>
            {source && total > 0 && (
              <p className="prq-hint">
                {difference > 0.005
                  ? `You spent ${formatMoney(difference)} more than the ${cashWord} — once approved, finance reimburses the excess.`
                  : difference < -0.005
                    ? `${formatMoney(-difference)} of the ${cashWord} was not spent — once approved, return it to finance.`
                    : `The receipts match the ${cashWord} exactly — nothing will be owed either way.`}
              </p>
            )}
          </section>

          <section className="card" aria-labelledby="cl-files">
            <h2 id="cl-files" className="card-title">Attachments</h2>
            <p className="prq-hint">
              The receipts and anything that supports them — photos or scans, PDF or images. They go with the {kindWord}, so whoever checks it
              sees them from the first step.
              {existing ? ' Files already on it stay; add more here or on its page.' : ''}
            </p>
            <PendingFiles entityType="expense_claim" files={files} onChange={setFiles} states={fileStates} accept="image/*,application/pdf" label="Attach receipts" />
          </section>

          <section className="card" aria-labelledby="cl-approval">
            <h2 id="cl-approval" className="card-title">Approval</h2>
            {route ? (
              allHeld(route) ? (
                <p className="muted">No one else's approval needed — you hold every step of the route.</p>
              ) : (
                <>
                  <p className="muted">Submit for approval sends it to:</p>
                  <ApprovalStepper steps={previewSteps(route)} />
                </>
              )
            ) : (
              <p className="muted">No approval route covers this {kindWord} — Submit for approval will say what is missing.</p>
            )}
            <p className="prq-hint">Filed by {existing?.claimedBy.name ?? 'you'}. Once approved, finance pays it out.</p>
          </section>

          <div className="row qe-foot">{actions}</div>
        </div>
      </div>
    </div>
  );
}
