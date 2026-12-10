import { assertCostingsExist, cleanCostingIds, costingIdsOf, costingScopesOf, revisionCostingIds, revisionCostingScopes, setRevisionCostings } from '../shared/costingSets';
import { costsToReallocate, quotationSpend, reallocateBudgetRequest, reallocatePurchasing } from '../shared/quotationBuying';
import { Router } from 'express';
import { z } from 'zod';
import { LeadStatus, Prisma, QuotationOutcome } from '@prisma/client';
import { prisma } from '../prisma';
import { OWNER_TEAM_SELECT, TEAM_REF_SELECT, quotationTeamOf, quotationTeamWhere, quotationsReadable, readsQuotation, teamMembers, teamOf, teamShares, visibleOwners, type TeamRef, type TeamShare } from '../shared/team';
import { handler, parseBody, listQuery, listResult, orderBy, notFound, badRequest, forbidden, conflict, idsFilter, assertMayDelete } from '../http/kit';
import { authenticate, require_, requireAny, requireAnyOrDecider, currentUser } from '../auth/middleware';
import { requireEdit, viewScope } from '../shared/ownScope';
import { can, canEditRecord, resolveUser, type ResolvedUser } from '../permissions/resolve';
import { EDITOR_REFUSAL, MOVER_REFUSAL, mayEditQuotation, mayEditWith, mayMoveQuotation, moverScope } from '../shared/quotationMovers';
import { documentAddress } from '../shared/customerAddress';
import { audit } from '../shared/audit';
import { nextNumber, previewNext, setCounter, type CounterMove } from '../shared/numbering';
import { notify } from '../shared/notifications';
import { groupKey, rememberGroups } from '../shared/quotationGroups';
import {
  submitForApproval,
  onApprovalSettled,
  onApprovalReopened,
  approvalOptions,
  approvalSlots,
  cancelOpenRequest,
  contactOf,
  routeBrief,
  mayDecide,
  preparedAt,
  onePerPerson,
  slotSignatories,
} from '../shared/approvals';
import {
  companyCurrency,
  formatAmount,
  formatDate,
  formatDateTime,
  formatMoney,
  formatShortDate,
  renderDocument,
  statusLabel,
  type PdfSection,
  type PdfTotal,
  type Signatory,
  formatQuantity,
} from '../shared/pdf';
import { renderDesigned, type DesignData, type DesignRow } from '../shared/pdfDesign';
import { quotationDesign } from '../shared/quotationTemplate';
import {
  activityLink,
  activityWhen,
  activityWhere,
  isOnActivity,
  maskPrivate,
  MAX_ACTIVITY_MINUTES,
  REMINDER_MINUTES,
  REPEAT_EVERY,
  repeatOccurrences,
  tellAboutActivity,
  type ActivityQuery,
  type RepeatEvery,
} from '../shared/activities';
import { safeHttpUrl } from '../shared/partners';
import { LIST_CAP, listDay, listReference, rangeNamed, recordNamed, scopeNamed, filterDay, dayOf, choice, sendListPdf, totalLabel, ratePct } from '../shared/listPaper';
import { toCsv } from '../shared/insights';
import { distinctTexts, memoryTerm, MEMORY_SCAN } from '../shared/memory';
import { copyAttachments } from '../shared/pdfAttachments';
import { registerAttachmentGuard, deleteAttachmentsOf } from '../shared/attachments';
import { activityEnumOf, activityTypeNames, humaniseTypeKey } from '../shared/activityTypes';
import {
  probabilityAfterMove,
  assertLeadStatusChange,
  assertOutcomeChange,
  buildBoard,
  columnByKey,
  outcomeChanges,
  outcomeStages,
  type BoardResponse,
  QUOTATION_BOOKED_WHERE,
  QUOTATION_OUTCOME_KEYS,
  quotationStage,
  quotationStageCounts,
  quotationStageWhere,
  quotationStages,
  quotationValue,
  leadStage,
  leadStages,
  leadStageStatuses,
  valueRevision,
  standsApproved,
  groupShares,
  NO_GROUP, lostKindAfter } from '../shared/pipeline';
import { manilaDayEnd, manilaDayKey, manilaDayStart } from '../shared/day';
import { env } from '../env';
import { googleCalendarUrl, mapLinkFor } from '../shared/calendar-links';
import { pipelineStageOverrides, pipelineStages, stageSettingsSchema, STAGE_SETTING_KEY, DEFAULT_STAGES, mergeStages } from '../shared/pipelineStages';
import {
  buildForecast,
  defaultWindow,
  FORECAST_PERIODS,
  isDayKey,
  periodsBetween,
  rangePreset,
  RANGE_PRESETS,
  RANGE_PRESET_LABELS,
  NO_GROUP_KEY,
  NO_TEAM_ID,
  FORECAST_BREAKDOWNS,
  weightedOf,
  compareWindow,
  compareForecasts,
  outcomeOdds,
  COMPARE_MODES,
  COMPARE_MODE_LABELS,
  type CompareMode,
  type ForecastCompare,
  type ForecastCell,
  type ForecastChange,
  type ForecastBreakdown,
  type RangePreset,
  type Forecast,
  type ForecastPeriod,
  type ForecastRow,
} from '../shared/forecast';
import {
  quotationTotals,
  lineAmount,
  recalcQuotationRevision,
  canSeeQuotationCost,
  stripLineCost,
  quotationLinesFromCostings,
  costingSplit,
  costingsForQuote,
  quotationTaxOptions,
  QUOTATION_EXTRA_TAX_RATES,
  TAX_KIND_KEYS,
  taxChoice,
  taxRateText,
  QUOTATION_CURRENCIES,
  QUOTATION_CURRENCY_CODES,
  DEFAULT_QUOTATION_CURRENCY,
  productTitle,
  upperText,
  capsParts,
} from '../shared/quotation';
import { contentDisposition, paperFileName } from '../shared/paperName';
import { exchangeRates, inBase, RATE_SELECT, rateOf, storedRate } from '../shared/exchangeRates';

const d = (v: number | string | null | undefined) =>
  v === null || v === undefined ? new Prisma.Decimal(0) : new Prisma.Decimal(v);
const num = (v: Prisma.Decimal | null | undefined) => (v == null ? 0 : Number(v));

// ════════════════════════════════════════════════════════════════════
//  LEADS
// ════════════════════════════════════════════════════════════════════

export const leadRoutes = Router();
leadRoutes.use(authenticate);

const LEAD_STATUSES = [
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'SITE_VISIT',
  'COSTING',
  'QUOTATION_CREATED',
  'QUOTATION_SUBMITTED',
  'NEGOTIATION',
  'WON',
  'LOST',
  'ON_HOLD',
] as const;

function presentLead(lead: Record<string, unknown>) {
  return { ...lead, estimatedValue: num(lead.estimatedValue as Prisma.Decimal) };
}

/**
 * Which leads a list query means — ONE rule for the list, its summary (the
 * stage tabs' counts and the totals line) and its PDF, so the paper never
 * shows a different set from the screen it was printed off. `base` is
 * everything but the stage tab; the tabs count under it (the quotation
 * list's pattern, 2026-10-08).
 */
export function leadListWhere(
  me: ReturnType<typeof currentUser>,
  q: ReturnType<typeof listQuery>,
  stages: Awaited<ReturnType<typeof pipelineStages>>,
  /** The viewer's team (shared/team.ts) for `?scope=team`; without one the Team view is Mine. */
  team: string | null = null,
): { base: Prisma.LeadWhereInput; where: Prisma.LeadWhereInput } {
  const and: Prisma.LeadWhereInput[] = [];

  const onlyOwn = !me.isSuperAdmin && !me.permissions.has('gops.leads.view_all');
  // View Team (2026-10-19) reads the team's leads; View Own and Mine one's own.
  if (q.scope === 'mine') and.push({ assignedToId: me.id });
  else if (onlyOwn) and.push({ assignedToId: { in: visibleOwners(me, 'gops', 'leads') } });
  if (q.scope === 'team') and.push(team ? { assignedTo: teamMembers(team) } : { assignedToId: me.id });

  if (q.search) {
    and.push({
      OR: [
        { companyName: { contains: q.search, mode: 'insensitive' } },
        { number: { contains: q.search, mode: 'insensitive' } },
        { contactPerson: { contains: q.search, mode: 'insensitive' } },
        { description: { contains: q.search, mode: 'insensitive' } },
        { customer: { name: { contains: q.search, mode: 'insensitive' } } },
      ],
    });
  }
  const f = q.filters;
  if (f.status) {
    // One status, or several comma-separated — the quotation editor asks for
    // every open one at once. An unknown value is a 400, not a Prisma 500.
    const asked = f.status.split(',').map((st) => st.trim()).filter(Boolean);
    and.push({ status: { in: asked.map((st) => choice(st, LeadStatus, 'Status')!) } });
  }
  if (f.assignedToId) and.push({ assignedToId: f.assignedToId });
  if (f.createdById) and.push({ createdById: f.createdById });
  if (f.source) and.push({ source: f.source });
  // What the list opens on (2026-11-13, the owner's call: "if a quotation is
  // already created it should be removed from the list"): the leads still
  // being worked. One with a quotation is followed under Quotations.
  const working = choice(f.working, { yes: 'yes', no: 'no' }, 'Stage of work', (v) => (v === 'yes' ? 'Still being worked' : 'Has a quotation'));
  if (working) and.push({ quotations: working === 'yes' ? { none: {} } : { some: {} } });
  // `clientId`, not `customerId`: the leads page's ?customerId= is the
  // "new lead for this customer" hand-off, and a list must never eat it.
  if (f.clientId) and.push({ customerId: f.clientId });
  const createdFrom = filterDay(f.createdFrom, 'Added from');
  const createdTo = filterDay(f.createdTo, 'Added to');
  if (createdFrom || createdTo) {
    and.push({
      createdAt: {
        ...(createdFrom ? { gte: manilaDayStart(createdFrom) } : {}),
        ...(createdTo ? { lte: manilaDayEnd(createdTo) } : {}),
      },
    });
  }
  const closingFrom = filterDay(f.closingFrom, 'Closing from');
  const closingTo = filterDay(f.closingTo, 'Closing to');
  if (closingFrom || closingTo) {
    and.push({
      expectedClosing: {
        ...(closingFrom ? { gte: new Date(`${closingFrom}T00:00:00.000Z`) } : {}),
        ...(closingTo ? { lte: new Date(`${closingTo}T23:59:59.999Z`) } : {}),
      },
    });
  }
  // The rows a person ticked (Print selected); the rules above still apply.
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });

  const base: Prisma.LeadWhereInput = and.length ? { AND: and } : {};
  if (!f.stage) return { base, where: base };
  const statuses = leadStageStatuses(f.stage, stages);
  if (!statuses) throw badRequest(`Stage is one of ${leadStages(stages).map((st) => st.label).join(', ')}`);
  return { base, where: { AND: [...and, { status: { in: statuses } }] } };
}

/**
 * The tabs' counts under `base` ('' is All), and the count, estimated value
 * and weighted value (estimate × probability) of what `where` selects —
 * summed in centavos, rounded once.
 */
export async function leadListSummary(
  base: Prisma.LeadWhereInput,
  where: Prisma.LeadWhereInput,
  stages: Awaited<ReturnType<typeof pipelineStages>>,
  opts: { teamWhere?: Prisma.LeadWhereInput | null } = {},
) {
  const valueOf = (rows: { estimatedValue: Prisma.Decimal | null; probability: number }[]) => {
    let valueCents = 0;
    let weightedCents = 0;
    for (const l of rows) {
      const cents = Math.round(num(l.estimatedValue) * 100);
      valueCents += cents;
      weightedCents += (cents * l.probability) / 100;
    }
    return { count: rows.length, value: valueCents / 100, weighted: Math.round(weightedCents) / 100 };
  };
  const [perStatus, valued, teamRows] = await Promise.all([
    prisma.lead.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    prisma.lead.findMany({ where, select: { estimatedValue: true, probability: true, assignedTo: OWNER_TEAM_SELECT } }),
    // The viewer's team's share of the same set, for the totals row.
    opts.teamWhere ? prisma.lead.findMany({ where: { AND: [where, opts.teamWhere] }, select: { estimatedValue: true, probability: true } }) : null,
  ]);
  const tabCounts: Record<string, number> = { '': 0 };
  for (const st of leadStages(stages)) tabCounts[st.key] = 0;
  for (const r of perStatus) {
    const key = leadStage(r.status, stages);
    if (key) tabCounts[key] = (tabCounts[key] ?? 0) + r._count._all;
    tabCounts[''] += r._count._all;
  }
  const tabs = leadStages(stages).map((st) => ({ value: st.key, label: st.label, color: st.color }));
  // A card per team (2026-10-09): the set split by the lead's owner's team, at the estimated value.
  const teams = await teamShares(valued.map((l) => ({ team: l.assignedTo.employee?.industry ?? null, cents: Math.round(num(l.estimatedValue) * 100) })));
  // Leads carrying no estimate yet: the value cards understate by them, and say so.
  const unestimated = valued.filter((l) => num(l.estimatedValue) <= 0).length;
  return { tabs, tabCounts, ...valueOf(valued), unestimated, teams, ...(teamRows ? { team: valueOf(teamRows) } : {}) };
}

const LEAD_SORTS = ['number', 'companyName', 'estimatedValue', 'expectedClosing', 'createdAt', 'probability'];

leadRoutes.get(
  '/',
  requireAny('gops.leads.view_all', 'gops.leads.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const stages = await pipelineStages();
    const team = await teamOf(me.id);
    const { base, where } = leadListWhere(me, q, stages, team?.id ?? null);

    const [rows, total, summary] = await Promise.all([
      prisma.lead.findMany({
        where,
        include: {
          assignedTo: { select: { id: true, name: true } },
          // Who recorded the enquiry — not always who is chasing it.
          createdBy: { select: { id: true, name: true } },
          customer: { select: { id: true, name: true } },
          _count: { select: { quotations: true } },
          // Who is costing it, each their part, and how far each has got.
          costings: {
            select: { id: true, number: true, status: true, assignedPart: true, owner: { select: { id: true, name: true } } },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: orderBy(q, LEAD_SORTS, { createdAt: 'desc' }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.lead.count({ where }),
      leadListSummary(base, where, stages, { teamWhere: team ? { assignedTo: teamMembers(team.id) } : null }),
    ]);

    res.json({
      ...listResult(
        rows.map((r) => {
          const stage = leadStage(r.status, stages);
          return {
            ...presentLead(r as unknown as Record<string, unknown>),
            quotationCount: r._count.quotations,
            costingBrief: r.costings.map((c) => ({ id: c.id, number: c.number, status: c.status, part: c.assignedPart, owner: c.owner?.name ?? null })),
            stage,
            stageLabel: cancelledLabel(stages.find((st) => st.key === stage)?.label ?? null, r.lostKind),
            // What the mass actions plan with; the PATCH still decides.
            canEdit: canEditRecord(me, 'gops', 'leads', r.assignedToId),
          };
        }),
        total,
        q,
      ),
      summary,
    });
  }),
);

/**
 * The leads list on paper (2026-10-07, the owner's call: "for reporting
 * purposes"). The SAME query as the list, through `leadListWhere` — or, with
 * `?ids=`, the rows ticked — so the paper matches the screen it was printed
 * off. Declared above `/:id`, or that route swallows it.
 */
leadRoutes.get(
  '/pdf',
  requireAny('gops.leads.view_all', 'gops.leads.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const stages = await pipelineStages();
    const team = await teamOf(me.id);
    const { base, where } = leadListWhere(me, q, stages, team?.id ?? null);
    const f = q.filters;
    const [rows, summary, currency, owner, adder, customer] = await Promise.all([
      prisma.lead.findMany({
        where,
        include: {
          assignedTo: { select: { name: true } },
          createdBy: { select: { name: true } },
          customer: { select: { name: true } },
        },
        orderBy: orderBy(q, LEAD_SORTS, { createdAt: 'desc' }),
        take: LIST_CAP,
      }),
      leadListSummary(base, where, stages),
      companyCurrency(),
      recordNamed('person', f.assignedToId, 'owner'),
      recordNamed('person', f.createdById, 'added by'),
      recordNamed('customer', f.clientId),
    ]);

    // "12 leads", or "first 1,000 of 1,234 leads printed" when the cap bit —
    // then every filter `leadListWhere` applied, by name.
    const reference = listReference(summary.count, rows.length, ['lead', 'leads'], [
      q.search ? `search "${q.search}"` : null,
      f.stage ? `stage ${stages.find((st) => st.key === f.stage)?.label ?? f.stage}` : null,
      f.status ? `status ${f.status.split(',').map((v) => statusLabel(v.trim())).join(', ')}` : null,
      owner,
      adder,
      customer,
      f.source ? `came via ${f.source}` : null,
      f.working === 'yes' ? 'still being worked (no quotation yet)' : f.working === 'no' ? 'with a quotation' : null,
      rangeNamed('added', f.createdFrom, f.createdTo),
      rangeNamed('closing', f.closingFrom, f.closingTo),
      scopeNamed(q.scope, team, !me.isSuperAdmin && !me.permissions.has('gops.leads.view_all')),
      f.ids ? 'the rows selected' : null,
    ]);

    // Eight columns: landscape, each sized from what it holds (rule 6), so a
    // number or a name is never broken mid-word. The money block is the
    // column's sum over every lead the filter matched, the bold row last;
    // the weighted figure above it.
    const pdf = await renderDocument({
      title: 'Leads',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Company and contact', 'Status', `Est. value (${currency})`, 'Probability', 'Owner', 'Added by', 'Expected closing'],
          align: ['left', 'left', 'left', 'right', 'right', 'left', 'left', 'left'],
          rows: rows.map((l) => [
            l.number,
            { title: l.companyName, body: l.contactPerson ?? undefined },
            statusLabel(l.status),
            l.estimatedValue == null ? '' : formatAmount(num(l.estimatedValue)),
            `${l.probability}%`,
            l.assignedTo.name,
            l.createdBy?.name ?? '',
            l.expectedClosing ? formatShortDate(l.expectedClosing) : '',
          ]),
        },
        {
          kind: 'totals',
          rows: [
            { label: totalLabel('Weighted by probability', summary.count, rows.length), value: formatMoney(summary.weighted, currency) },
            { label: totalLabel('Total estimated value', summary.count, rows.length), value: formatMoney(summary.value, currency), bold: true },
          ],
        },
      ],
    });

    await audit(
      { entityType: 'lead', entityId: 'list', action: 'EXPORTED', summary: `Exported the leads list as PDF (${rows.length} lead(s))` },
      req,
    );
    sendListPdf(res, pdf, 'leads.pdf');
  }),
);

/** One lead, every detail, on paper — the same visibility rule as reading it. */
leadRoutes.get(
  '/:id/pdf',
  requireAny('gops.leads.view_all', 'gops.leads.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const lead = await prisma.lead.findUnique({
      where: { id: req.params.id },
      include: {
        assignedTo: { select: { name: true } },
        createdBy: { select: { name: true } },
        customer: { select: { name: true, code: true } },
        site: { select: { name: true } },
        quotations: {
          select: {
            number: true,
            subject: true,
            currency: true,
            outcome: true,
            // Every revision, newest first: the latest prints, and any with a
            // project books the quotation (QUOTATION_BOOKED_WHERE's twin).
            revisions: {
              select: { revision: true, status: true, total: true, jobs: { select: { id: true }, take: 1 } },
              orderBy: { revision: 'desc' },
            },
            _count: { select: { salesOrders: true } },
          },
        },
        costings: {
          select: { number: true, title: true, status: true, contractValue: true, owner: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
        },
        activities: { orderBy: { startsAt: 'asc' }, include: { assignedTo: { select: { name: true } } } },
      },
    });
    if (!lead) throw notFound('Lead not found');
    if (!me.isSuperAdmin && !me.permissions.has('gops.leads.view_all') && lead.assignedToId !== me.id) {
      throw forbidden('This lead is assigned to someone else');
    }

    const [currency, adder, typeNames, stages] = await Promise.all([
      companyCurrency(),
      contactOf(lead.createdById),
      activityTypeNames(),
      pipelineStages(),
    ]);
    const sections: PdfSection[] = [
      {
        kind: 'fields',
        columns: 2,
        fields: [
          { label: 'Status', value: statusLabel(lead.status) },
          { label: 'Company', value: lead.companyName },
          { label: 'Customer record', value: lead.customer ? `${lead.customer.code} — ${lead.customer.name}` : 'Not linked yet' },
          { label: 'Site', value: lead.site?.name ?? '' },
          { label: 'Contact person', value: lead.contactPerson ?? '' },
          { label: 'Email', value: lead.contactEmail ?? '' },
          { label: 'Phone', value: lead.contactPhone ?? '' },
          { label: 'Address', value: lead.address ?? '' },
          { label: 'Inquiry came via', value: lead.source ?? '' },
          { label: 'Owner', value: lead.assignedTo.name },
          { label: 'Expected closing', value: lead.expectedClosing ? formatDate(lead.expectedClosing) : '' },
          { label: 'Estimated value', value: lead.estimatedValue == null ? '' : formatMoney(num(lead.estimatedValue), currency) },
          { label: 'Probability', value: `${lead.probability}%` },
          {
            label: 'Weighted',
            value: lead.estimatedValue == null ? '' : formatMoney((num(lead.estimatedValue) * lead.probability) / 100, currency),
          },
          {
            label: 'Next action',
            value: [lead.nextAction, lead.nextActionDate ? formatDate(lead.nextActionDate) : null].filter(Boolean).join(' — '),
          },
        ].filter((f) => f.value !== ''),
      },
    ];
    if (lead.description) sections.push({ kind: 'text', title: 'Product inquiry', body: lead.description });
    if (lead.status === 'LOST' && lead.lostReason) sections.push({ kind: 'text', title: 'Lost because', body: lead.lostReason });
    if (lead.costings.length) {
      sections.push({
        kind: 'table',
        title: 'Costings',
        head: ['Number', 'Title', `Contract value (${currency})`, 'Status', 'Prepared by'],
        align: ['left', 'left', 'right', 'left', 'left'],
        rows: lead.costings.map((c) => [c.number, c.title, formatAmount(num(c.contractValue)), statusLabel(c.status), c.owner.name]),
      });
    }
    if (lead.quotations.length) {
      // A quotation's status is its STAGE, as the quotation page and its
      // list print it (booked-aware: a won one with an order is Completed).
      const stageName = (key: string) => stages.find((st) => st.key === key)?.label ?? statusLabel(key);
      sections.push({
        kind: 'table',
        title: 'Quotations',
        head: ['Number', 'Subject', 'Latest revision', `Total (${currency})`, 'Status'],
        align: ['left', 'left', 'left', 'right', 'left'],
        rows: lead.quotations.map((qt) => {
          const latest = qt.revisions[0];
          const booked = qt._count.salesOrders > 0 || qt.revisions.some((v) => v.jobs.length > 0);
          return [
            qt.number,
            qt.subject,
            latest ? `R${latest.revision} ${statusLabel(latest.status).toLowerCase()}` : '',
            latest ? `${qt.currency !== currency ? `${qt.currency} ` : ''}${formatAmount(num(latest.total))}` : '',
            stageName(quotationStage(qt.outcome, booked, stages)),
          ];
        }),
      });
    }
    if (lead.activities.length) {
      sections.push({
        kind: 'table',
        title: 'Activities',
        head: ['When', 'Type', 'What', 'Who', 'Status'],
        rows: lead.activities.map((a) => {
          const key = a.typeKey ?? a.type;
          return [formatDateTime(a.startsAt), typeNames.get(key) ?? humaniseTypeKey(key), a.subject, a.assignedTo.name, statusLabel(a.status)];
        }),
      });
    }
    if (lead.notes) sections.push({ kind: 'text', title: 'Notes', body: lead.notes });

    // No route: the person who actually acted — who added the lead, dated,
    // with how to reach them. Nobody approves a lead, so no such slot prints.
    const pdf = await renderDocument({
      title: 'Lead',
      documentNumber: lead.number,
      date: lead.createdAt,
      reference: lead.companyName,
      sections,
      signatories: lead.createdBy ? [{ role: 'Added by', name: lead.createdBy.name, ...adder, at: lead.createdAt }] : [],
    });

    await audit(
      { entityType: 'lead', entityId: lead.id, action: 'EXPORTED', summary: `Printed lead ${lead.number}` },
      req,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Lead', number: lead.number, author: lead.createdBy?.name, date: lead.createdAt })));
    res.send(pdf);
  }),
);

leadRoutes.get(
  '/:id',
  requireAny('gops.leads.view_all', 'gops.leads.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const lead = await prisma.lead.findUnique({
      where: { id: req.params.id },
      include: {
        assignedTo: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, code: true } },
        site: { select: { id: true, name: true } },
        quotations: {
          select: {
            id: true,
            number: true,
            subject: true,
            outcome: true,
            revisions: { select: { revision: true, status: true, total: true }, orderBy: { revision: 'desc' }, take: 1 },
          },
        },
        // What has been priced for this enquiry — the lead page's next action
        // is "start a costing" or "create the quotation", and it can only
        // offer the right one if it knows what already exists.
        costings: {
          select: {
            id: true,
            number: true,
            title: true,
            status: true,
            contractValue: true,
            createdAt: true,
            // "Assign costing": whose work it is, who handed it over, when, and why.
            owner: { select: { id: true, name: true } },
            assignedBy: { select: { id: true, name: true } },
            assignedAt: true,
            assignmentNote: true,
            assignedPart: true,
          },
          orderBy: { createdAt: 'desc' },
        },
        activities: { orderBy: { startsAt: 'asc' } },
      },
    });
    if (!lead) throw notFound('Lead not found');
    if (!me.isSuperAdmin && !me.permissions.has('gops.leads.view_all') && lead.assignedToId !== me.id) {
      throw forbidden('This lead is assigned to someone else');
    }

    res.json({
      ...presentLead(lead as unknown as Record<string, unknown>),
      quotations: lead.quotations.map((qt) => ({
        ...qt,
        latest: qt.revisions[0] ? { ...qt.revisions[0], total: num(qt.revisions[0].total) } : null,
      })),
      costings: lead.costings.map((c) => ({ ...c, contractValue: num(c.contractValue) })),
      canEdit: canEditRecord(me, 'gops', 'leads', lead.assignedToId),
    });
  }),
);

const leadSchema = z.object({
  companyName: z.string().trim().min(2, 'Company name is required'),
  customerId: z.string().optional().nullable(),
  siteId: z.string().optional().nullable(),
  contactPerson: z.string().trim().optional().nullable(),
  contactEmail: z.string().trim().email('Enter a valid email').optional().nullable().or(z.literal('')),
  contactPhone: z.string().trim().optional().nullable(),
  address: z.string().trim().optional().nullable(),
  source: z.string().trim().optional().nullable(),
  description: z.string().optional().nullable(),
  assignedToId: z.string().optional(),
  estimatedValue: z.number().min(0).optional().nullable(),
  probability: z.number().int().min(0).max(100).optional(),
  expectedClosing: z.string().optional().nullable(),
  nextAction: z.string().trim().optional().nullable(),
  nextActionDate: z.string().optional().nullable(),
  status: z.enum(LEAD_STATUSES).optional(),
  lostReason: z.string().optional().nullable(),
  /** Lost, or cancelled by the customer (2026-10-13) — only with LOST. */
  lostKind: z.enum(['LOST', 'CANCELLED']).optional(),
  notes: z.string().optional().nullable(),
});

function asDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const date = new Date(v);
  if (Number.isNaN(date.getTime())) throw badRequest(`"${v}" is not a valid date`);
  return date;
}

leadRoutes.post(
  '/',
  require_('gops.leads.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(leadSchema, req.body);
    const assignedToId = body.assignedToId || me.id;

    const lead = await prisma.$transaction(async (tx) => {
      const number = await nextNumber('lead', tx);
      return tx.lead.create({
        data: {
          number,
          companyName: body.companyName,
          customerId: body.customerId || null,
          siteId: body.siteId || null,
          contactPerson: body.contactPerson || null,
          contactEmail: body.contactEmail || null,
          contactPhone: body.contactPhone || null,
        address: body.address || null,
          source: body.source || null,
          description: body.description || null,
          assignedToId,
          createdById: me.id,
          estimatedValue: body.estimatedValue != null ? d(body.estimatedValue) : null,
          probability: body.probability ?? 0,
          expectedClosing: asDate(body.expectedClosing),
          nextAction: body.nextAction || null,
          nextActionDate: asDate(body.nextActionDate),
          notes: body.notes || null,
        },
      });
    });

    // Someone handed work to another person needs to hear about it.
    if (assignedToId !== me.id) {
      await notify({
        userId: assignedToId,
        type: 'system',
        title: `Lead assigned to you: ${lead.companyName}`,
        body: lead.number,
        link: `/g-ops/leads/${lead.id}`,
      });
    }

    await audit(
      {
        entityType: 'lead',
        entityId: lead.id,
        action: 'CREATED',
        summary: `Created lead ${lead.number} — ${lead.companyName}`,
      },
      req,
    );
    res.status(201).json(presentLead(lead as unknown as Record<string, unknown>));
  }),
);

leadRoutes.patch(
  '/:id',
  require_('gops.leads.edit_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(leadSchema.partial(), req.body);

    const before = await prisma.lead.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { quotations: true } } },
    });
    if (!before) throw notFound('Lead not found');
    if (!canEditRecord(me, 'gops', 'leads', before.assignedToId)) {
      throw forbidden('This lead is assigned to someone else');
    }

    // The move rules live in shared/pipeline.ts so the board and this page
    // refuse the same things for the same reasons.
    if (body.status !== undefined && body.status !== before.status) {
      assertLeadStatusChange(before.status, body.status, {
        lostReason: body.lostReason !== undefined ? body.lostReason : before.lostReason,
        hasQuotations: before._count.quotations > 0,
      });
    }

    const data: Prisma.LeadUpdateInput = {};
    for (const f of [
      'companyName',
      'contactPerson',
      'contactEmail',
      'contactPhone',
      'address',
      'source',
      'description',
      'nextAction',
      'lostReason',
      'notes',
    ] as const) {
      if (body[f] !== undefined) (data as Record<string, unknown>)[f] = body[f] || null;
    }
    if (body.probability !== undefined) data.probability = body.probability;
    if (body.status !== undefined) data.status = body.status;
    const leadLostKind = lostKindAfter(before.status, body.status, body.lostKind);
    if (leadLostKind !== undefined) data.lostKind = leadLostKind;
    // SCORO's ladder: a stage move sets the odds — unless this same request
    // typed them, because an explicit value is somebody's judgement.
    if (body.status !== undefined && body.status !== before.status && body.probability === undefined) {
      data.probability = probabilityAfterMove(before.status, body.status, before.probability, await pipelineStages());
    }
    if (body.estimatedValue !== undefined) {
      data.estimatedValue = body.estimatedValue != null ? d(body.estimatedValue) : null;
    }
    if (body.expectedClosing !== undefined) data.expectedClosing = asDate(body.expectedClosing);
    if (body.nextActionDate !== undefined) data.nextActionDate = asDate(body.nextActionDate);
    if (body.customerId !== undefined) {
      data.customer = body.customerId ? { connect: { id: body.customerId } } : { disconnect: true };
    }
    if (body.siteId !== undefined) {
      data.site = body.siteId ? { connect: { id: body.siteId } } : { disconnect: true };
    }
    if (body.assignedToId !== undefined && body.assignedToId !== before.assignedToId) {
      data.assignedTo = { connect: { id: body.assignedToId } };
    }

    const lead = await prisma.lead.update({ where: { id: req.params.id }, data });

    if (body.assignedToId && body.assignedToId !== before.assignedToId) {
      await notify({
        userId: body.assignedToId,
        type: 'system',
        title: `Lead assigned to you: ${lead.companyName}`,
        body: lead.number,
        link: `/g-ops/leads/${lead.id}`,
      });
    }

    // A manager dragging a salesperson's card on the board tells them, the
    // same way reassignment does.
    if (body.status && body.status !== before.status && lead.assignedToId !== me.id) {
      await notify({
        userId: lead.assignedToId,
        type: 'system',
        title: `${lead.number} moved to ${columnByKey(body.status)?.label ?? body.status.toLowerCase().replace(/_/g, ' ')} by ${me.name}`,
        body: lead.companyName,
        link: `/g-ops/leads/${lead.id}`,
      });
    }

    const { _count: beforeCount, ...beforeRow } = before;
    void beforeCount;
    await audit(
      {
        entityType: 'lead',
        entityId: lead.id,
        action: 'UPDATED',
        summary:
          body.status && body.status !== before.status
            ? `Lead ${lead.number}: ${before.status} → ${body.status}`
            : `Updated lead ${lead.number}`,
        before: beforeRow,
        after: lead,
      },
      req,
    );
    res.json(presentLead(lead as unknown as Record<string, unknown>));
  }),
);

leadRoutes.delete(
  '/:id',
  require_('gops.leads.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const lead = await prisma.lead.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { quotations: true } } },
    });
    if (!lead) throw notFound('Lead not found');
    if (!canEditRecord(me, 'gops', 'leads', lead.assignedToId)) {
      throw forbidden('This lead is assigned to someone else');
    }
    if (lead._count.quotations > 0) {
      throw badRequest(`${lead._count.quotations} quotation(s) came from this lead`);
    }

    await prisma.lead.delete({ where: { id: req.params.id } });
    await audit(
      { entityType: 'lead', entityId: req.params.id, action: 'DELETED', summary: `Deleted lead ${lead.number}` },
      req,
    );
    res.json({ ok: true });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  QUOTATIONS
// ════════════════════════════════════════════════════════════════════

export const quotationRoutes = Router();
quotationRoutes.use(authenticate);

/**
 * A revision as the API returns it: Decimals as numbers, and — for a caller
 * allowed to see cost — the SCORO cost panel beside the lines. For everybody
 * else the line cost keys are removed HERE, on the server (see
 * `canSeeQuotationCost`), and the costing's cost goes with them.
 */
/** A costing's lines as `costingSplit` reads them. */
const SPLIT_LINES = { select: { amount: true, costCategory: { select: { code: true } } } } as const;

function presentRevision(rev: Record<string, unknown>, showCost: boolean) {
  const items = (rev.items ?? null) as Record<string, unknown>[] | null;
  const costing = rev.costing as Record<string, unknown> | null | undefined;
  const totals = items
    ? quotationTotals({
        lines: items as { amount: Prisma.Decimal }[],
        discountPct: rev.discountPct as Prisma.Decimal,
        vatRate: rev.vatRate as Prisma.Decimal,
        vatInclusive: rev.vatInclusive as boolean,
      })
    : null;

  const presented: Record<string, unknown> = {
    ...rev,
    subtotal: num(rev.subtotal as Prisma.Decimal),
    discountPct: num(rev.discountPct as Prisma.Decimal),
    discountAmount: num(rev.discountAmount as Prisma.Decimal),
    vatAmount: num(rev.vatAmount as Prisma.Decimal),
    total: num(rev.total as Prisma.Decimal),
    vatRate: num(rev.vatRate as Prisma.Decimal),
    // Derived, never stored: subtotal − discount, and the sum without tax.
    net: totals ? totals.net : num(rev.subtotal as Prisma.Decimal) - num(rev.discountAmount as Prisma.Decimal),
    netOfTax: totals?.netOfTax,
  };

  if (items) {
    presented.items = items.map((i, n) => {
      const line: Record<string, unknown> = {
        ...i,
        quantity: num(i.quantity as Prisma.Decimal),
        unitPrice: num(i.unitPrice as Prisma.Decimal),
        amount: num(i.amount as Prisma.Decimal),
      };
      if (!showCost) return stripLineCost(line);
      const m = totals!.lines[n];
      return {
        ...line,
        unitCost: i.unitCost == null ? null : num(i.unitCost as Prisma.Decimal),
        costAmount: m.costAmount,
        margin: m.margin,
        marginPct: m.marginPct,
        // After the discount, VAT taken out — the totals' rule, line by line.
        netMargin: m.netMargin,
        netMarginPct: m.netMarginPct,
      };
    });
  }
  if (showCost && totals) presented.costPanel = totals.cost;

  if (costing !== undefined) {
    // What each contributes (2026-11-14): whole, or its installation only.
    const scoped = costing
      ? [
          { costing, scope: (rev.costingScope as string | undefined) ?? 'WHOLE' },
          ...((rev.otherCostings ?? []) as { costing: Record<string, unknown>; scope?: string }[]).map((o) => ({ costing: o.costing, scope: o.scope ?? 'WHOLE' })),
        ]
      : [];
    const show = ({ costing: c, scope }: { costing: Record<string, unknown>; scope: string }) => {
      const { lines, ...rest } = c as Record<string, unknown> & { lines?: Parameters<typeof costingSplit>[0]['lines'] };
      if (!showCost) return { id: c.id, number: c.number, title: c.title, contractValue: num(c.contractValue as Prisma.Decimal), scope };
      const split = lines ? costingSplit({ contractValue: c.contractValue as Prisma.Decimal, lines }) : null;
      return { ...rest, contractValue: num(c.contractValue as Prisma.Decimal), totalCost: num(c.totalCost as Prisma.Decimal), scope, split };
    };
    presented.costing = scoped.length ? show(scoped[0]) : null;
    // Every costing the revision is quoted from, the first first (2026-10-19).
    presented.costings = scoped.map(show);
    delete presented.otherCostings;
    // The internal make-up (never printed): equipment against installation,
    // where each comes from, and a warning where equipment is counted twice —
    // sales' own supplier lines beside a costing counted whole with equipment.
    if (showCost && items && scoped.length) {
      const rows = (presented.costings as { number: string; scope: string; split: ReturnType<typeof costingSplit> | null }[]).map((c) => ({
        number: c.number,
        scope: c.scope,
        supply: c.scope === 'INSTALLATION' ? 0 : (c.split?.supplyCost ?? 0),
        installation: c.split?.installCost ?? 0,
        leftOut: c.scope === 'INSTALLATION' ? (c.split?.supplyCost ?? 0) : 0,
      }));
      const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
      const supplierLines = items.filter((i) => !i.isHeading && i.providerSupplierId).reduce((s, i) => s + cents(i.costAmount), 0) / 100;
      const lineCost = items.filter((i) => !i.isHeading).reduce((s, i) => s + cents(i.costAmount), 0) / 100;
      presented.costMakeup = {
        costings: rows,
        supply: rows.reduce((s, r) => s + cents(r.supply), 0) / 100,
        installation: rows.reduce((s, r) => s + cents(r.installation), 0) / 100,
        supplierLines,
        lineCost,
        doubleCount: supplierLines > 0 && rows.some((r) => r.scope !== 'INSTALLATION' && r.supply > 0),
      };
    }
  }
  return presented;
}

/** The one arithmetic lives in shared/quotation.ts; this is only its name here. */
const recalcRevision = recalcQuotationRevision;

/**
 * Quote numbers may be typed by hand (SCORO allowed it, and a customer's own
 * reference sometimes has to be honoured), so a number is checked in ONE
 * place: its shape, and that no other quotation already carries it.
 * Case-blind, because "q-12" and "Q-12" on two letters to one customer is the
 * same number. (Until 2026-10-10 the SCORO archive's numbers were refused
 * too; the archive is gone, and the owner's coming upload of SCORO's
 * quotations makes them real quotations, which this check then sees.)
 */
export const QUOTE_NUMBER = /^[A-Za-z0-9][A-Za-z0-9\-/_.]{0,39}$/;

async function numberTakenBy(
  number: string,
  excludeId?: string | null,
  tx: Prisma.TransactionClient = prisma,
): Promise<string | null> {
  const live = await tx.quotation.findFirst({
    where: { number: { equals: number, mode: 'insensitive' }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { number: true, subject: true },
  });
  if (live) return `already used by another quotation (${live.subject})`;
  return null;
}

async function checkQuoteNumber(number: string, excludeId?: string | null, tx: Prisma.TransactionClient = prisma) {
  if (!QUOTE_NUMBER.test(number)) {
    throw badRequest('A quote number is letters and digits, with - / _ or . — up to 40 characters', [
      { field: 'number', message: 'Letters, digits and - / _ . only' },
    ]);
  }
  const taken = await numberTakenBy(number, excludeId, tx);
  if (taken) throw conflict(`${number} is ${taken}. Choose another number.`);
}

/**
 * The next number in the author's series that nobody has taken. A typed
 * number moves its series (`setCounter`, 2026-10-10), so what the walk steps
 * over is a number a LOWERED series lands on again, or one typed under a
 * colleague's digits — never issued twice. The walk is `nextNumber`'s own
 * (one read per candidate, the counter landing on the number issued): a
 * thousand taken in a row (`FREE_NUMBER_TRIES`) is a counter somebody has to
 * set by hand, and the save says so (409). Inside the caller's transaction,
 * so a rollback burns nothing.
 */
async function nextFreeQuoteNumber(tx: Prisma.TransactionClient, ownerId: string): Promise<string> {
  return nextNumber('quotation', tx, { ownerId }, async (n) => (await numberTakenBy(n, null, tx)) !== null);
}

/** A revision re-read with its lines, for the line routes to answer with. */
async function revisionWithItems(revisionId: string) {
  return prisma.quotationRevision.findUnique({
    where: { id: revisionId },
    include: { items: { orderBy: { sortOrder: 'asc' }, include: LINE_PROVIDERS } },
  });
}

/** Who carries a line's cost, by name — only ever sent to a caller who may see cost. */
const LINE_PROVIDERS = {
  providerSupplier: { select: { id: true, code: true, name: true } },
  providerUser: { select: { id: true, name: true, position: true } },
} as const;

async function loadQuotation(id: string) {
  return prisma.quotation.findUnique({
    where: { id },
    include: {
      // A customer has no address of its own — addresses belong to its sites.
      customer: {
        select: {
          id: true,
          code: true,
          name: true,
          legalName: true,
          phone: true,
          email: true,
          website: true,
          paymentTerms: true,
          // The customer block on the PDF prints the customer's own address
          // unless the quotation names a site (2026-10-11, documentAddress).
          address: true,
        },
      },
      contact: { select: { id: true, name: true, position: true, email: true, phone: true, mobile: true } },
      site: { select: { id: true, name: true, address: true, city: true } },
      lead: { select: { id: true, number: true, companyName: true } },
      owner: { select: { id: true, name: true, position: true, email: true, phone: true } },
      // The team the SCORO import tagged it with, when one was chosen.
      team: { select: { id: true, code: true, name: true } },
      revisions: {
        orderBy: { revision: 'desc' },
        include: {
          items: { orderBy: { sortOrder: 'asc' }, include: LINE_PROVIDERS },
          costing: { select: { id: true, number: true, title: true, contractValue: true, totalCost: true, lines: SPLIT_LINES } },
          otherCostings: {
            orderBy: { sortOrder: 'asc' },
            select: { scope: true, costing: { select: { id: true, number: true, title: true, contractValue: true, totalCost: true, lines: SPLIT_LINES } } },
          },
          approvedBy: { select: { id: true, name: true } },
          // The project a revision became. Without it a WON quotation still
          // waiting to be a project looks the same as one already delivered.
          jobs: { select: { id: true, number: true, name: true, status: true } },
        },
      },
    },
  });
}

// ── The list (SCORO's "list of quotes", 2026-10-08) ──────────────────────────

const REVISION_FILTERS = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] as const;
/** The Revision filter on a printed list, in the screen's words ("Has an approved revision"). */
const REVISION_FILTER_WORDS: Record<(typeof REVISION_FILTERS)[number], string> = {
  DRAFT: 'with a draft revision',
  PENDING_APPROVAL: 'with a revision pending approval',
  APPROVED: 'with an approved revision',
};

/**
 * Which quotations a list query means — ONE rule for the list, its summary
 * (the stage tabs' counts and the totals line) and its PDF, so the paper,
 * the tabs and the rows can never show different sets. `base` is everything
 * but the stage; the tabs count under `base`, so each tab says what clicking
 * it would show with the other filters kept.
 */
export function quotationListWhere(
  me: ResolvedUser,
  q: ReturnType<typeof listQuery>,
  stages: Awaited<ReturnType<typeof pipelineStages>>,
  /** The viewer's team (shared/team.ts) for `?scope=team`; without one the Team view is Mine. */
  team: string | null = null,
): { base: Prisma.QuotationWhereInput; where: Prisma.QuotationWhereInput } {
  const and: Prisma.QuotationWhereInput[] = [];

  const readable = quotationsReadable(me);
  if (q.scope === 'mine') and.push({ ownerId: me.id });
  else if (readable) and.push(readable);
  if (q.scope === 'team') and.push(team ? quotationTeamWhere(team) : { ownerId: me.id });

  if (q.search) {
    and.push({
      OR: [
        { number: { contains: q.search, mode: 'insensitive' } },
        { subject: { contains: q.search, mode: 'insensitive' } },
        { customer: { name: { contains: q.search, mode: 'insensitive' } } },
        { contact: { name: { contains: q.search, mode: 'insensitive' } } },
      ],
    });
  }

  const f = q.filters;
  const outcome = choice(f.outcome, QUOTATION_OUTCOME_KEYS, 'Outcome');
  if (outcome) and.push({ outcome });
  if (f.customerId) and.push({ customerId: f.customerId });
  if (f.ownerId) and.push({ ownerId: f.ownerId });
  // The rows a person ticked (mass actions); ANDed with everything else, so an
  // id never shows a quotation the caller could not see in the list.
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });

  // Raised: a timestamp, so Manila's midnight to Manila's last instant.
  const createdFrom = filterDay(f.createdFrom, 'Raised from');
  const createdTo = filterDay(f.createdTo, 'Raised to');
  if (createdFrom || createdTo) {
    and.push({
      createdAt: {
        ...(createdFrom ? { gte: manilaDayStart(createdFrom) } : {}),
        ...(createdTo ? { lte: manilaDayEnd(createdTo) } : {}),
      },
    });
  }
  // Expected closing: a DATE column, so UTC midnight edges of the same days.
  const closingFrom = filterDay(f.closingFrom, 'Closing from');
  const closingTo = filterDay(f.closingTo, 'Closing to');
  if (closingFrom || closingTo) {
    and.push({
      expectedClosing: {
        ...(closingFrom ? { gte: new Date(`${closingFrom}T00:00:00.000Z`) } : {}),
        ...(closingTo ? { lte: new Date(`${closingTo}T23:59:59.999Z`) } : {}),
      },
    });
  }
  const revision = choice(f.revision, REVISION_FILTERS, 'Revision', (r) => ({ DRAFT: 'Has a draft', PENDING_APPROVAL: 'Pending approval', APPROVED: 'Has an approved revision' })[r]);
  if (revision) and.push({ revisions: { some: { status: revision } } });
  // Booked in a sales order still standing — the quotation page's "Booked".
  if (f.salesOrder === 'yes') and.push({ salesOrders: { some: { status: { not: 'CANCELLED' } } } });
  else if (f.salesOrder === 'no') and.push({ salesOrders: { none: { status: { not: 'CANCELLED' } } } });
  else if (f.salesOrder) throw badRequest('Sales order is one of Booked in a sales order, No sales order yet');
  // Lost to somebody else, or cancelled by the customer (2026-11-18: the
  // G-OPS dashboard's Lost card opens the first and leaves the second out).
  if (f.lostKind === 'lost') and.push({ outcome: 'LOST', OR: [{ lostKind: null }, { lostKind: 'LOST' }] });
  else if (f.lostKind === 'cancelled') and.push({ outcome: 'LOST', lostKind: 'CANCELLED' });
  else if (f.lostKind) throw badRequest('Lost or cancelled is one of Lost, Cancelled');

  const base: Prisma.QuotationWhereInput = and.length ? { AND: and } : {};
  if (!f.stage) return { base, where: base };
  const stageWhere = quotationStageWhere(f.stage, stages);
  if (!stageWhere) throw badRequest(`Stage is one of ${quotationStages(stages).map((st) => st.label).join(', ')}`);
  return { base, where: { AND: [...and, stageWhere] } };
}

const QUOTATION_SORTS = ['number', 'subject', 'createdAt', 'updatedAt', 'expectedClosing', 'probability'];

function quotationOrderBy(q: ReturnType<typeof listQuery>): Prisma.QuotationOrderByWithRelationInput {
  if (q.sort === 'customer') return { customer: { name: q.dir } };
  return orderBy(q, QUOTATION_SORTS, { createdAt: 'desc' });
}

/** What each value revision's figures need to be valued and, for those who may, costed. */
const LIST_REVISION_SELECT = {
  id: true,
  revision: true,
  status: true,
  total: true,
  updatedAt: true,
  discountPct: true,
  vatRate: true,
  vatInclusive: true,
  importedUnchanged: true,
} as const;

/** Cents, so a sum of hundreds of totals does not drift by a centavo. */
const toCents = (v: number) => Math.round(v * 100);

/** The lists' team cards: `TeamShare` in shared/team.ts. */
export type TeamQuotes = TeamShare;

/**
 * The summary a list query carries: a count per stage under `base` (with
 * '' for all of them), the count and value of what `where` selects, and
 * that set split by the owner's TEAM (2026-10-08, the owner's call, the
 * list's "Quotes by team" card): every active team in the master's order,
 * even at zero, and "No team" last while any listed owner has none. A
 * quotation's value is `quotationValue()` and nothing else; a team is
 * `Employee.industryId` (shared/team.ts) and nothing else.
 */
export async function quotationListSummary(
  base: Prisma.QuotationWhereInput,
  where: Prisma.QuotationWhereInput,
  stages: Awaited<ReturnType<typeof pipelineStages>>,
  /** `teamWhere`: the viewer's team's share of the set; `margin`: only where the caller may see every listed quotation's cost. */
  opts: { teamWhere?: Prisma.QuotationWhereInput | null; margin?: boolean } = {},
) {
  const [perOutcome, bookedPerOutcome, valued, teamRows] = await Promise.all([
    prisma.quotation.groupBy({ by: ['outcome'], where: base, _count: { _all: true } }),
    prisma.quotation.groupBy({ by: ['outcome'], where: { AND: [base, QUOTATION_BOOKED_WHERE] }, _count: { _all: true } }),
    prisma.quotation.findMany({
      where,
      select: {
        ...RATE_SELECT,
        revisions: { select: LIST_REVISION_SELECT },
        owner: OWNER_TEAM_SELECT,
        team: TEAM_REF_SELECT,
      },
    }),
    opts.teamWhere
      ? prisma.quotation.findMany({
          where: { AND: [where, opts.teamWhere] },
          select: { ...RATE_SELECT, revisions: { select: { status: true, total: true, revision: true } } },
        })
      : null,
  ]);
  const flat = (rows: { outcome: string; _count: { _all: number } }[]) =>
    rows.map((r) => ({ outcome: r.outcome, count: r._count._all }));
  const tabCounts = quotationStageCounts(flat(perOutcome), flat(bookedPerOutcome), stages);
  tabCounts[''] = perOutcome.reduce((t, r) => t + r._count._all, 0);

  // The set split by the owner's team (shared/team.ts), the lists' team cards.
  // Every figure in pesos: a quotation in another currency counts at its own
  // rate (shared/exchangeRates.ts, 2026-10-17).
  let valueCents = 0;
  const shares: { team: TeamRef; cents: number }[] = [];
  for (const r of valued) {
    const cents = toCents(inBase(quotationValue(r.revisions), r));
    valueCents += cents;
    // The tag the SCORO import gave it, else its owner's team.
    shares.push({ team: quotationTeamOf(r), cents });
  }
  const teams = await teamShares(shares);

  // The stages, as Admin › Pipeline Stages names and colours them — sent with
  // the counts so a list reader needs no pipeline right to filter by them.
  const tabs = quotationStages(stages).map((st) => ({ value: st.key, label: st.label, color: st.color }));
  const team = teamRows ? { count: teamRows.length, value: teamRows.reduce((t, r) => t + toCents(inBase(quotationValue(r.revisions), r)), 0) / 100 } : undefined;
  const margin = opts.margin
    ? await revisionsMargin(
        valued.flatMap((r) => {
          const rev = valueRevision(r.revisions);
          return rev ? [{ ...rev, rate: rateOf(r) }] : [];
        }),
      )
    : undefined;
  return { tabs, tabCounts, count: valued.length, value: valueCents / 100, teams, ...(team ? { team } : {}), ...(margin ? { margin } : {}) };
}

/**
 * The totals row's margin (2026-10-08): the margin of every listed revision
 * that has a costed line — the row's own figure, summed — against the
 * revisions' sums without tax, so the percentage is the set's. Read with one
 * GROUP BY over the lines; a revision's discount and tax are applied through
 * `quotationTotals` on its sums, which gives the row's `totalMargin` exactly.
 * Only computed where the caller may see every listed quotation's cost.
 */
export async function revisionsMargin(
  /** `rate`: pesos per unit of the quotation's currency (1 when left out). */
  revisions: { id: string; discountPct: Prisma.Decimal; vatRate: Prisma.Decimal; vatInclusive: boolean; rate?: number }[],
): Promise<{ amount: number; pct: number | null; costed: number }> {
  const sums = revisions.length
    ? await prisma.quotationItem.groupBy({
        by: ['revisionId'],
        where: { revisionId: { in: revisions.map((r) => r.id) }, isHeading: false },
        _sum: { amount: true, costAmount: true },
        _count: { costAmount: true },
      })
    : [];
  let marginCents = 0;
  let netCents = 0;
  let costed = 0;
  for (const s of sums) {
    if (!s._count.costAmount) continue;
    const rev = revisions.find((r) => r.id === s.revisionId)!;
    const t = quotationTotals({
      lines: [{ amount: s._sum.amount ?? 0, costAmount: s._sum.costAmount ?? 0 }],
      discountPct: rev.discountPct,
      vatRate: rev.vatRate,
      vatInclusive: rev.vatInclusive,
    });
    const rate = rev.rate ?? 1;
    marginCents += toCents(t.cost.totalMargin * rate);
    netCents += toCents(t.netOfTax * rate);
    costed++;
  }
  return { amount: marginCents / 100, pct: netCents > 0 ? Math.round((marginCents / netCents) * 1000) / 10 : null, costed };
}


quotationRoutes.get(
  '/',
  requireAny('gops.quotations.view_all', 'gops.quotations.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const stages = await pipelineStages();
    const team = await teamOf(me.id);
    const { base, where } = quotationListWhere(me, q, stages, team?.id ?? null);

    const [rows, total, summary] = await Promise.all([
      prisma.quotation.findMany({
        where,
        include: {
          customer: { select: { id: true, name: true } },
          contact: { select: { id: true, name: true } },
          owner: { select: { id: true, name: true } },
          revisions: { orderBy: { revision: 'desc' }, select: { ...LIST_REVISION_SELECT, jobs: { select: { id: true }, take: 1 } } },
          _count: { select: { salesOrders: true } },
          // The S.O. column (2026-10-09, the owner's call): the orders still standing, by number.
          salesOrders: { where: { status: { not: 'CANCELLED' } }, select: { id: true, number: true, status: true }, orderBy: { number: 'asc' } },
        },
        orderBy: quotationOrderBy(q),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.quotation.count({ where }),
      quotationListSummary(base, where, stages, {
        teamWhere: team ? quotationTeamWhere(team.id) : null,
        // The totals row's margin only where every listed quotation's cost is
        // the caller's to see: all of them, or the set is their own.
        margin:
          me.isSuperAdmin ||
          me.permissions.has('gops.quotations.edit_all') ||
          me.permissions.has('gops.costing.view_all') ||
          !me.permissions.has('gops.quotations.view_all') ||
          q.scope === 'mine',
      }),
    ]);

    const movers = await moverScope(me);
    // Margin, only where the caller may see this quotation's cost — the
    // quotation's own rule — read off the value revision's lines.
    const costed = rows
      .filter((r) => canSeeQuotationCost(me, r.ownerId))
      .map((r) => valueRevision(r.revisions))
      .filter((r): r is NonNullable<typeof r> => !!r);
    const items = costed.length
      ? await prisma.quotationItem.findMany({
          where: { revisionId: { in: costed.map((r) => r.id) } },
          select: { revisionId: true, amount: true, costAmount: true, providerUserId: true, providerSupplierId: true, isHeading: true },
        })
      : [];

    res.json({
      ...listResult(
        rows.map((r) => {
          const latest = r.revisions[0] ?? null;
          const valued = valueRevision(r.revisions);
          const booked = r._count.salesOrders > 0 || r.revisions.some((v) => v.jobs.length > 0);
          let margin: { amount: number; pct: number | null; costedLines: number; lineCount: number } | null = null;
          if (valued && canSeeQuotationCost(me, r.ownerId)) {
            const t = quotationTotals({
              lines: items.filter((i) => i.revisionId === valued.id),
              discountPct: valued.discountPct,
              vatRate: valued.vatRate,
              vatInclusive: valued.vatInclusive,
            });
            if (t.cost.costedLines > 0) {
              margin = {
                amount: t.cost.totalMargin,
                pct: t.cost.totalMarginPct,
                costedLines: t.cost.costedLines,
                lineCount: t.cost.lineCount,
              };
            }
          }
          return {
            id: r.id,
            number: r.number,
            subject: r.subject,
            outcome: r.outcome,
            lostKind: r.lostKind,
            stage: quotationStage(r.outcome, booked, stages),
            stageLabel: cancelledLabel(stages.find((st) => st.key === quotationStage(r.outcome, booked, stages))?.label ?? null, r.lostKind),
            probability: r.probability,
            expectedClosing: r.expectedClosing,
            currency: r.currency,
            customer: r.customer,
            contact: r.contact,
            owner: r.owner,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            value: quotationValue(r.revisions),
            // The id is what the list's PDF icon opens (2026-10-08): the value revision's paper, without opening the quote.
            valueRevision: valued ? { id: valued.id, revision: valued.revision, status: valued.status } : null,
            latest: latest
              ? { revision: latest.revision, status: latest.status, total: num(latest.total), updatedAt: latest.updatedAt }
              : null,
            salesOrderCount: r._count.salesOrders,
            salesOrders: r.salesOrders,
            margin,
            // What the bulk status change needs to plan a move the way the
            // PATCH will judge it (assertOutcomeChange); the PATCH still decides.
            canEdit: mayEditWith(me, movers, r),
            canMove: mayMoveQuotation(movers, r),
            hasApprovedRevision: r.revisions.some(standsApproved),
            hasJob: r.revisions.some((v) => v.jobs.length > 0),
          };
        }),
        total,
        q,
      ),
      summary,
    });
  }),
);

/**
 * The quotations list on paper — the list as filtered, through
 * `quotationListWhere`, the list's own query, so the paper never shows a
 * different set from the screen (the leads list's rule). Prints value, never
 * cost. Capped at 1,000 rows. Declared above `/:id`, or that route swallows it.
 */
quotationRoutes.get(
  '/pdf',
  requireAny('gops.quotations.view_all', 'gops.quotations.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const stages = await pipelineStages();
    const team = await teamOf(me.id);
    const { base, where } = quotationListWhere(me, q, stages, team?.id ?? null);
    const f = q.filters;
    const [rows, summary, currency, customer, owner] = await Promise.all([
      prisma.quotation.findMany({
        where,
        include: {
          customer: { select: { name: true } },
          owner: { select: { name: true } },
          revisions: { select: { revision: true, status: true, total: true, jobs: { select: { id: true }, take: 1 } } },
          _count: { select: { salesOrders: true } },
        },
        orderBy: quotationOrderBy(q),
        take: LIST_CAP,
      }),
      quotationListSummary(base, where, stages),
      companyCurrency(),
      recordNamed('customer', f.customerId),
      recordNamed('person', f.ownerId, 'owner'),
    ]);

    const stageLabel = (key: string) => stages.find((s) => s.key === key)?.label ?? key;
    // "12 quotations", or "first 1,000 of 1,234 quotations printed" when the
    // cap bit — then every filter `quotationListWhere` applied, by name.
    const reference = listReference(summary.count, rows.length, ['quotation', 'quotations'], [
      q.search ? `search "${q.search}"` : null,
      f.stage ? `stage ${stageLabel(f.stage)}` : null,
      f.outcome ? `outcome ${statusLabel(f.outcome)}` : null,
      customer,
      owner,
      rangeNamed('raised', f.createdFrom, f.createdTo),
      rangeNamed('closing', f.closingFrom, f.closingTo),
      f.revision ? REVISION_FILTER_WORDS[f.revision as (typeof REVISION_FILTERS)[number]] : null,
      f.salesOrder === 'yes' ? 'with a sales order' : f.salesOrder === 'no' ? 'without a sales order' : null,
      scopeNamed(q.scope, team, !me.isSuperAdmin && !me.permissions.has('gops.quotations.view_all')),
      f.ids ? 'the rows selected' : null,
    ]);

    // The screen's own heads, in its order (the Sales list pattern): Number ·
    // Quote / Project · Customer · Status (the stage) · Total · Author ·
    // Closing · Issue date. Eight columns: landscape, each sized from what it
    // holds (rule 6). Value, never cost. The money block is the Total
    // column's sum over every quotation the filter matched.
    const pdf = await renderDocument({
      title: 'Quotations',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Quote / Project', 'Customer', 'Status', `Total (${currency})`, 'Author', 'Closing', 'Issue date'],
          align: ['left', 'left', 'left', 'left', 'right', 'left', 'left', 'left'],
          rows: rows.map((r) => {
            const booked = r._count.salesOrders > 0 || r.revisions.some((v) => v.jobs.length > 0);
            return [
              r.number,
              r.subject,
              r.customer.name,
              stageLabel(quotationStage(r.outcome, booked, stages)),
              // A quotation in another currency says so beside its figure.
              `${r.currency !== currency ? `${r.currency} ` : ''}${formatAmount(quotationValue(r.revisions))}`,
              r.owner.name,
              r.expectedClosing ? formatShortDate(r.expectedClosing) : '',
              formatShortDate(r.createdAt),
            ];
          }),
        },
        { kind: 'totals', rows: [{ label: totalLabel('Total', summary.count, rows.length), value: formatMoney(summary.value, currency), bold: true }] },
      ],
    });

    await audit(
      {
        entityType: 'quotation',
        entityId: 'list',
        action: 'EXPORTED',
        summary: `Exported the quotations list as PDF (${rows.length} quotation(s))`,
      },
      req,
    );
    sendListPdf(res, pdf, 'quotations.pdf');
  }),
);

/**
 * Who types quotation or sales order LINES (2026-11-11): the two editors
 * share their line cells — the brand, product type and part number boxes,
 * the suggestions and the provider lookup — so a sales order writer with no
 * quotation right (the temporary order without a quotation) reaches them
 * too. What each offers is still narrowed to what the caller may read.
 */
const LINE_WRITERS = [
  'gops.quotations.create',
  'gops.quotations.edit_own',
  'gops.quotations.edit_all',
  'gops.sales_orders.create',
  'gops.sales_orders.edit_own',
  'gops.sales_orders.edit_all',
];

/**
 * The number the next quotation WOULD get, so the form can show it before
 * saving. Declared above `/:id` or that route swallows it. Read-only —
 * nothing is consumed; the same contract as `/customers/next-code`.
 *
 * The author's own digits: the seeded pattern is `{EMP}{YY}{MM}{SEQ}` counted
 * per employee per month, so two salespeople previewing at once see different
 * numbers, and an account with no employee record sees 000 and is told so.
 */
quotationRoutes.get(
  '/next-number',
  require_('gops.quotations.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    // `?ownerId=` previews another author's number — honoured only for the
    // same people POST / lets name another author, ignored for everyone else.
    const asked = typeof req.query.ownerId === 'string' ? req.query.ownerId.trim() : '';
    const ownerId = asked && mayAuthorForOthers(me) ? asked : me.id;
    const [preview, template, company, last] = await Promise.all([
      previewNext('quotation', { ownerId }, prisma, async (n) => (await numberTakenBy(n)) !== null),
      prisma.numberSequence.findFirst({ where: { documentType: 'quotation', periodKey: '' }, select: { pattern: true } }),
      prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true, currency: true } }),
      // "Your last quotation": what the suggestion continues from.
      prisma.quotation.findFirst({ where: { ownerId }, orderBy: { createdAt: 'desc' }, select: { number: true } }),
    ]);
    const [ownerTeam, teams] = await Promise.all([teamOf(ownerId), activeTeams()]);
    res.json({
      number: preview.number,
      lastNumber: last?.number ?? null,
      employeeNo: preview.employeeNo,
      linked: preview.linked,
      // The person on the register with no employee number yet, whose
      // quotation number the save will refuse until one is set (2026-10-18).
      missingNumber: preview.missingNumber,
      // Whether the pattern prints the author's digits at all — an unlinked
      // account only matters when it does.
      usesEmployeeDigits: (template?.pattern ?? '').includes('{EMP}'),
      // What the new revision will snapshot (the same fallbacks POST / uses),
      // so the editor's live tax line is the one the saved quotation stores.
      vatRate: company ? Number(company.vatRate) : 0.12,
      // A new quotation is in PHP unless the author picks another (2026-10-11).
      currency: DEFAULT_QUOTATION_CURRENCY,
      currencies: QUOTATION_CURRENCIES,
      // Pesos per unit, as Settings keep them (2026-10-17): the editor's default rate.
      exchangeRates: await exchangeRates(),
      // The team the quotation counts under (2026-10-12): the author's, unless picked.
      ownerTeamId: ownerTeam?.id ?? null,
      teams,
      taxOptions: quotationTaxOptions(company ? Number(company.vatRate) : 0.12),
    });
  }),
);

/**
 * Whether a quote number is free — the editor asks as the number is typed, so
 * a duplicate is said beside the box rather than after Save. The same check
 * POST and PATCH make. Declared above `/:id` or that route swallows it.
 */
quotationRoutes.get(
  '/number-available',
  requireAny('gops.quotations.create', 'gops.quotations.edit_own', 'gops.quotations.edit_all'),
  handler(async (req, res) => {
    const number = String(req.query.number ?? '').trim();
    const excludeId = typeof req.query.excludeId === 'string' ? req.query.excludeId : null;
    if (!QUOTE_NUMBER.test(number)) {
      res.json({ available: false, message: 'Letters, digits and - / _ . only — up to 40 characters' });
      return;
    }
    const taken = await numberTakenBy(number, excludeId);
    res.json({ available: !taken, message: taken ? `${number} is ${taken}` : null });
  }),
);

/**
 * What a box offers as it is typed: what was typed in it before.
 *
 * Brand and Product type (2026-10-08) — the values used before on lines the
 * caller may read, a product type under the brand typed first, plus for
 * Brand the partners' brands and the brands the product groups carry, in
 * alphabetical order. Every other box (2026-10-12, the owner's call: "in all
 * of the input, even description, allow memory suggestion of previous
 * input") — the quote name, delivery, payment terms, terms and conditions,
 * the comment, the reason a quotation was lost, a line's description and
 * unit — newest first; a description under the product typed on its line
 * (brand, product type, part number) first, then any. Values only, never a
 * figure or a cost, from quotations the caller may read; each text once,
 * case- and space-blind (`shared/memory.ts`). An unknown field is a 400.
 * Declared above `/:id`.
 */
export const QUOTATION_MEMORY_FIELDS = [
  'brand',
  'productType',
  'subject',
  'delivery',
  'paymentTerms',
  'terms',
  'notes',
  'lostReason',
  'description',
  'unit',
] as const;
type QuotationMemoryField = (typeof QUOTATION_MEMORY_FIELDS)[number];
const MEMORY_FIELD_WORDS: Record<QuotationMemoryField, string> = {
  brand: 'brand',
  productType: 'productType',
  subject: 'subject',
  delivery: 'delivery',
  paymentTerms: 'paymentTerms',
  terms: 'terms',
  notes: 'notes',
  lostReason: 'lostReason',
  description: 'description',
  unit: 'unit',
};

quotationRoutes.get(
  '/suggest/fields',
  requireAny(...LINE_WRITERS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const field = choice(String(req.query.field ?? '') || undefined, QUOTATION_MEMORY_FIELDS, 'Field', (f) => MEMORY_FIELD_WORDS[f]) ?? 'brand';
    const q = memoryTerm(req.query.q);
    const brand = memoryTerm(req.query.brand);
    const productType = memoryTerm(req.query.productType);
    const partNumber = memoryTerm(req.query.partNumber);
    const mine: Prisma.QuotationWhereInput = quotationsReadable(me) ?? {};
    const readable = { revision: { quotation: mine } };
    const like = (column: string) => (q ? { [column]: { contains: q, mode: 'insensitive' as const } } : {});

    if (field === 'brand' || field === 'productType') {
      const values: string[] = [];
      if (field === 'brand') {
        const [lines, partners, groups] = await Promise.all([
          prisma.quotationItem.findMany({
            where: { isHeading: false, brand: { not: null, ...(q ? { contains: q, mode: 'insensitive' } : {}) }, ...readable },
            distinct: ['brand'],
            select: { brand: true },
            orderBy: { brand: 'asc' },
            take: 50,
          }),
          prisma.supplier.findMany({
            where: {
              isPartner: true,
              isActive: true,
              ...(q ? { OR: [{ brand: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {}),
            },
            select: { brand: true, name: true },
            take: 50,
          }),
          prisma.quotationGroup.findMany({
            where: { isActive: true, brand: { not: null, ...(q ? { contains: q, mode: 'insensitive' } : {}) } },
            select: { brand: true },
            take: 50,
          }),
        ]);
        values.push(...lines.map((l) => l.brand!), ...partners.map((p) => p.brand ?? p.name), ...groups.map((g) => g.brand!));
      } else {
        const lines = await prisma.quotationItem.findMany({
          where: {
            isHeading: false,
            productType: { not: null, ...(q ? { contains: q, mode: 'insensitive' } : {}) },
            ...(brand ? { brand: { equals: brand, mode: 'insensitive' } } : {}),
            ...readable,
          },
          distinct: ['productType'],
          select: { productType: true },
          orderBy: { productType: 'asc' },
          take: 50,
        });
        values.push(...lines.map((l) => l.productType!));
      }
      const out = distinctTexts(values.map((v) => v.replace(/\s+/g, ' ')), '', 50);
      out.sort((a, b) => a.localeCompare(b));
      res.json(out);
      return;
    }

    if (field === 'description' || field === 'unit') {
      const column = field;
      const base: Prisma.QuotationItemWhereInput = { isHeading: false, [column]: { not: '' }, ...like(column), ...readable };
      // The product typed on the line, as narrowly as it was typed.
      const product: Prisma.QuotationItemWhereInput[] = [];
      if (field === 'description') {
        if (partNumber) product.push({ partNumber: { equals: partNumber, mode: 'insensitive' } });
        if (brand) product.push({ brand: { equals: brand, mode: 'insensitive' } });
        if (productType) product.push({ productType: { equals: productType, mode: 'insensitive' } });
      }
      const read = (where: Prisma.QuotationItemWhereInput) =>
        prisma.quotationItem.findMany({
          where,
          select: { description: true, unit: true },
          orderBy: { revision: { createdAt: 'desc' } },
          take: MEMORY_SCAN,
        });
      const [first, any] = await Promise.all([product.length ? read({ AND: [base, ...product] }) : Promise.resolve([]), read(base)]);
      res.json(distinctTexts([...first, ...any].map((r) => r[column]), q));
      return;
    }

    if (field === 'terms' || field === 'notes' || field === 'delivery' || field === 'paymentTerms') {
      const rows = await prisma.quotationRevision.findMany({
        where: { [field]: { not: null }, ...like(field), quotation: mine },
        select: { terms: true, notes: true, delivery: true, paymentTerms: true },
        orderBy: { createdAt: 'desc' },
        take: MEMORY_SCAN,
      });
      res.json(distinctTexts(rows.map((r) => r[field]), q));
      return;
    }

    // A quotation's own boxes: the quote name, why it was lost.
    const rows = await prisma.quotation.findMany({
      where: { ...(field === 'subject' ? {} : { [field]: { not: null } }), ...like(field), ...mine },
      select: { subject: true, lostReason: true },
      orderBy: { updatedAt: 'desc' },
      take: MEMORY_SCAN,
    });
    res.json(distinctTexts(rows.map((r) => r[field]), q));
  }),
);

/**
 * What was quoted before, as a product is typed: past lines (their latest
 * price, unit and description, and how often) and items from the item master.
 * Only from quotations the caller may read; a line's cost only where they may
 * see that quotation's cost; an item's standard cost only with a right that
 * shows cost. Declared above `/:id` or that route swallows it.
 */
quotationRoutes.get(
  '/suggest',
  requireAny(...LINE_WRITERS),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = String(req.query.q ?? '').trim().slice(0, 100);
    if (q.length < 2) {
      res.json([]);
      return;
    }
    const past = await prisma.quotationItem.findMany({
      where: {
        isHeading: false,
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { partNumber: { contains: q, mode: 'insensitive' } },
          { productType: { contains: q, mode: 'insensitive' } },
          { brand: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
        revision: { quotation: quotationsReadable(me) ?? {} },
      },
      select: {
        title: true,
        brand: true,
        productType: true,
        partNumber: true,
        description: true,
        unit: true,
        unitPrice: true,
        unitCost: true,
        revision: { select: { createdAt: true, quotation: { select: { number: true, ownerId: true } } } },
      },
      orderBy: { revision: { createdAt: 'desc' } },
      take: 400,
    });
    const byName = new Map<
      string,
      {
        title: string;
        brand: string | null;
        productType: string | null;
        partNumber: string | null;
        description: string;
        unit: string;
        unitPrice: number;
        unitCost?: number | null;
        source: 'history';
        uses: number;
        lastNumber: string;
      }
    >();
    for (const l of past) {
      const title = (l.title || l.description.split('\n')[0]).trim();
      if (!title) continue;
      const key = title.toUpperCase();
      const seen = byName.get(key);
      if (seen) {
        seen.uses++;
        continue;
      }
      const mayCost = canSeeQuotationCost(me, l.revision.quotation.ownerId);
      byName.set(key, {
        title,
        brand: l.brand,
        productType: l.productType,
        partNumber: l.partNumber,
        description: l.title ? l.description : '',
        unit: l.unit,
        unitPrice: num(l.unitPrice),
        ...(mayCost ? { unitCost: l.unitCost == null ? null : num(l.unitCost) } : {}),
        source: 'history',
        uses: 1,
        lastNumber: l.revision.quotation.number,
      });
    }
    const starts = (t: string) => t.toUpperCase().startsWith(q.toUpperCase());
    const history = [...byName.values()].sort((a, b) => Number(starts(b.title)) - Number(starts(a.title)) || b.uses - a.uses).slice(0, 10);

    const seeItemCost = can(me, 'gops.costing.view_all') || can(me, 'gchain.items.view_all');
    const items = await prisma.item.findMany({
      where: {
        isActive: true,
        OR: [{ name: { contains: q, mode: 'insensitive' } }, { code: { contains: q, mode: 'insensitive' } }, { partNumber: { contains: q, mode: 'insensitive' } }],
      },
      select: { id: true, code: true, name: true, partNumber: true, description: true, unit: true, listPrice: true, standardCost: seeItemCost },
      orderBy: { name: 'asc' },
      take: 6,
    });
    const named = new Set(history.map((h) => h.title.toUpperCase()));
    res.json([
      ...history,
      ...items
        .filter((i) => !named.has(i.name.toUpperCase()))
        .map((i) => ({
          title: i.name,
          brand: null,
          productType: i.name,
          partNumber: i.partNumber,
          description: i.description ?? '',
          unit: i.unit,
          unitPrice: i.listPrice == null ? null : num(i.listPrice),
          ...(seeItemCost ? { unitCost: i.standardCost == null ? null : num(i.standardCost) } : {}),
          source: 'item' as const,
          itemCode: i.code,
          uses: 0,
        })),
    ]);
  }),
);

/**
 * The lines a costing's scope of work would give a quotation — the editor's
 * preview before anything is saved. The same mapping `from-costing` writes
 * (`quotationLinesFromCostings`), so what the page shows is what is stored.
 * Prices only: a section's value is its share of the contract, not a cost.
 * Declared above `/:id` or that route swallows it.
 */
quotationRoutes.get(
  '/costing-lines',
  // The create form and the edit page both preview it.
  requireAny('gops.quotations.create', 'gops.quotations.edit_own', 'gops.quotations.edit_all'),
  handler(async (req, res) => {
    // One costing (`?costingId=`) or several, comma-separated, the first first (2026-10-19).
    const raw = typeof req.query.costingIds === 'string' ? req.query.costingIds : typeof req.query.costingId === 'string' ? req.query.costingId : '';
    const costingIds = cleanCostingIds(raw.split(','));
    if (!costingIds.length) throw badRequest('Say which costing — ?costingId=');
    // `?installation=a,b` — the costings that count for their installation only.
    const only = cleanCostingIds((typeof req.query.installation === 'string' ? req.query.installation : '').split(','));
    const costings = await costingsForQuote(costingIds, prisma, Object.fromEntries(only.map((id) => [id, 'INSTALLATION'])));
    if (costings.length !== costingIds.length) throw notFound(costingIds.length === 1 ? 'Costing not found' : 'One of the costings was not found');
    const lines = quotationLinesFromCostings(costings);
    res.json(
      lines.map((l) => ({
        isHeading: l.isHeading,
        title: l.title,
        description: l.description,
        quantity: num(l.quantity),
        unit: l.unit,
        unitPrice: num(l.unitPrice),
        amount: num(l.amount),
        sortOrder: l.sortOrder,
      })),
    );
  }),
);

/**
 * Who can carry a line's cost: suppliers (outsourced) or our own people
 * (in-house). Names only.
 *
 * Its own route rather than `/suppliers/lookup`, because that one is gated by
 * `gchain.suppliers.view_all`, which the sales role does not hold — naming who
 * supplies a line is not the same right as browsing the supplier master. The
 * same reasoning as overtime's `/overtime/chargeable`. Declared above `/:id`
 * or that route swallows it.
 */
quotationRoutes.get(
  '/providers',
  requireAny(...LINE_WRITERS),
  handler(async (req, res) => {
    const kind = String(req.query.kind ?? 'supplier');
    const term = String(req.query.q ?? '').trim();
    if (kind === 'user') {
      res.json(
        await prisma.user.findMany({
          where: {
            isActive: true,
            ...(term
              ? {
                  OR: [
                    { name: { contains: term, mode: 'insensitive' } },
                    { position: { contains: term, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          select: { id: true, name: true, position: true },
          orderBy: { name: 'asc' },
          take: 50,
        }),
      );
      return;
    }
    res.json(
      await prisma.supplier.findMany({
        where: {
          isActive: true,
          ...(term
            ? {
                OR: [
                  { name: { contains: term, mode: 'insensitive' } },
                  { code: { contains: term, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        select: { id: true, code: true, name: true },
        orderBy: { name: 'asc' },
        take: 50,
      }),
    );
  }),
);

quotationRoutes.get(
  '/:id',
  requireAnyOrDecider('gops.quotations.view_all', 'gops.quotations.view_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const quotation = await printableQuotation(me, req.params.id, res.locals.deciderOnly === true);

    const showCost = canSeeQuotationCost(me, quotation.ownerId);
    const { customer, ...rest } = quotation;
    const customerRest = customer;

    // SCORO's status block: the previous status, who moved it and when, and
    // how long it sat in each — read off the audit rows every move writes.
    const statusHistory = outcomeChanges(
      await prisma.auditLog.findMany({
        where: { entityType: 'quotation', entityId: quotation.id },
        select: { summary: true, before: true, after: true, at: true, actorId: true, actorName: true },
      }),
    );
    const { stages, closedInDays } = outcomeStages(
      quotation.createdAt,
      quotation.outcome,
      statusHistory,
      quotation.decidedAt,
      new Date(),
    );
    // The editor's Tax dropdown (see checkVatRate).
    const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
    const companyRate = company ? Number(company.vatRate) : 0.12;
    // The routes a submitter may opt into for the draft, at its total — e.g.
    // "Add the CEO as approver" once it is over ₱1,000,000.
    // A draft as imported from SCORO and unchanged since needs no approval
    // until a change is saved, so no route is offered for it.
    const draft = quotation.revisions.find((r) => r.status === 'DRAFT' && !r.importedUnchanged);
    const options = draft ? await approvalOptions('quotation', Number(draft.total)) : [];
    // Where "Submit for approval" goes from here, and who decides each step —
    // the standard route and each option's — named before anybody presses it.
    // The caller is the requester the submit would record; names only.
    const approvalRoutes = draft
      ? {
          standard: await routeBrief('quotation', Number(draft.total), me.id),
          options: await Promise.all(
            options.map(async (o) => ({ id: o.id, route: await routeBrief('quotation', Number(draft.total), me.id, o.id) })),
          ),
        }
      : null;

    // The pipeline stage the quotation stands in — the board's band and the
    // list's tab, worked out the same way (2026-10-08: the page prints the
    // STAGE as its status, so a drag on the board and the page agree) — and
    // the stages a quotation can stand in with the fine outcomes each
    // gathers, as Admin › Pipeline Stages names them, so the status menu can
    // offer stages without a pipeline right.
    const pipeline = await pipelineStages();
    const booked = (await prisma.salesOrder.count({ where: { quotationId: quotation.id } })) > 0 || quotation.revisions.some((r) => r.jobs.length > 0);
    const stageKey = quotationStage(quotation.outcome, booked, pipeline);

    res.json({
      ...rest,
      statusHistory,
      stages,
      closedInDays,
      stage: stageKey,
      stageLabel: cancelledLabel(pipeline.find((s) => s.key === stageKey)?.label ?? null, quotation.lostKind),
      // Bought ahead for it (2026-11-10): what was spent, never charged until
      // a sales order or a project takes it — and, lost, what must be re-allocated.
      buying: {
        spend: await quotationSpend(quotation.id),
        canRequest: can(me, 'gchain.purchase_requests.create') && ['OPEN', 'SUBMITTED', 'NEGOTIATION', 'WON'].includes(quotation.outcome),
        // An order with no request may be bought ahead for it too (2026-11-11).
        canOrder: can(me, 'gchain.purchase_orders.create') && ['OPEN', 'SUBMITTED', 'NEGOTIATION', 'WON'].includes(quotation.outcome),
        toReallocate: quotation.outcome === 'LOST' ? await costsToReallocate(quotation.id) : null,
        canReallocate: quotation.outcome === 'LOST' && ((await mayEditQuotation(me, quotation)) || can(me, 'gfin.budget_requests.view_all')),
      },
      quotationStages: quotationStages(pipeline).map((st) => ({
        key: st.key,
        label: st.label,
        color: st.color,
        outcomes: QUOTATION_OUTCOME_KEYS.filter((o) => quotationStage(o, false, pipeline) === st.key),
      })),
      companyVatRate: companyRate,
      taxOptions: quotationTaxOptions(companyRate),
      currencies: QUOTATION_CURRENCIES,
      exchangeRate: quotation.exchangeRate == null ? null : Number(quotation.exchangeRate),
      exchangeRates: await exchangeRates(),
      approvalOptions: options,
      approvalRoutes,
      // The customer's own address — what the quotation prints unless a site is chosen (2026-10-11).
      customer: { ...customerRest, address: documentAddress(customerRest) || null },
      revisions: quotation.revisions.map((r) =>
        presentRevision(r as unknown as Record<string, unknown>, showCost),
      ),
      canEdit: await mayEditQuotation(me, quotation),
      // Who may move its status (shared/quotationMovers.ts) — the same people.
      canMove: mayMoveQuotation(await moverScope(me), quotation),
      // Raised in the author's name by somebody else: theirs to acknowledge first.
      authorAck: quotation.authorAckPending || quotation.authorAckAt
        ? {
            pending: quotation.authorAckPending,
            at: quotation.authorAckAt,
            by: quotation.createdById ? ((await prisma.user.findUnique({ where: { id: quotation.createdById }, select: { name: true } }))?.name ?? null) : null,
            canAcknowledge: quotation.authorAckPending && quotation.ownerId === me.id,
          }
        : null,
      // Tells the screen whether to draw the cost columns — the keys are
      // already absent when it is false; this only saves it guessing.
      canSeeCost: showCost,
    });
  }),
);

/**
 * A SCORO line: group, title and description; quantity, unit and price; and,
 * internally, what it costs and who carries that cost. Amount and cost amount
 * are computed here and never accepted from the client.
 */
const itemFields = {
  group: z.string().trim().max(120).optional().nullable(),
  /** A subheading: its title is the heading; it carries no quantity, price or cost. */
  isHeading: z.boolean().optional(),
  title: z.string().trim().max(300).optional().nullable(),
  // The product's three boxes (2026-10-08); `title` is their sentence, or the title typed before them.
  brand: z.string().trim().max(120).optional().nullable(),
  productType: z.string().trim().max(160).optional().nullable(),
  partNumber: z.string().trim().max(80).optional().nullable(),
  description: z.string().optional().nullable(),
  quantity: z.number().min(0),
  unit: z.string().trim().min(1).default('lot'),
  unitPrice: z.number().min(0),
  unitCost: z.number().min(0).optional().nullable(),
  providerSupplierId: z.string().optional().nullable(),
  providerUserId: z.string().optional().nullable(),
  costNote: z.string().optional().nullable(),
  sortOrder: z.number().int().optional(),
};
const itemSchema = z.object(itemFields);

/**
 * Checks the parts of a line that span fields: it says what it is, and one
 * provider at most. A provider named must exist — a bad id would otherwise
 * surface as a foreign-key 500.
 *
 * `tx` so a whole-quotation save checks its lines inside the transaction that
 * writes them; `where` ("Line 3: ") so a refusal among twenty lines says which.
 */
async function checkLine(
  line: {
    isHeading?: boolean | null;
    group?: string | null;
    title?: string | null;
    brand?: string | null;
    productType?: string | null;
    partNumber?: string | null;
    description?: string | null;
    providerSupplierId?: string | null;
    providerUserId?: string | null;
  },
  tx: Prisma.TransactionClient = prisma,
  where = '',
) {
  if (line.isHeading) {
    if (!(line.title ?? '').trim()) throw badRequest(`${where}Give the subheading its text`);
    return;
  }
  if (!(line.title ?? '').trim() && !productTitle(line) && !(line.description ?? '').trim()) {
    throw badRequest(`${where}Give the line a brand, product type or part number, or a description`);
  }
  // The owner's call (2026-10-08, held at save since 2026-10-11): no
  // quotation is saved with a priced line that names no product group.
  if (!(line.group ?? '').trim()) throw badRequest(`${where}Choose a product group`);
  if (line.providerSupplierId && line.providerUserId) {
    throw badRequest(`${where}A line’s cost is carried by a supplier OR by one of our people, not both`);
  }
  if (line.providerSupplierId) {
    const found = await tx.supplier.findUnique({ where: { id: line.providerSupplierId }, select: { id: true } });
    if (!found) throw badRequest(`${where}That supplier does not exist`);
  }
  if (line.providerUserId) {
    const found = await tx.user.findUnique({ where: { id: line.providerUserId }, select: { id: true } });
    if (!found) throw badRequest(`${where}That person does not exist`);
  }
}

/**
 * A line as stored: amount and cost amount computed here from quantity and
 * the two unit figures (never accepted from the client), and the order given.
 * The whole-quotation create, the replace-all PUT and the SCORO quotes import
 * (2026-10-11) all write through this, so a line cannot be stored three
 * slightly different ways.
 */
export type QuotationLineInput = z.infer<typeof itemSchema>;
export function lineData(line: QuotationLineInput, sortOrder: number) {
  // A subheading is words only: nothing to sell, nothing to cost.
  if (line.isHeading) {
    return {
      group: null,
      isHeading: true,
      title: (line.title ?? '').trim(),
      brand: null,
      productType: null,
      partNumber: null,
      description: '',
      quantity: d(0),
      unit: line.unit || 'lot',
      unitPrice: d(0),
      amount: d(0),
      sortOrder,
      unitCost: null,
      costAmount: null,
      providerSupplierId: null,
      providerUserId: null,
      costNote: null,
    };
  }
  const hasCost = line.unitCost !== undefined && line.unitCost !== null;
  return {
    isHeading: false,
    group: line.group || null,
    // The three product boxes in capitals (2026-10-11), and the title is their sentence.
    ...capsParts(line),
    title: productTitle(capsParts(line)) ?? (line.title || null),
    description: line.description ?? '',
    quantity: d(line.quantity),
    unit: line.unit,
    unitPrice: d(line.unitPrice),
    amount: lineAmount(line.quantity, line.unitPrice),
    sortOrder,
    unitCost: hasCost ? d(line.unitCost!) : null,
    costAmount: hasCost ? lineAmount(line.quantity, line.unitCost!) : null,
    providerSupplierId: line.providerSupplierId || null,
    providerUserId: line.providerUserId || null,
    costNote: line.costNote || null,
  };
}

/** The most lines one save may carry — a quotation, not a bill of materials. */
const MAX_LINES = 500;

/**
 * Whether this caller may raise or preview a quotation under somebody else's
 * name (and so under their `{EMP}` digits). The same right as editing every
 * quotation — a sales manager entering one for a salesperson on site.
 */
const mayAuthorForOthers = (me: ResolvedUser) => can(me, 'gops.quotations.edit_all');

const quotationSchema = z.object({
  // Optional because a quotation raised FROM a lead takes the lead's customer.
  // A quotation with neither is refused below, with a message that says what
  // to do about it.
  customerId: z.string().optional().nullable(),
  contactId: z.string().optional().nullable(),
  siteId: z.string().optional().nullable(),
  leadId: z.string().optional().nullable(),
  // In capitals, as the owner asked (2026-10-11).
  subject: z.string().trim().min(2, 'Give the quotation a subject').transform(upperText),
  /** Typed by hand. Omitted, the next free number in the author's series is issued. */
  number: z.string().trim().min(1).max(40).optional(),
  /** No longer asked for on the page; a quotation takes its lead's, else 50. */
  probability: z.number().int().min(0).max(100).optional(),
  costingId: z.string().optional().nullable(),
  /** Several costings, the first first (2026-10-19); wins over `costingId`. */
  costingIds: z.array(z.string()).max(10, 'A quotation takes at most ten costings').optional().nullable(),
  /** What each costing contributes (2026-11-14): `{ <costingId>: 'WHOLE' | 'INSTALLATION' }`. */
  costingScopes: z.record(z.string()).optional().nullable(),
  terms: z.string().optional().nullable(),
  validityDays: z.number().int().min(1).optional(),
  expectedClosing: z.string().optional().nullable(),
  /** PHP unless another is picked (2026-10-11); one of QUOTATION_CURRENCIES. */
  currency: z.enum(QUOTATION_CURRENCY_CODES, { message: 'Choose a currency from the list' }).optional(),
  /** Pesos per unit of `currency` (2026-10-17); Settings' rate when left out. Ignored for PHP. */
  exchangeRate: z.number().positive('The exchange rate must be above zero').max(1_000_000).optional().nullable(),
  // SCORO's header fields. Payment terms default to the customer's own.
  prNumber: z.string().trim().max(120).optional().nullable(),
  delivery: z.string().trim().max(500).optional().nullable(),
  paymentTerms: z.string().trim().max(500).optional().nullable(),
  /**
   * The team it counts under (2026-10-12, the owner's call: "allow sales to
   * pick the team on the quotation itself, but make it default by their
   * team"). Omitted on create, the author's team; null on a PATCH, back to
   * following the author's.
   */
  teamId: z.string().optional().nullable(),
});

/** The active teams, in the master's order — what the editor's Team select offers. */
async function activeTeams() {
  return prisma.industry.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    select: { id: true, code: true, name: true },
  });
}

/** A team picked on a quotation: an active one, or a 400 naming the field. */
async function pickedTeam(teamId: string | null | undefined, keep?: string | null): Promise<string | null> {
  if (!teamId) return null;
  if (teamId === keep) return teamId;
  const team = await prisma.industry.findFirst({ where: { id: teamId, isActive: true }, select: { id: true } });
  if (!team) throw badRequest('teamId: that team was not found or is switched off');
  return team.id;
}

/**
 * What the full-page editor sends on "Save": the header, the SCORO revision
 * fields and — optionally — every line. Without `lines` and `ownerId` this is
 * exactly the old create, so the older callers are unaffected.
 */
const createQuotationSchema = quotationSchema.extend({
  notes: z.string().optional().nullable(),
  discountPct: z.number().min(0, 'A discount cannot be negative').max(100, 'A discount cannot exceed 100%').optional(),
  vatInclusive: z.boolean().optional(),
  /** SCORO's Tax dropdown — see `checkVatRate`. Defaults to the company's rate. */
  vatRate: z.number().min(0).max(1).optional(),
  /** A Tax option sharing its rate with another ("0% DR sale only") — `taxChoice`. */
  taxKind: z.enum(TAX_KIND_KEYS).optional().nullable(),
  hideTotal: z.boolean().optional(),
  /** The author. Honoured only for edit_all (see `mayAuthorForOthers`). */
  ownerId: z.string().optional().nullable(),
  lines: z.array(itemSchema).max(MAX_LINES, `A quotation takes at most ${MAX_LINES} lines`).optional(),
});

quotationRoutes.post(
  '/',
  require_('gops.quotations.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(createQuotationSchema, req.body);
    const company = await prisma.company.findUnique({ where: { id: 'company' } });
    // One costing or several (2026-10-19), checked before a number is issued.
    const createCostings = costingIdsOf(body) ?? [];
    const createScopes = costingScopesOf(body) ?? {};
    await assertCostingsExist(createCostings);

    /*
      The author. Their employee digits go into the number, and "only the
      author can edit the quotation" makes them its owner — so naming somebody
      else is refused outright for anyone without edit_all, rather than quietly
      filed under the caller while the form said otherwise. The person named
      must be able to author quotations themselves.
    */
    let ownerId = me.id;
    let ownerName = me.name;
    if (body.ownerId && body.ownerId !== me.id) {
      if (!mayAuthorForOthers(me)) {
        throw forbidden('Only someone who may edit every quotation can raise one in another person’s name');
      }
      const owner = await resolveUser(body.ownerId);
      if (!owner || !can(owner, 'gops.quotations.create')) {
        throw badRequest('That person cannot author quotations — they do not hold gops.quotations.create');
      }
      ownerId = owner.id;
      ownerName = owner.name;
    }

    const lead = body.leadId
      ? await prisma.lead.findUnique({
          where: { id: body.leadId },
          select: { id: true, customerId: true, siteId: true, expectedClosing: true, probability: true },
        })
      : null;
    if (body.leadId && !lead) throw notFound('Lead not found');

    // "Nothing is retyped": the customer, site and expected close come off the
    // lead unless the form said otherwise.
    const customerId = body.customerId || lead?.customerId || null;
    if (!customerId) {
      throw badRequest(
        lead
          ? 'Link the lead to a customer first — open the lead, Modify, and pick or add the company'
          : 'Choose a customer',
      );
    }
    // The lead's site only makes sense for the lead's customer.
    const siteId = body.siteId || (lead && customerId === lead.customerId ? lead.siteId : null) || null;
    const expectedClosing =
      body.expectedClosing !== undefined && body.expectedClosing !== null
        ? asDate(body.expectedClosing)
        : (lead?.expectedClosing ?? null);
    const customerTerms = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { paymentTerms: true },
    });
    const lines = body.lines ?? [];
    // The team: the one picked, else the author's own — stored, so the
    // quotation keeps the team it was raised under.
    const teamId = body.teamId ? await pickedTeam(body.teamId) : ((await teamOf(ownerId))?.id ?? null);
    // Before the transaction, so a refused rate or number burns no number.
    const tax = taxChoice(body);
    await checkVatRate(tax.vatRate);
    if (body.number) await checkQuoteNumber(body.number);

    /*
      One transaction: the number, the quotation, its lines and their totals,
      and the lead's move. A line refused half-way rolls back everything —
      including the number, which is why nextNumber is handed `tx`.
    */
    const { quotation, counterMove } = await prisma.$transaction(async (tx) => {
      // A number typed on the page is used as it is (checked again here, in the
      // transaction, against a race); otherwise the next free one in the
      // author's series — their employee digits, {EMP}{YY}{MM}{SEQ}.
      if (body.number) await checkQuoteNumber(body.number, null, tx);
      const number = body.number || (await nextFreeQuoteNumber(tx, ownerId));
      const created = await tx.quotation.create({
        data: {
          number,
          customerId,
          contactId: body.contactId || null,
          siteId,
          leadId: body.leadId || null,
          ownerId,
          // In somebody else's name: theirs to acknowledge before it goes anywhere.
          createdById: me.id,
          authorAckPending: ownerId !== me.id,
          subject: body.subject,
          // The page no longer asks: the lead's own read, else even odds. The
          // weighted pipeline multiplies by it.
          probability: body.probability ?? (lead?.probability ? lead.probability : 50),
          expectedClosing,
          currency: body.currency ?? DEFAULT_QUOTATION_CURRENCY,
          exchangeRate: storedRate(body.currency ?? DEFAULT_QUOTATION_CURRENCY, body.exchangeRate, await exchangeRates(tx)),
          teamId,
          revisions: {
            create: [
              {
                revision: 0,
                status: 'DRAFT',
                costingId: createCostings[0] ?? null,
                costingScope: (createCostings[0] && createScopes[createCostings[0]]) || 'WHOLE',
                ...(createCostings.length > 1
                  ? { otherCostings: { create: createCostings.slice(1).map((costingId, i) => ({ costingId, sortOrder: i, scope: createScopes[costingId] ?? 'WHOLE' })) } }
                  : {}),
                validityDays: body.validityDays ?? 30,
                terms: body.terms || null,
                notes: body.notes || null,
                vatRate: tax.vatRate !== undefined ? d(tax.vatRate) : (company?.vatRate ?? d(0.12)),
                taxKind: tax.taxKind ?? null,
                vatInclusive: body.vatInclusive ?? false,
                hideTotal: body.hideTotal ?? false,
                discountPct: d(body.discountPct ?? 0),
                prNumber: body.prNumber || null,
                delivery: body.delivery || null,
                paymentTerms: body.paymentTerms || customerTerms?.paymentTerms || null,
              },
            ],
          },
        },
        include: { revisions: true },
      });
      // A typed number moves its series (2026-10-10, the owner's call:
      // "remember the manual edit, start there from the last edit"): the next
      // automatic number is the typed one plus one. After the uniqueness
      // check and the row itself (its unique index has the last word on a
      // race), inside the transaction, so a refused number leaves the counter
      // where it was; a number outside the pattern's shape moves nothing.
      const counterMove: CounterMove | null = body.number ? await setCounter('quotation', number, tx, { mode: 'set' }) : null;

      if (lines.length) {
        const revisionId = created.revisions[0].id;
        for (const [i, line] of lines.entries()) await checkLine(line, tx, `Line ${i + 1}: `);
        await tx.quotationItem.createMany({
          data: lines.map((line, i) => ({ revisionId, ...lineData(line, i) })),
        });
        await rememberGroups(tx, lines.map((l) => l.group));
        await recalcRevision(revisionId, tx);
      }

      // Creating a quotation from a lead moves the lead on — "Button will
      // direct to quotation and have a status as quotation created".
      if (body.leadId) {
        await tx.lead.update({
          where: { id: body.leadId },
          data: { status: 'QUOTATION_CREATED' },
        });
      }
      // Re-read so the answer carries the totals the lines just produced.
      const quotation = lines.length
        ? await tx.quotation.findUniqueOrThrow({ where: { id: created.id }, include: { revisions: true } })
        : created;
      return { quotation, counterMove };
    });

    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'CREATED',
        summary:
          `Created quotation ${quotation.number} — ${quotation.subject}` +
          (body.number ? ` (number typed by hand${counterMove ? ', the series continues from it' : ''})` : '') +
          (lines.length ? ` (${lines.length} line${lines.length === 1 ? '' : 's'})` : '') +
          (ownerId !== me.id ? `, authored for ${ownerName}` : ''),
        // Where the series stood and where the typed number put it.
        ...(counterMove ? { after: { counter: counterMove } } : {}),
      },
      req,
    );
    if (ownerId !== me.id) {
      await notify({
        userId: ownerId,
        type: 'system',
        title: `${me.name} raised quotation ${quotation.number} in your name`,
        body: `${quotation.subject} — open it and acknowledge it; it cannot be sent for approval or to the customer until you do.`,
        link: `/g-ops/quotations/${quotation.id}`,
      });
    }
    // What the lead and the costings carry comes along (2026-11-14, the
    // owner's call) — supplier quotes, site photos, the customer's enquiry —
    // as copies of the quotation's own. Never printed with it: the paper is
    // the customer's, and those files show what the supplies really cost.
    try {
      if (body.leadId) {
        const from = await prisma.lead.findUnique({ where: { id: body.leadId }, select: { number: true } });
        if (from) await copyAttachments({ entityType: 'lead', entityId: body.leadId }, { entityType: 'quotation', entityId: quotation.id }, `From lead ${from.number}`, me.id);
      }
      for (const cid of costingIdsOf(body) ?? []) {
        const from = await prisma.costing.findUnique({ where: { id: cid }, select: { number: true } });
        if (from) await copyAttachments({ entityType: 'costing', entityId: cid }, { entityType: 'quotation', entityId: quotation.id }, `From costing ${from.number}`, me.id);
      }
    } catch (err) {
      console.error('[quotations] lead and costing files not copied', err);
    }
    res.status(201).json(quotation);
  }),
);

/** A quotation raised in somebody else's name goes nowhere until they acknowledge it (2026-11-14). */
async function refuseUnacknowledged(q: { authorAckPending: boolean; ownerId: string; number: string }) {
  if (!q.authorAckPending) return;
  const owner = await prisma.user.findUnique({ where: { id: q.ownerId }, select: { name: true } });
  throw badRequest(`${owner?.name ?? 'Its author'} has not acknowledged ${q.number} yet — it was raised in their name, so they acknowledge it first`);
}

/**
 * The author acknowledges a quotation somebody else raised in their name —
 * theirs alone, once.
 */
quotationRoutes.post(
  '/:id/acknowledge',
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = await prisma.quotation.findUnique({ where: { id: req.params.id }, select: { id: true, number: true, subject: true, ownerId: true, createdById: true, authorAckPending: true } });
    if (!q) throw notFound('Quotation not found');
    if (q.ownerId !== me.id) throw forbidden('Only the author it was raised for acknowledges it');
    const claimed = await prisma.quotation.updateMany({ where: { id: q.id, authorAckPending: true }, data: { authorAckPending: false, authorAckAt: new Date() } });
    if (!claimed.count) throw badRequest(`${q.number} is already acknowledged`);
    await audit({ entityType: 'quotation', entityId: q.id, action: 'UPDATED', summary: `${me.name} acknowledged quotation ${q.number}, raised in their name` }, req);
    if (q.createdById && q.createdById !== me.id) {
      await notify({
        userId: q.createdById,
        type: 'system',
        title: `${me.name} acknowledged quotation ${q.number}`,
        body: q.subject,
        link: `/g-ops/quotations/${q.id}`,
      });
    }
    res.json({ ok: true });
  }),
);

/** Loads a quotation and its editable revision, refusing otherwise. */
async function revisionForEdit(req: Parameters<typeof currentUser>[0], quotationId: string, revisionId: string) {
  const me = currentUser(req);
  const quotation = await prisma.quotation.findUnique({ where: { id: quotationId } });
  if (!quotation) throw notFound('Quotation not found');
  if (!(await mayEditQuotation(me, quotation))) {
    throw forbidden(EDITOR_REFUSAL);
  }

  const revision = await prisma.quotationRevision.findFirst({
    where: { id: revisionId, quotationId },
  });
  if (!revision) throw notFound('Revision not found');

  // An approved or superseded revision is a commercial record. Changing it
  // would rewrite what was actually sent to the customer, which is exactly what
  // revision control exists to prevent — raise a new revision instead.
  if (revision.status !== 'DRAFT') {
    throw badRequest(
      `Revision ${revision.revision} is ${revision.status.toLowerCase().replace('_', ' ')} and cannot be changed. Create a new revision.`,
    );
  }
  return { quotation, revision };
}

/** A lost record the customer cancelled reads "Cancelled" wherever its stage is named (2026-10-13). */
export function cancelledLabel(label: string | null, lostKind: string | null | undefined): string | null {
  return lostKind === 'CANCELLED' ? 'Cancelled' : label;
}

quotationRoutes.patch(
  '/:id',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(quotationSchema.partial().extend({
      outcome: z.enum(['OPEN', 'SUBMITTED', 'NEGOTIATION', 'WON', 'LOST', 'ON_HOLD']).optional(),
      lostReason: z.string().optional().nullable(),
      /** Lost, or cancelled by the customer (2026-10-13) — only with LOST. */
      lostKind: z.enum(['LOST', 'CANCELLED']).optional(),
    }), req.body);

    const before = await prisma.quotation.findUnique({
      where: { id: req.params.id },
      include: {
        revisions: {
          select: { status: true, importedUnchanged: true, jobs: { select: { id: true, number: true }, take: 1 } },
        },
        salesOrders: { where: { status: { not: 'CANCELLED' } }, select: { number: true }, take: 1 },
      },
    });
    if (!before) throw notFound('Quotation not found');
    // The STATUS has its own rule (2026-11-14): its owner, their Team Leader
    // or Sales Manager, the CEO or a super admin. Everything else on the
    // quotation is still its editor's. A mover who is not its editor may send
    // the move and what goes with it, nothing more.
    const moving = body.outcome !== undefined && body.outcome !== before.outcome;
    const MOVE_KEYS = ['outcome', 'lostReason', 'lostKind', 'probability'];
    const mayMove = mayMoveQuotation(await moverScope(me), before);
    if (moving && !mayMove) throw forbidden(MOVER_REFUSAL);
    if (!(await mayEditQuotation(me, before))) {
      const others = Object.keys(body).filter((k) => !MOVE_KEYS.includes(k) && (body as Record<string, unknown>)[k] !== undefined);
      if (!moving || !mayMove || others.length) throw forbidden(EDITOR_REFUSAL);
    }

    // One set of move rules for the detail page and the board (shared/pipeline).
    if (body.outcome !== undefined && body.outcome !== before.outcome) {
      if (body.outcome !== 'LOST' && body.outcome !== 'ON_HOLD') await refuseUnacknowledged(before);
      const job = before.revisions.flatMap((r) => r.jobs)[0] ?? null;
      assertOutcomeChange(before.outcome, body.outcome, {
        lostReason: body.lostReason !== undefined ? body.lostReason : before.lostReason,
        hasApprovedRevision: before.revisions.some(standsApproved),
        hasJob: job !== null,
        jobNumber: job?.number ?? null,
      });
    }

    const lostKind = lostKindAfter(before.outcome, body.outcome, body.lostKind);

    const renumber = body.number !== undefined && body.number !== before.number;
    if (renumber) await checkQuoteNumber(body.number!, before.id);

    const data: Prisma.QuotationUpdateInput = {};
    if (renumber) data.number = body.number;
    if (body.subject !== undefined) data.subject = body.subject;
    if (body.probability !== undefined) data.probability = body.probability;
    if (body.lostReason !== undefined) data.lostReason = body.lostReason || null;
    if (body.expectedClosing !== undefined) data.expectedClosing = asDate(body.expectedClosing);
    if (body.currency !== undefined && body.currency !== before.currency) {
      // A figure somebody approved, or an order booked, was approved or
      // booked in the currency it stood in; changing it would restate both.
      if (before.revisions.some((r) => r.status === 'APPROVED' || r.status === 'PENDING_APPROVAL')) {
        throw badRequest('The currency cannot change once a revision is approved or awaiting approval — raise a new quotation instead');
      }
      if (before.salesOrders.length) {
        throw badRequest(`The currency cannot change — sales order ${before.salesOrders[0].number} was booked in ${before.currency}`);
      }
      data.currency = body.currency;
    }
    // The rate is the quotation's own: changed with its currency (Settings'
    // rate unless one is typed), or on its own — a summary's conversion, never
    // a figure on the quotation, so it moves at any stage.
    const nextCurrency = (data.currency as string | undefined) ?? before.currency;
    if (data.currency !== undefined || body.exchangeRate !== undefined) {
      const typed = body.exchangeRate ?? (data.currency !== undefined ? null : Number(before.exchangeRate ?? 0) || null);
      data.exchangeRate = storedRate(nextCurrency, typed, await exchangeRates());
    }
    if (body.contactId !== undefined) {
      data.contact = body.contactId ? { connect: { id: body.contactId } } : { disconnect: true };
    }
    if (body.siteId !== undefined) {
      data.site = body.siteId ? { connect: { id: body.siteId } } : { disconnect: true };
    }
    // The team is a category, not a figure: it moves at any stage.
    if (body.teamId !== undefined && (body.teamId || null) !== before.teamId) {
      const teamId = await pickedTeam(body.teamId, before.teamId);
      data.team = teamId ? { connect: { id: teamId } } : { disconnect: true };
    }
    if (lostKind !== undefined) data.lostKind = lostKind;
    if (body.outcome !== undefined) {
      data.outcome = body.outcome;
      if (body.outcome === 'SUBMITTED') data.submittedAt = new Date();
      if (body.outcome === 'WON' || body.outcome === 'LOST') data.decidedAt = new Date();
      // SCORO's ladder: the stage sets the odds unless this request typed them.
      if (body.outcome !== before.outcome && body.probability === undefined) {
        data.probability = probabilityAfterMove(before.outcome, body.outcome, before.probability, await pipelineStages());
      }
    }

    // A renumbering moves the series too (2026-10-10, the owner's call), in
    // one transaction with the uniqueness re-check and the update: a number
    // taken a moment ago rolls the counter back with the refusal.
    const { quotation, counterMove } = await prisma.$transaction(async (tx) => {
      if (renumber) await checkQuoteNumber(body.number!, before.id, tx);
      const updated = await tx.quotation.update({ where: { id: req.params.id }, data });
      const counterMove: CounterMove | null = renumber ? await setCounter('quotation', updated.number, tx, { mode: 'set' }) : null;
      return { quotation: updated, counterMove };
    });

    // The lead follows the quotation's outcome, so the pipeline stays honest
    // without anyone maintaining two statuses.
    if (body.outcome && before.leadId) {
      const leadStatus =
        body.outcome === 'WON'
          ? 'WON'
          : body.outcome === 'LOST'
            ? 'LOST'
            : body.outcome === 'SUBMITTED'
              ? 'QUOTATION_SUBMITTED'
              : body.outcome === 'NEGOTIATION'
                ? 'NEGOTIATION'
                : body.outcome === 'ON_HOLD'
                  ? 'ON_HOLD'
                  : body.outcome === 'OPEN'
                    ? 'QUOTATION_CREATED' // pulled back to a draft
                    : null;
      if (leadStatus) {
        const lead = await prisma.lead.findUnique({ where: { id: before.leadId }, select: { status: true, probability: true } });
        await prisma.lead.update({
          where: { id: before.leadId },
          data: {
            status: leadStatus,
            // The lead follows the stage's odds too, so the funnel stays coherent.
            ...(lead ? { probability: probabilityAfterMove(lead.status, leadStatus, lead.probability, await pipelineStages()) } : {}),
            ...(body.outcome === 'LOST' && body.lostReason ? { lostReason: body.lostReason } : {}),
            // Cancelled or lost, the lead says the same as its quotation.
            lostKind: body.outcome === 'LOST' ? (lostKind ?? 'LOST') : null,
          },
        });
      }
    }

    // A manager moving somebody else's quotation on the board tells them —
    // naming the STAGE the board, the list and the quotation page print, with
    // the fine step after it where the two names differ.
    if (body.outcome && body.outcome !== before.outcome && quotation.ownerId !== me.id) {
      const column = body.outcome === 'OPEN' ? 'QUOTED' : body.outcome;
      const step = columnByKey(column)?.label ?? body.outcome.toLowerCase();
      const pipeline = await pipelineStages();
      const stageLabel = pipeline.find((s) => s.key === quotationStage(body.outcome!, false, pipeline))?.label;
      const where = stageLabel && stageLabel !== step ? `${stageLabel} (${step.toLowerCase()})` : (stageLabel ?? step);
      await notify({
        userId: quotation.ownerId,
        type: 'system',
        title: `${quotation.number} moved to ${where} by ${me.name}`,
        body: quotation.subject,
        link: `/g-ops/quotations/${quotation.id}`,
      });
    }

    const moved = !!body.outcome && body.outcome !== before.outcome;
    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: body.outcome === 'WON' ? 'COMPLETED' : 'UPDATED',
        summary: moved
          ? `Quotation ${quotation.number}: ${before.outcome} → ${body.outcome}`
          : renumber
            ? `Renumbered quotation ${before.number} → ${quotation.number}${counterMove ? ', the series continues from it' : ''}`
            : `Updated quotation ${quotation.number}`,
        // The move itself, which is what the quotation page's status history
        // reads (outcomeChanges in shared/pipeline.ts) — and, on a renumbering
        // that moved a series, where the counter stood and where it is now.
        ...(moved ? { before: { outcome: before.outcome } } : {}),
        ...(moved || counterMove
          ? { after: { ...(moved ? { outcome: body.outcome } : {}), ...(counterMove ? { counter: counterMove } : {}) } }
          : {}),
      },
      req,
    );
    if ((quotation.teamId ?? null) !== (before.teamId ?? null)) {
      const codes = await prisma.industry.findMany({
        where: { id: { in: [before.teamId, quotation.teamId].filter((x): x is string => !!x) } },
        select: { id: true, code: true },
      });
      const code = (id: string | null) => (id ? (codes.find((c) => c.id === id)?.code ?? '?') : "the author's");
      await audit(
        {
          entityType: 'quotation',
          entityId: quotation.id,
          action: 'UPDATED',
          summary: `Quotation ${quotation.number} team: ${code(before.teamId)} → ${code(quotation.teamId)}`,
          before: { teamId: before.teamId },
          after: { teamId: quotation.teamId },
        },
        req,
      );
    }
    res.json(quotation);
  }),
);

/**
 * PURGE — a super admin removes a quotation with everything built on it: its
 * sales orders, the job orders raised from it, and the projects made from its
 * revisions (their tasks, reports and ledger rows cascade). Meant for sample
 * and test data. Open approval requests are withdrawn through the engine. A
 * document finance or procurement filed against a project (an invoice, a
 * supplier bill, a PR, a PO, a stock issue, a claim, an advance) refuses the
 * whole purge, naming what blocks it — money on file is never purged.
 */
/**
 * A LOST quotation's costs are re-allocated by hand (2026-11-10, the owner's
 * call: "if declared lost, they are required to allocate to a project with
 * remaining budget, or it can be charged to an office budget line"): its
 * purchasing whole — to a project and budget line with enough left, or to
 * the warehouse's stock — and each budget or travel request — to a project
 * with budget left, or to an office budget line. Its owner (or whoever may
 * edit it), or finance.
 */
quotationRoutes.post(
  '/:id/reallocate',
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(
      z.object({
        what: z.enum(['purchasing', 'budget_request']),
        requestId: z.string().optional(),
        jobId: z.string().optional().nullable(),
        costCategoryId: z.string().optional().nullable(),
        officeBudgetLineId: z.string().optional().nullable(),
        stock: z.boolean().optional(),
      }),
      req.body,
    );
    const quotation = await prisma.quotation.findUnique({ where: { id: req.params.id }, select: { id: true, number: true, ownerId: true, teamId: true } });
    if (!quotation) throw notFound('Quotation not found');
    if (!(await mayEditQuotation(me, quotation)) && !can(me, 'gfin.budget_requests.view_all')) {
      throw forbidden('Its owner or finance re-allocates what was spent on a lost quotation');
    }
    const actor = { id: me.id, name: me.name };
    const toProject = body.jobId && body.costCategoryId ? { jobId: body.jobId, costCategoryId: body.costCategoryId } : null;
    const moved = await prisma.$transaction(async (tx) => {
      if (body.what === 'purchasing') {
        if (!toProject && !body.stock) throw badRequest('Choose the project and budget line, or the warehouse’s stock');
        return reallocatePurchasing(tx, quotation.id, toProject ?? { stock: true }, actor);
      }
      if (!body.requestId) throw badRequest('Name the request');
      if (!toProject && !body.officeBudgetLineId) throw badRequest('Choose the project and budget line, or an office budget line');
      return [await reallocateBudgetRequest(tx, quotation.id, body.requestId, toProject ?? { officeBudgetLineId: body.officeBudgetLineId! }, actor)];
    });
    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'UPDATED',
        summary: `${quotation.number} (lost): re-allocated ${moved.join(', ') || 'its held goods'} ${toProject ? 'to a project' : body.what === 'purchasing' ? 'to warehouse stock' : 'to an office budget line'}`,
      },
      req,
    );
    res.json({ ok: true, moved, toReallocate: await costsToReallocate(quotation.id) });
  }),
);

quotationRoutes.delete(
  '/:id/purge',
  handler(async (req, res) => {
    const me = currentUser(req);
    if (!me.isSuperAdmin) throw forbidden('Only a super admin can purge a quotation');
    const quotation = await prisma.quotation.findUnique({
      where: { id: req.params.id },
      select: { id: true, number: true, subject: true, revisions: { select: { id: true, jobs: { select: { id: true, number: true } } } } },
    });
    if (!quotation) throw notFound('Quotation not found');
    const jobs = quotation.revisions.flatMap((r) => r.jobs);
    const jobIds = jobs.map((j) => j.id);
    const orders = await prisma.salesOrder.findMany({ where: { quotationId: quotation.id }, select: { id: true, number: true } });
    const orderIds = orders.map((o) => o.id);
    const jobOrders = await prisma.jobOrder.findMany({
      where: {
        OR: [
          { quotationId: quotation.id },
          ...(orderIds.length ? [{ salesOrderId: { in: orderIds } }] : []),
          ...(jobIds.length ? [{ jobId: { in: jobIds } }] : []),
        ],
      },
      select: { id: true, number: true },
    });
    const joIds = jobOrders.map((j) => j.id);

    if (jobIds.length) {
      const inJob = { jobId: { in: jobIds } };
      const counts: [string, number][] = [
        ['invoice', await prisma.invoice.count({ where: inJob })],
        ['supplier bill', await prisma.supplierBill.count({ where: inJob })],
        ['purchase request', await prisma.purchaseRequest.count({ where: inJob })],
        ['purchase order', await prisma.purchaseOrder.count({ where: inJob })],
        ['stock issue', await prisma.stockIssue.count({ where: inJob })],
        ['expense claim', await prisma.expenseClaim.count({ where: inJob })],
        ['cash advance', await prisma.cashAdvance.count({ where: inJob })],
      ];
      const blockers = counts.filter(([, n]) => n > 0);
      if (blockers.length) {
        throw badRequest(
          `Project ${jobs.map((j) => j.number).join(', ')} has ${blockers.map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ')} filed against it — those are not purged`,
        );
      }
    }
    if (joIds.length && (await prisma.invoice.count({ where: { jobOrderId: { in: joIds } } }))) {
      throw badRequest('A job order raised from it has been invoiced — that is not purged');
    }

    const reason = `purged by ${me.name}`;
    try {
      await prisma.$transaction(
        async (tx) => {
          for (const r of quotation.revisions) await cancelOpenRequest('quotation', r.id, tx, reason, me.id);
          for (const id of orderIds) await cancelOpenRequest('sales_order', id, tx, reason, me.id);
          for (const id of joIds) await cancelOpenRequest('job_order', id, tx, reason, me.id);
          if (joIds.length) await tx.jobOrder.deleteMany({ where: { id: { in: joIds } } });
          if (orderIds.length) await tx.salesOrder.deleteMany({ where: { id: { in: orderIds } } });
          if (jobIds.length) await tx.job.deleteMany({ where: { id: { in: jobIds } } });
          await tx.quotation.delete({ where: { id: quotation.id } });
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
        throw badRequest(`Something else is still filed against it (${String(err.meta?.field_name ?? 'a linked record')}) — nothing was removed`);
      }
      throw err;
    }
    // Their files go with them, once the records are gone.
    await deleteAttachmentsOf('quotation', [quotation.id]);
    await deleteAttachmentsOf('sales_order', orderIds);

    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'DELETED',
        summary: `Purged quotation ${quotation.number} — ${quotation.subject}`,
        after: {
          projects: jobs.map((j) => j.number),
          salesOrders: orders.map((o) => o.number),
          jobOrders: jobOrders.map((j) => j.number),
        },
      },
      req,
    );
    res.json({ ok: true, projects: jobs.length, salesOrders: orders.length, jobOrders: jobOrders.length });
  }),
);

/**
 * Deletes a quotation — the author's, or anyone's for edit_all, and only with
 * gops.quotations.delete. Refused while it is a commercial fact somebody built
 * on: won, made into a project or a job order, or with the approver (decide
 * first). Its revisions and lines go with it; calendar activities keep their
 * place without it.
 *
 * Its lead: when this was the lead's last quotation, the lead steps back to
 * Costing (it has one) or Qualified, rather than sitting at "quotation created"
 * with no quotation — the board would show a quote that no longer exists.
 */
quotationRoutes.delete(
  '/:id',
  require_('gops.quotations.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const quotation = await prisma.quotation.findUnique({
      where: { id: req.params.id },
      include: {
        revisions: { select: { status: true, jobs: { select: { number: true }, take: 1 } } },
        _count: { select: { jobOrders: true } },
        budgetRequests: { select: { number: true } },
      },
    });
    if (!quotation) throw notFound('Quotation not found');
    assertMayDelete(me, quotation.ownerId, quotation.number);
    if (quotation.budgetRequests.length) {
      throw badRequest(`Budget request ${quotation.budgetRequests.map((b) => b.number).join(', ')} was raised on ${quotation.number} — delete ${quotation.budgetRequests.length === 1 ? 'it' : 'them'} first`);
    }
    const job = quotation.revisions.flatMap((r) => r.jobs)[0];
    if (job) throw badRequest(`${quotation.number} became project ${job.number} — it stays as that project's record`);
    if (quotation._count.jobOrders) throw badRequest(`A job order was raised from ${quotation.number} — it stays as that order's record`);
    if (quotation.outcome === 'WON') throw badRequest(`${quotation.number} is won — reopen it before deleting it`);
    if (quotation.revisions.some((r) => r.status === 'PENDING_APPROVAL')) {
      throw badRequest(`${quotation.number} is with the approver — let them decide before deleting it`);
    }

    const leadMoved = await prisma.$transaction(async (tx) => {
      await tx.quotation.delete({ where: { id: quotation.id } });
      if (!quotation.leadId) return null;
      const lead = await tx.lead.findUnique({
        where: { id: quotation.leadId },
        select: { id: true, number: true, status: true, _count: { select: { quotations: true, costings: true } } },
      });
      if (!lead || lead._count.quotations > 0) return null;
      if (!['QUOTATION_CREATED', 'QUOTATION_SUBMITTED', 'NEGOTIATION'].includes(lead.status)) return null;
      const status = lead._count.costings > 0 ? 'COSTING' : 'QUALIFIED';
      await tx.lead.update({ where: { id: lead.id }, data: { status } });
      return { ...lead, to: status };
    });
    await deleteAttachmentsOf('quotation', [quotation.id]);

    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'DELETED',
        summary: `Deleted quotation ${quotation.number} — ${quotation.subject}`,
      },
      req,
    );
    if (leadMoved) {
      await audit(
        {
          entityType: 'lead',
          entityId: leadMoved.id,
          action: 'UPDATED',
          summary: `Lead ${leadMoved.number} back to ${leadMoved.to} — its quotation ${quotation.number} was deleted`,
        },
        req,
      );
    }
    res.json({ ok: true });
  }),
);

// ── Revisions ────────────────────────────────────────────────────────────────

/**
 * Raises a new revision by copying the latest one.
 *
 * Copying rather than editing is the whole point: R0 is what the customer was
 * sent, and it stays readable after R1 changes the price.
 *
 * Raising one while the latest waits on the approver is how a pending
 * quotation is changed, and the superseded revision's approval request is
 * withdrawn in the same transaction. Left open, it sat in the approver's queue
 * for good — and approving it would have offered an outdated revision as the
 * one a project is built from.
 */
quotationRoutes.post(
  '/:id/revisions',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const quotation = await prisma.quotation.findUnique({
      where: { id: req.params.id },
      include: { revisions: { orderBy: { revision: 'desc' }, take: 1, include: { items: true } } },
    });
    if (!quotation) throw notFound('Quotation not found');
    if (!(await mayEditQuotation(me, quotation))) {
      throw forbidden(EDITOR_REFUSAL);
    }

    const latest = quotation.revisions[0];
    // A draft that was already SENT to the customer (a quotation sent as it
    // was imported) is what they hold: it is changed by a new revision too
    // (2026-11-14, the owner's call), never edited in place.
    const sentDraft =
      latest?.status === 'DRAFT' &&
      ['SUBMITTED', 'NEGOTIATION', 'ON_HOLD'].includes(quotation.outcome) &&
      (!quotation.submittedAt || latest.createdAt <= quotation.submittedAt);
    if (latest?.status === 'DRAFT' && !sentDraft) {
      throw badRequest(
        `Revision ${latest.revision} is still a draft — finish or submit it before raising another.`,
      );
    }
    const nextRevision = (latest?.revision ?? -1) + 1;
    const latestCostings = latest ? await revisionCostingIds(latest) : [];
    const latestScopes = latest ? await revisionCostingScopes(latest) : {};

    const { created, withdrawn } = await prisma.$transaction(async (tx) => {
      let withdrawn = false;
      if (latest) {
        await tx.quotationRevision.update({
          where: { id: latest.id },
          data: { status: 'SUPERSEDED' },
        });
        // Whatever it was read as above: a request still open on it goes with it.
        withdrawn = (await cancelOpenRequest('quotation', latest.id, tx, `superseded by R${nextRevision}`, me.id)).length > 0;
      }
      const created = await tx.quotationRevision.create({
        data: {
          quotationId: req.params.id,
          revision: nextRevision,
          status: 'DRAFT',
          costingId: latest?.costingId ?? null,
          costingScope: (latest?.costingId && latestScopes[latest.costingId]) || 'WHOLE',
          // The other costings come along too (2026-10-19), each with what it contributes.
          ...(latestCostings.length > 1
            ? { otherCostings: { create: latestCostings.slice(1).map((costingId, i) => ({ costingId, sortOrder: i, scope: latestScopes[costingId] ?? 'WHOLE' })) } }
            : {}),
          validityDays: latest?.validityDays ?? 30,
          terms: latest?.terms ?? null,
          notes: latest?.notes ?? null,
          vatRate: latest?.vatRate ?? d(0.12),
          taxKind: latest?.taxKind ?? null,
          vatInclusive: latest?.vatInclusive ?? false,
          hideTotal: latest?.hideTotal ?? false,
          discountPct: latest?.discountPct ?? d(0),
          prNumber: latest?.prNumber ?? null,
          delivery: latest?.delivery ?? null,
          paymentTerms: latest?.paymentTerms ?? null,
          items: latest
            ? {
                create: latest.items.map((i) => ({
                  group: i.group,
                  isHeading: i.isHeading,
                  title: i.title,
                  brand: i.brand,
                  productType: i.productType,
                  partNumber: i.partNumber,
                  description: i.description,
                  quantity: i.quantity,
                  unit: i.unit,
                  unitPrice: i.unitPrice,
                  amount: i.amount,
                  sortOrder: i.sortOrder,
                  unitCost: i.unitCost,
                  costAmount: i.costAmount,
                  providerSupplierId: i.providerSupplierId,
                  providerUserId: i.providerUserId,
                  costNote: i.costNote,
                })),
              }
            : undefined,
        },
      });
      return { created, withdrawn };
    });

    await recalcRevision(created.id);
    const fresh = await revisionWithItems(created.id);
    await audit(
      {
        entityType: 'quotation',
        entityId: req.params.id,
        action: 'CREATED',
        summary: `Raised revision ${created.revision} of ${quotation.number}${
          withdrawn ? ` — R${latest!.revision} withdrawn from approval` : ''
        }`,
      },
      req,
    );
    res.status(201).json(presentRevision(fresh as unknown as Record<string, unknown>, true));
  }),
);

const revisionSchema = z.object({
  costingId: z.string().optional().nullable(),
  /** Several costings, the first first (2026-10-19); wins over `costingId`. */
  costingIds: z.array(z.string()).max(10, 'A quotation takes at most ten costings').optional().nullable(),
  /** What each costing contributes (2026-11-14): `{ <costingId>: 'WHOLE' | 'INSTALLATION' }`. */
  costingScopes: z.record(z.string()).optional().nullable(),
  validityDays: z.number().int().min(1).optional(),
  terms: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  vatInclusive: z.boolean().optional(),
  discountPct: z.number().min(0, 'A discount cannot be negative').max(100, 'A discount cannot exceed 100%').optional(),
  prNumber: z.string().trim().max(120).optional().nullable(),
  delivery: z.string().trim().max(500).optional().nullable(),
  paymentTerms: z.string().trim().max(500).optional().nullable(),
  vatRate: z.number().min(0).max(1).optional(),
  taxKind: z.enum(TAX_KIND_KEYS).optional().nullable(),
  hideTotal: z.boolean().optional(),
});

/**
 * SCORO's Tax dropdown: a quotation carries the company's VAT rate, or 0% for
 * a zero-rated sale (a PEZA or BOI-registered customer, an export). Nothing in
 * between — a rate typed by hand is how a quote goes out at 1.2%. A draft may
 * also keep the rate it was snapshotted with, so a Settings change never
 * forces an old draft to move. Checked before anything is written, so a
 * refused rate burns no number.
 */
async function checkVatRate(rate: number | undefined, keep?: Prisma.Decimal | null) {
  if (rate === undefined) return;
  const company = await prisma.company.findUnique({ where: { id: 'company' }, select: { vatRate: true } });
  const companyRate = company?.vatRate ?? d(0.12);
  const allowed = [d(0), companyRate, ...QUOTATION_EXTRA_TAX_RATES.map((o) => d(o.rate)), ...(keep ? [keep] : [])];
  if (!allowed.some((r) => r.equals(d(rate)))) {
    throw badRequest(
      `VAT on a quotation is the company rate (${Number(companyRate.mul(100).toFixed(2))}%), 8%, 6% for a government client, or 0% for a zero-rated sale`,
    );
  }
}

quotationRoutes.patch(
  '/:id/revisions/:revisionId',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const { revision } = await revisionForEdit(req, req.params.id, req.params.revisionId);
    const body = parseBody(revisionSchema, req.body);
    const tax = taxChoice(body);
    await checkVatRate(tax.vatRate, revision.vatRate);
    const costingIds = costingIdsOf(body);
    if (costingIds) await assertCostingsExist(costingIds);
    const scopes = costingScopesOf(body);

    if (costingIds || scopes) {
      const ids = costingIds ?? (await revisionCostingIds(revision));
      await prisma.$transaction((tx) => setRevisionCostings(tx, req.params.revisionId, ids, scopes));
    }
    await prisma.quotationRevision.update({
      where: { id: req.params.revisionId },
      data: {
        ...(body.validityDays !== undefined ? { validityDays: body.validityDays } : {}),
        ...(body.terms !== undefined ? { terms: body.terms || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.vatInclusive !== undefined ? { vatInclusive: body.vatInclusive } : {}),
        ...(tax.vatRate !== undefined ? { vatRate: d(tax.vatRate) } : {}),
        ...(tax.taxKind !== undefined ? { taxKind: tax.taxKind } : {}),
        ...(body.hideTotal !== undefined ? { hideTotal: body.hideTotal } : {}),
        ...(body.discountPct !== undefined ? { discountPct: d(body.discountPct) } : {}),
        ...(body.prNumber !== undefined ? { prNumber: body.prNumber || null } : {}),
        ...(body.delivery !== undefined ? { delivery: body.delivery || null } : {}),
        ...(body.paymentTerms !== undefined ? { paymentTerms: body.paymentTerms || null } : {}),
        // A saved change ends "as imported from SCORO": approval from here on.
        importedUnchanged: false,
      },
    });
    await recalcRevision(req.params.revisionId);
    const discountChanged = body.discountPct !== undefined && !d(body.discountPct).equals(revision.discountPct);
    const vatChanged =
      (tax.vatRate !== undefined && !d(tax.vatRate).equals(revision.vatRate)) ||
      (tax.taxKind !== undefined && (tax.taxKind ?? null) !== (revision.taxKind ?? null));
    const changes = [
      discountChanged ? `discount ${Number(revision.discountPct)}% -> ${body.discountPct}%` : '',
      vatChanged
        ? `VAT ${taxRateText(revision.vatRate, revision.taxKind)} -> ${taxRateText(tax.vatRate ?? revision.vatRate, tax.taxKind === undefined ? revision.taxKind : tax.taxKind)}`
        : '',
    ].filter(Boolean);
    await audit(
      {
        entityType: 'quotation',
        entityId: req.params.id,
        action: 'UPDATED',
        summary: changes.length
          ? `Revision ${revision.revision}: ${changes.join(', ')}`
          : `Updated the terms of revision ${revision.revision}`,
      },
      req,
    );
    res.json(presentRevision((await revisionWithItems(req.params.revisionId)) as unknown as Record<string, unknown>, true));
  }),
);

/**
 * Fills the revision's lines from its costing's scope of work.
 *
 * This is the integration the requirements ask for — "Costing includes also how
 * it came up with the contract amount ... so that it will also reflect on
 * progress billing". Quote what you scoped, and the same sections carry through
 * to the Schedule of Values in Phase 4.
 */
quotationRoutes.post(
  '/:id/revisions/:revisionId/from-costing',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const { revision } = await revisionForEdit(req, req.params.id, req.params.revisionId);
    if (!revision.costingId) throw badRequest('Link a costing to this revision first');

    // Every costing the revision names (2026-10-19), the first first.
    const costings = await costingsForQuote(await revisionCostingIds(revision), prisma, await revisionCostingScopes(revision));
    const empty = costings.find((c) => !c.sections.length);
    if (empty) {
      throw badRequest(
        costings.length > 1
          ? `${empty.number} has no scope of work yet — add sections to it first`
          : 'That costing has no scope of work yet — add sections to it first',
      );
    }
    const lines = quotationLinesFromCostings(costings);
    const sections = lines.filter((l) => !l.isHeading);

    await prisma.$transaction(async (tx) => {
      await tx.quotationItem.deleteMany({ where: { revisionId: req.params.revisionId } });
      await tx.quotationRevision.update({ where: { id: req.params.revisionId }, data: { importedUnchanged: false } });
      await tx.quotationItem.createMany({
        // The one mapping (shared/quotation.ts) — the editor previews the same.
        data: lines.map((line) => ({
          revisionId: req.params.revisionId,
          ...line,
        })),
      });
      await recalcRevision(req.params.revisionId, tx);
    });

    await audit(
      {
        entityType: 'quotation',
        entityId: req.params.id,
        action: 'UPDATED',
        summary:
          costings.length > 1
            ? `Filled revision ${revision.revision} from the scope of work of ${costings.map((c) => c.number).join(' and ')} (${sections.length} lines)`
            : `Filled revision ${revision.revision} from the costing's scope of work (${sections.length} lines)`,
      },
      req,
    );
    res.json(presentRevision((await revisionWithItems(req.params.revisionId)) as unknown as Record<string, unknown>, true));
  }),
);

/**
 * Replaces every line of a DRAFT revision at once — the full-page editor's
 * save. One transaction: the lines are checked, the old ones deleted, the new
 * ones written in the order given (sortOrder = position) and the totals
 * recomputed, so a refused line leaves the revision exactly as it was.
 */
quotationRoutes.put(
  '/:id/revisions/:revisionId/lines',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { quotation, revision } = await revisionForEdit(req, req.params.id, req.params.revisionId);
    const body = parseBody(
      z.object({ lines: z.array(itemSchema).max(MAX_LINES, `A quotation takes at most ${MAX_LINES} lines`) }),
      req.body,
    );
    const revisionId = revision.id;

    const before = await prisma.$transaction(async (tx) => {
      // Re-read inside the transaction: a submit between revisionForEdit and
      // here must not let the lines of a revision under approval change.
      const current = await tx.quotationRevision.findUnique({ where: { id: revisionId }, select: { status: true } });
      if (current?.status !== 'DRAFT') {
        throw badRequest(`Revision ${revision.revision} is no longer a draft and cannot be changed. Create a new revision.`);
      }
      for (const [i, line] of body.lines.entries()) await checkLine(line, tx, `Line ${i + 1}: `);
      const removed = await tx.quotationItem.deleteMany({ where: { revisionId } });
      // A saved change ends "as imported from SCORO" (standsApproved): the
      // revision needs approval from here on, like any other draft.
      await tx.quotationRevision.update({ where: { id: revisionId }, data: { importedUnchanged: false } });
      if (body.lines.length) {
        await tx.quotationItem.createMany({
          data: body.lines.map((line, i) => ({ revisionId, ...lineData(line, i) })),
        });
        await rememberGroups(tx, body.lines.map((l) => l.group));
      }
      await recalcRevision(revisionId, tx);
      return removed.count;
    });

    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'UPDATED',
        summary: `Replaced the lines of ${quotation.number} R${revision.revision}: ${before} → ${body.lines.length} line${body.lines.length === 1 ? '' : 's'}`,
      },
      req,
    );
    res.json(
      presentRevision(
        (await revisionWithItems(revisionId)) as unknown as Record<string, unknown>,
        canSeeQuotationCost(me, quotation.ownerId),
      ),
    );
  }),
);

// ── Approval ─────────────────────────────────────────────────────────────────

quotationRoutes.post(
  '/:id/revisions/:revisionId/submit',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { quotation, revision } = await revisionForEdit(req, req.params.id, req.params.revisionId);
    // An optional route the submitter ticked — "Add the CEO as approver".
    const { optionId } = parseBody(z.object({ optionId: z.string().optional().nullable() }), req.body ?? {});

    const withItems = await prisma.quotationRevision.findUnique({
      where: { id: revision.id },
      include: { items: true },
    });
    if (!withItems?.items.some((i) => !i.isHeading)) {
      throw badRequest('Add at least one line before submitting for approval');
    }
    await refuseUnacknowledged(quotation);
    // Every priced line names its product group before the quotation moves on
    // (2026-10-08, the owner's call) — the editor refuses to save without one;
    // this is the gate for a quotation filled another way (SCORO, a costing).
    const ungrouped = withItems.items.filter((i) => !i.isHeading && !(i.group ?? '').trim()).length;
    if (ungrouped) {
      throw badRequest(
        `Every line needs a product group before the quotation can be submitted — ${ungrouped} line${ungrouped === 1 ? ' has' : 's have'} none`,
      );
    }

    await prisma.quotationRevision.update({
      where: { id: revision.id },
      // Sent for approval, it is no longer "as imported": the paper prints the route.
      data: { status: 'PENDING_APPROVAL', importedUnchanged: false },
    });

    try {
      await submitForApproval({
        documentType: 'quotation',
        documentId: revision.id,
        documentNumber: `${quotation.number} R${revision.revision}`,
        subject: `${quotation.subject}`,
        amount: Number(withItems.total),
        link: `/g-ops/quotations/${quotation.id}`,
        requesterId: me.id,
        optionId: optionId || null,
      });
    } catch (err) {
      // Refused (no route, nobody to approve, an option that does not apply):
      // back to a draft, never pending with no approval behind it.
      await prisma.quotationRevision.update({ where: { id: revision.id }, data: { status: 'DRAFT' } });
      throw err;
    }

    res.json({ ok: true });
  }),
);

/**
 * Pulling a revision back from approval (2026-10-07, the owner's call): the
 * author noticed something while it sits with the approver, and must be able
 * to edit it BEFORE the approver gets to it — without burning a revision
 * number on a document the customer never saw. The claim is conditional, so a
 * decision that lands first wins and this returns "already decided"; the open
 * request is withdrawn through cancelOpenRequest, which tells the approvers,
 * so nobody decides a document that is being rewritten.
 */
quotationRoutes.post(
  '/:id/revisions/:revisionId/withdraw',
  require_('gops.quotations.edit_own'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const quotation = await prisma.quotation.findUnique({ where: { id: req.params.id } });
    if (!quotation) throw notFound('Quotation not found');
    if (!(await mayEditQuotation(me, quotation))) {
      throw forbidden(EDITOR_REFUSAL);
    }
    const revision = await prisma.quotationRevision.findFirst({
      where: { id: req.params.revisionId, quotationId: req.params.id },
    });
    if (!revision) throw notFound('Revision not found');
    if (revision.status !== 'PENDING_APPROVAL') {
      throw badRequest(`Revision ${revision.revision} is not with the approver — nothing to pull back`);
    }

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.quotationRevision.updateMany({
        where: { id: revision.id, status: 'PENDING_APPROVAL' },
        data: { status: 'DRAFT' },
      });
      if (!claimed.count) {
        throw badRequest('The approver decided it a moment ago — reload to see where it stands');
      }
      await cancelOpenRequest('quotation', revision.id, tx, `pulled back to draft by ${me.name}`, me.id);
    });

    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'UPDATED',
        summary: `Pulled revision ${revision.revision} of ${quotation.number} back from approval to draft`,
      },
      req,
    );
    res.json({ ok: true, status: 'DRAFT' });
  }),
);

/**
 * When the approval engine settles a quotation, the revision follows.
 *
 * The module subscribes rather than the engine knowing about quotations — see
 * `api/src/shared/approvals.ts`.
 *
 * Only a revision still PENDING_APPROVAL takes the outcome, claimed with a
 * conditional update. A decision on one that has moved on — superseded while
 * its request was still open — changes nothing: approving it must never bring
 * an outdated revision back as the approved one, nor supersede the revision
 * that really is.
 */
onApprovalSettled('quotation', async (request, outcome) => {
  const revision = await prisma.quotationRevision.findUnique({
    where: { id: request.documentId },
    include: { quotation: { select: { id: true, number: true, ownerId: true } } },
  });
  if (!revision) return;

  // The status the revision had moved on to, or null once it took the outcome.
  const movedOn = await prisma.$transaction(async (tx) => {
    const claimed = await tx.quotationRevision.updateMany({
      where: { id: revision.id, status: 'PENDING_APPROVAL' },
      data: outcome === 'APPROVED' ? { status: 'APPROVED', approvedAt: new Date() } : { status: 'REJECTED' },
    });
    if (!claimed.count) {
      return (await tx.quotationRevision.findUnique({ where: { id: revision.id }, select: { status: true } }))?.status ?? revision.status;
    }
    if (outcome === 'APPROVED') {
      // Only one revision of a quotation may be APPROVED (model §10).
      await tx.quotationRevision.updateMany({
        where: {
          quotationId: revision.quotationId,
          status: 'APPROVED',
          id: { not: revision.id },
        },
        data: { status: 'SUPERSEDED' },
      });
    }
    return null;
  });

  if (movedOn) {
    // The engine has recorded the decision — it is the record of fact — and
    // the trail says why the revision did not follow it.
    await audit({
      entityType: 'quotation',
      entityId: revision.quotationId,
      action: 'UPDATED',
      summary: `Revision ${revision.revision} of ${revision.quotation.number} was ${outcome.toLowerCase()} after it was ${movedOn.toLowerCase().replace(/_/g, ' ')} — not applied`,
    });
    return;
  }

  await audit({
    entityType: 'quotation',
    entityId: revision.quotationId,
    action: outcome === 'APPROVED' ? 'APPROVED' : 'REJECTED',
    summary: `Revision ${revision.revision} of ${revision.quotation.number} ${outcome.toLowerCase()}`,
  });
});

/**
 * An APPROVED revision may be pulled back to draft (2026-10-16, the owner's
 * call: "every approval request can be pulled back"), by the quotation's
 * author or `edit_all`. Approval only made the revision APPROVED (and
 * superseded an earlier approved one, which stays superseded), so the pull
 * back sets it to DRAFT again — refused while the quotation is won, a live
 * sales order books it, or a job order or project stands on it.
 */
onApprovalReopened('quotation', {
  may: async (actor, revisionId) => {
    const revision = await prisma.quotationRevision.findUnique({
      where: { id: revisionId },
      select: { status: true, quotation: { select: { ownerId: true, teamId: true } } },
    });
    return !!revision && revision.status === 'APPROVED' && (await mayEditQuotation(actor, revision.quotation));
  },
  reopen: async ({ documentId, tx }) => {
    const revision = await tx.quotationRevision.findUnique({
      where: { id: documentId },
      select: { id: true, revision: true, quotationId: true, quotation: { select: { number: true, outcome: true } } },
    });
    if (!revision) throw notFound('Revision not found');
    const label = `Revision ${revision.revision} of ${revision.quotation.number}`;
    if (revision.quotation.outcome === 'WON') {
      throw badRequest(`${label} cannot be pulled back — the quotation is won. Move it off Won first.`);
    }
    const orders = await tx.salesOrder.findMany({
      where: { quotationId: revision.quotationId, status: { not: 'CANCELLED' } },
      select: { number: true },
    });
    if (orders.length) {
      throw badRequest(`${label} cannot be pulled back — sales order ${orders.map((o) => o.number).join(', ')} books it`);
    }
    const jobs = await tx.job.findMany({ where: { quotationRevisionId: revision.id, status: { not: 'CANCELLED' } }, select: { number: true } });
    if (jobs.length) {
      throw badRequest(`${label} cannot be pulled back — project ${jobs.map((j) => j.number).join(', ')} is built on it`);
    }
    const jobOrders = await tx.jobOrder.findMany({
      where: { quotationId: revision.quotationId, status: { notIn: ['CANCELLED', 'REJECTED'] } },
      select: { number: true },
    });
    if (jobOrders.length) {
      throw badRequest(`${label} cannot be pulled back — job order ${jobOrders.map((j) => j.number).join(', ')} stands on it`);
    }
    const claimed = await tx.quotationRevision.updateMany({
      where: { id: revision.id, status: 'APPROVED' },
      data: { status: 'DRAFT', approvedAt: null },
    });
    if (!claimed.count) throw badRequest('It changed a moment ago — reload to see where it stands');
  },
});

// ── Quotation PDF ────────────────────────────────────────────────────────────

type LoadedQuotation = NonNullable<Awaited<ReturnType<typeof loadQuotation>>>;

/**
 * A quotation the caller may print: anyone with `view_all`, else its author.
 * The PDF route and the template editor's preview both come through here.
 */
export async function printableQuotation(me: ResolvedUser, id: string, deciderOnly = false): Promise<LoadedQuotation> {
  const quotation = await loadQuotation(id);
  if (!quotation) throw notFound('Quotation not found');
  const visible = !deciderOnly && readsQuotation(me, quotation);
  // A stand-in (or an approver) with no quotation right opens it while it
  // waits on them, and only then (`requireAnyOrDecider`).
  if (!visible && !(await mayDecide(me.id, 'quotation', quotation.revisions.map((r) => r.id)))) {
    throw forbidden(deciderOnly ? 'You need one of: gops.quotations.view_all, gops.quotations.view_own' : 'This quotation belongs to someone else');
  }
  return quotation;
}

/**
 * The approval slot of a revision no request ever routed: whoever the
 * revision names as its approver, dated; else one open "Approved by" while
 * it can still be approved (a draft, no workflow active) — and nothing on
 * a revision already decided with nobody named (an imported or continued
 * one), because no one will ever sign that slot.
 */
async function unroutedApproval(revision: {
  status: string;
  approvedAt: Date | null;
  approvedBy: { id: string; name: string } | null;
}): Promise<Signatory[]> {
  if (revision.approvedBy) {
    return [{ role: 'Approved by', name: revision.approvedBy.name, ...(await contactOf(revision.approvedBy.id)), at: revision.approvedAt }];
  }
  return revision.status === 'DRAFT' || revision.status === 'PENDING_APPROVAL' ? [{ role: 'Approved by' }] : [];
}

/**
 * What a quotation prints — its fields, its lines, its totals and who signs
 * it — for the layout in Admin › PDF Templates to place. Cost is never read
 * here, so no layout can print it. `optionId` is an optional route the page
 * has ticked but not yet submitted ("Add the CEO as approver"), so a draft's
 * PDF shows the sign-offs that submitting it would bring.
 */
export async function quotationPrintData(
  quotation: LoadedQuotation,
  revision: LoadedQuotation['revisions'][number],
  opts: { optionId?: string | null } = {},
): Promise<DesignData> {
  // The quotation's own currency (2026-10-11). The table's figures carry
  // none; it is named once, in the head and in "Total Price (PHP):".
  const currency = quotation.currency;
  const amount = (v: Prisma.Decimal | number) => formatAmount(Number(v));
  const rate = taxRateText(revision.vatRate, revision.taxKind);
  const discountPct = Number(revision.discountPct);
  const discountAmount = Number(revision.discountAmount);
  const net = Number(revision.subtotal) - discountAmount;
  // "Hide total" hides the money everywhere on the paper — a layout that
  // prints {{quotation.total}} in a box of its own included.
  const money = (v: string) => (revision.hideTotal ? '' : v);

  // The chosen site's, else the customer's own address (2026-10-11).
  const place = [documentAddress(quotation.customer, quotation.site)];
  const contact = quotation.contact;
  const owner = quotation.owner;
  // How to reach the author — `contactOf`, the one reader: the login's
  // phone, else the employee's mobile kept on My Account — for the layout's
  // {{owner.phone}} and the Prepared-by sign-off alike, read for the paper
  // only (the quotation's response never carries a mobile).
  const ownerContact = await contactOf(owner.id);
  const validUntil = new Date(revision.createdAt.getTime() + revision.validityDays * 86_400_000);
  const number = revision.revision > 0 ? `${quotation.number} R${revision.revision}` : quotation.number;

  const fields: Record<string, string> = {
    'quotation.number': number,
    'quotation.baseNumber': quotation.number,
    'quotation.revision': String(revision.revision),
    'quotation.date': formatShortDate(revision.createdAt),
    'quotation.dateLong': formatDate(revision.createdAt),
    'quotation.subject': quotation.subject,
    'quotation.validity': `${revision.validityDays} days`,
    'quotation.validUntil': formatShortDate(validUntil),
    'quotation.paymentTerms': revision.paymentTerms ?? '',
    'quotation.prNumber': revision.prNumber ?? '',
    'quotation.delivery': revision.delivery ?? '',
    'quotation.terms': revision.terms ?? '',
    'quotation.notes': revision.notes ?? '',
    'quotation.currency': currency,
    'quotation.vatRate': rate,
    'quotation.subtotal': money(amount(revision.subtotal)),
    'quotation.discount': discountAmount > 0 ? money(amount(discountAmount)) : '',
    'quotation.vat': money(amount(revision.vatAmount)),
    'quotation.total': money(amount(revision.total)),
    'customer.name': quotation.customer.legalName || quotation.customer.name,
    'customer.tradeName': quotation.customer.name,
    'customer.code': quotation.customer.code,
    'customer.address': place.filter(Boolean).join(', '),
    'customer.phone': quotation.customer.phone ?? '',
    'customer.email': quotation.customer.email ?? '',
    'contact.name': contact?.name ?? '',
    'contact.position': contact?.position ?? '',
    'contact.nameAndPosition': contact ? `${contact.name}${contact.position ? `, ${contact.position}` : ''}` : '',
    'contact.email': contact?.email ?? '',
    'contact.phone': contact?.phone || contact?.mobile || '',
    'contact.mobile': contact?.mobile || contact?.phone || '',
    'site.name': quotation.site?.name ?? '',
    'site.address': [quotation.site?.address, quotation.site?.city].filter(Boolean).join(', '),
    'owner.name': owner.name,
    'owner.position': owner.position ?? '',
    'owner.email': owner.email ?? '',
    'owner.phone': ownerContact.phone ?? '',
  };

  // A subheading is a heading row. A group is NOT (2026-10-06, the owner's
  // call): it is the salesperson's filing, not the customer's reading, so it
  // prints only where the layout gives the table a Group column of its own.
  // A product prints its name in bold, and its description under it.
  const rows: DesignRow[] = [];
  let n = 0;
  for (const i of revision.items) {
    if (i.isHeading) {
      rows.push({ heading: (i.title ?? '').trim() });
      continue;
    }
    const qtyText = formatQuantity(i.quantity);
    const title = (i.title ?? '').trim();
    const description = (i.description ?? '').trim();
    rows.push({
      cells: {
        no: String(++n),
        product: title ? (description ? { title, body: description } : { title }) : description,
        qtyUnit: `${qtyText} ${i.unit}`,
        qty: qtyText,
        unit: i.unit,
        unitPrice: amount(i.unitPrice),
        amount: amount(i.amount),
        group: i.group ?? '',
      },
    });
  }

  const totals: PdfTotal[] = [{ label: 'Sub Total:', value: amount(revision.subtotal) }];
  if (discountAmount > 0) {
    totals.push({ label: `Discount (${discountPct.toFixed(discountPct % 1 ? 2 : 0)}%):`, value: `-${amount(discountAmount)}` });
    // On an inclusive quote the net still carries the VAT, so it is not a sum without tax.
    if (!revision.vatInclusive) totals.push({ label: 'Sum without tax:', value: amount(net) });
  }
  totals.push({
    label: revision.vatInclusive ? `VAT included (${rate}):` : `VAT (${rate}):`,
    value: amount(revision.vatAmount),
  });
  totals.push({ label: `Total Price (${currency}):`, value: amount(revision.total), bold: true });

  // Prepared by the author; then the route as the workflow names its steps
  // (rule 6, `slotSignatories`, each signer's position kept for a layout
  // that ticks `showPosition`) — who signed and when, else who is assigned
  // with "Pending" under them, the CEO's step too when the submitter added
  // it. A draft — a pulled-back one too — prints the route submitting it
  // would take; a revision whose request closed without approving it —
  // rejected, or superseded while it was pending — keeps only the steps
  // signed before that (`approvalSlots`): its content never changed after,
  // and nobody will sign the rest. Each with how to reach them, read here
  // for the paper only: the quotation's own response never carries a mobile.
  // A revision as imported from SCORO and unchanged since needs no approval
  // (2026-10-11, the owner's call): Prepared by alone, no route.
  const slots = revision.importedUnchanged
    ? []
    : await approvalSlots(
        'quotation',
        revision.id,
        revision.status === 'DRAFT' ? { amount: Number(revision.total), requesterId: owner.id, optionId: opts.optionId } : undefined,
      );
  const signatories: Signatory[] = [
    {
      role: 'Prepared by',
      name: owner.name,
      position: owner.position ?? undefined,
      ...ownerContact,
      // The submit instant when the author signed a step of their own then
      // (a Team Leader's own quotation): one timestamp for both (2026-10-12).
      at: preparedAt(slots) ?? revision.createdAt,
    },
    // Each person once (`onePerPerson`): a Team Leader who is also CEO /
    // President signs under Team Leader alone, and the author's own steps
    // are their "Prepared by".
    ...(revision.importedUnchanged
      ? []
      : slots.length
        ? slotSignatories(onePerPerson(slots, owner.id))
        : await unroutedApproval(revision)),
  ];

  return {
    title: `${number} — Quotation`,
    fields,
    rows,
    // "Hide total": the lines and their prices, no sum — a rate-sheet quote.
    totals: revision.hideTotal ? null : totals,
    signatories,
  };
}

/**
 * The quotation's files (2026-10-12, the owner's call: "add attachment card
 * … picture, pdf or any document related to the quotation, e.g. Purchase
 * Order"). Read by whoever may read the quotation — a stand-in deciding it
 * included (`printableQuotation`); added and removed by whoever may edit it,
 * or by a reader who may raise sales orders (sales files the customer's PO on
 * a quotation somebody else wrote).
 */
registerAttachmentGuard(
  'quotation',
  async (user, id) => {
    try {
      await printableQuotation(user, id);
      return true;
    } catch {
      return false;
    }
  },
  {
    write: async (user, id) => {
      if (user.isSuperAdmin) return true;
      const q = await prisma.quotation.findUnique({ where: { id }, select: { ownerId: true, teamId: true } });
      if (!q) return false;
      if (await mayEditQuotation(user, q)) return true;
      const reads = readsQuotation(user, q);
      return reads && user.permissions.has('gops.sales_orders.create');
    },
  },
);

quotationRoutes.get(
  '/:id/revisions/:revisionId/pdf',
  requireAnyOrDecider('gops.quotations.view_all', 'gops.quotations.view_own'),
  handler(async (req, res) => {
    const quotation = await printableQuotation(currentUser(req), req.params.id, res.locals.deciderOnly === true);
    const revision = quotation.revisions.find((r) => r.id === req.params.revisionId);
    if (!revision) throw notFound('Revision not found');

    // The layout is the administrator's (Admin › PDF Templates), else the
    // standard one; the engine draws it either way. `?option=` is a route the
    // page has ticked on a draft but not yet submitted — the CEO — so its PDF
    // shows the sign-offs submitting would bring; one that does not apply is
    // ignored.
    const { design } = await quotationDesign();
    const optionId = typeof req.query.option === 'string' && req.query.option ? req.query.option : null;
    const bare = await renderDesigned(design, await quotationPrintData(quotation, revision, { optionId }));
    // ALWAYS the bare quotation (2026-11-14, the owner's call): its files —
    // the lead's and the costings' among them — show what the supplies really
    // cost, and this paper goes to the customer.
    const pdf = bare;

    await audit(
      {
        entityType: 'quotation',
        entityId: quotation.id,
        action: 'EXPORTED',
        summary: `Printed ${quotation.number} R${revision.revision}`,
      },
      req,
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Quotation', number: quotation.number, revision: revision.revision, author: quotation.owner.name, date: revision.createdAt })));
    res.send(pdf);
  }),
);

// ════════════════════════════════════════════════════════════════════
//  SALES CALENDAR
// ════════════════════════════════════════════════════════════════════

export const activityRoutes = Router();
activityRoutes.use(authenticate);

activityRoutes.get(
  '/',
  require_('gops.calendar.view_all'),
  handler(async (req, res) => {
    // Window or record — the one rule lives in shared/activities.ts so the
    // calendar's verification reads exactly what this route reads.
    const q = req.query as Record<string, unknown>;
    const query: ActivityQuery = {};
    for (const key of ['from', 'to', 'leadId', 'quotationId', 'customerId', 'assignedToId'] as const) {
      if (q[key] !== undefined && q[key] !== '') query[key] = String(q[key]);
    }
    const me = currentUser(req);
    const [rows, names] = await Promise.all([
      prisma.salesActivity.findMany({ ...activityWhere(query), include: ACTIVITY_INCLUDE }),
      activityTypeNames(),
    ]);
    // A private activity leaves as "Busy" for anyone not on it.
    res.json(rows.map((r) => maskPrivate(presentActivity(r, names), me)));
  }),
);

const ACTIVITY_INCLUDE = {
  // The photo (an attachment id) draws the faces on the activity's page.
  assignedTo: { select: { id: true, name: true, photoPath: true } },
  createdBy: { select: { id: true, name: true } },
  lead: { select: { id: true, number: true, companyName: true } },
  quotation: { select: { id: true, number: true } },
  customer: { select: { id: true, name: true } },
  contact: { select: { id: true, name: true, position: true } },
  job: { select: { id: true, number: true, name: true } },
  invitees: {
    select: { userId: true, notifiedAt: true, response: true, respondedAt: true, comment: true, user: { select: { id: true, name: true, photoPath: true } } },
    orderBy: { createdAt: 'asc' },
  },
} as const;

/**
 * Every activity leaves with its end: the form asks Starts and Ends, the row
 * stores a duration. One read with its invitees also leaves with the tally
 * of their answers (2026-10-08) — Going, Maybe, Not going, No reply — so a
 * chip can say "✓2 ✗1 ?3" without counting. Its `type` is the type's KEY
 * (`typeKey`, else the enum it was written with) and `typeName` the type's
 * name as Admin › Categories has it.
 */
function presentActivity<A extends { type: string; typeKey: string | null; startsAt: Date; durationMinutes: number; invitees?: { response: string }[] }>(
  a: A,
  names: Map<string, string>,
) {
  const count = (r: string) => (a.invitees ?? []).filter((i) => i.response === r).length;
  const key = a.typeKey ?? a.type;
  return {
    ...a,
    type: key,
    typeName: names.get(key) ?? humaniseTypeKey(key),
    endsAt: new Date(a.startsAt.getTime() + a.durationMinutes * 60_000),
    ...(a.invitees
      ? { responses: { going: count('ACCEPTED'), maybe: count('TENTATIVE'), notGoing: count('DECLINED'), noReply: count('PENDING') } }
      : {}),
  };
}

/**
 * The type an activity is written with: a key on the list (Admin ›
 * Categories › Activity types). A new choice must be active; the type an
 * activity already has may stay on it after it was deactivated.
 */
async function resolveActivityType(key: string, keep: string | null = null): Promise<string> {
  const row = await prisma.salesActivityType.findUnique({ where: { key } });
  if (!row) throw badRequest(`Unknown activity type "${key}"`);
  if (!row.isActive && key !== keep) throw badRequest(`"${row.name}" is no longer an activity type on offer`);
  return row.key;
}

// ── Going / Maybe / Not going (2026-10-08, SCORO's visual confirmation) ──────

const respondSchema = z
  .object({
    response: z.enum(['ACCEPTED', 'TENTATIVE', 'DECLINED']),
    comment: z.string().trim().max(500).optional().nullable(),
  })
  // Not going says why (2026-10-21): whoever booked it is owed the reason.
  .refine((b) => b.response !== 'DECLINED' || !!b.comment, { message: 'Say why you cannot go', path: ['comment'] });
const RESPONSE_WORD: Record<'ACCEPTED' | 'TENTATIVE' | 'DECLINED', string> = {
  ACCEPTED: 'is going',
  TENTATIVE: 'might come',
  DECLINED: 'is not going',
};

/**
 * Only the invitee answers for themselves; whoever booked it is not on the
 * list. The answer is kept with its time, and the person who booked the
 * activity is told — a yes as well as a no, because the table on the
 * activity is what they read it off.
 */
activityRoutes.post(
  '/:id/respond',
  require_('gops.calendar.view_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(respondSchema, req.body);
    const activity = await prisma.salesActivity.findUnique({
      where: { id: req.params.id },
      include: { invitees: { select: { id: true, userId: true, response: true } } },
    });
    if (!activity) throw notFound('Activity not found');
    const mine = activity.invitees.find((i) => i.userId === me.id);
    if (!mine) throw forbidden('You are not invited to this activity, so there is nothing to answer');
    if (activity.status !== 'PLANNED') throw conflict('This activity is no longer open for answers');

    const comment = body.comment || null;
    await prisma.salesActivityInvitee.update({ where: { id: mine.id }, data: { response: body.response, respondedAt: new Date(), comment } });
    await audit(
      {
        entityType: 'sales_activity',
        entityId: activity.id,
        action: 'UPDATED',
        summary: `${activity.subject}: ${me.name} ${RESPONSE_WORD[body.response]}${comment ? ` — ${comment}` : ''}`,
        before: { response: mine.response },
        after: { response: body.response, comment },
      },
      req,
    );
    if ((mine.response !== body.response || comment) && activity.assignedToId !== me.id) {
      await notify({
        userId: activity.assignedToId,
        type: 'activity.responded',
        title: `${me.name} ${RESPONSE_WORD[body.response]}: ${activity.subject}`,
        body: comment ? `${comment} · ${activityWhen(activity)}` : activityWhen(activity),
        link: activityLink(activity),
      });
    }
    const after = await prisma.salesActivity.findUniqueOrThrow({ where: { id: activity.id }, include: ACTIVITY_INCLUDE });
    res.json(presentActivity(after, await activityTypeNames()));
  }),
);

/**
 * One activity, for its page (`/g-ops/calendar/activities/<id>`). It carries
 * `googleCalendarUrl` — SCORO's "Open in Google Calendar": the pre-filled
 * create-event hand-off from `shared/calendar-links.ts` (G-Core holds no
 * Google credentials), the people on it as guests, for a planned activity —
 * as the meeting's does. Their addresses ride in that link's guest list;
 * the JSON carries no email field of its own.
 */
activityRoutes.get(
  '/:id',
  require_('gops.calendar.view_all'),
  handler(async (req, res) => {
    const row = await prisma.salesActivity.findUnique({
      where: { id: req.params.id },
      include: ACTIVITY_INCLUDE,
    });
    if (!row) throw notFound('Activity not found');
    const names = await activityTypeNames();
    const shown = maskPrivate(presentActivity(row, names), currentUser(req));
    let googleUrl: string | null = null;
    if (row.status === 'PLANNED' && !shown.masked) {
      const guests = await prisma.user.findMany({
        where: { id: { in: [row.assignedToId, ...row.invitees.map((i) => i.userId)] }, isActive: true },
        select: { email: true },
      });
      googleUrl = googleCalendarUrl(
        {
          uid: row.id,
          number: shown.typeName,
          title: row.subject,
          description:
            [row.callLink ? `Call: ${row.callLink}` : null, row.mapUrl ? `Map: ${mapLinkFor(row.location, row.mapUrl)}` : null, row.notes]
              .filter(Boolean)
              .join('\n\n') || null,
          location: row.location,
          startsAt: row.startsAt,
          endsAt: shown.endsAt,
          sequence: 0,
          cancelled: false,
          url: activityLink(row),
        },
        guests,
        env.appUrl,
      );
    }
    res.json({ ...shown, googleCalendarUrl: googleUrl });
  }),
);

const activitySchema = z.object({
  /** A SalesActivityType key (Admin › Categories › Activity types); the six built-ins keep the enum's keys. */
  type: z.string().trim().min(1).max(40).default('FOLLOW_UP'),
  subject: z.string().trim().min(2, 'What is happening?'),
  notes: z.string().optional().nullable(),
  location: z.string().trim().optional().nullable(),
  assignedToId: z.string().optional(),
  leadId: z.string().optional().nullable(),
  quotationId: z.string().optional().nullable(),
  customerId: z.string().optional().nullable(),
  startsAt: z.string().min(1, 'When?'),
  /** Ends: the API derives durationMinutes from it. Sent instead of durationMinutes. */
  endsAt: z.string().optional(),
  durationMinutes: z.number().int().min(5).max(MAX_ACTIVITY_MINUTES).default(60),
  status: z.enum(['PLANNED', 'DONE', 'CANCELLED']).optional(),
  /** Others asked along — told on save, shown it on their calendar and in My Work. */
  inviteeIds: z.array(z.string().min(1)).max(50).optional(),
  /** Minutes before the start to remind everyone on it; null for none. */
  reminderMinutes: z
    .number()
    .int()
    .refine((m) => (REMINDER_MINUTES as readonly number[]).includes(m), 'Remind 15 minutes, 1 hour, 2 hours or 1 day before')
    .nullable()
    .optional(),
  // ── SCORO's New event dialog (2026-10-08) ──
  /** A whole day: Starts is snapped to the day's Manila midnight and the duration must be whole days. */
  allDay: z.boolean().optional(),
  /** "Personal": only the people on it see what it is; everyone else sees "Busy". */
  isPrivate: z.boolean().optional(),
  /** Conference call link, http(s) only. */
  callLink: z.string().trim().max(500).optional().nullable(),
  /** A Google Maps link for the address (2026-10-13), http(s) only. */
  mapUrl: z.string().trim().max(2000).optional().nullable(),
  /** The customer's contact person — one of the customer's contacts. */
  contactId: z.string().optional().nullable(),
  /** The project it is for. */
  jobId: z.string().optional().nullable(),
  /** On create only: repeat every day / week / month until a Manila day (at most MAX_OCCURRENCES rows). */
  repeat: z
    .object({ every: z.enum(REPEAT_EVERY), until: z.string().trim().min(1, 'Repeat until needs a date') })
    .optional()
    .nullable(),
});

const REPEAT_WORD: Record<RepeatEvery, string> = { DAY: 'daily', WEEK: 'weekly', MONTH: 'monthly' };

/**
 * The links a booking may carry (SCORO's Links): a contact person must be one
 * of the customer's contacts — so a contact needs the customer — and a
 * project must exist and not be cancelled. Checked before anything is written.
 */
async function checkActivityLinks(links: { customerId: string | null; contactId: string | null; jobId: string | null }): Promise<void> {
  if (links.contactId) {
    if (!links.customerId) throw badRequest('Pick the customer before the contact person');
    const contact = await prisma.customerContact.findUnique({ where: { id: links.contactId }, select: { customerId: true } });
    if (!contact || contact.customerId !== links.customerId) throw badRequest("The contact person is not one of that customer's contacts");
  }
  if (links.jobId) {
    const job = await prisma.job.findUnique({ where: { id: links.jobId }, select: { status: true } });
    if (!job || job.status === 'CANCELLED') throw badRequest('That project does not exist, or is cancelled');
  }
}

/** An all-day activity starts at the day's Manila midnight and runs whole days. */
function allDayStart(at: Date): Date {
  return manilaDayStart(manilaDayKey(at));
}

/** The duration an activity's Starts and Ends describe, checked. */
function minutesBetween(startsAt: string, endsAt: string): number {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw badRequest('Starts and Ends must be dates and times');
  const minutes = Math.round((end - start) / 60_000);
  if (minutes < 5) throw badRequest('Ends must be at least 5 minutes after Starts');
  if (minutes > MAX_ACTIVITY_MINUTES) throw badRequest('An activity can run at most 7 days');
  return minutes;
}

/**
 * Invitees, checked: each must be able to open the sales calendar (the
 * notification links to it, as the assignee picker already requires), and
 * the assignee is left out — they are on it already.
 */
async function checkInvitees(ids: string[], assignedToId: string, keep: string[] = []): Promise<string[]> {
  const wanted = [...new Set(ids)].filter((id) => id !== assignedToId);
  for (const id of wanted) {
    // Somebody invited before they lost access stays invited; nobody new is.
    if (keep.includes(id)) continue;
    const person = await resolveUser(id);
    if (!person) throw badRequest('An invitee is not an active user');
    if (!can(person, 'gops.calendar.view_all')) throw badRequest(`${person.name} cannot open the sales calendar, so cannot be invited`);
  }
  return wanted;
}

/**
 * Who may change or remove an activity (2026-10-18): Edit All anyone's, Edit
 * Own (or, for a removal, Delete) the ones they are on — booked for, invited
 * or booked by them. `can()` gives a super admin everything.
 */
function mayChangeActivity(
  me: ReturnType<typeof currentUser>,
  a: { assignedToId: string; createdById?: string | null; invitees?: { userId: string }[] },
  removing = false,
): boolean {
  if (can(me, 'gops.calendar.edit_all')) return true;
  if (!removing && !can(me, 'gops.calendar.edit_own')) return false;
  return isOnActivity(a, me.id);
}

activityRoutes.post(
  '/',
  require_('gops.calendar.view_all'),
  require_('gops.calendar.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(activitySchema, req.body);
    const assignedToId = body.assignedToId || me.id;
    const allDay = body.allDay ?? false;
    const durationMinutes = body.endsAt ? minutesBetween(body.startsAt, body.endsAt) : body.durationMinutes;
    if (allDay && durationMinutes % 1440 !== 0) throw badRequest('An all-day activity runs whole days');
    const inviteeIds = await checkInvitees(body.inviteeIds ?? [], assignedToId);
    const typeKey = await resolveActivityType(body.type);
    const links = { customerId: body.customerId || null, contactId: body.contactId || null, jobId: body.jobId || null };
    await checkActivityLinks(links);
    const callLink = body.callLink ? safeHttpUrl(body.callLink) : null;
    const mapUrl = body.mapUrl ? safeHttpUrl(body.mapUrl) : null;
    const names = await activityTypeNames();
    const firstStart = allDay ? allDayStart(new Date(body.startsAt)) : new Date(body.startsAt);
    // A repeating booking (SCORO's "Recurring"): every occurrence is a row of its own.
    const starts = body.repeat ? repeatOccurrences(firstStart, body.repeat.every, body.repeat.until) : [firstStart];

    const dataFor = (startsAt: Date, seriesId: string | null) => ({
      type: activityEnumOf(typeKey),
      typeKey,
      subject: body.subject,
      notes: body.notes || null,
      location: body.location || null,
      callLink,
      mapUrl,
      allDay,
      isPrivate: body.isPrivate ?? false,
      assignedToId,
      createdById: me.id,
      leadId: body.leadId || null,
      quotationId: body.quotationId || null,
      customerId: links.customerId,
      contactId: links.contactId,
      jobId: links.jobId,
      startsAt,
      durationMinutes,
      reminderMinutes: body.reminderMinutes ?? null,
      seriesId,
      invitees: { create: inviteeIds.map((userId) => ({ userId, notifiedAt: new Date() })) },
      /*
        The schema has accepted a status since this was written and the
        create never wrote one, so everything came back PLANNED. Nothing
        noticed while the only caller was the calendar, which books things
        that have not happened — logging a call you have just made is the
        first use that says DONE, and it was silently recorded as still
        owed. `completedAt` is set here the same way the patch sets it.
      */
      status: body.status ?? 'PLANNED',
      completedAt: body.status === 'DONE' ? new Date() : null,
    });
    // Written whole or not at all: the first occurrence names the series, the rest carry its id.
    const rows = await prisma.$transaction(async (tx) => {
      const first = await tx.salesActivity.create({ data: dataFor(starts[0], null) });
      if (starts.length === 1) return [first];
      const out = [await tx.salesActivity.update({ where: { id: first.id }, data: { seriesId: first.id } })];
      for (const at of starts.slice(1)) out.push(await tx.salesActivity.create({ data: dataFor(at, first.id) }));
      return out;
    });
    const activity = rows[0];
    const last = rows[rows.length - 1];
    const repeats =
      rows.length > 1 && body.repeat
        ? ` · repeats ${REPEAT_WORD[body.repeat.every]} until ${last.startsAt.toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' })} (${rows.length} times)`
        : '';

    // Manila-pinned, like every timestamp a document prints; the link lands
    // on the activity's page. A bell each, and an email each where email is
    // set up — once for a series, naming how it repeats.
    if (assignedToId !== me.id) {
      await tellAboutActivity([assignedToId], {
        type: 'system',
        title: `Scheduled for you: ${activity.subject}`,
        body: `${activityWhen(activity)}${repeats} · from ${me.name}`,
        link: activityLink(activity),
      });
    }
    await tellAboutActivity(
      inviteeIds.filter((id) => id !== me.id),
      {
        type: 'activity.invited',
        title: `Invited: ${activity.subject}`,
        body: `${activityWhen(activity)}${activity.location ? ` · ${activity.location}` : ''}${repeats} · from ${me.name}`,
        link: activityLink(activity),
      },
      { respondLinks: true, map: mapLinkFor(activity.location, activity.mapUrl) },
    );
    const typeName = (names.get(typeKey) ?? humaniseTypeKey(typeKey)).toLowerCase();
    for (const [i, row] of rows.entries()) {
      await audit(
        {
          entityType: 'sales_activity',
          entityId: row.id,
          action: 'CREATED',
          summary: `${row.status === 'DONE' ? 'Logged' : 'Scheduled'} ${typeName}: ${row.subject}${rows.length > 1 ? ` (${i + 1} of ${rows.length})` : ''}`,
          after: { ...row, inviteeIds },
        },
        req,
      );
    }
    // Read back whole — with its people and links — so the response is the page's own shape.
    const whole = await prisma.salesActivity.findUniqueOrThrow({ where: { id: activity.id }, include: ACTIVITY_INCLUDE });
    res.status(201).json({ ...presentActivity(whole, names), occurrences: rows.length });
  }),
);

activityRoutes.patch(
  '/:id',
  require_('gops.calendar.view_all'),
  requireAny('gops.calendar.edit_own', 'gops.calendar.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(activitySchema.partial(), req.body);
    const existing = await prisma.salesActivity.findUnique({
      where: { id: req.params.id },
      include: { invitees: { select: { userId: true } } },
    });
    if (!existing) throw notFound('Activity not found');
    // Edit Own is the activities you are on; Edit All anyone's (2026-10-18).
    if (!mayChangeActivity(me, existing)) throw forbidden('You may change only the activities you are on');
    // A private activity is changed only by the people on it.
    if (existing.isPrivate && !me.isSuperAdmin && !isOnActivity(existing, me.id)) {
      throw forbidden('A private activity is changed only by the people on it');
    }

    const allDay = body.allDay ?? existing.allDay;
    const startsAtText = body.startsAt !== undefined ? body.startsAt : existing.startsAt.toISOString();
    const startsAtDate = allDay ? allDayStart(new Date(startsAtText)) : new Date(startsAtText);
    const startsAt = startsAtDate.toISOString();
    const durationMinutes = body.endsAt
      ? minutesBetween(startsAt, body.endsAt)
      : body.durationMinutes !== undefined
        ? body.durationMinutes
        : existing.durationMinutes;
    if (allDay && durationMinutes % 1440 !== 0) throw badRequest('An all-day activity runs whole days');
    const assignedToId = body.assignedToId ?? existing.assignedToId;
    const before = existing.invitees.map((i) => i.userId);
    const inviteeIds =
      body.inviteeIds !== undefined ? await checkInvitees(body.inviteeIds, assignedToId, before) : before.filter((id) => id !== assignedToId);
    const added = inviteeIds.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !inviteeIds.includes(id));
    const moved = startsAtDate.getTime() !== existing.startsAt.getTime() || durationMinutes !== existing.durationMinutes;
    const reminderChanged = body.reminderMinutes !== undefined && body.reminderMinutes !== existing.reminderMinutes;
    // The type it has may stay even if since deactivated; a new choice must be on offer.
    const typeKey = body.type !== undefined ? await resolveActivityType(body.type, existing.typeKey ?? existing.type) : undefined;
    // The links, checked together: the form sends all of them, so a changed customer brings its contact.
    if (body.customerId !== undefined || body.contactId !== undefined || body.jobId !== undefined) {
      await checkActivityLinks({
        customerId: body.customerId !== undefined ? body.customerId || null : existing.customerId,
        contactId: body.contactId !== undefined ? body.contactId || null : existing.contactId,
        jobId: body.jobId !== undefined ? body.jobId || null : existing.jobId,
      });
    }
    const callLink = body.callLink !== undefined ? (body.callLink ? safeHttpUrl(body.callLink) : null) : undefined;
    const mapUrl = body.mapUrl !== undefined ? (body.mapUrl ? safeHttpUrl(body.mapUrl) : null) : undefined;

    const { invitees: _invitees, ...existingRow } = existing;
    void _invitees;
    const updated = await prisma.salesActivity.update({
        where: { id: req.params.id },
        data: {
          ...(typeKey !== undefined ? { type: activityEnumOf(typeKey), typeKey } : {}),
          ...(body.reminderMinutes !== undefined ? { reminderMinutes: body.reminderMinutes } : {}),
          ...(body.allDay !== undefined ? { allDay: body.allDay } : {}),
          ...(body.isPrivate !== undefined ? { isPrivate: body.isPrivate } : {}),
          ...(callLink !== undefined ? { callLink } : {}),
          ...(mapUrl !== undefined ? { mapUrl } : {}),
          ...(body.contactId !== undefined ? { contactId: body.contactId || null } : {}),
          ...(body.jobId !== undefined ? { jobId: body.jobId || null } : {}),
          // A new time or a new reminder is a reminder not yet sent.
          ...(moved || reminderChanged ? { reminderSentAt: null } : {}),
          ...(added.length || removed.length
            ? {
                invitees: {
                  ...(removed.length ? { deleteMany: { userId: { in: removed } } } : {}),
                  ...(added.length ? { create: added.map((userId) => ({ userId, notifiedAt: new Date() })) } : {}),
                },
              }
            : {}),
          ...(body.subject !== undefined ? { subject: body.subject } : {}),
          ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
          ...(body.location !== undefined ? { location: body.location || null } : {}),
          ...(body.assignedToId !== undefined ? { assignedToId: body.assignedToId } : {}),
          // The modal sends all three links on Modify; without these a
          // re-linked activity silently kept its old lead, quotation or customer.
          ...(body.leadId !== undefined ? { leadId: body.leadId || null } : {}),
          ...(body.quotationId !== undefined ? { quotationId: body.quotationId || null } : {}),
          ...(body.customerId !== undefined ? { customerId: body.customerId || null } : {}),
          // Snapped to Manila midnight for an all-day booking, so a change of All day alone moves it.
          ...(startsAtDate.getTime() !== existing.startsAt.getTime() ? { startsAt: startsAtDate } : {}),
          ...(durationMinutes !== existing.durationMinutes ? { durationMinutes } : {}),
          ...(body.status !== undefined
            ? { status: body.status, completedAt: body.status === 'DONE' ? new Date() : null }
            : {}),
        },
    });
    // Who hears about it: the newly invited; and, when it moved or was
    // cancelled, everybody already on it — except whoever made the change.
    const link = activityLink(updated);
    await tellAboutActivity(
      added.filter((id) => id !== me.id),
      {
        type: 'activity.invited',
        title: `Invited: ${updated.subject}`,
        body: `${activityWhen(updated)}${updated.location ? ` · ${updated.location}` : ''} · from ${me.name}`,
        link,
      },
      { respondLinks: true, map: mapLinkFor(updated.location, updated.mapUrl) },
    );
    const stayed = [updated.assignedToId, ...inviteeIds.filter((id) => !added.includes(id))].filter((id) => id !== me.id);
    if (body.status === 'CANCELLED' && existing.status !== 'CANCELLED') {
      await tellAboutActivity(stayed, { type: 'activity.updated', title: `Cancelled: ${updated.subject}`, body: `${activityWhen(updated)} · by ${me.name}`, link });
    } else if (moved && updated.status === 'PLANNED') {
      await tellAboutActivity(stayed, { type: 'activity.updated', title: `Moved: ${updated.subject}`, body: `Now ${activityWhen(updated)} · by ${me.name}`, link });
    }
    if (body.assignedToId && body.assignedToId !== existing.assignedToId && body.assignedToId !== me.id) {
      await tellAboutActivity([body.assignedToId], { type: 'system', title: `Scheduled for you: ${updated.subject}`, body: `${activityWhen(updated)} · from ${me.name}`, link });
    }

    await audit(
      {
        entityType: 'sales_activity',
        entityId: updated.id,
        action: 'UPDATED',
        summary:
          body.status && body.status !== existing.status
            ? `${updated.subject}: ${existing.status} → ${body.status}`
            : `Updated activity: ${updated.subject}`,
        before: { ...existingRow, inviteeIds: before },
        after: { ...updated, inviteeIds },
      },
      req,
    );
    const whole = await prisma.salesActivity.findUniqueOrThrow({ where: { id: updated.id }, include: ACTIVITY_INCLUDE });
    res.json(presentActivity(whole, await activityTypeNames()));
  }),
);

/**
 * Removes an activity — or, with `?series=upcoming`, this occurrence and
 * every later PLANNED one of its series (SCORO's "this and following"): a
 * past or done occurrence is a record of what happened and stays.
 */
activityRoutes.delete(
  '/:id',
  require_('gops.calendar.view_all'),
  require_('gops.calendar.delete'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const existing = await prisma.salesActivity.findUnique({
      where: { id: req.params.id },
      include: { invitees: { select: { userId: true } } },
    });
    if (!existing) throw notFound('Activity not found');
    if (!mayChangeActivity(me, existing, true)) throw forbidden('You may remove only the activities you are on');
    if (existing.isPrivate && !me.isSuperAdmin && !isOnActivity(existing, me.id)) {
      throw forbidden('A private activity is removed only by the people on it');
    }
    const upcoming =
      req.query.series === 'upcoming' && existing.seriesId
        ? await prisma.salesActivity.findMany({
            where: { seriesId: existing.seriesId, status: 'PLANNED', startsAt: { gte: existing.startsAt }, id: { not: existing.id } },
            select: { id: true, startsAt: true },
          })
        : [];
    const ids = [existing.id, ...upcoming.map((r) => r.id)];
    await prisma.salesActivity.deleteMany({ where: { id: { in: ids } } });
    const { invitees: _invitees, ...row } = existing;
    void _invitees;
    await audit(
      {
        entityType: 'sales_activity',
        entityId: existing.id,
        action: 'DELETED',
        summary: `Deleted activity: ${existing.subject}${upcoming.length ? ` and ${upcoming.length} later occurrence${upcoming.length === 1 ? '' : 's'}` : ''}`,
        before: { ...row, removedIds: ids },
      },
      req,
    );
    res.json({ ok: true, removed: ids.length });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  PIPELINE
// ════════════════════════════════════════════════════════════════════

export const pipelineRoutes = Router();
pipelineRoutes.use(authenticate);

/**
 * The pipeline is a VIEW over leads and quotations, not a third record.
 *
 * The route only fetches; `buildBoard()` in shared/pipeline.ts decides what
 * is a card, which column it stands in, what it is worth and where it may be
 * dropped. Moves write through PATCH /leads and PATCH /quotations — there is
 * no board-only write path.
 *
 * Won and Lost are bounded to `decidedWithinDays` (default 90) so the two
 * terminal columns stop growing without limit.
 */
async function loadBoard(req: Parameters<typeof currentUser>[0]): Promise<BoardResponse> {
  const me = currentUser(req);
  const ownerId = req.query.ownerId ? String(req.query.ownerId) : undefined;
  const search = req.query.search ? String(req.query.search).trim().toLowerCase() : '';
  const requestedDays = Number(req.query.decidedWithinDays);
  const decidedWithinDays = Number.isFinite(requestedDays)
    ? Math.min(730, Math.max(30, Math.round(requestedDays)))
    : 90;
  const now = new Date();
  const decidedFrom = new Date(now.getTime() - decidedWithinDays * 86_400_000);

  const nextPlanned = {
    where: { status: 'PLANNED' as const, startsAt: { gte: now } },
    orderBy: { startsAt: 'asc' as const },
    take: 1,
    select: { subject: true, startsAt: true },
  };

  const [leads, quotations] = await Promise.all([
    prisma.lead.findMany({
      where: {
        // A lead with a quotation is never a card; its quotation is.
        quotations: { none: {} },
        OR: [
          { status: { in: ['NEW', 'CONTACTED', 'QUALIFIED', 'SITE_VISIT', 'COSTING', 'ON_HOLD'] } },
          { status: 'LOST', updatedAt: { gte: decidedFrom } },
        ],
        ...(ownerId ? { assignedToId: ownerId } : {}),
      },
      include: {
        assignedTo: { select: { id: true, name: true, photoPath: true } },
        customer: { select: { id: true, name: true } },
        activities: nextPlanned,
        _count: { select: { quotations: true } },
      },
    }),
    prisma.quotation.findMany({
      where: {
        OR: [
          // On hold (2026-10-13) stays on the board, parked, like a held lead.
          { outcome: { in: ['OPEN', 'SUBMITTED', 'NEGOTIATION', 'ON_HOLD'] } },
          { outcome: { in: ['WON', 'LOST'] }, decidedAt: { gte: decidedFrom } },
        ],
        ...(ownerId ? { ownerId } : {}),
      },
      include: {
        owner: { select: { id: true, name: true, photoPath: true } },
        customer: { select: { id: true, name: true } },
        lead: { select: { expectedClosing: true, nextAction: true, nextActionDate: true } },
        revisions: {
          orderBy: { revision: 'desc' },
          select: {
            id: true,
            revision: true,
            status: true,
            total: true,
            validityDays: true,
            createdAt: true,
            discountPct: true,
            importedUnchanged: true,
            costing: { select: { contractValue: true, totalCost: true } },
            otherCostings: { select: { costing: { select: { contractValue: true, totalCost: true } } } },
            jobs: { select: { id: true, number: true }, take: 1 },
          },
        },
        activities: nextPlanned,
        _count: { select: { salesOrders: true } },
      },
    }),
  ]);
  const stages = await pipelineStages();

  const matches = (...fields: (string | null | undefined)[]) =>
    !search || fields.some((f) => (f ?? '').toLowerCase().includes(search));

  return buildBoard({
    leads: leads
      .filter((l) => matches(l.number, l.companyName, l.customer?.name, l.description))
      .map((l) => ({ ...l, quotationCount: l._count.quotations })),
    quotations: quotations
      .filter((q) => matches(q.number, q.subject, q.customer.name))
      .map((q) => ({ ...q, salesOrderCount: q._count.salesOrders })),
    now,
    decidedWithinDays,
    me,
    movers: await moverScope(me),
    stages,
  });
}

// ── The stages: SCORO's statuses, as data ───────────────────────────────────

/** Anyone who sees the board reads the stages; the admin page reads them too. */
pipelineRoutes.get(
  '/stages',
  requireAny('gops.pipeline.view_all', 'admin.pipeline_stages.view_all', 'admin.pipeline_stages.view_own'),
  handler(async (_req, res) => {
    res.json({ stages: await pipelineStages(), overrides: await pipelineStageOverrides(), defaults: DEFAULT_STAGES });
  }),
);

/**
 * Admin › Pipeline Stages saves the name, odds, colour and board listing of
 * each stage. The fixed odds (Confirmed and Completed 100, Lost 0, On hold
 * nothing) are kept whatever is sent — `mergeStages` ignores them — and the
 * statuses a stage gathers are never data.
 */
pipelineRoutes.put(
  '/stages',
  // Either key of the pair saves the page — it keeps no record of anybody's (2026-10-18).
  requireEdit('admin', 'pipeline_stages'),
  handler(async (req, res) => {
    const overrides = parseBody(stageSettingsSchema, req.body);
    const before = await prisma.setting.findUnique({ where: { key: STAGE_SETTING_KEY } });
    await prisma.setting.upsert({
      where: { key: STAGE_SETTING_KEY },
      create: { key: STAGE_SETTING_KEY, value: overrides, description: 'Pipeline stages: names, odds, colours and which are on the board' },
      update: { value: overrides },
    });
    const stages = mergeStages(overrides);
    await audit(
      {
        entityType: 'setting',
        entityId: STAGE_SETTING_KEY,
        action: 'UPDATED',
        summary: `Changed the pipeline stages (${stages.map((s) => `${s.label} ${s.probability ?? '—'}%`).join(', ')})`,
        before: before?.value ?? null,
        after: overrides,
      },
      req,
    );
    res.json({ stages, overrides, defaults: DEFAULT_STAGES });
  }),
);

pipelineRoutes.delete(
  '/stages',
  // Either key of the pair saves the page — it keeps no record of anybody's (2026-10-18).
  requireEdit('admin', 'pipeline_stages'),
  handler(async (req, res) => {
    const before = await prisma.setting.findUnique({ where: { key: STAGE_SETTING_KEY } });
    if (before) {
      await prisma.setting.delete({ where: { key: STAGE_SETTING_KEY } });
      await audit(
        { entityType: 'setting', entityId: STAGE_SETTING_KEY, action: 'DELETED', summary: 'Put the pipeline stages back to SCORO’s defaults', before: before.value },
        req,
      );
    }
    res.json({ stages: DEFAULT_STAGES, overrides: {}, defaults: DEFAULT_STAGES });
  }),
);

pipelineRoutes.get(
  '/',
  require_('gops.pipeline.view_all'),
  handler(async (req, res) => {
    res.json(await loadBoard(req));
  }),
);

/**
 * The board's CSV twin: one row per card. Audited BEFORE the bytes go out.
 *
 * Served at /api/pipeline/board.csv: the router is mounted at /api/pipeline,
 * and Express only hands it paths that continue with a slash, so a
 * /api/pipeline.csv could never reach it.
 */
pipelineRoutes.get(
  '/board.csv',
  require_('gops.pipeline.export'),
  handler(async (req, res) => {
    const board = await loadBoard(req);
    const cards = board.columns.flatMap((c) => c.cards);
    const label = (key: string) => columnByKey(key)?.label ?? key;
    const rows = cards.map((c) => [
      label(c.column),
      c.kind,
      c.number,
      c.title,
      c.customer?.name ?? '',
      c.owner.name,
      c.value.toFixed(2),
      c.probability,
      c.weighted.toFixed(2),
      c.ageDays,
      c.expectedClosing ?? '',
      c.overdue ? 'yes' : 'no',
      c.nextStep ? `${c.nextStep.label}${c.nextStep.at ? ` · ${c.nextStep.at.slice(0, 10)}` : ''}` : '',
      c.revision ? `R${c.revision.n} ${c.revision.status}` : '',
      c.job?.number ?? '',
      board.stages.find((s) => s.key === c.stage)?.label ?? '',
    ]);

    await audit(
      {
        entityType: 'pipeline',
        entityId: 'sales-pipeline-board',
        action: 'EXPORTED',
        summary: `Sales pipeline board exported (${rows.length} rows)`,
      },
      req,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sales-pipeline.csv"');
    res.send(
      toCsv(
        [
          'Column',
          'Kind',
          'Number',
          'Title',
          'Customer',
          'Salesperson',
          'Value',
          'Probability %',
          'Weighted',
          'Age days',
          'Expected closing',
          'Overdue',
          'Next step',
          'Revision',
          'Job',
          'Stage',
        ],
        rows,
      ),
    );
  }),
);

// ════════════════════════════════════════════════════════════════════
//  FORECAST (2026-10-08, the owner's call: a separate menu after the
//  Sales Pipeline — every open quotation by its expected closing date,
//  consolidated weekly, monthly, quarterly or annually)
// ════════════════════════════════════════════════════════════════════

/** A quotation still in play — the board's three open columns. */
const FORECAST_OUTCOMES = ['OPEN', 'SUBMITTED', 'NEGOTIATION'] as const;
/** A lead still in play with no quotation yet — the board's lead cards, On hold aside. */
const FORECAST_LEAD_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'SITE_VISIT', 'COSTING'] as const;

interface ForecastLoad {
  forecast: Forecast;
  /** The compared window beside it, when `?compare=` asked for one (2026-10-12). */
  compare: ForecastCompare | null;
  stages: { key: string; label: string; color: string }[];
  /** Everyone who owns something in scope, before the owner filter — the page's owner picker. */
  people: { id: string; name: string }[];
  includeLeads: boolean;
  scope: 'mine' | 'team' | 'all';
  /** The ticked salespeople, teams and product groups (2026-10-12: several of each). */
  ownerIds: string[];
  /** What narrowed it, for the paper's reference line. */
  filters: string[];
  /** The ready-made range the window came from, when one was asked for. */
  preset: RangePreset | null;
  teamIds: string[];
  groups: string[];
  /** The pickers: the active teams and the active product groups (keys as the rows carry them). */
  teams: { id: string; code: string; name: string }[];
  groupChoices: { key: string; name: string }[];
}

/** `a,b,c` — a filter that takes several values (2026-10-12); one value reads as before. */
function listOf(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(',').map((v) => v.trim()).filter(Boolean))];
}

/** "A, B" — or "A, B and 3 more" past three. */
function namesOf(names: string[]): string {
  return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
}

/**
 * The Forecast's rows: the open quotations the caller may list (the quotation
 * list's own visibility rule and Mine · Team · All, so the Forecast and the
 * list can never show different sets), each valued by `quotationValue()`;
 * and, when asked, the open leads with no quotation at their estimate. The
 * bucketing is `buildForecast()` in shared/forecast.ts, pure.
 *
 * With a comparison (`?compare=prev-period|prev-year|custom`, 2026-10-12)
 * both windows are read ALIKE: the open rows as always, plus every won and
 * lost quotation DECIDED inside the window (its decision's Manila day, else
 * its expected closing), won in full and lost at nothing (`outcomeOdds`).
 */
async function loadForecast(req: Parameters<typeof currentUser>[0]): Promise<ForecastLoad> {
  const me = currentUser(req);
  const query = req.query as Record<string, string | undefined>;
  const period = (query.period ?? 'month') as ForecastPeriod;
  if (!FORECAST_PERIODS.includes(period)) throw badRequest('Period is week, month, quarter or year — or range, the whole window as one');
  const today = manilaDayKey(new Date());
  const defaults = defaultWindow(today, period);
  for (const [key, label] of [['from', 'From'], ['to', 'To'], ['compareFrom', 'Compare from'], ['compareTo', 'Compare to']] as const) {
    if (query[key] && !isDayKey(query[key]!)) throw badRequest(`${label} is a date written YYYY-MM-DD`);
  }
  // A ready-made range (2026-10-12) wins over typed dates; it is resolved on
  // the Manila day here, so the page and the paper read the same days.
  const preset = query.range ? choice(query.range, RANGE_PRESETS, 'Range', (r) => RANGE_PRESET_LABELS[r])! : null;
  const presetDays = preset ? rangePreset(preset, today) : null;
  const from = presetDays?.from ?? query.from ?? defaults.from;
  const to = presetDays?.to ?? query.to ?? defaults.to;
  if (from > to) throw badRequest('From is after To');
  try {
    periodsBetween(from, to, period);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : 'That window is too wide');
  }
  // The comparison (2026-10-12): the period before, the same period last year, or typed days.
  const compareMode: CompareMode | null = query.compare ? choice(query.compare, COMPARE_MODES, 'Compare with', (m) => COMPARE_MODE_LABELS[m])! : null;
  let compareDays: { from: string; to: string } | null = null;
  if (compareMode) {
    if (compareMode === 'custom' && (!query.compareFrom || !query.compareTo)) {
      throw badRequest('A custom comparison needs Compare from and Compare to');
    }
    compareDays = compareWindow(from, to, compareMode, compareMode === 'custom' ? { from: query.compareFrom!, to: query.compareTo! } : undefined);
    if (compareDays.from > compareDays.to) throw badRequest('Compare from is after Compare to');
    try {
      periodsBetween(compareDays.from, compareDays.to, period);
    } catch (err) {
      throw badRequest(err instanceof Error ? `The compared window: ${err.message}` : 'The compared window is too wide');
    }
  }
  const includeLeads = query.leads === 'true';
  // Salesperson, Team and Product group take several values (2026-10-12, the owner's tick boxes).
  const ownerIds = listOf(query.ownerId);
  const teams = await prisma.industry.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    select: { id: true, code: true, name: true },
  });
  const activeGroups = await prisma.quotationGroup.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { key: true, name: true },
  });
  const teamIds = listOf(query.teamId);
  const realTeamIds = teamIds.filter((t) => t !== NO_TEAM_ID);
  const teamRows = realTeamIds.length
    ? await prisma.industry.findMany({ where: { id: { in: realTeamIds } }, select: { id: true, code: true } })
    : [];
  if (teamRows.length !== realTeamIds.length) throw badRequest('That team is not on file');
  const groups = listOf(query.group);
  const realGroups = groups.filter((g) => g !== 'none');
  const groupRows = realGroups.length
    ? await prisma.quotationGroup.findMany({ where: { key: { in: realGroups } }, select: { key: true, name: true } })
    : [];
  if (groupRows.length !== realGroups.length) throw badRequest('That product group is not on file');

  const stages = await pipelineStages();
  const team = await teamOf(me.id);
  // The list's own where-builders, with only the scope: the owner is applied
  // afterwards so the owner picker can still name everyone in scope.
  const lq = { ...listQuery(req), search: '', filters: {} };
  const stageOf = (key: string) => stages.find((s) => s.key === key);
  const { where: quotationWhere } = quotationListWhere(me, lq, stages, team?.id ?? null);
  const include = {
    customer: { select: { id: true, name: true } },
    owner: { select: { id: true, name: true, ...OWNER_TEAM_SELECT.select } },
    team: TEAM_REF_SELECT,
    revisions: {
      select: { revision: true, status: true, total: true, items: { select: { group: true, amount: true, isHeading: true } } },
    },
  } satisfies Prisma.QuotationInclude;
  // The decided quotations a comparison reads: won or lost on a day inside
  // either window (the decision's Manila day; one with no decision date by
  // its expected closing).
  const windows = compareDays ? [{ from, to }, compareDays] : [];
  const decidedWhere: Prisma.QuotationWhereInput[] = windows.map((w) => ({
    OR: [
      { decidedAt: { gte: manilaDayStart(w.from), lte: manilaDayEnd(w.to) } },
      { decidedAt: null, expectedClosing: { gte: new Date(`${w.from}T00:00:00.000Z`), lte: new Date(`${w.to}T00:00:00.000Z`) } },
    ],
  }));
  const quotations = await prisma.quotation.findMany({
    where: {
      AND: [
        quotationWhere,
        {
          OR: [
            { outcome: { in: [...FORECAST_OUTCOMES] } },
            ...(decidedWhere.length ? [{ outcome: { in: ['WON', 'LOST'] as QuotationOutcome[] }, OR: decidedWhere }] : []),
          ],
        },
      ],
    },
    include,
  });
  // A group's key is the master's (`groupKey`); a quotation's lines split its value across them.
  const sharesOf = (value: number, lines: { group: string | null; amount: Prisma.Decimal | number; isHeading?: boolean }[]) => {
    const shares = groupShares(value, lines, groupKey).map((g) => ({ key: g.group === NO_GROUP ? NO_GROUP_KEY : g.key, group: g.group, value: g.value }));
    return shares.length ? shares : [{ key: NO_GROUP_KEY, group: NO_GROUP, value }];
  };
  const rows: ForecastRow[] = quotations.map((q) => {
    const decided = q.outcome === 'WON' || q.outcome === 'LOST';
    const closing = decided && q.decidedAt
      ? manilaDayKey(q.decidedAt)
      : q.expectedClosing
        ? q.expectedClosing.toISOString().slice(0, 10)
        : null;
    // In pesos: the forecast adds quotations (2026-10-17, shared/exchangeRates.ts).
    const value = inBase(quotationValue(q.revisions), q);
    const stage = quotationStage(q.outcome, false, stages);
    const probability = outcomeOdds(q.outcome, q.probability);
    return {
      kind: 'quotation',
      id: q.id,
      number: q.number,
      title: q.customer.name,
      subject: q.subject,
      customer: q.customer,
      owner: q.owner,
      stage,
      stageLabel: stageOf(stage)?.label ?? stage,
      status: q.outcome,
      probability,
      expectedClosing: closing,
      value,
      weighted: weightedOf(value, probability),
      overdue: !decided && closing !== null && closing < today,
      link: `/g-ops/quotations/${q.id}`,
      team: quotationTeamOf(q),
      groups: sharesOf(value, valueRevision(q.revisions)?.items ?? []),
    };
  });
  if (includeLeads) {
    const { where: leadWhere } = leadListWhere(me, lq, stages, team?.id ?? null);
    const leads = await prisma.lead.findMany({
      where: { AND: [leadWhere, { status: { in: [...FORECAST_LEAD_STATUSES] }, quotations: { none: {} } }] },
      include: {
        customer: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true, ...OWNER_TEAM_SELECT.select } },
      },
    });
    for (const l of leads) {
      const closing = l.expectedClosing ? l.expectedClosing.toISOString().slice(0, 10) : null;
      const value = num(l.estimatedValue);
      const stage = leadStage(l.status, stages);
      rows.push({
        kind: 'lead',
        id: l.id,
        number: l.number,
        title: l.customer?.name ?? l.companyName,
        subject: l.description ? l.description.split('\n')[0] : null,
        customer: l.customer,
        owner: { id: l.assignedTo.id, name: l.assignedTo.name },
        stage,
        stageLabel: stageOf(stage)?.label ?? stage,
        status: l.status,
        probability: l.probability,
        expectedClosing: closing,
        value,
        weighted: weightedOf(value, l.probability),
        overdue: closing !== null && closing < today,
        link: `/g-ops/leads/${l.id}`,
        // A lead counts under its assignee's team, and under no group: it has no lines yet.
        team: l.assignedTo.employee?.industry ?? null,
        groups: [{ key: NO_GROUP_KEY, group: NO_GROUP, value }],
      });
    }
  }

  const people = [...new Map(rows.map((r) => [r.owner.id, r.owner])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const groupsWanted = new Set(groups.map((g) => (g === 'none' ? NO_GROUP_KEY : g)));
  const chosen = rows
    .filter((r) => !ownerIds.length || ownerIds.includes(r.owner.id))
    .filter((r) => !teamIds.length || teamIds.includes(r.team?.id ?? NO_TEAM_ID))
    // A group filter keeps the quotations with a line in any ticked group,
    // and only those groups' shares of each, summed: the OMEGA AIR forecast
    // is the OMEGA AIR money.
    .flatMap((r): ForecastRow[] => {
      if (!groupsWanted.size) return [r];
      const shares = r.groups.filter((g) => groupsWanted.has(g.key));
      if (!shares.length) return [];
      const value = shares.reduce((t, g) => t + Math.round(g.value * 100), 0) / 100;
      return [{ ...r, value, weighted: weightedOf(value, r.probability), groups: shares }];
    });
  // A decided row belongs to the window it was decided in; open rows are read by both.
  const inWindow = (r: ForecastRow, w: { from: string; to: string }) =>
    !(r.status === 'WON' || r.status === 'LOST') || (r.expectedClosing !== null && r.expectedClosing >= w.from && r.expectedClosing <= w.to);
  const ownerNames = ownerIds.map((id) => people.find((p) => p.id === id)?.name ?? 'one person');
  const teamNames = teamIds.map((id) => (id === NO_TEAM_ID ? 'no team' : teamRows.find((t) => t.id === id)?.code ?? 'one team'));
  const groupNames = groups.map((g) => (g === 'none' ? NO_GROUP : groupRows.find((r) => r.key === g)?.name ?? g));
  const filters = [
    preset ? RANGE_PRESET_LABELS[preset].toLowerCase() : null,
    lq.scope === 'mine' ? 'mine only' : lq.scope === 'team' ? 'my team' : null,
    ownerIds.length ? `${ownerIds.length > 1 ? 'owners' : 'owner'} ${namesOf(ownerNames)}` : null,
    teamIds.length ? `${teamIds.length > 1 ? 'teams' : 'team'} ${namesOf(teamNames)}` : null,
    groups.length ? `${groups.length > 1 ? 'product groups' : 'product group'} ${namesOf(groupNames)}` : null,
    includeLeads ? 'leads without a quotation included' : null,
    compareDays ? `compared with ${listDay(compareDays.from)} to ${listDay(compareDays.to)}, won and lost quotations included` : null,
  ].filter((f): f is string => !!f);

  let forecast = buildForecast({ period, from, to, today, rows: compareDays ? chosen.filter((r) => inWindow(r, { from, to })) : chosen });
  let compare: ForecastCompare | null = null;
  if (compareDays && compareMode) {
    const previous = buildForecast({ period, ...compareDays, today, rows: chosen.filter((r) => inWindow(r, compareDays!)) });
    ({ forecast, compare } = compareForecasts(forecast, previous, compareMode));
  }
  return {
    forecast,
    compare,
    stages: stages.map((s) => ({ key: s.key, label: s.label, color: s.color })),
    people,
    includeLeads,
    scope: lq.scope,
    ownerIds,
    filters,
    preset,
    teamIds,
    groups,
    teams,
    groupChoices: activeGroups.map((g) => ({ key: g.key, name: g.name })),
  };
}

/** The groups a Forecast lists, in order, each with the label the page and the paper print. */
function forecastGroups(
  f: Forecast,
  day: (key: string) => string = (key) => key,
): { label: string; group: { rows: ForecastRow[]; count: number; value: number; weighted: number; overdue: number } }[] {
  return [
    { label: `Before ${day(f.from)}`, group: f.earlier },
    ...f.buckets.map((b) => ({ label: b.label, group: b })),
    { label: `After ${day(f.to)}`, group: f.later },
    { label: 'No closing date', group: f.undated },
  ];
}

const BREAKDOWN_WORD: Record<ForecastBreakdown, string> = { owner: 'Salesperson', team: 'Team', group: 'Product group' };

/** `?by=` — the breakdown the page shows, the paper prints (salesperson unless asked). */
function breakdownOfQuery(by: unknown): ForecastBreakdown {
  return choice(typeof by === 'string' && by ? by : undefined, FORECAST_BREAKDOWNS, 'Breakdown', (b) => BREAKDOWN_WORD[b]) ?? 'owner';
}

/**
 * The breakdown on paper: one row per line, its weighted figure in each
 * period when the window holds six or fewer (they fit across the page),
 * else the window as one figure beside before, after and undated.
 */
function breakdownSection(f: Forecast, by: ForecastBreakdown, currency: string, compare: ForecastCompare | null): PdfSection {
  const lines = by === 'owner' ? f.byOwner : by === 'team' ? f.byTeam : f.byGroup;
  // With a comparison the window is one column beside the compared window's and the change.
  const perPeriod = !compare && f.buckets.length <= 6;
  const money = (n: number) => (n ? formatAmount(n) : '—');
  const head = [
    BREAKDOWN_WORD[by],
    by === 'group' ? 'Quotations' : 'Deals',
    ...(perPeriod ? f.buckets.map((b) => b.label) : ['In the window']),
    ...(compare ? ['Previous', 'Change'] : []),
    'Before',
    'After',
    'No date',
    `Value (${currency})`,
    `Weighted (${currency})`,
  ];
  return {
    kind: 'table',
    title: `By ${BREAKDOWN_WORD[by].toLowerCase()} — weighted (${currency})`,
    head,
    align: ['left', ...head.slice(1).map(() => 'right' as const)],
    rows: lines.map((l) => [
      l.hint ? { title: l.name, body: l.hint } : l.name,
      String(l.count),
      ...(perPeriod ? f.buckets.map((b) => money(l.periods[b.key]?.weighted ?? 0)) : [money(l.window.weighted)]),
      ...(compare ? comparedCells(compare.lines[by][l.id]?.previous, compare.lines[by][l.id]?.change) : []),
      money(l.earlier.weighted),
      money(l.later.weighted),
      money(l.undated.weighted),
      formatAmount(l.value),
      formatAmount(l.weighted),
    ]),
  };
}

/** "+1,234.00 (+12.5%)", "−500.00", "new" — a weighted change as the paper and the CSV print it. */
function changeWords(change: ForecastChange | null | undefined): string {
  if (!change) return '';
  if (change.weighted === 0) return '0.00';
  const sign = change.weighted > 0 ? '+' : '−';
  const pct = change.weightedPct === null ? ' (new)' : ` (${change.weightedPct > 0 ? '+' : change.weightedPct < 0 ? '−' : ''}${Math.abs(change.weightedPct).toFixed(1)}%)`;
  return `${sign}${formatAmount(Math.abs(change.weighted))}${pct}`;
}

/** The compared window's weighted figure and the change, for a paper's row. */
function comparedCells(previous: ForecastCell | null | undefined, change: ForecastChange | null | undefined): string[] {
  return previous ? [previous.weighted ? formatAmount(previous.weighted) : '—', changeWords(change)] : ['—', ''];
}

const PERIOD_WORD: Record<ForecastPeriod, string> = { week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', year: 'Annually', range: 'Whole range' };

pipelineRoutes.get(
  '/forecast',
  require_('gops.forecast.view_all'),
  handler(async (req, res) => {
    const { forecast, ...rest } = await loadForecast(req);
    res.json({ ...forecast, ...rest, asOf: new Date().toISOString() });
  }),
);

/** The Forecast's CSV twin: one row per quotation (or lead), under its period. Audited before the bytes go out. */
pipelineRoutes.get(
  '/forecast.csv',
  require_('gops.forecast.export'),
  handler(async (req, res) => {
    const { forecast, compare } = await loadForecast(req);
    // A period's compared figures ride on each of its rows (2026-10-12), empty without a comparison.
    const pairOf = new Map(forecast.buckets.map((b, i) => [b.key, compare?.pairs[i] ?? null]));
    const rows = forecastGroups(forecast).flatMap(({ label, group }) =>
      group.rows.map((r) => {
        const pair = 'key' in group ? pairOf.get((group as { key: string }).key) ?? null : null;
        return [
        label,
        r.kind,
        r.number,
        r.title,
        r.subject ?? '',
        r.owner.name,
        r.stageLabel,
        r.probability,
        r.expectedClosing ?? '',
        r.value.toFixed(2),
        r.weighted.toFixed(2),
        r.overdue ? 'yes' : 'no',
        // Appended 2026-10-12 (columns are appended, never reordered): the team and the group split.
        r.team?.code ?? 'No team',
        r.groups.map((g) => `${g.group} ${g.value.toFixed(2)}`).join('; '),
        // Appended 2026-10-12: the compared window's figures for this row's period, and the change.
        pair?.previous?.label ?? '',
        pair?.previous ? String(pair.previous.count) : '',
        pair?.previous ? pair.previous.value.toFixed(2) : '',
        pair?.previous ? pair.previous.weighted.toFixed(2) : '',
        pair?.change ? pair.change.weighted.toFixed(2) : '',
      ];
      }),
    );
    await audit(
      {
        entityType: 'pipeline',
        entityId: 'forecast',
        action: 'EXPORTED',
        summary: `Sales forecast exported (${PERIOD_WORD[forecast.period].toLowerCase()}, ${forecast.from} to ${forecast.to}, ${rows.length} rows)`,
      },
      req,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sales-forecast.csv"');
    res.send(
      toCsv(
        ['Period', 'Kind', 'Number', 'Customer', 'Title', 'Salesperson', 'Stage', 'Probability %', 'Expected closing', 'Value', 'Weighted', 'Overdue', 'Team', 'Product groups', 'Compared period', 'Previous count', 'Previous value', 'Previous weighted', 'Change (weighted)'],
        rows,
      ),
    );
  }),
);

/** The Forecast on paper: the periods, then each period's quotations. Audited. */
pipelineRoutes.get(
  '/forecast.pdf',
  require_('gops.forecast.export'),
  handler(async (req, res) => {
    const { forecast, filters, compare } = await loadForecast(req);
    const currency = await companyCurrency();
    // A list's dates are MM/DD/YYYY (rule 6), the window's edges included.
    const all = forecastGroups(forecast, listDay);
    const groups = all.filter(({ group }) => group.count > 0);
    const pairOf = new Map(forecast.buckets.map((b, i) => [b.key, compare?.pairs[i] ?? null]));
    const sections: PdfSection[] = [
      {
        kind: 'table',
        title: `By period — ${PERIOD_WORD[forecast.period].toLowerCase()}${compare ? ` — against ${compare.label.toLowerCase()}` : ''}`,
        head: [
          'Period',
          'Quotations',
          `Value (${currency})`,
          `Weighted (${currency})`,
          ...(compare ? ['Previous period', `Previous weighted (${currency})`, 'Change'] : []),
          'Past closing',
        ],
        align: ['left', 'right', 'right', 'right', ...(compare ? (['left', 'right', 'right'] as const) : []), 'right'],
        rows: all
          .filter(({ group }, i) => group.count > 0 || (i > 0 && i < all.length - 2))
          .map(({ label, group }) => {
            const pair = 'key' in group ? pairOf.get((group as { key: string }).key) ?? null : null;
            return [
              label,
              String(group.count),
              formatAmount(group.value),
              formatAmount(group.weighted),
              ...(compare ? [pair?.previous?.label ?? '', ...comparedCells(pair?.previous, pair?.change)] : []),
              String(group.overdue),
            ];
          }),
      },
      // The money block: the window, then everything open — the grand total,
      // the one bold row, last.
      {
        kind: 'totals',
        rows: [
          { label: `In the window (${forecast.inWindow.count})`, value: formatMoney(forecast.inWindow.value, currency) },
          { label: 'In the window, weighted', value: formatMoney(forecast.inWindow.weighted, currency) },
          ...(compare
            ? [
                {
                  label: `${compare.label}, weighted (${listDay(compare.from)} to ${listDay(compare.to)})`,
                  value: formatMoney(compare.inWindow.previous.weighted, currency),
                },
                { label: 'Change, weighted', value: changeWords(compare.inWindow.change) },
              ]
            : []),
          { label: 'Everything open, weighted', value: formatMoney(forecast.totals.weighted, currency) },
          { label: `Everything open (${forecast.totals.count})`, value: formatMoney(forecast.totals.value, currency), bold: true },
        ],
      },
      breakdownSection(forecast, breakdownOfQuery(req.query.by), currency, compare),
      ...groups.map(
        ({ label, group }): PdfSection => ({
          kind: 'table',
          title: `${label} — ${group.count} · ${formatMoney(group.value, currency)} · weighted ${formatMoney(group.weighted, currency)}`,
          head: ['Number', 'Quotation and customer', 'Owner', 'Stage', 'Probability', 'Closing', `Value (${currency})`, `Weighted (${currency})`],
          align: ['left', 'left', 'left', 'left', 'right', 'left', 'right', 'right'],
          rows: group.rows.map((r) => [
            r.number,
            { title: r.subject ?? r.title, body: r.subject ? r.title : undefined },
            r.owner.name,
            r.stageLabel,
            `${r.probability}%`,
            r.expectedClosing ? `${listDay(r.expectedClosing)}${r.overdue ? '\npast closing' : ''}` : '',
            formatAmount(r.value),
            formatAmount(r.weighted),
          ]),
        }),
      ),
    ];
    const pdf = await renderDocument({
      title: 'Sales Forecast',
      date: new Date(),
      reference: `${PERIOD_WORD[forecast.period]}, ${listDay(forecast.from)} to ${listDay(forecast.to)}${filters.length ? ` — ${filters.join(' · ')}` : ''}`,
      // Eight columns under each period: landscape, as the leads list.
      landscape: true,
      sections,
    });
    await audit(
      {
        entityType: 'pipeline',
        entityId: 'forecast',
        action: 'EXPORTED',
        summary: `Sales forecast printed (${PERIOD_WORD[forecast.period].toLowerCase()}, ${forecast.from} to ${forecast.to})`,
      },
      req,
    );
    sendListPdf(res, pdf, 'sales-forecast.pdf');
  }),
);
