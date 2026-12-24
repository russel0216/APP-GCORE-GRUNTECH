/**
 * Phase 6 verification — G-HR.
 *
 *   npx tsx scripts/verify-hr.ts      (the API must be running)
 *
 * Three things in this phase are easy to get wrong and expensive to get wrong
 * quietly:
 *
 *   · Overtime cost must reach a project's budget exactly once, and only when
 *     BOTH the supervisor and HR have approved. Prior approval authorises the
 *     work; it must not move money.
 *   · A leave balance must be drawn down on approval and given back on
 *     cancellation — never on filing, or a rejected request would cost someone
 *     their entitlement.
 *   · A face match must refuse when it is ambiguous, not pick the nearer of two
 *     similar people — and must never let one person's face open another
 *     person's account (2026-10-10, "sometimes they matched other account
 *     faces"): three samples before the face clock opens, samples that look
 *     like each other and like nobody else, only the current engine's
 *     descriptors compared, and every refusal on HR's audit trail without the
 *     colleague's name in the person's face.
 *
 * The arithmetic is checked directly. The route guards — double clock-in,
 * filing actual hours before authorisation, clocking in as somebody else — are
 * checked over HTTP, because that is where they live.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/prisma';
import { scanAccountabilities } from '../src/shared/clearance';
import { CANDIDATE_FLOW, ENTRANCE_EXAMS, examPct, hiredBenchmark, nextStatuses, weightedScore } from '../src/shared/hiring';
import { rolesLike } from './lib/roles';
import { ownRoutesBack, seededRoutes } from './lib/routes';
// For its `onApprovalSettled` subscriber: an in-process act() must reach it.
import '../src/routes/attendanceCorrections';
import { env } from '../src/env';
import { signToken } from '../src/auth/middleware';
import { lookalikeAllowed } from '../src/shared/faceLookalikes';
import { nextNumber } from '../src/shared/numbering';
import { submitForApproval, act, pendingFor, reopenApproved, mayReopen, activeSupervisor, routeBrief } from '../src/shared/approvals';
import { timeAppealRoute, timeAppealGroup } from '../src/shared/timeAppealRoutes';
import { resolveUser } from '../src/permissions/resolve';
import {
  hrSettings,
  classifyArrival,
  undertimeMinutes,
  workedMinutes,
  overtimeHours,
  overtimeRate,
  leaveDays,
  leaveBalance,
  saveHrSettings,
  faceDistance,
  matchFace,
  decideFace,
  enrolCollision,
  FACE_MARGIN,
  MIN_FACE_SAMPLES,
  MAX_FACE_SAMPLES,
  attendanceDay,
  dayKey,
  toMinutes,
  fromMinutes,
} from '../src/shared/hr';
import { describeFace, faceQualityProblem, FACE_ENGINE, type FaceCapture, type FaceQuality } from '../src/shared/face';
import { migrateFaceThreshold, rederiveFaceSamples, separateAccountPhotos } from '../src/shared/faceSamples';
import {
  CHALLENGE_KINDS,
  ISSUED_KINDS,
  CHALLENGE_MESSAGES,
  CHALLENGE_SECONDS,
  CHALLENGE_TTL_MS,
  MIN_FRAMES,
  SAME_FACE_DISTANCE,
  TURN_RANGE,
  BLINK_RATIO,
  checkLiveness,
  eyeAspectRatio,
  issueChallenge,
  livenessVerdict,
  measureFrame,
  verifyChallenge,
  type ChallengeKind,
  type FrameReading,
} from '../src/shared/liveness';
import { eyesShut, frameOf, shearFrames, stillFrames, turnFrames } from './lib/faceFixtures';
import { attachmentPath, deleteAttachment } from '../src/shared/attachments';
import { formatAmount, formatMoney, statusLabel } from '../src/shared/pdf';
// Registers the leave and overtime approval subscribers (a side effect), and
// lends the overtime paper's stage words.
import { OT_STAGE_LABEL } from '../src/routes/hr';
import { manilaDayKey } from '../src/shared/day';
import { PEOPLE_FLOW_DEFAULTS, addDaysKey, addMonthsKey, buildPath, type FlowFacts } from '../src/shared/peopleFlow';
import {
  PAYROLL_DEFAULTS,
  PAYROLL_SETTINGS_KEY,
  cents,
  computePayslip,
  dailyRateOf,
  hourlyRateOf,
  mergePayrollSettings,
  nightMinutesOf,
  pagibigShare,
  payDayKind,
  payDayKindOn,
  registerRow,
  settleLines,
  payrollSettingsProblem,
  philhealthShare,
  sssShare,
  withholdingTax,
  type PaidLine,
  type PayDay,
} from '../src/shared/payroll';
import { PAYROLL_ROLES } from '../src/shared/payrollAccess';
import { openAdvances } from '../src/shared/openAdvances';
import { holidaysAside, holidaysBack } from './lib/holidays';
import { cutoffFor, cutoffByKey, shiftCutoff, daysOf, dtrDay, serviceLength, taxStatusLabel, TAX_STATUSES, type CutoffRule, type DtrPunch } from '../src/shared/records';
import {
  checkListPaper,
  checkOwnPaper,
  flat,
  printed,
  readScreen,
  referenceOf,
  saysCount,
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

const money = (a: number, b: number) => Math.abs(a - b) < 0.005;
const D = (v: number) => new Prisma.Decimal(v);
const num = (v: Prisma.Decimal | null | undefined) => (v == null ? 0 : Number(v));

const TAG = 'ZZHR';
const BASE = `http://localhost:${env.port}/api`;

/**
 * Where the HR rules wait while the run changes them (verify-finance's
 * pattern with `finance.rules.__verify__`). The liveness check defaults ON,
 * and the face checks that are not about it — samples, the clock, the
 * collision rules — send a still and nothing else, so the run switches
 * `faceLiveness` off at its start and the liveness section switches it on
 * for its own cases. `cleanup()`, which also runs first, puts the real rules
 * back — a run that dies leaves the stash for the next run to restore.
 */
const RULES_STASH = 'hr.rules.__verify__';

async function stashRules() {
  if (await prisma.setting.findUnique({ where: { key: RULES_STASH } })) return;
  const real = await prisma.setting.findUnique({ where: { key: 'hr.rules' } });
  await prisma.setting.create({
    data: {
      key: RULES_STASH,
      value: { had: !!real, value: (real?.value ?? null) as Prisma.InputJsonValue } as Prisma.InputJsonObject,
      description: 'verify-hr: the HR rules before the run',
    },
  });
}

async function restoreRules() {
  const stash = await prisma.setting.findUnique({ where: { key: RULES_STASH } });
  if (!stash) return;
  const { had, value } = stash.value as { had: boolean; value: Prisma.InputJsonValue | null };
  if (had && value != null) {
    await prisma.setting.upsert({
      where: { key: 'hr.rules' },
      create: { key: 'hr.rules', value, description: 'Working day, breaks, overtime premium and face-match threshold' },
      update: { value },
    });
  } else {
    await prisma.setting.deleteMany({ where: { key: 'hr.rules' } });
  }
  await prisma.setting.delete({ where: { key: RULES_STASH } });
}

// ── Test fixtures ────────────────────────────────────────────────────────────

async function cleanup() {
  // The install's own approval routes back (scripts/lib/routes.ts).
  await ownRoutesBack();
  await restoreRules();
  // The holidays this run set aside (scripts/lib/holidays.ts) go back.
  await holidaysBack();
  // Approvals route to whoever really holds the role, so real people were told
  // about this script's documents too. Every such title carries TAG.
  await prisma.notification.deleteMany({ where: { title: { contains: TAG } } });
  // A payroll run's bells and request name the cutoff, not TAG: found by the run (2026-12-24).
  for (const r of await prisma.payrollRun.findMany({ where: { createdBy: { email: { endsWith: '@verifyhr.local' } } }, select: { id: true } })) {
    await prisma.notification.deleteMany({ where: { link: { contains: r.id } } });
    await prisma.approvalRequest.deleteMany({ where: { documentType: 'payroll_run', documentId: r.id } });
  }
  await prisma.payment.deleteMany({ where: { recordedBy: { email: { endsWith: '@verifyhr.local' } } } });
  await prisma.cashAdvance.deleteMany({ where: { requestedBy: { email: { endsWith: '@verifyhr.local' } } } });
  // Payroll runs (2026-12-03) hold their people's payslips by a Restrict.
  await prisma.payrollRun.deleteMany({ where: { createdBy: { email: { endsWith: '@verifyhr.local' } } } });
  await prisma.payslip.deleteMany({ where: { employee: { employeeNo: { startsWith: TAG } } } });
  // Company assets (2026-10-21): their issuances hold employees and users by a Restrict.
  await prisma.companyAsset.deleteMany({ where: { OR: [{ brandModel: { startsWith: TAG } }, { createdBy: { email: { endsWith: '@verifyhr.local' } } }] } });
  // Issuance slips (2026-11-13) hold their employee and issuer by a Restrict; the stamped PDFs are files.
  const testSlips = await prisma.assetSlip.findMany({ where: { OR: [{ employee: { employeeNo: { startsWith: TAG } } }, { issuedBy: { email: { endsWith: '@verifyhr.local' } } }] }, select: { id: true } });
  for (const f of await prisma.attachment.findMany({ where: { entityType: 'asset_slip', entityId: { in: testSlips.map((x) => x.id) } }, select: { id: true } })) await deleteAttachment(f.id);
  await prisma.assetSlip.deleteMany({ where: { id: { in: testSlips.map((x) => x.id) } } });
  // Evaluation runs (2026-11-13) hold their employees, evaluators and author.
  await prisma.evaluationRun.deleteMany({ where: { OR: [{ title: { startsWith: TAG } }, { createdBy: { email: { endsWith: '@verifyhr.local' } } }] } });
  // Hiring (2026-10-21): contract → candidate → request, each held by a Restrict.
  const hiringRequests = await prisma.manpowerRequest.findMany({ where: { OR: [{ title: { startsWith: TAG } }, { requestedBy: { email: { endsWith: '@verifyhr.local' } } }] }, select: { id: true } });
  if (hiringRequests.length) {
    const mprIds = hiringRequests.map((m) => m.id);
    const contracts = await prisma.employmentContract.findMany({ where: { candidate: { mprId: { in: mprIds } } }, select: { id: true } });
    await prisma.approvalRequest.deleteMany({ where: { documentType: { in: ['manpower_request', 'employment_contract'] }, documentId: { in: [...mprIds, ...contracts.map((k) => k.id)] } } });
    await prisma.employmentContract.deleteMany({ where: { id: { in: contracts.map((k) => k.id) } } });
    await prisma.candidate.deleteMany({ where: { mprId: { in: mprIds } } });
    await prisma.manpowerRequest.deleteMany({ where: { id: { in: mprIds } } });
  }
  await prisma.examCatalog.deleteMany({ where: { name: { startsWith: TAG } } });
  await prisma.overtimeRequest.deleteMany({ where: { reason: { startsWith: TAG } } });
  await prisma.leaveRequest.deleteMany({ where: { reason: { startsWith: TAG } } });
  const employees = await prisma.employee.findMany({
    where: { employeeNo: { startsWith: TAG } },
    select: { id: true },
  });
  const employeeIds = employees.map((e) => e.id);
  const testUsers = await prisma.user.findMany({
    where: { email: { endsWith: '@verifyhr.local' } },
    select: { id: true },
  });
  // Face samples, clock-in captures and account photos: their rows go with
  // the uploader (a cascade), but the files on disk would stay for good.
  const files = await prisma.attachment.findMany({
    where: {
      OR: [
        { uploadedById: { in: testUsers.map((u) => u.id) } },
        { entityType: { in: ['face_enrollment', 'attendance'] }, entityId: { in: employeeIds } },
      ],
    },
    select: { id: true },
  });
  for (const file of files) await deleteAttachment(file.id);
  if (employeeIds.length) {
    await prisma.leaveBalance.deleteMany({ where: { employeeId: { in: employeeIds } } });
    await prisma.attendance.deleteMany({ where: { employeeId: { in: employeeIds } } });
    await prisma.faceEnrollment.deleteMany({ where: { employeeId: { in: employeeIds } } });
    await prisma.employee.deleteMany({ where: { id: { in: employeeIds } } });
  }
  await prisma.leaveType.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.job.deleteMany({ where: { name: { startsWith: TAG } } });
  await prisma.costing.deleteMany({ where: { title: { startsWith: TAG } } });
  await prisma.customer.deleteMany({ where: { name: { startsWith: TAG } } });

  const users = await prisma.user.findMany({
    where: { email: { endsWith: '@verifyhr.local' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  // Memos (2026-10-20): their author is kept by a Restrict, so they go first.
  await prisma.memo.deleteMany({ where: { OR: [{ createdById: { in: ids } }, { title: { startsWith: TAG } }] } });
  await prisma.position.deleteMany({ where: { code: { startsWith: TAG } } });
  await prisma.industry.deleteMany({ where: { code: { startsWith: TAG } } });
  if (ids.length) {
    await prisma.approvalAction.deleteMany({ where: { approverId: { in: ids } } });
    await prisma.approvalRequest.deleteMany({ where: { requesterId: { in: ids } } });
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.user.updateMany({
      where: { supervisorId: { in: ids } },
      data: { supervisorId: null },
    });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.role.deleteMany({ where: { key: { startsWith: 'zzhr_' } } });
}

/**
 * A role holding exactly the permissions named.
 *
 * The verification makes its own roles rather than borrowing the seeded ones:
 * a seeded role's membership is the operator's business, and a test that
 * depends on it breaks the moment somebody is hired.
 */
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
    data: {
      key,
      name,
      permissions: { create: permissions.map((p) => ({ permissionId: p.id })) },
    },
  });
}

async function makeUser(name: string, email: string, roleIds: string[], supervisorId?: string) {
  return prisma.user.create({
    data: {
      name,
      email,
      passwordHash: await bcrypt.hash('x', 10),
      supervisorId: supervisorId ?? null,
      roles: { create: roleIds.map((roleId) => ({ roleId })) },
    },
  });
}

/** A 128-float descriptor built from a seed, so "the same face" is repeatable. */
function descriptor(seed: number, jitter = 0): number[] {
  const out: number[] = [];
  for (let i = 0; i < 128; i++) {
    out.push(Math.sin(seed * 7.13 + i * 0.37) * 0.5 + (jitter ? Math.sin(i * 3.1 + seed) * jitter : 0));
  }
  return out;
}

/**
 * Real photographs, for testing the detector rather than the distance maths.
 *
 * @vladmandic/face-api ships sample images with its demo. Under the SSD
 * detector every `sampleN.jpg` is a group (sample2, which the old tiny
 * detector read as one face, holds three); the one single face is the demo's
 * webcam screenshot — person A here. Person B is one face cut out of
 * sample6, framed with the margin a webcam would give it. The whole pipeline
 * (decode → detect → level → 128 floats) is exercised on actual faces, not on
 * numbers this script made up.
 */
const SAMPLES = path.join(process.cwd(), 'node_modules/@vladmandic/face-api/demo');
const sample = (file: string) => fs.readFileSync(path.join(SAMPLES, file));
const webcamPhoto = () => sample('screenshot-webcam.png');

/**
 * The threshold the engine was calibrated for (HR Settings' default since
 * FACE_ENGINE). The photograph checks hold to it rather than to whatever this
 * database stores, because it is the stricter of the two values in use.
 */
const FACE_DEFAULT_THRESHOLD = 0.55;

/** One face of sample6 (the second from the left), with room around it: a different person. */
async function personBPhoto(): Promise<Buffer> {
  return sharp(sample('sample6.jpg'))
    .extract({ left: 994, top: 165, width: 560, height: 560 })
    .resize(400, 400)
    .jpeg({ quality: 92 })
    .toBuffer();
}

/** The same photo through a different camera pipeline — smaller and lossier. */
const recompressed = (buf: Buffer) => sharp(buf).resize(400).jpeg({ quality: 60 }).toBuffer();
/** The head tilted: the frame turned, its corners filled grey as a webcam's would not be, but no matter. */
const rotated = (buf: Buffer, degrees: number) =>
  sharp(buf).rotate(degrees, { background: { r: 128, g: 128, b: 128 } }).jpeg({ quality: 92 }).toBuffer();
const asJpeg = (buf: Buffer) => sharp(buf).jpeg({ quality: 92 }).toBuffer();
const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

/** The upload folder's file names, to see what a request left behind. */
const uploadedFiles = () => new Set(fs.readdirSync(env.uploadDir));
/**
 * Files written since `before` holding exactly these bytes. Compared by
 * content, not by count, so another script uploading at the same moment
 * cannot make a refused capture look kept, or a kept one look refused.
 */
function leftBehind(before: Set<string>, bytes: Buffer): number {
  const hash = sha256(bytes);
  let n = 0;
  for (const name of fs.readdirSync(env.uploadDir)) {
    if (before.has(name)) continue;
    try {
      if (sha256(fs.readFileSync(path.join(env.uploadDir, name))) === hash) n++;
    } catch {
      /* removed meanwhile */
    }
  }
  return n;
}

// ── Liveness fixtures ───────────────────────────────────────────────────────
//
// A camera's burst is stood in for by frames built from the still
// (scripts/lib/faceFixtures.ts — sharp only). A real head turn foreshortens
// one half of the face, which `turnFrames` does; a sweep that starts and
// ends facing the camera is what the ring sees.

/** A head turn over twenty frames: 0 → 1 → 0 → −1 → 0, facing the camera at both ends. */
const SWEEP = Array.from({ length: 20 }, (_, i) => Math.sin((i / 19) * 2 * Math.PI));

/** The still described, and the burst a person turning their head would send with it. */
async function turnBurst(still: Buffer, purpose: 'enrol' | 'clock', turns = SWEEP) {
  const capture = await describeFace(still, { purpose });
  const frames = await turnFrames(still, capture.box.x + capture.box.width / 2, turns);
  return { capture, frames };
}

/** Each frame's reading through the engine's own per-frame reader, as `checkLiveness` takes them. */
async function readingsOf(frames: Buffer[], capture: { box: FaceCapture['box']; image: { width: number } }): Promise<FrameReading[]> {
  const out: FrameReading[] = [];
  for (const frame of frames) {
    const m = await measureFrame(frame, capture.box, capture.image.width);
    if (m) out.push({ ear: m.ear, yaw: m.yaw });
  }
  return out;
}

/** The burst's eyes painted shut on frames 9–11: a still with a blink drawn on it. */
async function paintedBlink(frame: Buffer, capture: { box: FaceCapture['box']; image: { width: number } }): Promise<Buffer[]> {
  const m = await measureFrame(frame, capture.box, capture.image.width);
  if (!m) throw new Error('the frame has no readable landmarks');
  const shut = await eyesShut(frame, [m.leftEye, m.rightEye]);
  return stillFrames(frame, 20).map((f, i) => (i >= 9 && i <= 11 ? shut : f));
}

/** `frame` with somebody else's face pasted over the still's face box — a swap mid-burst. */
async function pastedFace(frame: Buffer, capture: { box: FaceCapture['box']; image: { width: number } }, otherPhoto: Buffer): Promise<Buffer> {
  const other = await describeFace(otherPhoto, { purpose: 'clock' });
  const meta = await sharp(frame).metadata();
  const scale = meta.width! / capture.image.width;
  const b = { x: capture.box.x * scale, y: capture.box.y * scale, width: capture.box.width * scale, height: capture.box.height * scale };
  const left = Math.max(0, Math.round(other.box.x - other.box.width * 0.2));
  const top = Math.max(0, Math.round(other.box.y - other.box.height * 0.2));
  const face = await sharp(otherPhoto)
    .extract({
      left,
      top,
      width: Math.min(other.image.width - left, Math.round(other.box.width * 1.4)),
      height: Math.min(other.image.height - top, Math.round(other.box.height * 1.4)),
    })
    .resize(Math.round(b.width * 1.4), Math.round(b.height * 1.4), { fit: 'fill' })
    .toBuffer();
  return sharp(frame)
    .composite([{ input: face, left: Math.round(b.x - b.width * 0.2), top: Math.round(b.y - b.height * 0.2) }])
    .jpeg({ quality: 80 })
    .toBuffer();
}

/**
 * A challenge of the kind a case needs. `GET /clock/challenge` picks the kind
 * at random, and every ask costs one of the person's twelve knocks a minute,
 * so the cases issue their own — the token is an HMAC over its fields with
 * the API's own secret, which this script holds as it holds the one
 * `signToken` signs with. One case still takes the route's own token, to
 * prove the two agree.
 */
function challengeOf(userId: string, kind: ChallengeKind, now = new Date()): string {
  return issueChallenge(userId, now, kind).challenge;
}

interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

async function api(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<HttpResult> {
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

/** A multipart request, as the Clock page sends a capture: the still, and with the liveness check on, the burst of `frames`. */
async function apiForm(
  token: string,
  path: string,
  image: Buffer,
  fields: Record<string, string> = {},
  fileField = 'photo',
  frames: Buffer[] = [],
): Promise<HttpResult> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  form.set(fileField, new Blob([image], { type: 'image/jpeg' }), 'capture.jpg');
  frames.forEach((frame, i) => form.append('frames', new Blob([frame], { type: 'image/jpeg' }), `frame-${i}.jpg`));
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

// ── The run ──────────────────────────────────────────────────────────────────

async function main() {
  console.log('\nG-CORE HR verification\n');
  await cleanup();
  // The SEEDED approval routes for the run, whatever the install's are.
  await seededRoutes();
  // Leave counts Mon–Sat with the stored holidays out (2026-12-07); the
  // dates below were chosen for a week with none in it.
  await holidaysAside();
  // The liveness check is off until its own section (see RULES_STASH).
  await stashRules();
  await saveHrSettings({ faceLiveness: false });

  const settings = await hrSettings();

  // ══ The working day ══════════════════════════════════════════════════════
  console.log('The working day');

  // An instant on a Manila wall clock — the business's day, whatever the
  // host is set to (until 2026-10-16 this was the host's own clock, and so
  // was the lateness it tested).
  const on = (hhmm: string) => new Date(`2026-09-21T${hhmm}:00+08:00`);

  check('arriving at 08:00 is on time', classifyArrival(on('08:00'), settings).status === 'PRESENT');
  check(
    'arriving inside the 15-minute grace is still on time',
    classifyArrival(on('08:14'), settings).status === 'PRESENT',
  );
  const late = classifyArrival(on('08:45'), settings);
  check(
    'arriving at 08:45 is 30 minutes late, not 45',
    late.status === 'LATE' && late.lateMinutes === 30,
    `got ${late.lateMinutes}`,
  );

  check(
    'a full day deducts the unpaid break',
    workedMinutes(on('08:00'), on('17:00'), settings) === 540 - settings.breakMinutes,
  );
  check(
    'a short visit does not lose an hour to a break nobody took',
    workedMinutes(on('08:00'), on('09:30'), settings) === 90,
  );
  check('clocking out before clocking in is zero, not negative', workedMinutes(on('17:00'), on('08:00'), settings) === 0);
  check(
    "lateness is read on Manila's clock, not the host's: 08:45 in Manila is 00:45 UTC and still 30 minutes late",
    on('08:45').toISOString() === '2026-09-21T00:45:00.000Z' && classifyArrival(on('08:45'), settings).lateMinutes === 30,
    `${on('08:45').toISOString()} → ${classifyArrival(on('08:45'), settings).lateMinutes} (host offset ${new Date().getTimezoneOffset()})`,
  );
  check(
    `undertime is the minutes before ${settings.workEnd} on the same Manila day, and none for a clock-out after midnight`,
    undertimeMinutes(on('16:30'), '2026-09-21', settings) === toMinutes(settings.workEnd) - toMinutes('16:30') &&
      undertimeMinutes(on('17:30'), '2026-09-21', settings) === 0 &&
      undertimeMinutes(new Date('2026-09-22T01:00:00+08:00'), '2026-09-21', settings) === 0,
    `${undertimeMinutes(on('16:30'), '2026-09-21', settings)}`,
  );

  check('a time round-trips through minutes', fromMinutes(toMinutes('17:45')) === '17:45');
  await expectRejection('a malformed time is refused', async () => toMinutes('25:00'), 'not a valid time');

  // ══ Overtime hours ═══════════════════════════════════════════════════════
  console.log('\nOvertime hours');

  check(
    '17:00–21:00 with the dinner break is 3 hours, not 4',
    overtimeHours('17:00', '21:00', true, settings) === 3,
    `got ${overtimeHours('17:00', '21:00', true, settings)}`,
  );
  check(
    'unchecking the break makes the same span 4 hours',
    overtimeHours('17:00', '21:00', false, settings) === 4,
  );
  check(
    'overtime starting after dinner keeps its full hours',
    overtimeHours('19:00', '22:00', true, settings) === 3,
    `got ${overtimeHours('19:00', '22:00', true, settings)}`,
  );
  check(
    'overtime past midnight counts forward, not backward',
    overtimeHours('22:00', '02:00', false, settings) === 4,
    `got ${overtimeHours('22:00', '02:00', false, settings)}`,
  );

  // ══ Leave days ═══════════════════════════════════════════════════════════
  console.log('\nLeave days');

  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const noHolidays = new Set<string>();
  check(
    'Monday to Friday is five days',
    leaveDays(day('2026-09-21'), day('2026-09-25'), null, null, settings, noHolidays) === 5,
  );
  check(
    'a span across a weekend charges the Saturday, never the Sunday',
    leaveDays(day('2026-09-25'), day('2026-09-28'), null, null, settings, noHolidays) === 3,
    `got ${leaveDays(day('2026-09-25'), day('2026-09-28'), null, null, settings, noHolidays)}`,
  );
  check(
    'a Saturday alone is one day',
    leaveDays(day('2026-12-05'), day('2026-12-05'), null, null, settings, noHolidays) === 1,
    `got ${leaveDays(day('2026-12-05'), day('2026-12-05'), null, null, settings, noHolidays)}`,
  );
  check(
    'a holiday inside the span is not charged',
    leaveDays(day('2026-09-21'), day('2026-09-26'), null, null, settings, new Set(['2026-09-23'])) === 5,
    `got ${leaveDays(day('2026-09-21'), day('2026-09-26'), null, null, settings, new Set(['2026-09-23']))}`,
  );
  check(
    'starting at 13:00 on a single day is half a day',
    leaveDays(day('2026-09-21'), day('2026-09-21'), '13:00', null, settings) === 0.5,
    `got ${leaveDays(day('2026-09-21'), day('2026-09-21'), '13:00', null, settings)}`,
  );
  check(
    'finishing at 12:00 on the last day takes half off the end',
    leaveDays(day('2026-09-21'), day('2026-09-22'), null, '12:00', settings) === 1.5,
    `got ${leaveDays(day('2026-09-21'), day('2026-09-22'), null, '12:00', settings)}`,
  );
  await expectRejection(
    'an end date before the start is refused',
    async () => leaveDays(day('2026-09-25'), day('2026-09-21'), null, null, settings),
    'before the start',
  );

  // ══ Fixtures ═════════════════════════════════════════════════════════════

  const workerRole = await makeRole('zzhr_worker', `${TAG} Worker`, [
    'ghr.clock.view_own',
    'ghr.leave.create',
    'ghr.leave.view_own',
    'ghr.overtime.create',
    'ghr.overtime.view_own',
    'ghr.attendance_corrections.create',
    'ghr.attendance_corrections.view_own',
    'ghr.attendance_corrections.edit_own',
  ]);
  const hrRole = await prisma.role.findUnique({ where: { key: 'hr' } });
  if (!hrRole) throw new Error('The seeded HR role is missing — run the seed first');

  const supervisor = await makeUser('ZZ Supervisor', 'sup@verifyhr.local', []);
  const worker = await makeUser('ZZ Worker', 'worker@verifyhr.local', [workerRole.id], supervisor.id);
  // The seeded key (the HR step reads it) and a throwaway copy of HR's rights.
  const hrOfficer = await makeUser('ZZ HR Officer', 'hr@verifyhr.local', (await rolesLike('zzhr_', ['hr'])).map((r) => r.id));

  const employee = await prisma.employee.create({
    data: {
      employeeNo: `${TAG}-001`,
      firstName: 'Zeno',
      lastName: 'Worker',
      userId: worker.id,
      dailyRate: D(1000),
      burdenMultiplier: D(1.4),
    },
  });
  const other = await prisma.employee.create({
    data: { employeeNo: `${TAG}-002`, firstName: 'Zara', lastName: 'Other' },
  });

  const customer = await prisma.customer.create({
    data: { code: `${TAG}-C1`, name: `${TAG} Hospital` },
  });
  const categories = await prisma.costCategory.findMany({ orderBy: { sortOrder: 'asc' } });
  const labour = categories.find((c) => /labor|labour/i.test(c.name)) ?? categories[1] ?? categories[0];

  const costing = await prisma.costing.create({
    data: {
      number: await nextNumber('costing'),
      title: `${TAG} Plant`,
      ownerId: supervisor.id,
      totalCost: D(200_000),
      contractValue: D(250_000),
    },
  });
  const job = await prisma.job.create({
    data: {
      number: await nextNumber('project'),
      name: `${TAG} Plant`,
      customerId: customer.id,
      costingId: costing.id,
      createdById: supervisor.id,
      projectManagerId: supervisor.id,
      contractValue: D(250_000),
      costEntries: {
        create: [
          {
            costCategoryId: labour.id,
            state: 'BUDGETED',
            amount: D(200_000),
            sourceType: 'costing',
            sourceNumber: costing.number,
          },
        ],
      },
    },
  });

  // ══ Face matching ════════════════════════════════════════════════════════
  console.log('\nFace matching');

  check('the same descriptor is distance zero', faceDistance(descriptor(1), descriptor(1)) === 0);
  check(
    'two different faces are further apart than two captures of one face',
    faceDistance(descriptor(1), descriptor(2)) > faceDistance(descriptor(1), descriptor(1, 0.02)),
  );

  /** A sample described by the engine this server runs — the only kind the clock compares with. */
  const currentSample = (employeeId: string, d: number[]) =>
    prisma.faceEnrollment.create({
      data: { employeeId, descriptor: d as unknown as Prisma.InputJsonValue, engine: FACE_ENGINE },
    });
  const decide = (m: { own: number | null; nearestOther: { employeeId: string; name: string; distance: number } | null; threshold: number }) =>
    decideFace({ own: m.own, nearestOther: m.nearestOther, threshold: m.threshold, margin: FACE_MARGIN });
  const verdict = (d: ReturnType<typeof decideFace>) => (d.ok ? 'ok' : d.reason);

  // Enrolment against another employee's face (2026-10-19): the same face is
  // refused; a look-alike (a relative) is taken as a first sample or when it
  // sits the margin nearer its owner's samples, refused when it does not.
  check(
    'enrolment refuses the same face, takes a look-alike, and refuses a look-alike sample that sits nearer the colleague',
    enrolCollision(null, 0.3, 0.55) === 'same_face' &&
      enrolCollision(0.1, 0.5, 0.55) === 'same_face' &&
      enrolCollision(null, 0.52, 0.55) === 'lookalike' &&
      enrolCollision(0.3, 0.58, 0.55) === 'lookalike' &&
      enrolCollision(0.55, 0.58, 0.55) === 'too_close' &&
      enrolCollision(null, 0.61, 0.55) === null &&
      enrolCollision(null, null, 0.55) === null,
    [enrolCollision(null, 0.3, 0.55), enrolCollision(null, 0.52, 0.55), enrolCollision(0.55, 0.58, 0.55)].join(' '),
  );

  // HR says two faces are two people (2026-11-28, GT-HT-2026-0046): after an
  // enrolment refused as a colleague's face, HR may let the person enrol
  // beside that colleague for a week — never below the floor, never on
  // one's own record, never unasked.
  {
    const twin = await prisma.employee.create({ data: { firstName: `${TAG} Twin`, lastName: 'Lookalike' } });
    const refusal = (distance: number) =>
      prisma.auditLog.create({
        data: {
          entityType: 'employee',
          entityId: employee.id,
          action: 'REJECTED',
          summary: `${TAG} face collision`,
          after: { faceEnrolRefusal: 'collision', nearestOther: { employeeId: twin.id, name: `${TAG} Twin`, distance } } as unknown as Prisma.InputJsonValue,
        },
      });
    const hrTok = signToken(hrOfficer.id, hrOfficer.email);
    const workerTok = signToken(worker.id, worker.email);
    try {
      await refusal(0.487);
      const seen = await api(hrTok, 'GET', `/clock/enrollments?employeeId=${employee.id}`);
      const col = seen.body.collision as { otherId?: string; canAllow?: boolean; allowedUntil?: string | null } | undefined;
      const stranger = await api(workerTok, 'POST', '/clock/enrollments/lookalike', { employeeId: employee.id, otherEmployeeId: twin.id });
      const wrong = await api(hrTok, 'POST', '/clock/enrollments/lookalike', { employeeId: employee.id, otherEmployeeId: employee.id });
      const ok = await api(hrTok, 'POST', '/clock/enrollments/lookalike', { employeeId: employee.id, otherEmployeeId: twin.id });
      const allowed = await lookalikeAllowed(employee.id, twin.id);
      const after = await api(hrTok, 'GET', `/clock/enrollments?employeeId=${employee.id}`);
      await refusal(0.35);
      const tooClose = await api(hrTok, 'POST', '/clock/enrollments/lookalike', { employeeId: employee.id, otherEmployeeId: twin.id });
      check(
        'HR may say a face refused as a colleague’s is another person — a week’s leave to enrol beside them; nobody else may, nor for a pair under the floor',
        seen.status === 200 &&
          col?.otherId === twin.id &&
          col?.canAllow === true &&
          col?.allowedUntil === null &&
          stranger.status === 403 &&
          wrong.status === 400 &&
          ok.status === 200 &&
          !!allowed &&
          !!(after.body.collision as { allowedUntil?: string } | undefined)?.allowedUntil &&
          tooClose.status === 400,
        `seen ${seen.status} ${JSON.stringify(col)} stranger ${stranger.status} wrong ${wrong.status} ok ${ok.status} allowed ${!!allowed} tooClose ${tooClose.status}`,
      );
    } finally {
      await prisma.auditLog.deleteMany({ where: { entityId: employee.id, summary: { contains: TAG } } });
      await prisma.auditLog.deleteMany({ where: { entityId: employee.id, summary: { startsWith: 'HR confirmed this face' } } });
      const row = await prisma.setting.findUnique({ where: { key: 'face.lookalikesAllowed' } });
      const entries = ((row?.value as { entries?: { employeeId: string }[] } | null)?.entries ?? []).filter((e) => e.employeeId !== employee.id);
      if (row) await prisma.setting.update({ where: { key: 'face.lookalikesAllowed' }, data: { value: { entries } as unknown as Prisma.InputJsonValue } });
      await prisma.employee.delete({ where: { id: twin.id } });
    }
  }

  await currentSample(employee.id, descriptor(1));

  const hit = await matchFace(descriptor(1, 0.02), employee.id);
  check(
    'a fresh capture of an enrolled face matches its owner',
    hit.best?.employeeId === employee.id && hit.own != null && hit.own < hit.threshold,
    `own ${hit.own?.toFixed(3)} vs threshold ${hit.threshold}`,
  );
  check('and the decision accepts it', verdict(decide(hit)) === 'ok', verdict(decide(hit)));

  const miss = await matchFace(descriptor(9), employee.id);
  check(
    'a stranger does not match anyone under the threshold, and is refused as not recognised',
    (miss.own == null || miss.own > miss.threshold) && verdict(decide(miss)) === 'not_recognised',
    `own ${miss.own?.toFixed(3)} vs threshold ${miss.threshold}: ${verdict(decide(miss))}`,
  );

  /*
    LEGACY samples — another engine's, or none recorded — take no part. The
    same photo through two pipelines lands ~0.1 apart, so comparing a capture
    with an old descriptor measures the pipelines as much as the faces. Here
    the colleague's legacy rows are an EXACT copy of the face, and still the
    owner is matched as though they were not there.
  */
  await prisma.faceEnrollment.createMany({
    data: [
      { employeeId: other.id, descriptor: descriptor(1) as unknown as Prisma.InputJsonValue },
      { employeeId: other.id, descriptor: descriptor(1) as unknown as Prisma.InputJsonValue, engine: 'tiny-legacy-0' },
    ],
  });
  const withLegacy = await matchFace(descriptor(1, 0.02), employee.id);
  check(
    "another person's legacy samples are ignored by matching, even an exact copy of the face",
    withLegacy.nearestOther?.employeeId !== other.id && verdict(decide(withLegacy)) === 'ok',
    `nearest other ${withLegacy.nearestOther?.name ?? 'none'}: ${verdict(decide(withLegacy))}`,
  );
  const legacyOnly = await matchFace(descriptor(1), other.id);
  check(
    'a person whose only samples are legacy has no distance of their own — their face is not matched at all',
    legacyOnly.own === null,
    `own ${legacyOnly.own}`,
  );
  check(
    "and that face, claimed on their account, is the enrolled colleague's: not this account",
    verdict(decide(legacyOnly)) === 'not_this_account' && legacyOnly.nearestOther?.employeeId === employee.id,
    verdict(decide(legacyOnly)),
  );
  await prisma.faceEnrollment.deleteMany({ where: { employeeId: other.id } });

  // A near-duplicate enrolment is the ambiguity the clock route has to catch.
  await currentSample(other.id, descriptor(1, 0.03));
  const ambiguous = await matchFace(descriptor(1, 0.015), employee.id);
  check(
    'two similar enrolments are reported as nearly equal, not silently resolved',
    !!ambiguous.nearestOther && ambiguous.own != null && Math.abs(ambiguous.nearestOther.distance - ambiguous.own) < FACE_MARGIN,
    `own ${ambiguous.own?.toFixed(4)}, other ${ambiguous.nearestOther?.distance.toFixed(4)}`,
  );
  check(
    'and the clock refuses to pick between them — neither person is accepted',
    !decide(ambiguous).ok && !decide(await matchFace(descriptor(1, 0.015), other.id)).ok,
  );
  await prisma.faceEnrollment.deleteMany({ where: { employeeId: other.id } });

  const alone = await matchFace(descriptor(1, 0.02), employee.id);
  check('the match is accepted again once the duplicate is removed', decide(alone).ok);

  // ── The decision, at its edges ───────────────────────────────────────────
  //
  // decideFace() is pure. Threshold 0.55 and the 0.05 margin; both edges are
  // inclusive — exactly the threshold passes, a lead of exactly the margin
  // passes — and 0.45 − 0.40 must not lose to floating point.
  console.log('\nThe face decision (decideFace)');
  const rival = (distance: number) => ({ employeeId: 'zz-other', name: 'ZZ Colleague', distance });
  const edge = (own: number | null, near: ReturnType<typeof rival> | null) =>
    verdict(decideFace({ own, nearestOther: near, threshold: 0.55, margin: FACE_MARGIN }));
  const decisions: [string, number | null, ReturnType<typeof rival> | null, string][] = [
    ['accepted: within the threshold, nobody else near', 0.4, null, 'ok'],
    ['accepted at exactly the threshold', 0.55, null, 'ok'],
    ['accepted: a lead of exactly the margin (0.45 against 0.40)', 0.4, rival(0.45), 'ok'],
    ['accepted: a colleague far behind does not get in the way', 0.3, rival(0.9), 'ok'],
    ['not recognised: just over the threshold, nobody near', 0.5501, null, 'not_recognised'],
    ['not recognised: no samples of their own and nobody near', null, null, 'not_recognised'],
    ['not recognised: over the threshold, the nearest colleague just over it too', 0.7, rival(0.5501), 'not_recognised'],
    ['unsure: a lead just short of the margin', 0.4, rival(0.4499), 'unsure'],
    ['unsure: a dead heat', 0.4, rival(0.4), 'unsure'],
    ['unsure: a colleague within the margin, though over the threshold', 0.54, rival(0.56), 'unsure'],
    ['not this account: a colleague nearer than the owner, both within', 0.45, rival(0.4), 'not_this_account'],
    ['not this account: the owner over the threshold, a colleague within', 0.7, rival(0.5), 'not_this_account'],
    ['not this account: the colleague at exactly the threshold', 0.6, rival(0.55), 'not_this_account'],
    ['not this account: no samples of their own, a colleague within', null, rival(0.3), 'not_this_account'],
  ];
  for (const [label, own, near, want] of decisions) {
    const got = edge(own, near);
    check(`decideFace — ${label}`, got === want, `got ${got}`);
  }

  // ── The quality gates ────────────────────────────────────────────────────
  //
  // faceQualityProblem() is pure too. Enrolment is strict (a sample is what
  // everybody is measured against); the clock refuses only what makes a
  // descriptor unreliable; re-deriving a stored sample has no gate at all.
  console.log('\nThe capture quality gates');
  const SMALL = 'Come closer to the camera — your face is too small in the picture.';
  const DARK = 'It is too dark to see your face clearly — face the light, or turn a light on.';
  const TURNED = 'Look straight at the camera.';
  const goodQuality: FaceQuality = {
    score: 0.95,
    eyeDistance: 90,
    brightness: 120,
    yaw: 0.05,
    tilt: 1,
    levelled: false,
    contrastRetry: false,
    frameScale: 1,
  };
  const q = (patch: Partial<FaceQuality>): FaceQuality => ({ ...goodQuality, ...patch });
  const gate = (patch: Partial<FaceQuality>, purpose: 'enrol' | 'clock' | 'rederive') =>
    faceQualityProblem(q(patch), purpose);
  check(
    'a good capture passes both gates',
    gate({}, 'enrol') === null && gate({}, 'clock') === null,
  );
  check(
    'a dim face (luma 30) is refused for enrolment as too dark, and passed at the clock',
    gate({ brightness: 30 }, 'enrol') === DARK && gate({ brightness: 30 }, 'clock') === null,
    String(gate({ brightness: 30 }, 'enrol')),
  );
  check('a face nearly black (luma 10) is refused at the clock too', gate({ brightness: 10 }, 'clock') === DARK);
  check(
    'eyes 30 px apart are too small to enrol, and fine at the clock; 15 px is too small for either',
    gate({ eyeDistance: 30 }, 'enrol') === SMALL && gate({ eyeDistance: 30 }, 'clock') === null && gate({ eyeDistance: 15 }, 'clock') === SMALL,
  );
  check(
    'the size is judged on the pixels the nets saw: 50 px in a frame shrunk by a third is 37.5, too small to enrol',
    gate({ eyeDistance: 50, frameScale: 4 / 3 }, 'enrol') === SMALL && gate({ eyeDistance: 50 }, 'enrol') === null,
  );
  check(
    'a head turned well aside (yaw 0.45) is refused for enrolment, passed at the clock; past 0.6 the clock refuses it too',
    gate({ yaw: -0.45 }, 'enrol') === TURNED && gate({ yaw: -0.45 }, 'clock') === null && gate({ yaw: 0.7 }, 'clock') === TURNED,
  );
  check(
    'a tilted sample enrols only when it was levelled, and never past 20°',
    gate({ tilt: 8, levelled: true }, 'enrol') === null &&
      /upright/.test(String(gate({ tilt: 8, levelled: false }, 'enrol'))) &&
      /upright/.test(String(gate({ tilt: 25, levelled: true }, 'enrol'))),
  );
  check(
    'at the clock a levelled tilt passes at any angle; an unlevelled one past 15° does not',
    gate({ tilt: 25, levelled: true }, 'clock') === null && /upright/.test(String(gate({ tilt: 20, levelled: false }, 'clock'))),
  );
  check(
    'a low detector confidence (0.6) is refused for enrolment only',
    /could not see your face clearly/.test(String(gate({ score: 0.6 }, 'enrol'))) && gate({ score: 0.6 }, 'clock') === null,
  );
  check(
    're-deriving a stored sample has no gate: the photo was accepted when it was taken',
    gate({ eyeDistance: 10, brightness: 5, yaw: 0.9, tilt: 40, score: 0.3 }, 'rederive') === null,
  );

  // ── The detector, on real photographs ──────────────────────────────────
  console.log('\nThe face engine, on real photographs');

  await expectRejection(
    'describing a face without saying why (clock, enrol or rederive) is a programming error',
    () => describeFace(webcamPhoto(), {} as { purpose: 'clock' }),
    'needs a purpose',
  );

  const blank = await sharp({
    create: { width: 480, height: 640, channels: 3, background: { r: 120, g: 130, b: 140 } },
  })
    .jpeg()
    .toBuffer();
  await expectRejection(
    'a photo with no face in it is refused',
    () => describeFace(blank, { purpose: 'clock' }),
    'no face was found',
  );

  // Two people in frame is how you would clock in a colleague who is not
  // there. Picking the largest face would make that work — and a frame with
  // several faces is never retried.
  await expectRejection(
    'a photo with more than one face in it is refused',
    () => describeFace(sample('sample1.jpg'), { purpose: 'clock' }),
    'faces are in that photo',
  );

  const personA = await describeFace(webcamPhoto(), { purpose: 'enrol' });
  const personB = await describeFace(await personBPhoto(), { purpose: 'enrol' });
  check('a real photograph yields 128 floats', personA.descriptor.length === 128);
  check('the detector reports its confidence', personA.score > 0.5, `score ${personA.score}`);
  check(
    'and how good a capture it was: eye distance, brightness, turn and tilt, none of it rescued',
    personA.quality.eyeDistance > 45 &&
      personA.quality.brightness > 45 &&
      Math.abs(personA.quality.yaw) < 0.35 &&
      typeof personA.quality.tilt === 'number' &&
      personA.quality.contrastRetry === false &&
      faceQualityProblem(personA.quality, 'enrol') === null,
    JSON.stringify(personA.quality),
  );
  check(
    'the second fixture is a single, enrollable face of somebody else',
    faceQualityProblem(personB.quality, 'enrol') === null,
    JSON.stringify(personB.quality),
  );

  const personAAgain = await describeFace(await recompressed(webcamPhoto()), { purpose: 'clock' });
  const sameDistance = faceDistance(personA.descriptor, personAAgain.descriptor);
  const differentDistance = faceDistance(personA.descriptor, personB.descriptor);
  check(
    'the same face through a smaller, lossier capture still matches',
    sameDistance < FACE_DEFAULT_THRESHOLD,
    `distance ${sameDistance.toFixed(3)} vs threshold ${FACE_DEFAULT_THRESHOLD}`,
  );
  check(
    'two different people are further apart than the threshold',
    differentDistance > FACE_DEFAULT_THRESHOLD,
    `distance ${differentDistance.toFixed(3)} vs threshold ${FACE_DEFAULT_THRESHOLD}`,
  );
  check(
    'and the gap between the two is wide, not marginal',
    differentDistance - sameDistance > 0.25,
    `same ${sameDistance.toFixed(3)}, different ${differentDistance.toFixed(3)}`,
  );

  /*
    Levelling. face-api crops the descriptor's face along the landmarks but
    never turns it, so a tilted head used to read as a somewhat different
    face — the benchmark's main source of wrong-account matches. The engine
    now turns the frame until the eyes are level and describes it again.
  */
  const tilted = await describeFace(await rotated(webcamPhoto(), 12), { purpose: 'clock' });
  const tiltedDistance = faceDistance(personA.descriptor, tilted.descriptor);
  check(
    'a head tilted 12° is levelled before it is described',
    tilted.quality.levelled === true && Math.abs(tilted.quality.tilt) >= 3,
    JSON.stringify(tilted.quality),
  );
  check(
    'and still matches its upright self under the threshold',
    tiltedDistance < FACE_DEFAULT_THRESHOLD,
    `distance ${tiltedDistance.toFixed(3)}`,
  );
  check(
    'while somebody else stays over it',
    faceDistance(tilted.descriptor, personB.descriptor) > FACE_DEFAULT_THRESHOLD,
    `distance ${faceDistance(tilted.descriptor, personB.descriptor).toFixed(3)}`,
  );

  // The enrolment gate on real frames, and the clock's leniency.
  const far = await describeFace(await sharp(webcamPhoto()).resize(240).jpeg({ quality: 92 }).toBuffer(), {
    purpose: 'enrol',
  });
  check(
    'a small, far-away copy is refused for enrolment with the size message',
    faceQualityProblem(far.quality, 'enrol') === SMALL,
    `${faceQualityProblem(far.quality, 'enrol')} ${JSON.stringify(far.quality)}`,
  );
  check(
    'the clock lets the same frame through, and it still matches its owner',
    faceQualityProblem(far.quality, 'clock') === null && faceDistance(personA.descriptor, far.descriptor) < FACE_DEFAULT_THRESHOLD,
    `distance ${faceDistance(personA.descriptor, far.descriptor).toFixed(3)}`,
  );
  const glare = await describeFace(await sharp(webcamPhoto()).linear(2.4, 0).jpeg({ quality: 92 }).toBuffer(), {
    purpose: 'enrol',
  });
  check(
    'a face washed out by glare is refused for enrolment, passed at the clock',
    /too much light/.test(String(faceQualityProblem(glare.quality, 'enrol'))) && faceQualityProblem(glare.quality, 'clock') === null,
    `${faceQualityProblem(glare.quality, 'enrol')} (luma ${glare.quality.brightness})`,
  );

  /*
    The contrast retry: a dark office is the commonest reason the detector
    sees nothing, so the clock — and only the clock — tries once more on a
    contrast-stretched copy when the plain pass found no face. An enrolment
    sample is never rescued that way, nor is a stored photo re-derived.
  */
  const dark = await sharp(webcamPhoto()).linear(0.3, 0).jpeg({ quality: 92 }).toBuffer();
  await expectRejection(
    'a dark frame finds no face for enrolment — a sample is never rescued by stretching the contrast',
    () => describeFace(dark, { purpose: 'enrol' }),
    'no face was found',
  );
  await expectRejection(
    'nor when a stored photo is re-derived',
    () => describeFace(dark, { purpose: 'rederive' }),
    'no face was found',
  );
  const darkAtTheDoor = await describeFace(dark, { purpose: 'clock' });
  check(
    "at the clock the contrast retry finds it, says so, and reports the room's darkness, not the stretched copy's",
    darkAtTheDoor.quality.contrastRetry === true && darkAtTheDoor.quality.brightness < 45,
    JSON.stringify(darkAtTheDoor.quality),
  );
  check(
    'and the rescued capture passes the clock gate and matches its owner',
    faceQualityProblem(darkAtTheDoor.quality, 'clock') === null &&
      faceDistance(personA.descriptor, darkAtTheDoor.descriptor) < FACE_DEFAULT_THRESHOLD,
    `distance ${faceDistance(personA.descriptor, darkAtTheDoor.descriptor).toFixed(3)}`,
  );

  // The whole pipeline: enrol from a photo, then recognise a later capture.
  await prisma.faceEnrollment.deleteMany({ where: { employeeId: { in: [employee.id, other.id] } } });
  await currentSample(employee.id, personA.descriptor);
  await currentSample(other.id, personB.descriptor);

  const recognised = await matchFace(personAAgain.descriptor, employee.id);
  check(
    'a later capture of an enrolled person is recognised as them',
    recognised.best?.employeeId === employee.id && recognised.own != null && recognised.own < recognised.threshold,
    `matched ${recognised.best?.name} at ${recognised.best?.distance.toFixed(3)}`,
  );
  check(
    'and accepted: the other enrolled person is far behind, not a tie',
    decide(recognised).ok && !!recognised.nearestOther && recognised.nearestOther.distance - recognised.own! > FACE_MARGIN,
    `gap ${((recognised.nearestOther?.distance ?? 0) - (recognised.own ?? 0)).toFixed(3)}`,
  );

  const strangerAtTheDoor = await matchFace(personB.descriptor, employee.id);
  check(
    "the other person's face on the first person's account is refused as not this account",
    verdict(decide(strangerAtTheDoor)) === 'not_this_account' && strangerAtTheDoor.nearestOther?.employeeId === other.id,
    `${verdict(decide(strangerAtTheDoor))}, nearest other ${strangerAtTheDoor.nearestOther?.name}`,
  );
  check(
    'and on their own account it is accepted',
    decide(await matchFace(personB.descriptor, other.id)).ok,
  );
  await prisma.faceEnrollment.deleteMany({ where: { employeeId: { in: [employee.id, other.id] } } });

  // One face at a time, and only a few waiting: the engine is WebAssembly on
  // the API's own thread. Ten captures at once — the eight that fit are
  // described, the rest are told the clock is busy; the boot-time
  // re-derivation always waits its turn.
  const small = await sharp(webcamPhoto()).resize(320).jpeg({ quality: 85 }).toBuffer();
  const rush = await Promise.allSettled(Array.from({ length: 10 }, () => describeFace(small, { purpose: 'clock' })));
  const busy = rush.filter(
    (r) => r.status === 'rejected' && (r.reason as { status?: number }).status === 429 && /busy/.test(String((r.reason as Error).message)),
  ).length;
  const queuedRederive = await Promise.allSettled([
    ...Array.from({ length: 8 }, () => describeFace(small, { purpose: 'clock' })),
    describeFace(small, { purpose: 'rederive' }),
  ]);
  check(
    'the face engine describes one capture at a time with at most eight waiting: the rest are a 429, never a pile-up',
    rush.filter((r) => r.status === 'fulfilled').length === 8 && busy === 2,
    rush.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as { status?: number }).status)).join(','),
  );
  check(
    'and the re-derivation is never turned away — it waits its turn',
    queuedRederive[8].status === 'fulfilled',
    queuedRederive.map((r) => r.status).join(','),
  );

  // ══ Re-deriving legacy samples ═══════════════════════════════════════════
  //
  // A sample described by an older engine is LEGACY: it is never compared
  // with a new capture. At boot the API describes every legacy sample again
  // from its photo — rederiveFaceSamples() — so an upgrade sends nobody back
  // to the camera if their photo is still on disk.
  console.log('\nRe-deriving legacy samples');
  {
    /** A stored file as the upload route would have left it, filed under the worker. */
    const storedPhoto = async (bytes: Buffer | null, fileName: string) => {
      const storedName = `zzhr-${crypto.randomBytes(8).toString('hex')}.jpg`;
      if (bytes) fs.writeFileSync(path.join(env.uploadDir, storedName), bytes);
      return prisma.attachment.create({
        data: {
          entityType: 'face_enrollment',
          entityId: employee.id,
          fileName,
          storedName,
          mimeType: 'image/jpeg',
          size: bytes?.length ?? 0,
          uploadedById: worker.id,
        },
      });
    };
    const legacy = (photoPath: string | null, engine: string | null) =>
      prisma.faceEnrollment.create({
        data: {
          employeeId: employee.id,
          // An older engine's numbers: nothing like what the new one says.
          descriptor: descriptor(5) as unknown as Prisma.InputJsonValue,
          engine,
          photoPath,
        },
      });

    // Legacy rows that are not this script's are re-derived too (the API
    // would do the same at its next boot); only a run that touched nothing
    // else leaves no audit row behind.
    const foreign = await prisma.faceEnrollment.count({
      where: {
        OR: [{ engine: null }, { engine: { not: FACE_ENGINE } }],
        photoPath: { not: null },
        employeeId: { notIn: [employee.id] },
      },
    });
    const rederiveStarted = new Date();

    const goodPhoto = await storedPhoto(webcamPhoto(), 'legacy-good.png');
    const groupPhoto = await storedPhoto(sample('sample1.jpg'), 'legacy-group.jpg');
    const lostPhoto = await storedPhoto(null, 'legacy-lost.jpg');
    const recoverable = await legacy(goodPhoto.id, null);
    const crowded = await legacy(groupPhoto.id, 'tiny-legacy-0');
    const noPhoto = await legacy(null, null);
    const fileGone = await legacy(lostPhoto.id, null);

    // A stricter threshold for this section: re-derivation refuses a face within
    // the threshold plus the margin of ANOTHER employee's samples, and on an
    // install with real people enrolled the demo's webcam face may sit near one
    // (the laptop's nearest is 0.62, against 0.55 + 0.05). The section's own
    // collision — the same face on a second employee — is ~0 apart either way.
    const rederiveThreshold = (await hrSettings()).faceThreshold;
    await saveHrSettings({ faceThreshold: 0.5 });
    const run = await rederiveFaceSamples();
    const [recoverableAfter, crowdedAfter, noPhotoAfter, fileGoneAfter] = await Promise.all(
      [recoverable, crowded, noPhoto, fileGone].map((r) => prisma.faceEnrollment.findUnique({ where: { id: r.id } })),
    );
    const recomputedDescriptor = (recoverableAfter?.descriptor ?? []) as number[];
    check(
      'a legacy sample whose photo is on disk is described again under the current engine, with its quality',
      recoverableAfter?.engine === FACE_ENGINE &&
        typeof (recoverableAfter.quality as { eyeDistance?: unknown } | null)?.eyeDistance === 'number' &&
        faceDistance(recomputedDescriptor, personA.descriptor) < 1e-6,
      `${recoverableAfter?.engine} ${faceDistance(recomputedDescriptor, personA.descriptor)}`,
    );
    const crowdedQuality = crowdedAfter?.quality as { rederiveFailed?: string; engine?: string } | null;
    check(
      'one whose photo holds several faces keeps its old engine and records why, against this engine',
      crowdedAfter?.engine === 'tiny-legacy-0' &&
        /faces are in that photo/.test(String(crowdedQuality?.rederiveFailed)) &&
        crowdedQuality?.engine === FACE_ENGINE,
      JSON.stringify(crowdedAfter?.quality),
    );
    check(
      'one with no photo, or whose file is gone from disk, stays exactly as it was',
      noPhotoAfter?.engine === null && noPhotoAfter.quality === null && fileGoneAfter?.engine === null && fileGoneAfter.quality === null,
    );
    check(
      'the run reports what it did',
      run.recomputed >= 1 && run.failed >= 1,
      JSON.stringify(run),
    );
    const rederiveAudit = await prisma.auditLog.findMany({
      where: { entityType: 'setting', entityId: 'hr.rules', at: { gte: rederiveStarted }, summary: { contains: 're-derived' } },
    });
    check('and leaves one audit row saying so', rederiveAudit.length === 1, `${rederiveAudit.length} row(s)`);

    const again = await rederiveFaceSamples();
    const crowdedAgain = await prisma.faceEnrollment.findUnique({ where: { id: crowded.id } });
    check(
      'a second run changes nothing — a photo that failed is not retried under the same engine',
      again.recomputed === 0 && again.failed === 0 && JSON.stringify(crowdedAgain?.quality) === JSON.stringify(crowdedAfter?.quality),
      JSON.stringify(again),
    );
    const afterUpgrade = await matchFace(personAAgain.descriptor, employee.id);
    check(
      'and the re-derived sample matches a new capture of its owner',
      afterUpgrade.own != null && afterUpgrade.own < afterUpgrade.threshold,
      `own ${afterUpgrade.own?.toFixed(3)}`,
    );

    // The same face's old sample on ANOTHER person: re-deriving it without the
    // collision check enrolment applies would let one face open two accounts.
    const twinPhoto = await storedPhoto(webcamPhoto(), 'legacy-twin.png');
    const twin = await prisma.faceEnrollment.create({
      data: {
        employeeId: other.id,
        descriptor: descriptor(6) as unknown as Prisma.InputJsonValue,
        engine: null,
        photoPath: twinPhoto.id,
      },
    });
    const third = await rederiveFaceSamples();
    const twinAfter = await prisma.faceEnrollment.findUnique({ where: { id: twin.id } });
    const twinQuality = twinAfter?.quality as { rederiveFailed?: string } | null;
    check(
      "a legacy sample that comes out as another employee's face is not taken into use — and its reason names nobody",
      third.failed === 1 &&
        twinAfter?.engine === null &&
        /too close to another employee/i.test(String(twinQuality?.rederiveFailed)) &&
        !/Zeno|Worker/.test(String(twinQuality?.rederiveFailed)),
      `${JSON.stringify(third)} ${JSON.stringify(twinAfter?.quality)}`,
    );
    await saveHrSettings({ faceThreshold: rederiveThreshold });
    const rederiveAudits = await prisma.auditLog.findMany({
      where: { entityType: 'setting', entityId: 'hr.rules', at: { gte: rederiveStarted }, summary: { contains: 're-derived' } },
    });

    // An account photo that IS a sample's capture (every enrolment before the
    // separation made it so) becomes a small picture of its own at boot.
    const separationStarted = new Date();
    await prisma.user.update({ where: { id: worker.id }, data: { photoPath: goodPhoto.id } });
    const separated = await separateAccountPhotos();
    const workerPhoto = await prisma.user.findUnique({ where: { id: worker.id }, select: { photoPath: true } });
    const avatar = workerPhoto?.photoPath
      ? await prisma.attachment.findUnique({ where: { id: workerPhoto.photoPath } })
      : null;
    const avatarSize = avatar ? await sharp(fs.readFileSync(attachmentPath(avatar.storedName))).metadata() : null;
    check(
      "an account photo that is a face sample's capture becomes a 96-pixel picture of its own, the capture left with its sample",
      separated >= 1 &&
        avatar?.entityType === 'user' &&
        avatar.entityId === worker.id &&
        avatarSize?.width === 96 &&
        avatarSize.height === 96 &&
        (avatar.caption ?? '').includes(recoverable.id) &&
        !!(await prisma.attachment.findUnique({ where: { id: goodPhoto.id } })),
      `${separated} ${avatar?.entityType} ${avatarSize?.width}x${avatarSize?.height} ${avatar?.caption}`,
    );
    check('and a second run finds nothing left to separate', (await separateAccountPhotos()) === 0);
    await prisma.user.update({ where: { id: worker.id }, data: { photoPath: null } });
    if (avatar) await deleteAttachment(avatar.id);

    await prisma.faceEnrollment.deleteMany({ where: { employeeId: { in: [employee.id, other.id] } } });
    for (const a of [goodPhoto, groupPhoto, lostPhoto, twinPhoto]) await deleteAttachment(a.id);
    if (foreign === 0) await prisma.auditLog.deleteMany({ where: { id: { in: rederiveAudits.map((r) => r.id) } } });
    if (separated === 1) {
      await prisma.auditLog.deleteMany({
        where: { entityType: 'setting', at: { gte: separationStarted }, summary: { startsWith: 'Account photos separated' } },
      });
    }
  }

  // ══ Liveness: the verdict, the challenge and the fixtures ═══════════════
  //
  // A live person is told from a picture of one by a challenge — blink once,
  // or turn the head — verified from a burst of frames (shared/liveness.ts,
  // 2026-10-10). The verdict is pure and is checked on made-up readings
  // first; the challenge token is checked without the API; then the fixtures
  // built from the webcam still go through the engine's own per-frame
  // reader. Two of those fixtures are NEGATIVE by design: a sheared picture
  // is not a turn, and painted lids are not a blink — the landmark net
  // regularises both onto the faces it knows, which is what keeps a flat
  // picture waggled about, or drawn on, from passing.
  console.log('\nLiveness: the verdict, the challenge and the fixtures');
  {
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    const reasonOf = (v: ReturnType<typeof livenessVerdict>) => (v.ok ? 'ok' : v.reason);
    // Six points round an eye `w` wide whose lids open `h`: the ratio is h / w.
    const eye = (w: number, h: number) => [
      { x: 0, y: 0 },
      { x: w / 3, y: -h / 2 },
      { x: (2 * w) / 3, y: -h / 2 },
      { x: w, y: 0 },
      { x: (2 * w) / 3, y: h / 2 },
      { x: w / 3, y: h / 2 },
    ];
    check(
      "the eye aspect ratio is the lids' opening over the eye's width — 0.3 open, 0.1 nearly shut — and scale-free",
      near(eyeAspectRatio(eye(10, 3)), 0.3) && near(eyeAspectRatio(eye(100, 30)), 0.3) && near(eyeAspectRatio(eye(10, 1)), 0.1),
      `${eyeAspectRatio(eye(10, 3))} ${eyeAspectRatio(eye(100, 30))} ${eyeAspectRatio(eye(10, 1))}`,
    );
    check('fewer than six points, or an eye with no width, is 0 — never NaN', eyeAspectRatio([]) === 0 && eyeAspectRatio(eye(0, 0)) === 0);

    const open = (n: number, yaw = -0.05): FrameReading[] => Array.from({ length: n }, () => ({ ear: 0.3, yaw }));
    /** Open eyes with a blink at `at`: the lids half way on either side of it, `shut` at it. */
    const blinkAt = (n: number, at: number, shut = 0.12): FrameReading[] =>
      open(n).map((r, i) => ({ ...r, ear: i === at ? shut : i === at - 1 || i === at + 1 ? (0.3 + shut) / 2 : r.ear }));
    check('a blink — open 0.30, shut 0.12, open 0.30 — passes the blink verdict', livenessVerdict('blink', blinkAt(12, 6)).ok);
    check(
      'the eyes must be seen open in two frames before and two after the blink: a blink in the second or the second-last frame is no blink',
      reasonOf(livenessVerdict('blink', blinkAt(12, 1))) === 'no_blink' && reasonOf(livenessVerdict('blink', blinkAt(12, 10))) === 'no_blink',
    );
    check(
      `the lids must close past ${BLINK_RATIO} of the open eye: a dip to 0.25 (painted lids reach 0.82 at best) is no blink`,
      reasonOf(livenessVerdict('blink', blinkAt(12, 6, 0.25))) === 'no_blink' && reasonOf(livenessVerdict('blink', blinkAt(12, 6, 0.2))) === 'ok',
    );
    check(
      `fewer than ${MIN_FRAMES} readable frames is too_few_frames — a reading without a number does not count`,
      reasonOf(livenessVerdict('blink', blinkAt(7, 3))) === 'too_few_frames' &&
        reasonOf(livenessVerdict('turn', [...open(7), { ear: NaN, yaw: 0 }, { ear: 0.3, yaw: NaN }])) === 'too_few_frames',
    );
    check(
      'a series that neither blinks nor moves — a photo held still — is not_live for both kinds, and so is one jittering under the still limits',
      reasonOf(livenessVerdict('blink', open(12))) === 'not_live' &&
        reasonOf(livenessVerdict('turn', open(12))) === 'not_live' &&
        reasonOf(livenessVerdict('turn', open(12).map((r, i) => ({ ear: r.ear + (i % 2 ? 0.009 : -0.009), yaw: r.yaw + (i % 3 ? 0.009 : -0.009) })))) === 'not_live',
    );
    check(
      "a live face's jitter with no blink is no_blink, not not_live — the person was there and did not do what was asked",
      reasonOf(livenessVerdict('blink', open(12).map((r, i) => ({ ...r, ear: r.ear + (i % 2 ? 0.015 : -0.015) })))) === 'no_blink',
    );
    const sweep = (n: number, amplitude: number, offset = 0.02): FrameReading[] =>
      Array.from({ length: n }, (_, i) => ({ ear: 0.3, yaw: offset + amplitude * Math.sin((i / (n - 1)) * 2 * Math.PI) }));
    check(
      `a head turn — the yaw swinging ${TURN_RANGE} or more, left and right of centre — passes the turn verdict, in either order`,
      livenessVerdict('turn', sweep(16, 0.12)).ok && livenessVerdict('turn', sweep(16, -0.12)).ok,
    );
    check(
      'a smaller swing is no_turn, and so is a turn to one side only',
      reasonOf(livenessVerdict('turn', sweep(16, 0.045))) === 'no_turn' &&
        reasonOf(livenessVerdict('turn', open(16).map((r, i) => ({ ...r, yaw: i >= 4 && i <= 10 ? 0.2 * Math.sin(((i - 4) / 6) * Math.PI) : 0 })))) === 'no_turn',
    );
    check(
      'the wrong movement is refused: a blink on a turn challenge is no_turn, a turn on a blink challenge no_blink',
      reasonOf(livenessVerdict('turn', blinkAt(12, 6))) === 'no_turn' && reasonOf(livenessVerdict('blink', sweep(16, 0.12))) === 'no_blink',
    );

    // ── The challenge token ──
    const now = new Date();
    const issued = issueChallenge('user-one', now);
    const kinds = new Set(Array.from({ length: 40 }, () => issueChallenge('user-one').kind));
    check(
      `a challenge is a signed token, ${CHALLENGE_SECONDS} seconds of ring, good for ${CHALLENGE_TTL_MS / 1000} seconds — and only a head turn is issued (a blink is too quick for the camera's frames)`,
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(issued.challenge) &&
        issued.kind === 'turn' &&
        issued.seconds === CHALLENGE_SECONDS &&
        issued.expiresAt.getTime() === now.getTime() + CHALLENGE_TTL_MS &&
        kinds.size === ISSUED_KINDS.length &&
        [...kinds].every((k) => ISSUED_KINDS.includes(k)),
      `${issued.kind} ${issued.seconds} ${[...kinds].join(',')}`,
    );
    check('it verifies once, for its owner, giving back its kind', verifyChallenge(issued.challenge, 'user-one', now).kind === issued.kind);
    await expectRejection('and never twice', async () => verifyChallenge(issued.challenge, 'user-one', now), CHALLENGE_MESSAGES.used);
    await expectRejection(
      "somebody else's challenge is not yours",
      async () => verifyChallenge(issueChallenge('user-two', now).challenge, 'user-one', now),
      CHALLENGE_MESSAGES.foreign,
    );
    await expectRejection(
      'one issued two minutes ago has timed out',
      async () => verifyChallenge(issueChallenge('user-one', new Date(now.getTime() - 120_000)).challenge, 'user-one', now),
      CHALLENGE_MESSAGES.expired,
    );
    const fresh = issueChallenge('user-one', now).challenge;
    const [encoded, signature] = fresh.split('.');
    const otherKind = Buffer.from(
      Buffer.from(encoded, 'base64url').toString('utf8').replace(/\.(blink|turn)\./, (_, k) => `.${k === 'blink' ? 'turn' : 'blink'}.`),
    ).toString('base64url');
    for (const [label, token] of [
      ['a tampered signature', `${encoded}.${signature.slice(0, -2)}xx`],
      ['the kind rewritten under the old signature', `${otherKind}.${signature}`],
      ['no signature at all', encoded],
      ['garbage', 'not-a-challenge'],
    ] as const) {
      await expectRejection(`${label} is not valid`, async () => verifyChallenge(token, 'user-one', now), CHALLENGE_MESSAGES.invalid);
    }
    check('and the untouched token still verifies afterwards — a refused copy spends nothing', verifyChallenge(fresh, 'user-one', now).kind !== undefined);

    // ── The fixtures through the engine ──
    const still = await asJpeg(webcamPhoto());
    const { capture: cap, frames: turning } = await turnBurst(still, 'enrol');
    const frame = await frameOf(still);
    const turned = await readingsOf(turning, cap);
    const yawRange = (rs: FrameReading[]) => Math.max(...rs.map((r) => r.yaw)) - Math.min(...rs.map((r) => r.yaw));
    check(
      `a head turn — one half of the face foreshortened, as the camera sees a turned head — reads as a yaw swing past ${TURN_RANGE} and passes`,
      turned.length === 20 && yawRange(turned) >= TURN_RANGE && livenessVerdict('turn', turned).ok,
      `${turned.length} usable, yaw range ${yawRange(turned).toFixed(3)} → ${reasonOf(livenessVerdict('turn', turned))}`,
    );
    const stills = await readingsOf(stillFrames(frame, 20), cap);
    check(
      'twenty identical frames — a photo held still — read exactly alike: not_live for either kind',
      stills.length === 20 && reasonOf(livenessVerdict('turn', stills)) === 'not_live' && reasonOf(livenessVerdict('blink', stills)) === 'not_live',
      `${stills.length} usable, yaw range ${yawRange(stills).toFixed(3)}`,
    );
    const sheared = await readingsOf(
      await shearFrames(still, SWEEP.map((t) => -0.18 * t), cap.box.y + cap.box.height / 2),
      cap,
    );
    check(
      'a NEGATIVE fixture: the picture sheared ±0.18 — the nose pushed off the eye line, a flat picture waggled about — is no_turn',
      sheared.length >= MIN_FRAMES && yawRange(sheared) < TURN_RANGE && reasonOf(livenessVerdict('turn', sheared)) === 'no_turn',
      `${sheared.length} usable, yaw range ${yawRange(sheared).toFixed(3)} → ${reasonOf(livenessVerdict('turn', sheared))}`,
    );
    const quarter = await readingsOf((await turnBurst(still, 'enrol', SWEEP.map((t) => t * 0.25))).frames, cap);
    check(
      'a quarter turn is no_turn',
      reasonOf(livenessVerdict('turn', quarter)) === 'no_turn',
      `yaw range ${yawRange(quarter).toFixed(3)}`,
    );
    const painted = await readingsOf(await paintedBlink(frame, cap), cap);
    const earOpen = painted[0]?.ear ?? 0;
    const earShut = painted[10]?.ear ?? 0;
    check(
      'a NEGATIVE fixture: the eyes painted shut in the cheek\'s own colour drop the EAR by under 30% — the net wants a real closed eye — and are no_blink',
      painted.length === 20 && earShut > BLINK_RATIO * earOpen && reasonOf(livenessVerdict('blink', painted)) === 'no_blink',
      `EAR open ${earOpen.toFixed(3)} painted ${earShut.toFixed(3)} → ${reasonOf(livenessVerdict('blink', painted))}`,
    );
    const input = { box: cap.box, stillWidth: cap.image.width, descriptor: cap.descriptor };
    const whole = await checkLiveness(turning, 'turn', input);
    check(
      `checkLiveness: the turn passes whole — twenty usable, the first frame's face and the last quarter's most frontal within ${SAME_FACE_DISTANCE} of the still's`,
      whole.verdict.ok &&
        whole.frames === 20 &&
        whole.usable === 20 &&
        whole.sameFace.first != null &&
        whole.sameFace.first <= SAME_FACE_DISTANCE &&
        whole.sameFace.last != null &&
        whole.sameFace.last <= SAME_FACE_DISTANCE,
      JSON.stringify({ ...whole, ms: undefined }),
    );
    const swapped = await pastedFace(turning[0], cap, await personBPhoto());
    const swap = await checkLiveness([...turning.slice(0, 14), ...stillFrames(swapped, 6)], 'turn', input);
    check(
      'another face over the last six frames is not_live — the last quarter\'s most frontal frame is further from the still than the same-face limit, whatever the movement',
      !swap.verdict.ok && swap.verdict.reason === 'not_live' && swap.sameFace.last != null && swap.sameFace.last > SAME_FACE_DISTANCE,
      JSON.stringify({ ...swap, ms: undefined }),
    );
    const few = await checkLiveness(turning.slice(0, MIN_FRAMES - 1), 'turn', input);
    check('seven frames are too few before any face is compared', !few.verdict.ok && few.verdict.reason === 'too_few_frames' && few.sameFace.first === null);
  }

  // ══ The threshold migration ══════════════════════════════════════════════
  //
  // Every install's seed stored 0.6, face-api's default for the old engine.
  // The seed moves a stored 0.6 to 0.55 exactly once; any other stored value
  // is somebody's choice and stays. The real setting is put back afterwards.
  console.log('\nThe face threshold migration');
  {
    const MARKER = 'seed.faceEngineMigrated';
    const realRules = await prisma.setting.findUnique({ where: { key: 'hr.rules' } });
    const realMarker = await prisma.setting.findUnique({ where: { key: MARKER } });
    const migrationStarted = new Date();
    const stored = async () => (await hrSettings()).faceThreshold;
    try {
      await prisma.setting.deleteMany({ where: { key: MARKER } });
      await saveHrSettings({ faceThreshold: 0.6 });
      const first = await migrateFaceThreshold();
      check(
        'a stored 0.6 — the old engine default — becomes 0.55',
        first?.changed === true && first.from === 0.6 && first.to === 0.55 && (await stored()) === 0.55,
        `${JSON.stringify(first)} → ${await stored()}`,
      );
      const marked = await prisma.setting.findUnique({ where: { key: MARKER } });
      const moved = await prisma.auditLog.findFirst({
        where: { entityType: 'setting', entityId: 'hr.rules', at: { gte: migrationStarted }, summary: { startsWith: 'Face match threshold moved' } },
      });
      check('the move is marked as done, and audited', !!marked && !!moved);

      const second = await migrateFaceThreshold();
      check('it happens once: a second run does nothing', second === null && (await stored()) === 0.55, JSON.stringify(second));

      await saveHrSettings({ faceThreshold: 0.6 });
      const afterChoice = await migrateFaceThreshold();
      check(
        'so HR setting 0.6 again afterwards is kept',
        afterChoice === null && (await stored()) === 0.6,
        `${JSON.stringify(afterChoice)} → ${await stored()}`,
      );

      await prisma.setting.deleteMany({ where: { key: MARKER } });
      await saveHrSettings({ faceThreshold: 0.5 });
      const kept = await migrateFaceThreshold();
      check(
        "another stored value is an administrator's choice: kept, and the migration still marked as done",
        kept?.changed === false && (await stored()) === 0.5 && !!(await prisma.setting.findUnique({ where: { key: MARKER } })),
        `${JSON.stringify(kept)} → ${await stored()}`,
      );
    } finally {
      if (realRules) {
        await prisma.setting.update({
          where: { key: 'hr.rules' },
          data: { value: realRules.value as Prisma.InputJsonValue },
        });
      } else {
        await prisma.setting.deleteMany({ where: { key: 'hr.rules' } });
      }
      await prisma.setting.deleteMany({ where: { key: MARKER } });
      if (realMarker) {
        await prisma.setting.create({
          data: {
            key: MARKER,
            value: realMarker.value as Prisma.InputJsonValue,
            description: realMarker.description,
          },
        });
      }
      await prisma.auditLog.deleteMany({
        where: {
          entityType: 'setting',
          entityId: 'hr.rules',
          at: { gte: migrationStarted },
          summary: { startsWith: 'Face match threshold moved' },
        },
      });
    }
    check(
      'the real setting is back as it was',
      JSON.stringify((await prisma.setting.findUnique({ where: { key: 'hr.rules' } }))?.value ?? null) ===
        JSON.stringify(realRules?.value ?? null) &&
        !!(await prisma.setting.findUnique({ where: { key: MARKER } })) === !!realMarker,
    );
  }

  // ══ Leave ════════════════════════════════════════════════════════════════
  console.log('\nLeave');

  const leaveType = await prisma.leaveType.create({
    data: { code: `${TAG}VL`, name: `${TAG} Vacation`, daysPerYear: D(5) },
  });

  const openingBalance = await leaveBalance(employee.id, leaveType.id, 2026);
  check('an employee with no balance row starts on the type allotment', openingBalance.remaining === 5);

  async function fileLeave(start: string, end: string, days: number) {
    const request = await prisma.leaveRequest.create({
      data: {
        number: await nextNumber('leave_request'),
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        startDate: day(start),
        endDate: day(end),
        days: D(days),
        reason: `${TAG} time off`,
        status: 'PENDING_APPROVAL',
      },
    });
    const approval = await submitForApproval({
      documentType: 'leave_request',
      documentId: request.id,
      documentNumber: request.number,
      subject: `${TAG} leave`,
      requesterId: worker.id,
    });
    return { request, approval };
  }

  const first = await fileLeave('2026-09-21', '2026-09-22', 2);

  const pendingBalance = await leaveBalance(employee.id, leaveType.id, 2026);
  check(
    'a filed request shows as pending but has not spent the entitlement',
    pendingBalance.used === 0 && pendingBalance.pending === 2 && pendingBalance.remainingAfterPending === 3,
    `used ${pendingBalance.used}, pending ${pendingBalance.pending}`,
  );

  await expectRejection(
    'the person who filed it cannot approve it',
    () => act({ requestId: first.approval.id, userId: worker.id, action: 'APPROVED' }),
    'raised yourself',
  );

  await act({ requestId: first.approval.id, userId: supervisor.id, action: 'APPROVED' });

  const afterApproval = await leaveBalance(employee.id, leaveType.id, 2026);
  const firstAfter = await prisma.leaveRequest.findUnique({ where: { id: first.request.id } });
  check('approval moves the request to APPROVED', firstAfter?.status === 'APPROVED');
  check(
    'approval draws the days down exactly once',
    afterApproval.used === 2 && afterApproval.remaining === 3,
    `used ${afterApproval.used}, remaining ${afterApproval.remaining}`,
  );

  const second = await fileLeave('2026-09-28', '2026-09-29', 2);
  await act({ requestId: second.approval.id, userId: supervisor.id, action: 'REJECTED' });
  const afterRejection = await leaveBalance(employee.id, leaveType.id, 2026);
  const secondAfter = await prisma.leaveRequest.findUnique({ where: { id: second.request.id } });
  check('a rejected request is marked REJECTED', secondAfter?.status === 'REJECTED');
  check(
    'a rejected request costs nobody a day',
    afterRejection.used === 2 && afterRejection.pending === 0,
    `used ${afterRejection.used}, pending ${afterRejection.pending}`,
  );

  // ══ Overtime ═════════════════════════════════════════════════════════════
  console.log('\nOvertime');

  const rate = await overtimeRate(employee.id);
  check(
    'the hourly rate is burdened, not the wage',
    money(rate.hourlyRate, (1000 * 1.4) / 8),
    `got ${rate.hourlyRate}`,
  );
  check('the overtime premium is the configured multiplier', rate.multiplier === settings.overtimeMultiplier);

  const ledger = async () => {
    const rows = await prisma.jobCostEntry.findMany({
      where: { jobId: job.id, sourceType: 'overtime_request' },
    });
    return { count: rows.length, total: rows.reduce((s, r) => s + num(r.amount), 0) };
  };

  const ot = await prisma.overtimeRequest.create({
    data: {
      number: await nextNumber('overtime_request'),
      employeeId: employee.id,
      date: day('2026-09-21'),
      plannedStart: '17:00',
      plannedEnd: '21:00',
      estimatedHours: D(3),
      reason: `${TAG} commissioning runs late`,
      jobId: job.id,
      costCategoryId: labour.id,
    },
  });

  const prior = await submitForApproval({
    documentType: 'overtime_prior',
    documentId: ot.id,
    documentNumber: ot.number,
    subject: `${TAG} prior`,
    requesterId: worker.id,
  });
  await act({ requestId: prior.id, userId: supervisor.id, action: 'APPROVED' });

  const afterPrior = await prisma.overtimeRequest.findUnique({ where: { id: ot.id } });
  check('prior approval records authorisation to work', afterPrior?.stage === 'PRIOR_APPROVED');
  check('prior approval carries a timestamp the employee can point to', afterPrior?.priorApprovedAt != null);

  const priorLedger = await ledger();
  check(
    'prior approval posts NO cost to the project',
    priorLedger.count === 0,
    `${priorLedger.count} entr(ies) worth ${priorLedger.total}`,
  );

  // The work actually ran an hour longer than approved.
  const actualHours = overtimeHours('17:00', '22:00', true, settings);
  await prisma.overtimeRequest.update({
    where: { id: ot.id },
    data: {
      stage: 'ACTUAL_FILED',
      actualStart: '17:00',
      actualEnd: '22:00',
      actualHours: D(actualHours),
      varianceNote: `${TAG} leak test repeated`,
    },
  });
  check('the actual filing is 4 hours against a 3-hour estimate', actualHours === 4);

  const actual = await submitForApproval({
    documentType: 'overtime_request',
    documentId: ot.id,
    documentNumber: ot.number,
    subject: `${TAG} actual`,
    amount: actualHours * rate.hourlyRate * rate.multiplier,
    requesterId: worker.id,
  });

  await act({ requestId: actual.id, userId: supervisor.id, action: 'APPROVED' });

  const midLedger = await ledger();
  const midStage = await prisma.overtimeRequest.findUnique({ where: { id: ot.id } });
  check(
    'the supervisor alone does not settle it — HR is still to come',
    midStage?.stage === 'ACTUAL_FILED',
    `stage ${midStage?.stage}`,
  );
  check(
    'no cost posts on the supervisor step alone',
    midLedger.count === 0,
    `${midLedger.count} entr(ies) worth ${midLedger.total}`,
  );

  await act({ requestId: actual.id, userId: hrOfficer.id, action: 'APPROVED' });

  const settled = await prisma.overtimeRequest.findUnique({ where: { id: ot.id } });
  const finalLedger = await ledger();
  const expected = 4 * ((1000 * 1.4) / 8) * 1.25;

  check('both approvals settle the request', settled?.stage === 'APPROVED');
  check(
    'cost posts exactly once, when and only when both have approved',
    finalLedger.count === 1,
    `${finalLedger.count} entries`,
  );
  check(
    `the project is charged the ACTUAL hours at the burdened premium rate (₱${expected})`,
    money(finalLedger.total, expected),
    `got ${finalLedger.total}`,
  );
  check(
    'the rate is snapshotted on the request, so a later raise does not rewrite history',
    settled?.hourlyRate != null && money(num(settled.hourlyRate), (1000 * 1.4) / 8),
  );
  check('the posting is INCURRED, not COMMITTED', true === (await (async () => {
    const row = await prisma.jobCostEntry.findFirst({
      where: { jobId: job.id, sourceType: 'overtime_request' },
    });
    return row?.state === 'INCURRED';
  })()));

  // Where it is charged is the superior's to set or correct (2026-11-13, the
  // owner's call): the employee alone may not; taken off the project the
  // cost is reversed, put back it posts again at the approved amount, the
  // budget line Labor when none is named.
  {
    const supTok = signToken(supervisor.id, supervisor.email);
    const workTok = signToken(worker.id, worker.email);
    const byEmployee = await api(workTok, 'POST', `/overtime/${ot.id}/allocate`, {});
    const off = await api(supTok, 'POST', `/overtime/${ot.id}/allocate`, {});
    const offLedger = await ledger();
    const back = await api(supTok, 'POST', `/overtime/${ot.id}/allocate`, { jobId: job.id });
    const backLedger = await ledger();
    const after = await prisma.overtimeRequest.findUnique({ where: { id: ot.id } });
    const lab = await prisma.costCategory.findFirst({ where: { code: 'LAB' }, select: { id: true } });
    check(
      'the superior sets where approved overtime is charged: off the project the cost is reversed, back on it posts again at the approved amount, Labor by default — never the employee alone',
      byEmployee.status === 403 &&
        off.status === 200 &&
        money(offLedger.total, 0) &&
        back.status === 200 &&
        money(backLedger.total, expected) &&
        after?.jobId === job.id &&
        after?.costCategoryId === (lab?.id ?? null) &&
        after?.allocatedById === supervisor.id,
      `${byEmployee.status} ${off.status} ${offLedger.total} ${back.status} ${backLedger.total} ${after?.costCategoryId}`,
    );
  }

  // A second overtime, rejected by HR after the supervisor approved.
  const ot2 = await prisma.overtimeRequest.create({
    data: {
      number: await nextNumber('overtime_request'),
      employeeId: employee.id,
      date: day('2026-09-22'),
      plannedStart: '17:00',
      plannedEnd: '20:00',
      estimatedHours: D(2),
      stage: 'ACTUAL_FILED',
      actualStart: '17:00',
      actualEnd: '20:00',
      actualHours: D(2),
      reason: `${TAG} second night`,
      jobId: job.id,
      costCategoryId: labour.id,
    },
  });
  const actual2 = await submitForApproval({
    documentType: 'overtime_request',
    documentId: ot2.id,
    documentNumber: ot2.number,
    subject: `${TAG} actual 2`,
    requesterId: worker.id,
  });
  await act({ requestId: actual2.id, userId: supervisor.id, action: 'APPROVED' });
  await act({ requestId: actual2.id, userId: hrOfficer.id, action: 'REJECTED' });

  const rejected = await prisma.overtimeRequest.findUnique({ where: { id: ot2.id } });
  const rejectedLedger = await ledger();
  check('an HR rejection after a supervisor approval rejects the whole thing', rejected?.stage === 'REJECTED');
  check(
    'a rejection at the last step posts no cost',
    // Counted on this filing alone: the first one's rows include its allocation's reversal and repost.
    (await prisma.jobCostEntry.count({ where: { sourceType: 'overtime_request', sourceId: ot2.id } })) === 0 && rejectedLedger.count >= 1,
    `${rejectedLedger.count} entries — the rejected one should not have added a second`,
  );

  // ══ Pulling an approved filing back (2026-10-16) ══════════════════════════
  // Every approved document can be pulled back to draft, its approval's
  // effects undone — or refused, naming what stands on it.
  console.log('\nPulling an approved filing back');
  {
    const asWorker = (await resolveUser(worker.id))!;
    const asHr = (await resolveUser(hrOfficer.id))!;

    // Leave: approved → DRAFT, and the days it drew come back.
    const back = await fileLeave('2026-11-02', '2026-11-03', 2);
    await act({ requestId: back.approval.id, userId: supervisor.id, action: 'APPROVED' });
    const usedApproved = (await leaveBalance(employee.id, leaveType.id, 2026)).used;
    check(
      'a worker without edit_own is not offered the pull-back',
      !(await mayReopen('leave_request', back.request.id, asWorker)) && (await mayReopen('leave_request', back.request.id, asHr)),
    );
    await expectRejection(
      'and is refused it',
      () => reopenApproved('leave_request', back.request.id, asWorker, `${TAG} change of plan`),
      'whoever prepared it',
    );
    await reopenApproved('leave_request', back.request.id, asHr, `${TAG} change of plan`);
    const backAfter = await prisma.leaveRequest.findUnique({ where: { id: back.request.id } });
    const usedAfterBack = (await leaveBalance(employee.id, leaveType.id, 2026)).used;
    const closed = await prisma.approvalRequest.findUnique({ where: { id: back.approval.id } });
    check('an approved leave pulled back is a DRAFT again', backAfter?.status === 'DRAFT' && backAfter.decidedAt === null);
    check('and gives back the days its approval drew', usedAfterBack === usedApproved - 2, `used ${usedApproved} → ${usedAfterBack}`);
    check('its approval closes CANCELLED with the reason kept', closed?.status === 'CANCELLED' && closed.reopenReason === `${TAG} change of plan`);
    await expectRejection(
      'a second pull-back finds nothing approved',
      () => reopenApproved('leave_request', back.request.id, asHr, `${TAG} again`),
      'not approved',
    );

    // Overtime prior approval: refused once actual hours stand on it.
    await expectRejection(
      'a prior approval with actual hours filed against it is refused, naming them',
      () => reopenApproved('overtime_prior', ot.id, asHr, `${TAG} wrong day`),
      'actual hours were filed',
    );
    check('and the filing is untouched', (await prisma.overtimeRequest.findUnique({ where: { id: ot.id } }))?.stage === 'APPROVED');

    // …and goes back to PRIOR (no request open, Modify sends it again) when none do.
    const otBack = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-09-24'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(2),
        reason: `${TAG} pulled-back authorisation`,
        jobId: job.id,
        costCategoryId: labour.id,
      },
    });
    const otBackPrior = await submitForApproval({
      documentType: 'overtime_prior',
      documentId: otBack.id,
      documentNumber: otBack.number,
      subject: `${TAG} prior to pull back`,
      requesterId: worker.id,
    });
    await act({ requestId: otBackPrior.id, userId: supervisor.id, action: 'APPROVED' });
    await reopenApproved('overtime_prior', otBack.id, asHr, `${TAG} wrong day`);
    const otBackAfter = await prisma.overtimeRequest.findUnique({ where: { id: otBack.id } });
    check(
      'a prior approval with no hours filed is pulled back to PRIOR, its timestamp gone',
      otBackAfter?.stage === 'PRIOR' && otBackAfter.priorApprovedAt === null,
      `stage ${otBackAfter?.stage}`,
    );

    // Overtime actual: the cost it charged is reversed by a negative row.
    const otCost = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-09-25'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(2),
        stage: 'ACTUAL_FILED',
        priorApprovedAt: new Date(),
        actualStart: '17:00',
        actualEnd: '20:00',
        actualHours: D(2),
        reason: `${TAG} pulled-back hours`,
        jobId: job.id,
        costCategoryId: labour.id,
      },
    });
    const otCostRequest = await submitForApproval({
      documentType: 'overtime_request',
      documentId: otCost.id,
      documentNumber: otCost.number,
      subject: `${TAG} actual to pull back`,
      requesterId: worker.id,
    });
    await act({ requestId: otCostRequest.id, userId: supervisor.id, action: 'APPROVED' });
    await act({ requestId: otCostRequest.id, userId: hrOfficer.id, action: 'APPROVED' });
    const costRows = () => prisma.jobCostEntry.findMany({ where: { sourceType: 'overtime_request', sourceId: otCost.id } });
    const postedRows = await costRows();
    check('the approved hours charged the project once', postedRows.length === 1 && num(postedRows[0].amount) > 0);
    await reopenApproved('overtime_request', otCost.id, asHr, `${TAG} wrong hours`);
    const otCostAfter = await prisma.overtimeRequest.findUnique({ where: { id: otCost.id } });
    const reversedRows = await costRows();
    check(
      'approved hours pulled back return the filing to authorised-not-filed, the hours and amount cleared',
      otCostAfter?.stage === 'PRIOR_APPROVED' && otCostAfter.actualHours === null && otCostAfter.amount === null && otCostAfter.postedAt === null,
      `stage ${otCostAfter?.stage}`,
    );
    check(
      'the cost is reversed by a negative INCURRED row, never deleted',
      reversedRows.length === 2 &&
        reversedRows.every((r) => r.state === 'INCURRED') &&
        money(reversedRows.reduce((sum, r) => sum + num(r.amount), 0), 0),
      `${reversedRows.length} rows, net ${reversedRows.reduce((sum, r) => sum + num(r.amount), 0)}`,
    );

    // Out of the way of the search checks further down, which page TAG's hits.
    await prisma.jobCostEntry.deleteMany({ where: { sourceType: 'overtime_request', sourceId: { in: [otBack.id, otCost.id] } } });
    await prisma.overtimeRequest.deleteMany({ where: { id: { in: [otBack.id, otCost.id] } } });
  }

  // ══ A decision that lands after a cancel ═════════════════════════════════
  // The cancel route ran between the last approver's decision and the
  // subscriber: the filing already reads CANCELLED while its request is the
  // one the approver decided. Nothing may follow from that decision — no days
  // drawn, no authorisation, no cost.
  console.log('\nA decision that lands after a cancel');

  const lateLeave = await fileLeave('2026-10-12', '2026-10-13', 2);
  await prisma.leaveRequest.update({ where: { id: lateLeave.request.id }, data: { status: 'CANCELLED' } });
  const usedBeforeLate = (await leaveBalance(employee.id, leaveType.id, 2026)).used;
  await act({ requestId: lateLeave.approval.id, userId: supervisor.id, action: 'APPROVED' });
  const lateLeaveAfter = await prisma.leaveRequest.findUnique({ where: { id: lateLeave.request.id } });
  const usedAfterLate = (await leaveBalance(employee.id, leaveType.id, 2026)).used;
  check(
    'a leave cancelled before its approval took effect stays CANCELLED and draws no days',
    lateLeaveAfter?.status === 'CANCELLED' && usedAfterLate === usedBeforeLate,
    `${lateLeaveAfter?.status}, used ${usedBeforeLate} → ${usedAfterLate}`,
  );
  check(
    'its trail says the approval came too late to apply',
    !!(await prisma.auditLog.findFirst({
      where: {
        entityType: 'leave_request',
        entityId: lateLeave.request.id,
        summary: `${lateLeave.request.number} was approved after it was cancelled — not applied`,
      },
    })),
  );
  const lateRejected = await fileLeave('2026-10-19', '2026-10-19', 1);
  await prisma.leaveRequest.update({ where: { id: lateRejected.request.id }, data: { status: 'CANCELLED' } });
  await act({ requestId: lateRejected.approval.id, userId: supervisor.id, action: 'REJECTED' });
  const lateRejectedAfter = await prisma.leaveRequest.findUnique({ where: { id: lateRejected.request.id } });
  check('a late rejection leaves it CANCELLED too, not REJECTED', lateRejectedAfter?.status === 'CANCELLED', lateRejectedAfter?.status);

  const latePrior = await prisma.overtimeRequest.create({
    data: {
      number: await nextNumber('overtime_request'),
      employeeId: employee.id,
      date: day('2026-09-25'),
      plannedStart: '17:00',
      plannedEnd: '20:00',
      estimatedHours: D(2),
      reason: `${TAG} called off while it was being authorised`,
    },
  });
  const latePriorRequest = await submitForApproval({
    documentType: 'overtime_prior',
    documentId: latePrior.id,
    documentNumber: latePrior.number,
    subject: `${TAG} late prior`,
    requesterId: worker.id,
  });
  await prisma.overtimeRequest.update({ where: { id: latePrior.id }, data: { stage: 'CANCELLED' } });
  await act({ requestId: latePriorRequest.id, userId: supervisor.id, action: 'APPROVED' });
  const latePriorAfter = await prisma.overtimeRequest.findUnique({ where: { id: latePrior.id } });
  check(
    'overtime cancelled while its prior approval was decided stays CANCELLED, never authorised',
    latePriorAfter?.stage === 'CANCELLED' && latePriorAfter.priorApprovedAt === null,
    `${latePriorAfter?.stage}, authorised ${latePriorAfter?.priorApprovedAt?.toISOString() ?? 'never'}`,
  );

  const lateActual = await prisma.overtimeRequest.create({
    data: {
      number: await nextNumber('overtime_request'),
      employeeId: employee.id,
      date: day('2026-09-26'),
      plannedStart: '17:00',
      plannedEnd: '20:00',
      estimatedHours: D(2),
      stage: 'ACTUAL_FILED',
      actualStart: '17:00',
      actualEnd: '20:00',
      actualHours: D(2),
      reason: `${TAG} called off before HR signed`,
      jobId: job.id,
      costCategoryId: labour.id,
    },
  });
  const lateActualRequest = await submitForApproval({
    documentType: 'overtime_request',
    documentId: lateActual.id,
    documentNumber: lateActual.number,
    subject: `${TAG} late actual`,
    requesterId: worker.id,
  });
  await act({ requestId: lateActualRequest.id, userId: supervisor.id, action: 'APPROVED' });
  const chargedNotices = () =>
    prisma.notification.count({ where: { userId: supervisor.id, title: `Overtime charged to ${job.number}` } });
  const noticesBeforeLate = await chargedNotices();
  await prisma.overtimeRequest.update({ where: { id: lateActual.id }, data: { stage: 'CANCELLED' } });
  await act({ requestId: lateActualRequest.id, userId: hrOfficer.id, action: 'APPROVED' });
  const lateActualAfter = await prisma.overtimeRequest.findUnique({ where: { id: lateActual.id } });
  const lateRows = await prisma.jobCostEntry.count({ where: { sourceType: 'overtime_request', sourceId: lateActual.id } });
  check(
    "overtime cancelled before HR's final approval took effect stays CANCELLED",
    lateActualAfter?.stage === 'CANCELLED',
    lateActualAfter?.stage,
  );
  check(
    'and posts no cost: no ledger row, no rate or amount on the filing, no "charged" notice to the project manager',
    lateRows === 0 &&
      lateActualAfter?.amount === null &&
      lateActualAfter.hourlyRate === null &&
      (await chargedNotices()) === noticesBeforeLate,
    `${lateRows} ledger row(s), amount ${lateActualAfter?.amount}`,
  );
  check(
    'its trail says the approval came too late to apply',
    !!(await prisma.auditLog.findFirst({
      where: {
        entityType: 'overtime_request',
        entityId: lateActual.id,
        summary: `${lateActual.number} was approved after it was cancelled — not applied`,
      },
    })),
  );

  // ══ Route guards ═════════════════════════════════════════════════════════
  console.log('\nRoute guards (over HTTP)');

  if (!(await apiReachable())) {
    failed += 1;
    console.log(
      `  ✗ the API is not reachable at ${BASE} — the route guards were NOT verified.\n` +
        '      Start it with "npm run dev" in api/ and run this script again.',
    );
  } else {
    const workerToken = signToken(worker.id, worker.email);
    const hrToken = signToken(hrOfficer.id, hrOfficer.email);

    const me = await api(workerToken, 'GET', '/clock/me');
    check(
      'clock/me knows who the signed-in person is — and that with no face samples they are not enrolled',
      me.status === 200 &&
        (me.body.employee as { id: string } | null)?.id === employee.id &&
        me.body.enrolled === false &&
        me.body.faceSamples === 0 &&
        me.body.samplesNeeded === MIN_FACE_SAMPLES &&
        me.body.maxSamples === MAX_FACE_SAMPLES,
      JSON.stringify(me.body).slice(0, 160),
    );

    // Filing actual hours on an overtime that was never authorised.
    const unauthorised = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-09-23'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(2),
        reason: `${TAG} never authorised`,
      },
    });
    const early = await api(workerToken, 'POST', `/overtime/${unauthorised.id}/actual`, {
      actualStart: '17:00',
      actualEnd: '20:00',
    });
    check(
      'actual hours cannot be filed before the prior approval is granted',
      early.status === 400 && String(early.body.error).includes('not been authorised'),
      `${early.status} ${JSON.stringify(early.body).slice(0, 140)}`,
    );

    // A variance with no explanation.
    await prisma.overtimeRequest.update({
      where: { id: unauthorised.id },
      data: { stage: 'PRIOR_APPROVED' },
    });
    const silent = await api(workerToken, 'POST', `/overtime/${unauthorised.id}/actual`, {
      actualStart: '17:00',
      actualEnd: '22:00',
    });
    check(
      'a variance against the estimate must be explained',
      silent.status === 400 && String(silent.body.error).includes('differs from'),
      `${silent.status} ${JSON.stringify(silent.body).slice(0, 140)}`,
    );

    const explained = await api(workerToken, 'POST', `/overtime/${unauthorised.id}/actual`, {
      actualStart: '17:00',
      actualEnd: '22:00',
      varianceNote: `${TAG} explained`,
    });
    check('with an explanation the same filing is accepted', explained.status === 200, String(explained.status));

    // Leave overlapping an approved request.
    const overlap = await api(workerToken, 'POST', '/leave', {
      leaveTypeId: leaveType.id,
      startDate: '2026-09-22',
      endDate: '2026-09-23',
      reason: `${TAG} overlapping`,
    });
    check(
      'leave overlapping an already-approved request is refused',
      overlap.status === 400 && String(overlap.body.error).includes('already covers'),
      `${overlap.status} ${JSON.stringify(overlap.body).slice(0, 140)}`,
    );

    // Permission boundaries.
    const peek = await api(workerToken, 'GET', '/attendance/dashboard');
    check('an ordinary worker cannot open the HR dashboard', peek.status === 403, String(peek.status));

    const hrPeek = await api(hrToken, 'GET', '/attendance/dashboard');
    check(
      'HR can, and sees the whole active headcount',
      hrPeek.status === 200 && typeof (hrPeek.body.summary as Record<string, number>)?.absent === 'number',
      `${hrPeek.status} ${JSON.stringify(hrPeek.body.summary ?? {}).slice(0, 140)}`,
    );

    /*
      The dashboard's figures are attendanceDay() in shared/hr.ts, and the
      Insights brief prints the same counts from the same function. The route
      must be that function and nothing more — compared as JSON, so a Date
      here and its ISO string there are the same thing.
    */
    const direct = JSON.parse(JSON.stringify(await attendanceDay(new Date()))) as Record<string, unknown>;
    const again = await api(hrToken, 'GET', '/attendance/dashboard');
    check(
      'GET /attendance/dashboard is attendanceDay(today), byte for byte',
      again.status === 200 && JSON.stringify(again.body) === JSON.stringify(direct),
      `${again.status} ${JSON.stringify(again.body.summary ?? {})} vs ${JSON.stringify(direct.summary ?? {})}`,
    );

    const balances = await api(workerToken, 'GET', `/leave/balances?employeeId=${other.id}`);
    check(
      "a worker cannot read somebody else's leave balance",
      balances.status === 403,
      String(balances.status),
    );

    // Clocking in, then again.
    const clockIn = await api(workerToken, 'POST', '/clock', {
      action: 'IN',
      method: 'PIN',
      fallbackReason: `${TAG} verification run`,
    });
    check('a PIN fallback clock-in is accepted and records the reason', clockIn.status === 200, String(clockIn.status));

    const twice = await api(workerToken, 'POST', '/clock', {
      action: 'IN',
      method: 'PIN',
      fallbackReason: `${TAG} again`,
    });
    check(
      'clocking in twice on one day is refused',
      twice.status === 400 && String(twice.body.error).includes('already clocked in'),
      `${twice.status} ${JSON.stringify(twice.body).slice(0, 140)}`,
    );

    const noReason = await api(workerToken, 'POST', '/clock', { action: 'OUT', method: 'PIN' });
    check(
      'a fallback with no reason given is refused — the reason is the record',
      noReason.status === 400 && String(noReason.body.error).includes('Say why'),
      `${noReason.status} ${JSON.stringify(noReason.body).slice(0, 140)}`,
    );

    const clockOut = await api(workerToken, 'POST', '/clock', {
      action: 'OUT',
      method: 'PIN',
      fallbackReason: `${TAG} verification run`,
    });
    check('clocking out is accepted and returns the hours worked', clockOut.status === 200, String(clockOut.status));

    const today = await prisma.attendance.findUnique({
      where: { employeeId_date: { employeeId: employee.id, date: dayKey(new Date()) } },
    });
    check(
      'the attendance row carries both stamps and the method used',
      today?.timeIn != null && today.timeOut != null && today.timeInMethod === 'PIN',
    );

    /*
      MANILA's calendar date, not toISOString() and not the host's: attendance
      is keyed on Manila's day by `dayKey()`, so asking for the UTC one
      extracted the wrong day's rows for the eight hours either side of
      midnight in Manila — which is how this assertion failed at 07:00 with the
      route working correctly — and the host's local day does the same on a
      machine whose clock is not set to Manila (a UTC sandbox after 16:00).
    */
    const localDay = manilaDayKey(new Date());
    const csv = await fetch(
      `${BASE}/attendance/export?from=${localDay}&to=${localDay}`,
      { headers: { Authorization: `Bearer ${hrToken}` } },
    );
    const csvText = await csv.text();
    check(
      'HR can extract the day as CSV, with a header row',
      csv.ok && csvText.includes('Employee No') && csvText.includes(employee.employeeNo),
      `${csv.status}, ${csvText.length} bytes`,
    );

    // ══ Face clock-in over HTTP ═══════════════════════════════════════════
    //
    // The routes as the Clock page uses them: three samples before the face
    // clock opens, five at most, samples that look like their owner and like
    // nobody else, and a refusal that never tells the person at the camera
    // whose account their face came close to — while HR's audit trail does.
    console.log('\nFace clock-in (over HTTP)');
    {
      // A supervisor (the dashboard right, as the seeded role holds it) with
      // Faye reporting to them, one without, and somebody holding only the
      // employee register's read right — finance's, for labour rates.
      const bossRole = await makeRole('zzhr_face_boss', `${TAG} Face supervisor`, ['ghr.dashboard.view_all']);
      const readerRole = await makeRole('zzhr_face_reader', `${TAG} Register reader`, ['ghr.employees.view_all']);
      const boss = await makeUser('ZZ Face Boss', 'faceboss@verifyhr.local', [bossRole.id]);
      const otherBoss = await makeUser('ZZ Other Boss', 'otherboss@verifyhr.local', [bossRole.id]);
      const reader = await makeUser('ZZ Register Reader', 'facereader@verifyhr.local', [readerRole.id]);
      const bossToken = signToken(boss.id, boss.email);
      const otherBossToken = signToken(otherBoss.id, otherBoss.email);
      const readerToken = signToken(reader.id, reader.email);
      const person = async (key: string, first: string, last: string, no: string, supervisorId?: string) => {
        const user = await makeUser(`ZZ ${first} ${last}`, `${key}@verifyhr.local`, [workerRole.id], supervisorId);
        const row = await prisma.employee.create({
          data: { employeeNo: `${TAG}-${no}`, firstName: first, lastName: last, userId: user.id },
        });
        return { user, employee: row, token: signToken(user.id, user.email) };
      };
      const faye = await person('face', 'Faye', 'Facet', '011', boss.id);
      const tomas = await person('twin', 'Tomas', 'Twin', '012');
      const peeker = await person('peeker', 'Pia', 'Peeker', '013');
      const gone = await prisma.employee.create({
        data: { employeeNo: `${TAG}-014`, firstName: 'Ivo', lastName: 'Inactive', isActive: false },
      });
      const threshold = (await hrSettings()).faceThreshold;

      // Faye is the webcam face, Tomas the face from sample6, and the stranger
      // one face of sample3 — each a capture the way a camera would vary it.
      const A = await asJpeg(webcamPhoto());
      const aLeft = await rotated(webcamPhoto(), 6);
      const aRight = await rotated(webcamPhoto(), -6);
      const aDim = await sharp(webcamPhoto()).modulate({ brightness: 0.9 }).jpeg({ quality: 92 }).toBuffer();
      const aTilted = await rotated(webcamPhoto(), 12);
      const aSmall = await recompressed(webcamPhoto());
      const aFar = await sharp(webcamPhoto()).resize(240).jpeg({ quality: 92 }).toBuffer();
      // Across the room: the face 110 px wide in a 640×480 frame, its eyes some 15 px apart.
      const aAcrossTheRoom = await sharp({
        create: { width: 640, height: 480, channels: 3, background: { r: 128, g: 128, b: 128 } },
      })
        .composite([{ input: await sharp(webcamPhoto()).resize(110).toBuffer(), left: 200, top: 100 }])
        .jpeg({ quality: 92 })
        .toBuffer();
      const B = await personBPhoto();
      const bLeft = await rotated(B, 6);
      const bRight = await rotated(B, -6);
      const bDim = await sharp(B).modulate({ brightness: 0.9 }).jpeg({ quality: 92 }).toBuffer();
      const stranger = await sharp(sample('sample3.jpg'))
        .extract({ left: 414, top: 194, width: 542, height: 542 })
        .resize(400, 400)
        .jpeg({ quality: 92 })
        .toBuffer();

      const CLOCK_SAYS = {
        not_recognised: 'Face not recognised. Face the camera in good light and try again, or use the fallback.',
        not_this_account: 'That face does not match the one enrolled on this account.',
        replay: 'That picture has been sent before. Look at the camera and take a new one.',
      };
      const ENROL_SAYS = {
        full: 'Five samples are on file — remove one before adding another.',
        inconsistent:
          'This does not look like the samples already on your account. Retake facing the camera in good light — if ' +
          'those samples are of someone else, remove them first.',
        collision:
          "This face is already enrolled on another employee's account. Use the fallback and ask HR to check Face " +
          'health in HR Settings — the samples on that account may be yours.',
      };
      const needsSamples = (n: number) =>
        `Face clock-in needs ${MIN_FACE_SAMPLES} samples of your face — you have ${n}. Add them on this page, or use the fallback.`;

      const enrol = (token: string, image: Buffer, employeeId?: string) =>
        apiForm(token, '/clock/enroll', image, employeeId ? { employeeId } : {});
      const faceClock = (action: 'IN' | 'OUT', image: Buffer) =>
        apiForm(faye.token, '/clock', image, { action, method: 'FACE' });
      const fileStatus = async (token: string, id: string) => {
        const res = await fetch(`${BASE}/attachments/file/${id}`, { headers: { Authorization: `Bearer ${token}` } });
        await res.arrayBuffer();
        return res.status;
      };
      const accountPhoto = async (userId: string) =>
        (await prisma.user.findUnique({ where: { id: userId }, select: { photoPath: true } }))?.photoPath ?? null;
      const refusals = () =>
        prisma.auditLog.findMany({
          where: { entityType: 'attendance', entityId: faye.employee.id, action: 'REJECTED' },
          orderBy: { at: 'desc' },
        });
      type RefusalAfter = {
        faceRefusal?: string;
        ownDistance?: number | null;
        nearestOther?: { name?: string; distance?: number } | null;
      };

      /** A face at Faye's clock that must be refused: the words, one audit row with its reason, no file kept. */
      const refusedClock = async (
        label: string,
        action: 'IN' | 'OUT',
        image: Buffer,
        says: string | RegExp,
        reason: string,
      ) => {
        const files = uploadedFiles();
        const rowsBefore = (await refusals()).length;
        const res = await faceClock(action, image);
        const rows = await refusals();
        const after = (rows[0]?.after ?? {}) as RefusalAfter;
        const error = String(res.body.error ?? '');
        const stray = leftBehind(files, image);
        check(
          label,
          res.status === 400 && (typeof says === 'string' ? error === says : says.test(error)),
          `${res.status} ${error}`,
        );
        check(
          `and it is on HR's audit trail as "${reason}", the capture deleted from disk`,
          rows.length === rowsBefore + 1 && after.faceRefusal === reason && stray === 0,
          `${rows.length - rowsBefore} row(s), reason ${after.faceRefusal}, ${stray} file(s) left`,
        );
        return { res, row: rows[0], after };
      };

      const me0 = await api(faye.token, 'GET', '/clock/me');
      check(
        'a new person has no face samples: clock/me says 0 of the 3 needed, 5 at most, not enrolled',
        me0.status === 200 &&
          me0.body.faceSamples === 0 &&
          me0.body.legacySamples === 0 &&
          me0.body.enrolled === false &&
          me0.body.samplesNeeded === 3 &&
          me0.body.maxSamples === 5,
        JSON.stringify(me0.body).slice(0, 200),
      );

      await refusedClock('a face clock-in with no samples is refused, saying how many are needed', 'IN', A, needsSamples(0), 'too_few_samples');

      // ── Enrolment: three samples ──
      const first = await enrol(faye.token, A);
      check(
        'the first sample is accepted — one of three, not enrolled yet',
        first.status === 201 && first.body.samples === 1 && first.body.enrolled === false && first.body.samplesNeeded === 3,
        `${first.status} ${JSON.stringify(first.body).slice(0, 160)}`,
      );
      const firstRow = await prisma.faceEnrollment.findUnique({ where: { id: String(first.body.id) } });
      check(
        'a sample stores the engine that described it and how good a capture it was',
        firstRow?.engine === FACE_ENGINE &&
          typeof (firstRow.quality as { eyeDistance?: unknown } | null)?.eyeDistance === 'number' &&
          firstRow.enrolledById === faye.user.id,
        `${firstRow?.engine} ${JSON.stringify(firstRow?.quality)}`,
      );
      const firstAccount = await accountPhoto(faye.user.id);
      const firstAvatar = firstAccount ? await prisma.attachment.findUnique({ where: { id: firstAccount } }) : null;
      const firstAvatarSize = firstAvatar
        ? await sharp(fs.readFileSync(attachmentPath(firstAvatar.storedName))).metadata()
        : null;
      check(
        'her account photo is made FROM the capture — a 96-pixel picture of its own, never the sample photo itself',
        !!firstRow?.photoPath &&
          !!firstAvatar &&
          firstAvatar.id !== firstRow.photoPath &&
          firstAvatar.entityType === 'user' &&
          firstAvatarSize?.width === 96 &&
          firstAvatarSize.height === 96,
        `sample ${firstRow?.photoPath} vs account ${firstAccount} (${firstAvatar?.entityType} ${firstAvatarSize?.width}px)`,
      );
      const photoRes = await fetch(`${BASE}/attachments/file/${firstAccount}`, {
        headers: { Authorization: `Bearer ${faye.token}` },
      });
      await photoRes.arrayBuffer();
      check(
        'and that photo is fetchable — the /file/:id route is not shadowed',
        photoRes.status === 200 && (photoRes.headers.get('content-type') ?? '').startsWith('image/'),
        `${photoRes.status} ${photoRes.headers.get('content-type')}`,
      );

      await refusedClock('with one sample the face clock is still closed', 'IN', A, needsSamples(1), 'too_few_samples');

      const second = await enrol(faye.token, aLeft);
      check('a second sample, the head turned a little, is accepted', second.status === 201 && second.body.samples === 2, `${second.status} ${JSON.stringify(second.body).slice(0, 160)}`);
      const firstPhoto = await prisma.attachment.findUnique({ where: { id: firstRow?.photoPath ?? '' } });
      const secondAccount = await accountPhoto(faye.user.id);
      check(
        "a second sample gives her a new picture: the first picture goes, the first sample's photo stays",
        !!firstPhoto &&
          fs.existsSync(attachmentPath(firstPhoto.storedName)) &&
          !!secondAccount &&
          secondAccount !== firstAccount &&
          !(await prisma.attachment.findUnique({ where: { id: firstAccount ?? '' } })),
      );
      await refusedClock('with two it is still closed', 'IN', A, needsSamples(2), 'too_few_samples');

      const third = await enrol(faye.token, aDim);
      check(
        'the third sample enrols her',
        third.status === 201 && third.body.samples === 3 && third.body.enrolled === true,
        `${third.status} ${JSON.stringify(third.body).slice(0, 160)}`,
      );
      const me3 = await api(faye.token, 'GET', '/clock/me');
      check('clock/me agrees: three current samples, enrolled', me3.body.faceSamples === 3 && me3.body.enrolled === true, JSON.stringify(me3.body).slice(0, 120));

      const farFiles = uploadedFiles();
      const far = await enrol(faye.token, aFar);
      check(
        'a sample taken from too far away is refused with the size message, and its file is not kept',
        far.status === 400 && far.body.error === SMALL && leftBehind(farFiles, aFar) === 0,
        `${far.status} ${String(far.body.error)}`,
      );

      // ── The clock ──
      const inFiles = uploadedFiles();
      const clockedIn = await faceClock('IN', aTilted);
      const todayRow = await prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId: faye.employee.id, date: dayKey(new Date()) } },
      });
      check(
        'with three samples her face clocks her in — the head tilted 12°',
        clockedIn.status === 200 && todayRow?.timeInMethod === 'FACE',
        `${clockedIn.status} ${JSON.stringify(clockedIn.body).slice(0, 160)}`,
      );
      check(
        'the match distance is stored with the entry, under the threshold',
        todayRow?.timeInScore != null && Number(todayRow.timeInScore) < threshold,
        String(todayRow?.timeInScore),
      );
      const inPhoto = todayRow?.timeInPhoto
        ? await prisma.attachment.findUnique({ where: { id: todayRow.timeInPhoto } })
        : null;
      check(
        'and the capture is kept as the evidence',
        !!inPhoto && leftBehind(inFiles, aTilted) === 1 && fs.existsSync(attachmentPath(inPhoto.storedName)),
      );
      if (inPhoto) {
        check(
          "a clock-in photo is the person's and HR's: she and HR open it, a colleague cannot",
          (await fileStatus(faye.token, inPhoto.id)) === 200 &&
            (await fileStatus(hrToken, inPhoto.id)) === 200 &&
            (await fileStatus(peeker.token, inPhoto.id)) === 404,
        );
        check(
          'her own supervisor opens it; a supervisor she does not report to does not, nor somebody with only the register',
          (await fileStatus(bossToken, inPhoto.id)) === 200 &&
            (await fileStatus(otherBossToken, inPhoto.id)) === 404 &&
            (await fileStatus(readerToken, inPhoto.id)) === 404,
        );
        const registerRow = async (token: string) => {
          const list = await api(token, 'GET', `/attendance?employeeId=${faye.employee.id}`);
          return ((list.body.rows ?? []) as { timeInPhoto?: string | null; timeInScore?: number | null }[])[0];
        };
        const [bossRow, otherBossRow] = [await registerRow(bossToken), await registerRow(otherBossToken)];
        check(
          'and the attendance register sends the photo only to who may open it — both see the entry and its distance',
          bossRow?.timeInPhoto === inPhoto.id &&
            otherBossRow !== undefined &&
            otherBossRow.timeInPhoto === null &&
            typeof otherBossRow.timeInScore === 'number',
          `${bossRow?.timeInPhoto} / ${otherBossRow?.timeInPhoto}`,
        );
        // Attendance › View Own covers one's DIRECT REPORTS' days (2026-10-18):
        // a manager holding only it reads Faye's entry and photo while she
        // reports to them; a holder she does not report to reads nothing of hers.
        const ownRole = await makeRole('zzhr_att_own', `${TAG} Attendance own`, ['ghr.attendance.view_own']);
        const ownBoss = await makeUser('ZZ Own Boss', 'ownboss@verifyhr.local', [ownRole.id]);
        const ownStranger = await makeUser('ZZ Own Stranger', 'ownstranger@verifyhr.local', [ownRole.id]);
        await prisma.user.update({ where: { id: faye.user.id }, data: { supervisorId: ownBoss.id } });
        const ownBossRow = await registerRow(signToken(ownBoss.id, ownBoss.email));
        const strangerRow = await registerRow(signToken(ownStranger.id, ownStranger.email));
        await prisma.user.update({ where: { id: faye.user.id }, data: { supervisorId: boss.id } });
        check(
          "Attendance › View Own reads a direct report's days and photo, and nobody else's",
          ownBossRow?.timeInPhoto === inPhoto.id && strangerRow === undefined,
          `${ownBossRow?.timeInPhoto} / ${strangerRow ? 'stranger saw a row' : 'none'}`,
        );
        const dropEvidence = await api(faye.token, 'DELETE', `/attachments/${inPhoto.id}`);
        check(
          'and nobody deletes clock-in evidence through the generic attachment route, not even who uploaded it',
          dropEvidence.status === 403 && !!(await prisma.attachment.findUnique({ where: { id: inPhoto.id } })),
          String(dropEvidence.status),
        );
      }

      await refusedClock(
        "a sample's own bytes sent to the clock are refused as a picture sent before — not clocked in at distance 0",
        'OUT',
        A,
        CLOCK_SAYS.replay,
        'replay',
      );
      await refusedClock(
        "and so is the photo of an earlier clock-in, whose bytes are on file as that entry's evidence",
        'OUT',
        aTilted,
        CLOCK_SAYS.replay,
        'replay',
      );
      await refusedClock('a face across the room is refused at the clock, saying to come closer', 'OUT', aAcrossTheRoom, SMALL, 'quality');
      const strangerRefused = await refusedClock(
        'a stranger at her clock is refused as not recognised',
        'OUT',
        stranger,
        CLOCK_SAYS.not_recognised,
        'not_recognised',
      );
      check(
        "the audit row records the reason and how near her own samples came",
        /Face not recognised/.test(strangerRefused.row?.summary ?? '') && typeof strangerRefused.after.ownDistance === 'number',
        strangerRefused.row?.summary ?? '',
      );
      await refusedClock('a frame with two people in it is refused, never matched', 'OUT', sample('sample1.jpg'), /faces are in that photo/, 'several_faces');

      // ── Collision and consistency at enrolment ──
      const collisionFiles = uploadedFiles();
      const collision = await enrol(tomas.token, aRight);
      check(
        "a colleague enrolling a face too close to Faye's is refused — and not told whose it is",
        collision.status === 400 && collision.body.error === ENROL_SAYS.collision && !String(collision.body.error).includes('Faye'),
        `${collision.status} ${String(collision.body.error)}`,
      );
      const collisionAudit = await prisma.auditLog.findFirst({
        where: { entityType: 'employee', entityId: tomas.employee.id, action: 'REJECTED' },
        orderBy: { at: 'desc' },
      });
      const collisionAfter = (collisionAudit?.after ?? {}) as RefusalAfter;
      check(
        "the audit row names whose face it came close to in its detail, never on its one line — and the capture is not kept",
        collisionAfter.nearestOther?.name === 'Faye Facet' &&
          !/Faye|\d\.\d/.test(collisionAudit?.summary ?? '') &&
          leftBehind(collisionFiles, aRight) === 0 &&
          (await prisma.faceEnrollment.count({ where: { employeeId: tomas.employee.id } })) === 0,
        collisionAudit?.summary ?? 'no audit row',
      );
      const tomasHome = await api(tomas.token, 'GET', '/my-work');
      check(
        'his own My Work shows the refusal without her name',
        tomasHome.status === 200 &&
          JSON.stringify(tomasHome.body.recentActivity ?? []).includes('Face sample refused') &&
          !JSON.stringify(tomasHome.body.recentActivity ?? []).includes('Faye'),
        JSON.stringify(tomasHome.body.recentActivity ?? []).slice(0, 200),
      );
      const hrCollision = await enrol(hrToken, aRight, tomas.employee.id);
      check(
        'HR enrolling the same face for him is told whose face it is',
        hrCollision.status === 400 && String(hrCollision.body.error).includes('Faye Facet'),
        `${hrCollision.status} ${String(hrCollision.body.error)}`,
      );

      const wrongTarget = [
        await enrol(hrToken, A, gone.id),
        await enrol(hrToken, A, 'no-such-employee'),
        await enrol(peeker.token, A, faye.employee.id),
      ];
      check(
        'nobody is enrolled on an inactive record (400) or an unknown one (404), and only HR enrols somebody else (403)',
        wrongTarget[0].status === 400 &&
          /inactive/i.test(String(wrongTarget[0].body.error)) &&
          wrongTarget[1].status === 404 &&
          wrongTarget[2].status === 403,
        wrongTarget.map((r) => `${r.status} ${String(r.body.error)}`).join(' · '),
      );

      const tomasSamples = [await enrol(tomas.token, B), await enrol(tomas.token, bLeft), await enrol(tomas.token, bRight)];
      check(
        'Tomas enrols his own face beside hers — three samples',
        tomasSamples.every((r) => r.status === 201) && tomasSamples[2].body.enrolled === true,
        tomasSamples.map((r) => `${r.status} ${String(r.body.error ?? '')}`).join(' · '),
      );

      const wrongFace = await refusedClock(
        "Tomas's face at Faye's clock is refused as not her account",
        'OUT',
        bDim,
        CLOCK_SAYS.not_this_account,
        'not_this_account',
      );
      check(
        "the person at the camera is never told whose face it was; the audit row's detail says, its one line does not",
        !String(wrongFace.res.body.error).includes('Tomas') &&
          wrongFace.after.nearestOther?.name === 'Tomas Twin' &&
          !/Tomas|\d\.\d/.test(wrongFace.row?.summary ?? ''),
        wrongFace.row?.summary ?? '',
      );
      const fayeHome = await api(faye.token, 'GET', '/my-work');
      const fayeTrail = await api(faye.token, 'GET', `/audit/attendance/${faye.employee.id}`);
      const peekTrail = await api(peeker.token, 'GET', `/audit/attendance/${faye.employee.id}`);
      const fayeRecent = JSON.stringify(fayeHome.body.recentActivity ?? []);
      check(
        'nor can she read it afterwards: My Work lists the refusal by its one line, and the record\'s own history is the audit trail\'s (403)',
        fayeHome.status === 200 &&
          fayeRecent.includes('refused') &&
          !fayeRecent.includes('Tomas') &&
          !fayeRecent.includes('nearestOther') &&
          fayeTrail.status === 403 &&
          !JSON.stringify(fayeTrail.body).includes('Tomas') &&
          peekTrail.status === 403,
        `${fayeHome.status} ${fayeRecent.slice(0, 160)} / ${fayeTrail.status} / ${peekTrail.status}`,
      );

      const inconsistentFiles = uploadedFiles();
      const inconsistent = await enrol(faye.token, bDim);
      check(
        "a sample that does not look like her own samples is refused (another person's face on her account)",
        inconsistent.status === 400 && inconsistent.body.error === ENROL_SAYS.inconsistent && leftBehind(inconsistentFiles, bDim) === 0,
        `${inconsistent.status} ${String(inconsistent.body.error)}`,
      );

      const clockedOut = await faceClock('OUT', aSmall);
      const outRow = await prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId: faye.employee.id, date: dayKey(new Date()) } },
      });
      check(
        'her own face, a smaller lossier capture, clocks her out — the distance stored',
        clockedOut.status === 200 && outRow?.timeOutMethod === 'FACE' && outRow.timeOutScore != null && Number(outRow.timeOutScore) < threshold,
        `${clockedOut.status} ${JSON.stringify(clockedOut.body).slice(0, 120)} ${outRow?.timeOutScore}`,
      );

      // ── The cap ──
      const fourth = await enrol(faye.token, aRight);
      const fifth = await enrol(faye.token, aSmall);
      check(
        'a fourth and a fifth sample are accepted',
        fourth.status === 201 && fifth.status === 201 && fifth.body.samples === 5,
        `${fourth.status} ${fifth.status} ${String(fourth.body.error ?? fifth.body.error ?? '')}`,
      );
      const capFiles = uploadedFiles();
      const sixth = await enrol(faye.token, aDim);
      check(
        'a sixth is refused: five is the most a person keeps',
        sixth.status === 400 && sixth.body.error === ENROL_SAYS.full && leftBehind(capFiles, aDim) === 0,
        `${sixth.status} ${String(sixth.body.error)}`,
      );

      // ── Listing the samples ──
      type SampleRow = {
        id: string;
        photoId: string | null;
        createdAt: string;
        enrolledBy: { id: string } | null;
        current: boolean;
        quality: { eyeDistance?: number } | null;
      };
      const listed = await api(faye.token, 'GET', `/clock/enrollments?employeeId=${faye.employee.id}`);
      const samples = (listed.body.samples ?? []) as SampleRow[];
      check(
        'GET /clock/enrollments lists her five samples: current, each with its photo, date, who added it and its quality',
        listed.status === 200 &&
          samples.length === 5 &&
          listed.body.current === 5 &&
          listed.body.legacy === 0 &&
          listed.body.samplesNeeded === 3 &&
          listed.body.maxSamples === 5 &&
          (listed.body.employee as { id?: string } | undefined)?.id === faye.employee.id &&
          samples.every(
            (s) => !!s.photoId && !!s.createdAt && s.enrolledBy?.id === faye.user.id && s.current === true && typeof s.quality?.eyeDistance === 'number',
          ),
        `${listed.status} ${JSON.stringify(listed.body).slice(0, 200)}`,
      );
      const ownList = await api(faye.token, 'GET', '/clock/enrollments');
      check('without an employee id the list is her own', ownList.status === 200 && ownList.body.current === 5, String(ownList.status));
      const peekList = await api(peeker.token, 'GET', `/clock/enrollments?employeeId=${faye.employee.id}`);
      const readerList = await api(readerToken, 'GET', `/clock/enrollments?employeeId=${faye.employee.id}`);
      const hrList = await api(hrToken, 'GET', `/clock/enrollments?employeeId=${faye.employee.id}`);
      const hrUnknown = await api(hrToken, 'GET', '/clock/enrollments?employeeId=no-such-employee');
      check(
        "a colleague cannot list her samples (403), nor somebody with only the register's read right (403); HR can; an unknown employee is a 404",
        peekList.status === 403 &&
          readerList.status === 403 &&
          hrList.status === 200 &&
          hrList.body.current === 5 &&
          hrUnknown.status === 404,
        `${peekList.status} / ${readerList.status} / ${hrList.status} / ${hrUnknown.status}`,
      );

      // ── The face photos' guard ──
      const accountNow = await accountPhoto(faye.user.id);
      const privateSample = samples[0];
      if (privateSample?.photoId && accountNow) {
        check(
          "a sample's photo is hers and HR's: a colleague who knows its id cannot open it, nor the register's reader",
          (await fileStatus(faye.token, privateSample.photoId)) === 200 &&
            (await fileStatus(hrToken, privateSample.photoId)) === 200 &&
            (await fileStatus(peeker.token, privateSample.photoId)) === 404 &&
            (await fileStatus(readerToken, privateSample.photoId)) === 404,
        );
        const peekAll = await Promise.all(samples.map((x) => (x.photoId ? fileStatus(peeker.token, x.photoId) : 404)));
        check(
          'none of her five sample photos is her account photo, so a colleague opens none of them — and opens her picture, as every avatar is',
          !samples.some((x) => x.photoId === accountNow) &&
            peekAll.every((status) => status === 404) &&
            (await fileStatus(peeker.token, accountNow)) === 200,
          peekAll.join(','),
        );
        const genericDelete = await api(faye.token, 'DELETE', `/attachments/${privateSample.photoId}`);
        const genericAdd = await apiForm(faye.token, `/attachments/face_enrollment/${faye.employee.id}`, A, {}, 'files');
        const peekAdd = await apiForm(peeker.token, `/attachments/face_enrollment/${faye.employee.id}`, A, {}, 'files');
        check(
          'sample photos are never added or deleted through the generic attachment routes (403; 404 for a colleague)',
          genericDelete.status === 403 && genericAdd.status === 403 && peekAdd.status === 404,
          `${genericDelete.status} / ${genericAdd.status} / ${peekAdd.status}`,
        );
      } else {
        check('a sample photo other than the account photo exists to test the guard on', false);
      }

      // ── Face health (HR Settings) ──
      const peekHealth = await api(peeker.token, 'GET', '/clock/face-health');
      check('face health is HR settings: a colleague is refused', peekHealth.status === 403, String(peekHealth.status));

      // A lookalike on file: Faye's face and Tomas's both filed on a third
      // person — a close pair with each, two samples unlike each other, and
      // an account holding two faces. And somebody with only an older
      // engine's sample: not protected by the clock yet.
      const lookalike = await prisma.employee.create({
        data: { employeeNo: `${TAG}-015`, firstName: 'Lena', lastName: 'Lookalike' },
      });
      const unprotectedOne = await prisma.employee.create({
        data: { employeeNo: `${TAG}-016`, firstName: 'Uma', lastName: 'Unprotected' },
      });
      await prisma.faceEnrollment.create({
        data: { employeeId: unprotectedOne.id, descriptor: descriptor(9) as unknown as Prisma.InputJsonValue },
      });
      const fayeSample = await prisma.faceEnrollment.findFirst({ where: { employeeId: faye.employee.id, engine: FACE_ENGINE } });
      const tomasSample = await prisma.faceEnrollment.findFirst({ where: { employeeId: tomas.employee.id, engine: FACE_ENGINE } });
      await prisma.faceEnrollment.createMany({
        data: [fayeSample, tomasSample].map((row) => ({
          employeeId: lookalike.id,
          descriptor: (row?.descriptor ?? []) as Prisma.InputJsonValue,
          engine: FACE_ENGINE,
        })),
      });
      const health = await api(hrToken, 'GET', '/clock/face-health');
      const people = (health.body.people ?? {}) as Record<string, number>;
      const pairs = (health.body.closePairs ?? []) as { a: { id: string }; b: { id: string }; distance: number }[];
      const outliers = (health.body.outliers ?? []) as { employee: { id: string }; sampleId: string; distance: number }[];
      const mixed = (health.body.mixedAccounts ?? []) as { employee: { id: string }; distance: number; sampleIds: string[] }[];
      const unprotected = (health.body.unprotected ?? []) as { id: string; name: string }[];
      const refused30 = (health.body.refusals30d ?? { total: 0, reasons: [] }) as {
        total: number;
        reasons: { reason: string; label: string; count: number }[];
      };
      type RecentRefusal = {
        kind: string;
        reason: string;
        employee: { id: string; name: string };
        nearestOther: { id: string; name: string; distance: number | null } | null;
      };
      const recent = (health.body.recentRefusals ?? []) as RecentRefusal[];
      const pairOf = (x: string, y: string) =>
        pairs.find((p) => (p.a.id === x && p.b.id === y) || (p.a.id === y && p.b.id === x));
      check(
        'face health reports the engine, the threshold and margin, and how many people are ready, partly enrolled, legacy-only or not at all',
        health.status === 200 &&
          health.body.engine === FACE_ENGINE &&
          health.body.threshold === threshold &&
          health.body.margin === FACE_MARGIN &&
          ['ready', 'partial', 'legacyOnly', 'none'].every((k) => typeof people[k] === 'number') &&
          people.ready >= 2,
        `${health.status} ${JSON.stringify(health.body).slice(0, 200)}`,
      );
      check(
        'it names who has only an older engine\'s samples — not protected by the clock until they add new ones',
        unprotected.some((u) => u.id === unprotectedOne.id && u.name === 'Uma Unprotected') &&
          !unprotected.some((u) => u.id === faye.employee.id),
        JSON.stringify(unprotected.slice(0, 4)),
      );
      check(
        'it names two people the clock could confuse, closest first — and not two who are far apart',
        !!pairOf(faye.employee.id, lookalike.id) &&
          pairOf(faye.employee.id, lookalike.id)!.distance <= threshold + 0.1 &&
          !!pairOf(tomas.employee.id, lookalike.id) &&
          !pairOf(faye.employee.id, tomas.employee.id) &&
          pairs.length <= 20 &&
          pairs.every((p, i) => i === 0 || pairs[i - 1].distance <= p.distance),
        JSON.stringify(pairs.slice(0, 4)),
      );
      check(
        "it flags a sample unlike its owner's other samples, and none of Faye's",
        outliers.filter((o) => o.employee.id === lookalike.id).length === 2 &&
          !outliers.some((o) => o.employee.id === faye.employee.id) &&
          outliers.every((o) => o.distance > threshold + FACE_MARGIN),
        JSON.stringify(outliers.slice(0, 4)),
      );
      check(
        'and an account holding two faces, by the two samples furthest apart — not Faye\'s, whose five are one face',
        mixed.some((m) => m.employee.id === lookalike.id && m.distance > threshold + FACE_MARGIN && m.sampleIds.length === 2) &&
          !mixed.some((m) => m.employee.id === faye.employee.id),
        JSON.stringify(mixed.slice(0, 3)),
      );
      const refusedFor = (reason: string) => refused30.reasons.find((r) => r.reason === reason)?.count ?? 0;
      check(
        'the refusals of the last 30 days by reason, counted from the audit rows',
        refused30.total >= 9 &&
          refusedFor('too_few_samples') >= 3 &&
          refusedFor('replay') >= 2 &&
          refusedFor('quality') >= 1 &&
          refusedFor('not_recognised') >= 1 &&
          refusedFor('several_faces') >= 1 &&
          refusedFor('not_this_account') >= 1 &&
          refused30.reasons.every((r) => typeof r.label === 'string' && r.label.length > 0),
        JSON.stringify(refused30).slice(0, 300),
      );
      check(
        'and the latest one by one, for HR: whose face the refused clock-in came near, and whose the refused sample did',
        recent.some(
          (r) =>
            r.kind === 'clock' &&
            r.reason === 'not_this_account' &&
            r.employee.id === faye.employee.id &&
            r.nearestOther?.name === 'Tomas Twin',
        ) &&
          recent.some(
            (r) =>
              r.kind === 'enrol' &&
              r.reason === 'collision' &&
              r.employee.id === tomas.employee.id &&
              r.nearestOther?.name === 'Faye Facet',
          ) &&
          recent.length <= 20,
        JSON.stringify(recent.slice(0, 3)),
      );
      await prisma.faceEnrollment.deleteMany({ where: { employeeId: { in: [lookalike.id, unprotectedOne.id] } } });

      // ── Legacy, removing one, the account photo, starting over ──
      await prisma.faceEnrollment.create({
        data: { employeeId: faye.employee.id, descriptor: descriptor(5) as unknown as Prisma.InputJsonValue },
      });
      const meLegacy = await api(faye.token, 'GET', '/clock/me');
      check(
        "a sample of an older engine is counted apart, and does not count toward the three",
        meLegacy.body.faceSamples === 5 && meLegacy.body.legacySamples === 1 && meLegacy.body.enrolled === true,
        JSON.stringify(meLegacy.body).slice(0, 160),
      );
      // A current-engine row whose descriptor cannot be read is not a sample
      // the clock can use, so it is not counted as one either.
      const unreadable = await prisma.faceEnrollment.create({
        data: { employeeId: faye.employee.id, descriptor: [1, 2, 3] as Prisma.InputJsonValue, engine: FACE_ENGINE },
      });
      const meUnreadable = await api(faye.token, 'GET', '/clock/me');
      check(
        'a current-engine row with no readable descriptor counts with the legacy ones, never toward the three',
        meUnreadable.body.faceSamples === 5 && meUnreadable.body.legacySamples === 2,
        JSON.stringify(meUnreadable.body).slice(0, 160),
      );
      await prisma.faceEnrollment.delete({ where: { id: unreadable.id } });

      // Her account picture was cut from her LAST sample; removing another
      // sample leaves it, removing that one takes it.
      const pictureNow = await accountPhoto(faye.user.id);
      const picture = pictureNow ? await prisma.attachment.findUnique({ where: { id: pictureNow } }) : null;
      const pictureSample = samples.find((x) => (picture?.caption ?? '').endsWith(x.id));
      const otherSample = samples.find((x) => x.id !== pictureSample?.id);
      if (otherSample?.photoId && pictureSample?.photoId && picture) {
        const peekRemove = await api(peeker.token, 'DELETE', `/clock/enrollments/${otherSample.id}`);
        const otherPhoto = await prisma.attachment.findUnique({ where: { id: otherSample.photoId } });
        const removed = await api(faye.token, 'DELETE', `/clock/enrollments/${otherSample.id}`);
        check(
          "a colleague cannot remove her sample (403); she can (204), and its photo goes with it",
          peekRemove.status === 403 &&
            removed.status === 204 &&
            !(await prisma.faceEnrollment.findUnique({ where: { id: otherSample.id } })) &&
            !(await prisma.attachment.findUnique({ where: { id: otherSample.photoId } })) &&
            !!otherPhoto &&
            !fs.existsSync(attachmentPath(otherPhoto.storedName)),
          `${peekRemove.status} / ${removed.status}`,
        );
        check(
          'the removal is audited, an unknown sample is a 404, and her picture — cut from another sample — stays',
          !!(await prisma.auditLog.findFirst({
            where: { entityType: 'employee', entityId: faye.employee.id, summary: { startsWith: 'Face sample removed' } },
          })) &&
            (await api(faye.token, 'DELETE', '/clock/enrollments/no-such-sample')).status === 404 &&
            (await accountPhoto(faye.user.id)) === picture.id,
        );
        const removedSource = await api(faye.token, 'DELETE', `/clock/enrollments/${pictureSample.id}`);
        check(
          'removing the sample her picture was cut from takes the picture too — a face removed from her samples is not left as her avatar',
          removedSource.status === 204 &&
            (await accountPhoto(faye.user.id)) === null &&
            !(await prisma.attachment.findUnique({ where: { id: picture.id } })),
          `${removedSource.status} ${await accountPhoto(faye.user.id)}`,
        );
      } else {
        check('her account picture names the sample it was cut from', false, picture?.caption ?? 'no picture');
      }

      // A plain account photo is replaced and removed as any upload is, and
      // never takes a face sample's photo with it.
      const plainOne = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 40, g: 90, b: 160 } } })
        .jpeg()
        .toBuffer();
      const plainTwo = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 160, g: 90, b: 40 } } })
        .jpeg()
        .toBuffer();
      const sampleFiles = () => prisma.attachment.count({ where: { entityType: 'face_enrollment', entityId: faye.employee.id } });
      const filesBefore = await sampleFiles();
      const upOne = await apiForm(faye.token, '/auth/photo', plainOne);
      const upTwo = await apiForm(faye.token, '/auth/photo', plainTwo);
      check(
        'a plain account photo nothing else holds is deleted when it is replaced',
        upOne.status === 201 && upTwo.status === 201 && !(await prisma.attachment.findUnique({ where: { id: String(upOne.body.photoPath) } })),
        `${upOne.status} ${upTwo.status}`,
      );
      const dropAvatar = await api(faye.token, 'DELETE', '/auth/photo');
      check(
        'removing the account photo deletes that plain photo and leaves her three sample photos',
        dropAvatar.status === 200 &&
          !(await prisma.attachment.findUnique({ where: { id: String(upTwo.body.photoPath) } })) &&
          filesBefore === 3 &&
          (await sampleFiles()) === 3,
        `${dropAvatar.status} ${filesBefore}`,
      );

      const peekReset = await api(peeker.token, 'DELETE', `/clock/enrollments?employeeId=${faye.employee.id}`);
      const reset = await api(faye.token, 'DELETE', '/clock/enrollments');
      const meReset = await api(faye.token, 'GET', '/clock/me');
      check(
        'starting over: a colleague cannot (403); she removes every sample, the older engine\'s too, and their photos with them',
        peekReset.status === 403 &&
          reset.status === 200 &&
          reset.body.removed === 4 &&
          meReset.body.faceSamples === 0 &&
          meReset.body.legacySamples === 0 &&
          (await prisma.attachment.count({ where: { entityType: 'face_enrollment', entityId: faye.employee.id } })) === 0,
        `${peekReset.status} / ${reset.status} ${JSON.stringify(reset.body)}`,
      );
      const tomasPicture = await accountPhoto(tomas.user.id);
      const hrReset = await api(hrToken, 'DELETE', `/clock/enrollments?employeeId=${tomas.employee.id}`);
      check(
        "HR resets somebody else's — his picture, cut from one of them, with them — and both resets are audited",
        hrReset.status === 200 &&
          hrReset.body.removed === 3 &&
          !!tomasPicture &&
          (await accountPhoto(tomas.user.id)) === null &&
          (await prisma.auditLog.count({
            where: {
              entityType: 'employee',
              entityId: { in: [faye.employee.id, tomas.employee.id] },
              summary: { startsWith: 'Face samples reset' },
            },
          })) === 2,
        `${hrReset.status} ${JSON.stringify(hrReset.body)}`,
      );

      // ── Two at once ──
      // Enrolment counts, matches and writes under one lock, so two captures
      // sent together are decided one after the other.
      const pia = peeker;
      const race = await Promise.all([enrol(pia.token, A), enrol(pia.token, B)]);
      const raceStatuses = race.map((r) => r.status).sort();
      check(
        'two different faces sent at once as somebody\'s first samples: one is taken, the other refused as unlike it',
        raceStatuses[0] === 201 &&
          raceStatuses[1] === 400 &&
          race.some((r) => r.body.error === ENROL_SAYS.inconsistent) &&
          (await prisma.faceEnrollment.count({ where: { employeeId: pia.employee.id } })) === 1,
        race.map((r) => `${r.status} ${String(r.body.error ?? '')}`).join(' · '),
      );
      await api(pia.token, 'DELETE', '/clock/enrollments');
      for (const image of [A, aLeft, aRight, aDim]) await enrol(pia.token, image);
      const capRace = await Promise.all([enrol(pia.token, aSmall), enrol(pia.token, aTilted)]);
      const capStatuses = capRace.map((r) => r.status).sort();
      check(
        'and two sent at once with four on file: one is the fifth, the other is told five are on file — five kept, not four',
        (await prisma.faceEnrollment.count({ where: { employeeId: pia.employee.id } })) === 5 &&
          capStatuses[0] === 201 &&
          capStatuses[1] === 400 &&
          capRace.some((r) => r.body.error === ENROL_SAYS.full),
        capRace.map((r) => `${r.status} ${String(r.body.error ?? '')}`).join(' · '),
      );
      await api(pia.token, 'DELETE', '/clock/enrollments');

      // ── The brake ──
      // Only a FACE capture counts against the face brake (2026-10-16): the
      // fallback is the way in when the face fails, so it stays open, and
      // the challenge fetch has a bucket of its own.
      const braker = await person('braker', 'Bea', 'Braker', '023');
      const brakeFiles = uploadedFiles();
      const knocks: { status: number; error: string }[] = [];
      for (let i = 0; i < 13; i++) {
        const r = await apiForm(braker.token, '/clock', bDim, { action: 'IN', method: 'FACE' });
        knocks.push({ status: r.status, error: String(r.body.error ?? '') });
      }
      check(
        'one person knocking on the face clock more than twelve times a minute is told how long to wait (429), and no capture is kept',
        knocks.slice(0, 12).every((k) => k.status === 400) &&
          knocks[12].status === 429 &&
          /wait \d+ seconds?/.test(knocks[12].error) &&
          leftBehind(brakeFiles, bDim) === 0,
        knocks.map((k) => k.status).join(','),
      );
      const challengesAfter = await api(braker.token, 'GET', '/clock/challenge');
      const fallbackAfter = await apiForm(braker.token, '/clock', bDim, {
        action: 'IN',
        method: 'PIN',
        fallbackReason: 'The face clock kept refusing me',
      });
      check(
        'and the brake holds back neither a liveness challenge nor the fallback: both still answer',
        challengesAfter.status === 200 && fallbackAfter.status === 200,
        `${challengesAfter.status} ${fallbackAfter.status} ${String(fallbackAfter.body.error ?? '')}`,
      );

      // ── A fallback at both ends of the day ──
      const fallbackPerson = await person('fallback', 'Fran', 'Fallback', '017');
      const fbIn = await apiForm(fallbackPerson.token, '/clock', plainOne, { action: 'IN', method: 'PIN', fallbackReason: 'Camera broken this morning' });
      const fbOut = await apiForm(fallbackPerson.token, '/clock', plainTwo, { action: 'OUT', method: 'BIOMETRIC', fallbackReason: 'Used the reader at the gate' });
      const fbRow = await prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId: fallbackPerson.employee.id, date: dayKey(new Date()) } },
      });
      check(
        "a fallback's written reason is kept at both ends of the day — the clock-in's and the clock-out's, each its own",
        fbIn.status === 200 &&
          fbOut.status === 200 &&
          fbRow?.timeInMethod === 'PIN' &&
          fbRow.notes === 'Camera broken this morning' &&
          fbRow.timeOutMethod === 'BIOMETRIC' &&
          fbRow.timeOutNotes === 'Used the reader at the gate',
        `${fbIn.status} ${fbOut.status} ${fbRow?.notes} / ${fbRow?.timeOutNotes}`,
      );

      // ── A shift past midnight, and a clock-out forgotten for good ──
      // (2026-10-16) A clock-out closes YESTERDAY's open day within
      // OVERNIGHT_CLOSE_HOURS; an older open day waits for HR, listed on the
      // register as a missing clock-out.
      const yesterdayKey = new Date(dayKey(new Date()).getTime() - 86_400_000);
      const nightOwl = await person('nightowl', 'Nina', 'Night', '024');
      const owlRow = await prisma.attendance.create({
        data: {
          employeeId: nightOwl.employee.id,
          date: yesterdayKey,
          timeIn: new Date(Date.now() - 10 * 3_600_000),
          timeInMethod: 'PIN',
          notes: `${TAG} night shift`,
        },
      });
      const owlMe = await api(nightOwl.token, 'GET', '/clock/me');
      const owlOut = await apiForm(nightOwl.token, '/clock', plainOne, {
        action: 'OUT',
        method: 'PIN',
        fallbackReason: 'Night shift, camera off',
      });
      const owlAfter = await prisma.attendance.findUnique({ where: { id: owlRow.id } });
      check(
        "a clock-out ten hours after a clock-in begun yesterday closes yesterday's day — /clock/me shows it as carried over first",
        (owlMe.body.today as { carriedOver?: boolean } | null)?.carriedOver === true &&
          owlOut.status === 200 &&
          /yesterday/.test(String(owlOut.body.message)) &&
          owlAfter?.timeOut != null &&
          (owlAfter?.workedMinutes ?? 0) > 0 &&
          (await prisma.attendance.count({ where: { employeeId: nightOwl.employee.id } })) === 1,
        `${owlOut.status} ${String(owlOut.body.message ?? owlOut.body.error)}`,
      );
      const forgetful = await person('forgetful', 'Fred', 'Forgot', '025');
      const lostRow = await prisma.attendance.create({
        data: {
          employeeId: forgetful.employee.id,
          date: yesterdayKey,
          timeIn: new Date(Date.now() - 20 * 3_600_000),
          timeInMethod: 'PIN',
          notes: `${TAG} forgot to clock out`,
        },
      });
      const lostOut = await apiForm(forgetful.token, '/clock', plainTwo, {
        action: 'OUT',
        method: 'PIN',
        fallbackReason: 'Forgot yesterday',
      });
      const missing = await api(bossToken, 'GET', `/attendance?missingOut=true&pageSize=200`);
      const missingRows = (missing.body.rows ?? []) as { id: string }[];
      const missingSum = (missing.body.summary ?? {}) as { missingOut?: number };
      check(
        'twenty hours on, it is not closed by an ordinary clock-out — the register lists it as a missing clock-out, its card counting it',
        lostOut.status === 400 &&
          missing.status === 200 &&
          missingRows.some((r) => r.id === lostRow.id) &&
          !missingRows.some((r) => r.id === owlRow.id) &&
          (missingSum.missingOut ?? 0) >= 1,
        `${lostOut.status} ${missing.status} ${missingRows.length} ${JSON.stringify(missingSum)}`,
      );

      // A double tap: the entry is claimed before its photo is filed, so the
      // tap that loses keeps nothing.
      const tapper = await person('tapper', 'Tad', 'Tapper', '019');
      const tapFiles = uploadedFiles();
      const tapOne = await sharp({ create: { width: 220, height: 220, channels: 3, background: { r: 10, g: 120, b: 60 } } }).jpeg().toBuffer();
      const tapTwo = await sharp({ create: { width: 220, height: 220, channels: 3, background: { r: 120, g: 10, b: 60 } } }).jpeg().toBuffer();
      const taps = await Promise.all([
        apiForm(tapper.token, '/clock', tapOne, { action: 'IN', method: 'PIN', fallbackReason: 'First tap' }),
        apiForm(tapper.token, '/clock', tapTwo, { action: 'IN', method: 'PIN', fallbackReason: 'Second tap' }),
      ]);
      const tapRow = await prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId: tapper.employee.id, date: dayKey(new Date()) } },
      });
      const tapStatuses = taps.map((t) => t.status).sort();
      check(
        'two clock-ins at once: one stands, the other is told it already did — and only the standing one keeps its photo',
        tapStatuses[0] === 200 &&
          tapStatuses[1] === 400 &&
          leftBehind(tapFiles, tapOne) + leftBehind(tapFiles, tapTwo) === 1 &&
          !!tapRow?.timeInPhoto &&
          (await prisma.attachment.count({ where: { entityType: 'attendance', entityId: tapper.employee.id } })) === 1,
        taps.map((t) => `${t.status} ${String(t.body.error ?? '')}`).join(' · '),
      );

      // ── A deleted employee's faces go with them ──
      const leaver = await prisma.employee.create({
        data: { employeeNo: `${TAG}-018`, firstName: 'Leo', lastName: 'Leaver' },
      });
      const leaverSample = await enrol(hrToken, A, leaver.id);
      const leaverPhotos = await prisma.attachment.findMany({ where: { entityType: 'face_enrollment', entityId: leaver.id } });
      const dropLeaver = await api(hrToken, 'DELETE', `/employees/${leaver.id}`);
      check(
        "deleting an employee deletes their face samples' photos too, files and all",
        leaverSample.status === 201 &&
          leaverPhotos.length === 1 &&
          dropLeaver.status === 200 &&
          (await prisma.attachment.count({ where: { entityType: 'face_enrollment', entityId: leaver.id } })) === 0 &&
          !fs.existsSync(attachmentPath(leaverPhotos[0].storedName)),
        `${leaverSample.status} ${String(leaverSample.body.error ?? '')} ${dropLeaver.status} ${leaverPhotos.length}`,
      );
    }

    // ══ Liveness at the door (over HTTP) ═══════════════════════════════════
    //
    // With `faceLiveness` on — the default; the run switched it off at its
    // start — a face capture carries the challenge token from
    // GET /clock/challenge and the burst of frames the ring recorded, and
    // the server refuses a still that did not do what the ring asked, at the
    // clock and at enrolment alike, before the match is decided. Lia enrols
    // and clocks in through it and her clock then takes the token refusals;
    // Mara's enrolment takes the bursts that must not pass. Each door takes
    // twelve knocks a minute per person, so the cases issue their own
    // challenges (`challengeOf`) and one takes the route's, to prove the two
    // agree.
    console.log('\nLiveness at the door (over HTTP)');
    {
      await saveHrSettings({ faceLiveness: true });
      try {
        const livePerson = async (key: string, first: string, last: string, no: string) => {
          const user = await makeUser(`ZZ ${first} ${last}`, `${key}@verifyhr.local`, [workerRole.id]);
          const row = await prisma.employee.create({
            data: { employeeNo: `${TAG}-${no}`, firstName: first, lastName: last, userId: user.id },
          });
          return { user, employee: row, token: signToken(user.id, user.email) };
        };
        const lia = await livePerson('lia', 'Lia', 'Live', '021');
        const mara = await livePerson('mara', 'Mara', 'Mirror', '022');
        const nobody = await makeUser('ZZ Nobody Live', 'nobodylive@verifyhr.local', [workerRole.id]);
        const webcam = webcamPhoto();
        const stillOf = (width: number, quality: number) => sharp(webcam).resize(width).jpeg({ quality }).toBuffer();
        const B = await personBPhoto();

        type LiveAfter = {
          faceRefusal?: string;
          faceEnrolRefusal?: string;
          ownDistance?: number | null;
          liveness?: {
            kind: string | null;
            reason: string;
            frames: number;
            usable: number | null;
            sameFace?: { first: number | null; last: number | null };
          };
        };
        const refusalRows = (door: 'clock' | 'enrol', employeeId: string) =>
          prisma.auditLog.findMany({
            where: { entityType: door === 'clock' ? 'attendance' : 'employee', entityId: employeeId, action: 'REJECTED' },
            orderBy: { at: 'desc' },
          });
        /** A capture the liveness check must refuse: the words, one audit row with the verdict and the frame count, no file kept. */
        const refusedLive = async (
          label: string,
          door: 'clock' | 'enrol',
          who: typeof lia,
          fields: Record<string, string>,
          still: Buffer,
          frames: Buffer[],
          says: RegExp,
          reason: string,
          kind?: ChallengeKind | null,
        ) => {
          const files = uploadedFiles();
          const rowsBefore = (await refusalRows(door, who.employee.id)).length;
          const res =
            door === 'clock'
              ? await apiForm(who.token, '/clock', still, { action: 'OUT', method: 'FACE', ...fields }, 'photo', frames)
              : await apiForm(who.token, '/clock/enroll', still, fields, 'photo', frames);
          const rows = await refusalRows(door, who.employee.id);
          const after = (rows[0]?.after ?? {}) as LiveAfter;
          const error = String(res.body.error ?? '');
          const stray = leftBehind(files, still) + frames.reduce((n, f) => n + leftBehind(files, f), 0);
          check(label, res.status === 400 && says.test(error), `${res.status} ${error}`);
          check(
            `and it is on HR's audit trail as a liveness refusal — ${reason}, ${frames.length} frame(s)${
              door === 'clock' ? ', how near her own samples came' : ''
            } — the still and the burst deleted from disk`,
            rows.length === rowsBefore + 1 &&
              (door === 'clock' ? after.faceRefusal === 'liveness' && typeof after.ownDistance === 'number' : after.faceEnrolRefusal === 'liveness') &&
              after.liveness?.reason === reason &&
              after.liveness?.frames === frames.length &&
              (kind === undefined || after.liveness?.kind === kind) &&
              stray === 0,
            `${rows.length - rowsBefore} row(s), ${JSON.stringify(after.liveness)}, ${stray} file(s) left`,
          );
          return { res, after };
        };

        const meOn = await api(lia.token, 'GET', '/clock/me');
        check('with the setting on, clock/me says a capture needs the liveness check', meOn.status === 200 && meOn.body.liveness === true, JSON.stringify(meOn.body).slice(0, 120));
        const noEmployee = await api(signToken(nobody.id, nobody.email), 'GET', '/clock/challenge');
        check('a login with no employee record gets no challenge', noEmployee.status === 400, `${noEmployee.status} ${String(noEmployee.body.error)}`);

        // ── Enrolment through the check: three samples, each with a head turn ──
        const enrolStills = [await stillOf(800, 90), await stillOf(760, 85), await stillOf(700, 70)];
        for (const [i, still] of enrolStills.entries()) {
          const { frames } = await turnBurst(still, 'enrol');
          const files = uploadedFiles();
          const res = await apiForm(lia.token, '/clock/enroll', still, { challenge: challengeOf(lia.user.id, 'turn') }, 'photo', frames);
          check(
            `sample ${i + 1} with a head turn on a turn challenge is accepted — the still kept, the twenty frames not`,
            res.status === 201 &&
              res.body.samples === i + 1 &&
              leftBehind(files, still) === 1 &&
              frames.every((f) => leftBehind(files, f) === 0),
            `${res.status} ${JSON.stringify(res.body).slice(0, 120)}`,
          );
        }
        const meThree = await api(lia.token, 'GET', '/clock/me');
        const liaPicture = (await prisma.user.findUnique({ where: { id: lia.user.id }, select: { photoPath: true } }))?.photoPath ?? null;
        check(
          'three samples through the check enrol her, and her account picture was cut from them as always',
          meThree.body.faceSamples === 3 && meThree.body.enrolled === true && !!liaPicture,
          JSON.stringify(meThree.body).slice(0, 120),
        );

        // ── Enrolment refused: the bursts that must not pass ──
        const maraStill = await stillOf(740, 80);
        const { capture: maraCap, frames: maraTurn } = await turnBurst(maraStill, 'enrol');
        const maraFrame = await frameOf(maraStill);
        await refusedLive(
          'a photo held still — twenty identical frames — is refused at enrolment as not a live person',
          'enrol',
          mara,
          { challenge: challengeOf(mara.user.id, 'turn') },
          maraStill,
          stillFrames(maraFrame, 20),
          /live person/,
          'not_live',
          'turn',
        );
        await refusedLive(
          "a burst that turns, then shows somebody else's face in its last six frames, is refused as not live — the face must be the still's at both ends",
          'enrol',
          mara,
          { challenge: challengeOf(mara.user.id, 'turn') },
          maraStill,
          [...maraTurn.slice(0, 14), ...stillFrames(await pastedFace(maraTurn[0], maraCap, B), 6)],
          /live person/,
          'not_live',
          'turn',
        );
        await refusedLive(
          'the eyes painted shut on a blink challenge are refused as no blink — a NEGATIVE fixture: the net wants a real closed eye',
          'enrol',
          mara,
          { challenge: challengeOf(mara.user.id, 'blink') },
          maraStill,
          await paintedBlink(maraFrame, maraCap),
          /No blink/,
          'no_blink',
          'blink',
        );
        await refusedLive(
          'a head turn sent to a blink challenge is refused as no blink — the movement asked for, not any movement',
          'enrol',
          mara,
          { challenge: challengeOf(mara.user.id, 'blink') },
          maraStill,
          maraTurn,
          /No blink/,
          'no_blink',
          'blink',
        );
        await refusedLive(
          'the picture sheared about on a turn challenge is refused as no head turn — a NEGATIVE fixture: a flat picture waggled is not a turn',
          'enrol',
          mara,
          { challenge: challengeOf(mara.user.id, 'turn') },
          maraStill,
          await shearFrames(maraStill, SWEEP.map((t) => -0.18 * t), maraCap.box.y + maraCap.box.height / 2),
          /No head turn/,
          'no_turn',
          'turn',
        );
        check(
          'none of those left her a sample, and her My Work says only that a sample was refused for the liveness check',
          (await prisma.faceEnrollment.count({ where: { employeeId: mara.employee.id } })) === 0 &&
            /liveness check failed/.test(JSON.stringify((await api(mara.token, 'GET', '/my-work')).body.recentActivity ?? [])),
        );

        // ── The clock: in through the check, then every way a token or a burst is refused ──
        const clockStill = await stillOf(640, 60);
        const { capture: clockCap, frames: clockTurn } = await turnBurst(clockStill, 'clock');
        const inToken = challengeOf(lia.user.id, 'turn');
        const inFiles = uploadedFiles();
        const clockedIn = await apiForm(lia.token, '/clock', clockStill, { action: 'IN', method: 'FACE', challenge: inToken }, 'photo', clockTurn);
        const liaDay = await prisma.attendance.findUnique({
          where: { employeeId_date: { employeeId: lia.employee.id, date: dayKey(new Date()) } },
        });
        check(
          'her face with a head turn on a turn challenge clocks her in — the distance stored, the still kept as the evidence, the frames thrown away',
          clockedIn.status === 200 &&
            liaDay?.timeInMethod === 'FACE' &&
            liaDay.timeInScore != null &&
            !!liaDay.timeInPhoto &&
            leftBehind(inFiles, clockStill) === 1 &&
            clockTurn.every((f) => leftBehind(inFiles, f) === 0),
          `${clockedIn.status} ${JSON.stringify(clockedIn.body).slice(0, 120)}`,
        );
        // Every later attempt sends a fresh still, or the replay gate refuses it first.
        let quality = 41;
        const fresh = () => stillOf(640, quality++);
        await refusedLive('the same challenge sent again is refused as already used', 'clock', lia, { challenge: inToken }, await fresh(), clockTurn, /already used/, 'challenge', null);
        await refusedLive(
          "somebody else's challenge is refused as not hers",
          'clock',
          lia,
          { challenge: challengeOf(mara.user.id, 'turn') },
          await fresh(),
          clockTurn,
          /Not your liveness check/,
          'challenge',
          null,
        );
        await refusedLive(
          'a challenge issued two minutes ago has timed out',
          'clock',
          lia,
          { challenge: challengeOf(lia.user.id, 'turn', new Date(Date.now() - 120_000)) },
          await fresh(),
          clockTurn,
          /timed out/,
          'challenge',
          null,
        );
        await refusedLive(
          'a tampered challenge is not valid',
          'clock',
          lia,
          { challenge: `${challengeOf(lia.user.id, 'turn').slice(0, -2)}xx` },
          await fresh(),
          clockTurn,
          /not valid/,
          'challenge',
          null,
        );
        await refusedLive('a capture with no challenge is told the check did not run', 'clock', lia, {}, await fresh(), clockTurn, /did not run/, 'missing', null);
        await refusedLive(
          'and so is one with a challenge but no frames',
          'clock',
          lia,
          { challenge: challengeOf(lia.user.id, 'turn') },
          await fresh(),
          [],
          /did not run/,
          'missing',
          null,
        );
        await refusedLive(
          `${MIN_FRAMES - 1} frames are too few — told to hold still a moment longer, the challenge not spent`,
          'clock',
          lia,
          { challenge: challengeOf(lia.user.id, 'turn') },
          await fresh(),
          clockTurn.slice(0, MIN_FRAMES - 1),
          /come a little closer/,
          'too_few_frames',
          null,
        );
        const routeChallenge = await api(lia.token, 'GET', '/clock/challenge');
        const routeKind = String(routeChallenge.body.kind);
        check(
          `GET /clock/challenge answers a token, its kind, ${CHALLENGE_SECONDS} seconds of ring and when it expires`,
          routeChallenge.status === 200 &&
            typeof routeChallenge.body.challenge === 'string' &&
            CHALLENGE_KINDS.includes(routeKind as ChallengeKind) &&
            routeChallenge.body.seconds === CHALLENGE_SECONDS &&
            !Number.isNaN(Date.parse(String(routeChallenge.body.expiresAt))),
          `${routeChallenge.status} ${JSON.stringify(routeChallenge.body).slice(0, 120)}`,
        );
        await refusedLive(
          "a photo held still at the clock, on the route's own challenge, is refused as not a live person — the token verified, whichever kind it was",
          'clock',
          lia,
          { challenge: String(routeChallenge.body.challenge) },
          await fresh(),
          stillFrames(await frameOf(clockStill), 20),
          /live person/,
          'not_live',
          routeKind as ChallengeKind,
        );
        const stillAfter = ((await refusalRows('clock', lia.employee.id))[0]?.after ?? {}) as LiveAfter;
        check(
          'the match distance of a refused still is on its audit row beside the verdict, the frames read and the same-face distances',
          typeof stillAfter.ownDistance === 'number' &&
            stillAfter.liveness?.usable === 20 &&
            typeof stillAfter.liveness.sameFace?.first === 'number' &&
            typeof stillAfter.liveness.sameFace.last === 'number',
          JSON.stringify(stillAfter).slice(0, 300),
        );
        check('nothing of this clocked her out: her day still has only its time in', !(await prisma.attendance.findUnique({ where: { id: liaDay?.id ?? '' } }))?.timeOut);

        // ── Face health counts them ──
        const liveHealth = await api(hrToken, 'GET', '/clock/face-health');
        const liveReasons = ((liveHealth.body.refusals30d ?? { reasons: [] }) as { reasons: { reason: string; count: number }[] }).reasons;
        const liveRecent = (liveHealth.body.recentRefusals ?? []) as { kind: string; reason: string; employee: { id: string } }[];
        check(
          'Face health counts the liveness refusals of the last 30 days, and lists the latest — the clock\'s and the enrolment\'s',
          liveHealth.status === 200 &&
            (liveReasons.find((r) => r.reason === 'liveness')?.count ?? 0) >= 8 &&
            liveRecent.some((r) => r.kind === 'clock' && r.reason === 'liveness' && r.employee.id === lia.employee.id) &&
            liveRecent.some((r) => r.kind === 'enrol' && r.reason === 'liveness' && r.employee.id === mara.employee.id),
          `${liveHealth.status} ${JSON.stringify(liveReasons)} ${JSON.stringify(liveRecent.slice(0, 2))}`,
        );

        // ── The setting ──
        await saveHrSettings({ faceLiveness: false });
        const meOff = await api(lia.token, 'GET', '/clock/me');
        const offFiles = uploadedFiles();
        const offStill = await fresh();
        const clockedOut = await apiForm(lia.token, '/clock', offStill, { action: 'OUT', method: 'FACE' });
        const liaDayOut = await prisma.attendance.findUnique({ where: { id: liaDay?.id ?? '' } });
        check(
          'with the setting off, clock/me says no check is needed, and a capture with no challenge and no frames clocks her out — the still kept',
          meOff.body.liveness === false &&
            clockedOut.status === 200 &&
            liaDayOut?.timeOutMethod === 'FACE' &&
            leftBehind(offFiles, offStill) === 1,
          `${JSON.stringify(meOff.body).slice(0, 80)} ${clockedOut.status} ${String(clockedOut.body.error ?? '')}`,
        );
        const putOn = await api(hrToken, 'PUT', '/hr-settings', { faceLiveness: true });
        const meOnAgain = await api(lia.token, 'GET', '/clock/me');
        const putOff = await api(hrToken, 'PUT', '/hr-settings', { faceLiveness: false });
        check(
          'HR switches the check on and off from HR Settings (PUT /hr-settings { faceLiveness }), and the clock reads it at once',
          putOn.status === 200 && putOn.body.faceLiveness === true && meOnAgain.body.liveness === true && putOff.status === 200 && putOff.body.faceLiveness === false,
          `${putOn.status} ${String(putOn.body.faceLiveness)} / ${String(meOnAgain.body.liveness)} / ${putOff.status}`,
        );
      } finally {
        await saveHrSettings({ faceLiveness: false });
      }
    }

    // ══ One record, one URL (audit fix 21) ════════════════════════════════
    console.log('\nLeave and overtime by id (over HTTP)');

    // A colleague holding exactly what the worker holds: view_own, not view_all.
    const colleague = await makeUser('ZZ Colleague', 'colleague@verifyhr.local', [workerRole.id]);
    await prisma.employee.create({
      data: { employeeNo: `${TAG}-003`, firstName: 'Cora', lastName: 'Colleague', userId: colleague.id },
    });
    const colleagueToken = signToken(colleague.id, colleague.email);

    const ownRead = await api(workerToken, 'GET', `/leave/${first.request.id}`);
    check(
      'GET /leave/:id — the owner reads their own request',
      ownRead.status === 200 && ownRead.body.id === first.request.id && ownRead.body.number === first.request.number,
      `${ownRead.status} ${JSON.stringify(ownRead.body).slice(0, 140)}`,
    );
    check(
      'it is a list row plus proofNote, with the days as a number',
      'proofNote' in ownRead.body &&
        ownRead.body.days === 2 &&
        (ownRead.body.leaveType as { name?: string } | undefined)?.name === leaveType.name &&
        (ownRead.body.employee as { employeeNo?: string } | undefined)?.employeeNo === employee.employeeNo,
      JSON.stringify(ownRead.body).slice(0, 200),
    );
    check(
      'and it does not carry the login id behind the employee',
      !('userId' in ((ownRead.body.employee as Record<string, unknown>) ?? {})),
    );

    const peekLeave = await api(colleagueToken, 'GET', `/leave/${first.request.id}`);
    check("a colleague with view_own cannot read someone else's leave by id", peekLeave.status === 403, String(peekLeave.status));

    const hrLeave = await api(hrToken, 'GET', `/leave/${first.request.id}`);
    check('HR (view_all) reads it', hrLeave.status === 200 && hrLeave.body.id === first.request.id, String(hrLeave.status));

    const missing = await api(hrToken, 'GET', '/leave/does-not-exist');
    check('an unknown id is a 404, not an empty 200', missing.status === 404, String(missing.status));

    const typesStill = await api(workerToken, 'GET', '/leave/types');
    const balancesStill = await api(workerToken, 'GET', '/leave/balances');
    check(
      '/leave/types and /leave/balances still answer — /:id does not swallow them',
      typesStill.status === 200 &&
        Array.isArray(typesStill.body) &&
        balancesStill.status === 200 &&
        Array.isArray(balancesStill.body.balances),
      `${typesStill.status} / ${balancesStill.status}`,
    );

    // Filing over HTTP: the approval the engine raises links to the request.
    const filed = await api(workerToken, 'POST', '/leave', {
      leaveTypeId: leaveType.id,
      startDate: '2026-10-05',
      endDate: '2026-10-06',
      reason: `${TAG} by url`,
      proofNote: `${TAG} note for the approver`,
    });
    const filedId = String(filed.body.id ?? '');
    const submitted = await api(workerToken, 'POST', `/leave/${filedId}/submit`);
    check('a leave request files and submits over HTTP', filed.status === 201 && submitted.status === 200, `${filed.status} / ${submitted.status}`);

    const approvalRow = await prisma.approvalRequest.findFirst({
      where: { documentType: 'leave_request', documentId: filedId },
    });
    check(
      'the approval links to /g-hr/leave/<id>',
      approvalRow?.link === `/g-hr/leave/${filedId}`,
      `got ${approvalRow?.link}`,
    );
    const supervisorNote = await prisma.notification.findFirst({
      where: { userId: supervisor.id, link: `/g-hr/leave/${filedId}` },
    });
    check('and so does the notification the supervisor receives', !!supervisorNote);

    const submitAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'leave_request', entityId: filedId, action: 'SUBMITTED' },
    });
    check('submitting a leave request is audited', !!submitAudit);

    // The approver's door: a supervisor holding only view_own can open the
    // request they are asked to decide — and nothing else of the worker's.
    const ownOnly = await makeRole('zzhr_own_only', `${TAG} Own only`, ['ghr.leave.view_own', 'ghr.overtime.view_own']);
    await prisma.userRole.create({ data: { userId: supervisor.id, roleId: ownOnly.id } });
    const supervisorToken = signToken(supervisor.id, supervisor.email);

    const approverRead = await api(supervisorToken, 'GET', `/leave/${filedId}`);
    check(
      'the approver the engine routed it to reads it with only view_own',
      approverRead.status === 200 && approverRead.body.proofNote === `${TAG} note for the approver`,
      `${approverRead.status} ${JSON.stringify(approverRead.body).slice(0, 120)}`,
    );
    check('but is not offered the cancel button', approverRead.body.canCancel === false);
    const ownerRead = await api(workerToken, 'GET', `/leave/${filedId}`);
    check('the owner is', ownerRead.body.canCancel === true);

    const colleagueOnPending = await api(colleagueToken, 'GET', `/leave/${filedId}`);
    check('a colleague still cannot', colleagueOnPending.status === 403, String(colleagueOnPending.status));

    // Overtime had the same hole: the list was scoped, the record was not.
    const otOwn = await api(workerToken, 'GET', `/overtime/${ot.id}`);
    const otPeek = await api(colleagueToken, 'GET', `/overtime/${ot.id}`);
    const otHr = await api(hrToken, 'GET', `/overtime/${ot.id}`);
    const otApprover = await api(supervisorToken, 'GET', `/overtime/${ot.id}`);
    check('GET /overtime/:id — the owner reads it', otOwn.status === 200, String(otOwn.status));
    check(
      "a colleague with view_own cannot read someone else's overtime, or its rate",
      otPeek.status === 403,
      String(otPeek.status),
    );
    check('HR reads it', otHr.status === 200, String(otHr.status));
    check(
      'the supervisor who approved it reads it with only view_own',
      otApprover.status === 200 && otApprover.body.canFileActual === false,
      `${otApprover.status}`,
    );

    // Ctrl+K: own scope finds your own filings and nobody else's.
    type Hit = { kind: string; id: string; link: string };
    const hits = async (token: string, kind: string) =>
      (((await api(token, 'GET', `/search?q=${TAG}`)).body.hits as Hit[] | undefined) ?? []).filter(
        (h) => h.kind === kind,
      );
    const workerLeaveHits = await hits(workerToken, 'leave_request');
    check(
      'search finds the owner their own leave, linked to /g-hr/leave/:id',
      workerLeaveHits.some((h) => h.id === filedId && h.link === `/g-hr/leave/${filedId}`),
      JSON.stringify(workerLeaveHits).slice(0, 160),
    );
    check("a colleague's search finds none of it", (await hits(colleagueToken, 'leave_request')).length === 0);
    check(
      'HR finds it',
      (await hits(hrToken, 'leave_request')).some((h) => h.id === filedId),
    );
    const workerOtHits = await hits(workerToken, 'overtime_request');
    check(
      'search finds the owner their own overtime, linked to /g-hr/overtime/:id',
      workerOtHits.some((h) => h.id === ot.id && h.link === `/g-hr/overtime/${ot.id}`),
    );
    check("and a colleague's finds none of it", (await hits(colleagueToken, 'overtime_request')).length === 0);

    // The filing form starts on the job this person last filed against.
    const chargeable = await api(workerToken, 'GET', '/overtime/chargeable');
    const defaults = chargeable.body.defaults as { jobId: string | null; costCategoryId: string | null } | undefined;
    check(
      '/overtime/chargeable defaults to the last job and budget line filed against',
      chargeable.status === 200 && defaults?.jobId === job.id && defaults?.costCategoryId === labour.id,
      JSON.stringify(defaults),
    );
    const colleagueDefaults = (await api(colleagueToken, 'GET', '/overtime/chargeable')).body.defaults as
      | { jobId: string | null }
      | undefined;
    check('somebody who never filed starts on no job', colleagueDefaults?.jobId === null);

    // ══ Cancelling withdraws the approval ════════════════════════════════
    // A filing cancelled while it waits on the supervisor takes its request
    // with it, through the engine: CANCELLED, out of the queue, and the
    // supervisor told who cancelled it. The routes used to close the request
    // by hand, which told nobody and audited nothing on the request.
    console.log('\nCancelling withdraws the approval (over HTTP)');

    const cancelWithdraws = async (what: string, documentType: string, documentId: string, cancelPath: string, link: string) => {
      const open = await prisma.approvalRequest.findFirst({ where: { documentType, documentId, status: 'PENDING' } });
      const queued = !!open && (await pendingFor(supervisor.id)).some((r) => r.id === open.id);
      const res = await api(workerToken, 'POST', cancelPath);
      const closed = open ? await prisma.approvalRequest.findUnique({ where: { id: open.id } }) : null;
      check(
        `${what}: cancelling it closes its request CANCELLED`,
        res.status === 200 && closed?.status === 'CANCELLED' && !!closed.closedAt,
        `${res.status}, request ${closed?.status ?? 'none was open'}`,
      );
      check(
        `${what}: and takes it out of the supervisor's queue`,
        queued && !(await pendingFor(supervisor.id)).some((r) => r.id === open?.id),
      );
      const told = await prisma.notification.findMany({ where: { type: 'approval.withdrawn', link } });
      check(
        `${what}: the supervisor is told it was withdrawn, and by whom`,
        told.some((n) => n.userId === supervisor.id && n.body === `${open?.documentNumber} — cancelled by ${worker.name}`),
        JSON.stringify(told.map((n) => n.body)),
      );
      check(`${what}: the worker who cancelled it is not told what they just did`, !told.some((n) => n.userId === worker.id));
      return res;
    };
    // The engine audits the withdrawal on the same record the module audits
    // the cancellation on; both rows are kept, as they are on submission.
    const withdrawalRow = (summary: string | null) =>
      !!summary?.startsWith('Withdrawn from approval at ') && summary.endsWith(` — cancelled by ${worker.name}`);

    // The leave filed over HTTP above is still with the supervisor.
    const filedNumber = (await prisma.leaveRequest.findUniqueOrThrow({ where: { id: filedId } })).number;
    await cancelWithdraws('leave', 'leave_request', filedId, `/leave/${filedId}/cancel`, `/g-hr/leave/${filedId}`);
    const leaveTrail = await prisma.auditLog.findMany({
      where: { entityType: 'leave_request', entityId: filedId, action: 'CANCELLED' },
    });
    check(
      "the leave's trail keeps both: the engine's withdrawal at its step, and the leave's own cancellation",
      leaveTrail.length === 2 &&
        leaveTrail.some((a) => withdrawalRow(a.summary) && a.actorId === worker.id) &&
        leaveTrail.some((a) => a.summary === `${filedNumber} cancelled` && a.actorId === worker.id),
      JSON.stringify(leaveTrail.map((a) => a.summary)),
    );

    // Overtime called off while its prior approval is still being asked for.
    const calledOff = await api(workerToken, 'POST', '/overtime', {
      date: '2026-09-24',
      plannedStart: '17:00',
      plannedEnd: '20:00',
      dinnerBreak: false,
      reason: `${TAG} called off before it started`,
    });
    const calledOffId = String(calledOff.body.id ?? '');
    await cancelWithdraws(
      'overtime awaiting prior approval',
      'overtime_prior',
      calledOffId,
      `/overtime/${calledOffId}/cancel`,
      `/g-hr/overtime/${calledOffId}`,
    );

    // Every write audits — the two overtime writes that did not. The actual
    // hours filed above wait on the supervisor.
    const cancelOt = await cancelWithdraws(
      'overtime whose actual hours are filed',
      'overtime_request',
      unauthorised.id,
      `/overtime/${unauthorised.id}/cancel`,
      `/g-hr/overtime/${unauthorised.id}`,
    );
    const otTrail = await prisma.auditLog.findMany({
      where: { entityType: 'overtime_request', entityId: unauthorised.id, action: 'CANCELLED' },
    });
    const actualAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'overtime_request', entityId: unauthorised.id, action: 'SUBMITTED' },
    });
    check(
      'cancelling overtime is audited',
      cancelOt.status === 200 && otTrail.some((a) => a.summary === `${unauthorised.number} cancelled`),
      String(cancelOt.status),
    );
    check(
      "and the engine's withdrawal sits beside it on the same record",
      otTrail.length === 2 && otTrail.some((a) => withdrawalRow(a.summary)),
      JSON.stringify(otTrail.map((a) => a.summary)),
    );
    check('filing the actual hours is audited', !!actualAudit);
    const again2 = await api(workerToken, 'POST', `/overtime/${unauthorised.id}/cancel`);
    check('cancelling twice is refused', again2.status === 400, String(again2.status));

    // ══ Modify and pull back (Phase 2) ═══════════════════════════════════
    // A leave DRAFT is changed under the rules it was filed under; a pending
    // one is pulled back to draft first, through the engine. A prior filing
    // is changed while it waits on the supervisor — withdrawn and sent again
    // in one go; once authorised its plan is fixed. The actual hours are
    // pulled back and filed again. A decision that lands after any of it
    // changes nothing.
    console.log('\nModify and pull back (over HTTP)');

    const editorRole = await makeRole('zzhr_editor', `${TAG} Editor`, ['ghr.leave.edit_own', 'ghr.overtime.edit_own']);
    await prisma.userRole.create({ data: { userId: worker.id, roleId: editorRole.id } });
    const proofType = await prisma.leaveType.create({
      data: { code: `${TAG}SL`, name: `${TAG} Sick`, daysPerYear: D(5), requiresProof: true },
    });
    const withdrawnNotice = (link: string, body: string) =>
      prisma.notification.findFirst({ where: { userId: supervisor.id, type: 'approval.withdrawn', link, body } });
    const openRequest = (documentType: string, documentId: string) =>
      prisma.approvalRequest.findFirst({ where: { documentType, documentId, status: 'PENDING' } });
    const leaveBody = (over: Record<string, unknown> = {}) => ({
      leaveTypeId: leaveType.id,
      startDate: '2026-11-02',
      endDate: '2026-11-04',
      reason: `${TAG} changed plans`,
      ...over,
    });

    // ── Leave: a draft ──
    const draft = await api(workerToken, 'POST', '/leave', leaveBody({ endDate: '2026-11-03', reason: `${TAG} draft to change` }));
    const draftId = String(draft.body.id ?? '');
    const draftNumber = String(draft.body.number ?? '');
    const draftRead = await api(workerToken, 'GET', `/leave/${draftId}`);
    check(
      'a leave draft offers its owner Modify and Submit, and no pull-back',
      draft.status === 201 &&
        draftRead.body.canModify === true &&
        draftRead.body.canSubmit === true &&
        draftRead.body.canWithdraw === false,
      JSON.stringify({ m: draftRead.body.canModify, s: draftRead.body.canSubmit, w: draftRead.body.canWithdraw }),
    );

    const noRight = await api(colleagueToken, 'PUT', `/leave/${draftId}`, leaveBody());
    check('PUT /leave/:id — somebody holding no edit right is refused (403)', noRight.status === 403, String(noRight.status));
    await prisma.userRole.create({ data: { userId: colleague.id, roleId: editorRole.id } });
    const notTheirs = await api(colleagueToken, 'PUT', `/leave/${draftId}`, leaveBody());
    check(
      "a colleague holding edit_own cannot change someone else's draft (403)",
      notTheirs.status === 403 && String(notTheirs.body.error).includes('someone else'),
      `${notTheirs.status} ${JSON.stringify(notTheirs.body).slice(0, 120)}`,
    );

    const weekend = await api(workerToken, 'PUT', `/leave/${draftId}`, leaveBody({ startDate: '2026-11-08', endDate: '2026-11-08' }));
    check(
      'a change to a Sunday alone is refused — no working days',
      weekend.status === 400 && String(weekend.body.error).includes('no working days'),
      `${weekend.status} ${JSON.stringify(weekend.body).slice(0, 120)}`,
    );
    const clashing = await api(workerToken, 'PUT', `/leave/${draftId}`, leaveBody({ startDate: '2026-09-21', endDate: '2026-09-21' }));
    check(
      'a change onto days an approved request covers is refused',
      clashing.status === 400 && String(clashing.body.error).includes('already covers'),
      `${clashing.status} ${JSON.stringify(clashing.body).slice(0, 120)}`,
    );
    const unproven = await api(workerToken, 'PUT', `/leave/${draftId}`, leaveBody({ leaveTypeId: proofType.id }));
    check(
      'a change to a type that needs proof, with none noted, is refused',
      unproven.status === 400 && String(unproven.body.error).includes('supporting documentation'),
      `${unproven.status} ${JSON.stringify(unproven.body).slice(0, 120)}`,
    );

    const changed = await api(workerToken, 'PUT', `/leave/${draftId}`, leaveBody());
    const changedRow = await prisma.leaveRequest.findUnique({ where: { id: draftId } });
    check(
      'the owner changes the draft: the days are counted again (Mon–Wed is 3)',
      changed.status === 200 && changed.body.days === 3 && num(changedRow?.days) === 3 && changedRow?.reason === `${TAG} changed plans`,
      `${changed.status} ${JSON.stringify(changed.body).slice(0, 140)}`,
    );
    check(
      'the change is audited, with what it was and what it became',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'leave_request',
          entityId: draftId,
          action: 'UPDATED',
          summary: `${draftNumber} changed — 3 day(s) of ${leaveType.name}`,
          actorId: worker.id,
        },
      })),
    );
    const byHr = await api(hrToken, 'PUT', `/leave/${draftId}`, leaveBody({ reason: `${TAG} corrected by HR` }));
    check('HR (edit_all) may change somebody else’s draft', byHr.status === 200, `${byHr.status} ${JSON.stringify(byHr.body).slice(0, 120)}`);

    // ── Leave: submitted, so pulled back first ──
    const sent = await api(workerToken, 'POST', `/leave/${draftId}/submit`);
    const sentRead = await api(workerToken, 'GET', `/leave/${draftId}`);
    check(
      'once submitted it offers the pull-back instead of Modify and Submit',
      sent.status === 200 && sentRead.body.canModify === false && sentRead.body.canSubmit === false && sentRead.body.canWithdraw === true,
      `${sent.status} ${JSON.stringify({ m: sentRead.body.canModify, s: sentRead.body.canSubmit, w: sentRead.body.canWithdraw })}`,
    );
    const pendingPut = await api(workerToken, 'PUT', `/leave/${draftId}`, leaveBody());
    check(
      'a submitted request cannot be changed — it is pulled back first',
      pendingPut.status === 400 && String(pendingPut.body.error).includes('pull this one back'),
      `${pendingPut.status} ${JSON.stringify(pendingPut.body).slice(0, 120)}`,
    );
    const leaveOpen = await openRequest('leave_request', draftId);
    const strangerPull = await api(colleagueToken, 'POST', `/leave/${draftId}/withdraw`);
    check("a colleague cannot pull back someone else's request (403)", strangerPull.status === 403, String(strangerPull.status));

    const pulled = await api(workerToken, 'POST', `/leave/${draftId}/withdraw`);
    const pulledRow = await prisma.leaveRequest.findUnique({ where: { id: draftId } });
    const pulledRequest = leaveOpen ? await prisma.approvalRequest.findUnique({ where: { id: leaveOpen.id } }) : null;
    check(
      'POST /leave/:id/withdraw — the request goes back to DRAFT',
      pulled.status === 200 && pulledRow?.status === 'DRAFT',
      `${pulled.status} ${pulledRow?.status}`,
    );
    check(
      'and its approval request closes CANCELLED, out of the queue',
      pulledRequest?.status === 'CANCELLED' &&
        !!pulledRequest.closedAt &&
        !(await pendingFor(supervisor.id)).some((r) => r.id === leaveOpen?.id),
      pulledRequest?.status,
    );
    check(
      'the supervisor is told it was pulled back, and by whom',
      !!(await withdrawnNotice(`/g-hr/leave/${draftId}`, `${draftNumber} — pulled back to draft by ${worker.name}`)),
    );
    check(
      'the pull-back is audited on the request',
      !!(await prisma.auditLog.findFirst({
        where: { entityType: 'leave_request', entityId: draftId, summary: `${draftNumber} pulled back to draft` },
      })),
    );
    const usedBeforeLateDecision = (await leaveBalance(employee.id, leaveType.id, 2026)).used;
    await expectRejection(
      'a decision arriving after the pull-back is refused by the engine',
      () => act({ requestId: leaveOpen!.id, userId: supervisor.id, action: 'APPROVED' }),
      'no longer open',
    );
    const afterLateDecision = await prisma.leaveRequest.findUnique({ where: { id: draftId } });
    check(
      'and changes nothing: still DRAFT, no days drawn',
      afterLateDecision?.status === 'DRAFT' && (await leaveBalance(employee.id, leaveType.id, 2026)).used === usedBeforeLateDecision,
      afterLateDecision?.status,
    );
    const pullTwice = await api(workerToken, 'POST', `/leave/${draftId}/withdraw`);
    check(
      'a draft has nothing to pull back',
      pullTwice.status === 400 && String(pullTwice.body.error).includes('nothing to pull back'),
      `${pullTwice.status} ${JSON.stringify(pullTwice.body).slice(0, 120)}`,
    );
    const resent = await api(workerToken, 'PUT', `/leave/${draftId}`, leaveBody({ endDate: '2026-11-03' }));
    const resubmitted = await api(workerToken, 'POST', `/leave/${draftId}/submit`);
    const fresh = await openRequest('leave_request', draftId);
    check(
      'changed again and resubmitted, it is asked afresh, at the new figure',
      resent.status === 200 &&
        resubmitted.status === 200 &&
        !!fresh &&
        fresh.id !== leaveOpen?.id &&
        fresh.requesterId === worker.id &&
        fresh.subject.includes('— 2 day(s)'),
      `${resent.status}/${resubmitted.status} ${fresh?.subject}`,
    );

    // The pull-back claims the request first: its approval, landing after,
    // must not bring it back APPROVED or draw the days.
    const raced = await fileLeave('2026-11-16', '2026-11-16', 1);
    await prisma.leaveRequest.update({ where: { id: raced.request.id }, data: { status: 'DRAFT' } });
    const usedBeforeRace = (await leaveBalance(employee.id, leaveType.id, 2026)).used;
    await act({ requestId: raced.approval.id, userId: supervisor.id, action: 'APPROVED' });
    const racedAfter = await prisma.leaveRequest.findUnique({ where: { id: raced.request.id } });
    check(
      'a leave pulled back while its approval was decided stays DRAFT and draws nothing',
      racedAfter?.status === 'DRAFT' && (await leaveBalance(employee.id, leaveType.id, 2026)).used === usedBeforeRace,
      racedAfter?.status,
    );
    check(
      'its trail says the approval came after the pull-back',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'leave_request',
          entityId: raced.request.id,
          summary: `${raced.request.number} was approved after it was pulled back to draft — not applied`,
        },
      })),
    );
    // A decision that claimed the request first — approved, its subscriber
    // not yet run: nothing to withdraw, so the pull-back rolls back and the
    // decision is left to apply.
    const decidedFirst = await prisma.leaveRequest.create({
      data: {
        number: await nextNumber('leave_request'),
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        startDate: day('2026-11-23'),
        endDate: day('2026-11-23'),
        days: D(1),
        reason: `${TAG} decided first`,
        status: 'PENDING_APPROVAL',
      },
    });
    const decidedAsk = (documentType: string, documentId: string, number: string, returned = false) =>
      prisma.approvalRequest.create({
        data: {
          documentType,
          documentId,
          documentNumber: number,
          subject: `${TAG} decided a moment ago`,
          requesterId: worker.id,
          // A return closes the request CANCELLED, as a withdrawal does; the
          // RETURNED action on it is what tells the two apart.
          status: returned ? 'CANCELLED' : 'APPROVED',
          closedAt: new Date(),
          actions: {
            create: { sequence: 1, approverId: supervisor.id, action: returned ? 'RETURNED' : 'APPROVED' },
          },
        },
      });
    await decidedAsk('leave_request', decidedFirst.id, decidedFirst.number);
    const tooLate = await api(workerToken, 'POST', `/leave/${decidedFirst.id}/withdraw`);
    const decidedFirstAfter = await prisma.leaveRequest.findUnique({ where: { id: decidedFirst.id } });
    check(
      'when nothing was left to withdraw the pull-back is refused and rolled back',
      tooLate.status === 400 && String(tooLate.body.error).includes('decided a moment ago') && decidedFirstAfter?.status === 'PENDING_APPROVAL',
      `${tooLate.status} ${decidedFirstAfter?.status}`,
    );
    const returnedFirst = await prisma.leaveRequest.create({
      data: {
        number: await nextNumber('leave_request'),
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        startDate: day('2026-11-24'),
        endDate: day('2026-11-24'),
        days: D(1),
        reason: `${TAG} returned first`,
        status: 'PENDING_APPROVAL',
      },
    });
    await decidedAsk('leave_request', returnedFirst.id, returnedFirst.number, true);
    const returnedPull = await api(workerToken, 'POST', `/leave/${returnedFirst.id}/withdraw`);
    const returnedAfter = await prisma.leaveRequest.findUnique({ where: { id: returnedFirst.id } });
    check(
      'a request RETURNED a moment ago (closed CANCELLED, the return on it) is a decision too: refused',
      returnedPull.status === 400 && String(returnedPull.body.error).includes('decided a moment ago') && returnedAfter?.status === 'PENDING_APPROVAL',
      `${returnedPull.status} ${returnedAfter?.status}`,
    );
    // Stranded: reads PENDING_APPROVAL, yet no request was ever opened — so
    // nothing is coming, and the pull-back must not claim a decision did.
    const strandedLeave = await prisma.leaveRequest.create({
      data: {
        number: await nextNumber('leave_request'),
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        startDate: day('2026-11-25'),
        endDate: day('2026-11-25'),
        days: D(1),
        reason: `${TAG} stranded`,
        status: 'PENDING_APPROVAL',
      },
    });
    const strandedPull = await api(workerToken, 'POST', `/leave/${strandedLeave.id}/withdraw`);
    const strandedLeaveAfter = await prisma.leaveRequest.findUnique({ where: { id: strandedLeave.id } });
    check(
      'a request stranded with nobody asked comes back to draft all the same',
      strandedPull.status === 200 && strandedLeaveAfter?.status === 'DRAFT',
      `${strandedPull.status} ${strandedLeaveAfter?.status} ${JSON.stringify(strandedPull.body).slice(0, 100)}`,
    );
    check(
      'and its trail says nothing was with an approver',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'leave_request',
          entityId: strandedLeave.id,
          summary: `${strandedLeave.number} pulled back to draft — nothing was with an approver`,
        },
      })),
    );

    // ── Overtime: the prior filing, changed while it waits ──
    const plan = (over: Record<string, unknown> = {}) => ({
      date: '2026-11-05',
      plannedStart: '17:00',
      plannedEnd: '20:00',
      dinnerBreak: false,
      reason: `${TAG} plan to change`,
      ...over,
    });
    const filedOt = await api(workerToken, 'POST', '/overtime', plan());
    const otId = String(filedOt.body.id ?? '');
    const otNumber = String(filedOt.body.number ?? '');
    const otLink = `/g-hr/overtime/${otId}`;
    const firstAsk = await openRequest('overtime_prior', otId);
    const otRead = await api(workerToken, 'GET', `/overtime/${otId}`);
    check(
      'a filing awaiting authorisation offers its owner Modify, and no pull-back',
      filedOt.status === 201 && otRead.body.canModify === true && otRead.body.canWithdraw === false,
      `${filedOt.status} ${JSON.stringify({ m: otRead.body.canModify, w: otRead.body.canWithdraw })}`,
    );
    const pullPrior = await api(workerToken, 'POST', `/overtime/${otId}/withdraw`);
    check(
      'a prior filing is modified, not pulled back',
      pullPrior.status === 400 && String(pullPrior.body.error).includes('modify it instead'),
      `${pullPrior.status} ${JSON.stringify(pullPrior.body).slice(0, 120)}`,
    );
    const otStranger = await api(colleagueToken, 'PUT', `/overtime/${otId}`, plan());
    check("PUT /overtime/:id — a colleague cannot change someone else's filing (403)", otStranger.status === 403, String(otStranger.status));
    // Exactly the dinner break, with the break taken: nothing left to work.
    const zero = await api(
      workerToken,
      'PUT',
      `/overtime/${otId}`,
      plan({ plannedStart: settings.dinnerBreakStart, plannedEnd: settings.dinnerBreakEnd, dinnerBreak: true }),
    );
    const noJob = await api(workerToken, 'PUT', `/overtime/${otId}`, plan({ jobId: 'does-not-exist' }));
    check(
      'a change to zero hours, or onto a project that does not exist, is refused',
      zero.status === 400 &&
        String(zero.body.error).includes('zero hours') &&
        noJob.status === 400 &&
        String(noJob.body.error).includes('does not exist'),
      `${zero.status} / ${noJob.status} ${JSON.stringify(noJob.body).slice(0, 100)}`,
    );

    // The supervisor is about to be unreachable: the change is refused before
    // the filing is taken off their desk.
    await prisma.user.update({ where: { id: worker.id }, data: { supervisorId: worker.id } });
    const unroutable = await api(workerToken, 'PUT', `/overtime/${otId}`, plan({ plannedEnd: '21:00' }));
    await prisma.user.update({ where: { id: worker.id }, data: { supervisorId: supervisor.id } });
    const stillAsked = firstAsk ? await prisma.approvalRequest.findUnique({ where: { id: firstAsk.id } }) : null;
    const stillPlanned = await prisma.overtimeRequest.findUnique({ where: { id: otId } });
    check(
      'a change that could not be sent again is refused before anything is withdrawn',
      unroutable.status === 400 && stillAsked?.status === 'PENDING' && num(stillPlanned?.estimatedHours) === 3,
      `${unroutable.status} ${stillAsked?.status} ${num(stillPlanned?.estimatedHours)}h`,
    );

    const asksBefore = await prisma.notification.count({ where: { userId: supervisor.id, type: 'approval.required', link: otLink } });
    const otChanged = await api(workerToken, 'PUT', `/overtime/${otId}`, plan({ plannedEnd: '21:00', reason: `${TAG} plan changed` }));
    const otChangedRow = await prisma.overtimeRequest.findUnique({ where: { id: otId } });
    const firstAskAfter = firstAsk ? await prisma.approvalRequest.findUnique({ where: { id: firstAsk.id } }) : null;
    const secondAsk = await openRequest('overtime_prior', otId);
    check(
      'the owner changes it: the estimate is worked out again (17:00–21:00 is 4h), still awaiting authorisation',
      otChanged.status === 200 && otChangedRow?.stage === 'PRIOR' && num(otChangedRow.estimatedHours) === 4,
      `${otChanged.status} ${otChangedRow?.stage} ${num(otChangedRow?.estimatedHours)}h ${JSON.stringify(otChanged.body).slice(0, 100)}`,
    );
    check(
      'the request the supervisor had is withdrawn (CANCELLED), and they are told why',
      firstAskAfter?.status === 'CANCELLED' &&
        !!(await withdrawnNotice(otLink, `${otNumber} — changed by ${worker.name} and sent again`)),
      firstAskAfter?.status,
    );
    check(
      'and it is sent again from the first step, at the new figure, in the employee’s name',
      !!secondAsk &&
        secondAsk.id !== firstAsk?.id &&
        secondAsk.requesterId === worker.id &&
        secondAsk.subject.includes('4h prior approval') &&
        (await prisma.notification.count({ where: { userId: supervisor.id, type: 'approval.required', link: otLink } })) === asksBefore + 1,
      secondAsk?.subject,
    );
    check(
      'the change is audited',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'overtime_request',
          entityId: otId,
          action: 'UPDATED',
          summary: `${otNumber} changed before authorisation — 4h estimated, sent again`,
        },
      })),
    );
    await expectRejection(
      'the withdrawn request can no longer be decided',
      () => act({ requestId: firstAsk!.id, userId: supervisor.id, action: 'APPROVED' }),
      'no longer open',
    );
    const otAfterLate = await prisma.overtimeRequest.findUnique({ where: { id: otId } });
    check('so the change stands: still awaiting authorisation, never authorised', otAfterLate?.stage === 'PRIOR' && otAfterLate.priorApprovedAt === null);

    // Authorised: the plan is now what was approved.
    await act({ requestId: secondAsk!.id, userId: supervisor.id, action: 'APPROVED' });
    const authorisedPut = await api(workerToken, 'PUT', `/overtime/${otId}`, plan({ plannedEnd: '22:00' }));
    const authorisedRead = await api(workerToken, 'GET', `/overtime/${otId}`);
    check(
      'once authorised the plan cannot be changed — cancel and file again',
      authorisedPut.status === 400 && String(authorisedPut.body.error).includes('authorised as planned') && authorisedRead.body.canModify === false,
      `${authorisedPut.status} ${JSON.stringify(authorisedPut.body).slice(0, 120)}`,
    );

    // ── Overtime: the actual hours, pulled back and filed again ──
    const filedActual = await api(workerToken, 'POST', `/overtime/${otId}/actual`, { actualStart: '17:00', actualEnd: '21:00' });
    const actualAsk = await openRequest('overtime_request', otId);
    const actualRead = await api(workerToken, 'GET', `/overtime/${otId}`);
    check(
      'filed actual hours offer their owner the pull-back, and no Modify',
      filedActual.status === 200 && actualRead.body.canWithdraw === true && actualRead.body.canModify === false,
      `${filedActual.status} ${JSON.stringify({ m: actualRead.body.canModify, w: actualRead.body.canWithdraw })}`,
    );
    const actualPut = await api(workerToken, 'PUT', `/overtime/${otId}`, plan());
    check(
      'filed hours are not changed in place — they are pulled back',
      actualPut.status === 400 && String(actualPut.body.error).includes('pull them back'),
      `${actualPut.status} ${JSON.stringify(actualPut.body).slice(0, 120)}`,
    );
    const hrPull = await api(hrToken, 'POST', `/overtime/${otId}/withdraw`);
    const colleaguePull = await api(colleagueToken, 'POST', `/overtime/${otId}/withdraw`);
    check(
      'only whoever may file them again pulls them back — not HR, not a colleague (403)',
      hrPull.status === 403 && colleaguePull.status === 403,
      `${hrPull.status} / ${colleaguePull.status}`,
    );
    const otPulled = await api(workerToken, 'POST', `/overtime/${otId}/withdraw`);
    const otPulledRow = await prisma.overtimeRequest.findUnique({ where: { id: otId } });
    const actualAskAfter = actualAsk ? await prisma.approvalRequest.findUnique({ where: { id: actualAsk.id } }) : null;
    check(
      'POST /overtime/:id/withdraw — back to authorised, the filed hours cleared',
      otPulled.status === 200 && otPulledRow?.stage === 'PRIOR_APPROVED' && otPulledRow.actualHours === null && otPulledRow.actualStart === null,
      `${otPulled.status} ${otPulledRow?.stage} ${otPulledRow?.actualHours}`,
    );
    check(
      'its request closes CANCELLED, and the supervisor is told',
      actualAskAfter?.status === 'CANCELLED' && !!(await withdrawnNotice(otLink, `${otNumber} — pulled back by ${worker.name}`)),
      actualAskAfter?.status,
    );
    check(
      'the pull-back is audited with the hours it took back',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'overtime_request',
          entityId: otId,
          summary: `${otNumber} actual hours pulled back (4h, 17:00–21:00) — to be filed again`,
        },
      })),
    );
    await expectRejection(
      'a decision arriving after the pull-back is refused by the engine',
      () => act({ requestId: actualAsk!.id, userId: supervisor.id, action: 'APPROVED' }),
      'no longer open',
    );
    const refiled = await api(workerToken, 'POST', `/overtime/${otId}/actual`, {
      actualStart: '17:00',
      actualEnd: '20:00',
      varianceNote: `${TAG} finished early`,
    });
    const refiledRow = await prisma.overtimeRequest.findUnique({ where: { id: otId } });
    check(
      'the hours are filed again — the change — and nothing has posted',
      refiled.status === 200 &&
        refiledRow?.stage === 'ACTUAL_FILED' &&
        num(refiledRow.actualHours) === 3 &&
        (await prisma.jobCostEntry.count({ where: { sourceType: 'overtime_request', sourceId: otId } })) === 0,
      `${refiled.status} ${refiledRow?.stage} ${num(refiledRow?.actualHours)}h`,
    );

    // The pull-back claims the filing first: the hours' final approval,
    // landing after, must post nothing.
    const racedOt = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-11-06'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(2),
        stage: 'ACTUAL_FILED',
        actualStart: '17:00',
        actualEnd: '20:00',
        actualHours: D(2),
        reason: `${TAG} pulled back while HR decided`,
        jobId: job.id,
        costCategoryId: labour.id,
      },
    });
    const racedAsk = await submitForApproval({
      documentType: 'overtime_request',
      documentId: racedOt.id,
      documentNumber: racedOt.number,
      subject: `${TAG} pulled back`,
      requesterId: worker.id,
    });
    await act({ requestId: racedAsk.id, userId: supervisor.id, action: 'APPROVED' });
    await prisma.overtimeRequest.update({ where: { id: racedOt.id }, data: { stage: 'PRIOR_APPROVED' } });
    await act({ requestId: racedAsk.id, userId: hrOfficer.id, action: 'APPROVED' });
    const racedOtAfter = await prisma.overtimeRequest.findUnique({ where: { id: racedOt.id } });
    check(
      'hours pulled back while HR decided stay pulled back, and post no cost',
      racedOtAfter?.stage === 'PRIOR_APPROVED' &&
        racedOtAfter.amount === null &&
        (await prisma.jobCostEntry.count({ where: { sourceType: 'overtime_request', sourceId: racedOt.id } })) === 0,
      racedOtAfter?.stage,
    );
    check(
      'its trail says the approval came after the pull-back',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'overtime_request',
          entityId: racedOt.id,
          summary: `${racedOt.number} was approved after it was pulled back — not applied`,
        },
      })),
    );
    const notPending = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-11-09'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(3),
        stage: 'ACTUAL_FILED',
        actualStart: '17:00',
        actualEnd: '20:00',
        actualHours: D(3),
        reason: `${TAG} decided before the pull-back`,
      },
    });
    await decidedAsk('overtime_request', notPending.id, notPending.number);
    const otTooLate = await api(workerToken, 'POST', `/overtime/${notPending.id}/withdraw`);
    const notPendingAfter = await prisma.overtimeRequest.findUnique({ where: { id: notPending.id } });
    check(
      'when nothing was left to withdraw the pull-back is refused and rolled back',
      otTooLate.status === 400 &&
        String(otTooLate.body.error).includes('decided a moment ago') &&
        notPendingAfter?.stage === 'ACTUAL_FILED' &&
        num(notPendingAfter.actualHours) === 3,
      `${otTooLate.status} ${notPendingAfter?.stage}`,
    );
    // Stranded: filed while the engine refused it, before the filing routes
    // put a refusal back — "awaiting approval" with nobody asked.
    const strandedHours = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-11-11'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(3),
        stage: 'ACTUAL_FILED',
        actualStart: '17:00',
        actualEnd: '20:00',
        actualHours: D(3),
        reason: `${TAG} hours stranded`,
      },
    });
    const strandedHoursPull = await api(workerToken, 'POST', `/overtime/${strandedHours.id}/withdraw`);
    const strandedHoursAfter = await prisma.overtimeRequest.findUnique({ where: { id: strandedHours.id } });
    check(
      'hours stranded with nobody asked come back to authorised all the same, to be filed again',
      strandedHoursPull.status === 200 && strandedHoursAfter?.stage === 'PRIOR_APPROVED' && strandedHoursAfter.actualHours === null,
      `${strandedHoursPull.status} ${strandedHoursAfter?.stage} ${JSON.stringify(strandedHoursPull.body).slice(0, 100)}`,
    );
    check(
      'and the trail says nothing was with an approver',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'overtime_request',
          entityId: strandedHours.id,
          summary: { contains: '(nothing was with an approver)' },
        },
      })),
    );
    // The prior filing likewise: decided a moment ago, it stands; stranded,
    // the change is simply sent.
    const priorDecided = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-11-12'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(3),
        dinnerBreak: false,
        stage: 'PRIOR',
        reason: `${TAG} prior decided first`,
      },
    });
    await decidedAsk('overtime_prior', priorDecided.id, priorDecided.number);
    const priorDecidedPut = await api(
      workerToken,
      'PUT',
      `/overtime/${priorDecided.id}`,
      plan({ date: '2026-11-12', plannedEnd: '21:00', reason: `${TAG} prior decided first` }),
    );
    const priorDecidedAfter = await prisma.overtimeRequest.findUnique({ where: { id: priorDecided.id } });
    check(
      'a change to a prior filing decided a moment ago is refused, and nothing is written',
      priorDecidedPut.status === 400 &&
        String(priorDecidedPut.body.error).includes('decided a moment ago') &&
        priorDecidedAfter?.plannedEnd === '20:00' &&
        !(await openRequest('overtime_prior', priorDecided.id)),
      `${priorDecidedPut.status} ${priorDecidedAfter?.plannedEnd}`,
    );
    const strandedPrior = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: employee.id,
        date: day('2026-11-13'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(3),
        dinnerBreak: false,
        stage: 'PRIOR',
        reason: `${TAG} prior stranded`,
      },
    });
    const strandedPriorPut = await api(
      workerToken,
      'PUT',
      `/overtime/${strandedPrior.id}`,
      plan({ date: '2026-11-13', plannedEnd: '21:00', reason: `${TAG} prior stranded` }),
    );
    const strandedPriorAsk = await openRequest('overtime_prior', strandedPrior.id);
    check(
      'a prior filing stranded with nobody asked is changed and sent — for the first time',
      strandedPriorPut.status === 200 &&
        !!strandedPriorAsk &&
        strandedPriorAsk.requesterId === worker.id &&
        strandedPriorAsk.subject.includes('4h prior approval'),
      `${strandedPriorPut.status} ${strandedPriorAsk?.subject} ${JSON.stringify(strandedPriorPut.body).slice(0, 100)}`,
    );
    check(
      'and its trail says nothing was with an approver',
      !!(await prisma.auditLog.findFirst({
        where: {
          entityType: 'overtime_request',
          entityId: strandedPrior.id,
          summary: `${strandedPrior.number} changed before authorisation — 4h estimated, sent for authorisation (nothing was with an approver)`,
        },
      })),
    );

    // ── A filing the engine refuses is put back, and burns no number ──
    // Someone who reports to themselves: step 1 would route only to them.
    const loner = await makeUser('ZZ Loner', 'loner@verifyhr.local', [workerRole.id, editorRole.id]);
    await prisma.user.update({ where: { id: loner.id }, data: { supervisorId: loner.id } });
    const lonerEmployee = await prisma.employee.create({
      data: { employeeNo: `${TAG}-005`, firstName: 'Lone', lastName: 'Ranger', userId: loner.id },
    });
    const lonerToken = signToken(loner.id, loner.email);
    const lonerOt = await api(lonerToken, 'POST', '/overtime', plan({ reason: `${TAG} nobody to ask` }));
    check(
      'POST /overtime the engine would refuse is refused before anything is written — naming the real cause, their "Reports to"',
      lonerOt.status === 400 &&
        String(lonerOt.body.error).includes('"Reports to" names themselves') &&
        (await prisma.overtimeRequest.count({ where: { employeeId: lonerEmployee.id } })) === 0,
      `${lonerOt.status} ${JSON.stringify(lonerOt.body).slice(0, 120)}`,
    );
    const lonerAuthorised = await prisma.overtimeRequest.create({
      data: {
        number: await nextNumber('overtime_request'),
        employeeId: lonerEmployee.id,
        date: day('2026-11-10'),
        plannedStart: '17:00',
        plannedEnd: '20:00',
        estimatedHours: D(3),
        dinnerBreak: false,
        stage: 'PRIOR_APPROVED',
        reason: `${TAG} authorised, nobody for the hours`,
      },
    });
    const lonerActual = await api(lonerToken, 'POST', `/overtime/${lonerAuthorised.id}/actual`, { actualStart: '17:00', actualEnd: '20:00' });
    const lonerActualAfter = await prisma.overtimeRequest.findUnique({ where: { id: lonerAuthorised.id } });
    check(
      'actual hours the engine would refuse leave the filing authorised and unfiled',
      lonerActual.status === 400 && lonerActualAfter?.stage === 'PRIOR_APPROVED' && lonerActualAfter.actualHours === null,
      `${lonerActual.status} ${lonerActualAfter?.stage}`,
    );
    const lonerLeave = await api(lonerToken, 'POST', '/leave', leaveBody({ reason: `${TAG} nobody to ask` }));
    const lonerLeaveId = String(lonerLeave.body.id ?? '');
    const lonerSubmit = await api(lonerToken, 'POST', `/leave/${lonerLeaveId}/submit`);
    const lonerLeaveRead = await api(lonerToken, 'GET', `/leave/${lonerLeaveId}`);
    check(
      'a leave submission the engine refuses stays a DRAFT, still offering Submit and Modify',
      lonerSubmit.status === 400 &&
        lonerLeaveRead.body.status === 'DRAFT' &&
        lonerLeaveRead.body.canSubmit === true &&
        lonerLeaveRead.body.canModify === true,
      `${lonerSubmit.status} ${lonerLeaveRead.body.status}`,
    );

    // ── Submitting a leave draft runs the filing's rules again ──
    // The clash check ignores drafts, so two drafts for the same days could
    // otherwise both reach an approver — and, both approved, both draw.
    console.log('\nSubmitting re-checks; the employee is the requester (over HTTP)');
    const twinA = await api(workerToken, 'POST', '/leave', leaveBody({ startDate: '2026-12-01', endDate: '2026-12-02', reason: `${TAG} twin A` }));
    const twinB = await api(workerToken, 'POST', '/leave', leaveBody({ startDate: '2026-12-01', endDate: '2026-12-02', reason: `${TAG} twin B` }));
    const twinAId = String(twinA.body.id ?? '');
    const twinBId = String(twinB.body.id ?? '');
    check('two drafts for the same days are both saved — a draft is with nobody', twinA.status === 201 && twinB.status === 201);
    const sendA = await api(workerToken, 'POST', `/leave/${twinAId}/submit`);
    const sendB = await api(workerToken, 'POST', `/leave/${twinBId}/submit`);
    const twinBRow = await prisma.leaveRequest.findUnique({ where: { id: twinBId } });
    check(
      'the first submitted goes; the second is refused — the first already covers those days — and stays a DRAFT',
      sendA.status === 200 &&
        sendB.status === 400 &&
        String(sendB.body.error).includes(`${twinA.body.number} already covers`) &&
        twinBRow?.status === 'DRAFT' &&
        !(await openRequest('leave_request', twinBId)),
      `${sendA.status}/${sendB.status} ${twinBRow?.status} ${JSON.stringify(sendB.body).slice(0, 120)}`,
    );
    // Pulled back, the first frees its days: the second is sent over them, and
    // the first can then not be sent again on top of it.
    const pullA = await api(workerToken, 'POST', `/leave/${twinAId}/withdraw`);
    const sendB2 = await api(workerToken, 'POST', `/leave/${twinBId}/submit`);
    const sendA2 = await api(workerToken, 'POST', `/leave/${twinAId}/submit`);
    const twinARow = await prisma.leaveRequest.findUnique({ where: { id: twinAId } });
    check(
      'pull one back, send the other over its days, and the first is refused on resubmission — still a DRAFT',
      pullA.status === 200 &&
        sendB2.status === 200 &&
        sendA2.status === 400 &&
        String(sendA2.body.error).includes(`${twinB.body.number} already covers`) &&
        twinARow?.status === 'DRAFT',
      `${pullA.status}/${sendB2.status}/${sendA2.status} ${twinARow?.status}`,
    );
    // The days are counted again on submission: what the approver is asked
    // for is what the record says and what the balance will draw.
    await prisma.leaveRequest.update({
      where: { id: twinAId },
      data: { startDate: day('2026-12-07'), endDate: day('2026-12-09'), days: D(1) },
    });
    const sendA3 = await api(workerToken, 'POST', `/leave/${twinAId}/submit`);
    const twinA3 = await prisma.leaveRequest.findUnique({ where: { id: twinAId } });
    const twinAAsk = await openRequest('leave_request', twinAId);
    check(
      'a draft carrying a stale day count is counted again on submission (Mon–Wed is 3), and the approver is asked for 3',
      sendA3.status === 200 && twinA3?.status === 'PENDING_APPROVAL' && num(twinA3.days) === 3 && !!twinAAsk?.subject.includes('— 3 day(s)'),
      `${sendA3.status} ${num(twinA3?.days)} ${twinAAsk?.subject}`,
    );

    // A super admin sending somebody's draft on files it in the EMPLOYEE's
    // name, so the employee can never approve their own leave.
    const admin = await makeUser('ZZ Admin', 'admin@verifyhr.local', []);
    await prisma.user.update({ where: { id: admin.id }, data: { isSuperAdmin: true } });
    const adminToken = signToken(admin.id, admin.email);
    const forAdmin = await api(workerToken, 'POST', '/leave', leaveBody({ startDate: '2026-12-14', endDate: '2026-12-14', reason: `${TAG} sent on by an admin` }));
    const forAdminId = String(forAdmin.body.id ?? '');
    const draftStamp = (await prisma.leaveRequest.findUnique({ where: { id: forAdminId } }))?.updatedAt;
    await api(workerToken, 'PUT', `/leave/${forAdminId}`, leaveBody({ startDate: '2026-12-14', endDate: '2026-12-14', reason: `${TAG} sent on by an admin, changed` }));
    const changedStamp = (await prisma.leaveRequest.findUnique({ where: { id: forAdminId } }))?.updatedAt;
    check(
      'a change moves the draft’s updatedAt — what the submission and the next change claim against',
      !!draftStamp && !!changedStamp && changedStamp.getTime() > draftStamp.getTime(),
    );
    const adminSend = await api(adminToken, 'POST', `/leave/${forAdminId}/submit`);
    const adminAsk = await openRequest('leave_request', forAdminId);
    check(
      'a super admin submitting the worker’s draft files it in the worker’s name',
      adminSend.status === 200 && adminAsk?.requesterId === worker.id,
      `${adminSend.status} ${adminAsk?.requesterId === admin.id ? 'the admin' : adminAsk?.requesterId}`,
    );
    await expectRejection(
      'so the worker cannot approve it',
      () => act({ requestId: adminAsk!.id, userId: worker.id, action: 'APPROVED' }),
      'raised yourself',
    );

    // HR changing the worker's prior filing: sent again in the worker's name,
    // and the worker is told it was taken off the supervisor's desk.
    const hrEdit = await api(workerToken, 'POST', '/overtime', plan({ date: '2026-12-03', reason: `${TAG} HR corrects the plan` }));
    const hrEditId = String(hrEdit.body.id ?? '');
    const hrFirstAsk = await openRequest('overtime_prior', hrEditId);
    const hrView = await api(hrToken, 'GET', `/overtime/${hrEditId}`);
    const workerView = await api(workerToken, 'GET', `/overtime/${hrEditId}`);
    check(
      'the record says whose it is, and prices at the employee’s rate whoever reads it',
      hrView.body.own === false &&
        workerView.body.own === true &&
        hrView.body.canModify === true &&
        JSON.stringify(hrView.body.rate) === JSON.stringify(workerView.body.rate),
      `${hrView.body.own}/${workerView.body.own} ${JSON.stringify(hrView.body.rate)}`,
    );
    const byHrOt = await api(hrToken, 'PUT', `/overtime/${hrEditId}`, plan({ date: '2026-12-03', plannedEnd: '21:00', reason: `${TAG} HR corrects the plan` }));
    const hrSecondAsk = await openRequest('overtime_prior', hrEditId);
    check(
      'HR (edit_all) changes the worker’s filing, and it is sent again in the WORKER’s name',
      byHrOt.status === 200 && !!hrSecondAsk && hrSecondAsk.id !== hrFirstAsk?.id && hrSecondAsk.requesterId === worker.id,
      `${byHrOt.status} ${hrSecondAsk?.requesterId === hrOfficer.id ? 'HR' : hrSecondAsk?.requesterId} ${JSON.stringify(byHrOt.body).slice(0, 100)}`,
    );
    check(
      'and the worker is told the request was withdrawn — somebody else changed it',
      !!(await prisma.notification.findFirst({
        where: {
          userId: worker.id,
          type: 'approval.withdrawn',
          link: `/g-hr/overtime/${hrEditId}`,
          body: `${hrEdit.body.number} — changed by ${hrOfficer.name} and sent again`,
        },
      })),
    );
    const plain = await makeUser('ZZ Plain', 'plain@verifyhr.local', [workerRole.id]);
    const plainPut = await api(signToken(plain.id, plain.email), 'PUT', `/overtime/${hrEditId}`, plan({ date: '2026-12-03' }));
    check('PUT /overtime/:id — somebody holding no edit right is refused (403)', plainPut.status === 403, String(plainPut.status));

    // The actual hours: a super admin filing them files them in the worker's
    // name; a project or budget line named with them is checked like a plan's.
    const authorisedFor = async (date: string, reason: string) =>
      prisma.overtimeRequest.create({
        data: {
          number: await nextNumber('overtime_request'),
          employeeId: employee.id,
          date: day(date),
          plannedStart: '17:00',
          plannedEnd: '20:00',
          estimatedHours: D(3),
          dinnerBreak: false,
          stage: 'PRIOR_APPROVED',
          reason,
        },
      });
    const adminFiles = await authorisedFor('2026-12-04', `${TAG} hours filed by an admin`);
    const adminActual = await api(adminToken, 'POST', `/overtime/${adminFiles.id}/actual`, { actualStart: '17:00', actualEnd: '20:00' });
    const adminActualAsk = await openRequest('overtime_request', adminFiles.id);
    check(
      'a super admin filing the worker’s actual hours files them in the worker’s name',
      adminActual.status === 200 && adminActualAsk?.requesterId === worker.id,
      `${adminActual.status} ${adminActualAsk?.requesterId === admin.id ? 'the admin' : adminActualAsk?.requesterId}`,
    );

    const charged = await authorisedFor('2026-12-08', `${TAG} hours charged on filing`);
    const strayJob = await api(workerToken, 'POST', `/overtime/${charged.id}/actual`, { actualStart: '17:00', actualEnd: '20:00', jobId: 'does-not-exist' });
    const strayLine = await api(workerToken, 'POST', `/overtime/${charged.id}/actual`, {
      actualStart: '17:00',
      actualEnd: '20:00',
      jobId: job.id,
      costCategoryId: 'does-not-exist',
    });
    const jobStatus = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status;
    await prisma.job.update({ where: { id: job.id }, data: { status: 'TURNED_OVER' } });
    const closedJob = await api(workerToken, 'POST', `/overtime/${charged.id}/actual`, { actualStart: '17:00', actualEnd: '20:00', jobId: job.id });
    await prisma.job.update({ where: { id: job.id }, data: { status: jobStatus } });
    const chargedAfter = await prisma.overtimeRequest.findUnique({ where: { id: charged.id } });
    check(
      'POST /overtime/:id/actual — a project or budget line that does not exist is a 400, not a 500',
      strayJob.status === 400 &&
        String(strayJob.body.error).includes('project does not exist') &&
        strayLine.status === 400 &&
        String(strayLine.body.error).includes('budget line does not exist'),
      `${strayJob.status} / ${strayLine.status} ${JSON.stringify(strayLine.body).slice(0, 100)}`,
    );
    check(
      'and a closed project is refused — it takes no more overtime; the filing stays authorised and unfiled',
      closedJob.status === 400 &&
        String(closedJob.body.error).includes('no longer takes overtime') &&
        chargedAfter?.stage === 'PRIOR_APPROVED' &&
        chargedAfter.actualHours === null &&
        chargedAfter.jobId === null &&
        !(await openRequest('overtime_request', charged.id)),
      `${closedJob.status} ${chargedAfter?.stage}`,
    );
    const chargedOk = await api(workerToken, 'POST', `/overtime/${charged.id}/actual`, {
      actualStart: '17:00',
      actualEnd: '20:00',
      jobId: job.id,
      costCategoryId: labour.id,
    });
    const chargedOkRow = await prisma.overtimeRequest.findUnique({ where: { id: charged.id } });
    check(
      'an open project and a real budget line are taken',
      chargedOk.status === 200 && chargedOkRow?.jobId === job.id && chargedOkRow.costCategoryId === labour.id,
      `${chargedOk.status} ${JSON.stringify(chargedOk.body).slice(0, 100)}`,
    );

    // The pre-check refuses exactly what the engine refuses, no more: a
    // "Reports to" who has been deactivated is accepted by the engine for
    // leave, so overtime is not refused for it either — the two agree.
    await prisma.user.update({ where: { id: supervisor.id }, data: { isActive: false } });
    const otAway = await api(workerToken, 'POST', '/overtime', plan({ date: '2026-12-10', reason: `${TAG} supervisor away` }));
    const leaveAway = await api(workerToken, 'POST', '/leave', leaveBody({ startDate: '2026-12-10', endDate: '2026-12-10', reason: `${TAG} supervisor away` }));
    const leaveAwaySend = await api(workerToken, 'POST', `/leave/${String(leaveAway.body.id ?? '')}/submit`);
    await prisma.user.update({ where: { id: supervisor.id }, data: { isActive: true } });
    check(
      'with "Reports to" deactivated, overtime and leave agree — the engine accepts both, and so does the pre-check',
      otAway.status === 201 && leaveAwaySend.status === 200,
      `${otAway.status} / ${leaveAwaySend.status} ${JSON.stringify(otAway.body).slice(0, 120)}`,
    );

    // The clock's "Ask HR to link it" becomes a link — for HR only.
    const unlinkedHr = await prisma.user.create({
      data: {
        name: 'ZZ Unlinked HR',
        email: 'unlinked@verifyhr.local',
        employeeNo: `${TAG}-004`,
        passwordHash: await bcrypt.hash('x', 10),
        // HR's rights as the seed defines them (the install's own hr role may hold nothing).
        roles: { create: (await rolesLike('zzhr_', ['hr'])).map((r) => ({ roleId: r.id })) },
      },
    });
    const orphan = await prisma.employee.create({
      data: { employeeNo: `${TAG}-004`, firstName: 'Una', lastName: 'Linked' },
    });
    const unlinkedMe = await api(signToken(unlinkedHr.id, unlinkedHr.email), 'GET', '/clock/me');
    check(
      "clock/me offers HR the unlinked record carrying the login's employee number",
      unlinkedMe.body.employee === null && (unlinkedMe.body.candidate as { id?: string } | null)?.id === orphan.id,
      JSON.stringify(unlinkedMe.body.candidate),
    );
    // The same login, stripped of HR: the record is no longer named.
    await prisma.userRole.deleteMany({ where: { userId: unlinkedHr.id } });
    await prisma.userRole.create({ data: { userId: unlinkedHr.id, roleId: workerRole.id } });
    const plainMe = await api(signToken(unlinkedHr.id, unlinkedHr.email), 'GET', '/clock/me');
    check(
      'and names no employee record to somebody who cannot open the register',
      plainMe.status === 200 && plainMe.body.candidate === null,
      JSON.stringify(plainMe.body.candidate),
    );

    // ══ The lists on paper ═══════════════════════════════════════════════
    console.log('\nThe lists on paper (over HTTP)');
    const nobody = await makeUser('ZZ Nobody', 'nobody@verifyhr.local', []);
    const nobodyToken = signToken(nobody.id, nobody.email);
    // The register's reader who may also see pay — and still never prints it.
    const registrarRole = await makeRole('zzhr_registrar', `${TAG} Registrar`, [
      'ghr.employees.view_all',
      'ghr.employee_rates.view_all',
      'ghr.dashboard.view_all',
    ]);
    const registrar = await makeUser('ZZ Registrar', 'registrar@verifyhr.local', [registrarRole.id]);
    const registrarToken = signToken(registrar.id, registrar.email);
    const searched = `search=${TAG}`;
    const searchNamed = `search "${TAG}"`;
    const numberOf = (r: Record<string, unknown>) => String(r.number);

    const leaveRows = (await readScreen(hrToken, `/leave?${searched}&pageSize=200`)).rows;
    const leaveStatus = splittingValue(leaveRows, 'status');
    await checkListPaper(check, {
      label: 'Leave',
      token: hrToken,
      actorId: hrOfficer.id,
      list: '/leave',
      query: searched,
      named: searchNamed,
      noun: ['leave request', 'leave requests'],
      mark: numberOf,
      filter: { query: `${searched}&status=${leaveStatus}`, named: `status ${statusLabel(leaveStatus)}` },
      entityType: 'leave_request',
    });
    await checkOwnPaper(check, {
      label: 'Leave',
      ownToken: workerToken,
      allToken: hrToken,
      list: '/leave',
      query: searched,
      noun: ['leave request', 'leave requests'],
      mark: numberOf,
    });
    check('Leave: the printed list is refused to anyone the list refuses', (await printed(nobodyToken, '/leave/pdf')).status === 403);

    const otScreen = await readScreen(hrToken, `/overtime?${searched}&pageSize=200`);
    const otStage = splittingValue(otScreen.rows, 'stage');
    await checkListPaper(check, {
      label: 'Overtime',
      token: hrToken,
      actorId: hrOfficer.id,
      list: '/overtime',
      query: searched,
      named: searchNamed,
      noun: ['overtime request', 'overtime requests'],
      mark: numberOf,
      filter: { query: `${searched}&stage=${otStage}`, named: `stage ${OT_STAGE_LABEL[otStage as keyof typeof OT_STAGE_LABEL]}` },
      entityType: 'overtime_request',
    });
    await checkOwnPaper(check, {
      label: 'Overtime',
      ownToken: workerToken,
      allToken: hrToken,
      list: '/overtime',
      query: searched,
      noun: ['overtime request', 'overtime requests'],
      mark: numberOf,
    });
    // The cost is the screen's — the amount charged — and the total adds the
    // listed filings up; the hourly rate behind it never reaches the paper.
    const otPaper = await printed(hrToken, `/overtime/pdf?${searched}`);
    const otRates = otScreen.rows.filter((r) => r.hourlyRate != null).map((r) => formatAmount(Number(r.hourlyRate)));
    const otSum = otScreen.rows.reduce((t, r) => t + Math.round(Number(r.amount ?? 0) * 100), 0) / 100;
    check(
      'Overtime: the paper totals the approved cost the screen lists, and never prints an hourly rate',
      otRates.length > 0 &&
        flat(otPaper.text).includes(formatMoney(otSum)) &&
        otRates.every((rate) => !squash(otPaper.text).includes(squash(rate))),
      `${formatMoney(otSum)} · rates ${otRates.join(', ')} · ${flat(otPaper.text).match(/Approved cost.{0,30}/)?.[0] ?? ''}`,
    );
    // The stage in the screen's words — the pill's and the filter's — never
    // the enum's "Prior": a filing awaiting authorisation says so.
    const otPrior = otScreen.rows.find((r) => r.stage === 'PRIOR');
    const otPriorPaper = otPrior ? await printed(hrToken, `/overtime/pdf?ids=${String(otPrior.id)}`) : null;
    check(
      'Overtime: a filing awaiting authorisation prints "Awaiting authorisation", the screen\'s word for its stage',
      !!otPriorPaper &&
        otPriorPaper.status === 200 &&
        squash(otPriorPaper.text).includes(squash(OT_STAGE_LABEL.PRIOR)) &&
        !/\bPrior\b/.test(flat(otPriorPaper.text)),
      otPrior ? referenceOf(otPriorPaper?.text ?? '') : 'no PRIOR row on the screen',
    );
    check('Overtime: the printed list is refused to anyone the list refuses', (await printed(nobodyToken, '/overtime/pdf')).status === 403);

    // Attendance: two days of the other employee's, one late, so the status
    // filter keeps one and drops the other. A row is named by its day and
    // the person — one person has a row a day.
    await prisma.attendance.createMany({
      data: [
        {
          employeeId: other.id,
          date: new Date('2026-09-21T00:00:00.000Z'),
          timeIn: new Date('2026-09-21T00:45:00.000Z'),
          timeOut: new Date('2026-09-21T09:00:00.000Z'),
          status: 'LATE',
          lateMinutes: 30,
          workedMinutes: 435,
          timeInMethod: 'MANUAL',
        },
        {
          employeeId: other.id,
          date: new Date('2026-09-22T00:00:00.000Z'),
          timeIn: new Date('2026-09-22T00:00:00.000Z'),
          timeOut: new Date('2026-09-22T09:00:00.000Z'),
          status: 'PRESENT',
          workedMinutes: 480,
          timeInMethod: 'MANUAL',
        },
      ],
    });
    const mdy = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
    const attendanceMark = (r: Record<string, unknown>) => {
      const e = r.employee as { firstName: string; lastName: string };
      return `${mdy(String(r.date))}${e.lastName}, ${e.firstName}`;
    };
    await checkListPaper(check, {
      label: 'Attendance',
      token: registrarToken,
      actorId: registrar.id,
      list: '/attendance',
      query: searched,
      named: searchNamed,
      noun: ['attendance row', 'attendance rows'],
      mark: attendanceMark,
      filter: { query: `${searched}&status=LATE`, named: 'status Late' },
      entityType: 'attendance',
    });
    const ranged = await printed(registrarToken, `/attendance/pdf?${searched}&from=2026-09-21&to=2026-09-21`);
    check(
      'Attendance: a range of days is named and narrows the paper to it',
      ranged.status === 200 &&
        flat(ranged.text).includes('dated 09/21/2026 to 09/21/2026') &&
        saysCount(ranged.text, 1, ['attendance row', 'attendance rows']),
      referenceOf(ranged.text),
    );
    check('Attendance: the printed list is refused to anyone the dashboard refuses', (await printed(workerToken, '/attendance/pdf')).status === 403);

    // Every employee this script made is active, so "active" would keep them
    // all and prove nothing: the loner, whose part is done, is switched off,
    // and the inactive filter keeps them alone.
    await prisma.employee.update({ where: { employeeNo: `${TAG}-005` }, data: { isActive: false } });
    await checkListPaper(check, {
      label: 'Employees',
      token: registrarToken,
      actorId: registrar.id,
      list: '/employees',
      query: searched,
      named: searchNamed,
      noun: ['employee', 'employees'],
      mark: (r) => String(r.employeeNo),
      filter: { query: `${searched}&isActive=false`, named: 'inactive' },
      entityType: 'employee',
    });
    // Zeno Worker's day rate is 1,000.00 at a 1.4 burden: neither prints,
    // although this reader may see both on the screen.
    const registerPaper = await printed(registrarToken, `/employees/pdf?${searched}`);
    check(
      'Employees: the printed register never carries the pay data, even for a reader who may see it',
      registerPaper.status === 200 &&
        squash(registerPaper.text).includes(`${TAG}-001`) &&
        !/1,000\.00|1,400\.00|daily rate|burden/i.test(flat(registerPaper.text)),
      flat(registerPaper.text).slice(0, 200),
    );
    check('Employees: the printed register is refused to anyone the register refuses', (await printed(workerToken, '/employees/pdf')).status === 403);

    // The employment-type filter is checked against the enum's VALUES
    // (listPaper's `choice`): a prototype key once reached the database and
    // answered 500, on the register and on its paper alike.
    const unknownType = await Promise.all(
      ['/employees?employmentType=toString', '/employees/pdf?employmentType=toString'].map(async (path) => {
        const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${registrarToken}` } });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return { status: res.status, error: String(body.error ?? '') };
      }),
    );
    check(
      'Employees: an unknown employment type is a 400 naming the choices in words, on the register and its paper, never a 500',
      unknownType.every((r) => r.status === 400 && r.error.includes('Employment type') && r.error.includes('Project based')),
      unknownType.map((r) => `${r.status} ${r.error}`).join(' · '),
    );
  }

  // ══ People Flow (2026-10-13) ══════════════════════════════════════════════
  console.log('\nPeople Flow — one person’s path from start to separation');
  {
    const flowToday = manilaDayKey(new Date());
    const ago = (days: number) => addDaysKey(flowToday, -days);
    const flowFacts = (over: Partial<FlowFacts> = {}): FlowFacts => ({
      employmentType: 'PROBATIONARY',
      hiredOn: ago(10),
      createdOn: ago(10),
      regularizedOn: null,
      separatedOn: null,
      periodEndOn: null,
      loginActive: true,
      evaluation: null,
      training: { count: 0, latestTitle: null, latestOn: null },
      clearance: null,
      stored: {},
      ...over,
    });
    const done = (keys: string[]): FlowFacts['stored'] =>
      Object.fromEntries(keys.map((k) => [k, { status: 'DONE' as const, doneOn: ago(1), notes: null, by: 'HR', at: new Date().toISOString() }]));
    const pathOf = (f: FlowFacts) => buildPath(PEOPLE_FLOW_DEFAULTS, f, 'emp', flowToday, 6);
    const itemOf = (p: ReturnType<typeof pathOf>, key: string) => p.items.find((i) => i.key === key)!;

    const keys = PEOPLE_FLOW_DEFAULTS.map((d) => d.key);
    check(
      'the checklist starts as the owner’s file: five stages in order, 18 items, every key once, six that follow a record',
      PEOPLE_FLOW_DEFAULTS.length === 18 &&
        new Set(keys).size === keys.length &&
        [...new Set(PEOPLE_FLOW_DEFAULTS.map((d) => d.stage))].join() === 'ONBOARDING,INTEGRATION,DEVELOPMENT,RETENTION,SEPARATION' &&
        PEOPLE_FLOW_DEFAULTS.filter((d) => d.source).length === 6,
      `${PEOPLE_FLOW_DEFAULTS.length} items`,
    );

    const newHire = pathOf(flowFacts());
    check(
      'a hire of ten days stands in Onboarding, and pre-boarding (due on Day 1) is overdue while orientation (day 5) is too',
      newHire.stage === 'ONBOARDING' && itemOf(newHire, 'preboarding').overdue && itemOf(newHire, 'preboarding').dueOn === ago(10) && newHire.overdue === 2,
      `${newHire.stage} · ${newHire.overdue} overdue`,
    );
    const future = pathOf(flowFacts({ hiredOn: addDaysKey(flowToday, 5) }));
    check('someone hired for next week is in Onboarding (pre-boarding), nothing overdue yet', future.stage === 'ONBOARDING' && future.overdue === 0, future.stage);

    const fortyDays = (over: Partial<FlowFacts> = {}) => pathOf(flowFacts({ hiredOn: ago(40), createdOn: ago(40), ...over }));
    check('past thirty days, an onboarding item still open keeps a new hire in Onboarding', fortyDays().stage === 'ONBOARDING', fortyDays().stage);
    const integrating = fortyDays({ stored: done(['preboarding', 'orientation', 'role_alignment']) });
    check(
      'with the onboarding recorded, a probationary employee moves to Integration — and the probation review is due at the end of the period',
      integrating.stage === 'INTEGRATION' && itemOf(integrating, 'probation_review').status === 'PENDING' && integrating.probationDueOn === addMonthsKey(ago(40), 6),
      `${integrating.stage} · due ${integrating.probationDueOn}`,
    );
    const pastWindow = pathOf(flowFacts({ hiredOn: ago(200), createdOn: ago(200), stored: done(['preboarding', 'orientation']) }));
    check(
      'past the new-hire window an onboarding item left open no longer holds the stage, and is not chased — Integration’s overdue items are',
      pastWindow.stage === 'INTEGRATION' && !itemOf(pastWindow, 'role_alignment').overdue && itemOf(pastWindow, 'job_training').overdue,
      pastWindow.stage,
    );
    const regularised = fortyDays({
      employmentType: 'REGULAR',
      regularizedOn: ago(1),
      evaluation: { id: 'ev', number: `${TAG}-EV`, recommendation: 'REGULARIZE', approvedOn: ago(1), extendedTo: null },
      stored: done(['preboarding', 'orientation', 'role_alignment', 'job_training', 'early_feedback']),
    });
    check(
      'an approved evaluation that regularises ends Integration: Development & Growth, the review done and naming the evaluation',
      regularised.stage === 'DEVELOPMENT' && itemOf(regularised, 'probation_review').status === 'DONE' && /ZZHR-EV approved: regularize/.test(itemOf(regularised, 'probation_review').fact ?? ''),
      `${regularised.stage} · ${itemOf(regularised, 'probation_review').fact}`,
    );
    const extended = fortyDays({ evaluation: { id: 'ev', number: `${TAG}-EV`, recommendation: 'EXTEND', approvedOn: ago(1), extendedTo: '2027-02-01' } });
    check('an EXTEND keeps the review open and says to when', itemOf(extended, 'probation_review').status === 'PENDING' && /extended the period to 2027-02-01/.test(itemOf(extended, 'probation_review').fact ?? ''));
    check('a contractual employee has no probation: the review is not applicable', itemOf(pathOf(flowFacts({ employmentType: 'CONTRACTUAL' })), 'probation_review').status === 'NA');
    const veteran = pathOf(flowFacts({ employmentType: 'REGULAR', hiredOn: ago(3650), createdOn: ago(3650) }));
    check(
      'a regular employee of ten years with nothing recorded stands in Retention & Engagement — never held in Onboarding — and nothing is overdue',
      veteran.stage === 'RETENTION' && veteran.overdue === 0,
      `${veteran.stage} · ${veteran.overdue}`,
    );
    check('a regular hire of seven months, past the window, is in Development & Growth', pathOf(flowFacts({ employmentType: 'REGULAR', hiredOn: ago(210), createdOn: ago(210) })).stage === 'DEVELOPMENT');
    check(
      'skill building follows verified training',
      itemOf(pathOf(flowFacts({ training: { count: 2, latestTitle: 'Confined space', latestOn: ago(3) } })), 'skill_building').status === 'DONE' &&
        itemOf(newHire, 'skill_building').status === 'PENDING',
    );

    const clearance = (over: Partial<NonNullable<FlowFacts['clearance']>> = {}) => ({
      id: 'cl',
      number: `${TAG}-CL`,
      status: 'OPEN',
      reason: 'RESIGNATION',
      lastDay: addDaysKey(flowToday, 10),
      raisedOn: flowToday,
      clearedOn: null,
      items: [
        { sourceType: 'job', status: 'CLEARED' },
        { sourceType: 'leads', status: 'PENDING' },
        { sourceType: null, status: 'CLEARED' },
        { sourceType: 'borrow_slip', status: 'WAIVED' },
      ],
      ...over,
    });
    const leaving = pathOf(flowFacts({ employmentType: 'REGULAR', hiredOn: ago(900), createdOn: ago(900), clearance: clearance() }));
    check(
      'a clearance puts the person in Separation: notice done, one of two handover lines settled, the exit interview due on the last day',
      leaving.stage === 'SEPARATION' &&
        itemOf(leaving, 'notice').status === 'DONE' &&
        itemOf(leaving, 'knowledge_transfer').status === 'PENDING' &&
        /1 of 2 handover lines settled/.test(itemOf(leaving, 'knowledge_transfer').fact ?? '') &&
        itemOf(leaving, 'exit_interview').dueOn === addDaysKey(flowToday, 10),
      `${leaving.stage} · ${itemOf(leaving, 'knowledge_transfer').fact}`,
    );
    check(
      'property returned is not access revoked: the item waits for the login to close',
      itemOf(leaving, 'access_property').status === 'PENDING' &&
        itemOf(pathOf(flowFacts({ loginActive: false, clearance: clearance() })), 'access_property').status === 'DONE',
      itemOf(leaving, 'access_property').fact ?? '',
    );
    check(
      'the clearance certificate follows the clearance’s approval',
      itemOf(leaving, 'clearance_certificate').status === 'PENDING' &&
        itemOf(pathOf(flowFacts({ clearance: clearance({ status: 'CLEARED', clearedOn: flowToday }) })), 'clearance_certificate').status === 'DONE',
    );
    const waived = pathOf(flowFacts({ stored: { skill_building: { status: 'WAIVED', doneOn: flowToday, notes: 'Trained abroad', by: 'HR', at: new Date().toISOString() } } }));
    check('a derived item HR waived reads waived, with the reason', itemOf(waived, 'skill_building').status === 'WAIVED' && itemOf(waived, 'skill_building').notes === 'Trained abroad');
  }

  if (await apiReachable()) {
    const flowRole = await makeRole('zzhr_flow_hr', `${TAG} People Flow HR`, ['ghr.people_flow.view_all', 'ghr.people_flow.edit_all']);
    const ownRole = await makeRole('zzhr_flow_own', `${TAG} People Flow own`, ['ghr.people_flow.view_own']);
    const bossRole = await makeRole('zzhr_flow_boss', `${TAG} People Flow boss`, ['ghr.people_flow.view_own', 'ghr.dashboard.view_all']);
    const flowHr = await makeUser('ZZ Flow HR', 'flowhr@verifyhr.local', [flowRole.id]);
    const flowBoss = await makeUser('ZZ Flow Boss', 'flowboss@verifyhr.local', [bossRole.id]);
    const flowStaff = await makeUser('ZZ Flow Staff', 'flowstaff@verifyhr.local', [ownRole.id], flowBoss.id);
    const flowOther = await makeUser('ZZ Flow Other', 'flowother@verifyhr.local', [ownRole.id]);
    const flowHire = await prisma.employee.create({
      data: {
        employeeNo: `${TAG}-PF1`,
        firstName: `${TAG} Flora`,
        lastName: 'Path',
        employmentType: 'PROBATIONARY',
        dateHired: new Date(`${addDaysKey(manilaDayKey(new Date()), -10)}T00:00:00Z`),
        userId: flowStaff.id,
      },
    });
    await prisma.employee.create({ data: { employeeNo: `${TAG}-PF2`, firstName: `${TAG} Otto`, lastName: 'Other', userId: flowOther.id } });
    const hrT = signToken(flowHr.id, flowHr.email);
    const staffT = signToken(flowStaff.id, flowStaff.email);
    const bossT = signToken(flowBoss.id, flowBoss.email);
    const otherT = signToken(flowOther.id, flowOther.email);

    const hrPath = await api(hrT, 'GET', `/people-flow/${flowHire.id}`);
    const hrItems = (hrPath.body.items ?? []) as { key: string; status: string; doneOn: string | null; derived: boolean }[];
    check(
      'HR opens a new hire’s path: Onboarding, every checklist item, and the right to record',
      hrPath.status === 200 && hrPath.body.stage === 'ONBOARDING' && hrItems.length >= 1 && hrPath.body.canEdit === true,
      `${hrPath.status} ${hrPath.body.stage}`,
    );
    const derivedTick = await api(hrT, 'PUT', `/people-flow/${flowHire.id}/items/probation_review`, { status: 'DONE' });
    check(
      'an item a record answers for cannot be ticked by hand — the refusal names the record',
      derivedTick.status === 400 && /follows the probation evaluation/i.test(String(derivedTick.body.error)),
      `${derivedTick.status} ${derivedTick.body.error}`,
    );
    const bareWaive = await api(hrT, 'PUT', `/people-flow/${flowHire.id}/items/skill_building`, { status: 'WAIVED' });
    check('a waiver needs its reason', bareWaive.status === 400, String(bareWaive.body.error));
    const tomorrow = await api(hrT, 'PUT', `/people-flow/${flowHire.id}/items/orientation`, { status: 'DONE', doneOn: addDaysKey(manilaDayKey(new Date()), 1) });
    check('something done cannot be dated tomorrow', tomorrow.status === 400, String(tomorrow.body.error));
    const ticked = await api(hrT, 'PUT', `/people-flow/${flowHire.id}/items/orientation`, { status: 'DONE', notes: 'Met the team' });
    const orientation = ((ticked.body.items ?? []) as { key: string; status: string; doneOn: string | null; notes: string | null; by: string | null }[]).find((i) => i.key === 'orientation');
    check(
      'HR records orientation done — today by default, with the note and who recorded it — and the audit trail says so',
      ticked.status === 200 &&
        orientation?.status === 'DONE' &&
        orientation.doneOn === manilaDayKey(new Date()) &&
        orientation.notes === 'Met the team' &&
        orientation.by === 'ZZ Flow HR' &&
        !!(await prisma.auditLog.findFirst({ where: { entityType: 'people_flow', entityId: flowHire.id, actorId: flowHr.id, summary: { contains: 'Orientation: done' } } })),
      JSON.stringify(orientation),
    );
    const waivedSkill = await api(hrT, 'PUT', `/people-flow/${flowHire.id}/items/skill_building`, { status: 'WAIVED', notes: 'Certified before joining' });
    check(
      'a derived item is waived with a reason',
      waivedSkill.status === 200 && ((waivedSkill.body.items ?? []) as { key: string; status: string }[]).some((i) => i.key === 'skill_building' && i.status === 'WAIVED'),
    );
    check('an item not on the checklist is a 404', (await api(hrT, 'PUT', `/people-flow/${flowHire.id}/items/no_such_item`, { status: 'DONE' })).status === 404);

    const mine = await api(staffT, 'GET', '/people-flow/mine');
    check('the person reads their own path', mine.status === 200 && (mine.body.employee as { id: string })?.id === flowHire.id && mine.body.canEdit === false);
    check('and may not record on it', (await api(staffT, 'PUT', `/people-flow/${flowHire.id}/items/preboarding`, { status: 'DONE' })).status === 403);
    check('their supervisor (the HR dashboard right) reads a direct report’s path', (await api(bossT, 'GET', `/people-flow/${flowHire.id}`)).status === 200);
    check('a colleague gets a 404 — that a path exists is the person’s business', (await api(otherT, 'GET', `/people-flow/${flowHire.id}`)).status === 404);
    const reports = await api(bossT, 'GET', '/people-flow?reports=true');
    const reportIds = ((reports.body.rows ?? []) as { id: string }[]).map((r) => r.id);
    check('the supervisor’s list of direct reports holds the report and not themself', reports.status === 200 && reportIds.length === 1 && reportIds[0] === flowHire.id, JSON.stringify(reportIds));
    const ownList = await api(otherT, 'GET', '/people-flow');
    check('a person without HR’s right lists only themself', ownList.status === 200 && ownList.body.total === 1, String(ownList.body.total));

    const flowList = await api(hrT, 'GET', `/people-flow?search=${TAG}&pageSize=100`);
    const flowSummary = flowList.body.summary as { stages: Record<string, number>; overdue: number; total: number };
    const onboardingList = await api(hrT, 'GET', `/people-flow?search=${TAG}&stage=ONBOARDING&pageSize=100`);
    const overdueList = await api(hrT, 'GET', `/people-flow?search=${TAG}&overdue=true&pageSize=100`);
    check(
      'each tile is the list it opens: the Onboarding count and the With-overdue count equal those filtered lists’ totals',
      flowList.status === 200 &&
        flowSummary.stages.ONBOARDING === onboardingList.body.total &&
        flowSummary.overdue === overdueList.body.total &&
        Object.values(flowSummary.stages).reduce((a, b) => a + b, 0) === flowList.body.total,
      `${JSON.stringify(flowSummary)} · ${onboardingList.body.total} · ${overdueList.body.total}`,
    );
    check('an unknown stage is a 400 naming the choices', (await api(hrT, 'GET', '/people-flow?stage=LIMBO')).status === 400);
    const flowPaper = await printed(hrT, `/people-flow/pdf?search=${TAG}`);
    check(
      'the list prints, with the person and their stage, and the print is audited',
      flowPaper.status === 200 &&
        squash(flowPaper.text).includes(squash(`Path, ${TAG} Flora`)) &&
        flat(flowPaper.text).includes('Onboarding') &&
        !!(await prisma.auditLog.findFirst({ where: { entityType: 'people_flow', entityId: 'list', action: 'EXPORTED', actorId: flowHr.id } })),
      flat(flowPaper.text).slice(0, 200),
    );
    const staffWork = await api(staffT, 'GET', '/my-work');
    const staffRows = ((staffWork.body.assignedToMe ?? []) as { kind: string; title: string; subtitle?: string }[]).filter((r) => r.kind === 'people_flow');
    check(
      'My Work shows the new hire their own open onboarding — pre-boarding and role alignment, not the orientation HR recorded',
      staffRows.some((r) => r.title === 'Pre-boarding') && staffRows.some((r) => r.title === 'Role alignment') && !staffRows.some((r) => r.title === 'Orientation'),
      staffRows.map((r) => r.title).join(', '),
    );
    const hrWork = await api(hrT, 'GET', '/my-work');
    check('HR’s My Work carries People Flow items that are due', ((hrWork.body.assignedToMe ?? []) as { kind: string }[]).some((r) => r.kind === 'people_flow'));

    const dupKeys = await api(signToken(flowHr.id, flowHr.email), 'PUT', '/hr-settings/lists/hr.peopleFlow', { rows: [] });
    check('the checklist is HR Settings’ to change, not People Flow’s', dupKeys.status === 403);
    const settingsRole = await makeRole('zzhr_flow_settings', `${TAG} HR settings`, ['ghr.settings.view_all', 'ghr.settings.edit_all']);
    const settingsUser = await makeUser('ZZ Flow Settings', 'flowsettings@verifyhr.local', [settingsRole.id]);
    const settingsT = signToken(settingsUser.id, settingsUser.email);
    const twice = await api(settingsT, 'PUT', '/hr-settings/lists/hr.peopleFlow', {
      rows: [
        { stage: 'ONBOARDING', key: 'preboarding', title: 'Pre-boarding' },
        { stage: 'ONBOARDING', key: 'preboarding', title: 'Again' },
      ],
    });
    check('a key used twice is refused, and nothing is saved', twice.status === 400 && /used twice/.test(String(twice.body.error)), String(twice.body.error));
    const stored = await prisma.setting.findUnique({ where: { key: 'hr.peopleFlow' } });
    const listed = await api(settingsT, 'GET', '/hr-settings/lists/hr.peopleFlow');
    check(
      'unstored, the checklist reads as the owner’s file',
      stored !== null || ((listed.body.rows ?? []) as unknown[]).length === PEOPLE_FLOW_DEFAULTS.length,
      String(((listed.body.rows ?? []) as unknown[]).length),
    );
  }

  // ══ Memos (2026-10-20) ════════════════════════════════════════════════════
  console.log('\nMemos — issued to an audience, acknowledged once');
  if (await apiReachable()) {
    const memoHrRole = await makeRole('zzhr_memo_hr', `${TAG} Memos HR`, ['ghr.memos.view_all', 'ghr.memos.create', 'ghr.memos.edit_all']);
    const memoHr = await makeUser('ZZ Memo HR', 'memohr@verifyhr.local', [memoHrRole.id]);
    const staffA = await makeUser('ZZ Memo Ana', 'memoana@verifyhr.local', []);
    const staffB = await makeUser('ZZ Memo Ben', 'memoben@verifyhr.local', []);
    const staffC = await makeUser('ZZ Memo Cai', 'memocai@verifyhr.local', []);
    const team1 = await prisma.industry.create({ data: { code: `${TAG}T1`, name: `${TAG} Team One` } });
    const team2 = await prisma.industry.create({ data: { code: `${TAG}T2`, name: `${TAG} Team Two` } });
    const post = await prisma.position.create({ data: { code: `${TAG}-P1`, title: `${TAG} Memo Post` } });
    const empA = await prisma.employee.create({ data: { employeeNo: `${TAG}-MA`, firstName: `${TAG} Ana`, lastName: 'Memo', userId: staffA.id, industryId: team1.id } });
    const empB = await prisma.employee.create({ data: { employeeNo: `${TAG}-MB`, firstName: `${TAG} Ben`, lastName: 'Memo', userId: staffB.id, industryId: team2.id } });
    const empC = await prisma.employee.create({ data: { employeeNo: `${TAG}-MC`, firstName: `${TAG} Cai`, lastName: 'Memo', userId: staffC.id, industryId: team2.id } });
    await prisma.employeeExtraPosition.create({ data: { employeeId: empC.id, positionId: post.id } });
    const hrT = signToken(memoHr.id, memoHr.email);
    const aT = signToken(staffA.id, staffA.email);
    const bT = signToken(staffB.id, staffB.email);
    const cT = signToken(staffC.id, staffC.email);

    check('someone with no memo right cannot draft one', (await api(aT, 'POST', '/memos', { title: `${TAG} nope`, body: 'x' })).status === 403);
    check('a team audience must name a team', (await api(hrT, 'POST', '/memos', { title: `${TAG} empty`, body: 'x', audience: 'TEAMS' })).status === 400);
    const reachTeam = await api(hrT, 'POST', '/memos/reach', { audience: 'TEAMS', teamIds: [team1.id] });
    const reachPost = await api(hrT, 'POST', '/memos/reach', { audience: 'POSITIONS', positionIds: [post.id] });
    check('the reach counts the team’s active people, and a position counts who also holds it', reachTeam.body.count === 1 && reachPost.body.count === 1, `${reachTeam.body.count} · ${reachPost.body.count}`);

    const draft = await api(hrT, 'POST', '/memos', { title: `${TAG} Holiday hours`, body: 'Office closes at 3 PM.', audience: 'TEAMS', teamIds: [team1.id] });
    const memoId = String(draft.body.id);
    check('HR drafts a memo, unnumbered', draft.status === 201 && draft.body.number === null && draft.body.status === 'DRAFT');
    check('a draft is nobody else’s to read', (await api(aT, 'GET', `/memos/${memoId}`)).status === 404);
    const issued = await api(hrT, 'POST', `/memos/${memoId}/issue`);
    check('issuing numbers it and resolves the team into its recipients', issued.status === 200 && /MEMO/.test(String(issued.body.number)) && issued.body.recipients === 1, JSON.stringify(issued.body).slice(0, 160));
    check('the recipient is told', !!(await prisma.notification.findFirst({ where: { userId: staffA.id, type: 'memo.issued' } })));
    check('an issued memo is not changed', (await api(hrT, 'PATCH', `/memos/${memoId}`, { title: `${TAG} Changed`, body: 'y', audience: 'ALL' })).status === 400);
    check('nor deleted — it is archived instead', (await api(hrT, 'DELETE', `/memos/${memoId}`)).status === 400);

    const asA = await api(aT, 'GET', `/memos/${memoId}`);
    check('the recipient opens it with no memo right, and sees no recipient list', asA.status === 200 && (asA.body.mine as { acknowledgedAt: unknown })?.acknowledgedAt === null && asA.body.seesRecipients === false && (asA.body.recipientsList as unknown[]).length === 0);
    check('someone it was not addressed to gets a 404', (await api(bT, 'GET', `/memos/${memoId}`)).status === 404);
    const laterHire = await prisma.employee.create({ data: { employeeNo: `${TAG}-ML`, firstName: `${TAG} Late`, lastName: 'Hire', industryId: team1.id } });
    check('a later hire on the team is not added to a memo already issued', (await prisma.memoRecipient.count({ where: { memoId, employeeId: laterHire.id } })) === 0);
    const received = await api(aT, 'GET', '/memos/received');
    check('it is on the recipient’s Memos Received, unacknowledged', (received.body.rows as { id: string; acknowledgedAt: unknown }[]).some((r) => r.id === memoId && r.acknowledgedAt === null) && received.body.unacknowledged === 1);
    const workA = await api(aT, 'GET', '/my-work');
    check('My Work asks the recipient to acknowledge it', ((workA.body.assignedToMe ?? []) as { kind: string; id: string }[]).some((r) => r.kind === 'memo' && r.id === memoId));
    check('the recipient acknowledges it once', (await api(aT, 'POST', `/memos/${memoId}/acknowledge`)).status === 200);
    check('a second acknowledgement is a 409', (await api(aT, 'POST', `/memos/${memoId}/acknowledge`)).status === 409);
    check('someone else cannot acknowledge it for them', (await api(bT, 'POST', `/memos/${memoId}/acknowledge`)).status === 404);
    const workA2 = await api(aT, 'GET', '/my-work');
    check('once acknowledged it leaves My Work', !((workA2.body.assignedToMe ?? []) as { kind: string; id: string }[]).some((r) => r.kind === 'memo' && r.id === memoId));
    const asHr = await api(hrT, 'GET', `/memos/${memoId}`);
    check('HR sees who acknowledged and when', asHr.body.acknowledged === 1 && (asHr.body.recipientsList as { employeeId: string; acknowledgedAt: unknown }[]).some((r) => r.employeeId === empA.id && !!r.acknowledgedAt));

    const people = await api(hrT, 'POST', '/memos', { title: `${TAG} Safety briefing`, body: 'Attend Friday.', audience: 'PEOPLE', employeeIds: [empA.id, empB.id] });
    const peopleId = String(people.body.id);
    await api(hrT, 'POST', `/memos/${peopleId}/issue`);
    await api(aT, 'POST', `/memos/${peopleId}/acknowledge`);
    const remind = await api(hrT, 'POST', `/memos/${peopleId}/remind`);
    check('a reminder goes only to those who have not acknowledged', remind.status === 200 && remind.body.reminded === 1 && !!(await prisma.notification.findFirst({ where: { userId: staffB.id, type: 'memo.reminder' } })) && !(await prisma.notification.findFirst({ where: { userId: staffA.id, type: 'memo.reminder' } })));
    check('and once a day at most', (await api(hrT, 'POST', `/memos/${peopleId}/remind`)).status === 409);

    const byPost = await api(hrT, 'POST', '/memos', { title: `${TAG} Post memo`, body: 'For the post.', audience: 'POSITIONS', positionIds: [post.id] });
    const postIssued = await api(hrT, 'POST', `/memos/${String(byPost.body.id)}/issue`);
    check('a position memo reaches who holds the post beside their main one', postIssued.body.recipients === 1 && (await prisma.memoRecipient.count({ where: { memoId: String(byPost.body.id), employeeId: empC.id } })) === 1);
    check('…and the recipient reads it', (await api(cT, 'GET', `/memos/${String(byPost.body.id)}`)).status === 200);

    check('an issued memo is archived', (await api(hrT, 'POST', `/memos/${memoId}/archive`)).status === 200);
    const archivedList = await api(aT, 'GET', '/memos/received');
    check('an archived memo stays on the recipient’s list, marked', (archivedList.body.rows as { id: string; archived: boolean }[]).some((r) => r.id === memoId && r.archived));
    check('and is restored', (await api(hrT, 'POST', `/memos/${memoId}/archive`, { restore: true })).status === 200 && (await prisma.memo.findUnique({ where: { id: memoId } }))?.status === 'ISSUED');

    const hrPaper = await printed(hrT, `/memos/${memoId}/pdf`);
    const aPaper = await printed(aT, `/memos/${memoId}/pdf`);
    check(
      'the memorandum prints — HR’s copy with who acknowledged, the recipient’s without',
      hrPaper.status === 200 && flat(hrPaper.text).includes('Holiday hours') && /Acknowledgements/i.test(flat(hrPaper.text)) && aPaper.status === 200 && !/Acknowledgements/i.test(flat(aPaper.text)),
    );
    const list = await api(hrT, 'GET', `/memos?search=${TAG}`);
    check('the register lists them with acknowledgement counts and cards', list.status === 200 && (list.body.rows as { id: string; acknowledged: number; recipients: number }[]).some((r) => r.id === memoId && r.acknowledged === 1 && r.recipients === 1) && typeof (list.body.summary as { issued: number }).issued === 'number');
    check('a stranger cannot open the register', (await api(bT, 'GET', '/memos')).status === 403);
    const onRecord = await api(hrT, 'GET', `/memos/received?employeeId=${empA.id}`);
    check('HR reads the memos one employee was issued, on their record', (onRecord.body.rows as { id: string }[]).some((r) => r.id === memoId) && (onRecord.body.rows as { id: string }[]).some((r) => r.id === peopleId));
    check('a colleague cannot read another’s memos that way', (await api(bT, 'GET', `/memos/received?employeeId=${empA.id}`)).status === 404);
    const scrap = await api(hrT, 'POST', '/memos', { title: `${TAG} Scrap`, body: 'z' });
    check('a draft is deleted', (await api(hrT, 'DELETE', `/memos/${String(scrap.body.id)}`)).status === 200);

    // 2026-10-21: the explanation letter, the stamped paper, pull back then delete.
    const ask = await api(hrT, 'POST', '/memos', { title: `${TAG} Explain the absence`, body: 'Explain your absence on Monday.', audience: 'PEOPLE', employeeIds: [empB.id] });
    const askId = String(ask.body.id);
    await api(hrT, 'POST', `/memos/${askId}/issue`);
    const askNo = (await prisma.memo.findUnique({ where: { id: askId } }))?.number;
    check('an explanation needs words', (await api(bT, 'POST', `/memos/${askId}/reply`, { text: '' })).status === 400);
    check('someone it was not sent to cannot reply', (await api(aT, 'POST', `/memos/${askId}/reply`, { text: 'Not mine to answer' })).status === 404);
    const reply = await api(bT, 'POST', `/memos/${askId}/reply`, { text: 'I was at the clinic — certificate to follow.' });
    check('the recipient writes an explanation before acknowledging, and HR is told', reply.status === 200 && !!(await prisma.notification.findFirst({ where: { userId: memoHr.id, type: 'memo.replied' } })));
    check('…and may change it until they acknowledge', (await api(bT, 'POST', `/memos/${askId}/reply`, { text: 'I was at the clinic — medical certificate attached to my leave.' })).status === 200);
    check('a reply never stops the acknowledgement', (await api(bT, 'POST', `/memos/${askId}/acknowledge`)).status === 200);
    check('once acknowledged, the explanation is closed (409)', (await api(bT, 'POST', `/memos/${askId}/reply`, { text: 'One more thing' })).status === 409);
    const seen = await api(hrT, 'GET', `/memos/${askId}`);
    check('HR reads the explanation beside the acknowledgement', (seen.body.recipientsList as { employeeId: string; reply: string | null }[]).some((r) => r.employeeId === empB.id && r.reply?.startsWith('I was at the clinic — medical')));
    const stamped = flat((await printed(hrT, `/memos/${askId}/pdf`)).text);
    const ownCopy = flat((await printed(bT, `/memos/${askId}/pdf`)).text);
    check('HR’s paper stamps the acknowledgement with its time, and prints the explanation', /\d{1,2}:\d{2}.{0,2}(AM|PM)/.test(stamped) && /EXPLANATION — ZZHR BEN MEMO/.test(stamped) && stamped.includes('medical certificate'), stamped.slice(-600));
    check('the recipient’s own copy says who acknowledged and when', /Acknowledged by ZZ Memo Ben on .*\d{1,2}:\d{2}.{0,2}(AM|PM)/.test(ownCopy) && /YOUR EXPLANATION/.test(ownCopy), ownCopy.slice(-400));
    check('an issued memo is still not deleted directly', (await api(hrT, 'DELETE', `/memos/${askId}`)).status === 400);
    check('pulling back needs a reason', (await api(hrT, 'POST', `/memos/${askId}/pull-back`, {})).status === 400);
    check('the recipient cannot pull it back', [403, 404].includes((await api(bT, 'POST', `/memos/${askId}/pull-back`, { reason: 'Not mine' })).status));
    const back = await api(hrT, 'POST', `/memos/${askId}/pull-back`, { reason: 'Wrong date in the text' });
    const backRow = await prisma.memo.findUnique({ where: { id: askId }, include: { _count: { select: { recipients: true } } } });
    const backAudit = await prisma.auditLog.findFirst({ where: { entityType: 'memo', entityId: askId, action: 'CANCELLED' } });
    check(
      'the issuer pulls an acknowledged memo back to draft: it keeps its number, leaves the lists, and the trail keeps who had acknowledged',
      back.status === 200 && backRow?.status === 'DRAFT' && backRow.number === askNo && backRow._count.recipients === 0 && !!backAudit?.summary.includes('1 of 1 had acknowledged') && JSON.stringify(backAudit?.before).includes('Ben'),
      `${back.status} ${JSON.stringify(back.body).slice(0, 120)} ${backRow?.status} ${backRow?._count.recipients} ${backAudit?.summary}`,
    );
    check('the recipient is told it was withdrawn', !!(await prisma.notification.findFirst({ where: { userId: staffB.id, type: 'memo.withdrawn' } })));
    check('it is gone from the recipient’s Memos Received', !((await api(bT, 'GET', '/memos/received')).body.rows as { id: string }[]).some((r) => r.id === askId));
    const reissued = await api(hrT, 'POST', `/memos/${askId}/issue`);
    check('issued again it keeps its number, and is acknowledged anew', reissued.status === 200 && reissued.body.number === askNo && (await prisma.memoRecipient.count({ where: { memoId: askId, acknowledgedAt: null } })) === 1);
    await api(hrT, 'POST', `/memos/${askId}/pull-back`, { reason: 'Withdrawn for good' });
    check('pulled back, it is deleted', (await api(hrT, 'DELETE', `/memos/${askId}`)).status === 200 && !(await prisma.memo.findUnique({ where: { id: askId } })));
  }

  // ══ Asset Management (2026-10-21) ═════════════════════════════════════════
  console.log('\nAsset Management — tagged property, issued and taken back, on the clearance');
  {
    const assetHrRole = await makeRole('zzhr_asset_hr', `${TAG} Assets HR`, ['ghr.assets.view_all', 'ghr.assets.create', 'ghr.assets.edit_all']);
    const ownRole = await makeRole('zzhr_asset_own', `${TAG} Assets own`, ['ghr.assets.view_own']);
    const assetHr = await makeUser('ZZ Asset HR', 'assethr@verifyhr.local', [assetHrRole.id]);
    const holderUser = await makeUser('ZZ Asset Holder', 'assetholder@verifyhr.local', [ownRole.id]);
    const otherUser = await makeUser('ZZ Asset Other', 'assetother@verifyhr.local', [ownRole.id]);
    const holder = await prisma.employee.create({ data: { employeeNo: `${TAG}-AH`, firstName: `${TAG} Hana`, lastName: 'Holder', userId: holderUser.id } });
    const hrT = signToken(assetHr.id, assetHr.email);
    const hT = signToken(holderUser.id, holderUser.email);
    const oT = signToken(otherUser.id, otherUser.email);
    const type = await prisma.assetType.findFirstOrThrow({ where: { name: 'Company Vehicle' } });

    const noRight = await makeUser('ZZ Asset Nobody', 'assetnobody@verifyhr.local', []);
    check('someone with no asset right cannot open the register', (await api(signToken(noRight.id, noRight.email), 'GET', '/assets')).status === 403);
    const car = await api(hrT, 'POST', '/assets', { assetTypeId: type.id, brandModel: `${TAG} Toyota Hilux 2.4L`, serialNo: 'TH-8821', plateNo: 'NBF-9012', cost: 1_450_000 });
    const carId = String(car.body.id);
    check('HR adds an asset; G-CORE gives it its tag', car.status === 201 && /^GT-TAG-\d{4}-\d{4}$/.test(String(car.body.tag)), JSON.stringify(car.body).slice(0, 160));
    check('someone who may only read their own cannot add one', (await api(hT, 'POST', '/assets', { assetTypeId: type.id, brandModel: `${TAG} Nope` })).status === 403);
    check('an asset not issued is not the would-be holder’s to open', (await api(hT, 'GET', `/assets/${carId}`)).status === 404);

    const issued = await api(hrT, 'POST', `/assets/${carId}/issue`, { employeeId: holder.id, conditionOut: 'Good', remarks: 'Field deployment' });
    check('HR issues it to an employee', issued.status === 200 && issued.body.state === 'ISSUED' && (issued.body.holder as { name: string } | null)?.name === `${TAG} Hana Holder`);
    check('it is issued once — a second issue is a 409', (await api(hrT, 'POST', `/assets/${carId}/issue`, { employeeId: holder.id })).status === 409);
    const asHolder = await api(hT, 'GET', `/assets/${carId}`);
    check('the holder reads it with View Own, without its cost', asHolder.status === 200 && asHolder.body.cost === null && asHolder.body.seesCost === false);
    check('HR sees the cost', (await api(hrT, 'GET', `/assets/${carId}`)).body.cost === 1_450_000);
    check('a colleague with View Own does not', (await api(oT, 'GET', `/assets/${carId}`)).status === 404);
    const mine = await api(hT, 'GET', '/assets?scope=mine');
    check('it is on the holder’s own list', (mine.body.rows as { id: string }[]).some((r) => r.id === carId));
    check('the holder cannot take it back', (await api(hT, 'POST', `/assets/${carId}/return`, {})).status === 403);
    const onRecord = await api(hrT, 'GET', `/assets/employee/${holder.id}`);
    check('the employee record lists what they hold', onRecord.status === 200 && onRecord.body.holding === 1);

    // The clearance: an open issuance is an ADMIN line, and the asset reads Return pending.
    const scanBefore = await scanAccountabilities(holder);
    const clearance = await prisma.employeeClearance.create({
      data: { number: `${TAG}-CLR-AST`, employeeId: holder.id, reason: 'RESIGNATION', lastWorkingDay: new Date('2026-11-15T00:00:00Z'), raisedById: assetHr.id },
    });
    const pending = await api(hrT, 'GET', `/assets/${carId}`);
    const pendingList = await api(hrT, 'GET', `/assets?status=RETURN_PENDING&search=${encodeURIComponent(TAG)}`);
    check(
      'an issued asset is a line on its holder’s clearance, and reads Return pending once they are leaving',
      scanBefore.some((r) => r.area === 'ADMIN' && r.sourceType === 'asset_issuance' && r.link === `/g-hr/assets/${carId}`) &&
        pending.body.state === 'RETURN_PENDING' && String(pending.body.returnNotice).includes('November 15, 2026') &&
        (pendingList.body.rows as { id: string }[]).some((r) => r.id === carId) && (pendingList.body.summary as { returnPending: number }).returnPending >= 1,
      `${pending.body.state} ${pending.body.returnNotice}`,
    );
    check('an issued asset is not retired', (await api(hrT, 'POST', `/assets/${carId}/retire`, { reason: 'Old' })).status === 409);
    const back = await api(hrT, 'POST', `/assets/${carId}/return`, { conditionBack: 'Minor scratches', returnNote: 'Checked with the driver' });
    const scanAfter = await scanAccountabilities(holder);
    check('taken back, it is available and its clearance line is gone', back.status === 200 && back.body.state === 'AVAILABLE' && !scanAfter.some((r) => r.sourceType === 'asset_issuance'));
    const hist = await api(hrT, 'GET', `/assets/${carId}`);
    const h0 = (hist.body.history as { id: string; returnedOn: string | null; receivedBy: string | null }[])[0];
    check('the history keeps the hand-over and the return, with who received it', !!h0?.returnedOn && h0.receivedBy === 'ZZ Asset HR');
    const slip = await printed(hrT, `/assets/${carId}/issuances/${h0.id}/pdf`);
    check('the Asset Issuance Slip prints the asset, the holder and the return', slip.status === 200 && /ASSET ISSUANCE SLIP/i.test(flat(slip.text)) && flat(slip.text).includes('Hana Holder') && flat(slip.text).includes('Minor scratches'));
    check('an asset ever issued is not deleted — it is retired', (await api(hrT, 'DELETE', `/assets/${carId}`)).status === 400);
    check('retired with a reason', (await api(hrT, 'POST', `/assets/${carId}/retire`, { reason: 'Sold' })).status === 200 && (await prisma.companyAsset.findUnique({ where: { id: carId } }))?.status === 'RETIRED');
    check('a retired asset leaves the register unless asked for', !((await api(hrT, 'GET', `/assets?search=${encodeURIComponent(TAG)}`)).body.rows as { id: string }[]).some((r) => r.id === carId));
    const spare = await api(hrT, 'POST', '/assets', { assetTypeId: type.id, brandModel: `${TAG} Spare` });
    check('one never issued is deleted', (await api(hrT, 'DELETE', `/assets/${String(spare.body.id)}`)).status === 200);
    const paper = await printed(hrT, `/assets/pdf?search=${encodeURIComponent(TAG)}&retired=true`);
    check('the register prints', paper.status === 200 && /COMPANY ASSETS/i.test(flat(paper.text)));

    // Several on one slip, acknowledged by the holder (2026-11-13).
    const a1 = await api(hrT, 'POST', '/assets', { assetTypeId: type.id, brandModel: `${TAG} Impact drill` });
    const a2 = await api(hrT, 'POST', '/assets', { assetTypeId: type.id, brandModel: `${TAG} Multimeter` });
    const ids = [String(a1.body.id), String(a2.body.id)];
    const issuedTwo = await api(hrT, 'POST', '/assets/issue-batch', { employeeId: holder.id, assetIds: ids, conditionOut: 'Good' });
    const slipId = String(issuedTwo.body.id);
    const nowIssued = await prisma.companyAsset.count({ where: { id: { in: ids }, status: 'ISSUED' } });
    const onSlip = await prisma.assetIssuance.count({ where: { slipId } });
    const bell = await prisma.notification.count({ where: { userId: holderUser.id, link: `/g-hr/assets/slips/${slipId}` } });
    check('several available assets go out on one slip: each issued with its own record, the holder asked to acknowledge', issuedTwo.status === 201 && nowIssued === 2 && onSlip === 2 && bell === 1, `${issuedTwo.status} ${nowIssued} ${onSlip} ${bell} ${JSON.stringify(issuedTwo.body).slice(0, 160)} a1 ${a1.status}`);
    check('an asset already out is refused on a slip — nothing issued', (await api(hrT, 'POST', '/assets/issue-batch', { employeeId: holder.id, assetIds: [ids[0]] })).status === 409);
    check('a colleague does not open the slip', (await api(oT, 'GET', `/assets/slips/${slipId}`)).status === 404);
    check('HR does not acknowledge for the holder', (await api(hrT, 'POST', `/assets/slips/${slipId}/acknowledge`, {})).status === 403);
    const seen = await api(hT, 'GET', `/assets/slips/${slipId}`);
    check('the holder opens their slip and is offered Acknowledge', seen.status === 200 && seen.body.canAcknowledge === true && (seen.body.items as unknown[]).length === 2);
    const ack = await api(hT, 'POST', `/assets/slips/${slipId}/acknowledge`, {});
    const filed = await prisma.attachment.findMany({ where: { entityType: 'asset_slip', entityId: slipId } });
    check('acknowledged once: dated, and the stamped PDF filed on the slip — a second time is a 409', ack.status === 200 && !!ack.body.acknowledgedAt && filed.length === 1 && ack.body.pdfAttachmentId === filed[0]?.id && (await api(hT, 'POST', `/assets/slips/${slipId}/acknowledge`, {})).status === 409);
    const slipPaper = await printed(hrT, `/assets/slips/${slipId}/pdf`);
    check('the slip prints every asset and who acknowledged it', slipPaper.status === 200 && flat(slipPaper.text).includes('Impact drill') && flat(slipPaper.text).includes('Multimeter') && /acknowledged by/i.test(flat(slipPaper.text)));
    check('the stored PDF is never added through the generic attachment routes', (await apiForm(hrT, `/attachments/asset_slip/${slipId}`, Buffer.from('x'), {}, 'files')).status === 403);
    for (const id of ids) await api(hrT, 'POST', `/assets/${id}/return`, { conditionBack: 'Good' });
    check('each asset on a slip is still returned on its own', (await prisma.companyAsset.count({ where: { id: { in: ids }, status: 'AVAILABLE' } })) === 2);
    await prisma.employeeClearance.delete({ where: { id: clearance.id } });
  }

  // ══ Hiring (2026-10-21) ═══════════════════════════════════════════════════
  console.log('\nHiring — the man power request, candidates, exams, the contract and the hire');
  {
    check('the weighted exam score is the mean of each exam’s percentage by weight', weightedScore([{ score: 90, maxScore: 100, weight: 1 }, { score: 40, maxScore: 50, weight: 1 }]) === 85 && weightedScore([{ score: 90, maxScore: 100, weight: 3 }, { score: 40, maxScore: 50, weight: 1 }]) === 87.5 && weightedScore([]) === null);
    check('a candidate is never moved to Hired by hand', !CANDIDATE_FLOW.some((s) => nextStatuses(s).includes('HIRED')));
    check('the four entrance exams are on the catalogue', (await prisma.examCatalog.count({ where: { name: { in: [...ENTRANCE_EXAMS] }, isSystem: true } })) === ENTRANCE_EXAMS.length);

    const team = await prisma.industry.create({ data: { code: `${TAG}H1`, name: `${TAG} Hiring Team` } });
    const otherTeam = await prisma.industry.create({ data: { code: `${TAG}H2`, name: `${TAG} Other Team` } });
    const [tmRole, tlRole, hrRoleReal, ceoRole, hrMgrRole, fmRole] = await Promise.all(['technical_manager', 'team_leader', 'hr', 'ceo', 'hr_manager', 'finance_manager'].map((k) => prisma.role.findUnique({ where: { key: k } })));
    if (!tmRole || !tlRole || !hrRoleReal || !ceoRole || !hrMgrRole || !fmRole) throw new Error('The engine roles technical_manager, team_leader, hr, hr_manager, finance_manager and ceo must exist');
    const mprRight = await makeRole('zzhr_mpr_own', `${TAG} MPR own`, ['ghr.manpower_requests.view_own', 'ghr.manpower_requests.create', 'ghr.manpower_requests.edit_own']);
    const hiringHr = await makeRole('zzhr_hiring_hr', `${TAG} Hiring HR`, [
      'ghr.manpower_requests.view_all',
      'ghr.candidates.view_all', 'ghr.candidates.create', 'ghr.candidates.edit_all',
      'ghr.entrance_exams.view_all', 'ghr.entrance_exams.edit_all',
      'ghr.employment_contracts.view_all', 'ghr.employment_contracts.create', 'ghr.employment_contracts.edit_all', 'ghr.employment_contracts.delete',
    ]);
    const tm = await makeUser(`${TAG} Tess Manager`, 'hiretm@verifyhr.local', [tmRole.id, mprRight.id]);
    const tl = await makeUser(`${TAG} Tom Leader`, 'hiretl@verifyhr.local', [tlRole.id]);
    const otherTm = await makeUser(`${TAG} Otto Manager`, 'hireothertm@verifyhr.local', [tmRole.id]);
    const hr1 = await makeUser(`${TAG} Hanna HR`, 'hirehr1@verifyhr.local', [hrRoleReal.id, hiringHr.id]);
    const hr2 = await makeUser(`${TAG} Hugo HR`, 'hirehr2@verifyhr.local', [hrRoleReal.id]);
    const ceo = await makeUser(`${TAG} Cara CEO`, 'hireceo@verifyhr.local', [ceoRole.id]);
    const hrMgr = await makeUser(`${TAG} Hilda HR Manager`, 'hirehrmgr@verifyhr.local', [hrMgrRole.id]);
    const fm = await makeUser(`${TAG} Fe Finance Manager`, 'hirefm@verifyhr.local', [fmRole.id]);
    const nobody = await makeUser(`${TAG} Nobody`, 'hirenobody@verifyhr.local', []);
    await prisma.employee.createMany({
      data: [
        { employeeNo: `${TAG}-HTM`, firstName: `${TAG} Tess`, lastName: 'Manager', userId: tm.id, industryId: team.id },
        { employeeNo: `${TAG}-HTL`, firstName: `${TAG} Tom`, lastName: 'Leader', userId: tl.id, industryId: team.id },
        { employeeNo: `${TAG}-HOT`, firstName: `${TAG} Otto`, lastName: 'Manager', userId: otherTm.id, industryId: otherTeam.id },
      ],
    });
    const T = (u: { id: string; email: string }) => signToken(u.id, u.email);
    const decide = async (who: { id: string; email: string }, type: string, id: string, action = 'APPROVED') => {
      const open = await prisma.approvalRequest.findFirst({ where: { documentType: type, documentId: id, status: 'PENDING' } });
      return open ? api(T(who), 'POST', `/approvals/${open.id}/act`, { action }) : { status: 0, body: {} };
    };

    check('someone with no hiring right cannot open the requests', (await api(T(nobody), 'GET', '/hiring/mprs')).status === 403);
    const mpr = await api(T(tm), 'POST', '/hiring/mprs', {
      title: `${TAG} Sr. Mechanical Field Engineer`,
      headcount: 1,
      salaryMin: 45000,
      salaryMax: 60000,
      education: 'BS Mechanical Engineering',
      licenses: 'PRC Registered Mechanical Engineer',
      experience: '4+ years in industrial pump overhaul',
    });
    const mprId = String(mpr.body.id);
    check('a hiring manager raises a man power request — a draft, numbered, on their team', mpr.status === 201 && /^GT-MPR-\d{4}-\d{4}$/.test(String(mpr.body.number)) && mpr.body.status === 'DRAFT' && (mpr.body.team as { id: string } | null)?.id === team.id, JSON.stringify(mpr.body).slice(0, 200));
    check('a salary range is low to high', (await api(T(tm), 'POST', '/hiring/mprs', { title: `${TAG} Bad`, salaryMin: 60000, salaryMax: 45000 })).status === 400);
    const route = mpr.body.approvalRoute as { steps: { name: string; approvers: { name: string }[] }[] } | null;
    check(
      'it goes to the team’s Team Leader, then the HR Officer, the HR Manager, the Finance Manager and the CEO / President',
      !!route && route.steps.map((st) => st.name).join(' › ') === 'Team Leader / BOSS Manager › HR Officer › HR Manager › Finance Manager › CEO / President' && route.steps[0].approvers.map((a) => a.name).join() === tl.name,
      JSON.stringify(route?.steps.map((st) => [st.name, st.approvers.map((a) => a.name)])),
    );
    check('submitted, it waits on approval', (await api(T(tm), 'POST', `/hiring/mprs/${mprId}/submit`)).body.status === 'PENDING_APPROVAL');
    check('no applicant is added to a request still waiting', (await api(T(hr1), 'POST', '/hiring/candidates', { mprId, firstName: 'Early', lastName: `${TAG}` })).status === 400);
    check('the Team Leader reads it while it waits on them, with no hiring right', (await api(T(tl), 'GET', `/hiring/mprs/${mprId}`)).status === 200);
    check('a Technical Manager of another team does not', (await api(T(otherTm), 'GET', `/hiring/mprs/${mprId}`)).status === 404);
    await decide(tl, 'manpower_request', mprId);
    await decide(hr2, 'manpower_request', mprId);
    check('the HR Officer alone does not approve it', (await prisma.manpowerRequest.findUnique({ where: { id: mprId } }))?.status === 'PENDING_APPROVAL');
    await decide(hrMgr, 'manpower_request', mprId);
    await decide(fm, 'manpower_request', mprId);
    const ceoMpr = await decide(ceo, 'manpower_request', mprId);
    check('five signatures approve it', ceoMpr.status === 200 && (await prisma.manpowerRequest.findUnique({ where: { id: mprId } }))?.status === 'APPROVED');
    const mprPaper = await printed(T(tm), `/hiring/mprs/${mprId}/pdf`);
    check('the Man Power Requisition prints its boxes and its five signatures', mprPaper.status === 200 && /MAN POWER REQUISITION/i.test(flat(mprPaper.text)) && flat(mprPaper.text).includes('PRC Registered Mechanical Engineer') && flat(mprPaper.text).includes('Cara CEO'));

    // Candidates
    const aris = await api(T(hr1), 'POST', '/hiring/candidates', { mprId, firstName: `${TAG} Aris`, lastName: 'Delos Reyes', education: 'BSME, Mapua', license: 'PRC Licensed ME', skills: 'Pump systems', yearsExperience: 5 });
    const kevin = await api(T(hr1), 'POST', '/hiring/candidates', { mprId, firstName: `${TAG} Kevin`, lastName: 'Alonzo', education: 'BS IE, UP' });
    const arisId = String(aris.body.id);
    const kevinId = String(kevin.body.id);
    check('HR adds applicants to the approved request, each Applied', aris.status === 201 && kevin.status === 201 && aris.body.status === 'APPLIED');
    check('a hiring manager without the candidates right cannot open the pool', (await api(T(tm), 'GET', '/hiring/candidates')).status === 403);
    const move = (id: string, to: string, note?: string) => api(T(hr1), 'POST', `/hiring/candidates/${id}/move`, { to, note });
    check('screening, then an exam scheduled', (await move(arisId, 'UNDER_SCREENING')).status === 200 && (await move(arisId, 'EXAM_SCHEDULED')).body.status === 'EXAM_SCHEDULED');
    check('a move the pipeline does not allow is refused — no jumping to Hired', (await move(arisId, 'HIRED')).status === 400 && (await move(arisId, 'INTERVIEW_PASSED')).status === 400);
    check('declining asks why', (await move(kevinId, 'DECLINED')).status === 400);
    const exams = await prisma.examCatalog.findMany({ where: { name: { in: [...ENTRANCE_EXAMS] } }, orderBy: { sortOrder: 'asc' } });
    check('a score over the exam’s maximum is refused', (await api(T(hr1), 'PUT', `/hiring/candidates/${arisId}/exams`, { results: [{ examId: exams[0].id, score: exams[0].maxScore + 1 }] })).status === 400);
    const arisScores = [92, 88, 90, 80];
    const scored = await api(T(hr1), 'PUT', `/hiring/candidates/${arisId}/exams`, { results: exams.map((e, i) => ({ examId: e.id, score: (arisScores[i] / 100) * e.maxScore })) });
    const expect = weightedScore(exams.map((e, i) => ({ score: (arisScores[i] / 100) * e.maxScore, maxScore: e.maxScore, weight: Number(e.weight) })));
    check('the scores are recorded and the exam score is their weighted percentage', scored.status === 200 && scored.body.examScore === expect, `${scored.body.examScore} vs ${expect}`);
    const noFigures = await prisma.auditLog.findFirst({ where: { entityType: 'candidate', entityId: arisId, summary: { contains: 'entrance exam' } }, orderBy: { at: 'desc' } });
    check('the trail says scores were recorded, never the figures', !!noFigures && !/\d{2}\.\d|\b92\b/.test(noFigures.summary ?? "") && noFigures.after === null);

    // The catalogue
    const own = await api(T(hr1), 'POST', '/hiring/exams', { name: `${TAG} Safety Awareness`, maxScore: 50, weight: 2 });
    check('HR adds an exam to the catalogue', own.status === 201 && own.body.maxScore === 50);
    check('the hiring manager cannot change the catalogue', (await api(T(tm), 'POST', '/hiring/exams', { name: `${TAG} Nope` })).status === 403);
    await api(T(hr1), 'PUT', `/hiring/candidates/${kevinId}/exams`, { results: [{ examId: String(own.body.id), score: 30 }, { examId: exams[0].id, score: exams[0].maxScore * 0.7 }] });
    check('a maximum already scored against is fixed', (await api(T(hr1), 'PATCH', `/hiring/exams/${String(own.body.id)}`, { maxScore: 100 })).status === 400);
    check('a scored exam is switched off, not deleted; a standard one is never deleted', (await api(T(hr1), 'DELETE', `/hiring/exams/${String(own.body.id)}`)).status === 400 && (await api(T(hr1), 'DELETE', `/hiring/exams/${exams[0].id}`)).status === 400);

    // The Employment Examination online (2026-11-13): HR's questions, a link with no login, scored at once and by HR.
    {
      const online = await api(T(hr1), 'POST', '/hiring/exams', { name: `${TAG} Online Test`, maxScore: 10, weight: 1 });
      const oid = String(online.body.id);
      const qs = { timeLimitMinutes: 15, questions: [
        { kind: 'CHOICE', prompt: 'Which unit measures pressure?', choices: ['Volt', 'Pascal'], correctIndex: 1, points: 2 },
        { kind: 'WRITTEN', prompt: 'Describe a pump you have maintained.', points: 3 },
      ] };
      check('the hiring manager cannot change the questions', (await api(T(tm), 'PUT', `/hiring/exams/${oid}/questions`, qs)).status === 403);
      const saved = await api(T(hr1), 'PUT', `/hiring/exams/${oid}/questions`, qs);
      const read = await api(T(hr1), 'GET', `/hiring/exams/${oid}/questions`);
      check('HR adds a multiple-choice and a written question, with the time limit', saved.status === 200 && (read.body.questions as unknown[]).length === 2 && read.body.timeLimitMinutes === 15 && read.body.totalPoints === 5);
      const badChoice = await api(T(hr1), 'PUT', `/hiring/exams/${oid}/questions`, { questions: [{ kind: 'CHOICE', prompt: 'No answer marked', choices: ['A', 'B'], points: 1 }] });
      check('a multiple-choice question with no correct answer marked is refused', badChoice.status === 400);
      const link = await api(T(hr1), 'POST', `/hiring/candidates/${kevinId}/exam-link`, { examIds: [oid] });
      const url = String(link.body.url ?? '');
      const token = url.split('#t=')[1] ?? '';
      check('HR issues a link: the token rides in the #fragment, the countdown is the exam’s minutes', link.status === 201 && token.length > 30 && link.body.minutes === 15);
      const stored = await prisma.examSitting.findFirst({ where: { candidateId: kevinId }, orderBy: { issuedAt: 'desc' } });
      check('only the token’s hash is kept', !!stored && stored.tokenHash !== token && !JSON.stringify(stored).includes(token));
      const pub = async (path: string, body: Record<string, unknown>) => {
        const r = await fetch(`${BASE}/public/exam/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> };
      };
      check('a wrong token opens nothing', (await pub('view', { token: 'x'.repeat(43) })).status === 404);
      const view = await pub('view', { token });
      check('the applicant opens the link with no login: their name, the exam, the minutes — no questions before Start', view.status === 200 && view.body.status === 'ISSUED' && String(view.body.name).includes('Kevin') && view.body.minutes === 15 && !view.body.paper);
      const started = await pub('start', { token });
      const paperText = JSON.stringify(started.body.paper ?? {});
      const qIds = ((started.body.paper?.exams?.[0]?.questions ?? []) as { id: string; kind: string }[]);
      check('Start opens the paper and the countdown — the correct answers never leave the server', started.status === 200 && qIds.length === 2 && !!started.body.deadlineAt && !paperText.includes('correctIndex') && !paperText.includes('"correct"'));
      check('it starts once', (await pub('start', { token })).status === 409);
      const choiceQ = qIds.find((q) => q.kind === 'CHOICE')!;
      const writtenQ = qIds.find((q) => q.kind === 'WRITTEN')!;
      const savedA = await pub('answers', { token, answers: [{ questionId: choiceQ.id, choiceIndex: 1 }] });
      const submitted = await pub('submit', { token, answers: [{ questionId: writtenQ.id, text: 'I overhauled a 30 kW centrifugal pump.' }] });
      check('answers save as they go; Submit closes it with a written answer waiting for HR', savedA.status === 200 && submitted.status === 200 && submitted.body.status === 'SUBMITTED');
      check('a submitted link cannot be used again', (await pub('answers', { token, answers: [] })).status === 409);
      const sittings = await api(T(hr1), 'GET', `/hiring/candidates/${kevinId}/sittings`);
      const sit = (sittings.body.rows as { id: string; canScore: boolean; answers: { id: string; kind: string; points: number | null; text: string | null }[] }[])[0];
      const written = sit?.answers.find((a) => a.kind === 'WRITTEN');
      const choice = sit?.answers.find((a) => a.kind === 'CHOICE');
      check('HR reads the sitting: the choice scored by its key, the written answer to score', !!sit && sit.canScore && choice?.points === 2 && written?.points === null && (written?.text ?? '').includes('centrifugal'));
      check('a written score over its worth is refused', (await api(T(hr1), 'POST', `/hiring/sittings/${sit.id}/score`, { answers: [{ id: written!.id, points: 4 }] })).status === 400);
      const done = await api(T(hr1), 'POST', `/hiring/sittings/${sit.id}/score`, { answers: [{ id: written!.id, points: 3 }] });
      const result = await prisma.examResult.findUnique({ where: { candidateId_examId: { candidateId: kevinId, examId: oid } } });
      check('scored in full, the exam score lands on the applicant — 5 of 5 points is 10 out of 10', done.status === 200 && done.body.scored === true && Number(result?.score) === 10, `${done.status} ${result?.score}`);
      const second = await api(T(hr1), 'POST', `/hiring/candidates/${kevinId}/exam-link`, { examIds: [oid] });
      const secondId = (await prisma.examSitting.findFirst({ where: { candidateId: kevinId }, orderBy: { issuedAt: 'desc' } }))!.id;
      check('an unused link is cancelled', second.status === 201 && (await api(T(hr1), 'POST', `/hiring/sittings/${secondId}/cancel`, {})).status === 200 && (await pub('start', { token: String(second.body.url).split('#t=')[1] })).status === 409);
    }

    // Interview, then the contract
    for (const to of ['EXAM_DONE', 'INTERVIEW_SCHEDULED', 'INTERVIEW_PASSED']) await move(arisId, to);
    check('no contract for someone still under screening', (await api(T(hr1), 'POST', '/hiring/contracts', { candidateId: kevinId, monthlySalary: 50000, startDate: '2026-11-03' })).status === 400);
    const contract = await api(T(hr1), 'POST', '/hiring/contracts', { candidateId: arisId, monthlySalary: 55000, allowances: 3000, startDate: '2026-11-03', periodEndDate: '2027-05-03' });
    const contractId = String(contract.body.id);
    check(
      'HR prepares the contract from the request; the candidate moves to the contract stage',
      contract.status === 201 && /^GT-EC-\d{4}-\d{4}$/.test(String(contract.body.number)) && contract.body.title === `${TAG} Sr. Mechanical Field Engineer` && (await prisma.candidate.findUnique({ where: { id: arisId } }))?.status === 'CONTRACT_STAGE',
      JSON.stringify(contract.body).slice(0, 200),
    );
    check('one standing contract per candidate', (await api(T(hr1), 'POST', '/hiring/contracts', { candidateId: arisId, monthlySalary: 1, startDate: '2026-11-03' })).status === 409);
    const kRoute = contract.body.approvalRoute as { steps: { name: string; approvers: { name: string }[] }[] } | null;
    check(
      'the contract goes to the REQUEST’S team: its Technical Manager and Team Leader, then HR, then the CEO',
      !!kRoute && kRoute.steps.map((st) => st.name).join(' › ') === 'Technical Manager › Team Leader › HR Officer › CEO / President' &&
        kRoute.steps[0].approvers.map((a) => a.name).join() === tm.name && kRoute.steps[1].approvers.map((a) => a.name).join() === tl.name,
      JSON.stringify(kRoute?.steps.map((st) => [st.name, st.approvers.map((a) => a.name)])),
    );
    check('the HR who prepared it is not asked to approve it', !kRoute?.steps[2].approvers.some((a) => a.name === hr1.name) && !!kRoute?.steps[2].approvers.some((a) => a.name === hr2.name));
    await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/submit`);
    const kReq = await prisma.approvalRequest.findFirst({ where: { documentType: 'employment_contract', documentId: contractId, status: 'PENDING' } });
    check('submitted in HR’s name, the request carries the hiring team', kReq?.requesterId === hr1.id && kReq?.teamId === team.id);
    check('the other team’s Technical Manager may not decide it', (await decide(otherTm, 'employment_contract', contractId)).status === 403);
    check('the step’s approver reads it while it waits on them', (await api(T(tm), 'GET', `/hiring/contracts/${contractId}`)).status === 200);
    await decide(tm, 'employment_contract', contractId);
    await decide(tl, 'employment_contract', contractId);
    check('the HR who prepared it cannot decide the HR step', (await decide(hr1, 'employment_contract', contractId)).status >= 400);
    await decide(hr2, 'employment_contract', contractId);
    check('hiring waits for the signed paper', (await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/hire`, { employeeId: 'x' })).status === 400);
    await decide(ceo, 'employment_contract', contractId);
    check('four signatures approve the contract', (await prisma.employmentContract.findUnique({ where: { id: contractId } }))?.status === 'APPROVED');
    const kPaper = await printed(T(hr1), `/hiring/contracts/${contractId}/pdf`);
    check(
      'the Employment Contract prints the pay, the four signatures and the lines for the wet signature',
      kPaper.status === 200 && /EMPLOYMENT CONTRACT/i.test(flat(kPaper.text)) && flat(kPaper.text).includes('55,000.00') && flat(kPaper.text).includes('Cara CEO') && /Signature over printed name/.test(flat(kPaper.text)),
    );
    check('signed, it is recorded on a day that has come', (await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/signed`, { signedOn: '2099-01-01' })).status === 400);
    // The scan signed by both parties first (2026-11-13), in its own card.
    const unsigned = await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/signed`, {});
    check('it is not marked signed before the scan signed by both parties is uploaded', unsigned.status === 400 && String(unsigned.body.error ?? '').includes('signed by both parties'), `${unsigned.status} ${JSON.stringify(unsigned.body).slice(0, 120)}`);
    const scan = await apiForm(T(hr1), `/attachments/employment_contract_signed/${contractId}`, Buffer.from('signed contract scan'), {}, 'files');
    check('the signed scan is uploaded under Signed contract while the contract is approved', scan.status === 201 || scan.status === 200, `${scan.status} ${JSON.stringify(scan.body).slice(0, 120)}`);
    check('recorded as signed', (await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/signed`, {})).body.status === 'SIGNED');

    // The hire: the employee record is made through the one employee form; this links it.
    const hired = await prisma.employee.create({ data: { employeeNo: `${TAG}-HIRE`, firstName: `${TAG} Aris`, lastName: 'Delos Reyes', industryId: team.id } });
    const hire = await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/hire`, { employeeId: hired.id });
    const arisAfter = await prisma.candidate.findUnique({ where: { id: arisId } });
    check('the hire marks the candidate Hired, linked to the record', hire.status === 200 && arisAfter?.status === 'HIRED' && arisAfter.employeeId === hired.id);
    // The signed scan is filed in the new employee's 201 (2026-11-13); the employee sees it, a stranger does not.
    const in201 = await prisma.attachment.count({ where: { entityType: 'employee_201', entityId: hired.id } });
    check('the hire files the signed contract in the employee’s 201 file', in201 === 1, String(in201));
    check('the request is filled once its headcount is hired', (await prisma.manpowerRequest.findUnique({ where: { id: mprId } }))?.status === 'FILLED');
    check('a candidate is hired once', (await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/hire`, { employeeId: hired.id })).status === 409);
    check('a contract someone was hired on is kept', (await api(T(hr1), 'POST', `/hiring/contracts/${contractId}/cancel`, { reason: 'Second thoughts' })).status === 400);
    const events = await prisma.candidateEvent.findMany({ where: { candidateId: arisId }, orderBy: { createdAt: 'asc' } });
    check('the trail holds every move, Applied to Hired', events.map((e) => e.toStatus).join(',') === 'APPLIED,UNDER_SCREENING,EXAM_SCHEDULED,EXAM_DONE,INTERVIEW_SCHEDULED,INTERVIEW_PASSED,CONTRACT_STAGE,HIRED');

    // The benchmark: the average of the HIRED candidates' results.
    const bench = await hiredBenchmark();
    const arisPct = examPct((arisScores[0] / 100) * exams[0].maxScore, exams[0].maxScore);
    const count = bench.get(exams[0].id)?.count ?? 0;
    check('the benchmark counts the hired candidate', count >= 1);
    const analytics = await api(T(hr1), 'GET', `/hiring/exams/analytics?candidateId=${kevinId}`);
    const row0 = (analytics.body.rows as { examId: string; candidate: number | null; benchmark: number | null }[]).find((r) => r.examId === exams[0].id);
    check('the analytics card puts the applicant beside the hired average', analytics.status === 200 && row0?.candidate === 70 && row0?.benchmark === bench.get(exams[0].id)?.pct && (count > 1 || row0?.benchmark === arisPct), JSON.stringify(row0));
    check('a request with candidates on it is not deleted', (await api(T(tm), 'DELETE', `/hiring/mprs/${mprId}`)).status >= 400);
    for (const p of ['/hiring/mprs/pdf', '/hiring/candidates/pdf', '/hiring/contracts/pdf']) {
      const paper = await printed(T(hr1), `${p}?search=${encodeURIComponent(TAG)}`);
      check(`${p} prints`, paper.status === 200 && flat(paper.text).includes('Delos Reyes') !== (p === '/hiring/mprs/pdf'));
    }
  }

  // ══ My Records (2026-10-20) ═══════════════════════════════════════════════
  console.log('\nMy Records — the cutoff, the daily time record, the 201 file');
  {
    const semi: CutoffRule = { mode: 'SEMI_MONTHLY', firstEnds: 15 };
    const monthly: CutoffRule = { mode: 'MONTHLY', firstEnds: 15 };
    check('the 15th is the first cutoff’s last day, the 16th the second’s first', cutoffFor('2026-10-15', semi).key === '2026-10-A' && cutoffFor('2026-10-16', semi).key === '2026-10-B');
    const feb = cutoffFor('2026-02-20', semi);
    check('February’s second cutoff runs to the 28th, a leap year’s to the 29th', feb.to === '2026-02-28' && cutoffFor('2028-02-29', semi).to === '2028-02-29', `${feb.from}–${feb.to}`);
    check('the cutoff before 1–15 October is 16–30 September', shiftCutoff(cutoffFor('2026-10-03', semi), -1, semi).key === '2026-09-B' && shiftCutoff(cutoffFor('2026-10-03', semi), -1, semi).to === '2026-09-30');
    check('the cutoff after 16–31 December is 1–15 January of the next year', shiftCutoff(cutoffFor('2026-12-20', semi), 1, semi).key === '2027-01-A');
    check('monthly runs the whole month', cutoffFor('2026-11-07', monthly).from === '2026-11-01' && cutoffFor('2026-11-07', monthly).to === '2026-11-30' && cutoffFor('2026-11-07', monthly).key === '2026-11');
    check('a split on the 10th moves the boundary', cutoffFor('2026-10-11', { mode: 'SEMI_MONTHLY', firstEnds: 10 }).from === '2026-10-11');
    check('a key is read under its rule, and refused under the other', cutoffByKey('2026-10-B', semi)?.from === '2026-10-16' && cutoffByKey('2026-10-B', monthly) === null && cutoffByKey('2026-13', monthly) === null);
    check('a cutoff lists every one of its days', daysOf('2026-09-16', '2026-09-30').length === 15);

    const at = (key: string, hm: string) => new Date(`${key}T${hm}:00+08:00`);
    const punch = (over: Partial<DtrPunch> = {}): DtrPunch => ({ timeIn: at('2026-09-16', '08:00'), timeOut: at('2026-09-16', '17:00'), status: 'PRESENT', lateMinutes: 0, workedMinutes: 480, undertimeMinutes: 0, ...over });
    const base = { today: '2026-10-20', now: at('2026-10-20', '10:30'), holiday: null, leave: null, punch: null };
    check('a Sunday with no punch is a rest day', dtrDay({ ...base, date: '2026-09-20' }).status === 'REST_DAY');
    check('a holiday with no punch is a holiday, named', dtrDay({ ...base, date: '2026-09-21', holiday: 'Test Day' }).status === 'HOLIDAY' && dtrDay({ ...base, date: '2026-09-21', holiday: 'Test Day' }).note === 'Test Day');
    check('an approved leave reads On leave', dtrDay({ ...base, date: '2026-09-22', leave: 'Sick Leave' }).status === 'ON_LEAVE');
    check('a past working day with nothing is absent; today and later are not', dtrDay({ ...base, date: '2026-09-23' }).status === 'ABSENT' && dtrDay({ ...base, date: '2026-10-20' }).status === 'UPCOMING');
    check('a day before the hire date is no absence', dtrDay({ ...base, date: '2026-09-23', hired: '2026-10-01' }).status === 'NOT_EMPLOYED');
    check('a punch wins over Sunday — a worked Sunday shows what was worked', dtrDay({ ...base, date: '2026-09-20', punch: punch() }).status === 'PRESENT');
    const lateDay = dtrDay({ ...base, date: '2026-09-17', punch: punch({ status: 'LATE', lateMinutes: 20, undertimeMinutes: 30, workedMinutes: 430 }) });
    check('a late day keeps its late and undertime minutes', lateDay.status === 'LATE' && lateDay.lateMinutes === 20 && lateDay.undertimeMinutes === 30 && lateDay.workedMinutes === 430);
    const openToday = dtrDay({ ...base, date: '2026-10-20', punch: punch({ timeIn: at('2026-10-20', '08:00'), timeOut: null, workedMinutes: 0 }) });
    check('today’s open day runs live: 08:00 to 10:30 is 150 minutes so far', openToday.status === 'OPEN' && openToday.open && openToday.workedMinutes === 150, String(openToday.workedMinutes));
    const openOld = dtrDay({ ...base, date: '2026-09-18', punch: punch({ timeOut: null, workedMinutes: 0 }) });
    check('an older open day is a missing clock-out, not live', openOld.status === 'OPEN' && !openOld.open && openOld.workedMinutes === 0);
    check('service length counts whole months', JSON.stringify(serviceLength('2014-03-15', '2026-10-20')) === JSON.stringify({ years: 12, months: 7 }) && serviceLength('2026-10-21', '2026-10-20').months === 0);
    check('a tax status reads with its words', taxStatusLabel('S1') === 'S1 — Single, 1 qualified dependent' && taxStatusLabel(null) === null);
    const webTax = fs.readFileSync(path.join(__dirname, '../../web/src/pages/masters/Employees.tsx'), 'utf8');
    check('the employee form offers the API’s tax status list, code for code', TAX_STATUSES.every((t) => webTax.includes(`{ code: '${t.code}', label: '${t.label}' }`)));

    if (await apiReachable()) {
      const recRole = await makeRole('zzhr_records_own', `${TAG} My Records`, ['ghr.my_records.view_own', 'ghr.overtime.view_own']);
      const recBoss = await makeUser('ZZ Records Boss', 'recboss@verifyhr.local', [recRole.id]);
      const recUser = await makeUser('ZZ Records Staff', 'recstaff@verifyhr.local', [recRole.id], recBoss.id);
      const recPeer = await makeUser('ZZ Records Peer', 'recpeer@verifyhr.local', [recRole.id]);
      const recNobody = await makeUser('ZZ Records Nobody', 'recnobody@verifyhr.local', []);
      const recEmp = await prisma.employee.create({
        data: {
          employeeNo: `${TAG}-MR1`,
          firstName: `${TAG} Rhea`,
          lastName: 'Records',
          dateHired: new Date('2026-09-01T00:00:00Z'),
          userId: recUser.id,
          sssNo: '34-1234567-8',
          tin: '123-456-789-000',
          taxStatus: 'S1',
        },
      });
      await prisma.employee.create({ data: { employeeNo: `${TAG}-MR2`, firstName: `${TAG} Pete`, lastName: 'Peer', userId: recPeer.id, sssNo: '99-9999999-9' } });
      await prisma.attendance.createMany({
        data: [
          { employeeId: recEmp.id, date: new Date('2026-09-16T00:00:00Z'), timeIn: at('2026-09-16', '07:55'), timeOut: at('2026-09-16', '17:00'), status: 'PRESENT', workedMinutes: 480 },
          { employeeId: recEmp.id, date: new Date('2026-09-17T00:00:00Z'), timeIn: at('2026-09-17', '08:35'), timeOut: at('2026-09-17', '16:30'), status: 'LATE', lateMinutes: 20, undertimeMinutes: 30, workedMinutes: 415 },
        ],
      });
      const recT = signToken(recUser.id, recUser.email);
      const mine = await api(recT, 'GET', '/my-records?cutoff=2026-09-B');
      const rows = (mine.body.dtr?.days ?? []) as { date: string; status: string; lateMinutes: number }[];
      const statusOf = (d: string) => rows.find((r) => r.date === d)?.status;
      check(
        'My Records lists every day of the asked cutoff, each read off the clock',
        mine.status === 200 && rows.length === 15 && statusOf('2026-09-16') === 'PRESENT' && statusOf('2026-09-17') === 'LATE' && statusOf('2026-09-20') === 'REST_DAY' && statusOf('2026-09-18') === 'ABSENT',
        rows.map((r) => `${r.date.slice(8)}:${r.status}`).join(' '),
      );
      check('the totals add the cutoff up', mine.body.dtr?.totals.present === 2 && mine.body.dtr?.totals.lateMinutes === 20 && mine.body.dtr?.totals.workedMinutes === 895, JSON.stringify(mine.body.dtr?.totals));
      check('the previous and next cutoffs are named', mine.body.cutoff?.previous === '2026-09-A' && mine.body.cutoff?.next === '2026-10-A');
      check(
        'the 201 file shows the person their own government numbers and tax status',
        mine.body.file?.sssNo === '34-1234567-8' && mine.body.file?.tin === '123-456-789-000' && mine.body.file?.taxStatusLabel === 'S1 — Single, 1 qualified dependent',
      );
      check('the Plantilla tab names who they report to', mine.body.plantilla?.reportsTo?.name === 'ZZ Records Boss');
      const peerText = JSON.stringify((await api(signToken(recPeer.id, recPeer.email), 'GET', '/my-records')).body);
      check('a colleague’s My Records never carries another person’s numbers', !peerText.includes('34-1234567-8') && peerText.includes('99-9999999-9'));
      check('a login with no employee record is told so, not refused', (await api(signToken(recBoss.id, recBoss.email), 'GET', '/my-records')).body.employee === null);
      check('without My Records the page is refused', (await api(signToken(recNobody.id, recNobody.email), 'GET', '/my-records')).status === 403);
      check('a cutoff that is not one is a 400', (await api(recT, 'GET', '/my-records?cutoff=2026-09')).status === 400);
      // The days to explain (2026-11-13): the last sixty days through the same rule.
      const issues = await api(recT, 'GET', '/my-records/issues?days=120');
      const iRows = (issues.body.rows ?? []) as { date: string; issues: string[]; lateMinutes: number; appeal: unknown }[];
      const late17 = iRows.find((r) => r.date === '2026-09-17');
      check(
        'My attendance issues lists the late day with its minutes and the absences, newest first, none with an appeal yet; a punctual day is not listed',
        issues.status === 200 &&
          !!late17 && late17.issues.includes('LATE') && late17.lateMinutes === 20 && late17.appeal === null &&
          iRows.some((r) => r.issues.includes('ABSENT')) &&
          !iRows.some((r) => r.date === '2026-09-16') &&
          iRows.length > 1 && iRows[0].date > iRows[iRows.length - 1].date,
        `${issues.status} ${iRows.length} rows; 17th ${JSON.stringify(late17)}`,
      );
      check('a login with no employee record gets no issues, not a refusal', (await api(signToken(recBoss.id, recBoss.email), 'GET', '/my-records/issues')).body.employee === false);
      // The 201 file's documents (2026-11-13): the person reads their own, never a colleague's, and uploads none.
      const own201 = await api(recT, 'GET', `/attachments/employee_201/${recEmp.id}`);
      const peer201 = await api(signToken(recPeer.id, recPeer.email), 'GET', `/attachments/employee_201/${recEmp.id}`);
      const upload201 = await apiForm(recT, `/attachments/employee_201/${recEmp.id}`, Buffer.from('my own id'), {}, 'files');
      check('the 201 file documents are read by the person, never by a colleague, and only HR uploads them', own201.status === 200 && [403, 404].includes(peer201.status) && upload201.status === 403, `${own201.status} ${peer201.status} ${upload201.status}`);
    }
  }


  // ══ The superior's door (2026-10-23) ═════════════════════════════════════
  // The owner's report: "approval of leave, overtime or attendance request
  // not appearing to superior". An inactive "Reports to" is stepped past;
  // the Leave list shows a superior their direct reports' requests and what
  // waits on them; the form says where a filing goes; and an attendance
  // correction is a routed request — supervisor, then HR — whose approval
  // writes the day.
  if (await apiReachable()) {
    console.log('\nThe superior’s door');
    const atc = (key: string, hm: string) => new Date(`${key}T${hm}:00+08:00`);
    const gone = await makeUser('ZZ Gone Boss', 'gone@verifyhr.local', [], supervisor.id);
    await prisma.user.update({ where: { id: gone.id }, data: { isActive: false } });
    const orphan = await makeUser('ZZ Orphan', 'orphan@verifyhr.local', [workerRole.id], gone.id);
    const orphanEmp = await prisma.employee.create({ data: { employeeNo: `${TAG}-ORP`, firstName: `${TAG} Orly`, lastName: 'Orphan', userId: orphan.id } });
    check('an inactive "Reports to" is stepped past to the next active one up', (await activeSupervisor(orphan.id)) === supervisor.id);
    const leaveRoute = await routeBrief('leave_request', null, orphan.id);
    check('the leave route goes to that person, not to HR', leaveRoute?.steps[0]?.approvers.map((p) => p.id).join() === supervisor.id, JSON.stringify(leaveRoute?.steps[0]?.approvers));
    const orphanT = signToken(orphan.id, orphan.email);
    const filing = await api(orphanT, 'GET', '/leave/route');
    check(
      'the leave form says the "Reports to" is inactive and who the request reaches instead',
      filing.status === 200 && (filing.body.reportsTo as { active: boolean })?.active === false && filing.body.stepsUpTo === 'ZZ Supervisor',
      JSON.stringify(filing.body),
    );
    const supRole = await makeRole('zzhr_sup', `${TAG} Superior`, ['ghr.leave.view_own', 'ghr.attendance_corrections.view_own']);
    await prisma.userRole.create({ data: { userId: supervisor.id, roleId: supRole.id } });
    const supT = signToken(supervisor.id, supervisor.email);
    const orphanLeave = await prisma.leaveRequest.create({
      data: { number: await nextNumber('leave_request'), employeeId: orphanEmp.id, leaveTypeId: leaveType.id, startDate: day('2026-11-02'), endDate: day('2026-11-02'), days: D(1), reason: `${TAG} orphan day`, status: 'DRAFT' },
    });
    const sent = await api(orphanT, 'POST', `/leave/${orphanLeave.id}/submit`);
    check('the orphan’s leave goes out', sent.status === 200, JSON.stringify(sent.body));
    const supList = await api(supT, 'GET', '/leave?waiting=me');
    const supRows = (supList.body.rows ?? []) as { id: string }[];
    check('the superior’s Leave list shows what waits on them under View Own', supList.status === 200 && supRows.some((r) => r.id === orphanLeave.id), JSON.stringify(supList.body).slice(0, 200));
    const reports = await api(supT, 'GET', '/leave?reports=true');
    check('…and their direct reports’ requests', ((reports.body.rows ?? []) as { id: string }[]).some((r) => r.id === first.request.id));
    check('the superior opens the request with View Own alone', (await api(supT, 'GET', `/leave/${orphanLeave.id}`)).status === 200);

    // Attendance correction: asked by the person, decided by the supervisor then HR, applied on approval.
    const corrAdmin = await makeUser('ZZ Corr Admin', 'corradmin@verifyhr.local', [
      (await makeRole('zzhr_corr', `${TAG} Corrections`, ['ghr.attendance_corrections.view_all', 'ghr.attendance_corrections.edit_all', 'ghr.attendance_corrections.create'])).id,
    ]);
    const corrEmp = await prisma.employee.create({ data: { employeeNo: `${TAG}-ATC`, firstName: `${TAG} Cora`, lastName: 'Correct', userId: (await makeUser('ZZ Cora', 'cora@verifyhr.local', [workerRole.id], supervisor.id)).id } });
    const coraT = signToken(corrEmp.userId!, 'cora@verifyhr.local');
    const raised = await api(coraT, 'POST', '/attendance-corrections', { date: '2026-09-18', timeIn: '08:00', timeOut: '17:00', reason: `${TAG} the clock refused me` });
    check('an employee asks for a day’s punch to be corrected', raised.status === 201 && /^GT-ATC-/.test(String(raised.body.number)), JSON.stringify(raised.body).slice(0, 200));
    const corrId = String(raised.body.id);
    type WorkRows = { myDrafts?: { id: string }[]; assignedToMe?: { id: string; subtitle?: string }[] };
    const draftWork = (await api(coraT, 'GET', '/my-work')).body as WorkRows;
    check('My Work lists the unsent correction under My drafts', !!draftWork.myDrafts?.some((r) => r.id === corrId) && !draftWork.assignedToMe?.some((r) => r.id === corrId));
    check('a second request on the same day is refused while one is open', (await api(coraT, 'POST', '/attendance-corrections', { date: '2026-09-18', timeOut: '18:00', reason: `${TAG} twice` })).status === 400);
    check('a day still to come is refused', (await api(coraT, 'POST', '/attendance-corrections', { date: '2099-01-01', timeIn: '08:00', reason: `${TAG} future` })).status === 400);
    const corrRoute = await api(coraT, 'GET', `/attendance-corrections/route?requestId=${corrId}`);
    check('the form says it goes to the supervisor, then HR', (corrRoute.body.route as { steps: { approvers: { id: string }[] }[] })?.steps.length === 2 && (corrRoute.body.route as { steps: { approvers: { id: string }[] }[] }).steps[0].approvers[0]?.id === supervisor.id);
    const sentCorr = await api(coraT, 'POST', `/attendance-corrections/${corrId}/submit`);
    check('submitted in the employee’s name', sentCorr.status === 200 && sentCorr.body.status === 'PENDING_APPROVAL', JSON.stringify(sentCorr.body).slice(0, 200));
    check('it sits in the supervisor’s queue', (await pendingFor(supervisor.id)).some((r) => r.documentId === corrId));
    const sentWork = (await api(coraT, 'GET', '/my-work')).body as WorkRows;
    check(
      'My Work shows the employee it is waiting on the supervisor’s step',
      !!sentWork.assignedToMe?.some((r) => r.id === corrId && /waiting on/i.test(r.subtitle ?? '')) && !sentWork.myDrafts?.some((r) => r.id === corrId),
      JSON.stringify(sentWork.assignedToMe?.find((r) => r.id === corrId) ?? null),
    );
    check('the supervisor opens it with no right to the register', (await api(supT, 'GET', `/attendance-corrections/${corrId}`)).status === 200);
    check('a colleague is kept out', (await api(orphanT, 'GET', `/attendance-corrections/${corrId}`)).status === 404);
    const corrApproval = await prisma.approvalRequest.findFirst({ where: { documentType: 'attendance_correction', documentId: corrId, status: 'PENDING' } });
    await act({ requestId: corrApproval!.id, userId: supervisor.id, action: 'APPROVED' });
    check('the supervisor’s approval alone writes nothing', (await prisma.attendance.findFirst({ where: { employeeId: corrEmp.id } })) === null);
    await act({ requestId: corrApproval!.id, userId: hrOfficer.id, action: 'APPROVED' });
    const dayRow = await prisma.attendance.findUnique({ where: { employeeId_date: { employeeId: corrEmp.id, date: new Date('2026-09-18T00:00:00Z') } } });
    const applied = await prisma.attendanceCorrection.findUnique({ where: { id: corrId } });
    check(
      'HR’s approval writes the day — the times as asked, MANUAL, hours worked out, the request noted',
      applied?.status === 'APPROVED' && !!dayRow && dayRow.timeIn?.getTime() === atc('2026-09-18', '08:00').getTime() && dayRow.timeOut?.getTime() === atc('2026-09-18', '17:00').getTime() && dayRow.timeInMethod === 'MANUAL' && dayRow.workedMinutes > 0 && (dayRow.notes ?? '').includes(applied.number),
      JSON.stringify({ status: applied?.status, dayRow }),
    );
    check('the correction keeps which row it wrote', applied?.attendanceId === dayRow?.id && applied?.before === null);
    check('a colleague may not pull it back; the register’s Edit All may', !(await mayReopen('attendance_correction', corrId, (await resolveUser(orphan.id))!)) && (await mayReopen('attendance_correction', corrId, (await resolveUser(corrAdmin.id))!)));
    await reopenApproved('attendance_correction', corrId, (await resolveUser(corrAdmin.id))!, `${TAG} wrong day`);
    const reopened = await prisma.attendanceCorrection.findUnique({ where: { id: corrId } });
    check('pulled back, the day it made is gone and the request is a draft', reopened?.status === 'DRAFT' && reopened.attendanceId === null && (await prisma.attendance.findUnique({ where: { employeeId_date: { employeeId: corrEmp.id, date: new Date('2026-09-18T00:00:00Z') } } })) === null);
    const adminList = await api(signToken(corrAdmin.id, corrAdmin.email), 'GET', '/attendance-corrections');
    check('HR lists every correction', ((adminList.body.rows ?? []) as { id: string }[]).some((r) => r.id === corrId));
    check('the list prints', (await fetch(`${BASE}/attendance-corrections/pdf`, { headers: { Authorization: `Bearer ${signToken(corrAdmin.id, corrAdmin.email)}` } })).status === 200);

    // Time Appeals by who files them (2026-12-03): crew, engineers, team heads, BOSS staff.
    check(
      'the groups: heads before engineers before crew, BOSS for any other chart role, none with no role',
      timeAppealGroup(['project_engineer', 'team_leader']) === 'heads' &&
        timeAppealGroup(['industry_specialist']) === 'engineers' &&
        timeAppealGroup(['project_support', 'project_engineer']) === 'engineers' &&
        timeAppealGroup(['service_technician']) === 'crew' &&
        timeAppealGroup(['accounting_clerk']) === 'boss' &&
        timeAppealGroup([]) === null,
    );
    const appealTeam = await prisma.industry.create({ data: { code: `${TAG}TA`, name: `${TAG} Appeal Team` } });
    const person = async (name: string, key: string, roleKeys: string[], supervisorId?: string, team = true) => {
      const u = await makeUser(`ZZ ${name}`, `${key}@verifyhr.local`, [...(await rolesLike('zzhr_', roleKeys)).map((r) => r.id), workerRole.id], supervisorId);
      await prisma.employee.create({ data: { employeeNo: `${TAG}-TA-${key}`, firstName: `${TAG} ${name}`, lastName: 'Appeal', userId: u.id, industryId: team ? appealTeam.id : null } });
      return u;
    };
    const taLeader = await person('TA Leader', 'taleader', ['team_leader']);
    const taEngineer = await person('TA Engineer', 'taengineer', ['project_engineer'], taLeader.id);
    const taLead = await person('TA Lead', 'talead', ['project_lead'], taEngineer.id);
    const taWelder = await person('TA Welder', 'tawelder', ['project_support'], taLead.id);
    const taHelper = await person('TA Helper', 'tahelper', ['project_support'], taLeader.id);
    const taHrManager = await person('TA HR Manager', 'tahrmgr', ['hr_manager'], undefined, false);
    const taBossManager = await person('TA Accounting Manager', 'taboss', ['accounting'], undefined, false);
    const taClerk = await person('TA Accounting Clerk', 'taclerk', ['accounting_clerk'], taBossManager.id, false);
    const taHrOfficer = await person('TA HR Officer', 'tahrofficer', ['hr'], taHrManager.id, false);
    const appealRoute = async (userId: string) =>
      (await routeBrief('attendance_correction', null, userId, (await timeAppealRoute(userId)).optionId, { documentType: 'attendance_correction' }))!;
    const ids = (r: Awaited<ReturnType<typeof appealRoute>>) => r.steps.map((st) => st.approvers.map((a) => a.id));
    const welderRoute = await appealRoute(taWelder.id);
    check(
      'a welder’s appeal: the Project Engineer up their line (past the Project Lead), the Team Leader, the HR Officer',
      /field crew/.test(welderRoute.name) && ids(welderRoute)[0].join() === taEngineer.id && ids(welderRoute)[1].join() === taLeader.id && ids(welderRoute)[2].includes(taHrOfficer.id),
      JSON.stringify(welderRoute),
    );
    const helperRoute = await appealRoute(taHelper.id);
    check('crew with no Project Engineer up the line go to the Project Engineers on their team', ids(helperRoute)[0].join() === taEngineer.id, JSON.stringify(helperRoute.steps[0]));
    const leadRoute = await appealRoute(taLead.id);
    check('a Project Lead takes the field crew route', /field crew/.test(leadRoute.name) && ids(leadRoute)[0].join() === taEngineer.id, leadRoute.name);
    const engRoute = await appealRoute(taEngineer.id);
    check('a Project Engineer’s: the Team Leader, then the HR Officer', /engineers/.test(engRoute.name) && engRoute.steps.length === 2 && ids(engRoute)[0].join() === taLeader.id && ids(engRoute)[1].includes(taHrOfficer.id), JSON.stringify(engRoute));
    const leaderRoute = await appealRoute(taLeader.id);
    check('a Team Leader’s: the HR Officer alone', /team heads/.test(leaderRoute.name) && leaderRoute.steps.length === 1 && ids(leaderRoute)[0].includes(taHrOfficer.id), JSON.stringify(leaderRoute));
    const clerkRoute = await appealRoute(taClerk.id);
    check(
      'BOSS staff: their manager, the HR Officer, the HR Manager',
      /BOSS/.test(clerkRoute.name) && clerkRoute.steps.length === 3 && ids(clerkRoute)[0].join() === taBossManager.id && ids(clerkRoute)[1].includes(taHrOfficer.id) && ids(clerkRoute)[2].includes(taHrManager.id),
      JSON.stringify(clerkRoute),
    );
    const ownRoute = await appealRoute(taHrOfficer.id);
    check(
      'the HR Officer’s own appeal never comes back to her: her HR Officer step goes to the HR Manager she reports to, nothing signed at submit',
      ids(ownRoute).every((st) => !st.includes(taHrOfficer.id)) && ids(ownRoute)[1].join() === taHrManager.id && ownRoute.steps.every((st) => !st.held),
      JSON.stringify(ownRoute),
    );
    check('a person with no chart role keeps the standard route', (await timeAppealRoute(corrEmp.userId!)).optionId === null);
    // The welder's appeal, end to end: three signatures write the day.
    const welderT = signToken(taWelder.id, taWelder.email);
    const wRaised = await api(welderT, 'POST', '/attendance-corrections', { date: '2026-09-21', timeIn: '08:00', timeOut: '17:00', reason: `${TAG} welder forgot to clock` });
    const wId = String(wRaised.body.id);
    const wSent = await api(welderT, 'POST', `/attendance-corrections/${wId}/submit`);
    check('the welder’s appeal goes out on the field crew route', wSent.status === 200 && (await pendingFor(taEngineer.id)).some((r) => r.documentId === wId), JSON.stringify(wSent.body).slice(0, 200));
    const wReq = await prisma.approvalRequest.findFirst({ where: { documentType: 'attendance_correction', documentId: wId, status: 'PENDING' } });
    await act({ requestId: wReq!.id, userId: taEngineer.id, action: 'APPROVED' });
    check('…then waits on the Team Leader', (await pendingFor(taLeader.id)).some((r) => r.documentId === wId));
    await act({ requestId: wReq!.id, userId: taLeader.id, action: 'APPROVED' });
    await act({ requestId: wReq!.id, userId: taHrOfficer.id, action: 'APPROVED' });
    check('the HR Officer’s approval writes the day', (await prisma.attendanceCorrection.findUnique({ where: { id: wId } }))?.status === 'APPROVED');
    // The HR Officer's own: the HR Manager approves once and signs both of her steps.
    const hrT = signToken(taHrOfficer.id, taHrOfficer.email);
    const hRaised = await api(hrT, 'POST', '/attendance-corrections', { date: '2026-09-22', timeIn: '08:00', reason: `${TAG} HR's own appeal` });
    const hId = String(hRaised.body.id);
    await api(hrT, 'POST', `/attendance-corrections/${hId}/submit`);
    const hReq = await prisma.approvalRequest.findFirst({ where: { documentType: 'attendance_correction', documentId: hId, status: 'PENDING' } });
    check('the HR Officer’s own appeal waits on the HR Manager first', !!hReq && (await pendingFor(taHrManager.id)).some((r) => r.documentId === hId) && !(await pendingFor(taHrOfficer.id)).some((r) => r.documentId === hId));
    if (hReq) await act({ requestId: hReq.id, userId: taHrManager.id, action: 'APPROVED' });
    check('one Approve from the HR Manager signs all three steps', (await prisma.attendanceCorrection.findUnique({ where: { id: hId } }))?.status === 'APPROVED');
  } else {
    check('API is reachable for the superior’s door checks', false, `nothing answered at ${BASE}`);
  }

  // Evaluation runs (2026-11-13): HR picks the people, evaluators rate them, a report when all have answered.
  if (await apiReachable()) {
    const evHr = await makeUser('ZZ Eval HR', 'evalhr@verifyhr.local', [(await makeRole('zzhr_evrun', `${TAG} Eval runs`, ['ghr.evaluation_runs.view_all', 'ghr.evaluation_runs.create', 'ghr.evaluation_runs.edit_all'])).id]);
    const evA = await makeUser('ZZ Evaluator A', 'evala@verifyhr.local', []);
    const evB = await makeUser('ZZ Evaluator B', 'evalb@verifyhr.local', []);
    const evStranger = await makeUser('ZZ Eval Stranger', 'evalx@verifyhr.local', []);
    const traineeLogin = await makeUser('ZZ Trainee Tess', 'evaltess@verifyhr.local', []);
    const tess = await prisma.employee.create({ data: { employeeNo: `${TAG}-EV1`, firstName: `${TAG} Tess`, lastName: 'Trainee', employmentType: 'TRAINEE', userId: traineeLogin.id } });
    const tom = await prisma.employee.create({ data: { employeeNo: `${TAG}-EV2`, firstName: `${TAG} Tom`, lastName: 'Trainee', employmentType: 'TRAINEE' } });
    const hrT = signToken(evHr.id, evHr.email);
    const aT = signToken(evA.id, evA.email);
    const bT = signToken(evB.id, evB.email);
    const xT = signToken(evStranger.id, evStranger.email);
    const tessT = signToken(traineeLogin.id, traineeLogin.email);
    const made = await api(hrT, 'POST', '/evaluation-runs', { title: `${TAG} trainee batch` });
    check('HR starts an evaluation run, numbered', made.status === 201 && /^GT-EVR-/.test(String(made.body.number)), JSON.stringify(made.body).slice(0, 200));
    const runId = String(made.body.id);
    check('a run cannot be opened with nobody on it', (await api(hrT, 'POST', `/evaluation-runs/${runId}/open`)).status === 400);
    check(
      'nobody evaluates themselves',
      (await api(hrT, 'PUT', `/evaluation-runs/${runId}`, { title: `${TAG} trainee batch`, questions: [{ kind: 'RATING', prompt: 'Safety', weight: 1 }], targets: [{ employeeId: tess.id, evaluators: [{ userId: traineeLogin.id, role: 'Peer' }] }] })).status === 400,
    );
    const saved = await api(hrT, 'PUT', `/evaluation-runs/${runId}`, {
      title: `${TAG} trainee batch`,
      dueOn: '2026-12-31',
      questions: [
        { kind: 'RATING', prompt: 'Follows safety procedures', weight: 2 },
        { kind: 'RATING', prompt: 'Technical skill', weight: 1 },
        { kind: 'COMMENT', prompt: 'What should they improve?', weight: 1 },
      ],
      targets: [
        { employeeId: tess.id, evaluators: [{ userId: evA.id, role: 'Superior' }, { userId: evB.id, role: 'Trainer' }] },
        { employeeId: tom.id, evaluators: [{ userId: evA.id, role: 'Superior' }] },
      ],
    });
    check('HR saves the questions, the people and their evaluators', saved.status === 200, JSON.stringify(saved.body).slice(0, 200));
    check('an evaluator cannot read the run itself', (await api(aT, 'GET', `/evaluation-runs/${runId}`)).status === 403);
    const opened = await api(hrT, 'POST', `/evaluation-runs/${runId}/open`);
    check('opened, it tells each evaluator', opened.status === 200 && (await prisma.notification.count({ where: { userId: evA.id, link: { startsWith: '/g-hr/evaluation-runs/answer/' } } })) === 2, JSON.stringify(opened.body).slice(0, 200));
    check('an open run’s questions are fixed', (await api(hrT, 'PUT', `/evaluation-runs/${runId}`, { title: 'changed' })).status === 400);
    type Mine = { toAnswer: { id: string; person: string }[] };
    const mineA = (await api(aT, 'GET', '/evaluation-runs/mine')).body as Mine;
    check('the evaluator lists the two people to evaluate', mineA.toAnswer?.length === 2, JSON.stringify(mineA).slice(0, 200));
    const work = (await api(aT, 'GET', '/my-work')).body as { assignedToMe?: { kind: string }[] };
    check('My Work carries them', (work.assignedToMe ?? []).filter((r) => r.kind === 'evaluation_run').length === 2, JSON.stringify(work).slice(0, 300));
    const asg = await prisma.evaluationRunAssignment.findMany({ where: { target: { runId } }, include: { target: true } });
    const aTess = asg.find((x) => x.evaluatorId === evA.id && x.target.employeeId === tess.id)!;
    const bTess = asg.find((x) => x.evaluatorId === evB.id)!;
    const aTom = asg.find((x) => x.evaluatorId === evA.id && x.target.employeeId === tom.id)!;
    check(
      'another person cannot open an evaluator’s answers',
      (await api(xT, 'GET', `/evaluation-runs/assignments/${aTess.id}`)).status === 404 && (await api(bT, 'GET', `/evaluation-runs/assignments/${aTess.id}`)).status === 404,
    );
    const paper = (await api(aT, 'GET', `/evaluation-runs/assignments/${aTess.id}`)).body as { questions: { id: string; kind: string }[] };
    const [qSafety, qSkill, qComment] = paper.questions;
    check(
      'a save may leave ratings blank; a submit may not',
      (await api(aT, 'PUT', `/evaluation-runs/assignments/${aTess.id}`, { answers: [{ questionId: qSafety.id, rating: 5 }] })).status === 200 &&
        (await api(aT, 'PUT', `/evaluation-runs/assignments/${aTess.id}`, { answers: [], submit: true })).status === 400,
    );
    const subA = await api(aT, 'PUT', `/evaluation-runs/assignments/${aTess.id}`, {
      answers: [
        { questionId: qSafety.id, rating: 5 },
        { questionId: qSkill.id, rating: 2 },
        { questionId: qComment.id, comment: `${TAG} more practice on wiring` },
      ],
      submit: true,
    });
    check('the evaluator submits', subA.status === 200, JSON.stringify(subA.body));
    check('a second submit is refused', (await api(aT, 'PUT', `/evaluation-runs/assignments/${aTess.id}`, { answers: [], submit: true })).status === 409);
    await api(bT, 'PUT', `/evaluation-runs/assignments/${bTess.id}`, { answers: [{ questionId: qSafety.id, rating: 3 }, { questionId: qSkill.id, rating: 4 }], submit: true });
    type Rep = { ranked: { name: string; overall: number | null; perQuestion: { average: number | null }[]; pending?: string[] }[]; progress: { answered: number; asked: number } };
    const rep = (await api(hrT, 'GET', `/evaluation-runs/${runId}/report`)).body as Rep;
    const tessRow = rep.ranked?.find((p) => p.name.includes('Tess'));
    // Safety (5+3)/2 = 4 at weight 2, skill (2+4)/2 = 3 at weight 1 → (8+3)/3 = 3.67.
    check('the report averages each question and weighs the overall', tessRow?.overall === 3.67 && tessRow.perQuestion[0].average === 4 && tessRow.perQuestion[1].average === 3, JSON.stringify(tessRow));
    check('the report says who is still to answer', rep.progress?.answered === 2 && rep.progress.asked === 3 && !!rep.ranked.find((p) => p.name.includes('Tom'))?.pending?.length, JSON.stringify(rep).slice(0, 400));
    check(
      'the report exports and prints',
      (await fetch(`${BASE}/evaluation-runs/${runId}/report.csv`, { headers: { Authorization: `Bearer ${hrT}` } })).status === 200 &&
        (await fetch(`${BASE}/evaluation-runs/${runId}/report.pdf`, { headers: { Authorization: `Bearer ${hrT}` } })).status === 200,
    );
    const trail = await prisma.auditLog.findMany({ where: { entityType: 'evaluation_run', entityId: runId } });
    check('the trail says it was answered, never the ratings', trail.length > 0 && !trail.some((r) => /rating/i.test(r.summary) || JSON.stringify(r.after ?? null).includes('rating')));
    check('the person evaluated sees nothing before release', (await api(tessT, 'GET', `/evaluation-runs/${runId}/my-result`)).status === 404);
    check('results are released only once it is closed', (await api(hrT, 'POST', `/evaluation-runs/${runId}/release`)).status === 409);
    await api(hrT, 'POST', `/evaluation-runs/${runId}/close`);
    check('closed, an unanswered evaluator can no longer answer', (await api(aT, 'PUT', `/evaluation-runs/assignments/${aTom.id}`, { answers: [{ questionId: qSafety.id, rating: 4 }] })).status === 400);
    check('HR releases the results', (await api(hrT, 'POST', `/evaluation-runs/${runId}/release`)).status === 200);
    const result = await api(tessT, 'GET', `/evaluation-runs/${runId}/my-result`);
    check(
      'the person reads their own result, with no evaluator’s name on it',
      result.status === 200 && (result.body.person as { overall: number })?.overall === 3.67 && !JSON.stringify(result.body).includes('ZZ Evaluator'),
      JSON.stringify(result.body).slice(0, 300),
    );
    check('a colleague reads no one else’s result', (await api(xT, 'GET', `/evaluation-runs/${runId}/my-result`)).status === 404);
    check('an opened run is not deleted', (await api(hrT, 'DELETE', `/evaluation-runs/${runId}`)).status === 400);
  } else {
    check('API is reachable for the evaluation run checks', false, `nothing answered at ${BASE}`);
  }

  // ══ Payroll — push 1: the rules (2026-12-03) ═══════════════════════════
  console.log('\nPayroll — the rules');
  {
    const d = PAYROLL_DEFAULTS;
    // HR's own Excel: Emil Martinez, 22,000 a month, a Sunday of 12 hours.
    const daily = dailyRateOf('MONTHLY', null, 22000, d)!;
    const hourly = hourlyRateOf(daily, 8);
    check('a monthly salary ÷ 26 is the daily rate', cents(daily) === 846.15, String(daily));
    check('the sheet’s Sunday: 22,000 ÷ 26 ÷ 8 × 12 hours × 1.3 = 1,650.00', cents(hourly * 12 * d.premiums.restDay) === 1650, String(hourly * 12 * 1.3));
    check('a weekday’s 2 hours of overtime at 125% = 264.42', cents(hourly * 2 * d.premiums.overtime) === 264.42);
    check('a special day worked adds 30% of the day = 253.85', cents(daily * (d.premiums.specialDay - 1)) === 253.85);
    check('a daily rate wins for a daily-paid person', dailyRateOf('DAILY', 700, 22000, d) === 700 && dailyRateOf(null, null, null, d) === null);
    const s22 = sssShare(22000, d.sss);
    check('SSS on 22,000: credit 22,000, employee 1,100, employer 2,200 + 30 EC', s22.msc === 22000 && s22.employee === 1100 && s22.employer === 2230, JSON.stringify(s22));
    check('SSS rounds to the nearest 500: 5,249.99 is 5,000, 5,250 is 5,500', sssShare(5249.99, d.sss).msc === 5000 && sssShare(5250, d.sss).msc === 5500);
    check('SSS stops at the ceiling and the floor', sssShare(80000, d.sss).employee === 1750 && sssShare(1000, d.sss).msc === 5000 && sssShare(1000, d.sss).ec === 10);
    const ph22 = philhealthShare(22000, d.philhealth);
    check('PhilHealth on 22,000: 1,100 premium split 550 / 550', ph22.employee === 550 && ph22.employer === 550);
    check('PhilHealth on 8,000 is taken on the 10,000 floor', philhealthShare(8000, d.philhealth).employee === 250);
    check('Pag-IBIG on 22,000 stops at the 10,000 fund salary: 200 / 200', JSON.stringify(pagibigShare(22000, d.pagibig)) === JSON.stringify({ employee: 200, employer: 200 }));
    check('Pag-IBIG at 1,500 or less is 1% for the employee', pagibigShare(1500, d.pagibig).employee === 15 && pagibigShare(1500, d.pagibig).employer === 30);
    check('no tax up to 10,417 a cutoff', withholdingTax(10417, d.tax.semiMonthly) === 0);
    check('tax on 20,000 a cutoff: 937.50 + 20% of 3,333 = 1,604.10', withholdingTax(20000, d.tax.semiMonthly) === 1604.1);
    const merged = mergePayrollSettings({ premiums: { overtime: 1.5 }, tax: { monthly: [] } });
    check('a stored setting is laid over the defaults key by key', merged.premiums.overtime === 1.5 && merged.premiums.restDay === 1.3 && merged.tax.monthly.length === d.tax.monthly.length);
    check('a tax table that does not start at 0 is refused in words', /must start at 0/.test(payrollSettingsProblem({ ...d, tax: { ...d.tax, semiMonthly: [{ over: 5, base: 0, rate: 0 }] } }) ?? ''));
    check('the defaults are a sound set', payrollSettingsProblem(d) === null);
    check('Payroll is the HR Officer’s and the HR Manager’s', PAYROLL_ROLES.includes('hr') && PAYROLL_ROLES.includes('hr_manager'));

    if (await apiReachable()) {
      const stored = await prisma.setting.findUnique({ where: { key: PAYROLL_SETTINGS_KEY } });
      try {
        const payRole = await makeRole('zzhr_payroll', `${TAG} Payroll`, [
          'ghr.payroll_settings.view_all',
          'ghr.payroll_settings.edit_all',
          'ghr.employees.view_all',
          'ghr.employees.edit_all',
          'ghr.employee_rates.view_all',
          'ghr.employee_rates.edit_all',
        ]);
        const hrOnlyRole = await makeRole('zzhr_payroll_no', `${TAG} HR, no payroll`, ['ghr.settings.view_all', 'ghr.employees.view_all']);
        const payUser = await makeUser('ZZ Payroll HR', 'payroll@verifyhr.local', [payRole.id]);
        const plainUser = await makeUser('ZZ Not Payroll', 'notpayroll@verifyhr.local', [hrOnlyRole.id]);
        const payT = signToken(payUser.id, payUser.email);
        const plainT = signToken(plainUser.id, plainUser.email);
        check('Payroll Settings open to its own right', (await api(payT, 'GET', '/payroll/settings')).status === 200);
        check('HR Settings’ right alone does not open Payroll Settings', (await api(plainT, 'GET', '/payroll/settings')).status === 403);
        const bad = await api(payT, 'PUT', '/payroll/settings', { tax: { semiMonthly: [{ over: 100, base: 0, rate: 0.1 }] } });
        check('a tax table not starting at 0 is refused', bad.status === 400 && /start at 0/.test(String(bad.body.error ?? bad.body.message ?? JSON.stringify(bad.body))), JSON.stringify(bad.body));
        const saved = await api(payT, 'PUT', '/payroll/settings', { premiums: { overtime: 1.3 } });
        const got = (saved.body.settings ?? {}) as { premiums?: { overtime: number; restDay: number } };
        check('a premium saved keeps the rest', saved.status === 200 && got.premiums?.overtime === 1.3 && got.premiums.restDay === 1.3, JSON.stringify(saved.body).slice(0, 200));
        const trail = await prisma.auditLog.findFirst({ where: { entityType: 'setting', entityId: PAYROLL_SETTINGS_KEY }, orderBy: { at: 'desc' } });
        check('the change is on the trail', !!trail && trail.summary === 'Payroll settings changed');
        const reset = await api(payT, 'PUT', '/payroll/settings', { reset: true });
        check('the defaults come back', ((reset.body.settings ?? {}) as { premiums?: { overtime: number } }).premiums?.overtime === 1.25);

        // The employee's pay basis, monthly salary and allowances.
        const emp = await prisma.employee.create({ data: { employeeNo: `${TAG}-PAY1`, firstName: `${TAG} Pay`, lastName: 'Person' } });
        const patched = await api(payT, 'PATCH', `/employees/${emp.id}`, {
          payBasis: 'MONTHLY',
          monthlyRate: 22000,
          allowances: [
            { name: 'Transportation', amount: 1000, taxable: false },
            { name: 'Rice', amount: 500.5, taxable: true },
          ],
        });
        check('HR sets the pay basis, monthly salary and allowances', patched.status === 200, JSON.stringify(patched.body).slice(0, 200));
        const full = (await api(payT, 'GET', `/employees/${emp.id}`)).body as {
          payBasis?: string;
          monthlyRate?: number;
          allowances?: { name: string; amount: number; taxable: boolean }[];
        };
        check(
          'the record reads them back, the allowances in order',
          full.payBasis === 'MONTHLY' && full.monthlyRate === 22000 && full.allowances?.length === 2 && full.allowances[1].amount === 500.5 && full.allowances[1].taxable === true,
          JSON.stringify(full).slice(0, 300),
        );
        const unseen = (await api(plainT, 'GET', `/employees/${emp.id}`)).body as Record<string, unknown>;
        check('someone without the pay rights reads none of it', !('monthlyRate' in unseen) && !('allowances' in unseen) && !('payBasis' in unseen), JSON.stringify(unseen).slice(0, 200));
        await api(payT, 'PATCH', `/employees/${emp.id}`, { notes: 'unrelated' });
        check('a save that sends no allowances keeps them', (await prisma.employeeAllowance.count({ where: { employeeId: emp.id } })) === 2);
        const empTrail = await prisma.auditLog.findMany({ where: { entityType: 'employee', entityId: emp.id } });
        check('the trail says the allowances changed, never what they pay', empTrail.some((r) => JSON.stringify(r.after ?? null).includes('allowancesChanged')) && !empTrail.some((r) => JSON.stringify(r.after ?? null).includes('500.5') || JSON.stringify(r.after ?? null).includes('22000')));
      } finally {
        if (stored) await prisma.setting.update({ where: { key: PAYROLL_SETTINGS_KEY }, data: { value: stored.value as object } });
        else await prisma.setting.deleteMany({ where: { key: PAYROLL_SETTINGS_KEY } });
        await prisma.auditLog.deleteMany({ where: { entityType: 'setting', entityId: PAYROLL_SETTINGS_KEY, actorName: 'ZZ Payroll HR' } });
      }
    } else {
      check('API is reachable for the payroll checks', false, `nothing answered at ${BASE}`);
    }
  }

  // ══ Payroll — push 2: the run, the checking, the payslip (2026-12-03) ═════
  console.log('\nPayroll — the run and the payslip');
  {
    const d = PAYROLL_DEFAULTS;
    const day = (date: string, kind: PayDay['kind'], o: Partial<PayDay> = {}): PayDay => ({
      date,
      kind,
      employed: true,
      past: true,
      workedMinutes: 0,
      lateMinutes: 0,
      undertimeMinutes: 0,
      nightMinutes: 0,
      leave: null,
      overtimeHours: 0,
      ...o,
    });
    // A monthly-paid person's first cutoff: 22,000 a month.
    const a = computePayslip({
      basis: 'MONTHLY',
      dailyRate: null,
      monthlyRate: 22000,
      allowances: [{ name: 'Rice', amount: 1000, taxable: false }],
      hoursPerDay: 8,
      settings: d,
      part: 'FIRST',
      firstHalfBasic: null,
      days: [
        day('2026-11-02', 'WORKDAY', { workedMinutes: 480, lateMinutes: 15 }),
        day('2026-11-03', 'WORKDAY', { workedMinutes: 480 }),
        day('2026-11-04', 'WORKDAY'),
        day('2026-11-05', 'WORKDAY', { leave: 'PAID' }),
        day('2026-11-08', 'REST', { workedMinutes: 720, overtimeHours: 4 }),
        day('2026-11-09', 'SPECIAL', { workedMinutes: 480 }),
        day('2026-11-10', 'WORKDAY', { past: false }),
      ],
    })!;
    const line = (code: string) => a.lines.find((l) => l.code === code)?.amount;
    check('a monthly salary pays half the month a cutoff', line('BASIC') === 11000);
    check('a workday with no work and no leave is an absence at the daily rate; a day to come is not', line('ABSENCES') === -846.15 && a.absentDays === 1);
    check('a paid leave day costs a monthly-paid person nothing', a.paidLeaveDays === 1 && line('PAID_LEAVE') === undefined);
    check('a Sunday worked: 8 hours × the hourly × 130% = 1,100.00 — the 4 hours past the day only as filed overtime', line('PREMIUM_REST') === 1100);
    check('filed overtime on a rest day: 4 hours × 130% × 130% = 715.00', line('OT_1690') === 715);
    check('a special day worked adds its 30% on a monthly-paid person', line('PREMIUM_SPECIAL') === 253.85);
    check('15 minutes late come off at the hourly rate', line('LATE') === -26.44);
    check('a de minimis allowance is paid and not taxed', line('ALLOW_1') === 1000 && a.taxableIncome === 12196.26);
    check('no contributions on the first cutoff (the month’s are taken on the second)', a.contributions === 0 && a.employerShare === 0);
    check('withholding on the cutoff’s table: 15% over 10,417 = 266.89', a.withholdingTax === 266.89);
    check('net pay is gross less deductions', a.grossPay === 13196.26 && a.netPay === 12929.37);
    // A daily-paid person's second cutoff, the first already run.
    const b = computePayslip({
      basis: 'DAILY',
      dailyRate: 700,
      monthlyRate: null,
      allowances: [],
      hoursPerDay: 8,
      settings: d,
      part: 'SECOND',
      firstHalfBasic: 7000,
      days: [...Array.from({ length: 10 }, (_, i) => day(`2026-11-${16 + i}`, 'WORKDAY', { workedMinutes: 480 })), day('2026-11-30', 'REGULAR')],
    })!;
    const bl = (code: string) => b.lines.find((l) => l.code === code)?.amount;
    check('a daily-paid person is paid the days worked', bl('BASIC') === 7000 && b.daysWorked === 10);
    check('a regular holiday not worked is still paid', bl('HOLIDAY_PAY') === 700 && b.holidayDays === 1);
    check('the second cutoff takes the month’s contributions on both halves’ pay (14,700): SSS 725, PhilHealth 367.50, Pag-IBIG 200', bl('SSS') === 725 && bl('PHILHEALTH') === 367.5 && bl('PAGIBIG') === 200);
    check('the employer’s share is listed, never deducted', b.employerShare === 2027.5 && b.deductions === 1292.5 && b.netPay === 6407.5);
    const split = computePayslip({ basis: 'MONTHLY', dailyRate: null, monthlyRate: 22000, allowances: [], hoursPerDay: 8, settings: { ...d, contributionsOn: 'SPLIT' }, part: 'FIRST', firstHalfBasic: null, days: [] })!;
    check('split, half the month’s SSS is taken each cutoff', split.lines.find((l) => l.code === 'SSS')?.amount === 550);
    check('no rate, no payslip', computePayslip({ basis: null, dailyRate: null, monthlyRate: null, allowances: [], hoursPerDay: 8, settings: d, part: 'FIRST', firstHalfBasic: null, days: [] }) === null);
    check(
      'a day kind reads its holiday and rest day',
      payDayKind(true, 'REGULAR') === 'REGULAR_REST' && payDayKind(false, 'SPECIAL') === 'SPECIAL' && payDayKind(true, null) === 'REST' && payDayKind(false, null) === 'WORKDAY',
    );
    // Night differential: 20:00 to 02:00 Manila holds four hours of the 22:00–06:00 window.
    check('night hours are counted across midnight', nightMinutesOf(new Date('2026-11-02T20:00:00+08:00'), new Date('2026-11-03T02:00:00+08:00'), '22:00', '06:00') === 240);
    check('a day shift has no night hours', nightMinutesOf(new Date('2026-11-02T08:00:00+08:00'), new Date('2026-11-02T17:00:00+08:00'), '22:00', '06:00') === 0);

    // ── Push 3 (2026-12-07): the work week, HR's overrides, the register ──
    check(
      'a Monday-to-Friday week makes Saturday a day off; a holiday on it is still a holiday; Sunday is the rest day either way',
      payDayKindOn('2026-11-21', null, 'MON_FRI') === 'DAY_OFF' &&
        payDayKindOn('2026-11-21', null, 'MON_SAT') === 'WORKDAY' &&
        payDayKindOn('2026-11-21', 'SPECIAL', 'MON_FRI') === 'SPECIAL' &&
        payDayKindOn('2026-11-22', null, 'MON_FRI') === 'REST',
    );
    const off = computePayslip({
      basis: 'DAILY',
      dailyRate: 755,
      monthlyRate: null,
      allowances: [],
      hoursPerDay: 8,
      settings: d,
      part: 'FIRST',
      firstHalfBasic: null,
      days: [
        day('2026-11-20', 'WORKDAY', { workedMinutes: 480 }),
        day('2026-11-21', 'DAY_OFF', { workedMinutes: 480, overtimeHours: 8 }),
        day('2026-11-28', 'DAY_OFF'),
      ],
    })!;
    check('a Saturday off worked pays its filed hours as overtime: 8 × 94.375 × 125% = 943.75', off.lines.find((l) => l.code === 'OT_DAY_OFF')?.amount === 943.75);
    check('a Saturday off is no day of basic pay and, unworked, no absence', off.daysWorked === 1 && off.absentDays === 0 && off.lines.find((l) => l.code === 'BASIC')?.amount === 755);
    const monthlyOff = computePayslip({ basis: 'MONTHLY', dailyRate: null, monthlyRate: 22000, allowances: [], hoursPerDay: 8, settings: d, part: 'FIRST', firstHalfBasic: null, days: [day('2026-11-28', 'DAY_OFF')] })!;
    check('a monthly-paid person’s Saturday off is not an absence', monthlyOff.absentDays === 0 && !monthlyOff.lines.some((l) => l.code === 'ABSENCES'));
    const paid = (lines: typeof a.lines): PaidLine[] => lines.map((l) => ({ ...l, computedAmount: l.amount, overridden: false, overrideReason: null }));
    const raised = settleLines(
      paid(a.lines).map((l) => (l.code === 'BASIC' ? { ...l, amount: 12000, overridden: true, overrideReason: 'Back pay' } : l)),
      d.tax.semiMonthly,
      {},
    );
    check('an earning HR changes moves the gross, and the tax is worked out again on what is paid: 15% over 10,417 of 13,196.26 = 416.89', raised.grossPay === 14196.26 && raised.withholdingTax === 416.89 && raised.netPay === 13779.37, JSON.stringify([raised.grossPay, raised.withholdingTax, raised.netPay]));
    const taxKept = settleLines(
      paid(a.lines).map((l) => (l.code === 'BASIC' ? { ...l, amount: 12000, overridden: true, overrideReason: 'Back pay' } : l.code === 'TAX' ? { ...l, amount: 300, overridden: true, overrideReason: 'BIR ruling' } : l)),
      d.tax.semiMonthly,
      {},
    );
    const kt = taxKept.lines.find((l) => l.code === 'TAX')!;
    check('a tax line HR overrode is kept, its rule figure refreshed beside it', kt.amount === 300 && kt.computedAmount === 416.89 && taxKept.withholdingTax === 300);
    const r = registerRow(b.lines);
    check('a register row adds a payslip up to its own gross, net and employer share', r.gross === b.grossPay && r.net === b.netPay && r.employer === b.employerShare && r.basic === 7700 && r.sss === 725);

    if (await apiReachable()) {
      const runRole = await makeRole('zzhr_payroll_runs', `${TAG} Payroll runs`, [
        'ghr.payroll_runs.view_all',
        'ghr.payroll_runs.create',
        'ghr.payroll_runs.edit_all',
        'ghr.payroll_runs.delete',
        'ghr.payroll_settings.view_all',
      ]);
      const outsiderRole = await makeRole('zzhr_payroll_runs_no', `${TAG} No payroll runs`, ['ghr.employees.view_all', 'ghr.employee_rates.view_all']);
      const preparer = await makeUser('ZZ Payroll Preparer', 'payrollrun@verifyhr.local', [runRole.id]);
      const outsider = await makeUser('ZZ Payroll Outsider', 'payrollno@verifyhr.local', [outsiderRole.id]);
      const pT = signToken(preparer.id, preparer.email);
      const oT = signToken(outsider.id, outsider.email);
      // An old cutoff nobody runs payroll for: 16–31 March 2020.
      const CUT = '2020-03-B';
      const stale = await prisma.payrollRun.findFirst({ where: { cutoffKey: CUT, status: { not: 'CANCELLED' } } });
      if (stale) await prisma.payrollRun.delete({ where: { id: stale.id } });
      const daily = await prisma.employee.create({
        data: { employeeNo: `${TAG}-PAY2`, firstName: `${TAG} Daily`, lastName: 'Paid', dateHired: new Date('2020-01-06T00:00:00Z'), payBasis: 'DAILY', dailyRate: 800, workWeek: 'MON_FRI' },
      });
      const norate = await prisma.employee.create({ data: { employeeNo: `${TAG}-PAY3`, firstName: `${TAG} No`, lastName: 'Rate', dateHired: new Date('2020-01-06T00:00:00Z') } });
      const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);
      // Mon 16 and Tue 17 March worked; Wed 18 worked 15 hours with nothing filed; Thu 19 open; Sun 22 worked.
      await prisma.attendance.createMany({
        data: [
          { employeeId: daily.id, date: new Date('2020-03-16T00:00:00Z'), timeIn: at('2020-03-16', '08:00'), timeOut: at('2020-03-16', '17:00'), workedMinutes: 480 },
          { employeeId: daily.id, date: new Date('2020-03-17T00:00:00Z'), timeIn: at('2020-03-17', '08:00'), timeOut: at('2020-03-17', '17:00'), workedMinutes: 480 },
          { employeeId: daily.id, date: new Date('2020-03-18T00:00:00Z'), timeIn: at('2020-03-18', '06:00'), timeOut: at('2020-03-18', '21:00'), workedMinutes: 840 },
          { employeeId: daily.id, date: new Date('2020-03-19T00:00:00Z'), timeIn: at('2020-03-19', '08:00'), workedMinutes: 0 },
          { employeeId: daily.id, date: new Date('2020-03-22T00:00:00Z'), timeIn: at('2020-03-22', '08:00'), timeOut: at('2020-03-22', '17:00'), workedMinutes: 480 },
          // Sat 21 March, a day off on a Monday-to-Friday week, worked with nothing filed.
          { employeeId: daily.id, date: new Date('2020-03-21T00:00:00Z'), timeIn: at('2020-03-21', '08:00'), timeOut: at('2020-03-21', '13:00'), workedMinutes: 300 },
        ],
      });
      check('Payroll Runs are closed to someone without their right', (await api(oT, 'GET', '/payroll/runs')).status === 403);
      check('a cutoff that is not one is refused', (await api(pT, 'POST', '/payroll/runs', { cutoffKey: '2020-03' })).status === 400);
      const opened = await api(pT, 'POST', '/payroll/runs', { cutoffKey: CUT });
      check('HR opens a run for a cutoff', opened.status === 201 && /PAY/.test(String(opened.body.number)), JSON.stringify(opened.body));
      const runId = String(opened.body.id);
      check('a second run for the same cutoff is refused', (await api(pT, 'POST', '/payroll/runs', { cutoffKey: CUT })).status === 409);
      type RunBody = {
        people: { employeeId: string; payslipId: string; included: boolean; problems: { code: string; dates: string[] }[]; netPay: number; generatedAt: string | null }[];
        totals: { payslips: number; net: number };
        canEdit: boolean;
        canDelete: boolean;
        cutoffLabel: string;
      };
      const run = (await api(pT, 'GET', `/payroll/runs/${runId}`)).body as RunBody;
      const me = run.people?.find((p) => p.employeeId === daily.id);
      const nr = run.people?.find((p) => p.employeeId === norate.id);
      const codes = (p: typeof me) => new Set((p?.problems ?? []).map((x) => x.code));
      check('everyone employed in the cutoff is on the run', !!me && !!nr && run.cutoffLabel === 'Mar 16–31, 2020', run.cutoffLabel);
      check('the checking finds the missing clock-out', codes(me).has('OPEN_DAY') && me!.problems.find((x) => x.code === 'OPEN_DAY')!.dates.includes('2020-03-19'));
      check('the checking finds clock hours past the day with no overtime filed', codes(me).has('UNFILED_OT'));
      check('the checking finds the day over 14 hours', codes(me).has('LONG_DAY'));
      check('the checking finds the Saturday off worked with no overtime filed', me!.problems.find((x) => x.code === 'UNFILED_OT')?.dates.includes('2020-03-21') === true);
      check('the checking notes the Sunday worked', codes(me).has('PREMIUM_DAY'));
      check('the checking finds no pay rate', codes(nr).has('NO_RATE'));
      check('only the run’s own people get a payslip page', (await api(pT, 'GET', `/payroll/runs/${runId}/payslips/nope`)).status === 404);
      const gen = await api(pT, 'POST', `/payroll/runs/${runId}/generate`, { employeeIds: [daily.id, norate.id] });
      const skipped = (gen.body.skipped ?? []) as { name: string }[];
      check('generating pays the ones with a rate and names the rest', gen.status === 200 && gen.body.generated === 1 && skipped.length === 1 && skipped[0].name.includes('No'), JSON.stringify(gen.body));
      const slip = (await api(pT, 'GET', `/payroll/runs/${runId}/payslips/${me!.payslipId}`)).body as {
        daysWorked: number;
        restDaysWorked: number;
        absentDays: number;
        grossPay: number;
        lines: { code: string; amount: number }[];
      };
      // 16, 17, 18 worked at 800 (19 is open: 0 minutes) = 2,400; the Sunday 8 h × 100 × 1.3 = 1,040.
      check('the payslip pays the days worked at the daily rate', slip.daysWorked === 3 && slip.lines?.find((l) => l.code === 'BASIC')?.amount === 2400, JSON.stringify(slip).slice(0, 300));
      check('the Sunday is paid at 130%, unfiled hours are not', slip.restDaysWorked === 1 && slip.lines.find((l) => l.code === 'PREMIUM_REST')?.amount === 1040 && !slip.lines.some((l) => l.code === 'OT'));
      check('a daily-paid person’s absence pays nothing and costs nothing', !slip.lines.some((l) => l.code === 'ABSENCES') && slip.absentDays > 0);
      check('the second cutoff takes contributions on a month estimated from it', slip.lines.some((l) => l.code === 'SSS') && slip.lines.some((l) => l.code === 'SSS_ER'));
      check('the Saturday off worked, unfiled, pays nothing — not a day of basic pay', !slip.lines.some((l) => l.code === 'OT_DAY_OFF'));

      // Push 3: HR's overrides, a line added by hand, the register.
      type SlipBody = { grossPay: number; netPay: number; deductions: number; canEdit: boolean; lines: { id: string; code: string; amount: number; computedAmount: number; overridden: boolean; overrideReason: string | null; manual: boolean }[] };
      const slipPath = `/payroll/runs/${runId}/payslips/${me!.payslipId}`;
      const read = async () => (await api(pT, 'GET', slipPath)).body as SlipBody;
      const s0 = await read();
      const basic = s0.lines.find((l) => l.code === 'BASIC')!;
      check('a generated payslip of a draft run may be changed by its preparer', s0.canEdit === true);
      check('an override with no reason is refused', (await api(pT, 'PUT', `${slipPath}/lines/${basic.id}`, { amount: 2600 })).status === 400);
      check('HR overrides a line with the reason', (await api(pT, 'PUT', `${slipPath}/lines/${basic.id}`, { amount: 2600, reason: 'Thursday was worked — the clock-out came by paper' })).status === 200);
      const s1 = await read();
      const b1 = s1.lines.find((l) => l.code === 'BASIC')!;
      check('the line is paid as changed, the rules’ figure kept beside it, the gross moved by the difference', b1.amount === 2600 && b1.computedAmount === 2400 && b1.overridden && s1.grossPay === Math.round((s0.grossPay + 200) * 100) / 100, JSON.stringify([b1, s0.grossPay, s1.grossPay]));
      check('a deduction below zero is refused', (await api(pT, 'POST', `${slipPath}/lines`, { kind: 'DEDUCTION', label: 'Cash advance', amount: -10, reason: 'Repayment' })).status === 400);
      check('HR adds a deduction by hand, with the reason', (await api(pT, 'POST', `${slipPath}/lines`, { kind: 'DEDUCTION', label: 'Cash advance', amount: 500, reason: 'GT-CA repayment, second of four' })).status === 201);
      const s2 = await read();
      check('a deduction added by hand comes off the net', Math.round((s1.netPay - 500) * 100) / 100 === s2.netPay && s2.lines.some((l) => l.manual && l.amount === 500));
      check('generating again keeps the override and the line added by hand', (await api(pT, 'POST', `/payroll/runs/${runId}/generate`, { employeeIds: [daily.id] })).status === 200);
      const s3 = await read();
      check('…both still there, the net the same', s3.lines.find((l) => l.code === 'BASIC')?.amount === 2600 && s3.lines.some((l) => l.manual) && s3.netPay === s2.netPay, JSON.stringify([s3.netPay, s2.netPay]));
      const reg = (await api(pT, 'GET', `/payroll/runs/${runId}/register`)).body as { groups: { rows: { payslipId: string; gross: number; net: number; overridden: boolean }[] }[]; total: { net: number }; people: number };
      const row = reg.groups?.flatMap((g) => g.rows).find((x) => x.payslipId === me!.payslipId);
      check('the register’s row is the payslip’s own gross and net, marked as changed by HR', !!row && row.gross === s3.grossPay && row.net === s3.netPay && row.overridden, JSON.stringify(row));
      check('the register prints', (await fetch(`${BASE}/payroll/runs/${runId}/register.pdf`, { headers: { Authorization: `Bearer ${pT}` } })).status === 200);
      check('the register is closed to someone without the right', (await api(oT, 'GET', `/payroll/runs/${runId}/register`)).status === 403);
      const manual = s3.lines.find((l) => l.manual)!;
      const rulesDel = await api(pT, 'DELETE', `${slipPath}/lines/${s3.lines.find((l) => l.code === 'BASIC')!.id}`);
      const manualDel = await api(pT, 'DELETE', `${slipPath}/lines/${manual.id}`);
      check('a line added by hand is removed; a rules line is not', rulesDel.status === 400 && manualDel.status === 204, JSON.stringify([rulesDel.status, manualDel.status, manualDel.body]));
      // Every change settles the payslip again, its lines written afresh: read the line's id anew.
      const basicNow = (await read()).lines.find((l) => l.code === 'BASIC')!;
      check('the rules’ figure is put back', (await api(pT, 'PUT', `${slipPath}/lines/${basicNow.id}`, { amount: null })).status === 200);
      const s4 = await read();
      check('…and the payslip is as generated again', s4.grossPay === s0.grossPay && s4.netPay === s0.netPay && !s4.lines.some((l) => l.overridden), JSON.stringify([s4.netPay, s0.netPay]));
      const trail3 = await prisma.auditLog.findMany({ where: { entityType: 'payroll_run', entityId: runId } });
      check('the trail names the line and the reason, never the figure', trail3.some((t) => /Overrode "Basic pay.*clock-out came by paper/.test(t.summary ?? '')) && !trail3.some((t) => /2,?600/.test(t.summary ?? '')));
      const trail = await prisma.auditLog.findMany({ where: { entityType: 'payroll_run', entityId: runId } });
      check('the trail says payslips were generated, never what anybody is paid', trail.some((r) => /Generated 1 payslip/.test(r.summary ?? '')) && !trail.some((r) => /2,?400|1,?040/.test(`${r.summary} ${JSON.stringify(r.after ?? null)}`)));
      const left = await api(pT, 'PUT', `/payroll/runs/${runId}/include`, { employeeIds: [norate.id], included: false, reason: 'No rate yet' });
      const after = (await api(pT, 'GET', `/payroll/runs/${runId}`)).body as RunBody;
      check('a person is left out with the reason kept', left.status === 200 && after.people.find((p) => p.employeeId === norate.id)?.included === false);
      check('the run’s net is the included payslips’', after.totals.payslips === 1 && after.totals.net === after.people.find((p) => p.employeeId === daily.id)?.netPay);
      check('the run lists and prints', (await api(pT, 'GET', '/payroll/runs?status=DRAFT')).status === 200 && (await fetch(`${BASE}/payroll/runs/pdf`, { headers: { Authorization: `Bearer ${pT}` } })).status === 200);
      check('its preparer may delete the draft', after.canDelete === true);
      check('the draft run is deleted, payslips and all', (await api(pT, 'DELETE', `/payroll/runs/${runId}`)).status === 204 && (await prisma.payslip.count({ where: { runId } })) === 0);

      // Push 4 (2026-12-24): approval, release, the employee's own, the advance repaid.
      const mgrRole = await prisma.role.findUniqueOrThrow({ where: { key: 'hr_manager' } });
      const boss = await makeUser(`${TAG} Payroll Manager`, 'payrollmgr@verifyhr.local', [mgrRole.id, runRole.id]);
      const paid = await makeUser(`${TAG} Daily Paid`, 'payrollpaid@verifyhr.local', []);
      const bT = signToken(boss.id, boss.email);
      const eT = signToken(paid.id, paid.email);
      await prisma.employee.update({ where: { id: daily.id }, data: { userId: paid.id } });
      const loan = await prisma.cashAdvance.create({
        data: { number: `${TAG}-CA1`, status: 'RELEASED', requestedById: paid.id, requestDate: new Date('2020-03-01T00:00:00Z'), purpose: `${TAG} loan`, amount: 1000, amountReleased: 1000, repayable: true, releasedAt: new Date('2020-03-01T00:00:00Z') },
      });
      await prisma.payment.create({
        data: { number: `${TAG}-DV1`, kind: 'DISBURSEMENT', method: 'CASH', paymentDate: new Date('2020-03-01T00:00:00Z'), amount: 1000, payeeUserId: paid.id, recordedById: preparer.id, allocations: { create: [{ advanceId: loan.id, amount: 1000 }] } },
      });
      const runB = String((await api(pT, 'POST', '/payroll/runs', { cutoffKey: CUT })).body.id);
      const people = ((await api(pT, 'GET', `/payroll/runs/${runB}`)).body as RunBody).people;
      const slipId = people.find((p) => p.employeeId === daily.id)!.payslipId;
      const pathB = `/payroll/runs/${runB}`;
      // Everybody real is left out: a release tells the people it pays.
      const others = people.filter((p) => p.employeeId !== daily.id && p.employeeId !== norate.id).map((p) => p.employeeId);
      if (others.length) await api(pT, 'PUT', `${pathB}/include`, { employeeIds: others, included: false });
      await api(pT, 'POST', `${pathB}/generate`, {});
      const early = await api(pT, 'POST', `${pathB}/submit`);
      check('a run is not submitted while somebody included has no payslip, and says who', early.status === 400 && /No Rate/.test(String(early.body.error)), JSON.stringify(early.body));
      await api(pT, 'PUT', `${pathB}/include`, { employeeIds: [norate.id], included: false, reason: 'No rate yet' });
      type SlipB = SlipBody & { advances: { id: string; free: number }[] };
      const readB = async () => (await api(pT, 'GET', `${pathB}/payslips/${slipId}`)).body as SlipB;
      const c0 = await readB();
      check('the payslip offers the cash advance the person is repaying', c0.advances?.length === 1 && c0.advances[0].id === loan.id && c0.advances[0].free === 1000, JSON.stringify(c0.advances));
      const overCa = await api(pT, 'POST', `${pathB}/payslips/${slipId}/lines`, { kind: 'DEDUCTION', amount: 1000.5, cashAdvanceId: loan.id });
      check('a deduction above what the advance has left is refused', overCa.status === 400, JSON.stringify(overCa.body));
      check('the advance is deducted on the payslip', (await api(pT, 'POST', `${pathB}/payslips/${slipId}/lines`, { kind: 'DEDUCTION', amount: 400, cashAdvanceId: loan.id })).status === 201);
      check('…once', (await api(pT, 'POST', `${pathB}/payslips/${slipId}/lines`, { kind: 'DEDUCTION', amount: 100, cashAdvanceId: loan.id })).status === 400);
      await api(pT, 'POST', `${pathB}/generate`, {});
      check('generating again keeps the deduction tied to its advance', (await prisma.payslipLine.count({ where: { payslipId: slipId, cashAdvanceId: loan.id, amount: 400 } })) === 1);
      check('what an unreleased payslip deducts is not offered twice', ((await openAdvances([paid.id])).get(paid.id) ?? [])[0]?.free === 600);
      const c1 = await readB();
      const mineOf = async () => ((await api(eT, 'GET', '/payroll/mine')).body as { rows: { id: string; netPay: number }[] }).rows;
      check('an unreleased payslip is not the employee’s to read', (await mineOf()).length === 0 && (await api(eT, 'GET', `/payroll/mine/${slipId}`)).status === 404);
      const draftPaper = await printed(pT, `${pathB}/payslips/${slipId}/pdf`);
      check('a draft payslip prints saying so', draftPaper.status === 200 && /NOT YET RELEASED/.test(flat(draftPaper.text)), flat(draftPaper.text).slice(0, 200));
      const sent = await api(pT, 'POST', `${pathB}/submit`);
      check('the run is submitted for approval', sent.status === 200, JSON.stringify(sent.body));
      const request = await prisma.approvalRequest.findFirst({ where: { documentType: 'payroll_run', documentId: runB, status: 'PENDING' } });
      check('the request carries no amount', !!request && request.amount == null);
      check('nothing changes while it waits', (await api(pT, 'POST', `${pathB}/generate`, {})).status === 400);
      check('the preparer cannot approve it', (await api(pT, 'POST', `/approvals/${request!.id}/act`, { action: 'APPROVED' })).status >= 400);
      check('it is pulled back, and sent again', (await api(pT, 'POST', `${pathB}/withdraw`)).status === 200 && (await api(pT, 'POST', `${pathB}/submit`)).status === 200);
      check('it is not released before it is approved', (await api(bT, 'POST', `${pathB}/release`, {})).status === 400);
      const again = await prisma.approvalRequest.findFirstOrThrow({ where: { documentType: 'payroll_run', documentId: runB, status: 'PENDING' } });
      const okd = await api(bT, 'POST', `/approvals/${again.id}/act`, { action: 'APPROVED' });
      check('the HR Manager’s one approval approves it', okd.status === 200 && (await prisma.payrollRun.findUniqueOrThrow({ where: { id: runB } })).approvedById === boss.id, JSON.stringify(okd.body).slice(0, 200));
      check('the preparer does not release it', (await api(pT, 'POST', `${pathB}/release`, {})).status === 403);
      check('someone with no payroll right does not either', (await api(oT, 'POST', `${pathB}/release`, {})).status === 403);
      check('nor on a day to come', (await api(bT, 'POST', `${pathB}/release`, { payDate: '2099-01-01' })).status === 400);
      const released = await api(bT, 'POST', `${pathB}/release`, { payDate: '2020-04-03' });
      check('the HR Manager releases it: one payslip, one person told, one repayment', released.status === 200 && released.body.released === 1 && released.body.told === 1 && released.body.repayments === 1, JSON.stringify(released.body));
      check('…once', (await api(bT, 'POST', `${pathB}/release`, {})).status === 400);
      const loanNow = await prisma.cashAdvance.findUniqueOrThrow({ where: { id: loan.id } });
      const repay = await prisma.payment.findFirst({ where: { method: 'SALARY_DEDUCTION', allocations: { some: { advanceId: loan.id } } } });
      check('the advance is repaid by the deduction, on the pay date', Number(loanNow.amountRefunded) === 400 && loanNow.status === 'RELEASED' && Number(repay?.amount) === 400 && repay?.paymentDate.toISOString().slice(0, 10) === '2020-04-03');
      const undoRole = await makeRole('zzhr_payroll_undo', `${TAG} Payments`, ['gfin.ar.view_all', 'gfin.ar.edit_all', 'gfin.ar.delete', 'gfin.payments.view_all']);
      const undoer = await makeUser('ZZ Payroll Undoer', 'payrollundo@verifyhr.local', [undoRole.id]);
      const uT = signToken(undoer.id, undoer.email);
      check('that repayment is neither changed nor reversed on its own', (await api(uT, 'DELETE', `/payments/${repay!.id}`)).status === 400 && (await api(uT, 'PATCH', `/payments/${repay!.id}`, { notes: 'x', reason: 'try' })).status === 403);
      const mine = await mineOf();
      check('the employee, with no right at all, reads their own payslip', mine.length === 1 && mine[0].id === slipId && mine[0].netPay === c1.netPay, JSON.stringify(mine));
      const own = (await api(eT, 'GET', `/payroll/mine/${slipId}`)).body as SlipBody & { employerShare?: number };
      check('…without the employer’s share or HR’s reasons', own.employerShare === undefined && !/"EMPLOYER"|Repayment of|_ER"/.test(JSON.stringify(own)) && own.lines.some((l) => l.code === 'BASIC'));
      check('nobody else’s payslip opens', (await api(uT, 'GET', `/payroll/mine/${slipId}`)).status === 404 && (await api(uT, 'GET', `/payroll/mine/${slipId}/pdf`)).status === 404 && (await api(eT, 'GET', pathB)).status === 403);
      const paper = await printed(eT, `/payroll/mine/${slipId}/pdf`);
      const ptext = flat(paper.text);
      check('the payslip prints the net pay, the pay date and who approved it, never the employer’s share', paper.status === 200 && squash(paper.text).includes(squash(formatMoney(c1.netPay))) && /April 3, 2020/.test(ptext) && /Payroll Manager/.test(ptext) && !/employer/i.test(ptext) && !/NOT YET RELEASED/.test(ptext), ptext.slice(0, 600));
      const bell = await prisma.notification.findFirst({ where: { userId: paid.id, link: { contains: slipId } } });
      check('the employee is told, with no figure in the words', !!bell && !/PHP|₱|\d,\d{3}/.test(`${bell.title} ${bell.body}`), JSON.stringify(bell));
      check('a released run is not pulled back, changed or deleted', (await api(bT, 'POST', `/approvals/reopen/payroll_run/${runB}`, { reason: 'try' })).status >= 400 && (await api(pT, 'DELETE', pathB)).status === 400 && (await api(pT, 'POST', `${pathB}/cancel`, { reason: 'try it' })).status === 400);
      const trail4 = await prisma.auditLog.findMany({ where: { entityType: 'payroll_run', entityId: runB } });
      const figures = [c1.netPay, c1.grossPay, 400].map((v) => formatAmount(v));
      check('the trail never says what is paid', trail4.length > 5 && !trail4.some((t) => figures.some((f) => `${t.summary} ${JSON.stringify(t.after ?? null)}`.includes(f))));
      // A cancelled run frees its cutoff.
      const freed = await prisma.payrollRun.update({ where: { id: runB }, data: { status: 'DRAFT' } });
      check('a draft run is cancelled with its reason, and the cutoff may be run again', (await api(pT, 'POST', `${pathB}/cancel`, { reason: 'Wrong cutoff' })).status === 200 && freed.id === runB && (await api(pT, 'POST', '/payroll/runs', { cutoffKey: CUT })).status === 201);
    } else {
      check('API is reachable for the payroll run checks', false, `nothing answered at ${BASE}`);
    }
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
