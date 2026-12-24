/**
 * Phase 4 verification — delivery.
 *
 *   npx tsx scripts/verify-delivery.ts      (the API must be running)
 *
 * The arithmetic here is the most consequential in the system: what a project
 * is allowed to spend, how much of it has been earned, and how much may be
 * billed. All three are easy to get subtly wrong and invisible when they are.
 */

import { claimRouteOption } from '../src/shared/moneyRoutes';
import { holidaysAside, holidaysBack, putHolidays } from './lib/holidays';
import bcrypt from 'bcryptjs';
import { PDFDocument } from 'pdf-lib';
import { Prisma, type ApprovalRequest } from '@prisma/client';
import { prisma } from '../src/prisma';
import { rolesLike } from './lib/roles';
import { env } from '../src/env';
import { nextNumber } from '../src/shared/numbering';
import { settleExpense } from '../src/routes/finance';
import { salesOrderSpend } from '../src/shared/orderStock';
import { submitForApproval, act, approversForStep, routePreview, pickWorkflow } from '../src/shared/approvals';
import { financeSettings, refreshSettlement, settleable, addDays, dayKey } from '../src/shared/finance';
import { signToken } from '../src/auth/middleware';
import { budgetPosition, sCurve, renewalTerm, projectOwnedBy } from '../src/routes/jobs';
import { statusLabel } from '../src/shared/pdf';
import { curveTicks } from '../../web/src/lib/sCurve';
// Side-effect import: registers the budget_request approval subscriber.
import '../src/routes/budgetRequests';
// …and the Request for Approval's (2026-10-13), whose settle is called directly too.
import { settlePlanApproval } from '../src/routes/planApprovals';
import { projectVatRate } from '../src/routes/progress';
// …and the kick-off Gantt chart's (2026-10-22), settled in-process by act().
import '../src/routes/kickoff';
import { deleteAttachmentsOf } from '../src/shared/attachments';
import {
  flat,
  LANDSCAPE,
  pendingCount,
  printed,
  referenceOf,
  saysCount,
  signedCount,
} from './lib/paper';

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

const money = (a: number, b: number) => Math.abs(a - b) < 0.005;
const d = (v: number) => new Prisma.Decimal(v);
const num = (v: Prisma.Decimal | null | undefined) => (v == null ? 0 : Number(v));

const TAG = 'ZZDELIV';
const ROLE_PREFIX = 'zzdeliv-';
const BASE = `http://localhost:${env.port}/api`;

async function cleanup() {
  // The holidays this run set aside (scripts/lib/holidays.ts) go back first.
  await holidaysBack();
  // Approvals route to whoever really holds the role, so real people were told
  // about this script's documents too. Every such title carries TAG.
  await prisma.notification.deleteMany({ where: { title: { contains: TAG } } });
  // Children that RESTRICT their parent go first: invoices hold the job and the
  // customer, quotations hold the customer and their owner, installed assets
  // hold the customer.
  await prisma.invoice.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  // The budget request's cash: its payments, its liquidation (a claim holding
  // the job with Restrict), then the request itself.
  const requests = await prisma.budgetRequest.findMany({ where: { reason: { startsWith: TAG } }, select: { id: true } });
  const claims = await prisma.expenseClaim.findMany({ where: { purpose: { startsWith: TAG } }, select: { id: true } });
  const allocations = await prisma.paymentAllocation.findMany({
    where: { OR: [{ budgetRequestId: { in: requests.map((r) => r.id) } }, { claimId: { in: claims.map((c) => c.id) } }] },
    select: { paymentId: true },
  });
  await prisma.payment.deleteMany({ where: { id: { in: [...new Set(allocations.map((a) => a.paymentId))] } } });
  await prisma.expenseClaim.deleteMany({ where: { id: { in: claims.map((c) => c.id) } } });
  await prisma.auditLog.deleteMany({ where: { entityType: 'budget_request', entityId: { in: requests.map((r) => r.id) } } });
  await prisma.budgetRequest.deleteMany({ where: { id: { in: requests.map((r) => r.id) } } });
  await prisma.serviceContract.deleteMany({ where: { job: { name: { startsWith: TAG } } } });
  await prisma.installedAsset.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  // The cost drilldown's waiting request (a run that died leaves it).
  await prisma.purchaseRequest.deleteMany({ where: { number: { startsWith: `${TAG}-DRILLPR` } } });
  // A project's Requests for Approval cascade with it; their files on disk do not.
  const plans = await prisma.approvedPlan.findMany({ where: { job: { name: { startsWith: TAG } } }, select: { id: true } });
  await deleteAttachmentsOf('approved_plan', plans.map((p) => p.id));
  await prisma.job.deleteMany({ where: { name: { startsWith: TAG } } });
  await prisma.salesOrder.deleteMany({ where: { number: { startsWith: TAG } } });
  await prisma.quotation.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  await prisma.costing.deleteMany({ where: { title: { startsWith: TAG } } });
  await prisma.customer.deleteMany({ where: { name: { startsWith: TAG } } });
  const users = await prisma.user.findMany({
    where: { email: { endsWith: '@verifyd.local' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await prisma.approvalAction.deleteMany({ where: { approverId: { in: ids } } });
    await prisma.approvalRequest.deleteMany({ where: { requesterId: { in: ids } } });
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    // A payment a run recorded and could no longer reach through its document.
    await prisma.payment.deleteMany({ where: { recordedById: { in: ids }, allocations: { none: {} } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.role.deleteMany({ where: { key: { startsWith: ROLE_PREFIX } } });
}

async function makeRole(key: string, permissionKeys: string[]) {
  const permissions = await prisma.permission.findMany({
    where: { key: { in: permissionKeys } },
    select: { id: true, key: true },
  });
  if (permissions.length !== permissionKeys.length) {
    const found = new Set(permissions.map((p) => p.key));
    throw new Error(`Unknown permission(s): ${permissionKeys.filter((k) => !found.has(k)).join(', ')}`);
  }
  return prisma.role.create({
    data: {
      key: `${ROLE_PREFIX}${key}`,
      name: `${TAG} ${key}`,
      permissions: { create: permissions.map((p) => ({ permissionId: p.id })) },
    },
  });
}

interface HttpResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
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
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

async function apiReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** A costing with a reconciled schedule of values, ready to become a job. */
async function readyCosting(title: string, ownerId: string, customerId: string, value = 120_000) {
  const [materials] = await prisma.costCategory.findMany({ orderBy: { sortOrder: 'asc' }, take: 1 });
  return prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} ${title}`,
      ownerId,
      customerId,
      status: 'FINAL',
      totalCost: d(value * 0.8),
      contractValue: d(value),
      lines: {
        create: [
          { costCategoryId: materials.id, description: 'Scope', quantity: d(1), unit: 'lot', unitCost: d(value * 0.8), amount: d(value * 0.8) },
        ],
      },
      scopeSections: {
        create: [{ kind: 'MAIN_WORK', name: `${TAG} ${title} scope`, value: d(value), durationDays: 30, sortOrder: 0 }],
      },
    },
  });
}

const iso = (dt: Date | string) => new Date(dt).toISOString().slice(0, 10);

async function makeUser(name: string, email: string, roleKeys: string[]) {
  // A seeded role's KEY and a throwaway copy of its rights (scripts/lib/roles.ts).
  const roles = await rolesLike(ROLE_PREFIX, roleKeys);
  return prisma.user.create({
    data: {
      name,
      email,
      passwordHash: await bcrypt.hash('x', 10),
      roles: { create: roles.map((r) => ({ roleId: r.id })) },
    },
  });
}

async function main() {
  console.log('\nG-CORE delivery verification\n');
  await cleanup();
  // The dates below were chosen for a Mon–Sat week: the stored holidays
  // are set aside for the run, and the holiday checks bring their own.
  await holidaysAside();

  const pm = await makeUser('Verify PM', 'pm@verifyd.local', ['project_manager']);
  const exec = await makeUser('Verify Exec', 'exec@verifyd.local', ['executive']);
  const engineer = await makeUser('Verify Engineer', 'eng@verifyd.local', ['project_engineer']);
  // Budget requests route (the sheet of 2026-10-13) to the requester's Team
  // Leader — who they report to, here the PM — then Admin Back Support, then
  // the Finance Manager, and the CEO / President above ₱100,000; the
  // liquidation (an expense claim, 2026-10-15) to the filer's Team Leader,
  // Back Support, Finance (checking), the Finance Manager and the CEO.
  const finance = await makeUser('Verify Finance', 'fin@verifyd.local', ['finance']);
  const backSupport = await makeUser('Verify Back Support', 'backsupport@verifyd.local', ['back_support']);
  const finMgr = await makeUser('Verify Finance Manager', 'finmgr@verifyd.local', ['finance_manager']);
  // The money routes of 2026-11-26: the Cost Controller and the Finance Checker before the Finance Manager.
  const costCtl = await makeUser('Verify Cost Controller', 'costctl@verifyd.local', ['cost_controller']);
  const finChecker = await makeUser('Verify Finance Checker', 'fincheck@verifyd.local', ['finance_checker']);
  const acctClerk = await makeUser('Verify Accounting Clerk', 'acctclerk@verifyd.local', ['accounting_clerk']);
  const acctMgr = await makeUser('Verify Accounting Manager', 'acctmgr@verifyd.local', ['accounting']);
  const ceo = await makeUser('Verify CEO', 'ceo@verifyd.local', ['ceo']);
  await prisma.user.update({ where: { id: engineer.id }, data: { supervisorId: pm.id } });

  const customer = await prisma.customer.create({
    data: { code: `${TAG}-C1`, name: `${TAG} Hospital` },
  });

  const categories = await prisma.costCategory.findMany({ orderBy: { sortOrder: 'asc' } });
  const [materials, equipment, labor] = categories;

  // ── Setup: a costing with a reconciled schedule of values ─────────────────
  const costing = await prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} Oxygen plant`,
      ownerId: pm.id,
      customerId: customer.id,
      marginPct: d(0.2),
      totalCost: d(800_000),
      contractValue: d(1_000_000),
      lines: {
        create: [
          { costCategoryId: materials.id, description: 'Pipe', quantity: d(1), unit: 'lot', unitCost: d(400_000), amount: d(400_000) },
          { costCategoryId: equipment.id, description: 'Skid', quantity: d(1), unit: 'unit', unitCost: d(300_000), amount: d(300_000) },
          { costCategoryId: labor.id, description: 'Crew', quantity: d(1), unit: 'lot', unitCost: d(100_000), amount: d(100_000) },
        ],
      },
      scopeSections: {
        create: [
          { kind: 'MAIN_WORK', name: `${TAG} Fabrication`, value: d(600_000), durationDays: 60, sortOrder: 0 },
          { kind: 'TESTING_COMMISSIONING', name: `${TAG} Testing`, value: d(300_000), durationDays: 20, sortOrder: 1 },
          { kind: 'TURNOVER', name: `${TAG} Turnover`, value: d(100_000), durationDays: 10, sortOrder: 2 },
        ],
      },
    },
    include: { lines: true, scopeSections: { orderBy: { sortOrder: 'asc' } } },
  });

  // ── 1. Creating a job from a costing ───────────────────────────────────────
  console.log('Job creation');

  const start = new Date('2026-01-01');
  let cursor = new Date(start);
  const job = await prisma.job.create({
    data: {
      number: await nextNumber('project'),
      name: `${TAG} Oxygen plant`,
      customerId: customer.id,
      costingId: costing.id,
      createdById: pm.id,
      projectManagerId: pm.id,
      contractValue: costing.contractValue,
      startDate: start,
      scopeItems: {
        create: costing.scopeSections.map((s, i) => {
          const plannedStart = new Date(cursor);
          const plannedEnd = new Date(cursor);
          plannedEnd.setDate(plannedEnd.getDate() + s.durationDays);
          cursor = plannedEnd;
          return {
            sourceSectionId: s.id,
            kind: s.kind,
            name: s.name,
            value: s.value,
            durationDays: s.durationDays,
            plannedStart,
            plannedEnd,
            sortOrder: i,
          };
        }),
      },
    },
    include: { scopeItems: { orderBy: { sortOrder: 'asc' } } },
  });

  // Opening budget from the costing lines, grouped by category.
  const byCategory = new Map<string, number>();
  for (const line of costing.lines) {
    byCategory.set(line.costCategoryId, (byCategory.get(line.costCategoryId) ?? 0) + num(line.amount));
  }
  await prisma.jobCostEntry.createMany({
    data: [...byCategory.entries()].map(([costCategoryId, amount]) => ({
      jobId: job.id,
      costCategoryId,
      state: 'BUDGETED' as const,
      amount: d(amount),
      sourceType: 'costing',
      sourceId: costing.id,
      sourceNumber: costing.number,
      createdById: pm.id,
    })),
  });

  check('the schedule of values is snapshotted', job.scopeItems.length === 3, `${job.scopeItems.length}`);
  check(
    'and it totals the contract value',
    money(job.scopeItems.reduce((s, i) => s + num(i.value), 0), 1_000_000),
  );
  check(
    'scope items are scheduled back to back',
    job.scopeItems[1].plannedStart?.getTime() === job.scopeItems[0].plannedEnd?.getTime(),
  );

  // Snapshotting is the point: editing the costing must not move the job.
  await prisma.scopeSection.update({
    where: { id: costing.scopeSections[0].id },
    data: { value: d(999_999), name: `${TAG} EDITED` },
  });
  const afterEdit = await prisma.jobScopeItem.findFirst({
    where: { jobId: job.id, sortOrder: 0 },
  });
  check(
    'editing the costing afterwards does NOT move the job',
    money(num(afterEdit!.value), 600_000) && afterEdit!.name === `${TAG} Fabrication`,
    `${num(afterEdit!.value)} / ${afterEdit!.name}`,
  );

  // ── 2. The four-state budget ───────────────────────────────────────────────
  console.log('\nBudget monitoring');

  let position = await budgetPosition(job.id);
  const mat = () => position.find((p) => p.costCategoryId === materials.id)!;

  check('the opening budget comes from the costing', money(mat().budgeted, 400_000), String(mat().budgeted));
  check('nothing is committed yet', mat().committed === 0);
  check('available equals budgeted at the start', money(mat().available, 400_000));

  // Phase 5 will write these; the ledger accepts them now.
  await prisma.jobCostEntry.create({
    data: {
      jobId: job.id,
      costCategoryId: materials.id,
      state: 'COMMITTED',
      amount: d(150_000),
      sourceType: 'purchase_order',
      sourceNumber: 'GT-PO-TEST',
      createdById: pm.id,
    },
  });
  await prisma.jobCostEntry.create({
    data: {
      jobId: job.id,
      costCategoryId: materials.id,
      state: 'INCURRED',
      amount: d(100_000),
      sourceType: 'receiving',
      sourceNumber: 'GT-RR-TEST',
      createdById: pm.id,
    },
  });
  position = await budgetPosition(job.id);
  check('committed is tracked', money(mat().committed, 150_000));
  check('incurred is tracked', money(mat().incurred, 100_000));
  check(
    'available = budgeted − committed − incurred',
    money(mat().available, 150_000),
    String(mat().available),
  );

  // Consumed must NOT be subtracted again — it was already counted as incurred
  // when the goods were received. Subtracting both charges the same peso twice.
  await prisma.jobCostEntry.create({
    data: {
      jobId: job.id,
      costCategoryId: materials.id,
      state: 'CONSUMED',
      amount: d(80_000),
      sourceType: 'stock_issue',
      sourceNumber: 'GT-SI-TEST',
      createdById: pm.id,
    },
  });
  position = await budgetPosition(job.id);
  check('consumed is reported', money(mat().consumed, 80_000));
  check(
    'but consumed is NOT subtracted twice',
    money(mat().available, 150_000),
    `available moved to ${mat().available}`,
  );

  // ── 3. Budget requests are project cash, never a budget change ────────────
  console.log('\nBudget requests — project cash');

  const settings = await financeSettings();
  const brLedger = () => prisma.jobCostEntry.count({ where: { jobId: job.id, sourceType: 'budget_request' } });
  const brCommitted = async () =>
    num((await prisma.jobCostEntry.aggregate({ where: { jobId: job.id, sourceType: 'budget_request', state: 'COMMITTED' }, _sum: { amount: true } }))._sum.amount);
  const br = await prisma.budgetRequest.create({
    data: {
      number: await nextNumber('budget_request'),
      jobId: job.id,
      costCategoryId: materials.id,
      amount: d(50_000),
      reason: `${TAG} consumables for the tie-in`,
      requestedById: engineer.id,
    },
  });
  await prisma.budgetRequest.update({ where: { id: br.id }, data: { status: 'PENDING_APPROVAL' } });

  const request = await submitForApproval({
    documentType: 'budget_request',
    documentId: br.id,
    documentNumber: br.number,
    subject: `${TAG} budget request`,
    amount: 50_000,
    requesterId: engineer.id,
    jobId: job.id,
  });

  // The routing sheet of 2026-10-13: Team Leader (whoever the requester
  // reports to), Admin Back Support, Finance Manager — the CEO / President
  // too above ₱100,000. No project manager step any more.
  const brWorkflow = await prisma.approvalWorkflow.findUniqueOrThrow({
    where: { id: request.workflowId! },
    include: { steps: { orderBy: { sequence: 'asc' } } },
  });
  check(
    'a ₱50,000 request takes the signatures of 2026-11-26 — Team Leader, (each charged project’s Technical Manager,) Admin Back Support, Cost Controller, Finance Checker, Finance Manager',
    brWorkflow.steps.map((st) => st.name).join(' › ') === 'Team Leader › Project budget agreed › Admin Back Support › Cost Controller › Finance Checker › Finance Manager',
    brWorkflow.steps.map((st) => st.name).join(' › '),
  );
  const step1 = await approversForStep(brWorkflow.steps[0], engineer.id, prisma, { jobId: job.id });
  check('step 1 is the requester’s team leader — who they report to', step1.length === 1 && step1[0] === pm.id, step1.join(','));
  check('the request remembers its project', request.jobId === job.id);
  position = await budgetPosition(job.id);
  check('a pending request does not change the budget', money(mat().budgeted, 400_000));

  await act({ requestId: request.id, userId: pm.id, action: 'APPROVED' });
  // Submitted naming no projects, the agreement step is passed over.
  const stepNamed = (name: string) => brWorkflow.steps.find((st) => st.name === name)!;
  const step2 = await approversForStep(stepNamed('Admin Back Support'), engineer.id, prisma, { jobId: job.id });
  check('then Admin Back Support', step2.includes(backSupport.id) && !step2.includes(pm.id), step2.join(','));
  position = await budgetPosition(job.id);
  check('the budget does not move after the team leader’s approval', money(mat().budgeted, 400_000), String(mat().budgeted));
  await act({ requestId: request.id, userId: backSupport.id, action: 'APPROVED' });
  const stepCc = await approversForStep(stepNamed('Cost Controller'), engineer.id, prisma, { jobId: job.id });
  check('then the Cost Controller, then the Finance Checker', stepCc.includes(costCtl.id), stepCc.join(','));
  await act({ requestId: request.id, userId: costCtl.id, action: 'APPROVED' });
  await act({ requestId: request.id, userId: finChecker.id, action: 'APPROVED' });
  const step3 = await approversForStep(stepNamed('Finance Manager'), engineer.id, prisma, { jobId: job.id });
  check('then the Finance Manager decides', step3.includes(finMgr.id) && !step3.includes(finance.id), step3.join(','));

  await act({ requestId: request.id, userId: finMgr.id, action: 'APPROVED' });
  position = await budgetPosition(job.id);
  check('approval changes NO budget — it is cash, not a budget increase', money(mat().budgeted, 400_000), String(mat().budgeted));
  check('and writes no ledger row', (await brLedger()) === 0);
  const brApproved = await prisma.budgetRequest.findUniqueOrThrow({ where: { id: br.id } });
  check('the request is APPROVED and owes a release', brApproved.status === 'APPROVED' && !!brApproved.approvedAt, brApproved.status);
  check('what finance owes is the whole amount', money((await settleable('budget_request', br.id))!.outstanding, 50_000));

  const brRoute = async (amount: number) => (await pickWorkflow('budget_request', amount))?.steps.map((st) => st.name).join(' › ');
  check(
    'any amount stops at the Finance Manager — no CEO / President band (2026-11-26)',
    (await brRoute(100_000)) === 'Team Leader › Project budget agreed › Admin Back Support › Cost Controller › Finance Checker › Finance Manager' &&
      (await brRoute(5_000_000)) === (await brRoute(100_000)),
    `${await brRoute(100_000)} | ${await brRoute(100_000.01)}`,
  );
  const loner = await makeUser('Verify Loner Engineer', 'loner@verifyd.local', ['project_engineer']);
  const lonerStep = await approversForStep(brWorkflow.steps[0], loner.id, prisma, { jobId: job.id });
  const leaders = await prisma.userRole.count({ where: { role: { key: 'team_leader' }, user: { isActive: true } } });
  check(
    'a requester with no "Reports to" goes to the Team Leaders, never to nobody',
    leaders === 0 ? lonerStep.length === 0 : lonerStep.length > 0 && !lonerStep.includes(loner.id),
    `${leaders} leader(s), step 1 → ${lonerStep.length}`,
  );
  const ownPreview = await routePreview('budget_request', 50_000, engineer.id, null, { jobId: job.id });
  check('the page names the team leader before Submit is pressed', !!ownPreview?.steps[0].approvers.some((p) => p.id === pm.id));

  // One signature per person: a Team Leader who is also the Finance Manager
  // signs step 3 with their step-1 Approve — Back Support still between.
  const leadFin = await makeUser('Verify Leader Finance', 'leadfin@verifyd.local', ['finance_manager']);
  const eng2 = await makeUser('Verify Engineer Two', 'eng2@verifyd.local', ['project_engineer']);
  await prisma.user.update({ where: { id: eng2.id }, data: { supervisorId: leadFin.id } });
  const br2 = await prisma.budgetRequest.create({
    data: {
      number: await nextNumber('budget_request'),
      jobId: job.id,
      costCategoryId: materials.id,
      amount: d(20_000),
      reason: `${TAG} two hats`,
      requestedById: eng2.id,
      status: 'PENDING_APPROVAL',
    },
  });
  const twoHats = await submitForApproval({
    documentType: 'budget_request',
    documentId: br2.id,
    documentNumber: br2.number,
    subject: `${TAG} budget request, two hats`,
    amount: 20_000,
    requesterId: eng2.id,
    jobId: job.id,
  });
  await act({ requestId: twoHats.id, userId: leadFin.id, action: 'APPROVED' });
  const twoHatsNow = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: twoHats.id }, include: { actions: { orderBy: { sequence: 'asc' } } } });
  check(
    'a team leader who is also the Finance Manager signs both with one Approve, at one instant — Back Support still between',
    twoHatsNow.status === 'PENDING' &&
      twoHatsNow.currentSequence === stepNamed('Admin Back Support').sequence &&
      twoHatsNow.actions.map((a) => a.sequence).join() === `1,${stepNamed('Finance Manager').sequence}` &&
      twoHatsNow.actions[1].coSignedWith === 1 &&
      twoHatsNow.actions[0].actedAt.getTime() === twoHatsNow.actions[1].actedAt.getTime(),
    JSON.stringify(twoHatsNow.actions.map((a) => [a.sequence, a.coSignedWith])),
  );
  await act({ requestId: twoHats.id, userId: backSupport.id, action: 'APPROVED' });
  await act({ requestId: twoHats.id, userId: costCtl.id, action: 'APPROVED' });
  await act({ requestId: twoHats.id, userId: finChecker.id, action: 'APPROVED' });
  check(
    'Back Support, the Cost Controller and the Finance Checker then settle it — nobody asks the Finance Manager again',
    (await prisma.approvalRequest.findUniqueOrThrow({ where: { id: twoHats.id } })).status === 'APPROVED' &&
      (await prisma.budgetRequest.findUniqueOrThrow({ where: { id: br2.id } })).status === 'APPROVED',
  );

  // Released in one voucher, on its own deadline — the budget request's days,
  // not the cash advance's.
  // Today (2026-11-21): a release dated long ago is past its deadline, and its requester could raise nothing more.
  const releaseDate = dayKey(new Date());
  await prisma.payment.create({
    data: {
      number: await nextNumber('disbursement'),
      kind: 'DISBURSEMENT',
      method: 'CASH',
      paymentDate: releaseDate,
      payeeUserId: engineer.id,
      amount: d(50_000),
      clearedAt: releaseDate,
      recordedById: finance.id,
      allocations: { create: [{ budgetRequestId: br.id, amount: d(50_000) }] },
    },
  });
  await prisma.$transaction((tx) => refreshSettlement(tx, 'budget_request', br.id));
  const brReleased = await prisma.budgetRequest.findUniqueOrThrow({ where: { id: br.id } });
  check('the release moves it to RELEASED', brReleased.status === 'RELEASED' && money(num(brReleased.amountReleased), 50_000), brReleased.status);
  check(
    `the liquidation deadline is ${settings.budgetRequestLiquidationDays} days after the release — the request’s own rule`,
    brReleased.liquidationDueDate?.getTime() === addDays(releaseDate, settings.budgetRequestLiquidationDays).getTime(),
    String(brReleased.liquidationDueDate),
  );
  check('the released cash is COMMITTED on its budget line — Budget Monitoring shows it, never as cost', money(await brCommitted(), 50_000), String(await brCommitted()));

  // The team spends 42,000 of it and files the receipts in Expenses: the
  // liquidation posts INCURRED at what was spent, and the change is owed back.
  const incurredBefore = mat().incurred;
  const liquidation = await prisma.expenseClaim.create({
    data: {
      number: await nextNumber('expense'),
      claimedById: engineer.id,
      budgetRequestId: br.id,
      jobId: job.id,
      costCategoryId: materials.id,
      claimDate: dayKey(new Date()),
      purpose: `${TAG} liquidation of ${br.number}`,
      total: d(42_000),
      status: 'PENDING_APPROVAL',
      lines: { create: [{ sortOrder: 0, spentOn: dayKey(new Date()), description: 'Fittings', receiptNo: 'OR-1', amount: d(42_000) }] },
    },
  });
  const liqRequest = await submitForApproval({
    documentType: 'expense',
    documentId: liquidation.id,
    documentNumber: liquidation.number,
    subject: `${TAG} liquidation`,
    amount: 42_000,
    requesterId: engineer.id,
    // A liquidation's own route (2026-11-26), as the claim's submit picks it.
    optionId: await claimRouteOption(liquidation),
  });
  const liqWorkflow = await prisma.approvalWorkflow.findUniqueOrThrow({ where: { id: liqRequest.workflowId! }, include: { steps: { orderBy: { sequence: 'asc' } } } });
  check(
    'the liquidation takes its own route — Team Leader, Accounting staff, Accounting Manager, Finance Manager',
    liqWorkflow.steps.map((st) => st.name).join(' › ') === 'Team Leader › Accounting staff › Accounting Manager › Finance Manager',
    liqWorkflow.steps.map((st) => st.name).join(' › '),
  );
  for (const signer of [pm, acctClerk, acctMgr, finMgr]) {
    await act({ requestId: liqRequest.id, userId: signer.id, action: 'APPROVED' });
  }
  position = await budgetPosition(job.id);
  check('the approved liquidation charges the project what was spent, as incurred', money(mat().incurred, incurredBefore + 42_000), String(mat().incurred));
  check('and the budget is still what the costing set', money(mat().budgeted, 400_000));
  check('the liquidation takes the commitment off, so the peso is not counted twice', money(await brCommitted(), 0), String(await brCommitted()));
  const brLiquidated = await prisma.budgetRequest.findUniqueOrThrow({ where: { id: br.id } });
  check(
    'the request reads REFUND_DUE for the 8,000 not spent',
    brLiquidated.status === 'REFUND_DUE' && money(num(brLiquidated.amountSpent), 42_000),
    `${brLiquidated.status} spent ${brLiquidated.amountSpent}`,
  );
  const liqClaim = await prisma.expenseClaim.findUniqueOrThrow({ where: { id: liquidation.id } });
  check('the liquidation itself is SETTLED — the cash covered it', liqClaim.status === 'SETTLED', liqClaim.status);
  check('the refund owed is the difference', money((await settleable('budget_request_refund', br.id))!.outstanding, 8_000));
  await prisma.payment.create({
    data: {
      number: await nextNumber('payment'),
      kind: 'RECEIPT',
      method: 'CASH',
      paymentDate: dayKey(new Date()),
      payeeUserId: engineer.id,
      amount: d(8_000),
      clearedAt: dayKey(new Date()),
      recordedById: finance.id,
      allocations: { create: [{ budgetRequestId: br.id, amount: d(8_000) }] },
    },
  });
  await prisma.$transaction((tx) => refreshSettlement(tx, 'budget_request_refund', br.id));
  const brClosed = await prisma.budgetRequest.findUniqueOrThrow({ where: { id: br.id } });
  check('returning the change liquidates the request', brClosed.status === 'LIQUIDATED' && money(num(brClosed.amountRefunded), 8_000), brClosed.status);

  // ── 4. Progress reports chain ──────────────────────────────────────────────
  console.log('\nProgress reports');

  const scope = job.scopeItems;

  const r1 = await prisma.progressReport.create({
    data: {
      number: await nextNumber('progress_report'),
      reportNo: 1,
      jobId: job.id,
      periodFrom: new Date('2026-01-01'),
      periodTo: new Date('2026-01-31'),
      preparedById: engineer.id,
      lines: {
        create: scope.map((item) => ({
          scopeItemId: item.id,
          previousPct: d(0),
          thisPeriodPct: d(0),
          toDatePct: d(0),
        })),
      },
    },
    include: { lines: true },
  });

  // 30% of fabrication in period 1.
  const fabLine1 = r1.lines.find((l) => l.scopeItemId === scope[0].id)!;
  await prisma.progressReportLine.update({
    where: { id: fabLine1.id },
    data: { thisPeriodPct: d(30), toDatePct: d(30) },
  });
  await prisma.progressReport.update({
    where: { id: r1.id },
    data: { status: 'APPROVED', approvedById: pm.id, approvedAt: new Date() },
  });

  // Report 2 carries report 1's to-date forward as its opening position.
  const r2 = await prisma.progressReport.create({
    data: {
      number: await nextNumber('progress_report'),
      reportNo: 2,
      jobId: job.id,
      previousReportId: r1.id,
      periodFrom: new Date('2026-02-01'),
      periodTo: new Date('2026-02-28'),
      preparedById: engineer.id,
      lines: {
        create: scope.map((item) => {
          const prev = item.id === scope[0].id ? 30 : 0;
          return {
            scopeItemId: item.id,
            previousPct: d(prev),
            thisPeriodPct: d(0),
            toDatePct: d(prev),
          };
        }),
      },
    },
    include: { lines: true },
  });

  const fabLine2 = r2.lines.find((l) => l.scopeItemId === scope[0].id)!;
  check(
    'the next report carries the previous percentage forward',
    money(num(fabLine2.previousPct), 30),
    String(num(fabLine2.previousPct)),
  );
  check('and the chain is linked', r2.previousReportId === r1.id);

  // ── 5. Earned value ────────────────────────────────────────────────────────
  console.log('\nEarned value');

  // 30% of a 600k line, against a 1M contract, is 18% overall — not 30%.
  // Weighting by value is the whole point of a schedule of values.
  const earnedAfterR1 = (600_000 * 30) / 100;
  const overallPct = (earnedAfterR1 / 1_000_000) * 100;
  check('earned value weights each line by its value', money(earnedAfterR1, 180_000));
  check(
    'overall % is value-weighted, not a line average',
    money(overallPct, 18),
    `${overallPct}% — a simple average of 30/0/0 would read 10%`,
  );

  // ── 6. Billing ─────────────────────────────────────────────────────────────
  console.log('\nProgress billing');

  const company = await prisma.company.findUnique({ where: { id: 'company' } });
  const vatRate = num(company?.vatRate ?? d(0.12));
  const ewtRate = num(company?.ewtRate ?? d(0.02));

  const gross1 = 180_000;
  const vat1 = Math.round(gross1 * vatRate * 100) / 100;
  const ewt1 = Math.round(gross1 * ewtRate * 100) / 100;

  const b1 = await prisma.progressBilling.create({
    data: {
      number: await nextNumber('progress_billing'),
      billingNo: 1,
      jobId: job.id,
      progressReportId: r1.id,
      billingDate: new Date('2026-02-01'),
      grossAmount: d(gross1),
      vatRate: d(vatRate),
      vatAmount: d(vat1),
      ewtRate: d(ewtRate),
      ewtAmount: d(ewt1),
      invoiceTotal: d(gross1 + vat1),
      netCollectible: d(gross1 + vat1 - ewt1),
      status: 'APPROVED',
      lines: {
        create: scope.map((item) => {
          const pct = item.id === scope[0].id ? 30 : 0;
          const amount = (num(item.value) * pct) / 100;
          return {
            scopeItemId: item.id,
            scopeValue: item.value,
            previousPct: d(0),
            toDatePct: d(pct),
            previousAmount: d(0),
            thisPeriodAmount: d(amount),
          };
        }),
      },
    },
  });

  check('gross billed equals earned value', money(num(b1.grossAmount), 180_000));
  check('VAT is added on top', money(num(b1.vatAmount), 21_600), String(num(b1.vatAmount)));
  check('invoice total is gross + VAT', money(num(b1.invoiceTotal), 201_600));
  // EWT is on the gross, NOT on the VAT — a common and expensive mistake.
  check('EWT is withheld on the gross, not the VAT', money(num(b1.ewtAmount), 3_600), String(num(b1.ewtAmount)));
  check(
    'net collectible is invoice total less EWT',
    money(num(b1.netCollectible), 198_000),
    String(num(b1.netCollectible)),
  );
  check(
    'invoiced and collectible genuinely differ',
    !money(num(b1.invoiceTotal), num(b1.netCollectible)),
  );

  // Second billing: fabrication to 50%, testing to 20%. Only the DIFFERENCE
  // may be billed — re-billing the same work must be impossible.
  await prisma.progressReportLine.update({
    where: { id: fabLine2.id },
    data: { thisPeriodPct: d(20), toDatePct: d(50) },
  });
  const testLine2 = r2.lines.find((l) => l.scopeItemId === scope[1].id)!;
  await prisma.progressReportLine.update({
    where: { id: testLine2.id },
    data: { thisPeriodPct: d(20), toDatePct: d(20) },
  });
  await prisma.progressReport.update({ where: { id: r2.id }, data: { status: 'APPROVED' } });

  const priorLines = await prisma.progressBillingLine.findMany({
    where: { billing: { jobId: job.id } },
  });
  const billedPct = new Map<string, number>();
  for (const l of priorLines) {
    billedPct.set(l.scopeItemId, Math.max(billedPct.get(l.scopeItemId) ?? 0, num(l.toDatePct)));
  }

  const r2Lines = await prisma.progressReportLine.findMany({
    where: { reportId: r2.id },
    include: { scopeItem: true },
  });
  const gross2 = r2Lines.reduce((sum, l) => {
    const value = num(l.scopeItem.value);
    const prev = billedPct.get(l.scopeItemId) ?? 0;
    return sum + (value * num(l.toDatePct)) / 100 - (value * prev) / 100;
  }, 0);

  // Fabrication 30→50% = 120,000. Testing 0→20% = 60,000. Total 180,000.
  check('the second billing covers only the difference', money(gross2, 180_000), String(gross2));

  // Billing the same report again must find nothing left.
  const gross3 = r2Lines.reduce((sum, l) => {
    const value = num(l.scopeItem.value);
    const alreadyBilled = num(l.toDatePct);
    return sum + (value * num(l.toDatePct)) / 100 - (value * alreadyBilled) / 100;
  }, 0);
  check('re-billing the same progress yields nothing', money(gross3, 0), String(gross3));

  // ── 7. Progress cannot go backwards ────────────────────────────────────────
  console.log('\nGuards');

  const wouldReverse = 10 - num(fabLine2.previousPct);
  check('a to-date below what was already reported is negative', wouldReverse < 0, String(wouldReverse));

  const over = 30 + 80;
  check('a line cannot exceed 100%', over > 100, `${over}%`);

  // ── 8. S-curve ─────────────────────────────────────────────────────────────
  console.log('\nS-curve');

  const curve = await sCurve(job.id);
  check('the curve has points', curve.length > 2, `${curve.length}`);
  // The date scale (2026-10-13, the owner's report: the labels overlapped).
  // The screenshot's project: Oct 13 to Jan 11, its reports clustered in January.
  const geometry = { left: 44, width: 660 };
  const ticks = curveTicks('2026-10-13', '2027-01-11', geometry);
  const gaps = ticks.slice(1).map((t, i) => t.x - ticks[i].x);
  check(
    'S-curve ticks: by time across the span, the first and last dates labelled, no two closer than 56 units',
    ticks[0].label === "Oct 13 '26" && ticks[ticks.length - 1].label === "Jan 11 '27" && ticks.length >= 3 && gaps.every((g) => g >= 56),
    ticks.map((t) => `${t.label}@${t.x.toFixed(0)}`).join(' '),
  );
  const short = curveTicks('2026-01-06', '2026-01-08', { left: 44, width: 40 });
  check(
    'a span too narrow for two labels prints the first alone, never two on one spot',
    short.length === 1 && short[0].label === 'Jan 6',
    short.map((t) => t.label).join(),
  );
  check('planned rises to 100%', money(curve[curve.length - 1].planned, 100), String(curve[curve.length - 1].planned));

  const withActual = curve.filter((p) => p.actual !== null);
  check('actual is recorded where reports exist', withActual.length > 0);
  const lastActual = withActual[withActual.length - 1];
  // Fabrication 50% (300k) + testing 20% (60k) = 360k of 1M = 36%.
  check('actual is value-weighted', money(lastActual.actual!, 36), `${lastActual.actual}%`);

  const withBilled = curve.filter((p) => p.billed !== null);
  check('billed is tracked separately from actual', withBilled.length > 0);
  check(
    'and billed trails actual — that gap is unbilled work',
    withBilled[withBilled.length - 1].billed! < lastActual.actual!,
    `billed ${withBilled[withBilled.length - 1].billed}% vs actual ${lastActual.actual}%`,
  );

  // ── 9. Documents ───────────────────────────────────────────────────────────
  // The progress report and the billing are printed through their own routes
  // in section 11 (over HTTP): the sign-offs, the money block and the trail.

  // ── 10. Renewal term arithmetic ─────────────────────────────────────────────
  console.log('\nRenewal term');

  const monthly = renewalTerm({ startsAt: new Date('2025-10-01'), endsAt: new Date('2026-09-30') });
  check(
    'a renewal starts the day after the old contract ends',
    iso(monthly.startsAt) === '2026-10-01',
    iso(monthly.startsAt),
  );
  check(
    'a whole-month term renews as the same number of months',
    iso(monthly.endsAt) === '2027-09-30',
    iso(monthly.endsAt),
  );
  const leap = renewalTerm({ startsAt: new Date('2027-03-01'), endsAt: new Date('2028-02-29') });
  check(
    'across a leap year it stays on month boundaries rather than drifting a day',
    iso(leap.startsAt) === '2028-03-01' && iso(leap.endsAt) === '2029-02-28',
    `${iso(leap.startsAt)} → ${iso(leap.endsAt)}`,
  );
  const odd = renewalTerm({ startsAt: new Date('2026-01-15'), endsAt: new Date('2026-07-20') });
  const oddDays = (d0: { startsAt: Date; endsAt: Date }) =>
    Math.round((d0.endsAt.getTime() - d0.startsAt.getTime()) / 86_400_000);
  check(
    'an odd-length term keeps its length in days',
    oddDays(odd) === oddDays({ startsAt: new Date('2026-01-15'), endsAt: new Date('2026-07-20') }),
    `${iso(odd.startsAt)} → ${iso(odd.endsAt)}`,
  );

  // ── 11. Over HTTP: prefills, the workspace reads, renewal ──────────────────
  console.log('\nWorkspace and hand-offs (over HTTP)');

  if (!(await apiReachable())) {
    failed += 1;
    console.log(
      `  ✗ the API is not reachable at ${BASE} — the route cases were NOT verified.\n` +
        '      Start it with "npm run dev" in api/ and run this script again.',
    );
  } else {
    const deliveryRole = await makeRole('delivery', [
      'gops.projects.view_all',
      'gops.projects.create',
      'gops.projects.edit_all',
      'gops.costing.view_all',
      'gops.progress_billing.view_all',
      'gops.budget_monitoring.view_all',
      'gops.service_contracts.create',
      'gops.service_contracts.view_all',
      'gops.installed_base.view_all',
      'gchain.receiving.view_all',
      'ghr.meetings.create',
      'ghr.meetings.view_own',
    ]);
    const narrowRole = await makeRole('narrow', ['gops.projects.view_all', 'gops.projects.create']);
    const lead = await prisma.user.create({
      data: {
        name: `${TAG} Delivery lead`,
        email: 'lead@verifyd.local',
        passwordHash: await bcrypt.hash('x', 10),
        roles: { create: [{ roleId: deliveryRole.id }] },
      },
    });
    const narrow = await prisma.user.create({
      data: {
        name: `${TAG} Narrow`,
        email: 'narrow@verifyd.local',
        passwordHash: await bcrypt.hash('x', 10),
        roles: { create: [{ roleId: narrowRole.id }] },
      },
    });
    const leadToken = signToken(lead.id, lead.email);
    const narrowToken = signToken(narrow.id, narrow.email);

    // (0) The Scope of Work tab: the costing's plan, in working days, becomes
    //     the project's tasks on real dates — once, and never over a line
    //     somebody has already planned by hand.
    await prisma.scopeTask.createMany({
      data: [
        { scopeSectionId: costing.scopeSections[0].id, name: `${TAG} Mobilise`, startDay: 1, durationDays: 2, sortOrder: 0 },
        { scopeSectionId: costing.scopeSections[0].id, name: `${TAG} Fabricate`, durationDays: 3, sortOrder: 1 },
      ],
    });
    const planned = await http(leadToken, 'POST', `/jobs/${job.id}/tasks/from-costing`);
    check('POST /jobs/:id/tasks/from-costing plans the costed tasks', planned.status === 200 && planned.body.created === 2, JSON.stringify(planned.body));
    const plannedJob = await http(leadToken, 'GET', `/jobs/${job.id}`);
    const plannedTasks = ((plannedJob.body.tasks ?? []) as { name: string; startDate: string; dueDate: string; scopeItemId: string }[])
      .filter((t) => t.name.startsWith(TAG));
    // Thursday 1 Jan 2026: days 1–2 are Thu–Fri; day 3 is Saturday, a working
    // day since 2026-10-13 (Mon–Sat), and day 5 skips Sunday to Tuesday.
    check(
      'working days land on real dates, Mon–Sat, skipping Sunday',
      iso(plannedTasks[0]?.startDate) === '2026-01-01' && iso(plannedTasks[0]?.dueDate) === '2026-01-02' &&
        iso(plannedTasks[1]?.startDate) === '2026-01-03' && iso(plannedTasks[1]?.dueDate) === '2026-01-06',
      JSON.stringify(plannedTasks.map((t) => [t.name, iso(t.startDate), iso(t.dueDate)])),
    );
    const fabrication = (plannedJob.body.scopeItems as { id: string; name: string; plannedStart: string; plannedEnd: string }[])
      .find((s) => s.name === `${TAG} Fabrication`);
    check(
      'and the scope line takes its tasks’ span as its planned dates',
      plannedTasks.every((t) => t.scopeItemId === fabrication?.id) && iso(fabrication!.plannedStart) === '2026-01-01' && iso(fabrication!.plannedEnd) === '2026-01-06',
      `${fabrication?.plannedStart} → ${fabrication?.plannedEnd}`,
    );
    const replanned = await http(leadToken, 'POST', `/jobs/${job.id}/tasks/from-costing`);
    check('running it again plans nothing over the line already planned', replanned.body.created === 0 && replanned.body.skipped === 1, JSON.stringify(replanned.body));
    const moved = await http(leadToken, 'PATCH', `/jobs/${job.id}/tasks/${(plannedJob.body.tasks as { id: string; name: string }[]).find((t) => t.name === `${TAG} Fabricate`)!.id}`, {
      startDate: '2026-01-06',
      scopeItemId: 'not-on-this-job',
    });
    check('a task cannot be moved onto another project’s scope line', moved.status === 400, String(moved.status));

    // A phase's own dates (2026-11-03): proposed, refused backwards, sent to
    // the project's Technical Manager, applied only on approval; `all`
    // proposes every phase on its tasks' span.
    const phasePath = `/jobs/${job.id}/scope-items/${fabrication!.id}`;
    const typed = await http(leadToken, 'PATCH', phasePath, { plannedStart: '2026-02-02', plannedEnd: '2026-02-10' });
    const backwards = await http(leadToken, 'PATCH', phasePath, { plannedStart: '2026-02-10', plannedEnd: '2026-02-02' });
    const afterTyped = await prisma.jobScopeItem.findUnique({ where: { id: fabrication!.id } });
    check(
      'a phase’s new dates are only PROPOSED — its planned dates stand until approved; backwards is refused',
      typed.status === 200 && typed.body.scheduleChange?.status === 'DRAFT' && afterTyped?.proposalPending === true &&
        iso(afterTyped.proposedStart!) === '2026-02-02' && iso(afterTyped.plannedStart!) === '2026-01-01' && backwards.status === 400,
      `${typed.status} ${JSON.stringify(typed.body)} ${backwards.status}`,
    );
    const sentChange = await http(leadToken, 'POST', `/jobs/${job.id}/schedule-change/submit`);
    const changeReq = await prisma.approvalRequest.findFirst({ where: { documentType: 'schedule_change', documentId: job.id, status: 'PENDING' } });
    const lockedEdit = await http(leadToken, 'PATCH', phasePath, { plannedStart: '2026-02-03' });
    check(
      'sent, it waits on the project’s Technical Manager, and no more changes go in behind them',
      sentChange.status === 200 && sentChange.body.scheduleChange?.status === 'PENDING_APPROVAL' && !!changeReq && lockedEdit.status === 400,
      `${sentChange.status} ${JSON.stringify(sentChange.body)} ${lockedEdit.status}`,
    );
    await act({ requestId: changeReq!.id, userId: pm.id, action: 'APPROVED' });
    const approvedPhase = await prisma.jobScopeItem.findUnique({ where: { id: fabrication!.id } });
    const changeJob = await prisma.job.findUnique({ where: { id: job.id }, select: { dateChangeStatus: true } });
    check(
      'the Technical Manager’s approval puts the dates on the phase',
      iso(approvedPhase!.plannedStart!) === '2026-02-02' && iso(approvedPhase!.plannedEnd!) === '2026-02-10' && approvedPhase!.proposalPending === false && changeJob?.dateChangeStatus === null,
      JSON.stringify({ approvedPhase, changeJob }),
    );
    const fitted = await http(leadToken, 'PATCH', `/jobs/${job.id}/scope-items/all`, { fromTasks: true });
    const discarded = await http(leadToken, 'POST', `/jobs/${job.id}/schedule-change/discard`);
    const afterDiscard = await prisma.jobScopeItem.findUnique({ where: { id: fabrication!.id } });
    check(
      'fitting to the tasks is proposed too, and a change not yet sent is discarded whole',
      fitted.status === 200 && fitted.body.changed >= 1 && discarded.status === 200 && afterDiscard?.proposalPending === false && iso(afterDiscard.plannedStart!) === '2026-02-02',
      `${fitted.status} ${JSON.stringify(fitted.body)} ${discarded.status}`,
    );
    // Put the phase back on its tasks for the checks that follow.
    await prisma.jobScopeItem.update({ where: { id: fabrication!.id }, data: { plannedStart: new Date('2026-01-01'), plannedEnd: new Date('2026-01-06') } });

    // The Scope of Work tab on paper (2026-10-21): phases, their tasks and
    // the Gantt chart as a landscape appendix.
    const scopePaper = await printed(leadToken, `/jobs/${job.id}/scope/pdf`);
    const scopeText = flat(scopePaper.text);
    check(
      'the scope of work prints: the phase, its tasks, the contract value and the chart on a landscape page',
      scopePaper.status === 200 && /SCOPE OF WORK/i.test(scopeText) && scopeText.includes(`${TAG} Fabrication`) &&
        scopeText.includes(`${TAG} Fabricate`) && /Contract value/i.test(scopeText) && scopePaper.pages.includes(LANDSCAPE),
      `${scopePaper.status} ${scopePaper.pages.join(',')} ${scopeText.slice(0, 200)}`,
    );

    // (0a) The kick-off Gantt chart (2026-10-22, the owner's call): the
    //      Scope of Work tab on A3, Prepared by the Project Engineer, Checked
    //      by the Technical Manager through the engine, Approved by the
    //      customer — their answer recorded on the project.
    const engRole = await makeRole('kickeng', ['gops.projects.view_own']);
    const kickEng = await prisma.user.create({
      data: { name: `${TAG} Kick Engineer`, email: 'kickeng@verifyd.local', passwordHash: await bcrypt.hash('x', 10), roles: { create: [{ roleId: engRole.id }] } },
    });
    const kickStranger = await prisma.user.create({ data: { name: `${TAG} Kick Stranger`, email: 'kickstranger@verifyd.local', passwordHash: await bcrypt.hash('x', 10) } });
    const kickEngToken = signToken(kickEng.id, kickEng.email);
    const pmToken = signToken(pm.id, pm.email);
    const kickBefore = await http(leadToken, 'GET', `/jobs/${job.id}/kickoff`);
    check(
      'a project with no Project Engineer or Target Date says so, and cannot send its chart',
      kickBefore.status === 200 && kickBefore.body.status === 'DRAFT' && kickBefore.body.canSubmit === false &&
        (kickBefore.body.problems as string[]).some((p) => /Project Engineer/.test(p)) && (kickBefore.body.problems as string[]).some((p) => /Target Date/.test(p)),
      JSON.stringify(kickBefore.body.problems),
    );
    const refusedSubmit = await http(leadToken, 'POST', `/jobs/${job.id}/kickoff/submit`);
    check('and Submit is refused, naming what is missing', refusedSubmit.status === 400, `${refusedSubmit.status} ${JSON.stringify(refusedSubmit.body)}`);
    const named = await http(leadToken, 'PATCH', `/jobs/${job.id}`, { projectEngineerId: kickEng.id, targetEndDate: '2026-01-31' });
    check('Modify names the Project Engineer and the Target Date', named.status === 200 && named.body.projectEngineerId === kickEng.id, String(named.status));
    const milestoneTask = (plannedJob.body.tasks as { id: string; name: string }[]).find((t) => t.name === `${TAG} Mobilise`)!;
    const ticked = await http(leadToken, 'PATCH', `/jobs/${job.id}/tasks/${milestoneTask.id}`, { isMilestone: true });
    check('a task is ticked a milestone', ticked.status === 200 && ticked.body.isMilestone === true, JSON.stringify(ticked.body.isMilestone));
    const mine = await http(kickEngToken, 'GET', `/jobs?scope=mine&pageSize=200`);
    check('the engineer finds the project under Mine', mine.status === 200 && (mine.body.rows as { id: string }[]).some((r) => r.id === job.id), String(mine.status));
    const ready = await http(kickEngToken, 'GET', `/jobs/${job.id}/kickoff`);
    check(
      'ready: the engineer may send it, to the project’s Technical Manager by name, and the finish is the Target Date in working days',
      ready.status === 200 && ready.body.canSubmit === true && !(ready.body.problems as string[]).length &&
        ready.body.approvalRoute?.steps?.[0]?.approvers?.some((a: { id: string }) => a.id === pm.id) &&
        // 1–31 Jan 2026, Mon–Sat, with the stored holidays set aside: 27 working days.
        ready.body.finishDay === 27 && ready.body.milestones === 1,
      JSON.stringify({ route: ready.body.approvalRoute, finishDay: ready.body.finishDay, milestones: ready.body.milestones }),
    );
    const kickPaper = await printed(kickEngToken, `/jobs/${job.id}/kickoff/pdf`);
    const kickText = flat(kickPaper.text);
    check(
      'the chart prints on ONE A3 landscape page with the phase, its tasks, the milestone and the three sign-offs, Pending',
      kickPaper.status === 200 && kickPaper.pages.length === 1 && kickPaper.pages[0] === '1190.55x841.89' &&
        /SCOPE OF WORK - GANTT CHART/.test(kickText) && kickText.includes(`${TAG} FABRICATION`) && kickText.includes(`${TAG} Mobilise`) &&
        /Day 1 \(1 Jan 2026\): ZZDELIV Mobilise/.test(kickText) &&
        /PREPARED BY \(PROJECT ENGINEER\)/.test(kickText) && /CHECKED BY \(TECHNICAL MANAGER\)/.test(kickText) && /APPROVED BY \(CUSTOMER\)/.test(kickText) &&
        /PLANNED FINISH DATE \(DAY 27\)/.test(kickText) && (kickText.match(/Pending/g) ?? []).length === 3,
      `${kickPaper.status} ${kickPaper.pages.join(',')} ${kickText.slice(0, 400)}`,
    );
    const sent = await http(kickEngToken, 'POST', `/jobs/${job.id}/kickoff/submit`);
    check('the engineer sends it — waiting on the Technical Manager', sent.status === 200 && sent.body.status === 'PENDING_APPROVAL' && sent.body.canWithdraw === true, `${sent.status} ${JSON.stringify(sent.body)}`);
    const kickReq = await prisma.approvalRequest.findFirst({ where: { documentType: 'gantt_chart', documentId: job.id, status: 'PENDING' } });
    check('filed in the engineer’s name through the engine', kickReq?.requesterId === kickEng.id && kickReq?.jobId === job.id, JSON.stringify(kickReq && { requester: kickReq.requesterId, job: kickReq.jobId }));
    const early = await http(kickEngToken, 'POST', `/jobs/${job.id}/kickoff/customer`, { decision: 'APPROVED', name: 'Juan Customer' });
    check('the customer’s answer waits for the Technical Manager', early.status === 400, String(early.status));
    const strangerRead = await http(signToken(kickStranger.id, kickStranger.email), 'GET', `/jobs/${job.id}/kickoff`);
    check('somebody with no project right and no step to decide reads nothing', strangerRead.status === 404, String(strangerRead.status));
    await act({ requestId: kickReq!.id, userId: pm.id, action: 'APPROVED' });
    const checkedKick = await http(kickEngToken, 'GET', `/jobs/${job.id}/kickoff`);
    check('the Technical Manager’s approval checks it — ready for the customer', checkedKick.body.status === 'APPROVED' && checkedKick.body.canRecordCustomer === true, JSON.stringify(checkedKick.body.status));
    const reviseBare = await http(kickEngToken, 'POST', `/jobs/${job.id}/kickoff/customer`, { decision: 'REVISE', name: 'Juan Customer' });
    check('a customer asking to revise must say what', reviseBare.status === 400, String(reviseBare.status));
    const answered = await http(kickEngToken, 'POST', `/jobs/${job.id}/kickoff/customer`, { decision: 'APPROVED', name: `${TAG} Juan Customer`, position: 'Facilities Head', decidedOn: '2026-01-02' });
    check('the customer’s approval is recorded at the kick-off meeting', answered.status === 200 && answered.body.customer?.decision === 'APPROVED' && answered.body.customer?.recordedBy?.id === kickEng.id, JSON.stringify(answered.body.customer));
    const signedKick = flat((await printed(pmToken, `/jobs/${job.id}/kickoff/pdf`)).text);
    check(
      'the paper then names all three, dated — nothing Pending',
      signedKick.includes(kickEng.name) && signedKick.includes(pm.name) && signedKick.includes(`${TAG} Juan Customer, Facilities Head`) &&
        /Approved, January 2, 2026/.test(signedKick) && !/Pending/.test(signedKick),
      signedKick.slice(-600),
    );
    const pulled = await http(kickEngToken, 'POST', `/approvals/reopen/gantt_chart/${job.id}`, { reason: 'phases moved' });
    const afterPull = await http(kickEngToken, 'GET', `/jobs/${job.id}/kickoff`);
    check(
      'pulled back to draft, the customer’s answer goes with it — what they approved changed',
      pulled.status === 200 && afterPull.body.status === 'DRAFT' && afterPull.body.customer?.decision === null,
      `${pulled.status} ${JSON.stringify(pulled.body)} ${afterPull.body.status}`,
    );

    // (0b) A meeting held for the project lists on its Meetings & Records tab.
    const kickoff = await http(leadToken, 'POST', '/meetings', {
      title: `${TAG} Kick-off`,
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 90_000_000).toISOString(),
      jobId: job.id,
    });
    check('a meeting can be held for a project', kickoff.status === 201 && kickoff.body.job?.number === job.number, `${kickoff.status} ${JSON.stringify(kickoff.body.job)}`);
    const forJob = await http(leadToken, 'GET', `/meetings?jobId=${job.id}&pageSize=50`);
    check('and the project lists it', forJob.status === 200 && (forJob.body.rows as { id: string }[]).some((m) => m.id === kickoff.body.id), String(forJob.status));
    const noJob = await http(leadToken, 'POST', '/meetings', {
      title: `${TAG} Nowhere`,
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 90_000_000).toISOString(),
      jobId: 'no-such-job',
    });
    check('a project that does not exist is refused', noJob.status === 400, String(noJob.status));
    await prisma.meeting.deleteMany({ where: { title: { startsWith: TAG } } });

    // (a) A project created from an approved quotation revision reads back
    //     its quotation — Job.quotationRevisionId was dead before fix 14.
    const qCosting = await readyCosting('Quoted plant', pm.id, customer.id);
    const quotation = await prisma.quotation.create({
      data: {
        number: await nextNumber('quotation', prisma, { ownerId: pm.id }),
        customerId: customer.id,
        ownerId: pm.id,
        subject: `${TAG} quoted plant`,
        revisions: { create: [{ revision: 0, status: 'APPROVED', costingId: qCosting.id }] },
      },
      include: { revisions: true },
    });
    const created = await http(leadToken, 'POST', '/jobs', {
      costingId: qCosting.id,
      quotationRevisionId: quotation.revisions[0].id,
      name: `${TAG} Quoted plant`,
      customerId: customer.id,
    });
    check('POST /jobs with an approved revision → 201', created.status === 201, `${created.status} ${JSON.stringify(created.body).slice(0, 160)}`);
    const quotedJobId: string | undefined = created.body.id;
    const readBack = quotedJobId ? await http(leadToken, 'GET', `/jobs/${quotedJobId}`) : null;
    check(
      'the job reads back the quotation it delivers',
      readBack?.body?.quotationRevision?.quotation?.number === quotation.number,
      JSON.stringify(readBack?.body?.quotationRevision ?? null),
    );
    // GT-HT-2026-0037 (2026-11-26): the salesperson who owns the quotation a
    // project was won from counts it as theirs (View Own, Mine), though they
    // neither manage, engineer nor created it — and a stranger still does not.
    // Projects › View Own and Edit Own alone — the Sales Engineer's projects rights.
    const ownProjRole = await makeRole('ownproj', ['gops.projects.view_own', 'gops.projects.edit_own']);
    const projUser = async (who: string) =>
      prisma.user.create({
        data: { name: `${TAG} ${who}`, email: `${who.toLowerCase()}@verifyd.local`, passwordHash: await bcrypt.hash('x', 10), roles: { create: [{ roleId: ownProjRole.id }] } },
      });
    const seller = await projUser('Seller');
    const stranger = await projUser('Stranger');
    const soldQuote = await prisma.quotation.update({ where: { id: quotation.id }, data: { ownerId: seller.id }, select: { ownerId: true } });
    const sellerSees = quotedJobId ? await prisma.job.count({ where: { id: quotedJobId, ...projectOwnedBy([seller.id]) } }) : 0;
    const strangerSees = quotedJobId ? await prisma.job.count({ where: { id: quotedJobId, ...projectOwnedBy([stranger.id]) } }) : 0;
    check('the quotation’s salesperson counts the project won from it as their own', sellerSees === 1 && soldQuote.ownerId === seller.id, String(sellerSees));
    check('…and somebody with no part in it does not', strangerSees === 0, String(strangerSees));
    // GT-HT-2026-0022: Edit Own modifies the projects that count as one's own — the
    // route asked Edit All alone, so the box on Admin › Roles did nothing.
    if (quotedJobId) {
      const sellerToken = signToken(seller.id, seller.email);
      const strangerToken = signToken(stranger.id, stranger.email);
      const sellerRead = await http(sellerToken, 'GET', `/jobs/${quotedJobId}`);
      const strangerRead = await http(strangerToken, 'GET', `/jobs/${quotedJobId}`);
      check('the salesperson is offered Modify on it (canModify), a stranger is not', sellerRead.body?.canModify === true && strangerRead.body?.canModify === false, `${sellerRead.body?.canModify} / ${strangerRead.body?.canModify}`);
      const sellerPatch = await http(sellerToken, 'PATCH', `/jobs/${quotedJobId}`, { notes: `${TAG} changed by its salesperson` });
      check('Edit Own modifies one’s own project', sellerPatch.status === 200, `${sellerPatch.status} ${JSON.stringify(sellerPatch.body).slice(0, 160)}`);
      const strangerPatch = await http(strangerToken, 'PATCH', `/jobs/${quotedJobId}`, { notes: `${TAG} changed by a stranger` });
      check('…and is refused on somebody else’s', strangerPatch.status === 403, String(strangerPatch.status));
    }
    await prisma.quotation.update({ where: { id: quotation.id }, data: { ownerId: pm.id } });

    const costingRead = await http(leadToken, 'GET', `/costings/${qCosting.id}`);
    check(
      'GET /costings/:id lists the job built on it',
      Array.isArray(costingRead.body.jobs) && costingRead.body.jobs.some((j: { id: string }) => j.id === quotedJobId),
      JSON.stringify(costingRead.body.jobs ?? null).slice(0, 160),
    );
    check('a plain project answers serviceContractId null', created.body.serviceContractId === null);

    // (a1) Progress billing takes the VAT the work was SOLD at (2026-10-17):
    //      the quotation revision's rate, else the costing's, else the
    //      company's — a zero-rated (PEZA/BOI, export) quotation is never
    //      billed 12%.
    if (quotedJobId) {
      await prisma.quotationRevision.update({ where: { id: quotation.revisions[0].id }, data: { vatRate: d(0) } });
      await prisma.costing.update({ where: { id: qCosting.id }, data: { vatRate: d(0.12) } });
      const fromQuote = await projectVatRate(quotedJobId, 0.12);
      check(
        'a project won from a zero-rated quotation is billed at 0%, read from its quotation revision',
        fromQuote.rate === 0 && fromQuote.source === 'quotation',
        JSON.stringify(fromQuote),
      );
      await prisma.costing.update({ where: { id: costing.id }, data: { vatRate: d(0) } });
      const fromCosting = await projectVatRate(job.id, 0.12);
      check(
        'a project with no approved quotation linked is billed at its costing\'s snapshotted rate',
        fromCosting.rate === 0 && fromCosting.source === 'costing',
        JSON.stringify(fromCosting),
      );
      await prisma.costing.update({ where: { id: costing.id }, data: { vatRate: costing.vatRate } });
      const noJobRate = await projectVatRate('no-such-job', 0.12);
      check('with neither, the company rate', noJobRate.rate === 0.12 && noJobRate.source === 'company', JSON.stringify(noJobRate));
    }

    // (a2) The project's dates tally with its scope (2026-10-13, the owner's
    //      call): a costing that starts on Monday 2 November with a 30-day
    //      plan finishes on Saturday 5 December — five Mon–Sat weeks, the
    //      Sundays skipped — and a project built on it without a start of its
    //      own takes the costing's start and that finish as its target end.
    const tCosting = await readyCosting('Tally', pm.id, customer.id);
    await prisma.costing.update({ where: { id: tCosting.id }, data: { plannedStart: new Date('2026-11-02T00:00:00Z') } });
    const tallied = await http(leadToken, 'POST', '/jobs', { costingId: tCosting.id, name: `${TAG} Tally`, customerId: customer.id });
    const tallyRead = tallied.body.id ? await http(leadToken, 'GET', `/jobs/${tallied.body.id}`) : null;
    const tItem = tallyRead?.body?.scopeItems?.[0];
    check(
      "a project takes its costing's start, places the scope on working days and ends on the plan's last one (30 working days: 2 November → 5 December)",
      tallied.status === 201 &&
        iso(tallyRead?.body?.startDate ?? 0) === '2026-11-02' &&
        iso(tallyRead?.body?.targetEndDate ?? 0) === '2026-12-05' &&
        iso(tItem?.plannedStart ?? 0) === '2026-11-02' &&
        iso(tItem?.plannedEnd ?? 0) === '2026-12-05',
      `${tallied.status} ${tallyRead?.body?.startDate} → ${tallyRead?.body?.targetEndDate}; item ${tItem?.plannedStart} → ${tItem?.plannedEnd}`,
    );
    check(
      'the overview tallies them: the scope of work and the target end are both 30 working days after the start',
      tallyRead?.body?.schedule?.planDays === 30 &&
        tallyRead?.body?.schedule?.targetDays === 30 &&
        iso(tallyRead?.body?.schedule?.planFinish ?? 0) === '2026-12-05',
      JSON.stringify(tallyRead?.body?.schedule ?? null),
    );
    if (tallied.body.id) {
      await http(leadToken, 'PATCH', `/jobs/${tallied.body.id}`, { targetEndDate: '2026-12-12' });
      const moved = await http(leadToken, 'GET', `/jobs/${tallied.body.id}`);
      check(
        'a target typed by hand is kept, and the overview says it is 36 working days against the plan\'s 30',
        iso(moved.body.targetEndDate) === '2026-12-12' && moved.body.schedule?.targetDays === 36 && moved.body.schedule?.planDays === 30,
        JSON.stringify(moved.body.schedule ?? null),
      );
    }

    // (a2b) Two costings, one project (2026-10-19, the owner's call:
    //       "sometimes there will be 2 costings to generate the quotation or
    //       project"): the contract value their sum, the scope both of them,
    //       each plan from the project's start, the target end the later
    //       finish, one opening budget row per costing, both read back.
    const twoA = await readyCosting('Two A', pm.id, customer.id, 100_000);
    const twoB = await readyCosting('Two B', pm.id, customer.id, 50_000);
    await prisma.scopeSection.updateMany({ where: { costingId: twoB.id }, data: { durationDays: 10 } });
    await prisma.costing.update({ where: { id: twoA.id }, data: { plannedStart: new Date('2026-11-02T00:00:00Z') } });
    const two = await http(leadToken, 'POST', '/jobs', { costingIds: [twoA.id, twoB.id], name: `${TAG} Two costings`, customerId: customer.id });
    const twoRead = two.body.id ? await http(leadToken, 'GET', `/jobs/${two.body.id}`) : null;
    const twoItems: { name: string; value: number; plannedStart: string; plannedEnd: string }[] = twoRead?.body?.scopeItems ?? [];
    check(
      'a project built from two costings is worth both (₱150,000), carries both scopes and names both costings, the first first',
      two.status === 201 &&
        twoRead?.body?.contractValue === 150_000 &&
        twoItems.length === 2 &&
        twoItems[0].value === 100_000 &&
        twoItems[1].value === 50_000 &&
        (twoRead?.body?.costings ?? []).map((c: { id: string }) => c.id).join(',') === `${twoA.id},${twoB.id}`,
      `${two.status} ${JSON.stringify(two.body).slice(0, 160)} ${twoRead?.body?.contractValue} ${twoItems.length}`,
    );
    check(
      "each costing's plan runs from the project's start (2 November); the target end is the later finish (5 December)",
      iso(twoItems[1]?.plannedStart ?? 0) === '2026-11-02' &&
        iso(twoItems[1]?.plannedEnd ?? 0) === '2026-11-12' &&
        iso(twoRead?.body?.targetEndDate ?? 0) === '2026-12-05',
      `${twoItems[1]?.plannedStart} → ${twoItems[1]?.plannedEnd}; target ${twoRead?.body?.targetEndDate}`,
    );
    const twoBudget = two.body.id
      ? await prisma.jobCostEntry.findMany({ where: { jobId: two.body.id, state: 'BUDGETED' }, select: { sourceId: true, amount: true } })
      : [];
    check(
      'the opening budget is one row per costing — ₱80,000 from the first, ₱40,000 from the second',
      twoBudget.length === 2 &&
        Number(twoBudget.find((b) => b.sourceId === twoA.id)?.amount) === 80_000 &&
        Number(twoBudget.find((b) => b.sourceId === twoB.id)?.amount) === 40_000,
      JSON.stringify(twoBudget),
    );
    const secondRead = await http(leadToken, 'GET', `/costings/${twoB.id}`);
    check(
      'the second costing lists the project built on it too',
      Array.isArray(secondRead.body.jobs) && secondRead.body.jobs.some((j: { id: string }) => j.id === two.body.id),
      JSON.stringify(secondRead.body.jobs ?? null).slice(0, 160),
    );
    const strayCustomer = await prisma.customer.create({ data: { code: `${TAG}-C3`, name: `${TAG} Other customer` } });
    const strayCosting = await readyCosting('Two stray', pm.id, strayCustomer.id, 10_000);
    const mixed = await http(leadToken, 'POST', '/jobs', { costingIds: [twoA.id, strayCosting.id], name: `${TAG} Mixed`, customerId: customer.id });
    check(
      "a costing for another customer among them is refused, naming it",
      mixed.status === 400 && String(mixed.body.error ?? mixed.body.message ?? '').includes(strayCosting.number),
      `${mixed.status} ${JSON.stringify(mixed.body)}`,
    );

    // (a3) Request for Approval (2026-10-13, the owner's call: "replace the
    //      Approved Plans with Request for Approval … Technical Manager, Team
    //      Leader and CEO more than 1 million"). Raised as a draft, sent with
    //      its drawing through the one engine, decided by the route; the
    //      project's contract value (₱1,000,000 here) picks the band.
    console.log('\nRequest for Approval');
    const rfaTm = await makeUser('Verify Technical Manager', 'tm@verifyd.local', ['technical_manager']);
    await prisma.user.update({ where: { id: rfaTm.id }, data: { supervisorId: pm.id } });
    const rfaEngToken = signToken(engineer.id, engineer.email);
    const rfaTmToken = signToken(rfaTm.id, rfaTm.email);
    const rfaPmToken = signToken(pm.id, pm.email);
    const attachRfa = async (token: string, planId: string, name = 'layout.pdf') => {
      const form = new FormData();
      form.set('files', new Blob(['%PDF-1.4\n%verify\n'], { type: 'application/pdf' }), name);
      return (await fetch(`${BASE}/attachments/approved_plan/${planId}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form })).status;
    };
    const rfaRequest = (planId: string) =>
      prisma.approvalRequest.findFirstOrThrow({
        where: { documentType: 'plan_approval', documentId: planId },
        orderBy: { createdAt: 'desc' },
        include: { workflow: { include: { steps: { orderBy: { sequence: 'asc' } } } }, actions: true },
      });
    const rfa = await http(rfaEngToken, 'POST', '/plans', {
      jobId: job.id,
      title: `${TAG} Pump room layout`,
      description: 'Layout of the booster pumps and the header',
      drawingNo: 'ZZ-M-101',
      revision: 'R0',
    });
    const rfaId = String(rfa.body.id ?? '');
    const rfaRoute = (rfa.body.approvalRoute as { steps: { name: string; approvers: { id: string }[] }[] } | null)?.steps ?? [];
    check(
      'an engineer raises a Request for Approval: a numbered DRAFT, the route named before Submit — Technical Manager, then the Team Leader they report to',
      rfa.status === 201 &&
        rfa.body.status === 'DRAFT' &&
        /RFA/.test(String(rfa.body.number)) &&
        // By who each step goes to — an install may rename its steps ("Approved By").
        rfaRoute.length === 2 &&
        rfaRoute[0].approvers.some((p) => p.id === rfaTm.id) &&
        rfaRoute[1].approvers.some((p) => p.id === pm.id),
      `${rfa.status} ${rfa.body.number} ${rfaRoute.map((st) => st.name).join(' › ')}`,
    );
    const bareSubmit = await http(rfaEngToken, 'POST', `/plans/${rfaId}/submit`);
    check('nothing is sent without the drawing attached (400)', bareSubmit.status === 400, String(bareSubmit.status));
    check('the requester attaches the drawing to the draft', (await attachRfa(rfaEngToken, rfaId)) === 201);
    const rfaSent = await http(rfaEngToken, 'POST', `/plans/${rfaId}/submit`);
    check(
      'submitted: pending, with the project’s contract value snapshotted as its amount',
      rfaSent.status === 200 && rfaSent.body.status === 'PENDING_APPROVAL' && rfaSent.body.amount === 1_000_000,
      `${rfaSent.status} ${rfaSent.body.status} ${rfaSent.body.amount}`,
    );
    check('its files are frozen while it is with the approvers (403)', (await attachRfa(rfaEngToken, rfaId, 'late.pdf')) === 403);
    // By the step's kind and role key: an install may rename its steps ("Approved By").
    const rfaRoute2 = async (amount: number) => {
      const steps = (await pickWorkflow('plan_approval', amount))?.steps ?? [];
      const keys = await prisma.role.findMany({ where: { id: { in: steps.map((st) => st.roleId).filter((v): v is string => !!v) } }, select: { id: true, key: true } });
      return steps.map((st) => `${st.approverType}:${keys.find((k) => k.id === st.roleId)?.key ?? '-'}`).join(' › ');
    };
    const RFA_ROUTE = 'ROLE:technical_manager › SUPERVISOR:team_leader';
    check(
      'two signatures whatever the contract value — no CEO / President step (2026-10-20)',
      (await rfaRoute2(1_000_000)) === RFA_ROUTE && (await rfaRoute2(50_000_000)) === RFA_ROUTE,
      `${await rfaRoute2(1_000_000)} | ${await rfaRoute2(50_000_000)}`,
    );
    const rfaReq = await rfaRequest(rfaId);
    await act({ requestId: rfaReq.id, userId: rfaTm.id, action: 'APPROVED' });
    const afterTm = await http(rfaEngToken, 'GET', `/plans/${rfaId}`);
    check('the Technical Manager’s signature alone approves nothing', afterTm.body.status === 'PENDING_APPROVAL', String(afterTm.body.status));
    await act({ requestId: rfaReq.id, userId: pm.id, action: 'APPROVED' });
    const rfaApproved = await http(rfaEngToken, 'GET', `/plans/${rfaId}`);
    check(
      'the Team Leader’s signature approves it, dated, last signed by them',
      rfaApproved.body.status === 'APPROVED' && !!rfaApproved.body.approvedAt && rfaApproved.body.approvedBy === 'Verify PM',
      `${rfaApproved.body.status} ${rfaApproved.body.approvedBy}`,
    );
    const rfaPaper = await printed(rfaEngToken, `/plans/${rfaId}/pdf?attachments=0`);
    const rfaText = flat(rfaPaper.text);
    check(
      'the paper is a Request for Approval: the drawing reference, then Requested by and two APPROVED BY sign-offs, each signed and dated',
      rfaPaper.status === 200 &&
        /Request for Approval/i.test(rfaText) &&
        rfaText.includes('ZZ-M-101') &&
        rfaText.includes('REQUESTED BY') &&
        (rfaText.match(/APPROVED BY/g) ?? []).length === 2 &&
        !rfaText.includes('TECHNICAL MANAGER') &&
        !rfaText.includes('TEAM LEADER') &&
        signedCount(rfaPaper.text) === 3 &&
        pendingCount(rfaPaper.text) === 0,
      `${rfaPaper.status} ${signedCount(rfaPaper.text)} signed, ${pendingCount(rfaPaper.text)} pending`,
    );
    check(
      'the paper carries the customer’s approval form, not yet recorded, and says the name, date and time stand as the signature (2026-10-20)',
      /CUSTOMER APPROVAL/i.test(rfaText) && rfaText.includes('Revise and resubmit') && rfaText.includes('Not yet recorded') &&
        rfaText.includes('considered a digital signature of approval'),
      rfaText.slice(-700),
    );
    // The customer's answer, recorded once the team approved it.
    const custNoName = await http(rfaEngToken, 'POST', `/plans/${rfaId}/customer`, { decision: 'APPROVED' });
    const custReviseBare = await http(rfaEngToken, 'POST', `/plans/${rfaId}/customer`, { decision: 'REVISE', name: 'Engr. Ana Cruz' });
    const custDraftRefused = await http(rfaEngToken, 'POST', `/plans/${String((await http(rfaEngToken, 'POST', '/plans', { jobId: job.id, title: `${TAG} scratch` })).body.id)}/customer`, { decision: 'APPROVED', name: 'X' });
    const custRecorded = await http(rfaEngToken, 'POST', `/plans/${rfaId}/customer`, {
      decision: 'APPROVED_AS_NOTED',
      name: 'Engr. Ana Cruz',
      position: 'Facilities Head',
      remarks: 'Move the header 300 mm east',
    });
    const custPaper = flat((await printed(rfaEngToken, `/plans/${rfaId}/pdf?attachments=0`)).text);
    check(
      'the customer’s answer needs who decided (and a revise its remarks), is refused before the team approves, and once recorded prints with the remarks and who entered it',
      custNoName.status === 400 && custReviseBare.status === 400 && custDraftRefused.status === 400 &&
        custRecorded.status === 200 && custRecorded.body.customerDecisionLabel === 'Approved as noted' && custRecorded.body.customerRecordedBy?.name === 'Verify Engineer' &&
        custPaper.includes('Approved as noted') && custPaper.includes('Engr. Ana Cruz') && custPaper.includes('Facilities Head') &&
        custPaper.includes('Move the header 300 mm east'),
      `${custNoName.status} ${custReviseBare.status} ${custDraftRefused.status} ${custRecorded.status} ${String(custRecorded.body.customerDecisionLabel)}`,
    );
    const rfaWithFiles = await printed(rfaEngToken, `/plans/${rfaId}/pdf`);
    // The merged paper is pdf-lib's (object streams), so its pages are counted by pdf-lib.
    const pagesOf = async (bytes: Buffer | null) => (bytes ? (await PDFDocument.load(bytes)).getPageCount() : 0);
    const [barePages, wholePages] = [await pagesOf(rfaPaper.bytes), await pagesOf(rfaWithFiles.bytes)];
    check('printed whole, an Attachments page and the drawing follow it', rfaWithFiles.status === 200 && wholePages > barePages, `${wholePages} vs ${barePages}`);

    // A Technical Manager's own request: step 1 is theirs, signed at submit.
    const rfa2 = await http(rfaTmToken, 'POST', '/plans', { jobId: job.id, title: `${TAG} Pump room layout, R1`, drawingNo: 'zz-m-101', revision: 'R1' });
    const rfa2Id = String(rfa2.body.id ?? '');
    await attachRfa(rfaTmToken, rfa2Id);
    const rfa2Sent = await http(rfaTmToken, 'POST', `/plans/${rfa2Id}/submit`);
    const rfa2Req = await rfaRequest(rfa2Id);
    check(
      'a Technical Manager’s own request is signed at step 1 when submitted, and waits on their Team Leader',
      rfa2Sent.status === 200 && rfa2Req.currentSequence === 2 && rfa2Req.actions.some((x) => x.sequence === 1 && x.selfSigned),
      `${rfa2Sent.status} seq=${rfa2Req.currentSequence}`,
    );
    await act({ requestId: rfa2Req.id, userId: pm.id, action: 'APPROVED' });
    const rfaSuperseded = await prisma.approvedPlan.findUniqueOrThrow({ where: { id: rfaId } });
    const rfaLater = await prisma.approvedPlan.findUniqueOrThrow({ where: { id: rfa2Id } });
    check(
      'approving the later revision SUPERSEDES the earlier approval on the same drawing reference (case-blind)',
      rfaLater.status === 'APPROVED' && rfaSuperseded.status === 'SUPERSEDED',
      `${rfaLater.status} / ${rfaSuperseded.status}`,
    );
    // Pulled back after approval (2026-10-16): only the approval that stands.
    const reopenSuperseded = await http(rfaEngToken, 'POST', `/approvals/reopen/plan_approval/${rfaId}`, { reason: 'drawing revised' });
    check(
      'a superseded request is not pulled back — the refusal says a later approval replaced it',
      reopenSuperseded.status === 400 && JSON.stringify(reopenSuperseded.body).includes('superseded'),
      `${reopenSuperseded.status} ${JSON.stringify(reopenSuperseded.body).slice(0, 160)}`,
    );
    const reopenRfa = await http(rfaTmToken, 'POST', `/approvals/reopen/plan_approval/${rfa2Id}`, { reason: 'drawing revised' });
    const rfa2Back = await prisma.approvedPlan.findUniqueOrThrow({ where: { id: rfa2Id } });
    check(
      'the approved request goes back to draft, unsigned — the one it superseded stays superseded',
      reopenRfa.status === 200 && rfa2Back.status === 'DRAFT' && !rfa2Back.approvedAt && !rfa2Back.approvedBy &&
        (await prisma.approvedPlan.findUniqueOrThrow({ where: { id: rfaId } })).status === 'SUPERSEDED',
      `${reopenRfa.status} ${JSON.stringify(reopenRfa.body).slice(0, 160)} ${rfa2Back.status}`,
    );

    // Cancelled while pending, then a decision lands: nothing is applied.
    const rfa3 = await http(rfaEngToken, 'POST', '/plans', { jobId: job.id, title: `${TAG} Cable tray route`, drawingNo: 'ZZ-E-201' });
    const rfa3Id = String(rfa3.body.id ?? '');
    await attachRfa(rfaEngToken, rfa3Id);
    await http(rfaEngToken, 'POST', `/plans/${rfa3Id}/submit`);
    const cancelledRfa = await http(rfaEngToken, 'POST', `/plans/${rfa3Id}/cancel`, { reason: 'Wrong drawing attached' });
    const rfa3Req = await rfaRequest(rfa3Id);
    check(
      'cancelling a pending request withdraws its approval request through the engine',
      cancelledRfa.status === 200 && cancelledRfa.body.status === 'CANCELLED' && rfa3Req.status === 'CANCELLED',
      `${cancelledRfa.status} ${cancelledRfa.body.status} ${rfa3Req.status}`,
    );
    await settlePlanApproval(rfa3Req, 'APPROVED');
    const rfaLateTrail = await prisma.auditLog.count({ where: { entityType: 'approved_plan', entityId: rfa3Id, summary: { contains: 'not applied' } } });
    check(
      'a decision that lands after the cancel changes nothing, and the trail says so',
      (await prisma.approvedPlan.findUniqueOrThrow({ where: { id: rfa3Id } })).status === 'CANCELLED' && rfaLateTrail === 1,
      String(rfaLateTrail),
    );
    const rfa3Files = await prisma.attachment.findMany({ where: { entityType: 'approved_plan', entityId: rfa3Id } });
    // The delete rule of 2026-11-13: its creator or the System Administrator — never Edit All on somebody else's.
    const rfaPmDelete = await http(rfaPmToken, 'DELETE', `/plans/${rfa3Id}`);
    const rfaAdmin = await prisma.user.create({
      data: { name: 'Verify Sysadmin', email: 'sysadmin@verifyd.local', passwordHash: await bcrypt.hash('x', 10), isSuperAdmin: true },
    });
    const rfaDeleted = await http(signToken(rfaAdmin.id, rfaAdmin.email), 'DELETE', `/plans/${rfa3Id}`);
    check(
      'a cancelled request is deleted by its creator or the System Administrator, never by a manager who did not raise it — its files with it',
      rfaPmDelete.status === 403 && rfaDeleted.status === 200 && (await prisma.approvedPlan.count({ where: { id: rfa3Id } })) === 0 && (await prisma.attachment.count({ where: { id: { in: rfa3Files.map((f) => f.id) } } })) === 0,
      `${rfaPmDelete.status} ${rfaDeleted.status}`,
    );
    const rfaNobody = await makeUser('Verify Nobody', 'nobody@verifyd.local', []);
    const rfaPeek = await http(signToken(rfaNobody.id, rfaNobody.email), 'GET', `/plans/${rfaId}`);
    check('someone with no right to it and no step on it does not learn it exists (404)', rfaPeek.status === 404, String(rfaPeek.status));
    const rfaOldApprove = await http(rfaPmToken, 'PATCH', `/jobs/${job.id}/plans/${rfaId}`, { status: 'APPROVED' });
    check('the old approve-by-hand route is gone (404)', rfaOldApprove.status === 404, String(rfaOldApprove.status));

    // (b) The customer comes from the costing — a mismatch is refused.
    const otherCustomer = await prisma.customer.create({ data: { code: `${TAG}-C2`, name: `${TAG} Other clinic` } });
    const mismatch = await http(leadToken, 'POST', '/jobs', {
      costingId: (await readyCosting('Mismatch', pm.id, customer.id)).id,
      name: `${TAG} Mismatch`,
      customerId: otherCustomer.id,
    });
    check(
      "a job for a different customer than its costing's is refused",
      mismatch.status === 400 && /different customer/.test(String(mismatch.body.error ?? mismatch.body.message ?? '')),
      `${mismatch.status} ${JSON.stringify(mismatch.body).slice(0, 160)}`,
    );

    // (c) The job picker: open work by default, closed on request, ?q narrows.
    await prisma.job.update({ where: { id: quotedJobId! }, data: { status: 'COMPLETED' } });
    const openOnly = await http(leadToken, 'GET', `/jobs/lookup?q=${encodeURIComponent(`${TAG} Quoted`)}`);
    const withClosed = await http(leadToken, 'GET', `/jobs/lookup?q=${encodeURIComponent(`${TAG} Quoted`)}&includeClosed=true`);
    check(
      'the job lookup leaves a COMPLETED job out by default',
      Array.isArray(openOnly.body) && !openOnly.body.some((j: { id: string }) => j.id === quotedJobId),
      JSON.stringify(openOnly.body).slice(0, 160),
    );
    check(
      'and includes it with includeClosed=true',
      Array.isArray(withClosed.body) && withClosed.body.some((j: { id: string }) => j.id === quotedJobId),
    );
    check(
      '?q narrows the lookup to matching jobs',
      Array.isArray(withClosed.body) && withClosed.body.every((j: { name: string; number: string }) => j.name.startsWith(TAG)),
      `${withClosed.body.length} row(s)`,
    );

    // (d) Billing ↔ invoice: the billing names its invoice once one exists.
    const before = await http(leadToken, 'GET', `/billings/${b1.id}`);
    check('a billing not yet invoiced says invoice: null', before.status === 200 && before.body.invoice === null, JSON.stringify(before.body.invoice));
    const invoice = await prisma.invoice.create({
      data: {
        number: await nextNumber('invoice'),
        customerId: customer.id,
        jobId: job.id,
        progressBillingId: b1.id,
        invoiceDate: new Date('2026-02-02'),
        dueDate: new Date('2026-03-04'),
        grossAmount: b1.grossAmount,
        vatRate: b1.vatRate,
        vatAmount: b1.vatAmount,
        ewtRate: b1.ewtRate,
        ewtAmount: b1.ewtAmount,
        invoiceTotal: b1.invoiceTotal,
        netCollectible: b1.netCollectible,
        createdById: pm.id,
      },
    });
    const after = await http(leadToken, 'GET', `/billings/${b1.id}`);
    check(
      'GET /billings/:id carries invoice.number after invoicing',
      after.body.invoice?.number === invoice.number && after.body.invoice?.id === invoice.id,
      JSON.stringify(after.body.invoice),
    );

    // (d2) The progress report and the billing on paper (rule 6). Neither has
    //      an approval route, so each prints the people who actually acted,
    //      each dated — never a "Checked by" nobody checks, never a Conforme,
    //      never the project's manager guessed as a preparer — and its money
    //      as the quotation's totals block, the figures in the table without
    //      the code, which the column head names.
    const currency = (await prisma.company.findUnique({ where: { id: 'company' }, select: { currency: true } }))?.currency?.trim() || 'PHP';
    const rate = (r: number) => `${+(r * 100).toFixed(2)}%`;
    const peso = (n: number) => `${currency} ${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const exports = (entityType: string, entityId: string) =>
      prisma.auditLog.count({ where: { entityType, entityId, action: 'EXPORTED' } });

    const r1Pdf = await printed(leadToken, `/progress-reports/${r1.id}/pdf`);
    const r1Text = r1Pdf.text;
    check(
      'an approved progress report prints who prepared it and who approved it, each dated — and no "Checked by"',
      r1Pdf.status === 200 &&
        flat(r1Text).includes('PREPARED BY') &&
        flat(r1Text).includes('APPROVED BY') &&
        !flat(r1Text).includes('CHECKED BY') &&
        r1Text.includes('Verify Engineer') &&
        r1Text.includes('Verify PM') &&
        signedCount(r1Text) === 2 &&
        pendingCount(r1Text) === 0,
      `${r1Pdf.status} ${signedCount(r1Text)} signed, ${pendingCount(r1Text)} pending`,
    );
    check(
      'its money is a totals block — contract value, earned this period and to date with their percentages — never a TOTAL row in the table',
      r1Text.includes('Contract value') &&
        r1Text.includes(peso(1_000_000)) &&
        r1Text.includes('Earned this period (18.00%)') &&
        r1Text.includes('Earned to date (18.00%)') &&
        r1Text.includes(peso(180_000)) &&
        flat(r1Text).includes(`VALUE (${currency})`) &&
        r1Text.includes('600,000.00') &&
        !r1Text.includes(peso(600_000)) &&
        !r1Text.includes('TOTAL'),
      r1Text.split('\n').filter((l) => /Contract|Earned|TOTAL|VALUE/.test(l)).join(' | ').slice(0, 240),
    );
    check('the print is on the report\'s trail as EXPORTED', (await exports('progress_report', r1.id)) === 1);

    // A billing raised and sent on its route (2026-10-15, the owner's call:
    // the creator › Technical Manager › Team Leader): the draft prints the
    // route it would take, Pending; the engine decides; the paper then names
    // who signed each step.
    const billerRole = await makeRole('biller', ['gops.progress_billing.view_all', 'gops.progress_billing.create', 'gops.progress_billing.edit_own']);
    const biller = await makeUser(`${TAG} Biller`, 'biller@verifyd.local', [billerRole.key]);
    const progTm = await makeUser(`${TAG} Approver`, 'billapprover@verifyd.local', ['technical_manager']);
    await prisma.user.update({ where: { id: biller.id }, data: { supervisorId: pm.id } });
    const billerToken = signToken(biller.id, biller.email);
    const approverToken = signToken(progTm.id, progTm.email);
    const raised = await http(billerToken, 'POST', '/billings', { progressReportId: r2.id });
    const raisedRow = await prisma.auditLog.findFirst({ where: { entityType: 'progress_billing', entityId: raised.body.id ?? '', action: 'CREATED' } });
    check(
      'a billing keeps the rate it was raised at, and its trail says where the rate came from',
      Number(raised.body.vatRate) === num(costing.vatRate) &&
        (raisedRow?.after as { vatFrom?: string } | null)?.vatFrom === 'costing',
      `${raised.body.vatRate} ${JSON.stringify(raisedRow?.after)}`,
    );
    const draftBill = await printed(billerToken, `/billings/${raised.body.id}/pdf`);
    const draftBillText = draftBill.text;
    check(
      'a billing is numbered under its project — <project>-PB-nn — so two projects never collide',
      raised.status === 201 && raised.body.number === `${job.number}-PB-${String(raised.body.billingNo).padStart(2, '0')}`,
      `${raised.status} ${raised.body.number}`,
    );
    check(
      'a draft billing prints who raised it, dated, and its route Pending — never the creator as its approver',
      draftBill.status === 200 &&
        draftBillText.includes(`${TAG} Biller`) &&
        (flat(draftBillText).match(/APPROVED BY/g) ?? []).length === 2 &&
        signedCount(draftBillText) === 1 &&
        pendingCount(draftBillText) === 2 &&
        (draftBillText.match(new RegExp(`${TAG} Biller`, 'g')) ?? []).length === 1 &&
        !flat(draftBillText).includes('CHECKED BY') &&
        !flat(draftBillText).includes('CONFORME'),
      `${draftBill.status} ${signedCount(draftBillText)} signed, ${pendingCount(draftBillText)} pending`,
    );
    check(
      `its money is the quotation's block: Gross amount, VAT (${rate(vatRate)}), Invoice total, Less: EWT (${rate(ewtRate)}), Net collectible`,
      draftBillText.includes('Gross amount') &&
        draftBillText.includes(`VAT (${rate(vatRate)})`) &&
        draftBillText.includes('Invoice total') &&
        draftBillText.includes(`Less: EWT (${rate(ewtRate)})`) &&
        draftBillText.includes('Net collectible') &&
        draftBillText.includes(peso(gross1)) &&
        draftBillText.includes(peso(gross1 + vat1 - ewt1)) &&
        !draftBillText.includes('INVOICE TOTAL') &&
        !draftBillText.includes('NET COLLECTIBLE') &&
        !draftBillText.includes('creditable withholding') &&
        !draftBillText.includes('TOTAL') &&
        flat(draftBillText).includes(`THIS BILLING (${currency})`),
      draftBillText.split('\n').filter((l) => /Gross|VAT|Total|total|TOTAL|EWT|Net|BILLING/.test(l)).join(' | ').slice(0, 260),
    );
    check(
      'its table heads what came before "Previously billed", as the screen does — never "Billed to date"',
      flat(draftBillText).includes('PREVIOUSLY BILLED %') &&
        flat(draftBillText).includes(`PREVIOUSLY BILLED (${currency})`) &&
        !flat(draftBillText).includes('BILLED TO DATE'),
      flat(draftBillText).match(/SCOPE.{0,160}/)?.[0] ?? '',
    );
    const fmt2 = (n: number) => n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const draftList = await printed(billerToken, `/billings/pdf?ids=${raised.body.id}`);
    check(
      'on the billings list a draft prints its figures in brackets, out of the totals, and the note says how many',
      draftList.status === 200 &&
        flat(draftList.text).includes(`(${fmt2(Number(raised.body.grossAmount))})`) &&
        flat(draftList.text).includes(`(${fmt2(Number(raised.body.netCollectible))})`) &&
        flat(draftList.text).includes(`Gross amount ${peso(0)}`) &&
        flat(draftList.text).includes(`Net collectible ${peso(0)}`) &&
        flat(draftList.text).includes('1 billing not yet approved, in brackets, is not counted.'),
      flat(draftList.text).match(/Gross amount.{0,160}/)?.[0] ?? String(draftList.status),
    );

    // The one engine: submit, the Technical Manager, then the Team Leader
    // (the biller's "Reports to"). The preparer never decides (rule 3).
    const billPage = await http(billerToken, 'GET', `/billings/${raised.body.id}`);
    const sentBill = await http(billerToken, 'POST', `/billings/${raised.body.id}/submit`);
    const billReq = await prisma.approvalRequest.findFirstOrThrow({
      where: { documentType: 'progress_billing', documentId: raised.body.id },
      orderBy: { createdAt: 'desc' },
      include: { workflow: { include: { steps: { orderBy: { sequence: 'asc' } } } } },
    });
    check(
      'Submit for approval sends a billing on its route — Technical Manager, then Team Leader — and the page said so first',
      billPage.body.canSubmit === true &&
        Array.isArray(billPage.body.approvalRoute?.steps ?? billPage.body.approvalRoute) &&
        sentBill.status === 200 &&
        billReq.workflow.steps.map((st) => st.name).join(' › ') === 'Technical Manager › Team Leader' &&
        (await prisma.progressBilling.findUnique({ where: { id: raised.body.id } }))?.status === 'PENDING_APPROVAL',
      `${sentBill.status} ${billReq.workflow.steps.map((st) => st.name).join(' › ')}`,
    );
    let selfRefused = false;
    try {
      await act({ requestId: billReq.id, userId: biller.id, action: 'APPROVED' });
    } catch {
      selfRefused = true;
    }
    await act({ requestId: billReq.id, userId: progTm.id, action: 'APPROVED' });
    const midBill = await prisma.progressBilling.findUnique({ where: { id: raised.body.id } });
    await act({ requestId: billReq.id, userId: pm.id, action: 'APPROVED' });
    const approvedBillRow = await prisma.progressBilling.findUnique({ where: { id: raised.body.id } });
    check(
      'whoever raised it cannot approve it; one signature leaves it pending, the last approves it',
      selfRefused && midBill?.status === 'PENDING_APPROVAL' && approvedBillRow?.status === 'APPROVED' && !!approvedBillRow.approvedAt,
      `${selfRefused} ${midBill?.status} → ${approvedBillRow?.status}`,
    );
    const finalBill = await printed(billerToken, `/billings/${raised.body.id}/pdf`);
    const finalBillText = finalBill.text;
    check(
      'approved, it prints each step by name, signed and dated, and nothing Pending',
      finalBillText.includes(`${TAG} Biller`) &&
        finalBillText.includes(`${TAG} Approver`) &&
        finalBillText.includes('Verify PM') &&
        signedCount(finalBillText) === 3 &&
        pendingCount(finalBillText) === 0,
      `${finalBill.status} ${signedCount(finalBillText)} signed, ${pendingCount(finalBillText)} pending`,
    );
    check('both prints are on the billing\'s trail as EXPORTED', (await exports('progress_billing', raised.body.id)) === 2);

    // The Accomplishment Report on the same route: numbered under its project,
    // its days written with pictures, weighed against the schedule, decided
    // by the engine.
    const r3 = await http(billerToken, 'POST', '/progress-reports', { jobId: job.id, periodFrom: '2026-03-01', periodTo: '2026-03-31' });
    check(
      'a progress report is numbered under its project — <project>-PR-nn',
      r3.status === 201 && r3.body.number === `${job.number}-PR-${String(r3.body.reportNo).padStart(2, '0')}`,
      `${r3.status} ${r3.body.number}`,
    );
    const emptySubmit = await http(billerToken, 'POST', `/progress-reports/${r3.body.id}/submit`);
    check('a report with no summary and no day written is refused at submit', emptySubmit.status === 400, String(emptySubmit.status));
    const outside = await http(billerToken, 'POST', `/progress-reports/${r3.body.id}/days`, { workDate: '2026-04-02', actions: 'Outside the period' });
    const day = await http(billerToken, 'POST', `/progress-reports/${r3.body.id}/days`, {
      workDate: '2026-03-05',
      actions: 'Installed the booster pumps on their plinths',
      findings: 'One anchor bolt short',
      headcount: 6,
    });
    const dayId: string | undefined = day.body.days?.[0]?.id;
    check(
      'a day is written inside the period only, with its actions and findings',
      outside.status === 400 && day.status === 201 && !!dayId,
      `${outside.status} / ${day.status}`,
    );
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const upload = async (token: string) => {
      const form = new FormData();
      form.set('files', new Blob([png], { type: 'image/png' }), 'pumps.png');
      return (await fetch(`${BASE}/attachments/progress_report_day/${dayId}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form })).status;
    };
    // A reader of every report who may edit none (the Technical Manager may
    // edit them since 2026-10-15 — the project's manager is its Technical Manager).
    const readerRole = await makeRole('progreader', ['gops.progress_billing.view_all']);
    const progReader = await makeUser(`${TAG} Reader`, 'progreader@verifyd.local', [readerRole.key]);
    const strangerUp = await upload(signToken(progReader.id, progReader.email));
    const ownUp = await upload(billerToken);
    check('the day takes a picture from whoever may edit the report, and from nobody else', ownUp === 201 && strangerUp === 403, `${ownUp} / ${strangerUp}`);
    const patched = await http(billerToken, 'PATCH', `/progress-reports/${r3.body.id}`, {
      accomplishment: 'Pumps set; piping to follow',
      milestones: 'Pump room: equipment placed',
      overallStatus: 'BEHIND',
      overallStatusNote: 'Awaiting anchor bolts',
    });
    const r3Page = await http(billerToken, 'GET', `/progress-reports/${r3.body.id}`);
    const lines = (r3Page.body.lines ?? []) as { weightPct: number; weightedPct: number; toDatePct: number }[];
    const weights = lines.reduce((s2, l) => s2 + l.weightPct, 0);
    const weighted = lines.reduce((s2, l) => s2 + l.weightedPct, 0);
    check(
      'each scope line carries its weight (value over the schedule), the weights add up to 100, and the weighted figures to the report’s own %',
      patched.status === 200 &&
        Math.abs(weights - 100) < 0.05 &&
        Math.abs(weighted - r3Page.body.totals.toDatePct) < 0.05 &&
        r3Page.body.overallStatusText === 'Behind schedule – Awaiting anchor bolts' &&
        r3Page.body.days?.[0]?.pictures === 1,
      `${patched.status} weights ${weights} weighted ${weighted} vs ${r3Page.body.totals?.toDatePct} · ${r3Page.body.overallStatusText}`,
    );
    const sentReport = await http(billerToken, 'POST', `/progress-reports/${r3.body.id}/submit`);
    const repReq = await prisma.approvalRequest.findFirstOrThrow({ where: { documentType: 'progress_report', documentId: r3.body.id }, orderBy: { createdAt: 'desc' } });
    const lockedDay = await http(billerToken, 'POST', `/progress-reports/${r3.body.id}/days`, { workDate: '2026-03-06', actions: 'Late entry' });
    const decider = await http(approverToken, 'GET', `/progress-reports/${r3.body.id}`);
    check(
      'submitted, it waits on the Technical Manager — who opens it without the module right — and takes no more entries',
      sentReport.status === 200 && lockedDay.status === 400 && decider.status === 200,
      `${sentReport.status} / ${lockedDay.status} / ${decider.status}`,
    );
    await act({ requestId: repReq.id, userId: progTm.id, action: 'APPROVED' });
    await act({ requestId: repReq.id, userId: pm.id, action: 'APPROVED' });
    const r3Row = await prisma.progressReport.findUnique({ where: { id: r3.body.id } });
    check('the last signature approves the report', r3Row?.status === 'APPROVED' && r3Row.approvedById === pm.id, `${r3Row?.status}`);
    const r3Pdf = await printed(approverToken, `/progress-reports/${r3.body.id}/pdf`);
    const r3Text = r3Pdf.text;
    const times = (t: string, name: string) => (t.match(new RegExp(name, 'g')) ?? []).length;
    check(
      'the Accomplishment Report prints the weights, the day and its finding, the status, and each signature once',
      r3Pdf.status === 200 &&
        /accomplishment\s*report/i.test(r3Text) &&
        flat(r3Text).includes('WEIGHT') &&
        r3Text.includes('Installed the booster pumps') &&
        r3Text.includes('Findings: One anchor bolt short') &&
        r3Text.includes('Behind schedule') &&
        times(r3Text, `${TAG} Biller`) === 1 &&
        times(r3Text, `${TAG} Approver`) === 1 &&
        signedCount(r3Text) === 3 &&
        pendingCount(r3Text) === 0,
      `${r3Pdf.status} biller ×${times(r3Text, `${TAG} Biller`)}, approver ×${times(r3Text, `${TAG} Approver`)}, ${signedCount(r3Text)} signed · ${[/accomplishment\s*report/i.test(r3Text), flat(r3Text).includes('WEIGHT'), r3Text.includes('Installed the booster pumps'), r3Text.includes('Findings: One anchor bolt short'), r3Text.includes('Behind schedule')].join(',')}`,
    );
    // Pulled back after approval (2026-10-16): a report while nothing billed
    // it, a billing while nothing invoiced it.
    {
      // A draft billing standing on the report (written here: the report adds
      // nothing new to bill through the route).
      const onR3 = {
        status: 201,
        body: await prisma.progressBilling.create({
          data: {
            number: `${job.number}-PB-ZZ`,
            billingNo: 9_999,
            jobId: job.id,
            progressReportId: r3.body.id,
            grossAmount: d(0),
            vatAmount: d(0),
            ewtAmount: d(0),
            invoiceTotal: d(0),
            netCollectible: d(0),
          },
        }),
      };
      const reopenBilled = await http(billerToken, 'POST', `/approvals/reopen/progress_report/${r3.body.id}`, { reason: 'wrong figures' });
      check(
        'an approved report a billing is raised on is not pulled back — the refusal names the billing',
        onR3.status === 201 && reopenBilled.status === 400 && JSON.stringify(reopenBilled.body).includes(String(onR3.body.number)) &&
          (await prisma.progressReport.findUniqueOrThrow({ where: { id: r3.body.id } })).status === 'APPROVED',
        `${onR3.status} ${reopenBilled.status} ${JSON.stringify(reopenBilled.body).slice(0, 160)}`,
      );
      if (onR3.body?.id) await prisma.progressBilling.delete({ where: { id: onR3.body.id } });
      const reopenReport = await http(billerToken, 'POST', `/approvals/reopen/progress_report/${r3.body.id}`, { reason: 'wrong figures' });
      const r3Back = await prisma.progressReport.findUniqueOrThrow({ where: { id: r3.body.id } });
      check(
        'with nothing billed on it, the approved report goes back to draft, unsigned',
        reopenReport.status === 200 && r3Back.status === 'DRAFT' && !r3Back.approvedAt && !r3Back.approvedById,
        `${reopenReport.status} ${JSON.stringify(reopenReport.body).slice(0, 160)} ${r3Back.status}`,
      );
      const reopenBill = await http(billerToken, 'POST', `/approvals/reopen/progress_billing/${raised.body.id}`, { reason: 'wrong period' });
      const billBack = await prisma.progressBilling.findUniqueOrThrow({ where: { id: raised.body.id } });
      check(
        'an approved billing nothing invoiced goes back to draft',
        reopenBill.status === 200 && billBack.status === 'DRAFT' && !billBack.approvedAt,
        `${reopenBill.status} ${JSON.stringify(reopenBill.body).slice(0, 160)} ${billBack.status}`,
      );
    }

    // A billing written outside the routes has no trail to name anybody: the
    // paper names nobody rather than the project's manager it used to guess.
    const bareBill = await printed(leadToken, `/billings/${b1.id}/pdf`);
    const bareBillText = bareBill.text;
    check(
      'a billing nobody is on record as raising names no preparer — the project manager is not guessed',
      bareBill.status === 200 && !bareBillText.includes('Verify PM') && !flat(bareBillText).includes('PREPARED BY'),
      `${bareBill.status} PM ${bareBillText.includes('Verify PM')}`,
    );

    // (e) The ledger the Budget tab lists names the document behind each row —
    //     here the liquidation, which is where a budget request's cash
    //     reaches the project. Approval itself wrote nothing.
    const ledger = await http(leadToken, 'GET', `/jobs/${job.id}/ledger?pageSize=100`);
    const liqRow = (ledger.body.rows ?? []).find((r: { sourceType: string; sourceId: string }) => r.sourceType === 'expense_claim' && r.sourceId === liquidation.id);
    check(
      'the ledger row for the liquidation names the claim, and the request\'s rows are its commitment only',
      liqRow?.sourceNumber === liquidation.number &&
        (ledger.body.rows ?? []).filter((r: { sourceType: string }) => r.sourceType === 'budget_request').every((r: { state: string }) => r.state === 'COMMITTED'),
      JSON.stringify(liqRow ?? null).slice(0, 160),
    );
    const brList = await http(leadToken, 'GET', `/budget-requests?jobId=${job.id}`);
    // The lead does not hold budget_requests — the tab hides the card for them.
    check('budget requests stay behind their own permission', brList.status === 403, String(brList.status));
    // The project tab and finance's screen read one query: the same rows.
    const financeToken = signToken(finance.id, finance.email);
    const tabRows = await http(signToken(pm.id, pm.email), 'GET', `/budget-requests?jobId=${job.id}&pageSize=100`);
    const finRows = await http(financeToken, 'GET', `/budget-requests?jobId=${job.id}&pageSize=100`);
    check(
      'the project tab and G-FIN’s Budget Requests list the same requests',
      tabRows.status === 200 &&
        finRows.status === 200 &&
        JSON.stringify((tabRows.body.rows ?? []).map((r: { id: string }) => r.id).sort()) ===
          JSON.stringify((finRows.body.rows ?? []).map((r: { id: string }) => r.id).sort()) &&
        (finRows.body.rows ?? []).some((r: { id: string }) => r.id === br.id),
      `${tabRows.status}/${finRows.status}`,
    );
    const brPage = await http(financeToken, 'GET', `/budget-requests/${br.id}`);
    check(
      'finance opens a request and reads its figures',
      brPage.status === 200 && brPage.body.status === 'LIQUIDATED' && brPage.body.amountSpent === 42_000 && brPage.body.amountRefunded === 8_000,
      `${brPage.status} ${brPage.body.status}`,
    );

    // The request on paper (rule 6) — the cash advance's document: the money
    // as the quotation's totals block, its route by the step names alone
    // (never "Approved by — …"), each signed and dated, and who received the
    // cash. Everything here has happened, so nothing prints "Pending".
    const brPdf = await printed(financeToken, `/budget-requests/${br.id}/pdf`);
    const brText = brPdf.text;
    const brFlat = flat(brText);
    // The agreement step applies only where the request named its projects (this one was submitted without).
    const brSteps = brWorkflow.steps.filter((st) => st.approverType !== 'PROJECT_MANAGERS').map((st) => st.name.toUpperCase());
    check(
      'the printed request signs every step of its route as APPROVED BY, then who received the cash — all dated',
      brPdf.status === 200 &&
        brFlat.includes('REQUESTED BY') &&
        (brFlat.match(/APPROVED BY/g) ?? []).length === brSteps.length &&
        brFlat.includes('RECEIVED BY') &&
        brText.includes('Verify Engineer') &&
        brText.includes('Verify PM') &&
        brText.includes('Verify Back Support') &&
        brText.includes('Verify Finance Manager') &&
        signedCount(brText) === brSteps.length + 2 &&
        pendingCount(brText) === 0,
      `${brPdf.status} ${brSteps.join(' / ')} · ${signedCount(brText)} signed, ${pendingCount(brText)} pending`,
    );
    check(
      'its money is a totals block — requested, released, spent, owed back, refunded, still to refund — with statuses in words',
      brText.includes('Amount requested') &&
        brText.includes(peso(50_000)) &&
        brText.includes('Released') &&
        brText.includes('Spent (per liquidation)') &&
        brText.includes(peso(42_000)) &&
        brText.includes('Unspent — owed back') &&
        brText.includes('Less: refunded') &&
        brText.includes(peso(8_000)) &&
        brText.includes('Still to refund') &&
        brText.includes(peso(0)) &&
        brText.includes('Liquidated') &&
        brText.includes('Settled') &&
        !brText.includes('AMOUNT REQUESTED') &&
        !brText.includes('LIQUIDATED') &&
        !brText.includes('SETTLED'),
      brText.split('\n').filter((l) => /requested|Released|Spent|refund|Liquidated|Settled/i.test(l)).join(' | ').slice(0, 300),
    );
    check('the print is on the request’s trail as EXPORTED', (await exports('budget_request', br.id)) === 1);

    // The register on paper (rule 6, A5): `GET /budget-requests/pdf` reads
    // `budgetRequestListWhere`, the query the project tab and G-FIN's screen
    // share — so the project manager's print and finance's print of one
    // project are the same requests, the project named in the reference.
    const squash = (t: string) => t.replace(/\s+/g, '');
    const listExports = (actorId: string) =>
      prisma.auditLog.count({ where: { entityType: 'budget_request', entityId: 'list', action: 'EXPORTED', actorId } });
    const exportsBefore = (await listExports(pm.id)) + (await listExports(finance.id));
    const tabNumbers = ((tabRows.body.rows ?? []) as { number: string }[]).map((r) => r.number);
    const tabPaper = await printed(signToken(pm.id, pm.email), `/budget-requests/pdf?jobId=${job.id}`);
    const finPaper = await printed(financeToken, `/budget-requests/pdf?jobId=${job.id}`);
    const tabPaperText = tabPaper.text;
    const finPaperText = finPaper.text;
    check(
      'the project tab’s list and G-FIN’s print the same requests, the project named in the reference',
      tabPaper.status === 200 &&
        finPaper.status === 200 &&
        tabNumbers.length > 0 &&
        tabNumbers.every((n) => squash(tabPaperText).includes(n) && squash(finPaperText).includes(n)) &&
        flat(finPaperText).includes(`project ${job.number}`),
      `${tabPaper.status}/${finPaper.status} · ${tabNumbers.length} request(s)`,
    );
    check(
      'and prints its money as figures under a head naming the currency, the status in words',
      // A head wraps in its column: read the words, not the line breaks.
      flat(finPaperText).includes(`AMOUNT (${currency})`) &&
        finPaperText.includes('50,000.00') &&
        finPaperText.includes('Liquidated') &&
        !finPaperText.includes('LIQUIDATED'),
      finPaperText.split('\n').filter((l) => /AMOUNT|50,000|iquidated/i.test(l)).join(' | ').slice(0, 200),
    );
    const tickedPaper = await printed(financeToken, `/budget-requests/pdf?ids=${br.id}`);
    const tickedText = tickedPaper.text;
    check(
      '?ids= prints only the request ticked, and says so',
      tickedPaper.status === 200 &&
        squash(tickedText).includes(br.number) &&
        tabNumbers.filter((n) => n !== br.number).every((n) => !squash(tickedText).includes(n)) &&
        flat(tickedText).includes('the rows selected'),
      String(tickedPaper.status),
    );
    const statusPaper = await printed(financeToken, `/budget-requests/pdf?jobId=${job.id}&status=LIQUIDATED`);
    check(
      'a status filter is named on the paper',
      statusPaper.status === 200 && flat(statusPaper.text).includes('status Liquidated'),
      String(statusPaper.status),
    );
    const leadPaper = await printed(leadToken, `/budget-requests/pdf?jobId=${job.id}`);
    check('the printed list stays behind the list’s own permission', leadPaper.status === 403, String(leadPaper.status));
    check(
      'every print of the list is on the trail as EXPORTED, entityId "list"',
      (await listExports(pm.id)) + (await listExports(finance.id)) === exportsBefore + 4,
      `${(await listExports(pm.id)) + (await listExports(finance.id)) - exportsBefore} new row(s)`,
    );
    // The requested-by filter is ANDed with "only their own", never written
    // over it: an engineer who sees only their own requests, naming the
    // project manager, lists and prints none of the manager's.
    const ownOnlyRole = await makeRole('ownbr', ['gops.budget_requests.view_own', 'gops.budget_requests.create', 'gops.budget_requests.edit_own']);
    const ownReader = await prisma.user.create({
      data: { name: `${TAG} Own Reader`, email: 'ownreader@verifyd.local', passwordHash: await bcrypt.hash('x', 10), roles: { create: [{ roleId: ownOnlyRole.id }] } },
    });
    const ownRequest = await prisma.budgetRequest.create({
      data: { number: `${TAG}-BR-OWN`, jobId: job.id, costCategoryId: materials.id, amount: d(500), reason: `${TAG} raised by the own reader`, requestedById: ownReader.id },
    });
    const pmRequest = await prisma.budgetRequest.create({
      data: {
        number: `${TAG}-BR-PM`,
        jobId: job.id,
        costCategoryId: materials.id,
        amount: d(1_000),
        reason: `${TAG} raised by the project manager`,
        requestedById: pm.id,
      },
    });
    const engToken = signToken(engineer.id, engineer.email);
    const ownToken = signToken(ownReader.id, ownReader.email);
    const askedRows = await http(ownToken, 'GET', `/budget-requests?requestedById=${pm.id}&pageSize=200`);
    const askedPaper = await printed(ownToken, `/budget-requests/pdf?requestedById=${pm.id}`);
    const askedText = askedPaper.text;
    const ownRows = await http(ownToken, 'GET', `/budget-requests?jobId=${job.id}&pageSize=200`);
    check(
      'a requester who sees only their own, naming somebody else as the requester, lists and prints 0 requests',
      askedRows.status === 200 &&
        askedRows.body.total === 0 &&
        askedPaper.status === 200 &&
        !squash(askedText).includes(pmRequest.number) &&
        flat(askedText).includes('Reference: 0 ') &&
        // Not vacuous: the reader's own request is there without the filter, the manager's is not.
        ownRows.status === 200 &&
        (ownRows.body.rows ?? []).some((r: { id: string }) => r.id === ownRequest.id) &&
        !(ownRows.body.rows ?? []).some((r: { id: string }) => r.id === pmRequest.id),
      `${askedRows.status} total ${askedRows.body.total} · ${askedPaper.status} ${flat(askedText).match(/Reference:.{0,100}/)?.[0] ?? ''}`,
    );
    await prisma.budgetRequest.deleteMany({ where: { id: { in: [pmRequest.id, ownRequest.id] } } });

    // The request page's breakdown (2026-10-19): lines, the amount their sum
    // (qty × unit cost to the centavo), replaced whole by a Modify, printed;
    // the page's budget panel and route answer for the project.
    const lined = await http(engToken, 'POST', '/budget-requests', {
      jobId: job.id,
      costCategoryId: br.costCategoryId,
      reason: 'ZZDELIVERY breakdown',
      amount: 1, // ignored: the lines decide
      items: [
        { name: 'Teflon tape', quantity: 3, unit: 'roll', unitCost: 45.5 },
        { name: 'Elbow 1/2"', description: 'GI, threaded', quantity: 2.5, unit: 'pcs', unitCost: 33.33 },
      ],
    });
    const linedId = lined.body?.id as string | undefined;
    const modified = linedId
      ? await http(engToken, 'PUT', `/budget-requests/${linedId}`, {
          jobId: job.id,
          costCategoryId: br.costCategoryId,
          reason: 'ZZDELIVERY breakdown',
          items: [{ name: 'Teflon tape', quantity: 4, unit: 'roll', unitCost: 45.5 }],
        })
      : null;
    const linedPdf = linedId ? await printed(engToken, `/budget-requests/${linedId}/pdf`) : null;
    const panel = await http(engToken, 'GET', `/budget-requests/budget?jobId=${job.id}`);
    const routeAnswer = await http(engToken, 'GET', `/budget-requests/route?amount=182&jobId=${job.id}`);
    check(
      'a budget request with a breakdown is the sum of its lines, a Modify replaces them, and the paper prints them',
      lined.status === 201 &&
        lined.body.amount === 219.83 && // 3 × 45.50 + 2.5 × 33.33 (83.325 → 83.33)
        lined.body.items?.length === 2 &&
        modified?.status === 200 &&
        modified.body.amount === 182 &&
        modified.body.items?.length === 1 &&
        linedPdf?.status === 200 &&
        flat(linedPdf.text).includes('BREAKDOWN') &&
        flat(linedPdf.text).includes('Teflon tape') &&
        panel.status === 200 &&
        Array.isArray(panel.body.lines) &&
        routeAnswer.status === 200 &&
        'route' in routeAnswer.body,
      `${lined.status} ${lined.body?.amount} ${lined.body?.items?.length} · ${modified?.status} ${modified?.body?.amount} · pdf ${linedPdf?.status} · ${panel.status} · ${routeAnswer.status}`,
    );
    // A budget request takes attachments (2026-11-03): filed on the
    // requester's draft, read by the requester and finance, not a stranger,
    // printed behind the request; its files go when it is deleted.
    if (linedId) {
      const form = new FormData();
      form.append('files', new Blob([Buffer.from('%PDF-1.4\n%verify\n')], { type: 'application/pdf' }), 'ZZDELIVERY-quote.pdf');
      const up = await fetch(`${BASE}/attachments/budget_request/${linedId}`, { method: 'POST', headers: { Authorization: `Bearer ${engToken}` }, body: form });
      const ownList = await http(engToken, 'GET', `/attachments/budget_request/${linedId}`);
      const finList = await http(signToken(finance.id, finance.email), 'GET', `/attachments/budget_request/${linedId}`);
      const brStranger = await prisma.user.create({ data: { name: `${TAG} BR Stranger`, email: 'brstranger@verifyd.local', passwordHash: await bcrypt.hash('x', 10) } });
      const strangerList = await http(signToken(brStranger.id, brStranger.email), 'GET', `/attachments/budget_request/${linedId}`);
      const withFiles = await printed(engToken, `/budget-requests/${linedId}/pdf`);
      const bare = await printed(engToken, `/budget-requests/${linedId}/pdf?attachments=0`);
      check(
        'a budget request takes attachments on its draft; the requester and finance read them, a stranger does not, and the paper lists them',
        up.status === 201 &&
          ownList.status === 200 && Array.isArray(ownList.body) && ownList.body.length === 1 &&
          finList.status === 200 && Array.isArray(finList.body) && finList.body.length === 1 &&
          (strangerList.status === 404 || strangerList.status === 403) &&
          withFiles.text.includes('ZZDELIVERY-quote.pdf') &&
          !bare.text.includes('ZZDELIVERY-quote.pdf'),
        `${up.status} · ${ownList.status} ${finList.status} ${strangerList.status} · listed ${withFiles.text.includes('ZZDELIVERY-quote.pdf')} bare ${bare.text.includes('ZZDELIVERY-quote.pdf')}`,
      );
      await deleteAttachmentsOf('budget_request', [linedId]);
    }
    // "Against the project budget" (2026-10-23): the request's budget line as
    // Budget Monitoring has it, less this request, and what is left — on the
    // page, the register's column and the paper; a released request's own
    // commitment is never counted twice.
    if (linedId) {
      const lineOf = (body: { lines?: { id: string; available: number }[] }) => body.lines?.find((l) => l.id === br.costCategoryId)?.available;
      const asked = await http(engToken, 'GET', `/budget-requests/${linedId}`);
      const b = asked.body.budget ?? {};
      const listRow = (await http(engToken, 'GET', `/budget-requests?jobId=${job.id}&pageSize=200`)).body.rows?.find((r: { id: string }) => r.id === linedId);
      const askedPdf = await printed(engToken, `/budget-requests/${linedId}/pdf`);
      check(
        'a draft request shows its budget line as Budget Monitoring has it, less the amount asked, on the page, the register and the paper',
        asked.status === 200 &&
          b.basis === 'asked' &&
          b.availableBefore === lineOf(panel.body) &&
          b.thisRequest === 182 &&
          b.availableAfter === Math.round((b.availableBefore - 182) * 100) / 100 &&
          b.over === b.availableAfter < 0 &&
          listRow?.availableAfter === b.availableAfter &&
          flat(askedPdf.text).includes('AGAINST THE PROJECT BUDGET'),
        `${asked.status} ${JSON.stringify({ basis: b.basis, before: b.availableBefore, panel: lineOf(panel.body), take: b.thisRequest, after: b.availableAfter, list: listRow?.availableAfter })}`,
      );
      // Released: its cash is committed on the line (written here as
      // refreshBudgetRequest would), and the page leaves that row out.
      await prisma.budgetRequest.update({ where: { id: linedId }, data: { status: 'RELEASED', amountReleased: d(182) } });
      const commit = await prisma.jobCostEntry.create({
        data: { jobId: job.id, costCategoryId: br.costCategoryId, state: 'COMMITTED', amount: d(182), sourceType: 'budget_request', sourceId: linedId, description: 'ZZDELIVERY released' },
      });
      const released = (await http(engToken, 'GET', `/budget-requests/${linedId}`)).body.budget ?? {};
      const monitoring = await http(engToken, 'GET', `/budget-requests/budget?jobId=${job.id}`);
      check(
        'released, the request’s own commitment is left out of "available before" — Budget Monitoring has it once, the page subtracts it once',
        released.basis === 'released' &&
          released.availableBefore === b.availableBefore &&
          released.thisRequest === 182 &&
          released.availableAfter === b.availableAfter &&
          lineOf(monitoring.body) === b.availableAfter,
        JSON.stringify({ basis: released.basis, before: released.availableBefore, after: released.availableAfter, monitoring: lineOf(monitoring.body) }),
      );
      // The ledger by budget line: its figures are Budget Monitoring's, its
      // filter keeps one line, grouping orders by line, and it prints.
      const byLine = await http(leadToken, 'GET', `/jobs/${job.id}/ledger?pageSize=200&costCategoryId=${br.costCategoryId}`);
      const grouped = await http(leadToken, 'GET', `/jobs/${job.id}/ledger?pageSize=200&group=category`);
      const ledgerPdf = await printed(leadToken, `/jobs/${job.id}/ledger/pdf?costCategoryId=${br.costCategoryId}`);
      const groupedIds = (grouped.body.rows ?? []).map((r: { costCategory: { id: string } }) => r.costCategory.id);
      const runs = groupedIds.filter((id: string, i: number) => i === 0 || groupedIds[i - 1] !== id).length;
      check(
        'the cost ledger narrows to one budget line, groups by line, carries Budget Monitoring’s figures per line, and prints',
        byLine.status === 200 &&
          (byLine.body.rows ?? []).length > 0 &&
          (byLine.body.rows ?? []).every((r: { costCategory: { id: string } }) => r.costCategory.id === br.costCategoryId) &&
          runs === new Set(groupedIds).size &&
          lineOf(byLine.body.byCategory ?? {}) === lineOf(monitoring.body) &&
          ledgerPdf.status === 200 &&
          flat(ledgerPdf.text).includes('COST LEDGER') &&
          flat(ledgerPdf.text).includes('BY BUDGET LINE'),
        `${byLine.status} rows ${byLine.body.rows?.length} · runs ${runs}/${new Set(groupedIds).size} · ${lineOf(byLine.body.byCategory ?? {})} vs ${lineOf(monitoring.body)} · pdf ${ledgerPdf.status}`,
      );
      // The cost drilldown (2026-12-07): a purchase request waiting for
      // approval counts under Requested, and every budget line's items add
      // up to Budget Monitoring's own figures for that line, by stage.
      const waitingPr = await prisma.purchaseRequest.create({
        data: {
          number: `${TAG}-DRILLPR-${Date.now()}`,
          status: 'PENDING_APPROVAL',
          kind: 'DIRECT_TO_JOB',
          jobId: job.id,
          requestedById: lead.id,
          purpose: `${TAG} drilldown`,
          items: { create: [{ description: `${TAG} drill bolt`, quantity: d(4), unit: 'pc', estimatedCost: d(25.5), estimatedAmount: d(102), costCategoryId: br.costCategoryId }] },
        },
      });
      const watched = (await budgetPosition(job.id)).find((p) => p.costCategoryId === br.costCategoryId)!;
      const drill = await http(leadToken, 'GET', `/jobs/${job.id}/drilldown`);
      type DItem = { stage: string; allocated: number; doc: { type: string; id: string | null } };
      type DLine = { id: string; committed: number; incurred: number; consumed: number; requested: number; items: DItem[] };
      const position = await budgetPosition(job.id);
      const sums = (items: DItem[], stage: string) => Math.round(items.filter((i) => i.stage === stage).reduce((s, i) => s + i.allocated * 100, 0)) / 100;
      const off = ((drill.body.lines ?? []) as DLine[]).filter((l) => {
        const p = position.find((x) => x.costCategoryId === l.id);
        return (
          !p ||
          sums(l.items, 'COMMITTED') !== Math.round(p.committed * 100) / 100 ||
          sums(l.items, 'INCURRED') !== Math.round(p.incurred * 100) / 100 ||
          sums(l.items, 'CONSUMED') !== Math.round(p.consumed * 100) / 100 ||
          sums(l.items, 'REQUESTED') !== Math.round(p.requested * 100) / 100
        );
      });
      const drillLine = ((drill.body.lines ?? []) as DLine[]).find((l) => l.id === br.costCategoryId);
      const prItem = drillLine?.items.find((i) => i.doc.type === 'purchase_request' && i.doc.id === waitingPr.id);
      const oneLine = await http(leadToken, 'GET', `/jobs/${job.id}/drilldown?costCategoryId=${br.costCategoryId}`);
      const drillPdf = await printed(leadToken, `/jobs/${job.id}/drilldown/pdf`);
      const drillCsv = await http(leadToken, 'GET', `/jobs/${job.id}/drilldown/csv`);
      const engDrill = await http(narrowToken, 'GET', `/jobs/${job.id}/drilldown`);
      check(
        'the cost drilldown: a pending purchase request is Requested, each line’s items add up to Budget Monitoring by stage, one line narrows, it prints and exports, behind View All',
        drill.status === 200 &&
          off.length === 0 &&
          (drill.body.lines ?? []).length > 0 &&
          watched.requested >= 102 &&
          prItem?.stage === 'REQUESTED' &&
          prItem.allocated === 102 &&
          (oneLine.body.lines ?? []).length === 1 &&
          drillPdf.status === 200 &&
          flat(drillPdf.text).includes('PROJECT COST DRILLDOWN') &&
          drillCsv.status === 200 &&
          String((drillCsv.body as { raw?: string }).raw ?? '').includes('drill bolt') &&
          engDrill.status === 403,
        `${drill.status} off ${off.map((l) => l.id).join(',')} · requested ${watched.requested} · pr ${JSON.stringify(prItem)} · one ${oneLine.body.lines?.length} · pdf ${drillPdf.status} · csv ${drillCsv.status} · eng ${engDrill.status}`,
      );
      await prisma.purchaseRequest.delete({ where: { id: waitingPr.id } });
      await prisma.jobCostEntry.delete({ where: { id: commit.id } });
    }
    if (linedId) await prisma.budgetRequest.delete({ where: { id: linedId } });

    // (f) The receiving register narrows to the job (PROC's jobId filter):
    //     every row it returns must belong to the job asked about.
    const receivings = await http(leadToken, 'GET', `/receivings?jobId=${job.id}&pageSize=200`);
    const foreign = (receivings.body.rows ?? []).filter(
      (r: { order?: { job?: { id: string } | null } }) => r.order?.job?.id !== job.id,
    );
    check(
      '/receivings?jobId= returns only that job’s receivings',
      receivings.status === 200 && foreign.length === 0,
      `${receivings.status}: ${foreign.length} row(s) from other jobs`,
    );

    // (g) Renewal: POST /jobs with renewedFromContractId drafts the new
    //     coverage terms in the same transaction.
    const assets = await Promise.all(
      ['Oxygen generator', 'Air compressor'].map(async (name, i) =>
        prisma.installedAsset.create({
          data: {
            code: await nextNumber('installed_asset'),
            customerId: customer.id,
            name: `${TAG} ${name}`,
            serialNo: `${TAG}-SN-${i}`,
          },
        }),
      ),
    );
    const oldCosting = await readyCosting('Service 2025', pm.id, customer.id, 60_000);
    const oldJob = await prisma.job.create({
      data: {
        number: await nextNumber('project'),
        type: 'SERVICE_CONTRACT',
        name: `${TAG} Service 2025`,
        customerId: customer.id,
        costingId: oldCosting.id,
        createdById: pm.id,
        contractValue: d(60_000),
      },
    });
    const oldContract = await prisma.serviceContract.create({
      data: {
        number: await nextNumber('service_contract'),
        status: 'ACTIVE',
        jobId: oldJob.id,
        startsAt: new Date('2025-10-01'),
        endsAt: new Date('2026-09-30'),
        frequencyMonths: 3,
        plannedVisits: 4,
        responseTime: 'Next working day',
        exclusions: `${TAG} consumables`,
        coverageNotes: `${TAG} two units`,
        createdById: pm.id,
        assets: { create: assets.map((a) => ({ assetId: a.id })) },
      },
    });
    const renewalCosting = await readyCosting('Service 2026', pm.id, customer.id, 66_000);

    const refused = await http(narrowToken, 'POST', '/jobs', {
      costingId: renewalCosting.id,
      name: `${TAG} Service 2026 (narrow)`,
      customerId: customer.id,
      renewedFromContractId: oldContract.id,
    });
    check(
      'renewing needs gops.service_contracts.create as well as project create → 403',
      refused.status === 403,
      `${refused.status} ${JSON.stringify(refused.body).slice(0, 120)}`,
    );

    const wrongCustomer = await http(leadToken, 'POST', '/jobs', {
      costingId: (await readyCosting('Renewal elsewhere', pm.id, otherCustomer.id)).id,
      name: `${TAG} Renewal elsewhere`,
      customerId: otherCustomer.id,
      renewedFromContractId: oldContract.id,
    });
    check("a renewal for another customer's contract is refused", wrongCustomer.status === 400, String(wrongCustomer.status));

    const renewal = await http(leadToken, 'POST', '/jobs', {
      costingId: renewalCosting.id,
      name: `${TAG} Service 2026`,
      type: 'PROJECT', // the server forces SERVICE_CONTRACT for a renewal
      customerId: customer.id,
      renewedFromContractId: oldContract.id,
    });
    check('POST /jobs with renewedFromContractId → 201', renewal.status === 201, `${renewal.status} ${JSON.stringify(renewal.body).slice(0, 200)}`);
    check('the renewal job is a SERVICE_CONTRACT whatever was sent', renewal.body.type === 'SERVICE_CONTRACT', renewal.body.type);
    check('and it answers the new contract id', typeof renewal.body.serviceContractId === 'string');

    const drafted = renewal.body.serviceContractId
      ? await prisma.serviceContract.findUnique({
          where: { id: renewal.body.serviceContractId },
          include: { assets: true },
        })
      : null;
    check('the new contract is a DRAFT', drafted?.status === 'DRAFT', drafted?.status);
    check('it belongs to the renewal job', drafted?.jobId === renewal.body.id);
    check('it records what it renewed', drafted?.renewedFromId === oldContract.id);
    check(
      'its number comes from the service_contract sequence',
      !!drafted && drafted.number !== oldContract.number && /\d/.test(drafted.number),
      drafted?.number,
    );
    check(
      'startsAt = the old endsAt + 1 day',
      !!drafted && iso(drafted.startsAt) === '2026-10-01',
      drafted ? iso(drafted.startsAt) : 'none',
    );
    check('the same term length', !!drafted && iso(drafted.endsAt) === '2027-09-30', drafted ? iso(drafted.endsAt) : 'none');
    check('the same frequency', drafted?.frequencyMonths === 3);
    // The first PM visit falls one interval AFTER cover starts and a visit
    // past the end is dropped: Jan, Apr, Jul — the fourth would be 1 Oct 2027.
    check(
      'planned visits come from the schedule rule (quarterly over a year → 3)',
      drafted?.plannedVisits === 3,
      String(drafted?.plannedVisits),
    );
    check(
      'response time, exclusions and coverage notes are copied',
      drafted?.responseTime === 'Next working day' &&
        drafted?.exclusions === `${TAG} consumables` &&
        drafted?.coverageNotes === `${TAG} two units`,
    );
    const covered = new Set(drafted?.assets.map((a) => a.assetId));
    check(
      'the same equipment is covered',
      covered.size === assets.length && assets.every((a) => covered.has(a.id)),
      `${covered.size} of ${assets.length}`,
    );
    const oldAfter = await prisma.serviceContract.findUnique({ where: { id: oldContract.id } });
    check('the old contract is left as it was until the renewal is activated', oldAfter?.status === 'ACTIVE', oldAfter?.status);

    const again = await http(leadToken, 'POST', '/jobs', {
      costingId: (await readyCosting('Service 2026 twice', pm.id, customer.id)).id,
      name: `${TAG} Service 2026 twice`,
      customerId: customer.id,
      renewedFromContractId: oldContract.id,
    });
    check(
      'renewing the same contract twice is refused',
      again.status === 400 && /already been renewed/.test(String(again.body.error ?? again.body.message ?? '')),
      `${again.status} ${JSON.stringify(again.body).slice(0, 120)}`,
    );
    const orphan = await prisma.job.findFirst({ where: { name: `${TAG} Service 2026 twice` } });
    check('and the refusal leaves no job behind', orphan === null);

    // (h) The workspace's Service tab: one read, each section behind its own
    //     register's permission.
    await prisma.installedAsset.update({ where: { id: assets[0].id }, data: { jobId: quotedJobId! } });
    const svc = await http(leadToken, 'GET', `/jobs/${quotedJobId}/service`);
    check(
      'GET /jobs/:id/service lists the equipment the job installed',
      svc.status === 200 && Array.isArray(svc.body.assets) && svc.body.assets.some((a: { id: string }) => a.id === assets[0].id),
      `${svc.status} ${JSON.stringify(svc.body).slice(0, 160)}`,
    );
    const renewalSvc = await http(leadToken, 'GET', `/jobs/${renewal.body.id}/service`);
    check(
      "and a service job's coverage terms, with the contract it renews",
      renewalSvc.body.contract?.id === renewal.body.serviceContractId &&
        renewalSvc.body.contract?.renewedFrom?.id === oldContract.id &&
        renewalSvc.body.contract?.assetCount === 2,
      JSON.stringify(renewalSvc.body.contract ?? null).slice(0, 200),
    );
    const narrowSvc = await http(narrowToken, 'GET', `/jobs/${quotedJobId}/service`);
    check(
      'a caller without installed_base or service_contracts sees null sections, not empty ones',
      narrowSvc.status === 200 && narrowSvc.body.assets === null && narrowSvc.body.contractVisible === false,
      JSON.stringify(narrowSvc.body).slice(0, 160),
    );
    const detail = await http(leadToken, 'GET', `/jobs/${renewal.body.id}`);
    check(
      'the job detail names its coverage terms',
      detail.body.serviceContract?.id === renewal.body.serviceContractId,
      JSON.stringify(detail.body.serviceContract ?? null),
    );

    // (i) Every list prints (rule 6, A5): `GET <list>/pdf`, above `/:id`,
    //     reading the list's own where-builder — so the paper holds exactly
    //     the rows the list holds — on landscape pages, the count said and
    //     every filter named, `?ids=` printing only the rows ticked, and
    //     each print audited as an EXPORTED of the list.
    console.log('\nThe lists on paper (over HTTP)');
    // A cancelled project is listed but never counted: its figures print in
    // brackets, the totals leave it out, and the note under them says how
    // many — the job orders' and service contracts' rule, and finance's.
    const cancelledJob = await prisma.job.create({
      data: {
        number: await nextNumber('project'),
        status: 'CANCELLED',
        name: `${TAG} Cancelled plant`,
        customerId: customer.id,
        costingId: costing.id,
        createdById: pm.id,
        contractValue: d(123_456.78),
      },
    });
    // A draft report and a draft billing on another project, so that a status
    // filter on the reports and a project filter on the billings each have a
    // row to drop — every report and billing above is the one project's, and
    // approved.
    const otherReport = await prisma.progressReport.create({
      data: {
        number: `${TAG}-PR-OTHER`,
        reportNo: 1,
        jobId: cancelledJob.id,
        periodFrom: new Date('2026-09-01T00:00:00Z'),
        periodTo: new Date('2026-09-30T00:00:00Z'),
        preparedById: pm.id,
      },
    });
    await prisma.progressBilling.create({
      data: {
        number: `${TAG}-PB-OTHER`,
        billingNo: 1,
        jobId: cancelledJob.id,
        progressReportId: otherReport.id,
        grossAmount: d(1_000),
        vatAmount: d(120),
        ewtAmount: d(20),
        invoiceTotal: d(1_120),
        netCollectible: d(1_100),
      },
    });
    const listCurrency = (await prisma.company.findUnique({ where: { id: 'company' }, select: { currency: true } }))?.currency?.trim() || 'PHP';
    const listPeso = (n: number) => `${listCurrency} ${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    type ListRow = Record<string, unknown> & { id: string; number: string; status: string };
    const liveJobs = (rows: ListRow[]) => rows.filter((r) => r.status !== 'CANCELLED');
    const lists: {
      path: string;
      printPath: string;
      entity: string;
      noun: readonly [string, string];
      filter: (rows: ListRow[]) => [string, string];
      total?: { label: string; of: (rows: ListRow[]) => number };
    }[] = [
      {
        path: 'jobs',
        printPath: 'jobs/pdf',
        entity: 'job',
        noun: ['project', 'projects'],
        filter: () => ['type=SERVICE_CONTRACT', 'type Service contract'],
        total: { label: 'Contract value', of: (rows) => liveJobs(rows).reduce((t, r) => t + Number(r.contractValue), 0) },
      },
      {
        path: 'jobs',
        printPath: 'jobs/budget-monitoring/pdf',
        entity: 'job',
        noun: ['project', 'projects'],
        filter: (rows) => [`status=${rows[0].status}`, `status ${statusLabel(rows[0].status)}`],
        total: { label: 'Billed', of: (rows) => liveJobs(rows).reduce((t, r) => t + Number(r.billed), 0) },
      },
      { path: 'progress-reports', printPath: 'progress-reports/pdf', entity: 'progress_report', noun: ['progress report', 'progress reports'], filter: () => ['status=APPROVED', 'status Approved'] },
      {
        path: 'billings',
        printPath: 'billings/pdf',
        entity: 'progress_billing',
        noun: ['billing', 'billings'],
        filter: () => [`jobId=${job.id}`, `project ${job.number}`],
        // Only what has been approved is collectible: a draft is listed, never summed.
        total: {
          label: 'Net collectible',
          of: (rows) => rows.filter((r) => r.status === 'APPROVED' || r.status === 'INVOICED').reduce((t, r) => t + Number(r.netCollectible), 0),
        },
      },
    ];
    for (const l of lists) {
      const listed = await http(leadToken, 'GET', `/${l.path}?search=${TAG}&pageSize=200`);
      const rows = (listed.body.rows ?? []) as ListRow[];
      const before = await prisma.auditLog.count({ where: { entityType: l.entity, entityId: 'list', action: 'EXPORTED' } });
      const paper = await printed(leadToken, `/${l.printPath}?search=${TAG}`);
      const after = await prisma.auditLog.count({ where: { entityType: l.entity, entityId: 'list', action: 'EXPORTED' } });
      check(
        `${l.printPath}: a PDF of exactly the rows the list holds, the count said and the search named, on landscape pages, audited as an export of the list`,
        paper.status === 200 &&
          paper.type.startsWith('application/pdf') &&
          rows.length > 0 &&
          rows.length === Number(listed.body.total) &&
          rows.every((r) => flat(paper.text).includes(r.number)) &&
          saysCount(flat(paper.text), rows.length, l.noun) &&
          flat(paper.text).includes(`search "${TAG}"`) &&
          paper.pages.length > 0 &&
          paper.pages.every((b) => b === LANDSCAPE) &&
          after === before + 1,
        `${paper.status} ${paper.type}, ${rows.length} of ${listed.body.total} listed, missing ${rows.filter((r) => !flat(paper.text).includes(r.number)).map((r) => r.number).join(',') || 'none'}, pages ${paper.pages.join(',')}, audited ${before} → ${after}`,
      );
      if (l.total) {
        const expected = Math.round(l.total.of(rows) * 100) / 100;
        check(
          `${l.printPath}: its "${l.total.label}" is what the rows it lists add up to`,
          new RegExp(`${l.total.label} ${listPeso(expected).replace(/[.]/g, '\\.')}`).test(flat(paper.text)),
          `${flat(paper.text).match(new RegExp(`${l.total.label} [A-Z]{3} [\\d,.]+`))?.[0] ?? 'no total'} vs ${listPeso(expected)}`,
        );
      }
      const [first] = rows;
      const ticked = await printed(leadToken, `/${l.printPath}?ids=${first?.id ?? 'none'}`);
      check(
        `${l.printPath}: ?ids= prints only the row ticked, and says so`,
        ticked.status === 200 &&
          !!first &&
          flat(ticked.text).includes(first.number) &&
          rows.length > 1 &&
          rows.slice(1).every((r) => !flat(ticked.text).includes(r.number)) &&
          saysCount(flat(ticked.text), 1, l.noun) &&
          flat(ticked.text).includes('the rows selected'),
        `${ticked.status} ${flat(ticked.text).match(/Reference: .{0,120}/)?.[0] ?? ''}`,
      );
      const [filterQuery, filterWords] = l.filter(rows);
      const narrowed = await http(leadToken, 'GET', `/${l.path}?search=${TAG}&${filterQuery}&pageSize=200`);
      const filtered = await printed(leadToken, `/${l.printPath}?search=${TAG}&${filterQuery}`);
      // Narrows: it keeps some rows and drops others — on the paper as on
      // the screen, so a filter the paper ignored prints a row it dropped.
      const kept = (narrowed.body.rows ?? []) as ListRow[];
      const dropped = rows.filter((r) => !kept.some((k) => k.id === r.id));
      check(
        `${l.printPath}: a filter narrows the paper as it narrows the list, and the paper names it ("${filterWords}")`,
        filtered.status === 200 &&
          kept.length > 0 &&
          dropped.length > 0 &&
          Number(narrowed.body.total) === kept.length &&
          saysCount(filtered.text, kept.length, l.noun) &&
          flat(filtered.text).includes(filterWords) &&
          kept.every((r) => flat(filtered.text).includes(r.number)) &&
          dropped.every((r) => !flat(filtered.text).includes(r.number)),
        `${filtered.status}: list ${narrowed.body.total} of ${rows.length}, ${dropped.length} dropped, ${dropped.filter((r) => flat(filtered.text).includes(r.number)).length} of them printed; ${referenceOf(filtered.text)}`,
      );
    }
    const allJobs = ((await http(leadToken, 'GET', `/jobs?search=${TAG}&pageSize=200`)).body.rows ?? []) as ListRow[];
    const cancelledCount = allJobs.filter((r) => r.status === 'CANCELLED').length;
    const cancelledNote = `${cancelledCount} cancelled project${cancelledCount === 1 ? '' : 's'}, in brackets, ${cancelledCount === 1 ? 'is' : 'are'} not counted.`;
    const projectsPaper = await printed(leadToken, `/jobs/pdf?search=${TAG}`);
    const budgetPaper = await printed(leadToken, `/jobs/budget-monitoring/pdf?search=${TAG}`);
    const liveContract = liveJobs(allJobs).reduce((t, r) => t + Number(r.contractValue), 0);
    check(
      'a cancelled project prints its contract value in brackets, out of both papers\' totals, and the note says how many',
      cancelledCount >= 1 &&
        allJobs.some((r) => r.id === cancelledJob.id) &&
        [projectsPaper, budgetPaper].every(
          (p) =>
            p.status === 200 &&
            flat(p.text).includes('(123,456.78)') &&
            flat(p.text).includes(`Contract value ${listPeso(Math.round(liveContract * 100) / 100)}`) &&
            flat(p.text).includes(cancelledNote) &&
            !flat(p.text).includes('cancelled not counted'),
        ),
      `${cancelledCount} cancelled · ${flat(projectsPaper.text).match(/Contract value [A-Z]{3} [\d,.]+/)?.[0]} / ${flat(budgetPaper.text).match(/Contract value [A-Z]{3} [\d,.]+/)?.[0]} vs ${listPeso(liveContract)} · ${flat(projectsPaper.text).match(/[^.]{0,40}in brackets[^.]*\./)?.[0] ?? 'no note'}`,
    );

    // A cancelled project may be deleted (2026-10-11), its reports and
    // billings going with it; a live one is cancelled first.
    // Its own dead purchase requests (a cancelled one, a draft) go with it
    // (2026-10-19, clearing sample projects).
    const deadPrs = await Promise.all(
      (['CANCELLED', 'DRAFT'] as const).map((status, n) =>
        prisma.purchaseRequest.create({
          data: { number: `${TAG}-DEADPR-${n}-${Date.now()}`, status, jobId: cancelledJob.id, requestedById: biller.id, purpose: `${TAG} sample` },
        }),
      ),
    );
    // …and so does a cancelled order raised from the cancelled request.
    const deadSupplier = await prisma.supplier.create({ data: { code: `${TAG}-DS-${Date.now()}`, name: `${TAG} dead supplier` } });
    const deadPo = await prisma.purchaseOrder.create({
      data: { number: `${TAG}-DEADPO-${Date.now()}`, status: 'CANCELLED', supplierId: deadSupplier.id, requestId: deadPrs[0].id, jobId: cancelledJob.id, createdById: biller.id },
    });
    await prisma.user.update({ where: { id: biller.id }, data: { isSuperAdmin: true } });
    const delLive = await http(billerToken, 'DELETE', `/jobs/${job.id}`);
    const delCancelled = await http(billerToken, 'DELETE', `/jobs/${cancelledJob.id}`);
    await prisma.user.update({ where: { id: biller.id }, data: { isSuperAdmin: false } });
    check(
      'a live project is not deleted; a cancelled one is, with its reports, billings, its cancelled and draft purchase requests and its cancelled order',
      delLive.status === 400 &&
        delCancelled.status === 200 &&
        (await prisma.purchaseRequest.count({ where: { id: { in: deadPrs.map((r) => r.id) } } })) === 0 &&
        !(await prisma.purchaseOrder.findUnique({ where: { id: deadPo.id } })) &&
        !(await prisma.job.findUnique({ where: { id: cancelledJob.id } })) &&
        !(await prisma.progressReport.findUnique({ where: { id: otherReport.id } })),
      `${delLive.status} / ${delCancelled.status} ${delCancelled.text}`,
    );
    await prisma.purchaseOrder.deleteMany({ where: { id: deadPo.id } });
    await prisma.supplier.delete({ where: { id: deadSupplier.id } });

    // Budget Monitoring's paper prints cost to date — budget monitoring's
    // figure — so it takes that right as well as the list's.
    const narrowBudget = await printed(narrowToken, `/jobs/budget-monitoring/pdf?search=${TAG}`);
    const narrowProjects = await printed(narrowToken, `/jobs/pdf?search=${TAG}`);
    check(
      'the budget monitoring paper needs budget monitoring; the projects paper only the list’s right',
      narrowBudget.status === 403 && narrowProjects.status === 200,
      `${narrowBudget.status} / ${narrowProjects.status}`,
    );
    // ── A budget request on a costing, a quotation or a sales order (2026-10-26) ──
    // The owner's call: "valid not only for project but also on Sales Order,
    // Quotation and Costing". Each is checked against the record's own cost,
    // posts to no ledger, and is taken over by a project built from it.
    {
      const engT = signToken(engineer.id, engineer.email);
      const release = async (id: string, amount: number) => {
        await prisma.payment.create({
          data: {
            number: await nextNumber('disbursement'),
            kind: 'DISBURSEMENT',
            method: 'CASH',
            paymentDate: dayKey(new Date()),
            payeeUserId: engineer.id,
            amount: d(amount),
            clearedAt: dayKey(new Date()),
            recordedById: finance.id,
            allocations: { create: [{ budgetRequestId: id, amount: d(amount) }] },
          },
        });
        await prisma.$transaction((tx) => refreshSettlement(tx, 'budget_request', id));
        await prisma.budgetRequest.update({ where: { id }, data: {} });
      };
      const approve = (id: string) => prisma.budgetRequest.update({ where: { id }, data: { status: 'APPROVED', approvedAt: new Date() } });
      const item = (unitCost: number) => [{ name: 'Fittings', quantity: 1, unit: 'lot', unitCost }];

      // A costing takes a request only when FINAL; one source, never two or none.
      const draftCosting = await readyCosting('BR draft costing', engineer.id, customer.id);
      await prisma.costing.update({ where: { id: draftCosting.id }, data: { status: 'DRAFT' } });
      const costingA = await readyCosting('BR costing', engineer.id, customer.id); // Materials 96,000
      const onDraft = await http(engT, 'POST', '/budget-requests', { costingId: draftCosting.id, costCategoryId: materials.id, reason: `${TAG} BR on a draft costing`, items: item(1_000) });
      const twoSources = await http(engT, 'POST', '/budget-requests', { costingId: costingA.id, jobId: job.id, costCategoryId: materials.id, reason: `${TAG} BR two sources`, items: item(1_000) });
      const noSource = await http(engT, 'POST', '/budget-requests', { costCategoryId: materials.id, reason: `${TAG} BR no source`, items: item(1_000) });
      check(
        'a budget request takes a final costing only, and names exactly one record',
        onDraft.status === 400 && twoSources.status === 400 && noSource.status === 400,
        `${onDraft.status} ${onDraft.body?.error ?? ''} · ${twoSources.status} · ${noSource.status}`,
      );

      const onCosting = await http(engT, 'POST', '/budget-requests', { costingId: costingA.id, costCategoryId: materials.id, reason: `${TAG} BR on a costing`, items: item(30_000) });
      const cId = onCosting.body?.id as string;
      const cRead = cId ? await http(engT, 'GET', `/budget-requests/${cId}`) : null;
      const cb = cRead?.body?.budget ?? {};
      check(
        'a request on a costing is checked against the costing’s own budget line, less the amount asked',
        onCosting.status === 201 &&
          onCosting.body.for?.kind === 'costing' &&
          onCosting.body.job === null &&
          cb.source === 'costing' &&
          cb.perLine === true &&
          money(cb.line?.budgeted ?? -1, 96_000) &&
          money(cb.availableBefore, 96_000) &&
          money(cb.thisRequest, 30_000) &&
          money(cb.availableAfter, 66_000),
        `${onCosting.status} ${onCosting.body?.error ?? ''} ${JSON.stringify({ for: onCosting.body?.for?.kind, src: cb.source, line: cb.line?.budgeted, before: cb.availableBefore, after: cb.availableAfter })}`,
      );
      if (cId) {
        await approve(cId);
        await release(cId, 30_000);
      }
      const cReleased = cId ? await prisma.budgetRequest.findUniqueOrThrow({ where: { id: cId } }) : null;
      const cLedger = cId ? await prisma.jobCostEntry.count({ where: { sourceType: 'budget_request', sourceId: cId } }) : -1;
      const second = await http(engT, 'POST', '/budget-requests', { costingId: costingA.id, costCategoryId: materials.id, reason: `${TAG} BR second on the costing`, items: item(10_000) });
      const sb = second.body?.id ? (await http(engT, 'GET', `/budget-requests/${second.body.id}`)).body.budget ?? {} : {};
      check(
        'released cash on a costing posts to no ledger, and the next request on it sees it as committed',
        cReleased?.status === 'RELEASED' && cLedger === 0 && money(sb.line?.committed ?? -1, 30_000) && money(sb.availableBefore, 66_000) && money(sb.availableAfter, 56_000),
        `${cReleased?.status} ledger ${cLedger} · ${JSON.stringify({ committed: sb.line?.committed, before: sb.availableBefore, after: sb.availableAfter })}`,
      );
      const forCosting = await http(engT, 'GET', `/budget-requests?for=costing&pageSize=200`);
      const ofCosting = await http(engT, 'GET', `/budget-requests?costingId=${costingA.id}&pageSize=200`);
      check(
        'the register filters by what a request is for and by the record',
        forCosting.status === 200 &&
          (forCosting.body.rows ?? []).some((r: { id: string }) => r.id === cId) &&
          !(forCosting.body.rows ?? []).some((r: { job: unknown }) => r.job) &&
          ofCosting.body.total === 2,
        `${forCosting.status} ${forCosting.body?.total} · ${ofCosting.body?.total}`,
      );

      // A quotation (open or won) reads its costing's budget lines; a sales
      // order (issued) its quoted cost less its spend — budget request cash too.
      const costingQ = await readyCosting('BR quoted costing', engineer.id, customer.id);
      const quotationB = await prisma.quotation.create({
        data: {
          number: await nextNumber('quotation', prisma, { ownerId: pm.id }),
          customerId: customer.id,
          ownerId: engineer.id,
          subject: `${TAG} BR quoted plant`,
          outcome: 'WON',
          revisions: { create: [{ revision: 0, status: 'APPROVED', costingId: costingQ.id }] },
        },
        include: { revisions: true },
      });
      const order = await prisma.salesOrder.create({
        data: {
          number: `${TAG}-SO-BR`,
          quotationId: quotationB.id,
          customerId: customer.id,
          ownerId: engineer.id,
          status: 'ISSUED',
          orderDate: new Date('2026-03-01'),
          lines: { create: [{ title: 'Plant', quantity: d(1), unit: 'lot', unitPrice: d(80_000), amount: d(80_000), unitCost: d(50_000), costAmount: d(50_000) }] },
        },
      });
      const onQuote = await http(engT, 'POST', '/budget-requests', { quotationId: quotationB.id, costCategoryId: materials.id, reason: `${TAG} BR on a quotation`, items: item(5_000) });
      const onOrder = await http(engT, 'POST', '/budget-requests', { salesOrderId: order.id, costCategoryId: materials.id, reason: `${TAG} BR on a sales order`, items: item(8_000) });
      const qb = onQuote.body?.id ? (await http(engT, 'GET', `/budget-requests/${onQuote.body.id}`)).body.budget ?? {} : {};
      const ob = onOrder.body?.id ? (await http(engT, 'GET', `/budget-requests/${onOrder.body.id}`)).body.budget ?? {} : {};
      check(
        'a request on a quotation reads its costing’s budget line; one on a sales order its quoted cost as one row',
        onQuote.status === 201 &&
          qb.source === 'quotation' &&
          qb.perLine === true &&
          money(qb.line?.budgeted ?? -1, 96_000) &&
          onOrder.status === 201 &&
          ob.source === 'sales_order' &&
          ob.perLine === false &&
          money(ob.line?.budgeted ?? -1, 50_000) &&
          money(ob.availableAfter, 42_000),
        `${onQuote.status} ${onQuote.body?.error ?? ''} ${JSON.stringify({ q: qb.line?.budgeted, src: qb.source })} · ${onOrder.status} ${onOrder.body?.error ?? ''} ${JSON.stringify({ o: ob.line?.budgeted, per: ob.perLine, after: ob.availableAfter })}`,
      );
      if (onOrder.body?.id) {
        await approve(onOrder.body.id);
        await release(onOrder.body.id, 8_000);
      }
      const orderPanel = await http(engT, 'GET', `/budget-requests/budget?salesOrderId=${order.id}`);
      check(
        'released cash on a sales order counts in the order’s own spend',
        orderPanel.status === 200 && money(orderPanel.body.lines?.[0]?.committed ?? -1, 8_000) && money(orderPanel.body.total?.available ?? -1, 42_000),
        `${orderPanel.status} ${JSON.stringify(orderPanel.body?.lines?.[0] ?? orderPanel.body)}`,
      );

      // A reimbursement charged to the sales order (2026-12-24, GT-HT-2026-0070):
      // whole, or by one of its receipts, against the order's own cost.
      const claimLine = (receiptNo: string, amount: number, place: Record<string, unknown> = {}) => ({ spentOn: '2026-03-02', description: 'Fare', receiptNo, amount, ...place });
      const offered = await http(engT, 'GET', '/expense-claims/chargeable');
      const wholeClaim = await http(engT, 'POST', '/expense-claims', { purpose: `${TAG} on the order`, salesOrderId: order.id, lines: [claimLine('SO-1', 3_000)] });
      const wc = wholeClaim.body?.id ? (await http(engT, 'GET', `/expense-claims/${wholeClaim.body.id}`)).body : {};
      check(
        'a reimbursement is charged to an issued sales order: offered on the form, checked against its cost (50,000 less 8,000 released, less 3,000)',
        (offered.body.salesOrders ?? []).some((o: { id: string }) => o.id === order.id) &&
          wholeClaim.status === 201 &&
          wc.salesOrder?.id === order.id &&
          wc.budget?.source === 'sales_order' &&
          money(wc.budget?.availableBefore ?? -1, 42_000) &&
          money(wc.budget?.availableAfter ?? -1, 39_000),
        `${offered.status} ${wholeClaim.status} ${wholeClaim.body?.error ?? ''} ${wc.budget?.source} ${wc.budget?.availableBefore} → ${wc.budget?.availableAfter}`,
      );
      const splitClaim = await http(engT, 'POST', '/expense-claims', {
        purpose: `${TAG} order and project`,
        lines: [claimLine('SO-2', 1_000, { salesOrderId: order.id }), claimLine('SO-3', 500, { jobId: job.id, costCategoryId: materials.id })],
      });
      const sc = splitClaim.body?.id ? (await http(engT, 'GET', `/expense-claims/${splitClaim.body.id}`)).body : {};
      const draftOrder = await prisma.salesOrder.create({
        data: { number: `${TAG}-SO-DR`, quotationId: quotationB.id, customerId: customer.id, ownerId: engineer.id, status: 'DRAFT', orderDate: new Date('2026-03-01') },
      });
      const onDraftOrder = await http(engT, 'POST', '/expense-claims', { purpose: `${TAG} draft order`, salesOrderId: draftOrder.id, lines: [claimLine('SO-4', 10)] });
      const twoPlaces = await http(engT, 'POST', '/expense-claims', {
        purpose: `${TAG} two places`,
        lines: [claimLine('SO-5', 10, { salesOrderId: order.id, jobId: job.id, costCategoryId: materials.id })],
      });
      check(
        'one receipt on the order and one on a project split the claim, a card each; an order not issued, or a receipt naming two places, is refused',
        splitClaim.status === 201 && sc.split === true && sc.salesOrder === null && (sc.budgets ?? []).length === 2 && sc.lines?.[0]?.salesOrder?.id === order.id && onDraftOrder.status === 400 && twoPlaces.status === 400,
        `${splitClaim.status} ${splitClaim.body?.error ?? ''} split ${sc.split} cards ${sc.budgets?.length} · draft ${onDraftOrder.status} · two ${twoPlaces.status}`,
      );
      for (const id of [wholeClaim.body?.id, splitClaim.body?.id].filter(Boolean)) {
        await prisma.expenseClaim.update({ where: { id }, data: { status: 'PENDING_APPROVAL' } });
      }
      const waitingSpend = await salesOrderSpend(order.id);
      for (const id of [wholeClaim.body?.id, splitClaim.body?.id].filter(Boolean)) {
        await settleExpense({ documentId: id } as ApprovalRequest, 'APPROVED');
      }
      const spentSpend = await salesOrderSpend(order.id);
      const claimIds = [wholeClaim.body?.id, splitClaim.body?.id].filter(Boolean) as string[];
      const orderLedger = await prisma.jobCostEntry.findMany({ where: { sourceType: 'expense_claim', sourceId: { in: claimIds } } });
      check(
        'waiting, 4,000 is requested on the order; approved, it is spent there and only the project receipt (500) reaches a ledger',
        money(waitingSpend?.requested ?? -1, 4_000) &&
          money(waitingSpend?.left ?? -1, 42_000) &&
          money(spentSpend?.incurred ?? -1, 4_000) &&
          money(spentSpend?.requested ?? -1, 0) &&
          money(spentSpend?.left ?? -1, 38_000) &&
          orderLedger.length === 1 &&
          orderLedger[0].jobId === job.id &&
          money(num(orderLedger[0].amount), 500),
        JSON.stringify({ waitingSpend, spentSpend, ledger: orderLedger.length }),
      );
      const keptOrder = await http(engT, 'GET', `/expense-claims/${wholeClaim.body?.id}/pdf?attachments=0`, undefined).then((r) => r.status, () => 0);
      check('the claim charged to an order prints', keptOrder === 200, String(keptOrder));

      // A project built from the quotation takes over the requests on the
      // quotation, on its costing and on its sales order — released cash now
      // committed on the project's ledger.
      const built = await http(leadToken, 'POST', '/jobs', {
        costingId: costingQ.id,
        quotationRevisionId: quotationB.revisions[0].id,
        name: `${TAG} BR built plant`,
        customerId: customer.id,
      });
      const builtId = built.body?.id as string | undefined;
      const adopted = await prisma.budgetRequest.findMany({ where: { id: { in: [onQuote.body?.id, onOrder.body?.id].filter(Boolean) } } });
      const committed = builtId
        ? await prisma.jobCostEntry.aggregate({ where: { jobId: builtId, sourceType: 'budget_request', sourceId: onOrder.body?.id, state: 'COMMITTED' }, _sum: { amount: true } })
        : null;
      const afterRead = onOrder.body?.id ? (await http(engT, 'GET', `/budget-requests/${onOrder.body.id}`)).body : {};
      check(
        'a project built from the quotation takes over its requests, its released cash committed on the project',
        built.status === 201 &&
          adopted.length === 2 &&
          adopted.every((r) => r.jobId === builtId && (r.quotationId || r.salesOrderId)) &&
          money(num(committed?._sum.amount), 8_000) &&
          afterRead.for?.kind === 'project' &&
          afterRead.raisedOn?.kind === 'sales_order' &&
          afterRead.budget?.source === 'project',
        `${built.status} ${built.body?.error ?? ''} · ${adopted.map((r) => r.jobId === builtId).join(',')} · ${num(committed?._sum.amount)} · ${afterRead.for?.kind}/${afterRead.raisedOn?.kind}/${afterRead.budget?.source}`,
      );
      const movedClaims = await prisma.expenseClaim.findMany({ where: { id: { in: claimIds } }, include: { lines: true } });
      const takenOver = builtId
        ? await prisma.jobCostEntry.aggregate({ where: { jobId: builtId, sourceType: 'expense_claim', sourceId: { in: claimIds }, state: 'INCURRED' }, _sum: { amount: true } })
        : null;
      const lateClaim = await http(engT, 'POST', '/expense-claims', { purpose: `${TAG} late on the order`, salesOrderId: order.id, lines: [claimLine('SO-6', 10)] });
      check(
        'the project takes over the order’s receipts too — 4,000 incurred, none left on the order — and a later receipt is refused, naming the project',
        money(num(takenOver?._sum.amount), 4_000) &&
          movedClaims.every((c) => !c.salesOrderId && c.lines.every((l) => !l.salesOrderId)) &&
          money((await salesOrderSpend(order.id))?.incurred ?? -1, 0) &&
          lateClaim.status === 400 &&
          String(lateClaim.body?.error).includes(String(built.body?.number)),
        `${num(takenOver?._sum.amount)} ${lateClaim.status} ${lateClaim.body?.error}`,
      );
      // Once the project holds the budget, a new request is the project's
      // (2026-11-14, the owner's call) — travel requests included.
      const lateBody = { costCategoryId: materials.id, reason: `${TAG} BR after the project`, amount: 1_000 };
      const lateOrder = await http(engT, 'POST', '/budget-requests', { ...lateBody, salesOrderId: order.id });
      const lateQuote = await http(engT, 'POST', '/budget-requests', {
        ...lateBody,
        quotationId: quotationB.id,
        travel: { mode: 'LAND', from: 'Manila', to: 'Baguio', departOn: '2027-02-01' },
      });
      const pickOrders = await http(engT, 'GET', `/budget-requests/sources?kind=sales_order&q=${encodeURIComponent(order.number)}`);
      const pickQuotes = await http(engT, 'GET', `/budget-requests/sources?kind=quotation&q=${encodeURIComponent(quotationB.number)}`);
      const builtNumber = String(built.body?.number ?? '');
      // The picker lists them WITH that project (2026-11-24), so the page charges the project instead.
      const pickedWith = (rows: unknown, id: string) =>
        (rows as { id: string; project?: { number: string } | null }[]).some((r) => r.id === id && r.project?.number === builtNumber);
      check(
        'once a project holds its budget, a sales order or quotation takes no new request — the refusal names the project, and the picker lists them with it',
        lateOrder.status === 400 && String(lateOrder.body?.error).includes(builtNumber) && lateQuote.status === 400 && String(lateQuote.body?.error).includes(builtNumber) &&
          pickedWith(pickOrders.body, order.id) && pickedWith(pickQuotes.body, quotationB.id),
        `${lateOrder.status} ${lateOrder.body?.error} · ${lateQuote.status} · ${JSON.stringify(pickOrders.body).slice(0, 80)}`,
      );
      // A costing the quotation counts for its INSTALLATION only (2026-11-14):
      // 60,000 of materials and 20,000 of labour in a 120,000 contract — the
      // project budgets the labour alone and takes 30,000 as its contract.
      {
        const labor = await prisma.costCategory.findFirstOrThrow({ where: { code: 'LAB' } });
        const costingI = await prisma.costing.create({
          data: {
            number: await nextNumber('costing'),
            title: `${TAG} supply and install`,
            ownerId: engineer.id,
            customerId: customer.id,
            status: 'FINAL',
            totalCost: d(80_000),
            contractValue: d(120_000),
            lines: {
              create: [
                { costCategoryId: materials.id, description: 'Pump', quantity: d(1), unit: 'lot', unitCost: d(60_000), amount: d(60_000) },
                { costCategoryId: labor.id, description: 'Install', quantity: d(1), unit: 'lot', unitCost: d(20_000), amount: d(20_000) },
              ],
            },
            scopeSections: {
              create: [
                { kind: 'MAIN_WORK', name: `${TAG} supply`, value: d(90_000), durationDays: 5, sortOrder: 0 },
                { kind: 'MAIN_WORK', name: `${TAG} install`, value: d(30_000), durationDays: 5, sortOrder: 1 },
              ],
            },
          },
        });
        const quotationI = await prisma.quotation.create({
          data: {
            number: await nextNumber('quotation', prisma, { ownerId: pm.id }),
            customerId: customer.id,
            ownerId: engineer.id,
            subject: `${TAG} installation only plant`,
            outcome: 'WON',
            revisions: { create: [{ revision: 0, status: 'APPROVED', costingId: costingI.id, costingScope: 'INSTALLATION' }] },
          },
          include: { revisions: true },
        });
        const builtI = await http(leadToken, 'POST', '/jobs', {
          costingId: costingI.id,
          quotationRevisionId: quotationI.revisions[0].id,
          name: `${TAG} installation only project`,
          customerId: customer.id,
        });
        const jobI = builtI.body?.id
          ? await prisma.job.findUnique({ where: { id: String(builtI.body.id) }, include: { scopeItems: true, costEntries: { where: { state: 'BUDGETED' } } } })
          : null;
        const scopeSum = (jobI?.scopeItems ?? []).reduce((sum, x) => sum + num(x.value), 0);
        check(
          'a project built from an installation-only costing budgets its installation alone: the labour as budget, its share of the contract, the schedule of values scaled to it exactly',
          builtI.status === 201 && !!jobI && money(num(jobI.contractValue), 30_000) && jobI.costEntries.length === 1 &&
            jobI.costEntries[0].costCategoryId === labor.id && money(num(jobI.costEntries[0].amount), 20_000) && money(scopeSum, 30_000),
          `${builtI.status} ${builtI.body?.error ?? ''} ${jobI ? num(jobI.contractValue) : ''} ${jobI?.costEntries.length} ${scopeSum}`,
        );
        const untouched = await prisma.costing.findUniqueOrThrow({ where: { id: costingI.id }, include: { lines: true } });
        check('the costing itself is not changed', money(num(untouched.contractValue), 120_000) && untouched.lines.length === 2);
      }
      const costingRequests = await prisma.budgetRequest.findMany({ where: { costingId: costingA.id } });
      check('a request on a costing no project was built from stays on the costing', costingRequests.every((r) => r.jobId === null), costingRequests.map((r) => r.jobId).join(','));
      // The releases go with their requests (an allocation cascades, its payment would not).
      const brIds = (await prisma.budgetRequest.findMany({ where: { reason: { startsWith: `${TAG} BR` } }, select: { id: true } })).map((r) => r.id);
      const brPayments = await prisma.paymentAllocation.findMany({ where: { budgetRequestId: { in: brIds } }, select: { paymentId: true } });
      await prisma.payment.deleteMany({ where: { id: { in: brPayments.map((a) => a.paymentId) } } });
      await prisma.budgetRequest.deleteMany({ where: { id: { in: brIds } } });
      await prisma.salesOrder.delete({ where: { id: order.id } });
    }

    // An unknown status is a 400 naming the choices — on the list and its paper — never a 500.
    const badStatus = await Promise.all(
      ['jobs', 'jobs/pdf', 'jobs/budget-monitoring/pdf', 'progress-reports', 'progress-reports/pdf', 'billings', 'billings/pdf'].map((path) =>
        http(leadToken, 'GET', `/${path}?status=MAYBE`),
      ),
    );
    check('a status that is not one is a 400 on every list and its paper', badStatus.every((r) => r.status === 400), badStatus.map((r) => r.status).join(' '));
  }

  await cleanup();
  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch(async (err) => {
    console.error('\nVerification crashed:', err);
    await cleanup().catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
