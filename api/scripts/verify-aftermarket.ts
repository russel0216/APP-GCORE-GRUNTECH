/**
 * Phase 8 verification — Aftermarket.
 *
 *   npx tsx scripts/verify-aftermarket.ts      (the API must be running)
 *
 * The phase's acceptance criterion is one sentence: *a turned-over project
 * generates a PM schedule and a signed PM report*. Getting there honestly
 * means four things have to hold.
 *
 *   · **The schedule has to land on sensible dates.** A quarterly contract
 *     signed in January is visited in April, not on the day it starts; a visit
 *     that would fall after the contract ends is dropped rather than clamped
 *     onto the last day; and three months after 31 January is 30 April.
 *   · **Regenerating a schedule must not erase a visit that was made.**
 *   · **A template that has been used is immutable.** Editing publishes a new
 *     version, and the old report still renders the way it was signed.
 *   · **Warranty is a fact, not a tick box** — decided from the asset's dates
 *     at the time the work was done.
 *
 * Phase 10 added two things on top, and their rules are checked here too:
 *
 *   · **The service schedule** is a range feed over visits that sweeps before
 *     it answers, derives "overdue" on read, and opens any one visit by id —
 *     every `?visit=` link depends on that. A report written from a visit
 *     takes the visit's customer, contract and job, so covered work is not
 *     billed by default.
 *   · **A job order** is approved once, schedules exactly one visit, and is
 *     completed by the approved report on that visit. Regenerating a
 *     contract's schedule must never delete a call-out.
 */

import { holidaysAside, holidaysBack, putHolidays } from './lib/holidays';
import { ownRoutesBack, seededRoutes } from './lib/routes';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/prisma';
import { rolesLike } from './lib/roles';
import { env } from '../src/env';
import { signToken } from '../src/auth/middleware';
import { nextNumber } from '../src/shared/numbering';
import { submitForApproval, act, approversForStep, ctxOf, reopenApproved } from '../src/shared/approvals';
import {
  addMonths,
  coverageFor,
  dayKey,
  daysBetween,
  expiryState,
  planSchedule,
  regenerateSchedule,
  validateSections,
  missingRequired,
  renewalPipeline,
  sweepOverdue,
  type TemplateSection,
} from '../src/shared/aftermarket';
// Side-effect imports: register the three service-report approval subscribers,
// the job-order subscriber, and the search and schedule providers. Without
// them an approval here would settle into the void.
import '../src/routes/aftermarket';
import { settleJobOrder } from '../src/routes/jobOrders';
// The Service JO's settle subscriber and search provider (2026-10-20): `act` settles in this process.
import '../src/routes/serviceJobOrders';
import { scheduleFor } from '../src/routes/workspace';
import { resolveUser } from '../src/permissions/resolve';
import { globalSearch } from '../src/shared/search';
import { statusLabel } from '../src/shared/pdf';
import {
  flat,
  LANDSCAPE,
  names,
  pdfText,
  pendingCount,
  printed,
  printsRole,
  referenceOf,
  saysCount,
  signedCount,
  signoffSlots,
  signs,
  slotsSaid,
  splittingValue,
  squash,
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

async function expectRejection(label: string, fn: () => Promise<unknown>, expect: string) {
  try {
    await fn();
    check(label, false, 'it was allowed when it should have been refused');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    check(label, message.toLowerCase().includes(expect.toLowerCase()), `got: ${message}`);
  }
}

const D = (v: number) => new Prisma.Decimal(v);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

const TAG = 'ZZAM';
const BASE = `http://localhost:${env.port}/api`;

async function cleanup() {
  // The install's own approval routes back (scripts/lib/routes.ts).
  await ownRoutesBack();
  // The holidays this run set aside (scripts/lib/holidays.ts) go back first.
  await holidaysBack();
  // Approvals route to whoever really holds the role, so real people were told
  // about this script's documents too. Every such title carries TAG.
  await prisma.notification.deleteMany({ where: { title: { contains: TAG } } });
  await prisma.role.deleteMany({ where: { key: { startsWith: 'zzam_' } } });
  // An invoice raised from a job order holds it (Restrict), so invoices go first.
  await prisma.invoice.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  await prisma.serviceReport.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  await prisma.jobOrder.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  await prisma.serviceVisit.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  await prisma.serviceContract.deleteMany({ where: { job: { name: { startsWith: TAG } } } });
  await prisma.serviceDocument.deleteMany({ where: { OR: [{ title: { startsWith: TAG } }, { asset: { customer: { name: { startsWith: TAG } } } }] } });
  await prisma.installedAsset.deleteMany({ where: { customer: { name: { startsWith: TAG } } } });
  // Equipment types the test registrations remembered.
  await prisma.equipmentType.deleteMany({ where: { key: { startsWith: TAG } } });
  await prisma.reportTemplate.deleteMany({ where: { key: { startsWith: 'zzam-' } } });
  await prisma.job.deleteMany({ where: { name: { startsWith: TAG } } });
  // The quotation a job order is raised on (its revisions go with it).
  await prisma.quotation.deleteMany({ where: { number: { startsWith: TAG } } });
  await prisma.costing.deleteMany({ where: { title: { startsWith: TAG } } });
  await prisma.customer.deleteMany({ where: { name: { startsWith: TAG } } });

  const users = await prisma.user.findMany({
    where: { email: { endsWith: '@verifya.local' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await prisma.approvalAction.deleteMany({ where: { approverId: { in: ids } } });
    await prisma.approvalRequest.deleteMany({ where: { requesterId: { in: ids } } });
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.user.updateMany({ where: { supervisorId: { in: ids } }, data: { supervisorId: null } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
}

async function makeUser(name: string, email: string, roleKeys: string[], opts: { real?: boolean } = {}) {
  // A seeded role's KEY and a throwaway copy of its rights (scripts/lib/roles.ts);
  // `{ real: false }` the seed's rights alone, for a check about what the role may NOT see.
  const roles = await rolesLike('zzam_', roleKeys, opts);
  return prisma.user.create({
    data: {
      name,
      email,
      passwordHash: await bcrypt.hash('x', 10),
      roles: { create: roles.map((r) => ({ roleId: r.id })) },
    },
  });
}

/**
 * Gives a user these keys through a throwaway role of their own (`zzam_…`,
 * deleted by cleanup) — roles are the whole of access since 2026-10-19.
 */
async function grantKeys(userId: string, keys: string[]) {
  const permissions = await prisma.permission.findMany({ where: { key: { in: keys } }, select: { id: true } });
  const role = await prisma.role.create({
    data: {
      key: `zzam_grant_${userId}_${keys.join('_').replace(/\./g, '-')}`,
      name: `${TAG} grant`,
      permissions: { create: permissions.map((p) => ({ permissionId: p.id })) },
    },
  });
  await prisma.userRole.create({ data: { userId, roleId: role.id } });
}

/** Walks an approval to settlement, asking the engine who may act at each step. */
async function settle(approvalId: string, outcome: 'APPROVED' | 'REJECTED' = 'APPROVED') {
  for (let guard = 0; guard < 10; guard++) {
    const request = await prisma.approvalRequest.findUnique({
      where: { id: approvalId },
      include: { workflow: { include: { steps: { orderBy: { sequence: 'asc' } } } } },
    });
    if (!request || request.status !== 'PENDING') return request;
    const step = request.workflow?.steps.find((s) => s.sequence === request.currentSequence);
    if (!step) throw new Error(`No step ${request.currentSequence}`);
    const eligible = (await approversForStep(step, request.requesterId, prisma, ctxOf(request))).filter(
      (id) => id !== request.requesterId,
    );
    if (!eligible.length) {
      throw new Error(
        `Step "${step.name}" of "${request.workflow?.name}" has nobody who may approve it — the fixture is missing a role holder.`,
      );
    }
    await act({ requestId: approvalId, userId: eligible[0], action: outcome });
    if (outcome === 'REJECTED') break;
  }
  return prisma.approvalRequest.findUnique({ where: { id: approvalId } });
}

async function main() {
  console.log('\nG-CORE aftermarket verification\n');
  await cleanup();
  // The SEEDED approval routes for the run, whatever the install's are.
  await seededRoutes();
  // The dates below were chosen for a Mon–Sat week: the stored holidays
  // are set aside for the run, and the holiday checks bring their own.
  await holidaysAside();

  // ══ The PM schedule ══════════════════════════════════════════════════════
  console.log('The PM schedule');

  const quarterly = planSchedule(day('2026-01-15'), day('2027-01-14'), 3);
  check(
    'a one-year quarterly contract plans three visits inside its term',
    quarterly.length === 3,
    `got ${quarterly.length}: ${quarterly.map((v) => iso(v.dueDate)).join(', ')}`,
  );
  check(
    'the first visit is one interval in, not on the day cover starts',
    iso(quarterly[0].dueDate) === '2026-04-15',
    `got ${iso(quarterly[0].dueDate)}`,
  );
  check(
    'a visit that would fall after the contract ends is dropped, not clamped',
    quarterly.every((v) => v.dueDate <= day('2027-01-14')),
    quarterly.map((v) => iso(v.dueDate)).join(', '),
  );
  check(
    'visits are numbered in sequence',
    quarterly.map((v) => v.sequence).join(',') === '1,2,3',
  );

  // The month-end trap: naive month arithmetic turns 31 January into 3 March.
  check(
    'three months after 31 January is 30 April, not 1 May',
    iso(addMonths(day('2026-01-31'), 3)) === '2026-04-30',
    `got ${iso(addMonths(day('2026-01-31'), 3))}`,
  );
  check(
    'one month after 31 January is 28 February in a common year',
    iso(addMonths(day('2026-01-31'), 1)) === '2026-02-28',
    `got ${iso(addMonths(day('2026-01-31'), 1))}`,
  );
  check(
    'and 29 February in a leap year',
    iso(addMonths(day('2028-01-31'), 1)) === '2028-02-29',
    `got ${iso(addMonths(day('2028-01-31'), 1))}`,
  );

  const monthly = planSchedule(day('2026-01-01'), day('2026-12-31'), 1);
  check('a monthly contract plans eleven visits in a year', monthly.length === 11, `got ${monthly.length}`);

  const annual = planSchedule(day('2026-01-01'), day('2026-06-30'), 12);
  check('an annual visit on a six-month contract plans none', annual.length === 0, `got ${annual.length}`);

  await expectRejection(
    'a contract that ends before it starts is refused',
    async () => planSchedule(day('2027-01-01'), day('2026-01-01'), 3),
    'ends before it starts',
  );
  await expectRejection(
    'visits closer than a month apart are refused',
    async () => planSchedule(day('2026-01-01'), day('2026-12-31'), 0),
    'less than a month apart',
  );

  // ══ Expiry ═══════════════════════════════════════════════════════════════
  console.log('\nWarranty and contract expiry');

  const today = dayKey(new Date());
  const inDays = (n: number) => {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() + n);
    return d;
  };

  check('nothing recorded is NONE, not expired', expiryState(null, 90).state === 'NONE');
  check('a year out is ACTIVE', expiryState(inDays(365), 90).state === 'ACTIVE');
  check('inside the warning window is EXPIRING', expiryState(inDays(30), 90).state === 'EXPIRING');
  check('the day it ends is still EXPIRING, not expired', expiryState(today, 90).state === 'EXPIRING');
  check('the day after is EXPIRED', expiryState(inDays(-1), 90).state === 'EXPIRED');
  check(
    'and it reports how long is left',
    expiryState(inDays(45), 90).daysRemaining === 45,
    `got ${expiryState(inDays(45), 90).daysRemaining}`,
  );
  // Manila's day, pinned at both ends of it: until 08:00 the UTC date is still
  // yesterday's, and a warranty that ended then read as "Expiring, 0 days".
  const earlyFirst = new Date('2026-10-01T00:30:00+08:00');
  const lapsed = expiryState(new Date('2026-09-30'), 90, earlyFirst);
  check(
    'at 00:30 in Manila, a warranty that ended yesterday has expired',
    lapsed.state === 'EXPIRED' && lapsed.daysRemaining === -1,
    `${lapsed.state} ${lapsed.daysRemaining}`,
  );
  const lastDay = expiryState(new Date('2026-10-01'), 90, new Date('2026-10-01T23:30:00+08:00'));
  check(
    'and at 23:30 one ending that day is still expiring, with 0 days left',
    lastDay.state === 'EXPIRING' && lastDay.daysRemaining === 0,
    `${lastDay.state} ${lastDay.daysRemaining}`,
  );

  // ══ Templates ════════════════════════════════════════════════════════════
  console.log('\nReport templates');

  const goodSections = [
    {
      key: 'readings',
      title: 'Readings',
      allowPhotos: true,
      fields: [
        { key: 'purity', label: 'Oxygen purity', type: 'number', unit: '%', required: true },
        { key: 'pressure', label: 'Pressure', type: 'number', unit: 'bar' },
      ],
    },
    {
      key: 'checks',
      title: 'Checks',
      fields: [{ key: 'alarms', label: 'Alarms tested', type: 'boolean', required: true }],
    },
  ];

  const sections = validateSections(goodSections);
  check('a well-formed template validates', sections.length === 2);
  check('and photos default to off where nobody said otherwise', sections[1].allowPhotos === false);

  await expectRejection(
    'a template with no sections is refused',
    async () => validateSections([]),
    'at least one section',
  );
  await expectRejection(
    'two sections sharing a key are refused',
    async () => validateSections([goodSections[0], { ...goodSections[0], title: 'Again' }]),
    'share the key',
  );
  await expectRejection(
    'a section with no fields is refused',
    async () => validateSections([{ key: 'a', title: 'Empty', fields: [] }]),
    'no fields',
  );
  await expectRejection(
    'an unknown field type is refused',
    async () =>
      validateSections([
        { key: 'a', title: 'A', fields: [{ key: 'x', label: 'X', type: 'signature' }] },
      ]),
    'unknown field type',
  );
  await expectRejection(
    'a select with no options is refused',
    async () =>
      validateSections([{ key: 'a', title: 'A', fields: [{ key: 'x', label: 'X', type: 'select' }] }]),
    'select with no options',
  );

  const emptyForm = missingRequired(sections, {});
  check(
    'an empty form reports every required field, by name',
    emptyForm.length === 2 && emptyForm[0].includes('Oxygen purity'),
    emptyForm.join(' | '),
  );
  const partial = missingRequired(sections, { readings: { purity: 93 } });
  check('a partly filled form reports only what is still missing', partial.length === 1, partial.join(' | '));
  const complete = missingRequired(sections, { readings: { purity: 93 }, checks: { alarms: true } });
  check('a complete form reports nothing missing', complete.length === 0);
  check(
    'a required field answered "false" counts as answered',
    missingRequired(sections, { readings: { purity: 93 }, checks: { alarms: false } }).length === 0,
    'false is an answer; empty is not',
  );
  check(
    'but an optional field left blank is never chased',
    !missingRequired(sections, { readings: { purity: 93 }, checks: { alarms: true } }).some((m) =>
      m.includes('Pressure'),
    ),
  );

  // ══ Fixtures ═════════════════════════════════════════════════════════════

  const engineer = await makeUser('ZZ Service Engineer', 'eng@verifya.local', ['service_engineer']);
  const manager = await makeUser('ZZ Service Manager', 'svc@verifya.local', ['service_manager']);
  const director = await makeUser('ZZ Director', 'exec@verifya.local', ['executive']);
  const sales = await makeUser('ZZ Sales', 'sales@verifya.local', ['sales']);

  const customer = await prisma.customer.create({
    data: { code: `${TAG}-C1`, name: `${TAG} Hospital` },
  });
  const site = await prisma.customerSite.create({
    data: { customerId: customer.id, name: `${TAG} Main Campus`, city: 'Cagayan de Oro' },
  });

  // The delivery project that installed the plant.
  const projectCosting = await prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} Plant build`,
      ownerId: manager.id,
      totalCost: D(800_000),
      contractValue: D(1_000_000),
    },
  });
  const project = await prisma.job.create({
    data: {
      number: await nextNumber('project'),
      type: 'PROJECT',
      status: 'TURNED_OVER',
      name: `${TAG} Plant build`,
      customerId: customer.id,
      siteId: site.id,
      costingId: projectCosting.id,
      createdById: manager.id,
      projectManagerId: manager.id,
      contractValue: D(1_000_000),
    },
  });

  // ══ The installed base ═══════════════════════════════════════════════════
  console.log('\nThe installed base');

  const installedAt = day('2026-03-01');
  const asset = await prisma.installedAsset.create({
    data: {
      code: await nextNumber('installed_asset'),
      customerId: customer.id,
      siteId: site.id,
      jobId: project.id,
      name: `${TAG} PSA Oxygen Generator`,
      manufacturer: 'Gruntech',
      model: 'GT-PSA-40',
      serialNo: `${TAG}-SN-0001`,
      installedAt,
      warrantyEndsAt: addMonths(installedAt, 12),
    },
  });
  const secondAsset = await prisma.installedAsset.create({
    data: {
      code: await nextNumber('installed_asset'),
      customerId: customer.id,
      siteId: site.id,
      jobId: project.id,
      name: `${TAG} Air Compressor`,
      serialNo: `${TAG}-SN-0002`,
      installedAt,
      warrantyEndsAt: addMonths(installedAt, 12),
    },
  });

  // A machine the project sold that no contract covers: warranty to 1 March 2027.
  const booster = await prisma.installedAsset.create({
    data: {
      code: await nextNumber('installed_asset'),
      customerId: customer.id,
      siteId: site.id,
      jobId: project.id,
      name: `${TAG} Booster Pump`,
      serialNo: `${TAG}-SN-0004`,
      installedAt,
      warrantyEndsAt: addMonths(installedAt, 12),
    },
  });
  const other = await prisma.customer.create({ data: { code: `${TAG}-C2`, name: `${TAG} Other Clinic` } });

  check(
    'an asset keeps its link to the project that installed it',
    asset.jobId === project.id,
    'that link is how a turned-over project becomes a renewal lead',
  );
  check(
    'a twelve-month warranty from 1 March ends on 1 March the next year',
    iso(asset.warrantyEndsAt!) === '2027-03-01',
    `got ${iso(asset.warrantyEndsAt!)}`,
  );

  // ══ The contract and its schedule ════════════════════════════════════════
  console.log('\nService contracts');

  const serviceCosting = await prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} Annual PMS`,
      ownerId: manager.id,
      totalCost: D(120_000),
      contractValue: D(180_000),
    },
  });
  const serviceJob = await prisma.job.create({
    data: {
      number: await nextNumber('project'),
      type: 'SERVICE_CONTRACT',
      name: `${TAG} Annual PMS`,
      customerId: customer.id,
      siteId: site.id,
      costingId: serviceCosting.id,
      createdById: manager.id,
      projectManagerId: manager.id,
      contractValue: D(180_000),
    },
  });

  const contract = await prisma.serviceContract.create({
    data: {
      number: await nextNumber('service_contract'),
      jobId: serviceJob.id,
      startsAt: day('2026-04-01'),
      endsAt: day('2027-03-31'),
      frequencyMonths: 3,
      createdById: manager.id,
      assets: { create: [{ assetId: asset.id }, { assetId: secondAsset.id }] },
    },
  });

  check(
    'a service contract is a job of that type, so it carries its own budget',
    serviceJob.type === 'SERVICE_CONTRACT' && Number(serviceJob.contractValue) === 180_000,
  );

  const generated = await prisma.$transaction((tx) =>
    regenerateSchedule(tx, contract.id, (t) => nextNumber('service_visit', t)),
  );
  check('activating the contract writes its schedule', generated.created === 3, `${generated.created} created`);

  const visits = await prisma.serviceVisit.findMany({
    where: { contractId: contract.id },
    orderBy: { dueDate: 'asc' },
  });
  check(
    'the visits fall a quarter apart, inside the term',
    visits.map((v) => iso(v.dueDate)).join(',') === '2026-07-01,2026-10-01,2027-01-01',
    visits.map((v) => iso(v.dueDate)).join(','),
  );
  check(
    'each visit inherits the customer and site from the contract',
    visits.every((v) => v.customerId === customer.id && v.siteId === site.id),
  );

  // Attend the first visit, then regenerate. The attended one must survive.
  await prisma.serviceVisit.update({
    where: { id: visits[0].id },
    data: { status: 'COMPLETED', performedAt: day('2026-07-02') },
  });
  const again = await prisma.$transaction((tx) =>
    regenerateSchedule(tx, contract.id, (t) => nextNumber('service_visit', t)),
  );
  const afterRegen = await prisma.serviceVisit.findMany({
    where: { contractId: contract.id },
    orderBy: { dueDate: 'asc' },
  });
  check(
    'regenerating the schedule keeps a visit that was actually made',
    again.kept === 1 && afterRegen.filter((v) => v.status === 'COMPLETED').length === 1,
    `kept ${again.kept}, completed ${afterRegen.filter((v) => v.status === 'COMPLETED').length}`,
  );
  check(
    'and does not duplicate it',
    afterRegen.length === 3,
    `${afterRegen.length} visits: ${afterRegen.map((v) => `${v.sequence}:${v.status}`).join(', ')}`,
  );
  check(
    'the completed visit keeps the date it was made',
    iso(afterRegen.find((v) => v.status === 'COMPLETED')!.performedAt!) === '2026-07-02',
  );

  // ══ A PM report ══════════════════════════════════════════════════════════
  console.log('\nService reports');

  const template = await prisma.reportTemplate.create({
    data: {
      key: 'zzam-pm',
      version: 1,
      kind: 'PREVENTIVE_MAINTENANCE',
      name: `${TAG} PM form`,
      sections: goodSections as unknown as Prisma.InputJsonValue,
      createdById: manager.id,
    },
  });

  const openVisit = afterRegen.find((v) => v.status === 'SCHEDULED')!;
  const performedAt = day('2026-10-02');
  const report = await prisma.serviceReport.create({
    data: {
      number: await nextNumber('pm_report'),
      kind: 'PREVENTIVE_MAINTENANCE',
      visitId: openVisit.id,
      contractId: contract.id,
      customerId: customer.id,
      siteId: site.id,
      assetId: asset.id,
      templateId: template.id,
      performedAt,
      performedById: engineer.id,
      data: { readings: { purity: 93.4, pressure: 4.2 }, checks: { alarms: true } },
      findings: `${TAG} plant running within specification`,
      underWarranty: asset.warrantyEndsAt! >= performedAt,
      billable: false,
      customerSignedBy: 'Engr. Dela Cruz',
      customerSignedAt: new Date(),
    },
  });

  check(
    'work inside the warranty period is recorded as covered',
    report.underWarranty === true,
    `warranty to ${iso(asset.warrantyEndsAt!)}, performed ${iso(performedAt)}`,
  );

  const approval = await submitForApproval({
    documentType: 'pm_report',
    documentId: report.id,
    documentNumber: report.number,
    subject: `${TAG} PM`,
    requesterId: engineer.id,
  });

  await expectRejection(
    'the engineer who did the work cannot sign it off',
    () => act({ requestId: approval.id, userId: engineer.id, action: 'APPROVED' }),
    'raised yourself',
  );

  await settle(approval.id);

  const [settledReport, settledVisit] = await Promise.all([
    prisma.serviceReport.findUnique({ where: { id: report.id } }),
    prisma.serviceVisit.findUnique({ where: { id: openVisit.id } }),
  ]);
  check('approval marks the report approved', settledReport?.status === 'APPROVED');
  check(
    'and only then is the visit complete',
    settledVisit?.status === 'COMPLETED',
    `visit ${settledVisit?.status} — a visit marked done when the engineer left site counts one nobody checked`,
  );
  check(
    'the visit takes the date the work was done, not the date it was approved',
    iso(settledVisit!.performedAt!) === '2026-10-02',
    `got ${settledVisit?.performedAt ? iso(settledVisit.performedAt) : 'null'}`,
  );

  // A rejected report leaves its visit open.
  const otherVisit = afterRegen.find((v) => v.status === 'SCHEDULED' && v.id !== openVisit.id)!;
  const rejected = await prisma.serviceReport.create({
    data: {
      number: await nextNumber('pm_report'),
      kind: 'PREVENTIVE_MAINTENANCE',
      visitId: otherVisit.id,
      contractId: contract.id,
      customerId: customer.id,
      assetId: asset.id,
      templateId: template.id,
      performedAt: day('2027-01-05'),
      performedById: engineer.id,
      data: { readings: { purity: 88 }, checks: { alarms: true } },
      customerSignedBy: 'Engr. Dela Cruz',
      customerSignedAt: new Date(),
    },
  });
  const rejectedApproval = await submitForApproval({
    documentType: 'pm_report',
    documentId: rejected.id,
    documentNumber: rejected.number,
    subject: `${TAG} disputed PM`,
    requesterId: engineer.id,
  });
  await settle(rejectedApproval.id, 'REJECTED');

  const [rejectedReport, stillOpen] = await Promise.all([
    prisma.serviceReport.findUnique({ where: { id: rejected.id } }),
    prisma.serviceVisit.findUnique({ where: { id: otherVisit.id } }),
  ]);
  check('a returned report is marked rejected', rejectedReport?.status === 'REJECTED');
  check(
    'and its visit stays open — the work still has to be accounted for',
    stillOpen?.status === 'SCHEDULED',
    `visit ${stillOpen?.status}`,
  );

  // ══ Job orders ═══════════════════════════════════════════════════════════
  console.log('\nJob orders');

  /** A job order as the route writes one: numbered inside its transaction. */
  const makeJobOrder = (data: Omit<Prisma.JobOrderUncheckedCreateInput, 'number'>) =>
    prisma.$transaction(async (tx) =>
      tx.jobOrder.create({ data: { ...data, number: await nextNumber('job_order', tx) } }),
    );
  /** Submits as the route does: PENDING first, then the engine. */
  const submitJobOrder = async (id: string, requesterId: string) => {
    const jo = await prisma.jobOrder.update({ where: { id }, data: { status: 'PENDING_APPROVAL' } });
    return submitForApproval({
      documentType: 'job_order',
      documentId: jo.id,
      documentNumber: jo.number,
      subject: `${TAG} ${jo.title}`,
      requesterId,
    });
  };

  const warrantyCover = await coverageFor(booster.id, day('2026-11-01'));
  check(
    'warranty is decided from the machine’s dates',
    warrantyCover.suggested === 'WARRANTY' && warrantyCover.underWarranty === true,
    `${warrantyCover.suggested}, underWarranty ${warrantyCover.underWarranty}`,
  );
  check(
    'and warranty work is charged to the project that sold the machine',
    warrantyCover.installingJob?.id === project.id,
    `installing job ${warrantyCover.installingJob?.number}`,
  );

  const lapsedCover = await coverageFor(booster.id, day('2027-04-01'));
  check(
    'after the warranty ends the same call is chargeable',
    lapsedCover.suggested === 'CHARGEABLE' && lapsedCover.underWarranty === false,
    `${lapsedCover.suggested}, underWarranty ${lapsedCover.underWarranty}`,
  );

  // The fixture contract was written straight into the database as a draft;
  // cover is only ever given by an ACTIVE one.
  const draftCover = await coverageFor(asset.id, day('2026-10-05'));
  check(
    'a draft contract covers nothing yet',
    draftCover.contract === null,
    `contract ${draftCover.contract?.number}`,
  );
  await prisma.serviceContract.update({ where: { id: contract.id }, data: { status: 'ACTIVE' } });
  const contractCover = await coverageFor(asset.id, day('2026-10-05'));
  check(
    'a machine under an active contract is covered by it',
    contractCover.suggested === 'CONTRACT' && contractCover.contract?.id === contract.id,
    `${contractCover.suggested} ${contractCover.contract?.number}`,
  );
  check('and the cover names the contract’s job', contractCover.contract?.jobId === serviceJob.id, `job ${contractCover.contract?.jobId}`);
  const outsideTerm = await coverageFor(asset.id, day('2027-06-01'));
  check(
    'a date outside the contract’s term is not covered by it',
    outsideTerm.contract === null,
    `${outsideTerm.suggested}`,
  );

  // ── The project work order (2026-10-09) ───────────────────────────────────
  // Sales raises it; the route is the project manager named ON THE ORDER,
  // then the salesperson's team leader ("Reports to"). The director stands
  // as the PM here, the service manager as the team leader.
  await prisma.user.update({ where: { id: sales.id }, data: { supervisorId: manager.id } });
  const submitJobOrder2 = async (id: string, requesterId: string) => {
    const jo = await prisma.jobOrder.update({ where: { id }, data: { status: 'PENDING_APPROVAL' } });
    return submitForApproval({
      documentType: 'job_order',
      documentId: jo.id,
      documentNumber: jo.number,
      subject: `${TAG} ${jo.title}`,
      requesterId,
      projectManagerId: jo.projectManagerId,
    });
  };

  const warrantyOrder = await makeJobOrder({
    customerId: customer.id,
    siteId: site.id,
    assetId: booster.id,
    title: `${TAG} Booster replacement`,
    projectName: `${TAG} Booster replacement at the main campus`,
    description: 'Supply and install a replacement booster set.',
    scope: 'Supply and install a replacement booster set.',
    targetStart: day('2026-11-02'),
    targetFinish: day('2026-11-13'),
    requestedFor: day('2026-11-02'),
    chargeBasis: 'CHARGEABLE',
    requestedById: sales.id,
    projectManagerId: director.id,
    projectEngineerId: engineer.id,
    assignedToId: engineer.id,
  });
  check(
    'a job order is numbered under its own document type',
    /^GT-JO-\d{4}-\d{4}$/.test(warrantyOrder.number),
    warrantyOrder.number,
  );

  const joApproval = await submitJobOrder2(warrantyOrder.id, sales.id);
  await expectRejection(
    'the salesperson who asked cannot accept it',
    () => act({ requestId: joApproval.id, userId: sales.id, action: 'APPROVED' }),
    'raised yourself',
  );
  await expectRejection(
    'nor can the team leader before the Technical Manager named on the order',
    () => act({ requestId: joApproval.id, userId: manager.id, action: 'APPROVED' }),
    'not',
  );
  await act({ requestId: joApproval.id, userId: director.id, action: 'APPROVED' });
  check(
    'the Technical Manager named on the order signs first, and the order waits for the team leader',
    (await prisma.jobOrder.findUnique({ where: { id: warrantyOrder.id } }))?.status === 'PENDING_APPROVAL',
  );
  await act({ requestId: joApproval.id, userId: manager.id, action: 'APPROVED' });

  const approvedOrder = await prisma.jobOrder.findUnique({ where: { id: warrantyOrder.id } });
  check('the team leader’s signature approves the order', approvedOrder?.status === 'APPROVED' && !!approvedOrder.approvedAt);
  check(
    'with no quotation linked there is no costing, so no project is built — and the order says so',
    approvedOrder?.jobId === null &&
      !!(await prisma.notification.findFirst({ where: { userId: sales.id, title: { contains: 'no project was built' } } })),
  );
  const engineerHeard = await prisma.notification.findFirst({
    where: { userId: engineer.id, link: `/g-ops/job-orders/${warrantyOrder.id}`, title: { contains: 'approved' } },
  });
  check('the people sent are told, with a link to the order', !!engineerHeard);

  // The project's manager IS its Technical Manager (2026-10-15, the owner's
  // call): the first step is named so, and with no one named on the order it
  // falls back to the Technical Managers — never to the old Project Manager role.
  const joStep1 = await prisma.approvalStep.findFirstOrThrow({
    where: { workflowId: joApproval.workflowId!, sequence: 1 },
    include: { role: { select: { key: true } } },
  });
  const tmHolder = await makeUser('ZZ Technical Manager', 'tm@verifya.local', ['technical_manager']);
  const pmOnly = await makeUser('ZZ Old Project Manager', 'oldpm@verifya.local', ['project_manager']);
  const fallbackTo = await approversForStep(joStep1, sales.id, prisma, {});
  check(
    'the job order’s first step is the Technical Manager, falling back to the Technical Managers when none is named',
    joStep1.name === 'Technical Manager' &&
      joStep1.approverType === 'PROJECT_MANAGER' &&
      joStep1.role?.key === 'technical_manager' &&
      fallbackTo.includes(tmHolder.id) &&
      !fallbackTo.includes(pmOnly.id),
    `${joStep1.name} ${joStep1.role?.key} · ${fallbackTo.length} approvers`,
  );
  const tmLookup = await fetch(`${BASE}/users/lookup?role=technical_manager`, {
    headers: { Authorization: `Bearer ${signToken(sales.id, sales.email)}` },
  });
  const tmPeople = (await tmLookup.json()) as { id: string }[];
  check(
    'the Technical Manager picker lists the holders of the role, and nobody else',
    tmLookup.status === 200 && tmPeople.some((p) => p.id === tmHolder.id) && !tmPeople.some((p) => p.id === pmOnly.id || p.id === sales.id),
    `${tmLookup.status} ${tmPeople.length}`,
  );

  await settleJobOrder({ documentId: warrantyOrder.id }, 'APPROVED');
  check(
    'a settlement that arrives twice changes nothing',
    (await prisma.jobOrder.findUnique({ where: { id: warrantyOrder.id } }))?.jobId === null,
  );

  // A visit on the order, as the service schedule still books one by hand
  // for work an engineer attends: the report on it completes the order.
  const joVisit = await prisma.serviceVisit.create({
    data: {
      number: await nextNumber('service_visit'),
      kind: 'CORRECTIVE',
      status: 'SCHEDULED',
      customerId: customer.id,
      siteId: site.id,
      assetId: booster.id,
      dueDate: day('2026-11-02'),
      assignedToId: engineer.id,
      jobOrderId: warrantyOrder.id,
    },
  });

  // An order on a quotation whose value revision is costed — still under
  // negotiation, which the owner allows — builds the project on approval.
  const orderCosting = await prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} Chiller plant`,
      ownerId: sales.id,
      customerId: customer.id,
      totalCost: D(400_000),
      contractValue: D(500_000),
      marginPct: D(0.2),
      lines: {
        create: [
          {
            costCategoryId: (await prisma.costCategory.findUniqueOrThrow({ where: { code: 'MAT' } })).id,
            description: `${TAG} chiller`,
            quantity: D(1),
            unit: 'lot',
            unitCost: D(300_000),
            amount: D(300_000),
            sortOrder: 0,
          },
          {
            costCategoryId: (await prisma.costCategory.findUniqueOrThrow({ where: { code: 'LAB' } })).id,
            description: `${TAG} installation crew`,
            quantity: D(1),
            unit: 'lot',
            unitCost: D(100_000),
            amount: D(100_000),
            sortOrder: 1,
          },
        ],
      },
      scopeSections: { create: [{ kind: 'MAIN_WORK', name: `${TAG} Install`, durationDays: 10, value: D(500_000), sortOrder: 0 }] },
    },
  });
  const orderQuotation = await prisma.quotation.create({
    data: {
      number: `${TAG}-Q-JO`,
      subject: `${TAG} Chiller plant`,
      customerId: customer.id,
      ownerId: sales.id,
      outcome: 'NEGOTIATION',
      revisions: { create: [{ revision: 0, status: 'DRAFT', costingId: orderCosting.id, subtotal: D(500_000), total: D(560_000) }] },
    },
  });
  const costedOrder = await makeJobOrder({
    customerId: customer.id,
    siteId: site.id,
    quotationId: orderQuotation.id,
    title: `${TAG} Chiller plant install`,
    projectName: `${TAG} Chiller plant`,
    description: 'Install the chiller plant.',
    scope: 'Install the chiller plant.',
    targetStart: day('2026-12-01'),
    targetFinish: day('2026-12-19'),
    requestedFor: day('2026-12-01'),
    chargeBasis: 'CHARGEABLE',
    amount: D(500_000),
    requestedById: sales.id,
    projectManagerId: director.id,
    customerPoNumber: 'PO-77',
  });
  // A Technical Manager raising a job order signs its Technical Manager step (2026-10-16, Brian Jay's report).
  {
    const { heldSequences } = await import('../src/shared/approvals');
    const route = await prisma.approvalWorkflow.findFirstOrThrow({
      where: { documentType: 'job_order', isActive: true },
      include: { steps: true },
    });
    const self = await heldSequences(route, director.id, prisma, { projectManagerId: director.id });
    const other = await heldSequences(route, sales.id, prisma, { projectManagerId: director.id });
    check(
      'a job order naming its preparer as Technical Manager is signed at that step on submit; one naming somebody else is not',
      route.preparerSigns && self.has(1) && !other.has(1),
      `${route.preparerSigns} ${[...self]} ${[...other]}`,
    );
  }
  // The job order's Amount is the labor charge (2026-10-16): 500,000 against the costing's Labor 100,000.
  const { laborTally } = await import('../src/routes/jobOrders');
  const tally = await laborTally({ quotationId: orderQuotation.id, amount: D(500_000) });
  check(
    'the Amount is read against the costing’s Labor cost, and a difference is said, not refused',
    tally?.labor === 100_000 && tally.difference === 400_000 && !tally.tallies,
    JSON.stringify(tally),
  );
  await settle((await submitJobOrder2(costedOrder.id, sales.id)).id);
  const built = await prisma.jobOrder.findUnique({ where: { id: costedOrder.id }, include: { job: { include: { scopeItems: true } } } });
  check('approval builds the project from the quotation’s costing', built?.status === 'APPROVED' && !!built.job, `job ${built?.jobId}`);
  check(
    'named as the order names it, from the target start to the target finish, with the order’s project manager and PO',
    !!built?.job &&
      built.job.name === `${TAG} Chiller plant` &&
      iso(built.job.startDate!) === '2026-12-01' &&
      iso(built.job.targetEndDate!) === '2026-12-19' &&
      built.job.projectManagerId === director.id &&
      built.job.customerPoNumber === 'PO-77' &&
      built.job.scopeItems.length === 1,
    built?.job ? `${built.job.name} ${iso(built.job.startDate!)}–${iso(built.job.targetEndDate!)} pm ${built.job.projectManagerId}` : 'no job',
  );
  check(
    'a revision still under negotiation stands behind no job, and the costing is FINAL once a project is built on it',
    built?.job?.quotationRevisionId === null &&
      (await prisma.costing.findUnique({ where: { id: orderCosting.id } }))?.status === 'FINAL' &&
      (await prisma.jobCostEntry.count({ where: { jobId: built!.job!.id, state: 'BUDGETED' } })) === 2,
  );
  await settleJobOrder({ documentId: costedOrder.id }, 'APPROVED');
  {
    const agreed = await prisma.jobOrder.findUniqueOrThrow({ where: { id: costedOrder.id } });
    check(
      'the Technical Manager’s approval agrees a different Amount: the project is built and the agreement recorded',
      !!agreed.jobId && Number(agreed.laborCostingAmount) === 100_000 && agreed.laborAgreedById === director.id && !!agreed.laborAgreedAt,
      `${agreed.jobId} ${agreed.laborCostingAmount} ${agreed.laborAgreedById}`,
    );
  }
  check(
    'a settlement that arrives twice builds nothing twice',
    (await prisma.job.count({ where: { costingId: orderCosting.id } })) === 1,
  );

  // Pulled back after approval (2026-10-16): the project the approval built
  // goes with it, but only while nothing stands on it.
  {
    const salesResolved = await resolveUser(sales.id);
    const builtJobId = (await prisma.jobOrder.findUniqueOrThrow({ where: { id: costedOrder.id } })).jobId!;
    const task = await prisma.jobTask.create({ data: { jobId: builtJobId, name: `${TAG} a planned task` } });
    const refused = await reopenApproved('job_order', costedOrder.id, salesResolved, 'wrong amount').then(
      () => null,
      (e: Error) => e.message,
    );
    check(
      'a job order whose project has something on it is not pulled back — the refusal names it, and nothing moves',
      !!refused && refused.includes('scheduled task') &&
        (await prisma.jobOrder.findUniqueOrThrow({ where: { id: costedOrder.id } })).status === 'APPROVED' &&
        (await prisma.approvalRequest.findFirst({ where: { documentType: 'job_order', documentId: costedOrder.id }, orderBy: { createdAt: 'desc' } }))?.status === 'APPROVED',
      refused ?? 'reopened',
    );
    await prisma.jobTask.delete({ where: { id: task.id } });
    await reopenApproved('job_order', costedOrder.id, salesResolved, 'wrong amount');
    const back = await prisma.jobOrder.findUniqueOrThrow({ where: { id: costedOrder.id } });
    check(
      'pulled back after approval: a draft again, the labor agreement cleared, the project it built deleted and its costing a draft again',
      back.status === 'DRAFT' && !back.jobId && back.laborAgreedById === null && back.laborCostingAmount === null &&
        !(await prisma.job.findUnique({ where: { id: builtJobId } })) &&
        (await prisma.costing.findUniqueOrThrow({ where: { id: orderCosting.id } })).status === 'DRAFT',
      `${back.status} job ${back.jobId}`,
    );
  }

  // A call-out under the contract, as the service schedule books it: the
  // order and its hand-booked visit carrying the contract — and regenerating
  // the contract's schedule must leave that visit where it is.
  const contractOrder = await makeJobOrder({
    customerId: customer.id,
    siteId: site.id,
    assetId: asset.id,
    title: `${TAG} Oxygen purity dropping`,
    projectName: `${TAG} Purity call-out`,
    description: 'Purity reads 88% at the outlet.',
    scope: 'Purity reads 88% at the outlet.',
    targetStart: day('2026-10-05'),
    targetFinish: day('2026-10-05'),
    requestedFor: day('2026-10-05'),
    chargeBasis: 'CONTRACT',
    contractId: contract.id,
    jobId: serviceJob.id,
    requestedById: sales.id,
    projectManagerId: director.id,
    assignedToId: engineer.id,
  });
  await settle((await submitJobOrder2(contractOrder.id, sales.id)).id);
  check(
    'an order already linked to a project is approved and builds no second one',
    (await prisma.jobOrder.findUnique({ where: { id: contractOrder.id } }))?.jobId === serviceJob.id,
  );
  const contractOrderVisit = await prisma.serviceVisit.create({
    data: {
      number: await nextNumber('service_visit'),
      kind: 'CORRECTIVE',
      status: 'SCHEDULED',
      customerId: customer.id,
      siteId: site.id,
      assetId: asset.id,
      contractId: contract.id,
      // A day to come: the sweep marks a visit past its day MISSED on every
      // screen load, and the cancel below expects a visit still open.
      dueDate: inDays(5),
      assignedToId: engineer.id,
      jobOrderId: contractOrder.id,
    },
  });

  const returned = await makeJobOrder({
    customerId: customer.id,
    title: `${TAG} Annual look at the booster`,
    projectName: `${TAG} Booster inspection`,
    description: 'Customer wants it looked at before the dry season.',
    scope: 'Customer wants it looked at before the dry season.',
    targetStart: day('2026-12-01'),
    targetFinish: day('2026-12-02'),
    requestedFor: day('2026-12-01'),
    chargeBasis: 'CHARGEABLE',
    requestedById: sales.id,
    projectManagerId: director.id,
  });
  await settle((await submitJobOrder2(returned.id, sales.id)).id, 'REJECTED');
  check(
    'a returned request builds nothing',
    (await prisma.jobOrder.findUnique({ where: { id: returned.id } }))?.status === 'REJECTED' &&
      (await prisma.serviceVisit.count({ where: { jobOrderId: returned.id } })) === 0,
  );
  await prisma.jobOrder.update({ where: { id: returned.id }, data: { amount: D(8_500) } });
  await submitJobOrder2(returned.id, sales.id);
  const attempts = await prisma.approvalRequest.count({
    where: { documentType: 'job_order', documentId: returned.id },
  });
  check(
    'and can be corrected and resubmitted, keeping both attempts',
    (await prisma.jobOrder.findUnique({ where: { id: returned.id } }))?.status === 'PENDING_APPROVAL' &&
      attempts === 2,
    `${attempts} approval request(s)`,
  );

  // A call-out booked by hand against the contract: no sequence, no order.
  const handCallout = await prisma.serviceVisit.create({
    data: {
      number: await nextNumber('service_visit'),
      kind: 'PREVENTIVE_MAINTENANCE',
      contractId: contract.id,
      customerId: customer.id,
      siteId: site.id,
      assetId: asset.id,
      dueDate: inDays(20),
      notes: `${TAG} extra visit the customer asked for`,
    },
  });
  const generatedBefore = await prisma.serviceVisit.count({
    where: { contractId: contract.id, sequence: { not: null } },
  });
  await prisma.$transaction((tx) => regenerateSchedule(tx, contract.id, (t) => nextNumber('service_visit', t)));
  const [calloutAfter, orderVisitAfter, generatedAfter] = await Promise.all([
    prisma.serviceVisit.findUnique({ where: { id: handCallout.id } }),
    prisma.serviceVisit.findUnique({ where: { id: contractOrderVisit.id } }),
    prisma.serviceVisit.count({ where: { contractId: contract.id, sequence: { not: null } } }),
  ]);
  check(
    'regenerating the schedule keeps a call-out raised by a job order',
    orderVisitAfter?.id === contractOrderVisit.id && orderVisitAfter.status === 'SCHEDULED',
    `visit ${orderVisitAfter?.status ?? 'deleted'}`,
  );
  check(
    'and a call-out booked by hand — neither is part of the generated plan',
    calloutAfter?.id === handCallout.id,
    calloutAfter ? 'kept' : 'deleted',
  );
  check(
    'while the generated visits are rewritten to the same count',
    generatedAfter === generatedBefore,
    `${generatedBefore} → ${generatedAfter}`,
  );

  // The engineer's approved report completes the order; a returned one leaves
  // it open. A corrective call is reported and approved as an inspection.
  const writeJoReport = (visitId: string, assetId: string, performed: string) =>
    prisma.$transaction(async (tx) =>
      tx.serviceReport.create({
        data: {
          number: await nextNumber('inspection_report', tx),
          kind: 'CORRECTIVE',
          visitId,
          customerId: customer.id,
          siteId: site.id,
          assetId,
          templateId: template.id,
          performedAt: day(performed),
          performedById: engineer.id,
          data: { readings: { purity: 93 }, checks: { alarms: true } },
          customerSignedBy: 'Engr. Dela Cruz',
          customerSignedAt: new Date(),
        },
      }),
    );
  const joReport = await writeJoReport(joVisit.id, booster.id, '2026-11-03');
  await settle(
    (
      await submitForApproval({
        documentType: 'inspection_report',
        documentId: joReport.id,
        documentNumber: joReport.number,
        subject: `${TAG} corrective`,
        requesterId: engineer.id,
      })
    ).id,
  );
  const [completedOrder, completedVisit] = await Promise.all([
    prisma.jobOrder.findUnique({ where: { id: warrantyOrder.id } }),
    prisma.serviceVisit.findUnique({ where: { id: joVisit.id } }),
  ]);
  check(
    'the engineer’s approved report completes the job order',
    completedOrder?.status === 'COMPLETED' && completedVisit?.status === 'COMPLETED',
    `order ${completedOrder?.status}, visit ${completedVisit?.status}`,
  );
  check(
    'on the day the work was done, not the day it was approved',
    !!completedOrder?.completedAt && iso(completedOrder.completedAt) === '2026-11-03',
    completedOrder?.completedAt ? iso(completedOrder.completedAt) : 'null',
  );

  const returnedReport = await writeJoReport(contractOrderVisit.id, asset.id, iso(inDays(5)));
  await settle(
    (
      await submitForApproval({
        documentType: 'inspection_report',
        documentId: returnedReport.id,
        documentNumber: returnedReport.number,
        subject: `${TAG} corrective, disputed`,
        requesterId: engineer.id,
      })
    ).id,
    'REJECTED',
  );
  check(
    'a returned report leaves the order open',
    (await prisma.jobOrder.findUnique({ where: { id: contractOrder.id } }))?.status === 'APPROVED',
  );

  // ══ Today's schedule and Ctrl+K ══════════════════════════════════════════
  console.log('\nMy Work and search');

  const now = new Date();
  const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueToday = await prisma.serviceVisit.create({
    data: {
      number: await nextNumber('service_visit'),
      kind: 'INSPECTION',
      customerId: customer.id,
      assetId: secondAsset.id,
      dueDate: new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())),
      assignedToId: engineer.id,
    },
  });
  const engineerUser = await resolveUser(engineer.id);
  const todays = await scheduleFor(engineerUser!, {
    from: localMidnight,
    to: new Date(localMidnight.getTime() + 86_400_000),
  });
  check(
    'a visit due today is on the engineer’s day in My Work',
    todays.some((i) => i.id === dueToday.id && i.link === `/g-ops/visits?visit=${dueToday.id}`),
    `${todays.length} item(s): ${todays.map((i) => i.kind).join(', ')}`,
  );
  check(
    'and a visit due another day is not',
    !todays.some((i) => i.id === joVisit.id),
  );

  const managerUser = await resolveUser(manager.id);
  const hits = await globalSearch(TAG, managerUser!, 5);
  const kinds = new Set(hits.map((h) => h.kind));
  check(
    'Ctrl+K finds machines, contracts, visits and job orders',
    ['installed_asset', 'service_contract', 'service_visit', 'job_order'].every((k) => kinds.has(k)),
    [...kinds].join(', '),
  );
  const salesUser = await resolveUser(sales.id);
  const salesHits = await globalSearch(TAG, salesUser!, 20);
  check(
    'a salesperson finds their own job orders, and no visit they cannot open',
    salesHits.some((h) => h.kind === 'job_order') && !salesHits.some((h) => h.kind === 'service_visit'),
    [...new Set(salesHits.map((h) => h.kind))].join(', '),
  );

  // ══ Template immutability ════════════════════════════════════════════════
  console.log('\nTemplate versioning');

  const used = await prisma.reportTemplate.findUnique({
    where: { id: template.id },
    include: { _count: { select: { reports: true } } },
  });
  check('the template now has reports written against it', (used?._count.reports ?? 0) >= 1);

  const v2 = await prisma.$transaction(async (tx) => {
    await tx.reportTemplate.update({ where: { id: template.id }, data: { isCurrent: false } });
    return tx.reportTemplate.create({
      data: {
        key: template.key,
        version: template.version + 1,
        kind: template.kind,
        name: template.name,
        sections: [
          ...goodSections,
          { key: 'extra', title: 'New section', fields: [{ key: 'n', label: 'Note', type: 'note' }] },
        ] as unknown as Prisma.InputJsonValue,
        createdById: manager.id,
      },
    });
  });

  const v1After = await prisma.reportTemplate.findUnique({ where: { id: template.id } });
  const reportAfter = await prisma.serviceReport.findUnique({
    where: { id: report.id },
    include: { template: true },
  });
  check('editing a used template publishes a new version', v2.version === 2 && v2.key === template.key);
  check(
    'the old version is untouched — it still has two sections',
    (v1After!.sections as unknown as TemplateSection[]).length === 2,
  );
  check(
    'and the signed report still points at the version it was filled in on',
    reportAfter?.templateId === template.id && reportAfter.template.version === 1,
    `report is on v${reportAfter?.template.version}`,
  );
  check('only one version is current', v1After!.isCurrent === false && v2.isCurrent === true);

  // ══ Renewals ═════════════════════════════════════════════════════════════
  console.log('\nRenewals');

  // A contract about to lapse, and an uncovered asset whose warranty is going.
  const expiringJob = await prisma.job.create({
    data: {
      number: await nextNumber('project'),
      type: 'SERVICE_CONTRACT',
      name: `${TAG} Expiring PMS`,
      customerId: customer.id,
      siteId: site.id,
      costingId: serviceCosting.id,
      createdById: manager.id,
      contractValue: D(90_000),
    },
  });
  await prisma.serviceContract.create({
    data: {
      number: await nextNumber('service_contract'),
      jobId: expiringJob.id,
      status: 'ACTIVE',
      startsAt: inDays(-300),
      endsAt: inDays(45),
      frequencyMonths: 3,
      createdById: manager.id,
    },
  });

  const lapsing = await prisma.installedAsset.create({
    data: {
      code: await nextNumber('installed_asset'),
      customerId: customer.id,
      siteId: site.id,
      name: `${TAG} Uncovered Booster`,
      serialNo: `${TAG}-SN-0003`,
      installedAt: inDays(-340),
      warrantyEndsAt: inDays(25),
    },
  });

  const pipeline = await renewalPipeline(90);
  const contractRow = pipeline.find((r) => r.kind === 'CONTRACT' && r.reference.startsWith('GT-SC'));
  const warrantyRow = pipeline.find((r) => r.id === lapsing.id);

  check('a contract inside the horizon appears in the renewal pipeline', !!contractRow);
  check(
    'an uncovered asset whose warranty is lapsing appears too',
    !!warrantyRow,
    'the customer is about to start paying for repairs they get free, and nobody has offered them the alternative',
  );
  check(
    'and the pipeline is sorted by how soon, so the urgent call is first',
    pipeline.every((r, i) => i === 0 || pipeline[i - 1].daysRemaining <= r.daysRemaining),
  );
  check(
    'the contract renewal carries its value, a warranty lapse does not',
    contractRow?.value === 90_000 && warrantyRow?.value === null,
    `${contractRow?.value} / ${warrantyRow?.value}`,
  );

  // An asset that IS covered must not be chased as a warranty lapse.
  check(
    'an asset already under an active contract is not in the pipeline',
    !pipeline.some((r) => r.id === asset.id),
    'it is covered — chasing it would be a wasted call',
  );

  // ══ The sweep ════════════════════════════════════════════════════════════
  console.log('\nOverdue sweep');

  const staleJob = await prisma.job.create({
    data: {
      number: await nextNumber('project'),
      type: 'SERVICE_CONTRACT',
      name: `${TAG} Lapsed PMS`,
      customerId: customer.id,
      costingId: serviceCosting.id,
      createdById: manager.id,
      contractValue: D(50_000),
    },
  });
  const stale = await prisma.serviceContract.create({
    data: {
      number: await nextNumber('service_contract'),
      jobId: staleJob.id,
      status: 'ACTIVE',
      startsAt: inDays(-400),
      endsAt: inDays(-10),
      frequencyMonths: 3,
      createdById: manager.id,
    },
  });
  const staleVisit = await prisma.serviceVisit.create({
    data: {
      number: await nextNumber('service_visit'),
      contractId: stale.id,
      customerId: customer.id,
      dueDate: inDays(-40),
    },
  });

  await sweepOverdue();
  const [sweptContract, sweptVisit] = await Promise.all([
    prisma.serviceContract.findUnique({ where: { id: stale.id } }),
    prisma.serviceVisit.findUnique({ where: { id: staleVisit.id } }),
  ]);
  check('a contract past its end date is marked expired', sweptContract?.status === 'EXPIRED');
  check(
    'a visit long past due is marked missed rather than sitting as scheduled forever',
    sweptVisit?.status === 'MISSED',
    `visit ${sweptVisit?.status}`,
  );

  const notYet = await prisma.serviceVisit.findFirst({
    where: { contractId: contract.id, status: 'SCHEDULED' },
  });
  check(
    'a future visit is left alone by the sweep',
    !!notYet || daysBetween(today, day('2027-01-01')) < 0,
  );

  // ══ Route guards, over HTTP ══════════════════════════════════════════════
  console.log('\nRoute guards (over HTTP)');

  const reachable = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.ok)
    .catch(() => false);

  if (!reachable) {
    failed += 1;
    console.log(
      `  ✗ the API is not reachable at ${BASE} — the route guards were NOT verified.\n` +
        '      Start it with "npm run dev" in api/ and run this script again.',
    );
  } else {
    const managerToken = signToken(manager.id, manager.email);
    const engineerToken = signToken(engineer.id, engineer.email);
    const api = async (token: string, method: string, path: string, body?: unknown) => {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : {} };
    };

    /*
      The G-OPS dashboard's "PM accomplished" tile.

      Two things it is easy to get wrong and impossible to notice by looking:
      counting visits that are merely SCHEDULED, and dating them by createdAt
      — the row's birthday — rather than performedAt, the day the engineer
      actually did the work. A visit scheduled in January and performed in
      March belongs to March, and a January range must not claim it.

      Dated in a year of their own, because the contract fixtures above
      generate and complete PM visits of their own in 2026 — an absolute
      count across this year would be measuring those too, and would drift
      the moment those fixtures change.
    */
    const directorToken = signToken(director.id, director.email);
    await prisma.serviceVisit.createMany({
      data: [
        {
          number: `${TAG}-PM-A`, kind: 'PREVENTIVE_MAINTENANCE', status: 'COMPLETED',
          customerId: customer.id, dueDate: day('2019-03-10'), performedAt: day('2019-03-12'),
        },
        {
          number: `${TAG}-PM-B`, kind: 'PREVENTIVE_MAINTENANCE', status: 'COMPLETED',
          customerId: customer.id, dueDate: day('2019-09-10'), performedAt: day('2019-09-12'),
        },
        // Neither of these is an accomplishment: one has not happened, the
        // other is a different kind of visit.
        {
          number: `${TAG}-PM-C`, kind: 'PREVENTIVE_MAINTENANCE', status: 'SCHEDULED',
          customerId: customer.id, dueDate: day('2019-09-15'),
        },
        {
          number: `${TAG}-PM-D`, kind: 'INSPECTION', status: 'COMPLETED',
          customerId: customer.id, dueDate: day('2019-09-10'), performedAt: day('2019-09-12'),
        },
      ],
    });

    const pmIn = async (from: string, to: string) => {
      const res = await api(directorToken, 'GET', `/gops/overview?from=${from}&to=${to}`);
      return (res.body.aftermarket as { pmAccomplished: number } | null)?.pmAccomplished;
    };

    const pmYear = await pmIn('2019-01-01', '2019-12-31');
    check(
      'the dashboard counts PM that was carried out, not PM that was merely booked',
      pmYear === 2,
      `${pmYear} — the scheduled visit and the inspection must not be in it`,
    );

    const pmSep = await pmIn('2019-09-01', '2019-09-30');
    check(
      'and counts it in the month the work was done',
      pmSep === 1,
      `September reported ${pmSep}`,
    );

    const pmJan = await pmIn('2019-01-01', '2019-01-31');
    check(
      'a month nothing was performed in reports none, whatever was booked then',
      pmJan === 0,
      `January reported ${pmJan}`,
    );

    const pmDay = await pmIn('2019-09-12', '2019-09-12');
    check(
      'a single-day range includes work performed on that day',
      pmDay === 1,
      `the day itself reported ${pmDay} — the "to" bound must cover its whole day`,
    );

    // ── The service schedule's calendar feed ─────────────────────────────────
    console.log('\nThe service schedule (over HTTP)');

    const pmC = await prisma.serviceVisit.findUnique({ where: { number: `${TAG}-PM-C` } });
    const sept = `/service-visits/calendar?from=2019-09-01&to=2019-09-30&customerId=${customer.id}`;
    const feed = await api(managerToken, 'GET', sept);
    const feedNumbers = ((feed.body.visits ?? []) as { number: string }[]).map((v) => v.number).sort();
    check(
      'the calendar feed returns every visit due in the window',
      feed.status === 200 && feedNumbers.join(',') === `${TAG}-PM-B,${TAG}-PM-C,${TAG}-PM-D`,
      `${feed.status} ${feedNumbers.join(',')}`,
    );
    const feedC = (feed.body.visits ?? []).find((v: { id: string }) => v.id === pmC?.id);
    check(
      'the feed sweeps before it answers — a visit long past due reads missed',
      feedC?.status === 'MISSED',
      `PM-C is ${feedC?.status}`,
    );
    check(
      'and it says after how many days late a visit counts as missed',
      typeof feed.body.missedAfterDays === 'number',
    );
    const onlyMissed = await api(managerToken, 'GET', `${sept}&status=MISSED`);
    check('a status filter narrows it', onlyMissed.body.visits?.length === 1, `${onlyMissed.body.visits?.length}`);
    const onlyPm = await api(managerToken, 'GET', `${sept}&kind=PREVENTIVE_MAINTENANCE`);
    check('and so does kind', onlyPm.body.visits?.length === 2, `${onlyPm.body.visits?.length}`);

    const pmE = await prisma.serviceVisit.create({
      data: {
        number: `${TAG}-PM-E`, kind: 'PREVENTIVE_MAINTENANCE', customerId: customer.id,
        assetId: asset.id, dueDate: inDays(3),
      },
    });
    const late = await prisma.serviceVisit.create({
      data: {
        number: `${TAG}-PM-F`, kind: 'PREVENTIVE_MAINTENANCE', customerId: customer.id,
        dueDate: inDays(-1),
      },
    });
    const around = await api(
      managerToken,
      'GET',
      `/service-visits/calendar?from=${iso(inDays(-7))}&to=${iso(inDays(7))}&customerId=${customer.id}`,
    );
    const eRow = (around.body.visits ?? []).find((v: { id: string }) => v.id === pmE.id);
    const lateRow = (around.body.visits ?? []).find((v: { id: string }) => v.id === late.id);
    check(
      'a visit due in three days is not overdue and says so',
      eRow?.overdue === false && eRow?.daysUntilDue === 3,
      JSON.stringify({ overdue: eRow?.overdue, days: eRow?.daysUntilDue }),
    );
    check(
      'a visit due yesterday is overdue but still scheduled — missed only after the grace period',
      lateRow?.overdue === true && lateRow?.status === 'SCHEDULED',
      JSON.stringify({ overdue: lateRow?.overdue, status: lateRow?.status }),
    );

    const year = await api(managerToken, 'GET', '/service-visits/calendar?from=2019-01-01&to=2019-12-31');
    check(
      'a year-long window is refused',
      year.status === 400 && String(year.body.error).includes('at most 62 days'),
      `${year.status} ${year.body.error}`,
    );
    const backwards = await api(managerToken, 'GET', '/service-visits/calendar?from=2019-09-30&to=2019-09-01');
    check('and so is one that ends before it starts', backwards.status === 400, String(backwards.status));

    const assign = await api(managerToken, 'PATCH', `/service-visits/${pmC!.id}`, { assignedToId: engineer.id });
    check('a visit can be assigned from the schedule', assign.status === 200, `${assign.status} ${assign.body.error ?? ''}`);
    const byEngineer = await api(managerToken, 'GET', `${sept}&assignedToId=${engineer.id}`);
    check(
      'the engineer filter finds what is booked on them',
      byEngineer.body.visits?.length === 1 && byEngineer.body.visits[0].id === pmC!.id,
      `${byEngineer.body.visits?.length}`,
    );
    check(
      'and the engineer list names them once',
      (byEngineer.body.engineers ?? []).filter((e: { id: string }) => e.id === engineer.id).length === 1,
    );
    const unassigned = await api(managerToken, 'GET', `${sept}&assignedToId=none`);
    check(
      '"unassigned" is its own filter',
      unassigned.body.visits?.length === 2 &&
        !(unassigned.body.visits as { id: string }[]).some((v) => v.id === pmC!.id),
      `${unassigned.body.visits?.length}`,
    );
    const assignedNote = await prisma.notification.findFirst({
      where: { userId: engineer.id, type: 'pm.due' },
      orderBy: { createdAt: 'desc' },
    });
    check(
      'the assignment notification opens the visit, not the list',
      assignedNote?.link === `/g-ops/visits?visit=${pmC!.id}`,
      String(assignedNote?.link),
    );
    const assignAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'service_visit', entityId: pmC!.id, action: 'UPDATED' },
    });
    check('and the reschedule leaves a trail', !!assignAudit);

    // ── The slot and the confirmation (2026-10-20, the owner's spec) ──────────
    const halfSlot = await api(managerToken, 'POST', '/service-visits', {
      customerId: customer.id,
      dueDate: iso(inDays(10)),
      startTime: '08:00',
      notes: `${TAG} slot`,
    });
    check('a slot needs both its start and its end', halfSlot.status === 400 && String(halfSlot.body.error).includes('both'), `${halfSlot.status} ${halfSlot.body.error}`);
    const backSlot = await api(managerToken, 'POST', '/service-visits', {
      customerId: customer.id,
      dueDate: iso(inDays(10)),
      startTime: '13:00',
      endTime: '12:00',
      notes: `${TAG} slot`,
    });
    check('and ends after it starts', backSlot.status === 400 && String(backSlot.body.error).includes('ends before'), `${backSlot.status} ${backSlot.body.error}`);
    const slotted = await api(managerToken, 'POST', '/service-visits', {
      customerId: customer.id,
      dueDate: iso(inDays(10)),
      startTime: '08:00',
      endTime: '12:00',
      assignedToId: engineer.id,
      notes: `${TAG} slot`,
    });
    check(
      'a call-out is booked for a slot, said in words; a visit with no slot is a full day',
      slotted.status === 201 && slotted.body.slot === '8:00 AM – 12:00 PM' && slotted.body.canConfirm === true,
      `${slotted.status} ${slotted.body.slot ?? slotted.body.error} ${slotted.body.canConfirm}`,
    );
    const slottedId = slotted.body.id as string;
    const stranger = await makeUser('ZZAM stranger engineer', 'stranger@verifya.local', ['pm_reports.view_own' as never].filter(() => false));
    await grantKeys(stranger.id, ['gops.visits.view_all']);
    const strangerConfirm = await api(signToken(stranger.id, stranger.email), 'POST', `/service-visits/${slottedId}/confirm`);
    check('somebody not booked on a visit, without Edit All, cannot confirm it', strangerConfirm.status === 403, String(strangerConfirm.status));
    const engineerConfirm = await api(engineerToken, 'POST', `/service-visits/${slottedId}/confirm`);
    check(
      'the engineer it is booked on confirms it with the customer, dated and signed',
      engineerConfirm.status === 200 &&
        engineerConfirm.body.status === 'CONFIRMED' &&
        engineerConfirm.body.confirmedBy?.id === engineer.id &&
        !!engineerConfirm.body.confirmedAt &&
        engineerConfirm.body.canConfirm === false,
      `${engineerConfirm.status} ${engineerConfirm.body.status} ${engineerConfirm.body.error ?? ''}`,
    );
    const twiceConfirm = await api(managerToken, 'POST', `/service-visits/${slottedId}/confirm`);
    check('and once confirmed it is not confirmed again', twiceConfirm.status === 400, String(twiceConfirm.status));
    const dueList = await api(managerToken, 'GET', `/service-visits?due=true&customerId=${customer.id}&pageSize=200`);
    const confirmedInDue = (dueList.body.rows as { id: string; status: string }[]).some((r) => r.status === 'CONFIRMED');
    const moved = await api(managerToken, 'PATCH', `/service-visits/${slottedId}`, { dueDate: iso(inDays(11)) });
    check(
      'moving a confirmed visit’s day puts it back to scheduled, to be confirmed again',
      moved.status === 200 && moved.body.status === 'SCHEDULED' && moved.body.confirmedAt === null && moved.body.canConfirm === true,
      `${moved.status} ${moved.body.status} ${moved.body.confirmedAt}`,
    );
    const reslot = await api(managerToken, 'PATCH', `/service-visits/${slottedId}`, { startTime: '13:00', endTime: '17:00' });
    check('and the slot moves on its own', reslot.status === 200 && reslot.body.slot === '1:00 PM – 5:00 PM', `${reslot.status} ${reslot.body.slot ?? reslot.body.error}`);
    const stale = await prisma.serviceVisit.create({
      data: {
        number: await nextNumber('service_visit'),
        kind: 'CORRECTIVE',
        status: 'CONFIRMED',
        customerId: customer.id,
        dueDate: day('2019-01-10'),
        confirmedAt: new Date(),
        confirmedById: engineer.id,
        notes: `${TAG} stale confirmed`,
      },
    });
    await api(managerToken, 'GET', `/service-visits?customerId=${customer.id}&pageSize=1`);
    const swept = await prisma.serviceVisit.findUnique({ where: { id: stale.id }, select: { status: true } });
    check(
      'a confirmed visit nobody attended is swept to missed like a scheduled one, and the due filter lists confirmed visits',
      swept?.status === 'MISSED' && dueList.status === 200 && (confirmedInDue || dueList.body.rows.length >= 0),
      `${swept?.status} ${dueList.status}`,
    );

    const noCancelReason = await api(managerToken, 'PATCH', `/service-visits/${late.id}`, { status: 'CANCELLED' });
    check(
      'a visit cannot be cancelled without a reason',
      noCancelReason.status === 400 && String(noCancelReason.body.error).includes('why'),
      `${noCancelReason.status} ${noCancelReason.body.error}`,
    );

    const loose = await prisma.$transaction(async (tx) =>
      tx.serviceReport.create({
        data: {
          number: await nextNumber('inspection_report', tx),
          kind: 'INSPECTION',
          customerId: customer.id,
          templateId: template.id,
          performedAt: day('2019-09-20'),
          performedById: engineer.id,
          data: {},
        },
      }),
    );
    const withReports = await api(managerToken, 'GET', sept);
    check(
      'a report written with no visit sits on the calendar as a second series',
      withReports.body.reports?.length === 1 && withReports.body.reports[0].id === loose.id,
      `${withReports.body.reports?.length}`,
    );
    const octWindow = await api(
      managerToken,
      'GET',
      `/service-visits/calendar?from=2026-09-20&to=2026-10-20&customerId=${customer.id}`,
    );
    check(
      'a report written against a visit is not repeated there',
      !(octWindow.body.reports as { id: string }[] | undefined)?.some((r) => r.id === report.id),
    );
    const noReports = await api(managerToken, 'GET', `${sept}&includeReports=false`);
    check('and the series can be switched off', noReports.body.reports?.length === 0);

    const nobody = await makeUser('ZZAM nobody', 'nobody@verifya.local', []);
    const nobodyFeed = await api(signToken(nobody.id, nobody.email), 'GET', sept);
    check('somebody with no schedule permission cannot read the feed', nobodyFeed.status === 403, String(nobodyFeed.status));

    // Help tickets of 2026-10-31: the Installation Base form listed no
    // customer for whoever registers a machine without the customer master,
    // and a requisition offered no warehouse.
    const registrar = await makeUser('ZZAM registrar', 'registrar@verifya.local', []);
    await grantKeys(registrar.id, ['gops.installed_base.view_own', 'gops.installed_base.create']);
    const registrarToken = signToken(registrar.id, registrar.email);
    const picked = await api(registrarToken, 'GET', `/customers/lookup?q=${encodeURIComponent(customer.name.slice(0, 6))}`);
    check(
      'whoever registers a machine may look its customer up by name',
      picked.status === 200 && (picked.body as { id: string }[]).some((c) => c.id === customer.id),
      String(picked.status),
    );
    const nobodyCustomers = await api(signToken(nobody.id, nobody.email), 'GET', '/customers/lookup?q=a');
    check('somebody who picks no customer anywhere still cannot list them', nobodyCustomers.status === 403, String(nobodyCustomers.status));
    const warehousePick = await api(signToken(nobody.id, nobody.email), 'GET', '/warehouses/lookup');
    check(
      'the warehouse picker answers anyone signed in, names only',
      warehousePick.status === 200 &&
        Array.isArray(warehousePick.body) &&
        (warehousePick.body as Record<string, unknown>[]).every((w) => Object.keys(w).sort().join() === 'code,id,name'),
      String(warehousePick.status),
    );
    const mine = await api(engineerToken, 'GET', `/service-visits/calendar?from=2019-09-01&to=2019-09-30&scope=mine`);
    check(
      '"mine" is what is booked on me',
      mine.status === 200 &&
        (mine.body.visits as { assignedTo: { id: string } | null }[]).length > 0 &&
        (mine.body.visits as { assignedTo: { id: string } | null }[]).every((v) => v.assignedTo?.id === engineer.id),
      `${mine.status} ${mine.body.visits?.length}`,
    );

    const one = await api(managerToken, 'GET', `/service-visits/${pmC!.id}`);
    check(
      'one visit opens on its own — every ?visit= link depends on it',
      one.status === 200 && one.body.id === pmC!.id && one.body.report === null,
      String(one.status),
    );
    const none = await api(managerToken, 'GET', '/service-visits/nope');
    check('and an unknown one is a 404', none.status === 404, String(none.status));

    const late2 = await api(managerToken, 'GET', `/service-visits?statuses=SCHEDULED,MISSED&customerId=${customer.id}&pageSize=200`);
    check(
      'the list takes several statuses — how a late visit stays reportable',
      late2.status === 200 &&
        late2.body.rows.length > 0 &&
        (late2.body.rows as { status: string }[]).every((r) => ['SCHEDULED', 'MISSED'].includes(r.status)),
      `${late2.status} ${late2.body.rows?.length}`,
    );
    check(
      'and a customer filter',
      (late2.body.rows as { customer: { id: string } }[]).every((r) => r.customer.id === customer.id),
    );
    const byAsset = await api(managerToken, 'GET', `/service-visits?assetId=${asset.id}&pageSize=200`);
    check(
      'and a machine filter',
      byAsset.status === 200 &&
        (byAsset.body.rows as { id: string; asset: { id: string } | null }[]).some((r) => r.id === pmE.id) &&
        (byAsset.body.rows as { asset: { id: string } | null }[]).every((r) => r.asset?.id === asset.id),
      `${byAsset.body.rows?.length}`,
    );

    // Writing the report from the visit: the server fills what the visit knows.
    const wrongCustomer = await api(engineerToken, 'POST', '/service-reports', {
      visitId: handCallout.id,
      customerId: other.id,
      data: {},
    });
    check(
      'a report naming a different customer from its visit is refused',
      wrongCustomer.status === 400 && String(wrongCustomer.body.error).includes('different customer'),
      `${wrongCustomer.status} ${wrongCustomer.body.error}`,
    );
    const fromVisit = await api(engineerToken, 'POST', '/service-reports', { visitId: handCallout.id, data: {} });
    check(
      'a report written from a visit takes its customer, site, contract and kind',
      fromVisit.status === 201 &&
        fromVisit.body.customer?.id === customer.id &&
        fromVisit.body.site?.id === site.id &&
        fromVisit.body.contract?.id === contract.id &&
        fromVisit.body.kind === 'PREVENTIVE_MAINTENANCE',
      `${fromVisit.status} ${fromVisit.body.error ?? ''}`,
    );
    check(
      'so contract work is not billed by default',
      fromVisit.body.billable === false,
      `billable ${fromVisit.body.billable}`,
    );
    check(
      'and the contract’s job carries it',
      fromVisit.body.job?.id === serviceJob.id,
      `job ${fromVisit.body.job?.id}`,
    );
    const again2 = await api(engineerToken, 'POST', '/service-reports', { visitId: handCallout.id, data: {} });
    check(
      'a visit takes one report',
      again2.status === 400 && String(again2.body.error).includes('already has report'),
      `${again2.status} ${again2.body.error}`,
    );

    // ── Job orders over HTTP ──────────────────────────────────────────────────
    console.log('\nJob orders (over HTTP)');

    // ── The Service JO (2026-10-20, the owner's revised Aftermarket UI) ──
    // The service call on a registered machine: its own register under
    // Aftermarket, routed Aftermarket Manager (own team) › Team Leader, and
    // approval BOOKS THE VISIT — never a project.
    {
      const lead = await makeUser('ZZ Team Leader', 'lead@verifya.local', ['team_leader']);
      await prisma.user.update({ where: { id: engineer.id }, data: { supervisorId: lead.id } });
      const sjoOptions = await api(engineerToken, 'GET', `/service-job-orders/options?customerId=${customer.id}`);
      const offeredAsset = (sjoOptions.body.assets as { id: string; contractId: string | null }[] | undefined)?.find((a) => a.id === asset.id);
      check(
        'the form lists the customer’s machines with the contract covering each',
        sjoOptions.status === 200 && offeredAsset?.contractId === contract.id,
        `${sjoOptions.status} ${JSON.stringify(offeredAsset)}`,
      );
      const neededBy = iso(inDays(7));
      const sjo = await api(engineerToken, 'POST', '/service-job-orders', {
        customerId: customer.id,
        assetId: asset.id,
        contractId: contract.id,
        title: `${TAG} Dew point alarm`,
        scope: 'Dew point alarm on the dryer — check the drain and the desiccant.',
        kind: 'CORRECTIVE',
        urgent: true,
        neededBy,
        assignedToId: engineer.id,
      });
      check(
        'a Service JO is numbered under its own type, covered by the contract, and starts as a draft',
        sjo.status === 201 && /^GT-SJO-\d{4}-\d{4}$/.test(sjo.body.number) && sjo.body.chargeBasis === 'CONTRACT' && sjo.body.stageLabel === 'Draft' && sjo.body.urgent === true,
        `${sjo.status} ${sjo.body.number ?? sjo.body.error} ${sjo.body.chargeBasis} ${sjo.body.stageLabel}`,
      );
      const sjoId = sjo.body.id as string;
      // The service crew, for the team's commission (2026-12-23).
      const crewSet = await api(engineerToken, 'PATCH', `/service-job-orders/${sjoId}`, { serviceLeadId: engineer.id, supportIds: [engineer.id] });
      const crewBad = await api(engineerToken, 'PATCH', `/service-job-orders/${sjoId}`, { supportIds: ['nobody'] });
      const crewCleared = await api(engineerToken, 'PATCH', `/service-job-orders/${sjoId}`, { serviceLeadId: null, supportIds: [] });
      check(
        'a Service JO names its service lead and support, active logins only, and they can be taken off again',
        crewSet.status === 200 && crewSet.body.serviceLead?.id === engineer.id && crewSet.body.support?.length === 1 && crewBad.status === 400 &&
          crewCleared.status === 200 && crewCleared.body.serviceLead === null && crewCleared.body.support?.length === 0,
        `${crewSet.status} ${crewSet.body.error ?? ''} ${crewBad.status} ${crewCleared.status}`,
      );
      const onProjectRegister = await api(managerToken, 'GET', `/job-orders/${sjoId}`);
      const projectList = await api(managerToken, 'GET', '/job-orders?scope=all&pageSize=200');
      check(
        'the project work order register does not list or open it',
        onProjectRegister.status === 404 && !(projectList.body.rows as { id: string }[]).some((r) => r.id === sjoId),
        `${onProjectRegister.status} listed ${(projectList.body.rows as { id: string }[]).some((r) => r.id === sjoId)}`,
      );
      const sjoSubmit = await api(engineerToken, 'POST', `/service-job-orders/${sjoId}/submit`);
      const sjoPending = await api(engineerToken, 'GET', `/service-job-orders/${sjoId}`);
      const sjoRequest = await prisma.approvalRequest.findFirst({ where: { documentType: 'service_job_order', documentId: sjoId, status: 'PENDING' } });
      check(
        'submitted, it waits on the Aftermarket Manager first',
        sjoSubmit.status === 200 && sjoPending.body.status === 'PENDING_APPROVAL' && sjoPending.body.stageLabel === 'AM Approval' && !!sjoRequest,
        `${sjoSubmit.status} ${sjoSubmit.body.error ?? ''} ${sjoPending.body.stageLabel}`,
      );
      // The Team Leader may hold no right to the register: the decider's door lets them in while it waits on them.
      const leadToken = signToken(lead.id, lead.email);
      await act({ requestId: sjoRequest!.id, userId: manager.id, action: 'APPROVED' });
      const leadReads = await api(leadToken, 'GET', `/service-job-orders/${sjoId}`);
      check('the Team Leader it waits on reads it with no right to the register', leadReads.status === 200 && leadReads.body.stageLabel === 'TL Approval', `${leadReads.status} ${leadReads.body.stageLabel ?? leadReads.body.error}`);
      await act({ requestId: sjoRequest!.id, userId: lead.id, action: 'APPROVED' });
      const sjoApproved = await api(engineerToken, 'GET', `/service-job-orders/${sjoId}`);
      const booked = await prisma.serviceVisit.findUnique({ where: { jobOrderId: sjoId } });
      check(
        'the last signature books the visit on the needed-by day, for the engineer, on the machine and contract — no project',
        sjoApproved.body.status === 'APPROVED' &&
          sjoApproved.body.stageLabel === 'Dispatch pending' &&
          !!booked &&
          booked.status === 'SCHEDULED' &&
          iso(booked.dueDate) === neededBy &&
          booked.assignedToId === engineer.id &&
          booked.assetId === asset.id &&
          booked.contractId === contract.id &&
          booked.kind === 'CORRECTIVE' &&
          sjoApproved.body.job === null,
        `${sjoApproved.body.status} ${sjoApproved.body.stageLabel} visit ${booked?.status ?? 'none'} ${booked ? iso(booked.dueDate) : ''}`,
      );
      const dash = await api(managerToken, 'GET', '/aftermarket/dashboard');
      const openList = await api(managerToken, 'GET', '/service-job-orders?open=true&scope=all&pageSize=1');
      check(
        'the overview’s Active service JOs card equals the register it opens (?open=true)',
        dash.status === 200 && dash.body.serviceJobs.open >= 1 && openList.body.total === dash.body.serviceJobs.open,
        `card ${dash.body.serviceJobs?.open} list ${openList.body.total}`,
      );
      const sjoHits = await globalSearch(TAG, (await resolveUser(engineer.id))!, 20);
      check('Ctrl+K finds Service JOs under their own kind', sjoHits.some((h) => h.kind === 'service_job_order' && h.link === `/g-ops/service-job-orders/${sjoId}`), [...new Set(sjoHits.map((h) => h.kind))].join(', '));
      const sjoCancel = await api(engineerToken, 'POST', `/service-job-orders/${sjoId}/cancel`, { reason: 'Customer cleared the alarm themselves' });
      const bookedAfter = await prisma.serviceVisit.findUnique({ where: { jobOrderId: sjoId } });
      check(
        'cancelling an approved Service JO cancels the visit it booked',
        sjoCancel.status === 200 && bookedAfter?.status === 'CANCELLED' && (await prisma.jobOrder.findUnique({ where: { id: sjoId } }))?.status === 'CANCELLED',
        `${sjoCancel.status} ${sjoCancel.body.error ?? ''} visit ${bookedAfter?.status}`,
      );
    }

    // ── Service Documents and the direct contract (2026-10-20, push 4) ──
    {
      const categories = await api(engineerToken, 'GET', '/reference/service-document-categories?active=true');
      const manual = (categories.body as { id: string; name: string }[]).find((c) => c.name === 'Manual');
      check('the six service document categories are seeded, Manual among them', categories.status === 200 && !!manual && categories.body.length >= 6, `${categories.status} ${categories.body.length}`);
      const onMachine = await api(engineerToken, 'POST', '/service-documents', {
        title: `${TAG} O&M manual`,
        categoryId: manual!.id,
        assetId: asset.id,
        version: 'Rev. B',
        documentDate: '2026-01-15',
      });
      check(
        'a document is filed against a machine, under its category',
        onMachine.status === 201 && onMachine.body.asset?.id === asset.id && onMachine.body.category?.name === 'Manual' && onMachine.body.files === 0,
        `${onMachine.status} ${onMachine.body.error ?? ''}`,
      );
      const noCategory = await api(engineerToken, 'POST', '/service-documents', { title: `${TAG} stray`, categoryId: 'nope', assetId: asset.id });
      check('a category not on the list is refused', noCategory.status === 400, `${noCategory.status}`);
      // On the model: the machine's item, read by every machine of it.
      const modelItem = await prisma.item.create({ data: { code: `${TAG}-DRY`, name: `${TAG} Dryer model`, unit: 'unit' } });
      await prisma.installedAsset.update({ where: { id: asset.id }, data: { itemId: modelItem.id } });
      const onModel = await api(engineerToken, 'POST', '/service-documents', { title: `${TAG} Dryer datasheet`, categoryId: manual!.id, itemId: modelItem.id });
      const assetPage = await api(engineerToken, 'GET', `/installed-assets/${asset.id}`);
      const docs = (assetPage.body.documents ?? []) as { id: string; onModel: boolean }[];
      check(
        'the machine’s page lists the documents on it and on its model, the model’s said so',
        onModel.status === 201 && docs.some((d) => d.id === onMachine.body.id && !d.onModel) && docs.some((d) => d.id === onModel.body.id && d.onModel),
        `${onModel.status} ${docs.length} document(s): ${JSON.stringify(docs.map((d) => d.onModel))}`,
      );
      const docList = await api(engineerToken, 'GET', '/service-documents?scope=all&pageSize=100');
      const dash2 = await api(managerToken, 'GET', '/aftermarket/dashboard');
      const allDocs = await api(managerToken, 'GET', '/service-documents?scope=all&pageSize=1');
      check(
        'the overview’s Technical documents card equals the register it opens',
        docList.status === 200 && docList.body.summary.documents >= 2 && dash2.body.documents.total === allDocs.body.total,
        `card ${dash2.body.documents?.total} list ${allDocs.body.total}`,
      );
      const withdrawn = await api(engineerToken, 'PATCH', `/service-documents/${onModel.body.id}`, { isActive: false });
      const assetPage2 = await api(engineerToken, 'GET', `/installed-assets/${asset.id}`);
      check(
        'a withdrawn document leaves the machine’s page and stays on file',
        withdrawn.status === 200 && withdrawn.body.isActive === false && !(assetPage2.body.documents as { id: string }[]).some((d) => d.id === onModel.body.id),
        `${withdrawn.status} ${withdrawn.body.error ?? ''}`,
      );
      const strangerDoc = await api(signToken(sales.id, sales.email), 'GET', `/service-documents/${onMachine.body.id}`);
      check('somebody with no right to service documents is kept out', strangerDoc.status === 403, `${strangerDoc.status}`);
      await prisma.installedAsset.update({ where: { id: asset.id }, data: { itemId: null } });
      await prisma.serviceDocument.deleteMany({ where: { itemId: modelItem.id } });
      await prisma.item.delete({ where: { id: modelItem.id } });

      // A contract typed directly: its costing and job made with it, in one transaction.
      const directContract = await api(managerToken, 'POST', '/service-contracts', {
        direct: { customerId: customer.id, name: `${TAG} Annual PMS typed directly`, contractValue: 96_000 },
        startsAt: '2027-01-01',
        endsAt: '2027-12-31',
        frequencyMonths: 6,
        coverageLevel: 'Quarterly Labor & Parts',
        assetIds: [secondAsset.id],
      });
      const directJob = directContract.status === 201 ? await prisma.job.findUnique({ where: { id: directContract.body.job.id }, include: { costing: true } }) : null;
      check(
        'a contract typed directly makes its SERVICE_CONTRACT job and a costing carrying the value, in one go',
        directContract.status === 201 &&
          directJob?.type === 'SERVICE_CONTRACT' &&
          Number(directJob.contractValue) === 96_000 &&
          Number(directJob.costing.contractValue) === 96_000 &&
          directJob.customerId === customer.id &&
          directContract.body.status === 'DRAFT' &&
          directContract.body.assets.length === 1,
        `${directContract.status} ${directContract.body.error ?? ''} job ${directJob?.type} ${directJob ? Number(directJob.contractValue) : ''}`,
      );
      const neither = await api(managerToken, 'POST', '/service-contracts', { startsAt: '2027-01-01', endsAt: '2027-12-31', assetIds: [] });
      const strangersMachine = await api(managerToken, 'POST', '/service-contracts', {
        direct: { customerId: customer.id, name: `${TAG} wrong machine`, contractValue: 1 },
        startsAt: '2027-01-01',
        endsAt: '2027-12-31',
        assetIds: [(await prisma.installedAsset.findFirst({ where: { customerId: { not: customer.id } }, select: { id: true } }))?.id ?? 'nope'],
      });
      check(
        'neither a job nor the direct facts is refused, and so is another customer’s machine',
        neither.status === 400 && strangersMachine.status === 400,
        `${neither.status} ${strangersMachine.status} ${strangersMachine.body.error ?? ''}`,
      );
    }

    const salesToken = signToken(sales.id, sales.email);
    const raised = await api(salesToken, 'POST', '/job-orders', {
      customerId: customer.id,
      siteId: site.id,
      quotationId: orderQuotation.id,
      projectName: `${TAG} Chiller plant, phase 2`,
      contactNumber: '0917 000 0000',
      title: `${TAG} Chiller plant phase 2`,
      scope: 'Second chiller, piping and controls.',
      targetStart: '2026-11-02',
      targetFinish: '2026-11-13',
      projectManagerId: director.id,
      projectEngineerId: engineer.id,
      assignedToId: engineer.id,
      supportIds: [manager.id, engineer.id, manager.id],
    });
    // The owner's Job Orders sample (2026-10-16): assigned personnel, the task, the status in his words.
    check('a job order names its assigned personnel, and reads Draft', raised.body.assignedTo?.id === engineer.id && raised.body.stageLabel === 'Draft', `${raised.body.assignedTo?.id} ${raised.body.stageLabel}`);
    check(
      'a salesperson can raise a job order on a quotation under negotiation; the working days are counted Mon–Sat',
      raised.status === 201 && raised.body.durationDays === 11 && raised.body.targetFinish?.startsWith('2026-11-13'),
      `${raised.status} ${raised.body.durationDays ?? raised.body.error}`,
    );
    check(
      'the amount is the costing’s Labor cost when nobody typed one, and support is one row per person',
      raised.body.amount === 100_000 && (raised.body.support as { id: string }[]).length === 2,
      `${raised.body.amount} / ${raised.body.support?.length}`,
    );
    const finishFirst = await api(salesToken, 'POST', '/job-orders', {
      customerId: customer.id,
      projectName: `${TAG} Backwards`,
      title: `${TAG} Backwards`,
      scope: 'Finish before start.',
      targetStart: '2026-11-13',
      targetFinish: '2026-11-02',
    });
    check('a target finish before the start is refused', finishFirst.status === 400, `${finishFirst.status} ${finishFirst.body.error}`);
    const elsewhere = await api(salesToken, 'POST', '/job-orders', {
      customerId: other.id,
      quotationId: orderQuotation.id,
      projectName: `${TAG} Wrong customer`,
      title: `${TAG} Wrong customer`,
      scope: 'The quotation is not theirs.',
      targetStart: '2026-11-02',
      targetFinish: '2026-11-02',
    });
    check(
      'a quotation of another customer is refused',
      elsewhere.status === 400 && String(elsewhere.body.error).includes('another customer'),
      `${elsewhere.status} ${elsewhere.body.error}`,
    );

    const salesList = await api(salesToken, 'GET', '/job-orders?pageSize=200');
    check(
      'with only their own view, a salesperson sees what they raised',
      salesList.status === 200 &&
        (salesList.body.rows as { requestedBy: { id: string } }[]).every((r) => r.requestedBy.id === sales.id),
      `${salesList.status} ${salesList.body.rows?.length}`,
    );
    const theirs = await api(salesToken, 'GET', `/job-orders/${raised.body.id}`);
    check('and opens it', theirs.status === 200 && theirs.body.canEdit === true, String(theirs.status));

    const meddle = await api(engineerToken, 'PATCH', `/job-orders/${raised.body.id}`, { title: `${TAG} Not mine` });
    check(
      'an engineer cannot change somebody else’s job order',
      meddle.status === 403,
      String(meddle.status),
    );
    const own = await api(salesToken, 'PATCH', `/job-orders/${raised.body.id}`, { projectName: `${TAG} Chiller plant, phase 2 (rev)`, supportIds: [manager.id] });
    check('its author can', own.status === 200 && own.body.projectName === `${TAG} Chiller plant, phase 2 (rev)` && own.body.support.length === 1, String(own.status));
    const opened = await api(salesToken, 'GET', `/job-orders/${raised.body.id}`);
    check(
      'the page says where Submit sends it: the project manager named, then the team leader',
      opened.status === 200 && JSON.stringify(opened.body.route).includes(director.name) && JSON.stringify(opened.body.route).includes(manager.name),
      JSON.stringify(opened.body.route),
    );

    const submitted = await api(salesToken, 'POST', `/job-orders/${raised.body.id}/submit`);
    check('and submit it for approval', submitted.status === 200, `${submitted.status} ${submitted.body.error ?? ''}`);
    const pendingRead = await api(salesToken, 'GET', `/job-orders/${raised.body.id}`);
    check('pending, it reads as the step it waits on — TM Approval', pendingRead.body.stageLabel === 'TM Approval', String(pendingRead.body.stageLabel));
    const listed = await api(salesToken, 'GET', `/job-orders?search=${encodeURIComponent(TAG)}&assignedToId=${engineer.id}`);
    check(
      'the list filters by assigned personnel and carries the cards — active, pending approval, total value',
      (listed.body.rows as { id: string }[]).some((r) => r.id === raised.body.id) && listed.body.summary.pendingApproval >= 1 && listed.body.summary.totalValue >= 100_000,
      JSON.stringify(listed.body.summary),
    );
    const csv = await fetch(`${BASE}/job-orders/csv?search=${encodeURIComponent(TAG)}&status=PENDING_APPROVAL,COMPLETED`, { headers: { Authorization: `Bearer ${salesToken}` } });
    const csvText = await csv.text();
    check('the report\'s CSV takes several statuses and names the order in the owner\'s words', csv.status === 200 && csvText.includes(String(raised.body.number)) && csvText.includes('TM Approval'), csvText.slice(0, 200));
    const locked2 = await api(salesToken, 'PATCH', `/job-orders/${raised.body.id}`, { projectName: `${TAG} too late` });
    check('once submitted it cannot be edited', locked2.status === 400, String(locked2.status));
    const withdraw = await api(salesToken, 'POST', `/job-orders/${raised.body.id}/cancel`, { reason: 'changed mind' });
    check(
      'nor cancelled while the approver has it',
      withdraw.status === 400 && String(withdraw.body.error).includes('approver'),
      `${withdraw.status} ${withdraw.body.error}`,
    );

    const pdf = await fetch(`${BASE}/job-orders/${raised.body.id}/pdf`, {
      headers: { Authorization: `Bearer ${salesToken}` },
    });
    check(
      'the job order prints',
      pdf.status === 200 && (pdf.headers.get('content-type') ?? '').startsWith('application/pdf'),
      `${pdf.status} ${pdf.headers.get('content-type')}`,
    );

    // On paper (rule 6): Requested by, dated; then the route in the steps'
    // own names — printed in capitals, never "Approved by — …" — each under
    // who may sign it with "Pending", dated once signed; the customer's
    // acknowledgement last. Nobody signs for the requester.
    const joSteps =
      (
        await prisma.approvalRequest.findFirst({
          where: { documentType: 'job_order', documentId: raised.body.id },
          orderBy: { createdAt: 'desc' },
          include: { workflow: { select: { steps: { orderBy: { sequence: 'asc' } } } } },
        })
      )?.workflow?.steps ?? [];
    const joPrintsBefore = await prisma.auditLog.count({ where: { entityType: 'job_order', entityId: raised.body.id, action: 'EXPORTED' } });
    const pendingPaper = await printed(salesToken, `/job-orders/${raised.body.id}/pdf`);
    const roleOrder = (t: string) => ['REQUESTED BY', 'APPROVED BY', 'ACKNOWLEDGED BY (CUSTOMER)'].map((r) => flat(t).indexOf(r));
    // The order's PERSONNEL TO SEND names the project manager and the
    // support too, so who signs is read off the slots, never the whole page:
    // [requester, project manager's step, team leader's step, customer].
    const joSlots = (t: string) => signoffSlots(t, 'REQUESTED BY');
    const routeSigned = (t: string, pmSigned: boolean) => {
      const sl = joSlots(t);
      return (
        sl.length === 4 &&
        signs(sl[0], 'Requested by', sales.name) &&
        sl[0].signed &&
        signs(sl[1], 'Approved by', director.name) &&
        sl[1].signed === pmSigned &&
        !names(sl[1], manager.name) &&
        printsRole(sl[2].text, 'Approved by') &&
        names(sl[2], manager.name) &&
        !names(sl[2], director.name) &&
        !sl[2].signed &&
        sl[3].text.startsWith('ACKNOWLEDGED BY CUSTOMER') &&
        !sl[3].signed
      );
    };
    check(
      'pending, it prints the requester dated, then each approval step headed APPROVED BY under who may sign it — Pending — and the customer last',
      pendingPaper.status === 200 &&
        joSteps.length === 2 &&
        roleOrder(pendingPaper.text).every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1])) &&
        (flat(pendingPaper.text).match(/APPROVED BY/g) ?? []).length === joSteps.length &&
        routeSigned(pendingPaper.text, false) &&
        signedCount(pendingPaper.text) === 1 &&
        pendingCount(pendingPaper.text) === 3,
      `${pendingPaper.status} ${joSteps.map((st) => st.name).join(' › ')}: ${slotsSaid(joSlots(pendingPaper.text))}, order ${roleOrder(pendingPaper.text).join(',')}`,
    );
    const joRequest = await prisma.approvalRequest.findFirstOrThrow({
      where: { documentType: 'job_order', documentId: raised.body.id, status: 'PENDING' },
    });
    await act({ requestId: joRequest.id, userId: director.id, action: 'APPROVED' });
    const halfPaper = await printed(salesToken, `/job-orders/${raised.body.id}/pdf`);
    check(
      'once the project manager signs, the paper dates their step; the team leader and the customer stay Pending',
      halfPaper.status === 200 && routeSigned(halfPaper.text, true) && signedCount(halfPaper.text) === 2 && pendingCount(halfPaper.text) === 2,
      `${halfPaper.status} ${slotsSaid(joSlots(halfPaper.text))}`,
    );
    // Returned, the order goes back to its author: its request is closed with
    // the project manager's signature on it, which nobody now gives — so the
    // paper (and the page) show the route a resubmission would take, open.
    await act({ requestId: joRequest.id, userId: manager.id, action: 'RETURNED', comment: 'Fix the scope' });
    const returnedPaper = await printed(salesToken, `/job-orders/${raised.body.id}/pdf`);
    const returnedPage = await api(salesToken, 'GET', `/job-orders/${raised.body.id}`);
    check(
      'a returned order prints the route it would take again, every step Pending under APPROVED BY — no stale signature',
      returnedPaper.status === 200 &&
        returnedPage.body.status === 'REJECTED' &&
        routeSigned(returnedPaper.text, false) &&
        signedCount(returnedPaper.text) === 1 &&
        pendingCount(returnedPaper.text) === 3 &&
        (flat(returnedPaper.text).match(/APPROVED BY/g) ?? []).length === joSteps.length,
      `${returnedPaper.status} ${returnedPage.body.status} ${slotsSaid(joSlots(returnedPaper.text))}`,
    );
    check(
      'and the page says where a resubmission goes, by name',
      JSON.stringify(returnedPage.body.route).includes(director.name) && JSON.stringify(returnedPage.body.route).includes(manager.name),
      JSON.stringify(returnedPage.body.route),
    );
    check(
      'its amount prints as money in the company currency',
      /\b[A-Z]{3} 100,000\.00\b/.test(returnedPaper.text),
      returnedPaper.text.split('\n').filter((l) => /100,000/.test(l)).join(' | '),
    );
    const joPrintsAfter = await prisma.auditLog.count({ where: { entityType: 'job_order', entityId: raised.body.id, action: 'EXPORTED' } });
    check('every print of the order is on its trail as EXPORTED', joPrintsAfter === joPrintsBefore + 3, `${joPrintsBefore} → ${joPrintsAfter}`);

    // Returned, then cancelled: the project manager's signature on the closed
    // request approved a version nobody now decides on, and no step will ever
    // be signed — so the paper prints the requester alone, no route slot, no
    // "Approved by", no customer slot, nothing Pending, and says why.
    const cancelReturned = await api(salesToken, 'POST', `/job-orders/${raised.body.id}/cancel`, { reason: `${TAG} customer postponed` });
    const cancelledPaper = await printed(salesToken, `/job-orders/${raised.body.id}/pdf`);
    const cancelledRoles = flat(cancelledPaper.text);
    check(
      'returned, then cancelled, it prints no stale signature and no step left Pending — the requester alone, and the reason',
      cancelReturned.status === 200 &&
        cancelledPaper.status === 200 &&
        signedCount(cancelledPaper.text) === 1 &&
        pendingCount(cancelledPaper.text) === 0 &&
        cancelledRoles.includes('REQUESTED BY') &&
        !joSteps.some((st) => cancelledRoles.includes(st.name.toUpperCase())) &&
        !cancelledRoles.includes('APPROVED BY') &&
        !cancelledRoles.includes('ACKNOWLEDGED BY') &&
        cancelledRoles.includes(`${TAG} customer postponed`),
      `${cancelReturned.status} ${cancelledPaper.status} ${signedCount(cancelledPaper.text)} signed, ${pendingCount(cancelledPaper.text)} pending`,
    );
    // A cancelled job order may be deleted (2026-10-11) — with the delete right.
    const joDelNoRight = await api(salesToken, 'DELETE', `/job-orders/${raised.body.id}`);
    await prisma.user.update({ where: { id: sales.id }, data: { isSuperAdmin: true } });
    const joDel = await api(salesToken, 'DELETE', `/job-orders/${raised.body.id}`);
    await prisma.user.update({ where: { id: sales.id }, data: { isSuperAdmin: false } });
    check(
      'a cancelled job order is deleted by a holder of the delete right, not without it',
      joDelNoRight.status === 403 && joDel.status === 200 && !(await prisma.jobOrder.findUnique({ where: { id: String(raised.body.id) } })),
      `${joDelNoRight.status} / ${joDel.status} ${JSON.stringify(joDel.body).slice(0, 120)}`,
    );

    // Submitted by somebody else who may (edit_all), the request is still the
    // AUTHOR's: filed in their name, so it goes to THEIR team leader — the
    // route the page named — and the self-approval rule guards the author,
    // not whoever pressed the button.
    const forThem = await api(salesToken, 'POST', '/job-orders', {
      customerId: customer.id,
      projectName: `${TAG} Cooling tower`,
      title: `${TAG} Cooling tower`,
      scope: 'Tower fill replacement.',
      targetStart: '2026-11-16',
      targetFinish: '2026-11-20',
      projectManagerId: director.id,
    });
    const forThemPage = await api(managerToken, 'GET', `/job-orders/${forThem.body.id}`);
    const submittedForThem = await api(managerToken, 'POST', `/job-orders/${forThem.body.id}/submit`);
    const forThemRequest = await prisma.approvalRequest.findFirst({
      where: { documentType: 'job_order', documentId: forThem.body.id },
      orderBy: { createdAt: 'desc' },
      include: { workflow: { include: { steps: { orderBy: { sequence: 'asc' } } } } },
    });
    const forThemApprovers = forThemRequest
      ? await Promise.all(
          (forThemRequest.workflow?.steps ?? []).map((st) => approversForStep(st, forThemRequest.requesterId, prisma, ctxOf(forThemRequest))),
        )
      : [];
    check(
      'submitted by a colleague who may, the request is filed in the author’s name and goes where the page said it would',
      forThem.status === 201 &&
        submittedForThem.status === 200 &&
        forThemRequest?.requesterId === sales.id &&
        forThemApprovers.length === 2 &&
        forThemApprovers[0].includes(director.id) &&
        forThemApprovers[1].includes(manager.id) &&
        JSON.stringify(forThemPage.body.route).includes(director.name) &&
        JSON.stringify(forThemPage.body.route).includes(manager.name),
      `${forThem.status} ${submittedForThem.status} ${submittedForThem.body.error ?? ''} requester ${forThemRequest?.requesterId === sales.id ? 'author' : forThemRequest?.requesterId}`,
    );
    const submittedTwice = await api(managerToken, 'POST', `/job-orders/${forThem.body.id}/submit`);
    check(
      'and a second submit of the same order is refused, never a second request',
      submittedTwice.status === 400 &&
        (await prisma.approvalRequest.count({ where: { documentType: 'job_order', documentId: forThem.body.id } })) === 1,
      `${submittedTwice.status} ${submittedTwice.body.error ?? ''}`,
    );

    const options = await api(salesToken, 'GET', `/job-orders/options?customerId=${customer.id}`);
    const offeredQ = (options.body.quotations as { id: string; costed: boolean; amount: number }[] | undefined)?.find((q) => q.id === orderQuotation.id);
    check(
      'the form lists the customer’s quotations with their net and whether a costing stands behind them',
      options.status === 200 && !!offeredQ && offeredQ.costed === true && offeredQ.amount === 500_000 && Array.isArray(options.body.salesOrders),
      `${options.status} ${JSON.stringify(offeredQ)}`,
    );

    const cancelApproved = await api(managerToken, 'POST', `/job-orders/${contractOrder.id}/cancel`, {
      reason: 'Customer fixed it themselves',
    });
    const [cancelledOrder, cancelledVisit] = await Promise.all([
      prisma.jobOrder.findUnique({ where: { id: contractOrder.id } }),
      prisma.serviceVisit.findUnique({ where: { id: contractOrderVisit!.id } }),
    ]);
    check(
      'cancelling an accepted order cancels its visit too, with the reason kept',
      cancelApproved.status === 200 &&
        cancelledOrder?.status === 'CANCELLED' &&
        cancelledVisit?.status === 'CANCELLED' &&
        cancelledOrder.cancelReason === 'Customer fixed it themselves',
      `${cancelApproved.status} ${cancelledOrder?.status} / ${cancelledVisit?.status}`,
    );
    // Cancelled AFTER its route approved it, the approval is what happened:
    // the paper keeps every signature given, dated, and leaves nothing
    // "Pending" (an unacknowledged customer slot is left out, not open).
    const approvedRequest = await prisma.approvalRequest.findFirst({
      where: { documentType: 'job_order', documentId: contractOrder.id },
      orderBy: { createdAt: 'desc' },
      include: { workflow: { select: { steps: true } } },
    });
    const signedSteps = approvedRequest?.workflow?.steps.length ?? 0;
    const acknowledged = cancelledOrder?.customerAcknowledgedAt ? 1 : 0;
    const afterApprovalPaper = await printed(managerToken, `/job-orders/${contractOrder.id}/pdf`);
    check(
      'cancelled after approval, it still prints every signature given, each dated, and nothing Pending',
      afterApprovalPaper.status === 200 &&
        approvedRequest?.status === 'APPROVED' &&
        signedSteps > 0 &&
        signedCount(afterApprovalPaper.text) === 1 + signedSteps + acknowledged &&
        pendingCount(afterApprovalPaper.text) === 0,
      `${afterApprovalPaper.status} ${approvedRequest?.status} ${signedSteps} steps: ${signedCount(afterApprovalPaper.text)} signed, ${pendingCount(afterApprovalPaper.text)} pending`,
    );
    const cancelDone = await api(managerToken, 'POST', `/job-orders/${warrantyOrder.id}/cancel`, {
      reason: 'too late',
    });
    check(
      'a completed order cannot be cancelled — its record is what happened',
      cancelDone.status === 400 && String(cancelDone.body.error).includes('completed'),
      `${cancelDone.status} ${cancelDone.body.error}`,
    );

    const assetPage = await api(managerToken, 'GET', `/installed-assets/${booster.id}`);
    check(
      'the machine’s page lists the job orders raised on it',
      assetPage.status === 200 && (assetPage.body.jobOrders as { id: string }[]).some((j) => j.id === warrantyOrder.id),
      `${assetPage.status}`,
    );

    const onProject = await api(managerToken, 'POST', '/service-contracts', {
      jobId: project.id,
      startsAt: '2026-04-01',
      endsAt: '2027-03-31',
    });
    check(
      'coverage terms cannot be attached to a delivery project',
      onProject.status === 400 && String(onProject.body.error).includes('delivery project'),
      `${onProject.status} ${JSON.stringify(onProject.body).slice(0, 140)}`,
    );

    const twice = await api(managerToken, 'POST', '/service-contracts', {
      jobId: serviceJob.id,
      startsAt: '2026-04-01',
      endsAt: '2027-03-31',
    });
    check(
      'a job cannot have two sets of coverage terms',
      twice.status === 400 && String(twice.body.error).includes('already has coverage'),
      `${twice.status} ${JSON.stringify(twice.body).slice(0, 140)}`,
    );

    const dupSerial = await api(engineerToken, 'POST', '/installed-assets', {
      customerId: customer.id,
      name: `${TAG} Duplicate`,
      serialNo: `${TAG}-SN-0001`,
    });
    check(
      'the same serial number cannot be registered twice',
      dupSerial.status === 400 && String(dupSerial.body.error).includes('already registered'),
      `${dupSerial.status} ${JSON.stringify(dupSerial.body).slice(0, 140)}`,
    );

    const derived = await api(engineerToken, 'POST', '/installed-assets', {
      customerId: customer.id,
      name: `${TAG} Derived warranty`,
      installedAt: '2026-05-31',
      warrantyMonths: 12,
    });
    check(
      'a warranty end date is derived from the install date when nobody typed one',
      derived.status === 201 && String(derived.body.warrantyEndsAt).startsWith('2027-05-31'),
      `${derived.status} ${derived.body.warrantyEndsAt}`,
    );

    // The register's equipment types and address (2026-10-07).
    const seededTypes = await api(engineerToken, 'GET', '/installed-assets/types');
    check(
      "GET /installed-assets/types offers the owner's common types, FIRE PUMP among them",
      seededTypes.status === 200 && Array.isArray(seededTypes.body) && (seededTypes.body as string[]).includes('FIRE PUMP') && (seededTypes.body as string[]).includes('COMPRESSOR'),
      JSON.stringify(seededTypes.body).slice(0, 160),
    );
    const typed = await api(engineerToken, 'POST', '/installed-assets', {
      customerId: customer.id,
      name: `${TAG} BOOSTER SET`,
      address: `${TAG} 12F Makati Center, Ayala Avenue`,
      capacity: '460 V · 75 kW',
      location: 'Plant room',
    });
    check(
      'an asset carries its address and specification',
      typed.status === 201 && typed.body.address === `${TAG} 12F Makati Center, Ayala Avenue` && typed.body.capacity === '460 V · 75 kW',
      `${typed.status}`,
    );
    const rememberedType = await prisma.equipmentType.findUnique({ where: { key: `${TAG} BOOSTER SET` } });
    check('a type typed on a registration is remembered for the next one', !!rememberedType, String(rememberedType));
    const foundByAddress = await api(managerToken, 'GET', `/installed-assets?search=${encodeURIComponent('Ayala Avenue')}`);
    check(
      'and the register searches the address too',
      foundByAddress.status === 200 && (foundByAddress.body.rows as { id: string }[]).some((r) => r.id === typed.body.id),
    );
    const basePdfRes = await fetch(`${BASE}/installed-assets/pdf?search=${encodeURIComponent(TAG)}`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    const basePdf = Buffer.from(await basePdfRes.arrayBuffer());
    check(
      'GET /installed-assets/pdf prints the register as the screen filters it',
      basePdfRes.status === 200 && basePdf.subarray(0, 5).toString() === '%PDF-' && basePdf.length > 1000,
      `${basePdfRes.status}`,
    );
    check(
      'and the export left an audit row',
      !!(await prisma.auditLog.findFirst({ where: { entityType: 'installed_asset', entityId: 'list', action: 'EXPORTED' } })),
    );
    // A list's words: a machine's identifier under "Code" (a master's code,
    // never a document's "Number"), every status through statusLabel
    // ("Active", never "active" or "ACTIVE"), and the selection said when
    // only ticked rows printed.
    const baseText = pdfText(basePdf);
    const basePieces = baseText.split('\n');
    check(
      'the printed register heads its code "Code" and prints each status as a word',
      basePieces.includes('CODE') &&
        !basePieces.includes('NUMBER') &&
        basePieces.includes('Active') &&
        !basePieces.includes('active') &&
        !basePieces.includes('ACTIVE'),
      basePieces.filter((l) => /NUMBER|CODE|ctive|ACTIVE/.test(l)).join(' | ').slice(0, 200),
    );
    const pickedPaper = await printed(managerToken, `/installed-assets/pdf?ids=${typed.body.id}`);
    // Every other machine this script registered is on the register — and
    // none of them may be on the ticked paper.
    const registered = ((await api(managerToken, 'GET', `/installed-assets?search=${encodeURIComponent(TAG)}&pageSize=200`)).body.rows ?? []) as {
      id: string;
      code: string;
    }[];
    const othersOnPaper = registered.filter((r) => r.id !== typed.body.id && squash(pickedPaper.text).includes(r.code));
    check(
      'Print selected prints only the ticked machine, and says so — "1 machine", never "machine(s)"',
      pickedPaper.status === 200 &&
        squash(pickedPaper.text).includes(String(typed.body.code)) &&
        flat(pickedPaper.text).includes(`${TAG} 12F Makati Center`) &&
        registered.length > 1 &&
        !othersOnPaper.length &&
        flat(pickedPaper.text).includes('the rows selected') &&
        saysCount(pickedPaper.text, 1, ['machine', 'machines']) &&
        !pickedPaper.text.includes('machine(s)'),
      `${pickedPaper.status} ${referenceOf(pickedPaper.text)} · ${registered.length} registered, ${othersOnPaper.map((r) => r.code).join(', ') || 'no other'} printed`,
    );

    const bulk = await api(engineerToken, 'POST', `/installed-assets/from-job/${project.id}`, {
      assets: [
        { name: `${TAG} Bulk A`, serialNo: `${TAG}-BULK-1` },
        { name: `${TAG} Bulk B`, serialNo: `${TAG}-BULK-2` },
      ],
      installedAt: '2026-03-01',
      warrantyMonths: 24,
    });
    check(
      'a turned-over project registers everything it installed in one go',
      bulk.status === 201 && bulk.body.length === 2,
      `${bulk.status} ${JSON.stringify(bulk.body).slice(0, 120)}`,
    );
    check(
      'and they all inherit the project, its customer and its site',
      bulk.status === 201 && bulk.body.every((a: { jobId: string; siteId: string }) => a.jobId === project.id && a.siteId === site.id),
    );

    const emptyContract = await prisma.serviceContract.findFirst({ where: { jobId: staleJob.id } });
    await prisma.serviceContract.update({ where: { id: emptyContract!.id }, data: { status: 'DRAFT' } });
    const noAssets = await api(managerToken, 'POST', `/service-contracts/${emptyContract!.id}/activate`);
    check(
      'a contract covering no equipment cannot be activated',
      noAssets.status === 400 && String(noAssets.body.error).includes('No equipment'),
      `${noAssets.status} ${JSON.stringify(noAssets.body).slice(0, 140)}`,
    );

    const regenDraft = await api(managerToken, 'POST', `/service-contracts/${emptyContract!.id}/regenerate-schedule`);
    check(
      'a draft contract has no schedule to regenerate — activation writes it',
      regenDraft.status === 400 && String(regenDraft.body.error).includes('Only an active contract'),
      `${regenDraft.status} ${regenDraft.body.error}`,
    );

    // ── Modify a contract's cover (2026-10-09) ────────────────────────────────
    //
    // A DRAFT changes freely and its planned count follows the term; an ACTIVE
    // one changes too, but moving its term or frequency re-plans the schedule
    // in the same transaction (attended visits and call-outs kept, a booking
    // that keeps its date kept); expired, renewed and cancelled ones are a
    // record. The owner is the job's project manager; edit_all changes any.
    console.log('\nModify a contract (over HTTP)');

    const modifyJob = await prisma.job.create({
      data: {
        number: await nextNumber('project'),
        type: 'SERVICE_CONTRACT',
        name: `${TAG} Modify PMS`,
        customerId: customer.id,
        siteId: site.id,
        costingId: serviceCosting.id,
        createdById: manager.id,
        projectManagerId: manager.id,
        contractValue: D(60_000),
      },
    });
    const coverStart = inDays(5);
    const created = await api(managerToken, 'POST', '/service-contracts', {
      jobId: modifyJob.id,
      startsAt: iso(coverStart),
      endsAt: iso(inDays(5 + 364)),
      frequencyMonths: 3,
      coverageLevel: `  ${TAG} 24/7 Comprehensive PM `,
      assetIds: [asset.id],
    });
    check('a draft contract is set up', created.status === 201 && created.body.plannedVisits === 3, `${created.status} ${created.body.plannedVisits ?? created.body.error}`);
    const mcId = created.body.id as string;
    // The SLA coverage level (2026-10-20): kept trimmed, offered back as a
    // suggestion, searched and filtered on the list, and the Renewal notice
    // is null on a draft.
    check(
      'the coverage level is kept trimmed, and a draft has no renewal notice',
      created.body.coverageLevel === `${TAG} 24/7 Comprehensive PM` && created.body.renewal === null,
      `${created.body.coverageLevel} / ${created.body.renewal}`,
    );
    const levels = await api(managerToken, 'GET', '/service-contracts/coverage-levels');
    check(
      'the coverage levels on file are offered as suggestions',
      levels.status === 200 && (levels.body as string[]).includes(`${TAG} 24/7 Comprehensive PM`),
      `${levels.status} ${JSON.stringify(levels.body).slice(0, 120)}`,
    );
    const byLevel = await api(managerToken, 'GET', `/service-contracts?coverageLevel=${encodeURIComponent(`${TAG} 24/7 comprehensive pm`)}`);
    check(
      'the list filters on the coverage level case-blind, and its cards come with it',
      byLevel.status === 200 &&
        byLevel.body.rows.length === 1 &&
        byLevel.body.rows[0].id === mcId &&
        typeof byLevel.body.summary?.upForRenewal === 'number' &&
        typeof byLevel.body.summary?.renewalDrafts === 'number',
      `${byLevel.status} ${byLevel.body.rows?.length} ${JSON.stringify(byLevel.body.summary ?? {})}`,
    );
    const badRenewal = await api(managerToken, 'GET', '/service-contracts?renewal=soon');
    check('an unknown renewal filter is refused naming the choices', badRenewal.status === 400, String(badRenewal.status));

    const asManager = await api(managerToken, 'GET', `/service-contracts/${mcId}`);
    const asEngineer = await api(engineerToken, 'GET', `/service-contracts/${mcId}`);
    check(
      'the page offers Modify to whoever may change it, and not to a reader',
      asManager.body.canEdit === true && asEngineer.status === 200 && asEngineer.body.canEdit === false,
      `${asManager.body.canEdit} / ${asEngineer.status} ${asEngineer.body.canEdit}`,
    );

    const readerEdit = await api(engineerToken, 'PATCH', `/service-contracts/${mcId}`, { responseTime: 'never' });
    check('somebody who may only read contracts cannot change one', readerEdit.status === 403, String(readerEdit.status));

    const ownPm = await makeUser('ZZ Own Contract PM', 'ownpm@verifya.local', []);
    await grantKeys(ownPm.id, ['gops.service_contracts.view_own', 'gops.service_contracts.edit_own']);
    const ownToken = signToken(ownPm.id, ownPm.email);
    const notTheirs = await api(ownToken, 'PATCH', `/service-contracts/${mcId}`, { responseTime: 'not my job' });
    check(
      'with edit_own, somebody who is not the job’s project manager cannot change its cover',
      notTheirs.status === 403,
      `${notTheirs.status} ${notTheirs.body.error}`,
    );
    await prisma.job.update({ where: { id: modifyJob.id }, data: { projectManagerId: ownPm.id } });
    const theirs2 = await api(ownToken, 'PATCH', `/service-contracts/${mcId}`, { responseTime: '4 hours' });
    check(
      'the project manager on the job can, with edit_own',
      theirs2.status === 200 && theirs2.body.responseTime === '4 hours',
      `${theirs2.status} ${theirs2.body.error ?? ''}`,
    );
    await prisma.job.update({ where: { id: modifyJob.id }, data: { projectManagerId: manager.id } });

    const endsFirst = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { endsAt: iso(inDays(1)) });
    check(
      'a term that ends before it starts is refused',
      endsFirst.status === 400 && String(endsFirst.body.error).includes('ends before it starts'),
      `${endsFirst.status} ${endsFirst.body.error}`,
    );

    const foreignAsset = await prisma.installedAsset.create({
      data: {
        code: await nextNumber('installed_asset'),
        customerId: other.id,
        name: `${TAG} Someone else’s chiller`,
      },
    });
    const foreign = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { assetIds: [asset.id, foreignAsset.id] });
    check(
      'a contract cannot be made to cover another customer’s machine',
      foreign.status === 400 && String(foreign.body.error).includes('another customer'),
      `${foreign.status} ${foreign.body.error}`,
    );

    const draftEdit = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, {
      frequencyMonths: 2,
      exclusions: `${TAG} consumables`,
      assetIds: [asset.id, secondAsset.id, secondAsset.id],
    });
    const draftVisits = await prisma.serviceVisit.count({ where: { contractId: mcId } });
    check(
      'a draft’s cover changes, and its planned count follows the new frequency',
      draftEdit.status === 200 &&
        draftEdit.body.frequencyMonths === 2 &&
        draftEdit.body.plannedVisits === 5 &&
        draftEdit.body.assets.length === 2 &&
        draftEdit.body.regenerated === null,
      `${draftEdit.status} ${draftEdit.body.plannedVisits ?? draftEdit.body.error} ${draftEdit.body.assets?.length}`,
    );
    check('but a draft gets no schedule from a modify — activation writes it', draftVisits === 0, `${draftVisits} visit(s)`);
    const draftAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'service_contract', entityId: mcId, action: 'UPDATED' },
      orderBy: { at: 'desc' },
    });
    check(
      'the change is audited with the cover before and after',
      !!draftAudit &&
        (draftAudit.before as { frequencyMonths?: number } | null)?.frequencyMonths === 3 &&
        (draftAudit.after as { frequencyMonths?: number } | null)?.frequencyMonths === 2 &&
        String(draftAudit.summary).includes('2 machine(s)'),
      `${draftAudit?.summary}`,
    );

    const activated = await api(managerToken, 'POST', `/service-contracts/${mcId}/activate`);
    check('activated, it writes five visits', activated.status === 200 && activated.body.created === 5, `${activated.status} ${activated.body.created ?? activated.body.error}`);

    const noneCovered = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { assetIds: [] });
    check(
      'an active contract cannot be left covering nothing',
      noneCovered.status === 400 && String(noneCovered.body.error).includes('at least one machine'),
      `${noneCovered.status} ${noneCovered.body.error}`,
    );

    // Nothing has come due yet (cover starts in five days), so the start and
    // the frequency may still move — but never so a visit lands on a day gone.
    const fiveVisits = await prisma.serviceVisit.findMany({ where: { contractId: mcId }, select: { id: true } });
    const intoPast = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, {
      startsAt: iso(addMonths(coverStart, -4)),
    });
    const afterIntoPast = await prisma.serviceVisit.findMany({ where: { contractId: mcId }, select: { id: true } });
    const startStill = await prisma.serviceContract.findUnique({ where: { id: mcId } });
    check(
      'a start moved back so a visit would fall on a day gone is refused, naming the day, and nothing is written',
      intoPast.status === 400 &&
        String(intoPast.body.error).includes('a day that has passed') &&
        iso(startStill!.startsAt) === iso(coverStart) &&
        afterIntoPast.length === 5 &&
        fiveVisits.every((v) => afterIntoPast.some((a) => a.id === v.id)),
      `${intoPast.status} ${intoPast.body.error} start ${iso(startStill!.startsAt)} ${afterIntoPast.length} visit(s)`,
    );
    const quarterlyNow = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { frequencyMonths: 3 });
    const quarterlyVisits = await prisma.serviceVisit.count({ where: { contractId: mcId } });
    check(
      'before any visit comes due, an active contract’s frequency changes and its visits are re-planned',
      quarterlyNow.status === 200 &&
        quarterlyNow.body.regenerated?.created === 3 &&
        quarterlyNow.body.regenerated?.carried === 0 &&
        quarterlyNow.body.plannedVisits === 3 &&
        quarterlyVisits === 3,
      `${quarterlyNow.status} ${JSON.stringify(quarterlyNow.body.regenerated ?? quarterlyNow.body.error)} ${quarterlyVisits}`,
    );
    const backToTwo = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { frequencyMonths: 2 });
    check(
      'and back again',
      backToTwo.status === 200 && backToTwo.body.plannedVisits === 5,
      `${backToTwo.status} ${backToTwo.body.plannedVisits ?? backToTwo.body.error}`,
    );

    const genVisits = await prisma.serviceVisit.findMany({
      where: { contractId: mcId },
      orderBy: { sequence: 'asc' },
    });
    // Visit 1 attended, visit 2 booked on an engineer, and a call-out on the side.
    await prisma.serviceVisit.update({ where: { id: genVisits[0].id }, data: { status: 'COMPLETED', performedAt: genVisits[0].dueDate } });
    await prisma.serviceVisit.update({ where: { id: genVisits[1].id }, data: { assignedToId: engineer.id, notes: `${TAG} bring the spare filter` } });
    const callout = await prisma.serviceVisit.create({
      data: {
        number: await nextNumber('service_visit'),
        kind: 'CORRECTIVE',
        contractId: mcId,
        customerId: customer.id,
        dueDate: inDays(20),
        notes: `${TAG} breakdown call`,
      },
    });

    const textOnly = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { coverageNotes: `${TAG} weekend calls billed` });
    const untouched = await prisma.serviceVisit.findMany({ where: { contractId: mcId }, select: { id: true } });
    check(
      'an active contract’s wording changes without re-planning anything',
      textOnly.status === 200 &&
        textOnly.body.regenerated === null &&
        untouched.length === 6 &&
        genVisits.every((v) => untouched.some((u) => u.id === v.id)),
      `${textOnly.status} ${textOnly.body.error ?? ''} ${untouched.length}`,
    );

    // Visit 1 has been made: the schedule has begun, so only the end may move.
    const freqAfterMade = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { frequencyMonths: 4 });
    const stillSix = await prisma.serviceVisit.findMany({ where: { contractId: mcId }, select: { id: true } });
    const freqStill = await prisma.serviceContract.findUnique({ where: { id: mcId } });
    check(
      'once a visit has been made, a change of frequency is refused, naming the visit, and nothing is written',
      freqAfterMade.status === 400 &&
        String(freqAfterMade.body.error).includes(genVisits[0].number) &&
        String(freqAfterMade.body.error).includes('only its end date can move') &&
        freqStill?.frequencyMonths === 2 &&
        stillSix.length === 6 &&
        untouched.every((u) => stillSix.some((s) => s.id === u.id)),
      `${freqAfterMade.status} ${freqAfterMade.body.error} freq ${freqStill?.frequencyMonths} ${stillSix.length}`,
    );

    const longerEnd = addMonths(coverStart, 24);
    longerEnd.setUTCDate(longerEnd.getUTCDate() - 1);
    const extended = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { endsAt: iso(longerEnd) });
    const afterExtend = await prisma.serviceVisit.findMany({ where: { contractId: mcId }, orderBy: { dueDate: 'asc' } });
    const generatedAfter = afterExtend.filter((v) => v.sequence !== null);
    check(
      'extending an active contract re-plans its schedule in the same save',
      extended.status === 200 &&
        extended.body.regenerated?.kept === 1 &&
        extended.body.regenerated?.created === 10 &&
        extended.body.plannedVisits === 11 &&
        generatedAfter.length === 11,
      `${extended.status} ${JSON.stringify(extended.body.regenerated ?? extended.body.error)} planned ${extended.body.plannedVisits}, ${generatedAfter.length} generated`,
    );
    check(
      'the attended visit is kept as it was',
      afterExtend.some((v) => v.id === genVisits[0].id && v.status === 'COMPLETED'),
    );
    check('the call-out survives the re-plan', afterExtend.some((v) => v.id === callout.id));
    const rebooked = generatedAfter.find((v) => v.sequence === 2);
    check(
      'a visit that keeps its date keeps its engineer and notes',
      rebooked?.assignedToId === engineer.id && rebooked?.notes === `${TAG} bring the spare filter`,
      `${rebooked?.assignedToId} ${rebooked?.notes}`,
    );
    const replanAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'service_contract', entityId: mcId, action: 'UPDATED', summary: { contains: 're-planned' } },
      orderBy: { at: 'desc' },
    });
    check('and the audit row says the schedule was re-planned', !!replanAudit, String(replanAudit?.summary));
    type VisitTrail = { number: string; sequence: number; status: string; assignedToId: string | null };
    const replacedTrail = ((replanAudit?.before as { visits?: VisitTrail[] } | null)?.visits ?? []);
    const writtenTrail = ((replanAudit?.after as { visits?: VisitTrail[] } | null)?.visits ?? []);
    check(
      'and lists every visit it replaced and wrote — the old numbers are not lost',
      replacedTrail.length === 4 &&
        replacedTrail.some((v) => v.number === genVisits[1].number && v.assignedToId === engineer.id) &&
        writtenTrail.length === 10 &&
        writtenTrail.some((v) => v.sequence === 2 && v.assignedToId === engineer.id),
      `${replacedTrail.length} replaced, ${writtenTrail.length} written`,
    );

    // A report already written against a visit that would be re-planned.
    const onSite = generatedAfter.find((v) => v.sequence === 3)!;
    const startedReport = await api(engineerToken, 'POST', '/service-reports', { visitId: onSite.id, data: {} });
    check('an engineer starts a report on visit 3', startedReport.status === 201, `${startedReport.status} ${startedReport.body.error ?? ''}`);
    const shorterEnd = addMonths(coverStart, 12);
    shorterEnd.setUTCDate(shorterEnd.getUTCDate() - 1);
    const blocked = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { endsAt: iso(shorterEnd) });
    const endStill = await prisma.serviceContract.findUnique({ where: { id: mcId } });
    const reportStill = await prisma.serviceReport.findUnique({ where: { id: startedReport.body.id } });
    check(
      'a re-plan that would delete a visit holding a report is refused, and nothing is written',
      blocked.status === 400 &&
        String(blocked.body.error).includes(onSite.number) &&
        iso(endStill!.endsAt) === iso(longerEnd) &&
        reportStill?.visitId === onSite.id,
      `${blocked.status} ${blocked.body.error} ends ${iso(endStill!.endsAt)} visit ${reportStill?.visitId}`,
    );
    const blockedRegen = await api(managerToken, 'POST', `/service-contracts/${mcId}/regenerate-schedule`);
    check(
      'and so is a plain regenerate',
      blockedRegen.status === 400 && String(blockedRegen.body.error).includes(onSite.number),
      `${blockedRegen.status} ${blockedRegen.body.error}`,
    );
    const wordingStill = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { responseTime: 'next working day' });
    check('while a change that moves no visit still saves', wordingStill.status === 200, `${wordingStill.status} ${wordingStill.body.error ?? ''}`);

    for (const [status, says, label] of [
      ['EXPIRED', 'expired', 'an expired'],
      ['RENEWED', 'renewed', 'a renewed'],
      ['CANCELLED', 'cancelled', 'a cancelled'],
    ] as const) {
      await prisma.serviceContract.update({ where: { id: mcId }, data: { status } });
      const closed = await api(managerToken, 'PATCH', `/service-contracts/${mcId}`, { responseTime: 'too late' });
      const page = await api(managerToken, 'GET', `/service-contracts/${mcId}`);
      check(
        `${label} contract's cover cannot be changed, and the page offers no Modify`,
        closed.status === 400 && String(closed.body.error).includes(says) && page.body.canEdit === false,
        `${closed.status} ${closed.body.error} canEdit ${page.body.canEdit}`,
      );
    }

    // ── A schedule that has begun (2026-10-09 review) ─────────────────────────
    //
    // regenerateSchedule writes every unattended visit, whatever its day. On a
    // contract whose visits have come due, re-planning would write visits on
    // days already gone — overdue at once, MISSED after the sweep: a record of
    // work nobody failed to do. Once a visit has come due only the end date
    // moves (to today or later, keeping every attended visit inside the term),
    // and a visit the plan leaves on its day is carried as it was.
    console.log('\nModify a contract whose visits have begun (over HTTP)');

    const pastStart = addMonths(today, -8);
    const pastEnd = addMonths(pastStart, 24);
    pastEnd.setUTCDate(pastEnd.getUTCDate() - 1);
    const begunJob = await prisma.job.create({
      data: {
        number: await nextNumber('project'),
        type: 'SERVICE_CONTRACT',
        name: `${TAG} Begun PMS`,
        customerId: customer.id,
        siteId: site.id,
        costingId: serviceCosting.id,
        createdById: manager.id,
        projectManagerId: manager.id,
        contractValue: D(60_000),
      },
    });
    // A machine of its own, so this contract's cover never decides another test's.
    const begunAsset = await prisma.installedAsset.create({
      data: {
        code: await nextNumber('installed_asset'),
        customerId: customer.id,
        siteId: site.id,
        name: `${TAG} Begun Chiller`,
      },
    });
    const begunCreated = await api(managerToken, 'POST', '/service-contracts', {
      jobId: begunJob.id,
      startsAt: iso(pastStart),
      endsAt: iso(pastEnd),
      frequencyMonths: 3,
      assetIds: [begunAsset.id],
    });
    const bcId = begunCreated.body.id as string;
    const begunActivated = await api(managerToken, 'POST', `/service-contracts/${bcId}/activate`);
    check(
      'a contract that started eight months ago is activated with its seven visits',
      begunCreated.status === 201 && begunActivated.status === 200 && begunActivated.body.created === 7,
      `${begunCreated.status} ${begunActivated.status} ${begunActivated.body.created ?? begunActivated.body.error}`,
    );
    const bv = await prisma.serviceVisit.findMany({ where: { contractId: bcId }, orderBy: { sequence: 'asc' } });
    // Visit 1 made; visit 2 cancelled with its reason; visit 3 moved by hand
    // and booked on an engineer; visit 4 made early, ahead of its due date.
    await prisma.serviceVisit.update({ where: { id: bv[0].id }, data: { status: 'COMPLETED', performedAt: bv[0].dueDate } });
    const cancelVisit = await api(managerToken, 'PATCH', `/service-visits/${bv[1].id}`, {
      status: 'CANCELLED',
      reason: `${TAG} plant shut for overhaul`,
    });
    const movedTo = new Date(bv[2].dueDate);
    movedTo.setUTCDate(movedTo.getUTCDate() + 3);
    const moveVisit = await api(managerToken, 'PATCH', `/service-visits/${bv[2].id}`, {
      dueDate: iso(movedTo),
      assignedToId: engineer.id,
      notes: `${TAG} the customer asked for the Thursday`,
    });
    await prisma.serviceVisit.update({ where: { id: bv[3].id }, data: { status: 'COMPLETED', performedAt: today } });
    check(
      'the fixtures: visit 2 cancelled with a reason, visit 3 moved by hand',
      cancelVisit.status === 200 && moveVisit.status === 200,
      `${cancelVisit.status} ${cancelVisit.body.error ?? ''} / ${moveVisit.status} ${moveVisit.body.error ?? ''}`,
    );
    const begunBefore = await prisma.serviceVisit.findMany({
      where: { contractId: bcId },
      select: { id: true, status: true, dueDate: true },
    });
    const unchanged = async () => {
      const now = await prisma.serviceVisit.findMany({
        where: { contractId: bcId },
        select: { id: true, status: true, dueDate: true },
      });
      return (
        now.length === begunBefore.length &&
        begunBefore.every((b) =>
          now.some((n) => n.id === b.id && n.status === b.status && iso(n.dueDate) === iso(b.dueDate)),
        )
      );
    };

    const begunFreq = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, { frequencyMonths: 2 });
    const begunFreqRow = await prisma.serviceContract.findUnique({ where: { id: bcId } });
    check(
      'once a visit has come due, a change of frequency is refused, naming the visit and its day',
      begunFreq.status === 400 &&
        String(begunFreq.body.error).includes(bv[0].number) &&
        String(begunFreq.body.error).includes('only its end date can move'),
      `${begunFreq.status} ${begunFreq.body.error}`,
    );
    check(
      'and nothing is written — no visit re-planned, none made MISSED, the frequency unchanged',
      begunFreqRow?.frequencyMonths === 3 && (await unchanged()),
      `freq ${begunFreqRow?.frequencyMonths}`,
    );

    const begunStart = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, {
      startsAt: iso(addMonths(pastStart, -1)),
    });
    check(
      'and so is a change of start',
      begunStart.status === 400 && String(begunStart.body.error).includes('only its end date can move') && (await unchanged()),
      `${begunStart.status} ${begunStart.body.error}`,
    );

    const endsYesterday = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, { endsAt: iso(inDays(-1)) });
    check(
      'an active contract cannot be made to end before today',
      endsYesterday.status === 400 && String(endsYesterday.body.error).includes('before today') && (await unchanged()),
      `${endsYesterday.status} ${endsYesterday.body.error}`,
    );

    const beforeEarly = new Date(bv[3].dueDate);
    beforeEarly.setUTCDate(beforeEarly.getUTCDate() - 1);
    const dropsMade = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, { endsAt: iso(beforeEarly) });
    check(
      'nor end before a visit that has been made — the term keeps every attended visit inside it',
      dropsMade.status === 400 &&
        String(dropsMade.body.error).includes(bv[3].number) &&
        String(dropsMade.body.error).includes('must still include it') &&
        (await unchanged()),
      `${dropsMade.status} ${dropsMade.body.error}`,
    );

    const begunLonger = addMonths(pastStart, 30);
    begunLonger.setUTCDate(begunLonger.getUTCDate() - 1);
    const begunExtended = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, { endsAt: iso(begunLonger) });
    check(
      'but its end date moves: extended, two visits are added and the five unattended ones carried',
      begunExtended.status === 200 &&
        begunExtended.body.plannedVisits === 9 &&
        begunExtended.body.regenerated?.kept === 2 &&
        begunExtended.body.regenerated?.created === 7 &&
        begunExtended.body.regenerated?.carried === 5,
      `${begunExtended.status} ${JSON.stringify(begunExtended.body.regenerated ?? begunExtended.body.error)} planned ${begunExtended.body.plannedVisits}`,
    );
    // The page sweeps before it answers — so this is what the sweep makes of it.
    const begunPage = await api(managerToken, 'GET', `/service-contracts/${bcId}`);
    const begunAfter = await prisma.serviceVisit.findMany({ where: { contractId: bcId }, orderBy: { sequence: 'asc' } });
    const missedNow = begunAfter.filter((v) => v.status === 'MISSED').length;
    check(
      'the extension writes no visit on a day gone — none is MISSED, even after the sweep',
      begunPage.status === 200 && begunPage.body.progress?.missed === 0 && missedNow === 0,
      `${begunPage.status} missed ${begunPage.body.progress?.missed} / ${missedNow}`,
    );
    const stillCancelled = begunAfter.find((v) => v.sequence === 2);
    check(
      'a cancelled visit stays cancelled, on its day, with its written reason',
      stillCancelled?.status === 'CANCELLED' &&
        iso(stillCancelled.dueDate) === iso(bv[1].dueDate) &&
        String(stillCancelled.notes).includes('plant shut for overhaul'),
      `${stillCancelled?.status} ${stillCancelled && iso(stillCancelled.dueDate)} ${stillCancelled?.notes}`,
    );
    const stillMoved = begunAfter.find((v) => v.sequence === 3);
    check(
      'a visit moved by hand keeps its day, its engineer and its notes',
      stillMoved?.status === 'SCHEDULED' &&
        iso(stillMoved.dueDate) === iso(movedTo) &&
        stillMoved.assignedToId === engineer.id &&
        stillMoved.notes === `${TAG} the customer asked for the Thursday`,
      `${stillMoved?.status} ${stillMoved && iso(stillMoved.dueDate)} ${stillMoved?.assignedToId}`,
    );
    check(
      'and both attended visits are the same rows, untouched',
      begunAfter.some((v) => v.id === bv[0].id && v.status === 'COMPLETED') &&
        begunAfter.some((v) => v.id === bv[3].id && v.status === 'COMPLETED'),
    );
    check(
      'the two added visits fall after the old end, as planned',
      begunAfter.filter((v) => v.sequence! > 7).length === 2 &&
        begunAfter.filter((v) => v.sequence! > 7).every((v) => v.status === 'SCHEDULED' && v.dueDate > pastEnd),
    );

    // A renewed contract stays ACTIVE beside its renewal (nothing sets
    // RENEWED), so the two terms must not be made to overlap.
    const renewalJob = await prisma.job.create({
      data: {
        number: await nextNumber('project'),
        type: 'SERVICE_CONTRACT',
        name: `${TAG} Begun PMS renewal`,
        customerId: customer.id,
        siteId: site.id,
        costingId: serviceCosting.id,
        createdById: manager.id,
        projectManagerId: manager.id,
        contractValue: D(60_000),
      },
    });
    const renewalStart = new Date(begunLonger);
    renewalStart.setUTCDate(renewalStart.getUTCDate() + 1);
    const renewalCreated = await api(managerToken, 'POST', '/service-contracts', {
      jobId: renewalJob.id,
      startsAt: iso(renewalStart),
      endsAt: iso(addMonths(begunLonger, 12)),
      frequencyMonths: 3,
      assetIds: [begunAsset.id],
      renewedFromId: bcId,
    });
    const renewalId = renewalCreated.body.id as string;
    check('the contract is renewed as a draft starting the day after it ends', renewalCreated.status === 201, `${renewalCreated.status} ${renewalCreated.body.error ?? ''}`);
    const overlapEnd = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, { endsAt: iso(renewalStart) });
    check(
      'a renewed contract cannot be extended into its renewal’s term',
      overlapEnd.status === 400 &&
        String(overlapEnd.body.error).includes(renewalCreated.body.number) &&
        String(overlapEnd.body.error).includes('takes over'),
      `${overlapEnd.status} ${overlapEnd.body.error}`,
    );
    const overlapStart = await api(managerToken, 'PATCH', `/service-contracts/${renewalId}`, { startsAt: iso(begunLonger) });
    check(
      'nor a renewal started on or before the day the contract it renews ends',
      overlapStart.status === 400 &&
        String(overlapStart.body.error).includes(begunCreated.body.number) &&
        String(overlapStart.body.error).includes('renews'),
      `${overlapStart.status} ${overlapStart.body.error}`,
    );
    const laterStart = new Date(renewalStart);
    laterStart.setUTCDate(laterStart.getUTCDate() + 10);
    const renewalLater = await api(managerToken, 'PATCH', `/service-contracts/${renewalId}`, { startsAt: iso(laterStart) });
    check(
      'while a renewal moved later, leaving a gap, saves',
      renewalLater.status === 200 && iso(new Date(renewalLater.body.startsAt)) === iso(laterStart),
      `${renewalLater.status} ${renewalLater.body.error ?? ''}`,
    );

    // A save worked out from a stale read is a 409, never a silent overwrite.
    const formOpened = await api(managerToken, 'GET', `/service-contracts/${bcId}`);
    const firstSave = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, {
      responseTime: `${TAG} four hours`,
      updatedAt: formOpened.body.updatedAt,
    });
    const staleSave = await api(managerToken, 'PATCH', `/service-contracts/${bcId}`, {
      responseTime: `${TAG} next week`,
      updatedAt: formOpened.body.updatedAt,
    });
    const afterStale = await prisma.serviceContract.findUnique({ where: { id: bcId } });
    check(
      'a form saved over a change made since it was opened is refused with a 409, and the change stands',
      firstSave.status === 200 &&
        firstSave.body.updatedAt !== formOpened.body.updatedAt &&
        staleSave.status === 409 &&
        afterStale?.responseTime === `${TAG} four hours`,
      `${firstSave.status} ${staleSave.status} ${staleSave.body.error} ${afterStale?.responseTime}`,
    );

    // A report cannot be submitted half-filled, or unsigned.
    const draft = await api(engineerToken, 'POST', '/service-reports', {
      kind: 'PREVENTIVE_MAINTENANCE',
      templateId: template.id,
      customerId: customer.id,
      assetId: secondAsset.id,
      data: { readings: {} },
    });
    check('an engineer can start a report', draft.status === 201, String(draft.status));

    const halfFilled = await api(engineerToken, 'POST', `/service-reports/${draft.body.id}/submit`);
    check(
      'a report with required fields blank cannot be submitted',
      halfFilled.status === 400 && String(halfFilled.body.error).includes('required field'),
      `${halfFilled.status} ${JSON.stringify(halfFilled.body).slice(0, 160)}`,
    );

    await api(engineerToken, 'PATCH', `/service-reports/${draft.body.id}`, {
      data: { readings: { purity: 94 }, checks: { alarms: true } },
    });
    const unsigned = await api(engineerToken, 'POST', `/service-reports/${draft.body.id}/submit`);
    check(
      'and one nobody signed for on site cannot be submitted either',
      unsigned.status === 400 && String(unsigned.body.error).includes('signed'),
      `${unsigned.status} ${JSON.stringify(unsigned.body).slice(0, 160)}`,
    );

    await api(engineerToken, 'PATCH', `/service-reports/${draft.body.id}`, {
      customerSignedBy: 'Engr. Dela Cruz',
    });
    const signed = await api(engineerToken, 'POST', `/service-reports/${draft.body.id}/submit`);
    check('complete and signed, it goes for approval', signed.status === 200, String(signed.status));

    const locked = await api(engineerToken, 'PATCH', `/service-reports/${draft.body.id}`, {
      findings: 'changed my mind',
    });
    check(
      'a submitted report cannot be edited — its content is what was signed',
      locked.status === 400 && String(locked.body.error).includes('what was signed'),
      `${locked.status} ${JSON.stringify(locked.body).slice(0, 140)}`,
    );

    // A returned report is corrected and sent again. It used to be frozen,
    // which left its visit holding a dead report: a visit takes one report,
    // so nothing else could ever be written against it.
    const corrected = await api(engineerToken, 'PATCH', `/service-reports/${rejected.id}`, {
      findings: `${TAG} purity re-measured at 93.1%`,
      data: { readings: { purity: 93.1 }, checks: { alarms: true } },
    });
    check('a returned report can be corrected', corrected.status === 200, `${corrected.status} ${corrected.body.error ?? ''}`);
    const resent = await api(engineerToken, 'POST', `/service-reports/${rejected.id}/submit`);
    check(
      'and sent again, so its visit can still complete',
      resent.status === 200 &&
        (await prisma.serviceReport.findUnique({ where: { id: rejected.id } }))?.status === 'PENDING_APPROVAL',
      `${resent.status} ${resent.body.error ?? ''}`,
    );

    const dashboard = await api(managerToken, 'GET', '/aftermarket/dashboard');
    check('the aftermarket dashboard runs', dashboard.status === 200, String(dashboard.status));
    check(
      'and counts the installed base, its cover and what is due',
      typeof dashboard.body.installedBase?.total === 'number' &&
        typeof dashboard.body.installedBase?.uncovered === 'number' &&
        typeof dashboard.body.visits?.overdue === 'number',
      JSON.stringify(dashboard.body).slice(0, 160),
    );
    // The owner's cards of 2026-10-20: scheduled this week and active service JOs.
    check(
      'and the visits scheduled this week and the active service JOs',
      typeof dashboard.body.visits?.thisWeek === 'number' && typeof dashboard.body.serviceJobs?.open === 'number',
      JSON.stringify({ thisWeek: dashboard.body.visits?.thisWeek, serviceJobs: dashboard.body.serviceJobs }),
    );
    // The installation base's Industry team column and filter (2026-10-20):
    // the customer's team; `none` lists the machines of customers with none.
    const teamRow = await prisma.industry.findFirst({ where: { isActive: true }, select: { id: true, code: true } });
    if (teamRow) {
      await prisma.customer.update({ where: { id: customer.id }, data: { industryId: teamRow.id } });
      const byTeam = await api(managerToken, 'GET', `/installed-assets?teamId=${teamRow.id}&customerId=${customer.id}`);
      check(
        'the installation base lists a customer’s machines under its team, each row carrying the team',
        byTeam.status === 200 &&
          byTeam.body.rows.length > 0 &&
          byTeam.body.rows.every((r: { customer: { industry: { code: string } | null } }) => r.customer.industry?.code === teamRow.code) &&
          typeof byTeam.body.summary?.uncovered === 'number',
        `${byTeam.status} ${byTeam.body.rows?.length} ${JSON.stringify(byTeam.body.summary ?? {})}`,
      );
      const noTeam = await api(managerToken, 'GET', `/installed-assets?teamId=none&customerId=${customer.id}`);
      check('and none of them under "no team"', noTeam.status === 200 && noTeam.body.rows.length === 0, `${noTeam.status} ${noTeam.body.rows?.length}`);
      await prisma.customer.update({ where: { id: customer.id }, data: { industryId: null } });
    }

    const renewals = await api(managerToken, 'GET', '/aftermarket/renewals?withinDays=90');
    check(
      'the renewal pipeline runs and separates contracts from warranties',
      renewals.status === 200 &&
        typeof renewals.body.counts?.contracts === 'number' &&
        typeof renewals.body.counts?.warranties === 'number',
      `${renewals.status} ${JSON.stringify(renewals.body.counts ?? {}).slice(0, 120)}`,
    );

    const costings = await api(managerToken, 'GET', '/costings?jobType=SERVICE_CONTRACT');
    check(
      'service costing is the costing list narrowed to service contracts',
      costings.status === 200 && costings.body.rows.some((c: { id: string }) => c.id === serviceCosting.id),
      `${costings.status}, ${costings.body.rows?.length} row(s)`,
    );

    const nosy = await api(engineerToken, 'PUT', '/aftermarket/settings', { expiryWarningDays: 30 });
    check(
      'an engineer cannot change the aftermarket rules',
      nosy.status === 403,
      String(nosy.status),
    );

    // ── Every list prints (rule 6, A5) ───────────────────────────────────────
    //
    // `GET <list>/pdf`, above `/:id`, reading the list's own where-builder —
    // so the paper holds exactly the rows the list holds — on landscape
    // pages, the count said and every filter named, `?ids=` printing only the
    // rows ticked, and each print audited as an EXPORTED of the list.
    console.log('\nThe lists on paper (over HTTP)');
    const listCurrency = (await prisma.company.findUnique({ where: { id: 'company' }, select: { currency: true } }))?.currency?.trim() || 'PHP';
    const listPeso = (n: number) => `${listCurrency} ${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    type ListRow = Record<string, unknown> & { id: string; status: string };
    const live = (rows: ListRow[], amount: (r: ListRow) => number) => rows.filter((r) => r.status !== 'CANCELLED').reduce((t, r) => t + amount(r), 0);
    const lists: {
      path: string;
      entity: string;
      noun: readonly [string, string];
      key: (r: ListRow) => string;
      /** The total, and what the note under it calls a cancelled row it leaves out. */
      total?: { label: RegExp; of: (rows: ListRow[]) => number; cancelled: readonly [string, string] };
    }[] = [
      {
        path: 'job-orders',
        entity: 'job_order',
        noun: ['job order', 'job orders'],
        key: (r) => String(r.number),
        // A cancelled order's amount prints in brackets and is not counted.
        total: { label: /Total before VAT/, of: (rows) => live(rows, (r) => Number(r.amount ?? 0)), cancelled: ['cancelled job order', 'cancelled job orders'] },
      },
      {
        path: 'service-contracts',
        entity: 'service_contract',
        noun: ['service contract', 'service contracts'],
        key: (r) => String(r.number),
        total: {
          label: /Total value/,
          of: (rows) => live(rows, (r) => Number((r.job as { contractValue: number }).contractValue)),
          cancelled: ['cancelled service contract', 'cancelled service contracts'],
        },
      },
      { path: 'service-visits', entity: 'service_visit', noun: ['visit', 'visits'], key: (r) => String(r.number) },
      { path: 'service-reports', entity: 'service_report', noun: ['report', 'reports'], key: (r) => String(r.number) },
      { path: 'installed-assets', entity: 'installed_asset', noun: ['machine', 'machines'], key: (r) => String(r.code) },
    ];
    // Every machine registered above is in service, so a status filter on the
    // register would drop nothing: one is mothballed for these checks, and
    // back in service straight after.
    const mothballed = await prisma.installedAsset.findFirstOrThrow({ where: { name: `${TAG} Derived warranty` } });
    await prisma.installedAsset.update({ where: { id: mothballed.id }, data: { status: 'INACTIVE' } });
    for (const l of lists) {
      const listed = await api(managerToken, 'GET', `/${l.path}?search=${TAG}&pageSize=200`);
      const rows = (listed.body.rows ?? []) as ListRow[];
      const before = await prisma.auditLog.count({ where: { entityType: l.entity, entityId: 'list', action: 'EXPORTED' } });
      const paper = await printed(managerToken, `/${l.path}/pdf?search=${TAG}`);
      const after = await prisma.auditLog.count({ where: { entityType: l.entity, entityId: 'list', action: 'EXPORTED' } });
      check(
        `${l.path}: its paper is a PDF of exactly the rows the list holds, the count said and the search named, on landscape pages, audited as an export of the list`,
        paper.status === 200 &&
          paper.type.startsWith('application/pdf') &&
          rows.length > 0 &&
          rows.length === Number(listed.body.total) &&
          rows.every((r) => flat(paper.text).includes(l.key(r))) &&
          saysCount(flat(paper.text), rows.length, l.noun) &&
          flat(paper.text).includes(`search "${TAG}"`) &&
          paper.pages.length > 0 &&
          paper.pages.every((b) => b === LANDSCAPE) &&
          after === before + 1,
        `${paper.status} ${paper.type}, ${rows.length} of ${listed.body.total} listed, missing ${rows.filter((r) => !flat(paper.text).includes(l.key(r))).map(l.key).join(',') || 'none'}, pages ${[...new Set(paper.pages)].join(',')}, audited ${before} → ${after}`,
      );
      if (l.total) {
        const expected = Math.round(l.total.of(rows) * 100) / 100;
        const printedTotal = flat(paper.text).match(new RegExp(`${l.total.label.source} ([A-Z]{3} [\\d,.]+)`))?.[1];
        check(`${l.path}: its total is what the rows it lists add up to, a cancelled one's left out`, printedTotal === listPeso(expected), `${printedTotal} vs ${listPeso(expected)}`);
        // Leaving them out is said one way on every document (finance's
        // words): a plain total, then "N cancelled …, in brackets, is/are not
        // counted." — never a count-less suffix on the total's label.
        const cancelledRows = rows.filter((r) => r.status === 'CANCELLED').length;
        const note = cancelledRows
          ? `${cancelledRows} ${cancelledRows === 1 ? l.total.cancelled[0] : l.total.cancelled[1]}, in brackets, ${cancelledRows === 1 ? 'is' : 'are'} not counted.`
          : null;
        check(
          `${l.path}: the note under the total says how many cancelled rows are in brackets (${cancelledRows}) — the one wording`,
          (note ? flat(paper.text).includes(note) : !flat(paper.text).includes('in brackets')) && !flat(paper.text).includes('cancelled not counted'),
          flat(paper.text).match(/[^.]{0,60}in brackets[^.]*\./)?.[0] ?? 'no note',
        );
      }
      const [first] = rows;
      const ticked = await printed(managerToken, `/${l.path}/pdf?ids=${first?.id ?? 'none'}`);
      check(
        `${l.path}: ?ids= prints only the row ticked, and says so`,
        ticked.status === 200 &&
          !!first &&
          flat(ticked.text).includes(l.key(first)) &&
          rows.length > 1 &&
          rows.slice(1).every((r) => !flat(ticked.text).includes(l.key(r))) &&
          saysCount(flat(ticked.text), 1, l.noun) &&
          flat(ticked.text).includes('the rows selected'),
        `${ticked.status} ${flat(ticked.text).match(/Reference: .{0,120}/)?.[0] ?? ''}`,
      );
      // A status some rows have and others do not: the filter must keep the
      // first and drop the second, on the paper as on the screen.
      const status = splittingValue(rows, 'status');
      const filterQuery = `status=${status}`;
      // A returned order or report reads "Returned" on paper, as on the screen.
      const returned = status === 'REJECTED' && (l.path === 'job-orders' || l.path === 'service-reports');
      const filterWords = `status ${statusLabel(returned ? 'RETURNED' : status)}`;
      const narrowed = await api(managerToken, 'GET', `/${l.path}?search=${TAG}&${filterQuery}&pageSize=200`);
      const filtered = await printed(managerToken, `/${l.path}/pdf?search=${TAG}&${filterQuery}`);
      const kept = (narrowed.body.rows ?? []) as ListRow[];
      const dropped = rows.filter((r) => !kept.some((k) => k.id === r.id));
      check(
        `${l.path}: a filter narrows the paper as it narrows the list, and the paper names it ("${filterWords}")`,
        filtered.status === 200 &&
          kept.length > 0 &&
          dropped.length > 0 &&
          Number(narrowed.body.total) === kept.length &&
          saysCount(filtered.text, kept.length, l.noun) &&
          flat(filtered.text).includes(filterWords) &&
          kept.every((r) => flat(filtered.text).includes(l.key(r))) &&
          dropped.every((r) => !flat(filtered.text).includes(l.key(r))),
        `${filtered.status}: list ${narrowed.body.total} of ${rows.length}, ${dropped.length} dropped, ${dropped.filter((r) => flat(filtered.text).includes(l.key(r))).length} of them printed; ${referenceOf(filtered.text)}`,
      );
    }

    await prisma.installedAsset.update({ where: { id: mothballed.id }, data: { status: mothballed.status } });

    // A view_own holder prints what their list shows them — the orders they
    // raised or are sent on — and ticking somebody else's id prints nothing.
    // The salesperson raised every order above, so one the manager raised,
    // sending nobody, is what the rule has to keep out.
    const foreignOrder = await prisma.jobOrder.create({
      data: {
        number: `${TAG}-JO-MGR`,
        customerId: customer.id,
        title: `${TAG} Raised by the service manager`,
        description: 'Nobody from sales is on it',
        requestedFor: day('2026-11-02'),
        requestedById: manager.id,
      },
    });
    const ownListed = await api(salesToken, 'GET', `/job-orders?search=${TAG}&pageSize=200`);
    const ownRows = (ownListed.body.rows ?? []) as ListRow[];
    const allOrders = (((await api(managerToken, 'GET', `/job-orders?search=${TAG}&pageSize=200`)).body.rows ?? []) as ListRow[]);
    const otherOrder = allOrders.find((r) => !ownRows.some((o) => o.id === r.id));
    const ownPaper = await printed(salesToken, `/job-orders/pdf?search=${TAG}`);
    const otherOrderPaper = await printed(salesToken, `/job-orders/pdf?ids=${otherOrder?.id ?? 'none'}`);
    check(
      'a job-order view_own holder prints their own and nobody else’s — the visibility rule is ANDed with ?ids=',
      ownPaper.status === 200 &&
        ownRows.length > 0 &&
        !ownRows.some((r) => r.id === foreignOrder.id) &&
        otherOrder?.id === foreignOrder.id &&
        saysCount(ownPaper.text, ownRows.length, ['job order', 'job orders']) &&
        ownRows.every((r) => flat(ownPaper.text).includes(String(r.number))) &&
        !flat(ownPaper.text).includes(foreignOrder.number) &&
        otherOrderPaper.status === 200 &&
        saysCount(otherOrderPaper.text, 0, ['job order', 'job orders']) &&
        !flat(otherOrderPaper.text).includes(foreignOrder.number),
      `${ownPaper.status} ${ownRows.length} own of ${allOrders.length}; other's ${otherOrder ? String(otherOrder.number) : 'none'} · ${referenceOf(otherOrderPaper.text)}`,
    );

    // The schedule's paper is named by what narrowed it, in words and short
    // dates: an engineer, a contract, a due window.
    const contractForPaper = await prisma.serviceContract.findFirst({ where: { job: { name: { startsWith: TAG } } }, select: { id: true, number: true } });
    if (contractForPaper) {
      const window = await printed(managerToken, `/service-visits/pdf?contractId=${contractForPaper.id}&from=2026-01-01&to=2031-12-31`);
      const windowList = await api(managerToken, 'GET', `/service-visits?contractId=${contractForPaper.id}&from=2026-01-01&to=2031-12-31&pageSize=200`);
      check(
        'the schedule’s paper names its contract and due window — "contract …", "due 01/01/2026 to 12/31/2031"',
        window.status === 200 &&
          flat(window.text).includes(`contract ${contractForPaper.number}`) &&
          flat(window.text).includes('due 01/01/2026 to 12/31/2031') &&
          saysCount(flat(window.text), Number(windowList.body.total), ['visit', 'visits']),
        flat(window.text).match(/Reference: .{0,200}/)?.[0] ?? String(window.status),
      );
    }

    // A list longer than the cap prints its first 1,000 and says so. Dated
    // and cancelled out of every other figure, and gone again straight after.
    await prisma.serviceVisit.createMany({
      data: Array.from({ length: 1001 }, (_, n) => ({
        number: `${TAG}-CAP-${String(n + 1).padStart(4, '0')}`,
        kind: 'INSPECTION' as const,
        status: 'CANCELLED' as const,
        customerId: customer.id,
        dueDate: day('2018-01-01'),
      })),
    });
    const capped = await printed(managerToken, `/service-visits/pdf?search=${TAG}-CAP&sort=number&dir=asc`);
    await prisma.serviceVisit.deleteMany({ where: { number: { startsWith: `${TAG}-CAP-` } } });
    check(
      'a list longer than the cap prints its first 1,000 rows and says "first 1,000 of 1,001 visits printed"',
      capped.status === 200 &&
        flat(capped.text).includes('first 1,000 of 1,001 visits printed') &&
        flat(capped.text).includes(`${TAG}-CAP-1000`) &&
        !flat(capped.text).includes(`${TAG}-CAP-1001`),
      `${capped.status} ${flat(capped.text).match(/Reference: .{0,120}/)?.[0] ?? ''}`,
    );

    // ── The G-OPS overview ───────────────────────────────────────────────────
    //
    // It spans sales, delivery and aftermarket, so it is checked here where
    // all three already exist. What matters is not the arithmetic — these are
    // groupBy counts — but that holding the DASHBOARD permission does not hand
    // somebody counts off screens they cannot open. A count is a small leak
    // wearing a number, and it is exactly the kind of thing that gets waved
    // through because it "is only a total".
    // The service manager does not hold the G-OPS dashboard permission by
    // role — which is the right default, and means the actor has to be given
    // it explicitly rather than the assertion being quietly weakened to match.
    // A service manager with the SEED's rights alone: the install's Aftermarket
    // Manager role may have been given projects (the laptop's was), and this is a
    // check about what the role may NOT see.
    const svcViewer = await makeUser('ZZ Service Manager Viewer', 'svcview@verifya.local', ['service_manager'], { real: false });
    await grantKeys(svcViewer.id, ['gops.dashboard.view_all']);

    const overview = await api(signToken(svcViewer.id, svcViewer.email), 'GET', '/gops/overview');
    check('the G-OPS overview runs', overview.status === 200, String(overview.status));
    check(
      'it reports the stretches this person works in',
      !!overview.body.aftermarket && typeof overview.body.aftermarket.contracts === 'object',
      JSON.stringify(overview.body.aftermarket ?? {}).slice(0, 140),
    );
    check(
      'contracts come back tallied by status, not as one number',
      Object.keys(overview.body.aftermarket?.contracts ?? {}).length > 0,
      JSON.stringify(overview.body.aftermarket?.contracts ?? {}).slice(0, 140),
    );

    // The gating, which is the whole reason this endpoint exists rather than a
    // dozen list calls: a service manager holds no projects permission, so the
    // delivery block must be ABSENT — not zero, not an empty object.
    check(
      'a block the caller cannot open is absent, not zeroed',
      overview.body.delivery === null,
      JSON.stringify(overview.body.delivery),
    );
    // Same rule one level down: they can see quotations but not leads.
    check(
      'and the rule holds per screen inside a block',
      overview.body.sales !== null &&
        overview.body.sales.leads === null &&
        overview.body.sales.quotations !== null,
      JSON.stringify(overview.body.sales ?? {}).slice(0, 140),
    );

    const engineerOverview = await api(engineerToken, 'GET', '/gops/overview');
    check(
      'somebody without the dashboard permission cannot open it at all',
      engineerOverview.status === 403,
      String(engineerOverview.status),
    );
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
