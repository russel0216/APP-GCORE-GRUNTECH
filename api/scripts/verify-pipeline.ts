/**
 * Sales board verification — the HTTP half.
 *
 *   npx tsx scripts/verify-pipeline.ts      (the API must be running)
 *
 * The board's arithmetic and move rules are pure functions in
 * src/shared/pipeline.ts and are proved in verify-sales.ts without a server.
 * What only HTTP can prove lives here:
 *
 *   · The board reconciles with Sales Analytics to the centavo. Two screens
 *     disagreeing about the pipeline is the bug Phase 9 warns about.
 *   · The move rules are on the ROUTES, not only in the board — a draft-only
 *     quotation cannot be PATCHed to WON from anywhere.
 *   · A lead with a quotation is one card, not two.
 *   · The CSV twin is audited before the bytes go out, and both reads are
 *     guarded by gops.pipeline.*.
 *   · The lead → quotation hand-off takes the lead's customer, and the number
 *     preview is the number the author's next quotation will actually get.
 *
 * Fixtures are tagged ZZPIPE and removed at the start and the end.
 */

import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/prisma';
import { env } from '../src/env';
import { signToken } from '../src/auth/middleware';
import { nextNumber, previewNext } from '../src/shared/numbering';
import { probabilityAfterMove, stageProbability } from '../src/shared/pipeline';
import { isBold, pdfRuns, pdfText, printed } from './lib/paper';
import { ownRoutesBack, seededRoutes } from './lib/routes';
import { manilaDate } from '../src/shared/day';

if (env.isProduction) {
  console.error('Refusing to run against a production database.');
  process.exit(1);
}

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const TAG = 'ZZPIPE';
const BASE = `http://localhost:${env.port}/api`;
const D = (v: number) => new Prisma.Decimal(v);
const cents = (a: number, b: number) => Math.abs(a - b) < 0.005;

// ── Fixtures ─────────────────────────────────────────────────────────────────

async function cleanup() {
  // The install's own approval routes back (scripts/lib/routes.ts).
  await ownRoutesBack();
  await prisma.salesActivity.deleteMany({
    where: {
      OR: [
        { subject: { startsWith: TAG } },
        { lead: { companyName: { startsWith: TAG } } },
        { quotation: { subject: { startsWith: TAG } } },
      ],
    },
  });
  await prisma.salesOrder.deleteMany({ where: { quotation: { subject: { startsWith: TAG } } } });
  await prisma.quotation.deleteMany({ where: { subject: { startsWith: TAG } } });
  await putStagesBack();
  await prisma.costing.deleteMany({ where: { title: { startsWith: TAG } } });
  await prisma.lead.deleteMany({ where: { companyName: { startsWith: TAG } } });
  await prisma.customer.deleteMany({ where: { name: { startsWith: TAG } } });
  await prisma.employee.deleteMany({ where: { employeeNo: { startsWith: TAG } } });
  await prisma.numberSequence.deleteMany({ where: { documentType: { startsWith: TAG } } });

  const users = await prisma.user.findMany({
    where: { email: { endsWith: '@verifyp.local' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await prisma.approvalAction.deleteMany({ where: { approverId: { in: ids } } });
    await prisma.approvalRequest.deleteMany({ where: { requesterId: { in: ids } } });
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.savedFilter.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.role.deleteMany({ where: { key: { startsWith: 'zzpipe_' } } });
}

/** A role holding exactly the permissions named (the verify-hr.ts pattern). */
async function makeRole(key: string, name: string, permissionKeys: string[]) {
  const permissions = await prisma.permission.findMany({
    where: { key: { in: permissionKeys } },
    select: { id: true, key: true },
  });
  if (permissions.length !== permissionKeys.length) {
    const found = new Set(permissions.map((p) => p.key));
    throw new Error(`Unknown permission(s): ${permissionKeys.filter((k) => !found.has(k)).join(', ')}`);
  }
  return prisma.role.create({
    data: { key, name, permissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
  });
}

async function makeUser(name: string, email: string, roleIds: string[]) {
  return prisma.user.create({
    data: {
      name,
      email,
      passwordHash: await bcrypt.hash('x', 10),
      roles: { create: roleIds.map((roleId) => ({ roleId })) },
    },
  });
}

interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  text: string;
  contentType: string;
}

async function http(token: string, method: string, path: string, body?: unknown): Promise<HttpResult> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed, text, contentType: res.headers.get('content-type') ?? '' };
}

async function apiReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

const errorOf = (r: HttpResult) => String(r.body.error ?? r.text).toLowerCase();

interface BoardCard {
  ref: string;
  kind: string;
  id: string;
  column: string;
  stage: string;
  canMove: boolean;
  allowedTargets: string[];
}
interface BoardBody {
  kpis: { openQuotes: number; quotedValue: number; weightedValue: number };
  window: { decidedWithinDays: number };
  stages: { key: string; label: string; probability: number | null; inActiveList: boolean; color: string }[];
  columns: { key: string; count: number; value: number; cards: BoardCard[] }[];
}

/*
  An administrator's stage settings (Admin › Pipeline Stages) are set aside
  for the run and put back by cleanup(), which also runs first.
*/
const STAGES_KEY = 'pipeline.stages';
const STAGES_STASH = `${STAGES_KEY}.__verify__`;

async function setStagesAside() {
  const row = await prisma.setting.findUnique({ where: { key: STAGES_KEY } });
  if (!row) return;
  await prisma.$transaction([
    prisma.setting.upsert({
      where: { key: STAGES_STASH },
      create: { key: STAGES_STASH, value: row.value as Prisma.InputJsonValue, description: row.description },
      update: { value: row.value as Prisma.InputJsonValue, description: row.description },
    }),
    prisma.setting.delete({ where: { key: STAGES_KEY } }),
  ]);
}

async function putStagesBack() {
  const stash = await prisma.setting.findUnique({ where: { key: STAGES_STASH } });
  if (!stash) {
    return;
  }
  await prisma.$transaction([
    prisma.setting.upsert({
      where: { key: STAGES_KEY },
      create: { key: STAGES_KEY, value: stash.value as Prisma.InputJsonValue, description: stash.description },
      update: { value: stash.value as Prisma.InputJsonValue, description: stash.description },
    }),
    prisma.setting.delete({ where: { key: STAGES_STASH } }),
  ]);
}

// ── The run ──────────────────────────────────────────────────────────────────

async function main() {
  console.log('\nG-CORE sales board verification\n');
  await cleanup();
  // The SEEDED approval routes for the run, whatever the install's are.
  await seededRoutes();

  if (!(await apiReachable())) {
    failed += 1;
    console.log(
      `  ✗ the API is not reachable at ${BASE} — the board was NOT verified.\n` +
        '      Start it with "npm run dev" in api/ and run this script again.',
    );
    await cleanup();
    return;
  }

  const boardRole = await makeRole('zzpipe_board', 'Verify board manager', [
    'gops.pipeline.view_all',
    'gops.pipeline.export',
    'gops.forecast.view_all',
    'gops.forecast.export',
    'gops.leads.view_all',
    'gops.leads.edit_all',
    'gops.leads.edit_own',
    'gops.quotations.view_all',
    'gops.quotations.edit_all',
    'gops.quotations.edit_own',
    'gops.quotations.create',
    'gops.calendar.view_all',
    'gops.calendar.create',
    'gops.calendar.edit_own',
    'gops.calendar.delete',
    'insights.pipeline.view_all',
    'gops.sales_orders.create',
    'gops.sales_orders.view_own',
    'gops.dashboard.view_all',
  ]);
  const stageAdminRole = await makeRole('zzpipe_admin', 'Verify stage administrator', ['admin.pipeline_stages.view_all', 'admin.pipeline_stages.edit_all']);
  await setStagesAside();
  const plainRole = await makeRole('zzpipe_plain', 'Verify salesperson without the board', [
    'gops.quotations.view_own',
    'gops.quotations.edit_own',
    'gops.quotations.create',
  ]);
  const manager = await makeUser('Verify Board Manager', 'board@verifyp.local', [boardRole.id]);
  const stageAdmin = await makeUser('Verify Stage Admin', 'stages@verifyp.local', [stageAdminRole.id]);
  const stageAdminToken = signToken(stageAdmin.id, stageAdmin.email);
  const seller = await makeUser('Verify Plain Seller', 'plain@verifyp.local', [plainRole.id]);
  await prisma.employee.create({
    data: { employeeNo: `${TAG}-EMP-2026-0007`, firstName: 'Verify', lastName: `${TAG} Manager`, userId: manager.id },
  });
  const managerToken = signToken(manager.id, manager.email);
  const sellerToken = signToken(seller.id, seller.email);

  const customer = await prisma.customer.create({
    data: { code: `${TAG}-C1`, name: `${TAG} Medical Centre`, createdById: manager.id },
  });
  const site = await prisma.customerSite.create({
    data: { customerId: customer.id, name: `${TAG} Main campus` },
  });

  const newQuotation = async (
    subject: string,
    outcome: 'OPEN' | 'SUBMITTED' | 'NEGOTIATION',
    revisions: { revision: number; status: 'DRAFT' | 'APPROVED'; total: number }[],
    extra: { ownerId?: string; leadId?: string; probability?: number } = {},
  ) =>
    prisma.quotation.create({
      data: {
        number: await nextNumber('quotation', prisma, { ownerId: extra.ownerId ?? manager.id }),
        customerId: customer.id,
        leadId: extra.leadId ?? null,
        ownerId: extra.ownerId ?? manager.id,
        subject: `${TAG} ${subject}`,
        outcome,
        probability: extra.probability ?? 40,
        revisions: {
          create: revisions.map((r) => ({
            revision: r.revision,
            status: r.status,
            vatRate: D(0.12),
            subtotal: D(r.total),
            total: D(r.total),
          })),
        },
      },
    });

  // A lead at NEGOTIATION whose quotation is at NEGOTIATION — ONE card.
  const quotedLead = await prisma.lead.create({
    data: {
      number: await nextNumber('lead'),
      companyName: `${TAG} Medical Centre`,
      customerId: customer.id,
      siteId: site.id,
      status: 'NEGOTIATION',
      assignedToId: manager.id,
      createdById: manager.id,
      estimatedValue: D(9_999_999),
      probability: 70,
      expectedClosing: new Date('2026-12-15'),
    },
  });
  const negotiating = await newQuotation(
    'Negotiated plant',
    'NEGOTIATION',
    [
      { revision: 0, status: 'APPROVED', total: 1_344_000.37 },
      { revision: 1, status: 'DRAFT', total: 1_500_000 },
    ],
    { leadId: quotedLead.id, probability: 33 },
  );
  const draftOnly = await newQuotation('Draft only', 'SUBMITTED', [{ revision: 0, status: 'DRAFT', total: 250_000.11 }], {
    probability: 17,
  });
  const sellersOwn = await newQuotation('Seller owned', 'OPEN', [{ revision: 0, status: 'DRAFT', total: 77_777.77 }], {
    ownerId: seller.id,
  });

  // A lead with no quotation, and one with no customer on file.
  const bareLead = await prisma.lead.create({
    data: {
      number: await nextNumber('lead'),
      companyName: `${TAG} Bare Lead`,
      customerId: customer.id,
      siteId: site.id,
      status: 'QUALIFIED',
      assignedToId: manager.id,
      createdById: manager.id,
      estimatedValue: D(400_000),
      probability: 20,
      expectedClosing: new Date('2026-11-20'),
      description: 'Two PSA oxygen generators\nwith manifold',
    },
  });
  const unlinkedLead = await prisma.lead.create({
    data: {
      number: await nextNumber('lead'),
      companyName: `${TAG} Not On File`,
      status: 'NEW',
      assignedToId: manager.id,
      createdById: manager.id,
    },
  });

  // ── 1. The board reconciles with Sales Analytics ────────────────────────
  console.log('The board and Sales Analytics agree');

  /*
    Other verify scripts may be creating quotations at the same moment, so the
    two reads are taken together and retried a couple of times before a
    difference is called a failure.
  */
  let board: HttpResult | null = null;
  let insights: HttpResult | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    [board, insights] = await Promise.all([
      http(managerToken, 'GET', '/pipeline'),
      http(managerToken, 'GET', '/insights/pipeline'),
    ]);
    const k = (board.body as unknown as BoardBody).kpis;
    const t = insights.body.totals as { openQuotations: number; openValue: number; weightedValue: number } | undefined;
    if (k && t && k.openQuotes === t.openQuotations && cents(k.quotedValue, t.openValue) && cents(k.weightedValue, t.weightedValue)) break;
  }
  check('GET /pipeline answers the board manager', board!.status === 200, `${board!.status} ${board!.text.slice(0, 120)}`);
  check('GET /insights/pipeline answers too', insights!.status === 200, `${insights!.status}`);
  const kpis = (board!.body as unknown as BoardBody).kpis;
  const totals = insights!.body.totals as { openQuotations: number; openValue: number; weightedValue: number };
  check(
    'open quotes on the board = open quotations in Sales Analytics',
    kpis.openQuotes === totals.openQuotations,
    `${kpis.openQuotes} vs ${totals.openQuotations}`,
  );
  check(
    'quoted value on the board = open value in Sales Analytics, to the centavo',
    cents(kpis.quotedValue, totals.openValue),
    `${kpis.quotedValue} vs ${totals.openValue}`,
  );
  check(
    'weighted value on the board = weighted value in Sales Analytics, to the centavo',
    cents(kpis.weightedValue, totals.weightedValue),
    `${kpis.weightedValue} vs ${totals.weightedValue}`,
  );

  // ── 2. One card per deal ─────────────────────────────────────────────────
  console.log('\nWhat is a card');
  const searched = await http(managerToken, 'GET', `/pipeline?search=${encodeURIComponent(TAG)}`);
  const sb = searched.body as unknown as BoardBody;
  const cards = sb.columns.flatMap((c) => c.cards);
  check(
    'the board has no "This month forecast" column any more (2026-10-13, the owner\'s call — the Forecast menu does it)',
    !('forecast' in (searched.body as Record<string, unknown>)) && !sb.columns.some((c) => c.key === 'FORECAST'),
    Object.keys(searched.body as Record<string, unknown>).join(),
  );
  check(
    'a lead with a quotation is not a card',
    !cards.some((c) => c.ref === `lead:${quotedLead.id}`),
  );
  const negCard = cards.find((c) => c.ref === `quotation:${negotiating.id}`);
  check('its quotation is, in Negotiation', negCard?.column === 'NEGOTIATION', negCard?.column);
  const negColumn = sb.columns.find((c) => c.key === 'NEGOTIATION')!;
  check(
    "the column is valued at the APPROVED revision, not the lead's estimate or the later draft",
    cents(negColumn.value, 1_344_000.37),
    String(negColumn.value),
  );
  const bareCard = cards.find((c) => c.ref === `lead:${bareLead.id}`);
  check('a lead with no quotation is a card in its own stage', bareCard?.column === 'QUALIFIED', bareCard?.column);
  check(
    'the manager may move it, and never onto a quotation stage',
    !!bareCard?.canMove && !bareCard.allowedTargets.includes('WON') && !bareCard.allowedTargets.includes('NEGOTIATION'),
    JSON.stringify(bareCard?.allowedTargets),
  );
  const draftCard = cards.find((c) => c.ref === `quotation:${draftOnly.id}`);
  check(
    'a draft-only quotation is not offered WON',
    !!draftCard && !draftCard.allowedTargets.includes('WON'),
    JSON.stringify(draftCard?.allowedTargets),
  );
  const clamped = await http(managerToken, 'GET', '/pipeline?decidedWithinDays=5000');
  check(
    'the Won/Lost window is clamped to two years',
    (clamped.body as unknown as BoardBody).window?.decidedWithinDays === 730,
    JSON.stringify(clamped.body.window),
  );

  // ── 3. The CSV twin and the guards ───────────────────────────────────────
  console.log('\nExport and guards');
  const since = new Date();
  const csv = await http(managerToken, 'GET', `/pipeline/board.csv?search=${encodeURIComponent(TAG)}`);
  check('the CSV twin answers 200 text/csv', csv.status === 200 && csv.contentType.startsWith('text/csv'), `${csv.status} ${csv.contentType}`);
  check('it carries the header row and the tagged cards', csv.text.startsWith('Column,Kind,Number') && csv.text.includes(negotiating.number));
  const exported = await prisma.auditLog.findFirst({
    where: { entityType: 'pipeline', action: 'EXPORTED', actorId: manager.id, at: { gte: since } },
  });
  check('the export left an audit row', !!exported);

  const denied = await http(sellerToken, 'GET', '/pipeline');
  check('GET /pipeline without gops.pipeline.view_all is 403', denied.status === 403, `${denied.status}`);
  const deniedCsv = await http(sellerToken, 'GET', '/pipeline/board.csv');
  check('and the CSV without gops.pipeline.export is 403', deniedCsv.status === 403, `${deniedCsv.status}`);

  // ── 3b. The Forecast reconciles with the quotation list ──────────────────
  console.log('\nThe Forecast');
  await prisma.quotation.update({ where: { id: negotiating.id }, data: { expectedClosing: new Date('2026-12-15T00:00:00Z') } });
  await prisma.quotation.update({ where: { id: draftOnly.id }, data: { expectedClosing: new Date('2026-11-03T00:00:00Z') } });
  // The manager's own deals only, so other people's quotations on this
  // database never enter the arithmetic. bareLead closes 2026-11-20 at 400,000 × 20%.
  const fcQuery = `period=month&from=2026-11-01&to=2026-12-31&scope=all&ownerId=${manager.id}`;
  const fc = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}`);
  interface FcBucket { key: string; count: number; value: number; weighted: number; overdue: number; rows: { number: string; kind: string }[] }
  interface FcBody { buckets: FcBucket[]; inWindow: { count: number; value: number; weighted: number }; totals: { count: number }; undated: { count: number }; people: { id: string }[] }
  const fcBody = fc.body as unknown as FcBody;
  check('GET /pipeline/forecast answers the board manager', fc.status === 200, `${fc.status} ${fc.text.slice(0, 120)}`);
  check('November and December are its two buckets', fcBody.buckets?.map((b) => b.key).join() === '2026-11,2026-12', fcBody.buckets?.map((b) => b.key).join());
  const nov = fcBody.buckets?.find((b) => b.key === '2026-11');
  const dec = fcBody.buckets?.find((b) => b.key === '2026-12');
  check(
    'the draft-only quotation closes in November at its draft total × 17%',
    nov?.count === 1 && nov.rows[0].number === draftOnly.number && cents(nov.value, 250_000.11) && cents(nov.weighted, 42_500.02),
    JSON.stringify(nov),
  );
  check(
    'the negotiated plant closes in December at its APPROVED revision × 33%',
    dec?.count === 1 && cents(dec.value, 1_344_000.37) && cents(dec.weighted, 443_520.12),
    JSON.stringify(dec),
  );
  // Reconciliation: a bucket's value is what the quotation list says for the
  // same closing dates — the three open outcomes, summed.
  let listCount = 0;
  let listCents = 0;
  for (const outcome of ['OPEN', 'SUBMITTED', 'NEGOTIATION']) {
    const l = await http(managerToken, 'GET', `/quotations?closingFrom=2026-11-01&closingTo=2026-11-30&scope=all&ownerId=${manager.id}&outcome=${outcome}`);
    const s = l.body.summary as { count: number; value: number };
    listCount += s.count;
    listCents += Math.round(s.value * 100);
  }
  check('November reconciles with the quotation list filtered to the same closing dates', nov?.count === listCount && Math.round((nov?.value ?? 0) * 100) === listCents, `${nov?.count}/${nov?.value} vs ${listCount}/${listCents / 100}`);
  const fcLeads = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&leads=true`);
  const novLeads = (fcLeads.body as unknown as FcBody).buckets.find((b) => b.key === '2026-11');
  check(
    'with leads included, the bare lead joins November at its estimate × 20%',
    novLeads?.count === 2 && novLeads.rows.some((r) => r.kind === 'lead' && r.number === bareLead.number) && cents(novLeads.value, 650_000.11) && cents(novLeads.weighted, 122_500.02),
    JSON.stringify(novLeads),
  );
  const fcCsv = await http(managerToken, 'GET', `/pipeline/forecast.csv?${fcQuery}`);
  check('the CSV twin answers text/csv with a Period column first', fcCsv.status === 200 && fcCsv.contentType.startsWith('text/csv') && fcCsv.text.includes('Period,Kind,Number') && fcCsv.text.includes(draftOnly.number), `${fcCsv.status}`);
  const fcExported = await prisma.auditLog.findFirst({ where: { entityType: 'pipeline', entityId: 'forecast', action: 'EXPORTED', actorId: manager.id, at: { gte: since } } });
  check('and is audited before the bytes go out', !!fcExported);
  const fcPdf = await http(managerToken, 'GET', `/pipeline/forecast.pdf?${fcQuery}`);
  check('the Forecast prints', fcPdf.status === 200 && fcPdf.contentType.startsWith('application/pdf'), `${fcPdf.status} ${fcPdf.contentType}`);
  const fcBad = await http(managerToken, 'GET', '/pipeline/forecast?period=daily');
  check('an unknown period is a 400', fcBad.status === 400 && errorOf(fcBad).includes('week, month, quarter or year'), `${fcBad.status}`);
  const fcBadDay = await http(managerToken, 'GET', '/pipeline/forecast?period=month&from=2026-13-01');
  check('a malformed date is a 400', fcBadDay.status === 400, `${fcBadDay.status}`);

  // The breakdowns, the date range and the two filters (2026-10-12).
  interface FcCell { count: number; value: number; weighted: number }
  interface FcLine extends FcCell { id: string; name: string; periods: Record<string, FcCell>; earlier: FcCell; later: FcCell; undated: FcCell }
  interface FcFull extends FcBody { from: string; to: string; today: string; preset: string | null; byOwner: FcLine[]; byTeam: FcLine[]; byGroup: FcLine[]; totals: { count: number; value: number; weighted: number } }
  const full = fc.body as unknown as FcFull;
  const centsOf = (n: number) => Math.round(n * 100);
  const sums = (lines: FcLine[]) => lines.reduce((t, l) => t + centsOf(l.value), 0);
  check(
    'by salesperson: the manager is the one line, and their November cell is November',
    full.byOwner?.length === 1 && full.byOwner[0].id === manager.id && centsOf(full.byOwner[0].periods['2026-11'].value) === centsOf(nov?.value ?? -1),
    JSON.stringify(full.byOwner?.map((l) => [l.name, l.periods])),
  );
  check(
    'by team and by product group, the lines add up to everything in view',
    sums(full.byTeam) === centsOf(full.totals.value) && sums(full.byGroup) === centsOf(full.totals.value),
    `${sums(full.byTeam)} ${sums(full.byGroup)} ${centsOf(full.totals.value)}`,
  );
  const someGroup = full.byGroup?.[0];
  const byGroupFc = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&group=${encodeURIComponent(someGroup?.id || 'none')}`);
  const grouped = byGroupFc.body as unknown as FcFull;
  check(
    'a product group filter shows only that group’s share of each quotation',
    byGroupFc.status === 200 && centsOf(grouped.totals.value) === centsOf(someGroup?.value ?? -1) && grouped.byGroup.length === 1,
    `${byGroupFc.status} ${grouped.totals?.value} vs ${someGroup?.name} ${someGroup?.value}`,
  );
  const someTeam = full.byTeam?.[0];
  const byTeamFc = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&teamId=${encodeURIComponent(someTeam?.id ?? 'none')}`);
  check(
    'a team filter keeps that team’s deals',
    byTeamFc.status === 200 && centsOf((byTeamFc.body as unknown as FcFull).totals.value) === centsOf(someTeam?.value ?? -1),
    `${byTeamFc.status} ${byTeamFc.text.slice(0, 120)}`,
  );
  const preset = await http(managerToken, 'GET', `/pipeline/forecast?period=month&range=next-30&scope=all&ownerId=${manager.id}`);
  const presetBody = preset.body as unknown as FcFull;
  check(
    'a ready-made range runs from today: Next 30 days',
    preset.status === 200 && presetBody.preset === 'next-30' && presetBody.from === presetBody.today && presetBody.buckets[0].from === presetBody.today,
    `${preset.status} ${presetBody.from} ${presetBody.today}`,
  );
  const wholeRange = await http(managerToken, 'GET', `/pipeline/forecast?period=range&from=2026-11-01&to=2026-12-31&scope=all&ownerId=${manager.id}`);
  const wholeBody = wholeRange.body as unknown as FcFull;
  check(
    '"Whole range" is one period holding the two months',
    wholeRange.status === 200 && wholeBody.buckets.length === 1 && wholeBody.buckets[0].count === (nov?.count ?? 0) + (dec?.count ?? 0),
    `${wholeRange.status} ${JSON.stringify(wholeBody.buckets?.map((b) => [b.key, b.count]))}`,
  );
  const badRange = await http(managerToken, 'GET', '/pipeline/forecast?range=last-week');
  const badTeam = await http(managerToken, 'GET', '/pipeline/forecast?teamId=nope');
  const badGroup = await http(managerToken, 'GET', '/pipeline/forecast?group=nope');
  check('an unknown range, team or group is a 400', [badRange, badTeam, badGroup].every((r) => r.status === 400), `${badRange.status} ${badTeam.status} ${badGroup.status}`);
  check(
    'the CSV appends Team and Product groups, then the comparison’s columns',
    fcCsv.text.split('\n')[0].trim().endsWith('Overdue,Team,Product groups,Compared period,Previous count,Previous value,Previous weighted,Change (weighted)'),
    fcCsv.text.split('\n')[0],
  );
  // Tick boxes (2026-10-12): several salespeople, teams or groups at once.
  const twoOwners = await http(managerToken, 'GET', `/pipeline/forecast?period=month&from=2026-11-01&to=2026-12-31&scope=all&ownerId=${manager.id},${seller.id}`);
  const twoBody = twoOwners.body as unknown as FcFull & { ownerIds: string[] };
  check(
    'two salespeople ticked list both people’s deals',
    twoOwners.status === 200 && twoBody.ownerIds.length === 2 && [manager.id, seller.id].every((id) => twoBody.byOwner.some((l) => l.id === id)) && twoBody.byOwner.length === 2,
    `${twoOwners.status} ${JSON.stringify(twoBody.byOwner?.map((l) => l.name))}`,
  );
  const realGroup = (full as unknown as { groupChoices: { key: string }[] }).groupChoices[0]?.key;
  const twoGroups = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&group=none,${encodeURIComponent(realGroup ?? 'none')}`);
  const noGroupLine = full.byGroup.find((l) => l.id === '');
  const realLine = full.byGroup.find((l) => l.id === realGroup);
  check(
    'two product groups ticked sum the two groups’ shares, nothing else',
    twoGroups.status === 200 &&
      centsOf((twoGroups.body as unknown as FcFull).totals.value) === centsOf((noGroupLine?.value ?? 0) + (realLine?.value ?? 0)),
    `${twoGroups.status} ${(twoGroups.body as unknown as FcFull).totals?.value}`,
  );

  // The comparison (2026-10-12): won and lost quotations decided in a window join it, in full and at nothing.
  const decided = async (subject: string, outcome: 'WON' | 'LOST', total: number, decidedAt: string) =>
    prisma.quotation.create({
      data: {
        number: await nextNumber('quotation', prisma, { ownerId: manager.id }),
        customerId: customer.id,
        ownerId: manager.id,
        subject: `${TAG} ${subject}`,
        outcome,
        probability: 40,
        decidedAt: new Date(decidedAt),
        ...(outcome === 'LOST' ? { lostReason: 'verify' } : {}),
        revisions: { create: [{ revision: 0, status: 'APPROVED', vatRate: D(0.12), subtotal: D(total), total: D(total) }] },
      },
    });
  const wonLastYear = await decided('Won last November', 'WON', 500_000, '2025-11-10T04:00:00Z');
  const lostLastYear = await decided('Lost last December', 'LOST', 80_000, '2025-12-02T04:00:00Z');
  const wonThisYear = await decided('Won this November', 'WON', 100_000, '2026-11-15T04:00:00Z');
  try {
    const plain = (await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}`)).body as unknown as FcFull & { compare: unknown };
    const vsLastYear = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&compare=prev-year`);
    interface FcPair { previous: { key: string; count: number; value: number; weighted: number } | null; change: { weighted: number } | null }
    const cmpBody = vsLastYear.body as unknown as FcFull & {
      compare: { from: string; to: string; pairs: FcPair[]; inWindow: { previous: FcCell }; lines: { owner: Record<string, { previous: FcCell }> } };
    };
    const novNow = cmpBody.buckets?.find((b) => b.key === '2026-11');
    check(
      'with no comparison a decided quotation is not in the Forecast',
      plain.compare === null && !plain.buckets.some((b) => b.rows.some((r) => r.number === wonThisYear.number)),
    );
    check(
      'compared with last year: the window a year back, November against November',
      vsLastYear.status === 200 && cmpBody.compare.from === '2025-11-01' && cmpBody.compare.to === '2025-12-31' &&
        cmpBody.compare.pairs.map((p) => p.previous?.key).join() === '2025-11,2025-12',
      `${vsLastYear.status} ${JSON.stringify(cmpBody.compare ?? vsLastYear.text.slice(0, 160))}`,
    );
    check(
      'last November holds the won quotation in full; last December the lost one, valued but weighted at nothing',
      cmpBody.compare.pairs[0].previous?.count === 1 && cents(cmpBody.compare.pairs[0].previous.weighted, 500_000) &&
        cmpBody.compare.pairs[1].previous?.count === 1 && cents(cmpBody.compare.pairs[1].previous.value, 80_000) && cmpBody.compare.pairs[1].previous.weighted === 0,
      JSON.stringify(cmpBody.compare.pairs),
    );
    check(
      'this November gains the quotation won in it, at 100%, beside the open ones',
      novNow?.count === (nov?.count ?? 0) + 1 && cents(novNow.weighted, (nov?.weighted ?? 0) + 100_000) && novNow.rows.some((r) => r.number === wonThisYear.number),
      JSON.stringify(novNow && { count: novNow.count, weighted: novNow.weighted }),
    );
    check(
      'the salesperson’s line is compared with their own last year',
      cents(cmpBody.compare.lines.owner[manager.id]?.previous.weighted ?? -1, 500_000) && cents(cmpBody.compare.inWindow.previous.value, 580_000),
      JSON.stringify(cmpBody.compare.lines.owner),
    );
    const prevPeriod = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&compare=prev-period`);
    check(
      'the period before is the two months before',
      prevPeriod.status === 200 && (prevPeriod.body as unknown as typeof cmpBody).compare.from === '2026-09-01' && (prevPeriod.body as unknown as typeof cmpBody).compare.to === '2026-10-31',
      `${prevPeriod.status}`,
    );
    const custom = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&compare=custom&compareFrom=2025-11-01&compareTo=2025-11-30`);
    check('a custom comparison reads the days typed', custom.status === 200 && (custom.body as unknown as typeof cmpBody).compare.pairs[1].previous === null, `${custom.status}`);
    const customBare = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&compare=custom`);
    const badCompare = await http(managerToken, 'GET', `/pipeline/forecast?${fcQuery}&compare=last-decade`);
    check('a custom comparison without its days, or an unknown one, is a 400', customBare.status === 400 && badCompare.status === 400, `${customBare.status} ${badCompare.status}`);
    const cmpCsv = await http(managerToken, 'GET', `/pipeline/forecast.csv?${fcQuery}&compare=prev-year`);
    check('the CSV carries the compared period on its rows', cmpCsv.status === 200 && cmpCsv.text.includes('November 2025'), `${cmpCsv.status}`);
    const cmpPdf = await http(managerToken, 'GET', `/pipeline/forecast.pdf?${fcQuery}&compare=prev-year&by=team`);
    check('the paper prints the comparison', cmpPdf.status === 200 && cmpPdf.contentType.startsWith('application/pdf'), `${cmpPdf.status}`);
  } finally {
    await prisma.quotationRevision.deleteMany({ where: { quotationId: { in: [wonLastYear.id, lostLastYear.id, wonThisYear.id] } } });
    await prisma.quotation.deleteMany({ where: { id: { in: [wonLastYear.id, lostLastYear.id, wonThisYear.id] } } });
  }
  const byPdf = await http(managerToken, 'GET', `/pipeline/forecast.pdf?${fcQuery}&by=group`);
  check('the paper prints the chosen breakdown', byPdf.status === 200 && byPdf.contentType.startsWith('application/pdf'), `${byPdf.status}`);
  const fcDenied = await http(sellerToken, 'GET', '/pipeline/forecast');
  check('GET /pipeline/forecast without gops.forecast.view_all is 403', fcDenied.status === 403, `${fcDenied.status}`);

  // ── 4. The move rules are on the routes ──────────────────────────────────
  console.log('\nMove rules, over HTTP');
  const wonDraft = await http(managerToken, 'PATCH', `/quotations/${draftOnly.id}`, { outcome: 'WON' });
  check(
    'PATCH WON on a draft-only quotation is 400 and says why',
    wonDraft.status === 400 && errorOf(wonDraft).includes('approved revision'),
    `${wonDraft.status} ${errorOf(wonDraft)}`,
  );
  const lostBare = await http(managerToken, 'PATCH', `/quotations/${draftOnly.id}`, { outcome: 'LOST' });
  check(
    'PATCH LOST with no reason is 400',
    lostBare.status === 400 && errorOf(lostBare).includes('why it was lost'),
    `${lostBare.status} ${errorOf(lostBare)}`,
  );
  const wonLead = await http(managerToken, 'PATCH', `/leads/${bareLead.id}`, { status: 'WON' });
  check(
    'a lead with no quotation cannot be PATCHed to WON',
    wonLead.status === 400 && errorOf(wonLead).includes('won by its quotation'),
    `${wonLead.status} ${errorOf(wonLead)}`,
  );
  const lostLead = await http(managerToken, 'PATCH', `/leads/${bareLead.id}`, { status: 'LOST' });
  check('nor LOST without a reason', lostLead.status === 400, `${lostLead.status}`);

  const lostQuote = await http(managerToken, 'PATCH', `/quotations/${negotiating.id}`, {
    outcome: 'LOST',
    lostReason: `${TAG} price`,
  });
  check('LOST with a reason is accepted', lostQuote.status === 200, `${lostQuote.status} ${errorOf(lostQuote)}`);
  const leadAfter = await prisma.lead.findUnique({ where: { id: quotedLead.id } });
  check(
    'and the lead follows, carrying the reason',
    leadAfter?.status === 'LOST' && leadAfter.lostReason === `${TAG} price`,
    `${leadAfter?.status} / ${leadAfter?.lostReason}`,
  );
  const reopened = await http(managerToken, 'PATCH', `/quotations/${negotiating.id}`, { outcome: 'NEGOTIATION' });
  check('a lost quotation can be reopened', reopened.status === 200, `${reopened.status}`);
  const won = await http(managerToken, 'PATCH', `/quotations/${negotiating.id}`, { outcome: 'WON' });
  check('a quotation with an approved revision can be won', won.status === 200, `${won.status} ${errorOf(won)}`);

  // Who moves a status (2026-11-14, the owner's call): its owner, their Team
  // Leader or Sales Manager, the CEO, the System Administrator — never Manage
  // All by itself. The manager here holds Manage All and none of those roles.
  const moverTeam = await prisma.industry.findFirstOrThrow({ where: { isActive: true }, orderBy: { code: 'asc' } });
  const realRole = async (key: string, name: string) =>
    prisma.role.upsert({ where: { key }, create: { key, name, isSystem: false }, update: {}, select: { id: true } });
  const leader = await makeUser('Verify Team Leader', 'leader@verifyp.local', [boardRole.id, (await realRole('team_leader', 'Team Leader')).id]);
  await prisma.employee.create({
    data: { employeeNo: `${TAG}-EMP-2026-0008`, firstName: 'Verify', lastName: `${TAG} Leader`, userId: leader.id, industryId: moverTeam.id },
  });
  const chief = await makeUser('Verify Chief', 'chief@verifyp.local', [boardRole.id, (await realRole('ceo', 'CEO / President')).id]);
  const leaderToken = signToken(leader.id, leader.email);
  const chiefToken = signToken(chief.id, chief.email);
  const canMoveOf = async (token: string) => (await http(token, 'GET', `/quotations/${sellersOwn.id}`)).body.canMove;

  const byEditAll = await http(managerToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'SUBMITTED' });
  const otherTeam = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'SUBMITTED' });
  const stillOpen = await prisma.quotation.findUniqueOrThrow({ where: { id: sellersOwn.id }, select: { outcome: true } });
  check(
    'Manage All alone does not move somebody else’s quotation, nor does a Team Leader of another team — and the page says so',
    byEditAll.status === 403 && /team leader or sales manager/.test(errorOf(byEditAll)) && otherTeam.status === 403 && stillOpen.outcome === 'OPEN' &&
      (await canMoveOf(managerToken)) === false && (await canMoveOf(leaderToken)) === false,
    `${byEditAll.status} ${otherTeam.status} ${stillOpen.outcome} ${errorOf(byEditAll)} ${await canMoveOf(managerToken)} ${await canMoveOf(leaderToken)}`,
  );
  const editStill = await http(managerToken, 'PATCH', `/quotations/${sellersOwn.id}`, { probability: 41 });
  check('Manage All alone no longer edits somebody else’s quotation either (2026-11-14)', editStill.status === 403, `${editStill.status}`);
  await prisma.quotation.update({ where: { id: sellersOwn.id }, data: { teamId: moverTeam.id } });
  const boardFor = async (token: string) =>
    ((await http(token, 'GET', `/pipeline?search=${encodeURIComponent(TAG)}`)).body as unknown as BoardBody).columns
      .flatMap((c) => c.cards)
      .find((c) => c.ref === `quotation:${sellersOwn.id}`) as unknown as { canMove: boolean; allowedTargets: string[] } | undefined;
  const [cardLeader, cardManager, cardChief] = [await boardFor(leaderToken), await boardFor(managerToken), await boardFor(chiefToken)];
  check(
    'its team’s leader, the CEO and its owner may move it — the page and the board card agree; the Manage All holder’s card offers no move',
    (await canMoveOf(leaderToken)) === true && (await canMoveOf(chiefToken)) === true && (await canMoveOf(sellerToken)) === true &&
      cardLeader?.canMove === true && cardChief?.canMove === true && cardManager?.canMove === false && cardManager?.allowedTargets.length === 0,
    JSON.stringify([cardLeader?.canMove, cardManager?.canMove, cardChief?.canMove]),
  );
  // Only an approved quotation is sent (2026-11-16): the PATCH, and so the board
  // and the list's mass action, refuse Submitted and Negotiation before approval.
  const unsent = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'SUBMITTED' });
  const unsentNeg = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'NEGOTIATION' });
  const parked = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'ON_HOLD' });
  const fromHold = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'SUBMITTED' });
  const backOpen = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'OPEN' });
  check(
    'a quotation not yet approved is not sent — Submitted and Negotiation are refused, from Opportunity and from On hold alike, and its card offers neither',
    unsent.status === 400 && /approv/i.test(errorOf(unsent)) && unsentNeg.status === 400 && parked.status === 200 && fromHold.status === 400 && backOpen.status === 200 &&
      !cardLeader!.allowedTargets.includes('SUBMITTED') && !cardLeader!.allowedTargets.includes('NEGOTIATION') && cardLeader!.allowedTargets.includes('ON_HOLD'),
    `${unsent.status} ${unsentNeg.status} ${parked.status} ${fromHold.status} ${backOpen.status} ${JSON.stringify(cardLeader?.allowedTargets)}`,
  );
  await prisma.quotationRevision.updateMany({ where: { quotationId: sellersOwn.id }, data: { status: 'APPROVED' } });
  const moved = await http(leaderToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'SUBMITTED' });
  check("the team's leader may move a salesperson's quotation", moved.status === 200, `${moved.status} ${errorOf(moved)}`);
  const told = await prisma.notification.findFirst({
    where: { userId: seller.id, title: { contains: 'moved to Negotiation (submitted)' } },
  });
  check('and the salesperson is told who moved it, by the stage the board shows, with the step after it', !!told && told.title.includes(leader.name), told?.title);
  const notMine = await http(sellerToken, 'PATCH', `/quotations/${draftOnly.id}`, { outcome: 'NEGOTIATION' });
  check("a salesperson cannot move someone else's quotation", notMine.status === 403, `${notMine.status}`);

  // ── 4b. The board, the list and the quotation page say the same word ─────
  // (2026-10-08, the owner's call: "if dragged to another column, the
  // quotation also changes the status" — it always did, but the page printed
  // the fine step, Submitted, where the board printed its stage, Negotiation.)
  console.log('\nThe stage, on every screen');
  const pageAfterMove = await http(managerToken, 'GET', `/quotations/${sellersOwn.id}`);
  const pageBody = pageAfterMove.body as unknown as {
    outcome: string;
    stage: string;
    stageLabel: string;
    quotationStages: { key: string; label: string; outcomes: string[] }[];
  };
  check(
    'moved to Submitted on the board, the quotation page says Negotiation — the stage, as the board does',
    pageBody.outcome === 'SUBMITTED' && pageBody.stage === 'NEGOTIATION' && pageBody.stageLabel === 'Negotiation',
    JSON.stringify({ outcome: pageBody.outcome, stage: pageBody.stage, label: pageBody.stageLabel }),
  );
  const stagesSeen = pageBody.quotationStages?.map((s) => `${s.key}:${s.outcomes.join('+')}`).join();
  check(
    'and it names every stage a quotation can stand in, with the outcome each gathers',
    stagesSeen === 'OPPORTUNITY:OPEN,NEGOTIATION:SUBMITTED,CLOSING:NEGOTIATION,CONFIRMED:WON,COMPLETED:,LOST:LOST,HOLD:ON_HOLD',
    stagesSeen,
  );
  // A drop on Closing is a PATCH to NEGOTIATION — the board's own move.
  const dropped = await http(chiefToken, 'PATCH', `/quotations/${sellersOwn.id}`, { outcome: 'NEGOTIATION' });
  const boardNow = await http(managerToken, 'GET', `/pipeline?search=${encodeURIComponent(TAG)}`);
  const cardNow = (boardNow.body as unknown as BoardBody).columns.flatMap((c) => c.cards).find((c) => c.ref === `quotation:${sellersOwn.id}`);
  const listNow = await http(managerToken, 'GET', `/quotations?search=${encodeURIComponent(`${TAG} Seller owned`)}&scope=all`);
  const rowNow = ((listNow.body.rows ?? []) as { id: string; stage: string }[]).find((r) => r.id === sellersOwn.id);
  const pageNow = (await http(managerToken, 'GET', `/quotations/${sellersOwn.id}`)).body as unknown as { stage: string; outcome: string };
  check(
    'dropped on Closing: the board card, the list row and the quotation page all say CLOSING',
    dropped.status === 200 && cardNow?.stage === 'CLOSING' && rowNow?.stage === 'CLOSING' && pageNow.stage === 'CLOSING' && pageNow.outcome === 'NEGOTIATION',
    `${dropped.status} card ${cardNow?.stage} row ${rowNow?.stage} page ${pageNow.stage}`,
  );

  // ── Hold and Cancel (2026-10-13, the owner's call) ───────────────────────
  console.log('\nHold and Cancel');
  const heldLead = await prisma.lead.create({
    data: {
      number: await nextNumber('lead'),
      companyName: `${TAG} Held Lead`,
      customerId: customer.id,
      status: 'QUOTATION_SUBMITTED',
      assignedToId: manager.id,
      createdById: manager.id,
    },
  });
  const held = await newQuotation('Held deal', 'SUBMITTED', [{ revision: 0, status: 'APPROVED', total: 123_456.78 }], { leadId: heldLead.id });
  const holdIt = await http(managerToken, 'PATCH', `/quotations/${held.id}`, { outcome: 'ON_HOLD' });
  const heldBoard = (await http(managerToken, 'GET', `/pipeline?search=${encodeURIComponent(`${TAG} Held deal`)}`)).body as unknown as BoardBody;
  const heldCard = heldBoard.columns.flatMap((c) => c.cards).find((c) => c.ref === `quotation:${held.id}`) as
    | (BoardBody['columns'][number]['cards'][number] & { allowedTargets: string[] })
    | undefined;
  const heldPage = (await http(managerToken, 'GET', `/quotations/${held.id}`)).body as unknown as { stage: string; stageLabel: string };
  check(
    'Put on hold: the quotation stands in On hold on the board and its page, and its lead is on hold with it',
    holdIt.status === 200 && heldCard?.column === 'ON_HOLD' && heldCard?.stage === 'HOLD' && heldPage.stage === 'HOLD' &&
      heldPage.stageLabel === 'On hold' && (await prisma.lead.findUnique({ where: { id: heldLead.id } }))?.status === 'ON_HOLD',
    `${holdIt.status} ${heldCard?.column} ${heldCard?.stage} ${heldPage.stage}`,
  );
  check(
    'a held quotation goes back to an open stage or to Lost — never straight to Won',
    !!heldCard && heldCard.allowedTargets.includes('SUBMITTED') && heldCard.allowedTargets.includes('LOST') && !heldCard.allowedTargets.includes('WON'),
    heldCard?.allowedTargets.join(),
  );
  check(
    'a held quotation is not in the open figures: no weighted value, not an open quote',
    heldBoard.kpis.openQuotes === 0,
    JSON.stringify(heldBoard.kpis.openQuotes),
  );
  const resumed = await http(managerToken, 'PATCH', `/quotations/${held.id}`, { outcome: 'SUBMITTED' });
  check(
    'resumed to Submitted, the lead follows back',
    resumed.status === 200 && (await prisma.lead.findUnique({ where: { id: heldLead.id } }))?.status === 'QUOTATION_SUBMITTED',
  );
  const kindAlone = await http(managerToken, 'PATCH', `/quotations/${held.id}`, { lostKind: 'CANCELLED' });
  check('a cancel without moving it to Lost is refused', kindAlone.status === 400, `${kindAlone.status}`);
  const cancelIt = await http(managerToken, 'PATCH', `/quotations/${held.id}`, { outcome: 'LOST', lostReason: 'Customer dropped the project', lostKind: 'CANCELLED' });
  const cancelledPage = (await http(managerToken, 'GET', `/quotations/${held.id}`)).body as unknown as { stage: string; stageLabel: string; lostKind: string };
  const cancelBoard = (await http(managerToken, 'GET', `/pipeline?search=${encodeURIComponent(`${TAG} Held deal`)}`)).body as unknown as BoardBody & {
    kpis: { lostCount: number; cancelledCount: number };
  };
  check(
    'Cancel: Lost marked cancelled — the page says Cancelled, the lead is cancelled too, and the board counts it apart from the lost',
    cancelIt.status === 200 && cancelledPage.stage === 'LOST' && cancelledPage.stageLabel === 'Cancelled' && cancelledPage.lostKind === 'CANCELLED' &&
      (await prisma.lead.findUnique({ where: { id: heldLead.id } }))?.lostKind === 'CANCELLED' &&
      cancelBoard.kpis.cancelledCount === 1 && cancelBoard.kpis.lostCount === 0,
    `${cancelIt.status} ${cancelledPage.stageLabel} ${JSON.stringify(cancelBoard.kpis)}`,
  );
  const heldReopened = await http(managerToken, 'PATCH', `/quotations/${held.id}`, { outcome: 'NEGOTIATION' });
  check(
    'reopened, it is no longer cancelled',
    heldReopened.status === 200 && (await prisma.quotation.findUnique({ where: { id: held.id } }))?.lostKind === null,
  );

  // ── 5. Lead → quotation hand-off ─────────────────────────────────────────
  console.log('\nLead to quotation');
  const fromLead = await http(managerToken, 'POST', '/quotations', {
    leadId: bareLead.id,
    subject: `${TAG} From the lead`,
  });
  check('POST /quotations with a lead and no customer is accepted', fromLead.status === 201, `${fromLead.status} ${errorOf(fromLead)}`);
  const created = fromLead.status === 201
    ? await prisma.quotation.findUnique({ where: { id: String(fromLead.body.id) } })
    : null;
  check(
    "it takes the lead's customer, site and expected close",
    created?.customerId === customer.id &&
      created?.siteId === site.id &&
      created?.expectedClosing?.toISOString().slice(0, 10) === '2026-11-20',
    `${created?.customerId} ${created?.siteId} ${created?.expectedClosing?.toISOString()}`,
  );
  const noCustomer = await http(managerToken, 'POST', '/quotations', {
    leadId: unlinkedLead.id,
    subject: `${TAG} Nobody on file`,
  });
  check(
    'a lead with no customer on file is refused with what to do',
    noCustomer.status === 400 && errorOf(noCustomer).includes('link the lead to a customer'),
    `${noCustomer.status} ${errorOf(noCustomer)}`,
  );

  const costing = await prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} Priced for the lead`,
      ownerId: manager.id,
      customerId: customer.id,
      leadId: unlinkedLead.id,
    },
  });
  const leadRead = await http(managerToken, 'GET', `/leads/${unlinkedLead.id}`);
  const leadCostings = (leadRead.body.costings ?? []) as { id: string }[];
  check('GET /leads/:id lists the costings raised for it', leadCostings.some((c) => c.id === costing.id));

  // "Added by" on the list: who recorded the enquiry, and a filter on it.
  const addedBy = await http(managerToken, 'GET', `/leads?search=${encodeURIComponent(TAG)}&createdById=${manager.id}`);
  const addedRows = (addedBy.body.rows ?? []) as { id: string; createdBy?: { name: string } }[];
  check(
    'GET /leads names who added each lead',
    addedRows.length >= 3 && addedRows.every((r) => r.createdBy?.name === manager.name),
    JSON.stringify(addedRows.map((r) => r.createdBy)),
  );
  const addedBySeller = await http(managerToken, 'GET', `/leads?search=${encodeURIComponent(TAG)}&createdById=${seller.id}`);
  check(
    'and ?createdById= filters on it',
    addedBySeller.status === 200 && (addedBySeller.body.rows as unknown[]).length === 0,
    `${addedBySeller.status} ${(addedBySeller.body.rows as unknown[] | undefined)?.length}`,
  );

  const detail = await http(managerToken, 'GET', `/quotations/${negotiating.id}`);
  const revs = (detail.body.revisions ?? []) as { jobs?: unknown }[];
  check('GET /quotations/:id says which project each revision became', revs.length > 0 && revs.every((r) => Array.isArray(r.jobs)));
  const expected = await http(managerToken, 'PATCH', `/quotations/${negotiating.id}`, { expectedClosing: '2026-10-31' });
  const afterClose = await prisma.quotation.findUnique({ where: { id: negotiating.id } });
  check(
    'expected closing is editable on the quotation',
    expected.status === 200 && afterClose?.expectedClosing?.toISOString().slice(0, 10) === '2026-10-31',
    `${expected.status}`,
  );

  // ── Leads on paper ───────────────────────────────────────────────────────
  console.log('\nLeads as PDF');
  const leadPdf = await printed(managerToken, `/leads/${bareLead.id}/pdf`);
  const leadPdfText = leadPdf.text;
  check(
    'GET /leads/:id/pdf renders the lead: number, company, who added it',
    leadPdf.status === 200 &&
      leadPdf.bytes?.subarray(0, 5).toString() === '%PDF-' &&
      leadPdfText.includes(bareLead.number) &&
      leadPdfText.includes(`${TAG} Bare Lead`) &&
      leadPdfText.includes(manager.name),
    `${leadPdf.status}`,
  );
  check('its enquiry prints in full, both lines', leadPdfText.includes('Two PSA oxygen generators') && leadPdfText.includes('with manifold'));
  const leadLines = leadPdfText.split('\n');
  check(
    'a lead has no route: it prints the one person who acted — ADDED BY, the name — and no approval slot nobody fills',
    leadLines.includes('ADDED BY') && leadLines.includes(manager.name) && !leadPdfText.includes('APPROVED BY') && !leadPdfText.includes('Added by:'),
    leadLines.slice(-8).join(' | '),
  );
  // The lead has moved on by now (its quotation): read the status it stands in.
  const bareStatus = (await prisma.lead.findUniqueOrThrow({ where: { id: bareLead.id }, select: { status: true } })).status;
  const bareWords = bareStatus.toLowerCase().replace(/_/g, ' ');
  check(
    'its words and dates as every record prints them: the status through statusLabel, the closing date long, the money with its code',
    leadPdfText.includes(`Status: ${bareWords.charAt(0).toUpperCase()}${bareWords.slice(1)}`) && !/Status: [A-Z_]{3,}\b/.test(leadPdfText) &&
      leadPdfText.includes('Expected closing: November 20, 2026') && leadPdfText.includes('Estimated value: PHP 400,000.00'),
    leadLines.filter((l) => /Status|closing|value/i.test(l)).join(' | '),
  );
  check(
    'printing the lead is audited as an export',
    !!(await prisma.auditLog.findFirst({ where: { entityType: 'lead', entityId: bareLead.id, action: 'EXPORTED', actorId: manager.id } })),
  );
  const deniedPdf = await printed(sellerToken, `/leads/${bareLead.id}/pdf`);
  check("someone else's lead is refused on paper exactly as on screen", deniedPdf.status === 403, `${deniedPdf.status}`);

  const listPdf = await printed(managerToken, `/leads/pdf?search=${encodeURIComponent(TAG)}`);
  const listPdfText = listPdf.text;
  check(
    'GET /leads/pdf prints the filtered list — every tagged lead, and the total',
    listPdf.status === 200 && listPdfText.includes(`${TAG} Bare Lead`) && listPdfText.includes(`${TAG} Not On File`) && listPdfText.includes('Total estimated value'),
    `${listPdf.status}`,
  );
  const narrowedPdf = (await printed(managerToken, `/leads/pdf?search=${encodeURIComponent(TAG)}&status=NEW`)).text;
  check('and obeys the list’s own filters', narrowedPdf.includes(`${TAG} Not On File`) && !narrowedPdf.includes(`${TAG} Bare Lead`));
  const exportedPdf = await prisma.auditLog.findFirst({
    where: { entityType: 'lead', entityId: 'list', action: 'EXPORTED', actorId: manager.id },
  });
  check('the list export left an audit row', !!exportedPdf);

  // ── The Forecast on paper: one money block, one bold row ─────────────────
  const fcSince = new Date();
  const fcPaper = await printed(managerToken, `/pipeline/forecast.pdf?${fcQuery}`);
  // Each text run with whether it was set bold.
  const fcRuns = (fcPaper.bytes ? pdfRuns(fcPaper.bytes) : []).map((r) => ({ text: r.text, bold: isBold(r) }));
  const fcPaperText = fcRuns.map((r) => r.text).join('\n');
  const moneyLabels = fcRuns.filter((r) => /^(In the window|Everything open)/.test(r.text));
  check(
    'the Forecast prints its money block once — the window, then everything open — and only the grand total, last, is bold',
    fcPaper.status === 200 &&
      moneyLabels.length === 4 &&
      moneyLabels.filter((r) => r.bold).length === 1 &&
      moneyLabels[3].bold &&
      /^Everything open \(\d+\)$/.test(moneyLabels[3].text),
    moneyLabels.map((r) => `${r.text}${r.bold ? ' [bold]' : ''}`).join(' | '),
  );
  check(
    'its money columns name the code in the head, and its dates are a list’s (MM/DD/YYYY), the window’s edges too',
    fcPaperText.includes('VALUE (PHP)') && fcPaperText.includes('WEIGHTED (PHP)') && fcPaperText.replace(/\s+/g, ' ').includes('11/01/2026 to 12/31/2026') && fcPaperText.includes('11/03/2026'),
    fcPaperText.slice(0, 400).replace(/\n/g, ' | '),
  );
  check(
    'and printing it is audited as an export',
    !!(await prisma.auditLog.findFirst({ where: { entityType: 'pipeline', entityId: 'forecast', action: 'EXPORTED', actorId: manager.id, at: { gte: fcSince }, summary: { startsWith: 'Sales forecast printed' } } })),
  );

  // ── SCORO's ladder: the stage sets the odds ──────────────────────────────
  console.log('\nStage odds (SCORO\u2019s ladder)');
  check(
    "the ladder: opportunity stages 10, submitted 50, negotiation 90, won 100, lost 0, on hold says nothing",
    stageProbability('NEW') === 10 &&
      stageProbability('COSTING') === 10 &&
      stageProbability('OPEN') === 10 &&
      stageProbability('SUBMITTED') === 50 &&
      stageProbability('NEGOTIATION') === 90 &&
      stageProbability('WON') === 100 &&
      stageProbability('LOST') === 0 &&
      stageProbability('ON_HOLD') === null,
  );
  check(
    'typed odds survive a move within the same band, and On hold never touches them',
    probabilityAfterMove('NEW', 'CONTACTED', 35) === 35 &&
      probabilityAfterMove('CONTACTED', 'ON_HOLD', 35) === 35 &&
      probabilityAfterMove('SUBMITTED', 'NEGOTIATION', 65) === 90,
  );

  const laddered = await prisma.quotation.create({
    data: {
      number: await nextNumber('quotation', prisma, { ownerId: manager.id }),
      customerId: customer.id,
      ownerId: manager.id,
      subject: `${TAG} Ladder quote`,
      outcome: 'OPEN',
      probability: 25,
      revisions: { create: [{ revision: 0, status: 'APPROVED', vatRate: D(0.12), subtotal: D(500_000), total: D(560_000) }] },
    },
  });
  await http(managerToken, 'PATCH', `/quotations/${laddered.id}`, { outcome: 'SUBMITTED' });
  const atSubmitted = await prisma.quotation.findUniqueOrThrow({ where: { id: laddered.id } });
  check('moving a quotation to Submitted sets its odds to 50', atSubmitted.probability === 50, String(atSubmitted.probability));
  await http(managerToken, 'PATCH', `/quotations/${laddered.id}`, { outcome: 'NEGOTIATION', probability: 65 });
  const typedWins = await prisma.quotation.findUniqueOrThrow({ where: { id: laddered.id } });
  check('a probability typed in the same move wins over the stage', typedWins.probability === 65, String(typedWins.probability));
  await http(managerToken, 'PATCH', `/quotations/${laddered.id}`, { outcome: 'WON' });
  const atWon = await prisma.quotation.findUniqueOrThrow({ where: { id: laddered.id } });
  check('won is 100', atWon.probability === 100, String(atWon.probability));

  const ladderLead = await prisma.lead.create({
    data: {
      number: await nextNumber('lead'),
      companyName: `${TAG} Ladder lead`,
      status: 'NEW',
      assignedToId: manager.id,
      createdById: manager.id,
      probability: 20,
    },
  });
  await http(managerToken, 'PATCH', `/leads/${ladderLead.id}`, { status: 'CONTACTED' });
  const sameBand = await prisma.lead.findUniqueOrThrow({ where: { id: ladderLead.id } });
  check('a lead moved within the opportunity band keeps its typed odds', sameBand.probability === 20, String(sameBand.probability));
  await http(managerToken, 'PATCH', `/leads/${ladderLead.id}`, { status: 'LOST', lostReason: `${TAG} ladder` });
  const atLost = await prisma.lead.findUniqueOrThrow({ where: { id: ladderLead.id } });
  check('lost zeroes it', atLost.probability === 0, String(atLost.probability));

  const followLead = await prisma.lead.create({
    data: {
      number: await nextNumber('lead'),
      companyName: `${TAG} Follow lead`,
      status: 'QUOTATION_CREATED',
      assignedToId: manager.id,
      createdById: manager.id,
      probability: 30,
    },
  });
  const followQuote = await newQuotation('Follows the ladder', 'OPEN', [{ revision: 0, status: 'APPROVED', total: 100_000 }], {
    leadId: followLead.id,
    probability: 30,
  });
  await http(managerToken, 'PATCH', `/quotations/${followQuote.id}`, { outcome: 'SUBMITTED' });
  const followed = await prisma.lead.findUniqueOrThrow({ where: { id: followLead.id } });
  check(
    'the lead that follows a submitted quotation takes the stage and its odds',
    followed.status === 'QUOTATION_SUBMITTED' && followed.probability === 50,
    `${followed.status} ${followed.probability}`,
  );

  // ── SCORO's statuses as data: the stages, their odds, the board's bands ──
  console.log('\nStages (SCORO\u2019s statuses as data)');
  const withStages = (await http(managerToken, 'GET', `/pipeline?search=${encodeURIComponent(TAG)}`)).body as unknown as BoardBody;
  const activeKeys = (withStages.stages ?? []).filter((st) => st.inActiveList).map((st) => st.key);
  check(
    'the board carries the stages: SCORO\u2019s five on the active board, Lost and On hold off it',
    withStages.stages?.length === 7 && activeKeys.join(',') === 'OPPORTUNITY,NEGOTIATION,CLOSING,CONFIRMED,COMPLETED',
    JSON.stringify(activeKeys),
  );
  const stageQuote = await newQuotation('Stage quote', 'OPEN', [{ revision: 0, status: 'APPROVED', total: 100_000 }], { probability: 25 });
  const stageRev = await prisma.quotationRevision.findFirstOrThrow({ where: { quotationId: stageQuote.id } });
  await prisma.quotationItem.create({
    data: { revisionId: stageRev.id, title: `${TAG} Stage line`, description: 'One lot', quantity: 1, unit: 'lot', unitPrice: 100_000, amount: 100_000, sortOrder: 0 },
  });
  await http(managerToken, 'PATCH', `/quotations/${stageQuote.id}`, { outcome: 'WON' });
  const cardStage = async () =>
    ((await http(managerToken, 'GET', `/pipeline?search=${encodeURIComponent(`${TAG} Stage quote`)}`)).body as unknown as BoardBody).columns
      .flatMap((c) => c.cards)
      .find((c) => c.id === stageQuote.id) as (BoardCard & { stage?: string; booked?: boolean }) | undefined;
  const confirmed = await cardStage();
  check('a won quotation with no sales order stands in Confirmed', confirmed?.stage === 'CONFIRMED' && confirmed?.booked === false, JSON.stringify(confirmed?.stage));
  const booked = await http(managerToken, 'POST', '/sales-orders', { quotationId: stageQuote.id, mode: 'all' });
  const completed = await cardStage();
  check(
    'and once a sales order is created from it, in Completed — worked out, never set by hand',
    booked.status === 201 && completed?.stage === 'COMPLETED' && completed?.booked === true,
    `${booked.status} ${completed?.stage}`,
  );

  // The Sales Order report (2026-10-23): the list's Report button, read off
  // the same orders the list shows — under View Own, the reader's own.
  {
    const day = manilaDate(new Date()).toISOString().slice(0, 10);
    const rep = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}`);
    const listed = await http(managerToken, 'GET', `/sales-orders?scope=mine&dateFrom=${day}&dateTo=${day}&pageSize=1`);
    const summary = (listed.body.summary ?? {}) as { count: number; cancelledCount: number; value: number };
    const cards = (rep.body.cards ?? []) as { label: string; value: number }[];
    const card = (l: string) => cards.find((c) => c.label === l)?.value;
    check(
      'the Sales Order report counts and books what the list shows for the same days — the order just booked among them',
      rep.status === 200 &&
        card('Sales orders') === summary.count - summary.cancelledCount &&
        Math.abs((card('Booked (with VAT)') ?? -1) - summary.value) < 0.01 &&
        (card('Sales orders') ?? 0) >= 1,
      `${rep.status} ${JSON.stringify(cards)} vs ${JSON.stringify(summary)}`,
    );
    // A clickable report (2026-11-04): every team, salesperson, customer and
    // month row opens the Sales Orders list on its slice, and that list counts
    // exactly the row's orders; a largest order opens the order itself.
    {
      type T = { title: string; rows: (string | number | null)[][]; links?: (string | null)[] };
      const tables = (rep.body.tables ?? []) as T[];
      const mismatches: string[] = [];
      let followed = 0;
      for (const title of ['By team', 'By salesperson', 'By customer']) {
        const t = tables.find((x) => x.title === title);
        for (const [n, row] of (t?.rows ?? []).entries()) {
          const link = t?.links?.[n];
          if (!link || !link.startsWith('/g-ops/sales-orders?')) {
            mismatches.push(`${title} row ${n} has no list link`);
            continue;
          }
          const listedSlice = await http(managerToken, 'GET', `/sales-orders?${link.split('?')[1]}&pageSize=1`);
          followed++;
          if (listedSlice.body.total !== row[1]) mismatches.push(`${title} ${row[0]}: report ${row[1]}, list ${listedSlice.body.total}`);
        }
      }
      const series = (rep.body.series?.rows ?? []) as { label: string; values: number[]; link?: string }[];
      for (const r of series) {
        if (!r.link) { mismatches.push(`month ${r.label} has no link`); continue; }
        const m = await http(managerToken, 'GET', `/sales-orders?${r.link.split('?')[1]}&pageSize=1`);
        followed++;
        if (m.body.total !== r.values[0]) mismatches.push(`month ${r.label}: report ${r.values[0]}, list ${m.body.total}`);
      }
      const largest = tables.find((x) => x.title === 'Largest orders');
      check(
        'the Sales Order report is clickable: each team, salesperson, customer and month row opens the list on its slice, counting the same orders; a largest order opens itself',
        followed > 0 && mismatches.length === 0 && !!largest?.links?.length && largest.links.every((l) => /^\/g-ops\/sales-orders\/[a-z0-9]+$/.test(l ?? '')),
        `${followed} followed — ${mismatches.join('; ')}`,
      );
    }
    const csv = await http(managerToken, 'GET', `/sales-reports/sales-orders.csv?from=${day}&to=${day}`);
    const bad = await http(managerToken, 'GET', `/sales-reports/sales-orders?status=NOPE`);
    check(
      'it exports as CSV, refuses an unknown status, and is closed to a salesperson with no sales order right',
      csv.status === 200 && bad.status === 400 && (await http(sellerToken, 'GET', '/sales-reports/sales-orders')).status === 403,
      `${csv.status} ${bad.status}`,
    );
    // The one-page Sales Report (2026-11-09, the owner's sample): ONE
    // landscape A4 page naming the year's monthly sale report, the team
    // summary and the target; closed to a seller with no sales order right.
    const paper = await fetch(`${BASE}/sales-reports/sales-orders.pdf?from=${day}&to=${day}`, { headers: { Authorization: `Bearer ${managerToken}` } });
    const bytes = Buffer.from(await paper.arrayBuffer());
    const { PDFDocument } = await import('pdf-lib');
    const doc = paper.status === 200 ? await PDFDocument.load(bytes) : null;
    const page = doc?.getPage(0).getSize();
    const words = bytes.toString('latin1');
    const sellerPaper = await fetch(`${BASE}/sales-reports/sales-orders.pdf`, { headers: { Authorization: `Bearer ${sellerToken}` } });
    check(
      'the Sales Order report prints landscape — the year by salesperson and team, the target and the bars on page 1, the flow on page 2',
      paper.status === 200 && doc?.getPageCount() === 5 && doc.getPage(1).getSize().width > doc.getPage(1).getSize().height && !!page && page.width > page.height && sellerPaper.status === 403 && words.length > 2000,
      `${paper.status} ${doc?.getPageCount()} pages ${page?.width}x${page?.height} seller ${sellerPaper.status}`,
    );
    // The paper follows From and To inside its year (2026-12-03, the owner's
    // report: a range to 30 November still printed December's orders).
    const yr = day.slice(0, 4);
    const yearPaper = await fetch(`${BASE}/sales-reports/sales-orders.pdf?from=${yr}-01-01&to=${yr}-12-31`, { headers: { Authorization: `Bearer ${managerToken}` } });
    const yearText = pdfText(Buffer.from(await yearPaper.arrayBuffer())).replace(/\s+/g, ' ');
    const dayText = pdfText(bytes).replace(/\s+/g, ' ');
    const before = new Date(new Date(day).getTime() - 86_400_000).toISOString().slice(0, 10);
    const emptyPaper = before.slice(0, 4) === yr ? await fetch(`${BASE}/sales-reports/sales-orders.pdf?from=${before}&to=${before}`, { headers: { Authorization: `Bearer ${managerToken}` } }) : null;
    const emptyText = emptyPaper ? pdfText(Buffer.from(await emptyPaper.arrayBuffer())).replace(/\s+/g, ' ') : '';
    // The printer's own name is on every paper once (Data gathered by); a row in the personnel table is a second.
    const named = (text: string) => text.split(manager.name).length - 1;
    check(
      "the Sales Report's paper follows its From and To: the whole year says January to December, one day says its day and leaves out what was booked after it",
      yearPaper.status === 200 && /JANUARY TO DECEMBER|January to December/.test(yearText) && !/January to December/i.test(dayText) && (!emptyPaper || (emptyPaper.status === 200 && named(emptyText) === 1 && named(dayText) >= 2)),
      `${yearPaper.status} ${emptyPaper?.status ?? 'n/a'} named ${named(dayText)}/${named(emptyText)} ${yearText.slice(0, 140)}`,
    );
  }

  // The G-OPS dashboard's sales performance (2026-11-08, the owner's PDF):
  // booked sales orders before VAT through the report's own rows, the
  // Gruntech → team → person flow conserving, a person once whatever roles
  // they hold, and the monthly matrix adding up to the same year.
  {
    console.log('\nG-OPS sales performance');
    const day = manilaDate(new Date()).toISOString().slice(0, 10);
    const year = day.slice(0, 4);
    // The manager holds two selling roles — one node on the Sankey all the same.
    const selling = await prisma.role.findMany({ where: { key: { in: ['team_leader', 'industry_specialist'] } }, select: { id: true } });
    for (const r of selling) await prisma.userRole.upsert({ where: { userId_roleId: { userId: manager.id, roleId: r.id } }, create: { userId: manager.id, roleId: r.id }, update: {} });
    type Sales = {
      total: number;
      orders: number;
      months: { key: string; current: number; previous: number; state: string }[];
      customers: { id: string; revenue: number; to: string }[];
      people: { id: string; range: number; to: string }[];
      sankey: { root: { value: number }; teams: { id: string; value: number; pct: number }[]; people: { id: string; value: number; pct: number }[]; links: { team: string; person: string; value: number }[] };
      customerSankey: Omit<Sales['sankey'], 'people'> & { people: { id: string; of: string; value: number; pct: number }[] };
    };
    const dash = await http(managerToken, 'GET', `/gops/sales?from=${day}&to=${day}`);
    const d = dash.body as unknown as Sales;
    const rep = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}`);
    const beforeVat = ((rep.body.cards ?? []) as { label: string; value: number }[]).find((c) => c.label === 'Before VAT')?.value;
    check(
      "the dashboard's revenue is the Sales Order report's Before VAT for the same days — one arithmetic, printed twice",
      dash.status === 200 && typeof beforeVat === 'number' && Math.abs(d.total - beforeVat) < 0.01 && d.total > 0 && d.orders >= 1,
      `${dash.status} ${d?.total} vs ${beforeVat}`,
    );
    const sum = (xs: { value: number }[]) => Math.round(xs.reduce((s, x) => s + x.value, 0) * 100) / 100;
    const ids = d.sankey.people.map((p) => p.id);
    check(
      'the Sankey conserves: Gruntech = the teams = the people = the bands, each node carrying its share',
      Math.abs(d.sankey.root.value - d.total) < 0.01 &&
        Math.abs(sum(d.sankey.teams) - d.total) < 0.01 &&
        Math.abs(sum(d.sankey.people) - d.total) < 0.01 &&
        Math.abs(sum(d.sankey.links) - d.total) < 0.01 &&
        Math.abs(d.sankey.teams.reduce((s, t) => s + t.pct, 0) - 100) < 0.5 &&
        d.sankey.people.every((p) => p.pct >= 0 && p.pct <= 100),
      JSON.stringify(d.sankey),
    );
    const cs = d.customerSankey;
    const custIds = cs.people.map((p) => p.id);
    const perCustomer = new Map<string, number>();
    for (const p of cs.people) perCustomer.set(p.of, Math.round(((perCustomer.get(p.of) ?? 0) + p.value) * 100) / 100);
    const bandsOf = (id: string) => cs.links.filter((l) => l.person === id);
    check(
      'the customer Sankey conserves and never crosses: the same teams, a node per team and customer fed by that team alone, each customer adding up to the customers table',
      Math.abs(cs.root.value - d.total) < 0.01 &&
        JSON.stringify(cs.teams) === JSON.stringify(d.sankey.teams) &&
        Math.abs(sum(cs.people) - d.total) < 0.01 &&
        Math.abs(sum(cs.links) - d.total) < 0.01 &&
        new Set(custIds).size === custIds.length &&
        cs.people.every((p) => bandsOf(p.id).length === 1 && p.id === `${bandsOf(p.id)[0].team}:${p.of}`) &&
        d.customers.every((c) => Math.abs((perCustomer.get(c.id) ?? -1) - c.revenue) < 0.01),
      JSON.stringify(cs).slice(0, 400),
    );
    const topPaper = await fetch(`${BASE}/sales-reports/sales-orders.pdf?from=${day}&to=${day}&customers=10`, { headers: { Authorization: `Bearer ${managerToken}` } });
    check('the Sales Report prints with the top 10 customers asked for', topPaper.status === 200, `${topPaper.status}`);
    const flows = await http(managerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}`);
    const noFlows = await http(sellerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}`);
    check(
      "the report's pictures read the dashboard's own flows for the same days, behind the sales order right",
      flows.status === 200 && JSON.stringify(flows.body.sankey) === JSON.stringify(d.sankey) && JSON.stringify(flows.body.customerSankey) === JSON.stringify(d.customerSankey) && flows.body.total === d.total && noFlows.status === 403,
      `${flows.status} ${noFlows.status}`,
    );
    const oneFlow = await http(managerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}&ownerId=${manager.id}`);
    const oneBody = oneFlow.body as unknown as { total: number; focused: boolean; sankey: Sales['sankey']; customerSankey: Sales['customerSankey']; owners: { id: string }[]; filterLine: string };
    const mineOnly = d.people.find((p) => p.id === manager.id)?.range ?? -1;
    // Salespeople ticked (2026-11-13): Gruntech and every team stay the whole
    // company's, the last column is the ticked people and their customers alone.
    check(
      "ticking a salesperson keeps the whole company in view: Gruntech and the teams as unfiltered, the last column that person (and their customers) alone, at their share of the whole; the picker still lists everyone who booked",
      oneFlow.status === 200 &&
        oneBody.focused === true &&
        Math.abs(oneBody.sankey.root.value - d.total) < 0.01 &&
        JSON.stringify(oneBody.sankey.teams) === JSON.stringify(d.sankey.teams) &&
        oneBody.sankey.people.length === 1 &&
        oneBody.sankey.people[0].id === manager.id &&
        Math.abs(oneBody.sankey.people[0].value - mineOnly) < 0.01 &&
        oneBody.sankey.links.every((l) => l.person === manager.id) &&
        Math.abs(sum(oneBody.customerSankey.people) - mineOnly) < 0.01 &&
        JSON.stringify(oneBody.customerSankey.teams) === JSON.stringify(d.sankey.teams) &&
        oneBody.owners.length === d.people.length &&
        oneBody.filterLine.length > 0,
      `${oneFlow.status} root ${oneBody?.sankey?.root?.value} vs ${d.total}; person ${oneBody?.sankey?.people?.[0]?.value} vs ${mineOnly}`,
    );
    // Several in one box (2026-11-13): `a,b` — a ticked id nobody booked under changes nothing.
    const twoFlow = await http(managerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}&ownerId=${manager.id},nobody-such`);
    const twoRep = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}&ownerId=${manager.id},nobody-such`);
    check(
      'several salespeople are ticked in one box: the pictures and the report read the same list',
      twoFlow.status === 200 &&
        JSON.stringify((twoFlow.body as unknown as typeof oneBody).sankey.people) === JSON.stringify(oneBody.sankey.people) &&
        twoRep.status === 200 &&
        Math.abs(((twoRep.body as unknown as { cards: { label: string; value: number }[] }).cards.find((c) => c.label === 'Before VAT')?.value ?? -1) - mineOnly) < 0.01,
      `${twoFlow.status} ${twoRep.status}`,
    );
    // The report's customer and product-group filters (2026-11-12).
    type Rep = { cards: { label: string; value: number }[]; tables: { title: string; rows: (string | number | null)[][]; links?: (string | null)[] }[] };
    const whole = rep.body as unknown as Rep;
    const beforeVatOf = (r: Rep) => r.cards.find((c) => c.label === 'Before VAT')?.value ?? -1;
    const custTable = whole.tables.find((t) => t.title === 'By customer');
    const custId = new URLSearchParams((custTable?.links?.[0] ?? '').split('?')[1] ?? '').get('customerId') ?? '';
    const byCust = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}&customerId=${custId}`);
    const custFlow = await http(managerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}&customerId=${custId}`);
    check(
      "the customer filter narrows the report and its pictures to that customer's own figure",
      !!custId && byCust.status === 200 && Math.abs(beforeVatOf(byCust.body as unknown as Rep) - Number(custTable?.rows[0]?.[3])) < 0.01 && Math.abs(Number(custFlow.body.total) - Number(custTable?.rows[0]?.[3])) < 0.01,
      `${byCust.status} ${custId}`,
    );
    // Two customers ticked: one report, a row each, adding up to the cards.
    const custLinks = (custTable?.links ?? []).map((l) => new URLSearchParams((l ?? '').split('?')[1] ?? '').get('customerId') ?? '');
    const pair = custLinks.length >= 2 ? [custLinks[0], custLinks[1]] : [custId, 'nobody-such'];
    const pairWant = custLinks.length >= 2 ? Number(custTable?.rows[0]?.[3]) + Number(custTable?.rows[1]?.[3]) : Number(custTable?.rows[0]?.[3]);
    const byPair = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}&customerId=${pair.join(',')}`);
    const pairFlow = await http(managerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}&customerId=${pair.join(',')}`);
    const pairRows = (byPair.body as unknown as Rep).tables?.find((t) => t.title === 'By customer')?.rows ?? [];
    check(
      'two customers ticked run as one report: a row each, the cards and the pictures their sum',
      byPair.status === 200 &&
        pairRows.length === Math.min(2, custLinks.length) &&
        Math.abs(beforeVatOf(byPair.body as unknown as Rep) - pairWant) < 0.02 &&
        Math.abs(Number(pairFlow.body.total) - pairWant) < 0.02,
      `${byPair.status} ${pairRows.length} rows; ${beforeVatOf(byPair.body as unknown as Rep)} vs ${pairWant}`,
    );
    const groupTable = whole.tables.find((t) => t.title.startsWith('By product group'));
    const groupRows = (groupTable?.rows ?? []).slice(0, 3);
    let groupsOk = groupRows.length > 0;
    const seenGroups: string[] = [];
    for (const g of groupRows) {
      const name = String(g[0]);
      const key = name === 'No group' ? 'none' : name;
      const one = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}&group=${encodeURIComponent(key)}`);
      const flow = await http(managerToken, 'GET', `/sales-reports/flows?from=${day}&to=${day}&group=${encodeURIComponent(key)}`);
      const want = Number(g[1]);
      const got = beforeVatOf(one.body as unknown as Rep);
      // An order's share is rounded to the centavo, so a group over many orders may differ by a centavo an order.
      const slack = 0.01 * Math.max(1, d.orders);
      if (one.status !== 200 || Math.abs(got - want) > slack || Math.abs(Number(flow.body.total) - want) > slack) groupsOk = false;
      seenGroups.push(`${name}: ${got} vs ${want} (flow ${flow.body.total})`);
    }
    check("the product group filter leaves each order its share of that group: the report and the pictures come to the group's own row", groupsOk, seenGroups.join('; '));
    {
      // Two groups ticked (`X|Y`): each order's share of the two together.
      const names = (groupTable?.rows ?? []).slice(0, 2).map((g) => String(g[0]));
      const keys = names.map((n) => (n === 'No group' ? 'none' : n));
      const want = (groupTable?.rows ?? []).slice(0, 2).reduce((n, g) => n + Number(g[1]), 0);
      const both = await http(managerToken, 'GET', `/sales-reports/sales-orders?from=${day}&to=${day}&group=${encodeURIComponent(keys.join('|'))}`);
      const got = beforeVatOf(both.body as unknown as Rep);
      check('several product groups ticked leave each order its share of them together', both.status === 200 && Math.abs(got - want) <= 0.01 * Math.max(1, d.orders) * 2, `${both.status} ${got} vs ${want}`);
    }
    const narrowPaper = await fetch(`${BASE}/sales-reports/sales-orders.pdf?from=${day}&to=${day}&ownerId=${manager.id}`, { headers: { Authorization: `Bearer ${managerToken}` } });
    check('the paper prints narrowed to one salesperson', narrowPaper.status === 200, `${narrowPaper.status}`);
    check(
      'a person holding two selling roles is ONE node, keyed by login, and the people match the personnel table',
      new Set(ids).size === ids.length && ids.includes(manager.id) && d.people.map((p) => p.id).join() === ids.join(),
      ids.join(','),
    );
    const mine = await http(managerToken, 'GET', `/sales-orders?scope=mine&dateFrom=${day}&dateTo=${day}&pageSize=1`);
    const personLink = d.people.find((p) => p.id === manager.id)?.to ?? '';
    const viaLink = await http(managerToken, 'GET', `/sales-orders?${personLink.split('?')[1]}&pageSize=1`);
    check(
      'a View Own holder is shown their own orders alone, and their node opens the list on exactly those',
      d.orders === (mine.body.summary?.count ?? -1) - (mine.body.summary?.cancelledCount ?? 0) && viaLink.body.total === d.orders,
      `${d.orders} vs ${JSON.stringify(mine.body.summary)} / ${viaLink.body.total}`,
    );
    const thisMonth = d.months.find((m) => m.key === day.slice(0, 7));
    check(
      "the month running is marked partial and carries today's booking; a month to come is future",
      !!thisMonth && thisMonth.state === 'partial' && thisMonth.current >= d.total && d.months.filter((m) => m.key > day.slice(0, 7)).every((m) => m.state === 'future' && m.current === 0),
      JSON.stringify(d.months),
    );
    const matrix = await http(managerToken, 'GET', `/sales-reports/sales-matrix?from=${year}-01-01&to=${year}-12-31`);
    type T = { rows: (string | number | null)[][]; links?: (string | null)[] };
    const mt = ((matrix.body.tables ?? []) as T[])[0];
    const gruntech = mt?.rows.find((r) => r[0] === 'Gruntech');
    const yearTotal = Math.round(d.months.reduce((s, m) => s + m.current, 0) * 100) / 100;
    const personRow = mt?.rows.find((r) => String(r[0]).startsWith('↳'));
    check(
      "the monthly matrix's Gruntech row adds up to the chart's year, with each person under their team and every row a link",
      matrix.status === 200 && !!gruntech && Math.abs(Number(gruntech[gruntech.length - 1]) - yearTotal) < 0.01 && !!personRow && (mt?.links ?? []).every((l) => !!l),
      `${matrix.status} ${JSON.stringify(gruntech)} vs ${yearTotal}`,
    );
    const byCustomer = await http(managerToken, 'GET', `/sales-reports/sales-matrix?from=${year}-01-01&to=${year}-12-31&by=customer`);
    const badBy = await http(managerToken, 'GET', `/sales-reports/sales-matrix?by=region`);
    const matrixPdf = await http(managerToken, 'GET', `/sales-reports/sales-matrix.pdf?from=${year}-01-01&to=${year}-12-31`);
    // The KEY customers — the fifteen largest. The script's customer is among
    // them unless the install has fifteen bigger ones this year (the laptop does).
    const customerRows = ((byCustomer.body.tables as T[] | undefined)?.[0]?.rows ?? []).filter((r) => r[0] !== 'Gruntech');
    const keyCustomers = customerRows.some((r) => r[0] === customer.name) || customerRows.length === 15;
    const sellerSales = (await http(sellerToken, 'GET', '/gops/sales')).status;
    check(
      'by customer lists the key customers, an unknown grouping is a 400, the paper prints, and a salesperson without the dashboard is kept out',
      byCustomer.status === 200 && keyCustomers && badBy.status === 400 && matrixPdf.status === 200 && sellerSales === 403,
      `${byCustomer.status} ${badBy.status} ${matrixPdf.status} ${sellerSales} · ${customerRows.length} customers, ours ${customerRows.some((r) => r[0] === customer.name)}`,
    );
  }

  check('a salesperson without the board cannot read the stages', (await http(sellerToken, 'GET', '/pipeline/stages')).status === 403);
  check('the board manager reads them but cannot change them', (await http(managerToken, 'GET', '/pipeline/stages')).status === 200 && (await http(managerToken, 'PUT', '/pipeline/stages', {})).status === 403);
  const renamed = await http(stageAdminToken, 'PUT', '/pipeline/stages', {
    NEGOTIATION: { label: 'Proposal sent', probability: 40, color: '#123456' },
    CONFIRMED: { probability: 55 },
    LOST: { inActiveList: true },
  });
  const renamedStages = (renamed.body.stages ?? []) as BoardBody['stages'];
  const neg = renamedStages.find((st) => st.key === 'NEGOTIATION');
  const conf = renamedStages.find((st) => st.key === 'CONFIRMED');
  check(
    'an administrator renames a stage, sets its odds and colour, and lists Lost on the board — Confirmed stays 100',
    renamed.status === 200 && neg?.label === 'Proposal sent' && neg?.probability === 40 && neg?.color === '#123456' && conf?.probability === 100 && renamedStages.find((st) => st.key === 'LOST')?.inActiveList === true,
    renamed.text.slice(0, 200),
  );
  const oddsQuote = await newQuotation('Odds quote', 'OPEN', [{ revision: 0, status: 'APPROVED', total: 50_000 }], { probability: 25 });
  await http(managerToken, 'PATCH', `/quotations/${oddsQuote.id}`, { outcome: 'SUBMITTED' });
  const atForty = await prisma.quotation.findUniqueOrThrow({ where: { id: oddsQuote.id } });
  check('a move now takes the odds the setting gives the stage', atForty.probability === 40, String(atForty.probability));
  const boardRenamed = (await http(managerToken, 'GET', '/pipeline')).body as unknown as BoardBody;
  check(
    'the board carries the renamed stage, and Lost joins the active board',
    boardRenamed.stages.find((st) => st.key === 'NEGOTIATION')?.label === 'Proposal sent' && boardRenamed.stages.find((st) => st.key === 'LOST')?.inActiveList === true,
  );
  check(
    'the change is audited',
    (await prisma.auditLog.count({ where: { entityType: 'setting', entityId: STAGES_KEY, actorId: stageAdmin.id, action: 'UPDATED' } })) === 1,
  );
  const restored = await http(stageAdminToken, 'DELETE', '/pipeline/stages');
  const oddsQuote2 = await newQuotation('Odds quote two', 'OPEN', [{ revision: 0, status: 'APPROVED', total: 50_000 }], { probability: 25 });
  await http(managerToken, 'PATCH', `/quotations/${oddsQuote2.id}`, { outcome: 'SUBMITTED' });
  const atFifty = await prisma.quotation.findUniqueOrThrow({ where: { id: oddsQuote2.id } });
  check('"SCORO\u2019s defaults" puts the ladder back: Negotiation is 50 again', restored.status === 200 && atFifty.probability === 50, String(atFifty.probability));
  const csvRes = await fetch(`${BASE}/pipeline/board.csv`, { headers: { Authorization: `Bearer ${managerToken}` } });
  const csvHead = (await csvRes.text()).split('\n')[0];
  check('the CSV twin appends a Stage column', csvRes.status === 200 && csvHead.trim().endsWith('Stage'), csvHead);

  // ── 6. The number preview ────────────────────────────────────────────────
  console.log('\nThe next quotation number');
  const nextNo = await http(managerToken, 'GET', '/quotations/next-number');
  const direct = await previewNext('quotation', { ownerId: manager.id });
  check(
    "GET /quotations/next-number is previewNext for the caller's own counter",
    nextNo.status === 200 && nextNo.body.number === direct.number,
    `${String(nextNo.body.number)} vs ${direct.number}`,
  );
  check(
    'and says the account is linked to an employee',
    nextNo.body.linked === true &&
      nextNo.body.employeeNo === `${TAG}-EMP-2026-0007` &&
      typeof nextNo.body.usesEmployeeDigits === 'boolean',
    JSON.stringify(nextNo.body),
  );
  const unlinked = await http(sellerToken, 'GET', '/quotations/next-number');
  check('an unlinked account is told so', unlinked.status === 200 && unlinked.body.linked === false, JSON.stringify(unlinked.body));

  // The sales default, on a throwaway type so the real template is untouched.
  await prisma.numberSequence.create({
    data: {
      documentType: `${TAG}_qt`,
      label: 'Verify — the quotation default',
      pattern: '{EMP}{YY}{MM}{SEQ}',
      typeCode: 'QT',
      period: 'MONTH',
      scope: 'OWNER',
      padding: 3,
    },
  });
  const sample = await previewNext(`${TAG}_qt`, { ownerId: manager.id });
  check(
    'the sales default previews as employee 007 · YY · MM · 001',
    /^007\d{2}\d{2}001$/.test(sample.number),
    sample.number,
  );
  const issued = await nextNumber(`${TAG}_qt`, prisma, { ownerId: manager.id });
  check('and the number then issued is the one previewed', issued === sample.number, `${issued} vs ${sample.number}`);

  // ── 7. Activities ────────────────────────────────────────────────────────
  console.log('\nActivities');
  const startsAt = '2026-10-02T16:30:00.000Z'; // 00:30 on the 3rd in Manila
  const scheduled = await http(managerToken, 'POST', '/activities', {
    type: 'SITE_VISIT',
    subject: `${TAG} Survey the plant room`,
    startsAt,
    assignedToId: seller.id,
    quotationId: sellersOwn.id,
  });
  check('an activity can be scheduled for a colleague', scheduled.status === 201, `${scheduled.status} ${errorOf(scheduled)}`);
  const activityId = String(scheduled.body.id);
  const one = await http(managerToken, 'GET', `/activities/${activityId}`);
  check('GET /activities/:id reads it back', one.status === 200 && one.body.id === activityId, `${one.status}`);
  const note = await prisma.notification.findFirst({
    where: { userId: seller.id, title: { contains: 'Survey the plant room' } },
  });
  // Since 2026-10-08 an activity has a page of its own, and every bell about
  // it lands there (`activityLink()`); the page shows its day.
  check(
    "the assignee is sent to the activity's own page",
    note?.link === `/g-ops/calendar/activities/${activityId}`,
    note?.link ?? 'no notification',
  );
  const forQuote = await http(managerToken, 'GET', `/activities?quotationId=${sellersOwn.id}`);
  check(
    "a quotation's activity log finds it",
    Array.isArray(forQuote.body) && (forQuote.body as unknown as { id: string }[]).some((a) => a.id === activityId),
  );
  const logged = await prisma.auditLog.findFirst({
    where: { entityType: 'sales_activity', entityId: activityId, action: 'CREATED' },
  });
  check('scheduling it is audited', !!logged);
}

main()
  .then(async () => {
    await cleanup();
    console.log(`\n${passed} passed, ${failed} failed`);
    await prisma.$disconnect();
    process.exit(failed ? 1 : 0);
  })
  .catch(async (err) => {
    console.error(err);
    try {
      await cleanup();
    } catch {
      /* leave the tagged rows for the next run's cleanup */
    }
    await prisma.$disconnect();
    process.exit(1);
  });
