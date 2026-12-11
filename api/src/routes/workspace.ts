import { Router } from 'express';
import { peopleFlowWork } from '../shared/peopleFlow';
import { memosToAcknowledge } from './memos';
import { attendanceCorrectionWork } from './attendanceCorrections';
import { evaluationRunWork } from './evaluationRuns';
import { commissionsToFile } from './commissions';
import { Prisma } from '@prisma/client';
import { ratePct } from '../shared/listPaper';
import fs from 'node:fs';
import { z } from 'zod';
import { prisma } from '../prisma';
import { handler, parseBody, listQuery, listResult, notFound, badRequest, forbidden, HttpError } from '../http/kit';
import { env } from '../env';
import { authenticate, currentUser } from '../auth/middleware';
import { globalSearch, searchProviders, canSearch } from '../shared/search';
import { BELL_WHERE } from '../shared/notifications';
import { act, contactOf, deciderFor, followUp, historyFor, mayReopen, pendingFor, reopenApproved } from '../shared/approvals';
import { audit } from '../shared/audit';
import {
  upload,
  cadUpload,
  isCadEntity,
  saveAttachment,
  attachmentPath,
  deleteAttachment,
  mayAccessAttachments,
} from '../shared/attachments';
import { renderDocument, formatDate, formatMoney, formatAmount, statusLabel, companyCurrency, type PdfRow } from '../shared/pdf';
import { can, type ResolvedUser } from '../permissions/resolve';
import { aftermarketSettings, renewalPipeline, sweepOverdue } from '../shared/aftermarket';
import { activityTypeNames } from '../shared/activityTypes';
import { celebrationsBetween, yearsText } from '../shared/celebrations';
import { manilaDayKey } from '../shared/day';
import { contentDisposition, paperFileName } from '../shared/paperName';
import { issueTicket, ticketPath, TICKET_TTL_MS } from '../shared/printTickets';

// ════════════════════════════════════════════════════════════════════
//  NOTIFICATIONS
// ════════════════════════════════════════════════════════════════════

export const notificationRoutes = Router();
notificationRoutes.use(authenticate);

notificationRoutes.get(
  '/',
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    // The asks to decide are the Approvals icon's (GET /approvals/pending),
    // never the bell's: listed and counted there, live, and nowhere twice.
    const where = {
      userId: me.id,
      ...BELL_WHERE,
      ...(q.filters.unread === 'true' ? { isRead: false } : {}),
    };
    const [rows, total, unread] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: me.id, isRead: false, ...BELL_WHERE } }),
    ]);
    res.json({ ...listResult(rows, total, q), unread });
  }),
);

notificationRoutes.post(
  '/:id/read',
  handler(async (req, res) => {
    const me = currentUser(req);
    // Scoped by userId so one person can never mark another's notification.
    const result = await prisma.notification.updateMany({
      where: { id: req.params.id, userId: me.id },
      data: { isRead: true, readAt: new Date() },
    });
    if (!result.count) throw notFound('Notification not found');
    res.json({ ok: true });
  }),
);

notificationRoutes.post(
  '/read-all',
  handler(async (req, res) => {
    const me = currentUser(req);
    const result = await prisma.notification.updateMany({
      where: { userId: me.id, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    res.json({ ok: true, count: result.count });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  GLOBAL SEARCH  (Ctrl+K)
// ════════════════════════════════════════════════════════════════════

export const searchRoutes = Router();
searchRoutes.use(authenticate);

searchRoutes.get(
  '/',
  handler(async (req, res) => {
    const me = currentUser(req);
    const term = String(req.query.q ?? '');
    res.json({
      term,
      hits: await globalSearch(term, me),
      kinds: searchProviders()
        .filter((p) => canSearch(me, p))
        .map((p) => ({ kind: p.kind, label: p.label })),
    });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  APPROVALS
// ════════════════════════════════════════════════════════════════════

export const approvalRoutes = Router();
approvalRoutes.use(authenticate);

/** pendingFor() reads each request with its route; the open step's name is on it. */
function stepNameOf(r: { currentSequence: number }): string | null {
  const steps = (r as { workflow?: { steps?: { sequence: number; name: string }[] } | null }).workflow?.steps;
  return steps?.find((s) => s.sequence === r.currentSequence)?.name ?? null;
}

approvalRoutes.get(
  '/pending',
  handler(async (req, res) => {
    const rows = await pendingFor(currentUser(req).id);
    res.json(
      rows.map((r) => ({
        ...r,
        amount: r.amount ? Number(r.amount) : null,
        // The step it waits on, by name — the Approvals icon's list says it.
        stepName: stepNameOf(r),
        // Who raised it, so the approver decides on more than a subject line.
        requester: { name: r.requester.name },
        // The requester followed it up to the viewer (2026-10-17), who is
        // otherwise never queued: the approver's manager, standing in.
        followedUpBy: r.followedUpBy ?? null,
      })),
    );
  }),
);

approvalRoutes.get(
  '/mine',
  handler(async (req, res) => {
    const rows = await prisma.approvalRequest.findMany({
      where: { requesterId: currentUser(req).id },
      include: {
        actions: {
          include: { approver: { select: { name: true } } },
          orderBy: { actedAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json(rows.map((r) => ({ ...r, amount: r.amount ? Number(r.amount) : null })));
  }),
);

approvalRoutes.get(
  '/history/:documentType/:documentId',
  handler(async (req, res) => {
    const me = currentUser(req);
    const rows = await historyFor(req.params.documentType, req.params.documentId);
    // `canAct`: whether the viewer may decide the step a PENDING request is at
    // — `deciderFor`, the rule act() applies (never the requester; an eligible
    // approver, a stand-in on a route that allows one, or a super admin) — so
    // the document's own page can offer the decision the notification sent
    // them there for. A stand-in is never listed; this is the one place they
    // find the buttons. The decision still goes through POST
    // /approvals/:id/act, the one path.
    res.json(
      await Promise.all(
        rows.map(async (r, i) => {
          // `canReopen`: the latest request stands APPROVED and the viewer may
          // pull the document back to draft (the module's own rule).
          if (r.status === 'APPROVED') {
            const canReopen = i === 0 && (await mayReopen(req.params.documentType, req.params.documentId, me));
            return { ...r, canAct: false, canReopen };
          }
          if (r.reopenedById) {
            const by = await prisma.user.findUnique({ where: { id: r.reopenedById }, select: { name: true } });
            return { ...r, canAct: false, reopenedBy: by?.name ?? null };
          }
          // `canFollowUp`: the requester, on a route with stand-ins, may send
          // the open step to the approver's manager (2026-10-17).
          if (r.status !== 'PENDING' || r.requesterId === me.id) {
            const standIns = r.status === 'PENDING' && r.workflowId
              ? (await prisma.approvalWorkflow.findUnique({ where: { id: r.workflowId }, select: { standIns: true } }))?.standIns
              : false;
            return { ...r, canAct: false, canFollowUp: r.status === 'PENDING' && r.requesterId === me.id && !!standIns };
          }
          const step = await prisma.approvalStep.findFirst({
            where: { workflowId: r.workflowId ?? '', sequence: r.currentSequence },
          });
          const workflow = r.workflowId
            ? await prisma.approvalWorkflow.findUnique({ where: { id: r.workflowId }, select: { standIns: true } })
            : null;
          const canAct = !!step && (await deciderFor({ ...r, workflow }, step, me.id)).may;
          return { ...r, canAct };
        }),
      ),
    );
  }),
);

/**
 * The requester's follow-up to the approver's manager (2026-10-17): the
 * engine's `followUp`, every rule in it.
 */
approvalRoutes.post(
  '/:id/follow-up',
  handler(async (req, res) => {
    const body = parseBody(z.object({ note: z.string().trim().max(1000).optional() }), req.body);
    const row = await followUp(req.params.id, currentUser(req).id, body.note);
    res.json({ ok: true, id: row.id, to: row.to, step: row.step });
  }),
);

/**
 * Pulling an APPROVED document back to draft (2026-10-16): the engine's
 * `reopenApproved`, the module's own undo and refusals behind it.
 */
approvalRoutes.post(
  '/reopen/:documentType/:documentId',
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(z.object({ reason: z.string().trim().min(1, 'Say why it is being pulled back').max(1000) }), req.body);
    const request = await reopenApproved(req.params.documentType, req.params.documentId, me, body.reason);
    res.json({ ok: true, requestId: request.id });
  }),
);

const actSchema = z.object({
  action: z.enum(['APPROVED', 'REJECTED', 'RETURNED']),
  comment: z.string().optional(),
});

approvalRoutes.post(
  '/:id/act',
  handler(async (req, res) => {
    const body = parseBody(actSchema, req.body);
    const result = await act({
      requestId: req.params.id,
      userId: currentUser(req).id,
      action: body.action,
      comment: body.comment,
    });
    res.json({ ...result, amount: result.amount ? Number(result.amount) : null });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  MY WORK  — the real home page (model §8)
// ════════════════════════════════════════════════════════════════════

/**
 * One row of "today" on My Work: a meeting, a training session, a planned
 * activity — anything with a start and an end that a person is expected at.
 */
export interface ScheduleItem {
  kind: 'meeting' | 'training' | string;
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  /** App path of the record, always starting with `/`. */
  link: string;
  /** A join link when the thing happens online, else null. */
  meetLink: string | null;
  sub?: string;
}

export type ScheduleProvider = (
  user: ResolvedUser,
  window: { from: Date; to: Date },
) => Promise<ScheduleItem[]>;

const scheduleProviders: ScheduleProvider[] = [];

/**
 * The `registerSearch` pattern for today's schedule: Meetings and the Academy
 * each register a provider from their own route module, and this file never
 * learns what a session is. A verify script that wants a row here imports
 * the module that registers it — otherwise the provider was never loaded.
 */
export function registerSchedule(fn: ScheduleProvider): void {
  scheduleProviders.push(fn);
}

/** Every provider's rows for one window, in time order. */
export async function scheduleFor(
  user: ResolvedUser,
  window: { from: Date; to: Date },
): Promise<ScheduleItem[]> {
  const results = await Promise.all(
    scheduleProviders.map((fn) =>
      fn(user, window).catch((err) => {
        console.error('Schedule provider failed:', err);
        return [] as ScheduleItem[];
      }),
    ),
  );
  return results.flat().sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/**
 * A planned sales activity is a schedule row like any meeting: it has a start,
 * a duration and a person expected at it. Registered here rather than in
 * sales.ts because the activity is the one "today" source that predates the
 * seam — the module never had a provider to move.
 */
registerSchedule(async (user, { from, to }) => {
  const typeNames = await activityTypeNames();
  const rows = await prisma.salesActivity.findMany({
    // Booked for them, or invited to it.
    where: {
      OR: [{ assignedToId: user.id }, { invitees: { some: { userId: user.id } } }],
      status: 'PLANNED',
      startsAt: { gte: from, lt: to },
    },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      type: true,
      typeKey: true,
      assignedToId: true,
      assignedTo: { select: { name: true } },
      subject: true,
      location: true,
      startsAt: true,
      durationMinutes: true,
      lead: { select: { companyName: true } },
      customer: { select: { name: true } },
      quotation: { select: { number: true } },
      // The viewer's own answer to an invitation — Going / Maybe / Not going / no reply yet.
      invitees: { where: { userId: user.id }, select: { response: true } },
    },
  });
  const answer: Record<string, string> = { ACCEPTED: 'going', TENTATIVE: 'maybe', DECLINED: 'not going', PENDING: 'no reply yet' };
  return rows.map((r) => ({
    kind: 'activity',
    id: r.id,
    title: r.subject,
    startsAt: r.startsAt,
    endsAt: new Date(r.startsAt.getTime() + r.durationMinutes * 60_000),
    link: `/g-ops/calendar/activities/${r.id}`,
    meetLink: null,
    sub: [
      typeNames.get(r.typeKey ?? r.type) ?? humanise(r.typeKey ?? r.type),
      r.lead?.companyName ?? r.customer?.name ?? r.quotation?.number ?? null,
      r.location,
      r.assignedToId === user.id
        ? null
        : `with ${r.assignedTo.name} (invited${r.invitees[0] ? `, ${answer[r.invitees[0].response] ?? 'no reply yet'}` : ''})`,
    ]
      .filter(Boolean)
      .join(' · '),
  }));
});

/**
 * Today's birthdays and work anniversaries (2026-10-08), as all-day rows in
 * My Work's Today — the day's, not the viewer's own: the office is told who
 * to greet. The window is a timestamp pair; its days are Manila's.
 */
registerSchedule(async (user, { from, to }) => {
  const fromKey = manilaDayKey(from);
  const toKey = manilaDayKey(new Date(to.getTime() - 1));
  const rows = await celebrationsBetween(fromKey, toKey);
  const calendar = can(user, 'gops.calendar.view_all');
  return rows.map((c) => ({
    kind: 'celebration',
    id: `${c.kind}:${c.employeeId}:${c.day}`,
    title: c.kind === 'BIRTHDAY' ? `${c.name} turns ${c.years}` : `${c.name} — ${yearsText(c.years)} with the company`,
    startsAt: from,
    endsAt: from,
    link: calendar ? `/g-ops/calendar?view=day&day=${c.day}` : '/my-work',
    meetLink: null,
    sub: c.kind === 'BIRTHDAY' ? 'Birthday' : 'Work anniversary',
  }));
});

/**
 * One row of "assigned to me" or "my drafts" — the contract every module's
 * rows share (audits plan §3 item 7). `link` always starts with `/`, which is
 * what verify-workspace.ts checks for every row the route returns.
 */
export interface WorkRow {
  id: string;
  kind: string;
  title: string;
  subtitle?: string;
  /** The date that matters — next action, due date, target end — if any. */
  when?: Date | null;
  overdue?: boolean;
  link: string;
}

function humanise(value: string): string {
  const s = value.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const TAKE = 10;

/** A job order's page is its register's: the project work order's, or the Service JO's under Aftermarket (2026-10-20). */
const jobOrderLink = (r: { id: string; category: string }) => (r.category === 'SERVICE' ? `/g-ops/service-job-orders/${r.id}` : `/g-ops/job-orders/${r.id}`);

/** Past its date and still open. A missing date is never overdue. */
function isOverdue(when: Date | null | undefined, today: Date): boolean {
  return when != null && when.getTime() < today.getTime();
}

/** Overdue first, then by date with undated rows last. */
function byUrgency(a: WorkRow, b: WorkRow): number {
  if (!!a.overdue !== !!b.overdue) return a.overdue ? -1 : 1;
  const at = a.when ? a.when.getTime() : Number.POSITIVE_INFINITY;
  const bt = b.when ? b.when.getTime() : Number.POSITIVE_INFINITY;
  return at - bt;
}

/**
 * What is on my plate that nobody has to approve: the leads I am working,
 * the jobs I manage, the visits I am booked on, the tasks on my name, the
 * job orders I am to attend, and any planned activity I let slip past its day.
 * Ten of each, oldest date first.
 */
async function assignedTo(me: ResolvedUser, dayStart: Date): Promise<WorkRow[]> {
  // The design team's queue (2026-10-09): what is on my drawing board, what
  // I raised that waits on my review, and — for the Designer Lead — what
  // nobody has taken yet. Open means not completed or cancelled; a request
  // past its needed-by day is overdue.
  const cadOpen = ['REQUESTED', 'IN_PROGRESS', 'FOR_REVIEW', 'CHANGES_REQUESTED', 'ON_HOLD'] as const;
  const cadSelect = { id: true, number: true, title: true, status: true, priority: true, neededBy: true, customer: { select: { name: true } } } as const;
  const [leads, jobs, visits, tasks, jobOrders, slipped, cadMine, cadReview, cadQueue] = await Promise.all([
    prisma.lead.findMany({
      where: { assignedToId: me.id, status: { notIn: ['WON', 'LOST'] } },
      orderBy: [{ nextActionDate: { sort: 'asc', nulls: 'last' } }, { updatedAt: 'desc' }],
      take: TAKE,
      select: { id: true, number: true, companyName: true, status: true, nextAction: true, nextActionDate: true },
    }),
    prisma.job.findMany({
      where: { projectManagerId: me.id, status: { in: ['PLANNING', 'IN_PROGRESS', 'ON_HOLD'] } },
      orderBy: [{ targetEndDate: { sort: 'asc', nulls: 'last' } }, { updatedAt: 'desc' }],
      take: TAKE,
      select: { id: true, number: true, name: true, status: true, targetEndDate: true, customer: { select: { name: true } } },
    }),
    prisma.serviceVisit.findMany({
      // Booked or confirmed with the customer: both still to be made (2026-10-20).
      where: { assignedToId: me.id, status: { in: ['SCHEDULED', 'CONFIRMED'] } },
      orderBy: { dueDate: 'asc' },
      take: TAKE,
      select: {
        id: true,
        number: true,
        kind: true,
        dueDate: true,
        customer: { select: { name: true } },
        site: { select: { name: true } },
      },
    }),
    prisma.jobTask.findMany({
      where: { assignedToId: me.id, status: { not: 'DONE' } },
      orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { updatedAt: 'desc' }],
      take: TAKE,
      select: { id: true, name: true, status: true, dueDate: true, jobId: true, job: { select: { number: true, name: true } } },
    }),
    prisma.jobOrder.findMany({
      where: { assignedToId: me.id, status: 'APPROVED' },
      orderBy: { requestedFor: 'asc' },
      take: TAKE,
      select: { id: true, number: true, title: true, urgent: true, requestedFor: true, category: true, customer: { select: { name: true } } },
    }),
    // Planned before today and never marked done — the follow-up that slipped.
    prisma.salesActivity.findMany({
      where: { assignedToId: me.id, status: 'PLANNED', startsAt: { lt: dayStart } },
      orderBy: { startsAt: 'desc' },
      take: TAKE,
      select: {
        id: true,
        type: true,
        subject: true,
        startsAt: true,
        lead: { select: { companyName: true } },
        customer: { select: { name: true } },
      },
    }),
    prisma.cadJobOrder.findMany({
      where: { assignedToId: me.id, status: { in: ['REQUESTED', 'IN_PROGRESS', 'CHANGES_REQUESTED'] } },
      orderBy: [{ neededBy: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: TAKE,
      select: cadSelect,
    }),
    prisma.cadJobOrder.findMany({
      where: { requestedById: me.id, status: 'FOR_REVIEW' },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: cadSelect,
    }),
    can(me, 'gops.cad_job_orders.approve')
      ? prisma.cadJobOrder.findMany({
          where: { assignedToId: null, status: { in: [...cadOpen] } },
          orderBy: [{ neededBy: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
          take: TAKE,
          select: cadSelect,
        })
      : Promise.resolve([]),
  ]);

  const rows: WorkRow[] = [
    ...leads.map((r) => ({
      id: r.id,
      kind: 'lead',
      title: r.companyName,
      subtitle: `${r.number} · ${r.nextAction ?? humanise(r.status)}`,
      when: r.nextActionDate,
      overdue: isOverdue(r.nextActionDate, dayStart),
      link: `/g-ops/leads/${r.id}`,
    })),
    ...jobs.map((r) => ({
      id: r.id,
      kind: 'job',
      title: r.name,
      subtitle: `${r.number} · ${r.customer.name} · ${humanise(r.status)}`,
      when: r.targetEndDate,
      overdue: r.status !== 'ON_HOLD' && isOverdue(r.targetEndDate, dayStart),
      link: `/g-ops/projects/${r.id}`,
    })),
    ...visits.map((r) => ({
      id: r.id,
      kind: 'visit',
      title: r.customer.name,
      subtitle: `${r.number} · ${humanise(r.kind)}${r.site ? ` · ${r.site.name}` : ''}`,
      when: r.dueDate,
      overdue: isOverdue(r.dueDate, dayStart),
      link: `/g-ops/visits?visit=${r.id}`,
    })),
    ...tasks.map((r) => ({
      id: r.id,
      kind: 'task',
      title: r.name,
      subtitle: `${r.job.number} · ${r.job.name} · ${humanise(r.status)}`,
      when: r.dueDate,
      overdue: isOverdue(r.dueDate, dayStart),
      link: `/g-ops/projects/${r.jobId}`,
    })),
    ...jobOrders.map((r) => ({
      id: r.id,
      kind: r.category === 'SERVICE' ? 'service_job_order' : 'job_order',
      title: r.title,
      subtitle: `${r.number} · ${r.customer.name}${r.urgent ? ' · URGENT' : ''}`,
      when: r.requestedFor,
      overdue: isOverdue(r.requestedFor, dayStart),
      link: jobOrderLink(r),
    })),
    ...slipped.map((r) => ({
      id: r.id,
      kind: 'activity',
      title: r.subject,
      subtitle: [humanise(r.type), r.lead?.companyName ?? r.customer?.name ?? null].filter(Boolean).join(' · '),
      when: r.startsAt,
      overdue: true,
      link: `/g-ops/calendar/activities/${r.id}`,
    })),
    ...cadMine.map((r) => ({
      id: r.id,
      kind: 'cad_job_order',
      title: r.title,
      subtitle: `${r.number} · ${r.customer.name} · ${humanise(r.status)}${r.priority === 'URGENT' || r.priority === 'HIGH' ? ` · ${r.priority}` : ''}`,
      when: r.neededBy,
      overdue: isOverdue(r.neededBy, dayStart),
      link: `/g-ops/cad-job-orders/${r.id}`,
    })),
    ...cadReview.map((r) => ({
      id: r.id,
      kind: 'cad_job_order',
      title: r.title,
      subtitle: `${r.number} · ${r.customer.name} · drawing ready for your review`,
      when: r.neededBy,
      overdue: isOverdue(r.neededBy, dayStart),
      link: `/g-ops/cad-job-orders/${r.id}`,
    })),
    ...cadQueue.map((r) => ({
      id: r.id,
      kind: 'cad_job_order',
      title: r.title,
      subtitle: `${r.number} · ${r.customer.name} · waiting for a designer`,
      when: r.neededBy,
      overdue: isOverdue(r.neededBy, dayStart),
      link: `/g-ops/cad-job-orders/${r.id}`,
    })),
    // People Flow (2026-10-13): HR's items due this week, or the person's
    // own onboarding while they stand in it — shared/peopleFlow.ts.
    ...(await peopleFlowWork(me)),
    // Borrow slips (2026-10-14): the warehouse's approved requests waiting
    // for their release, and what I hold that is due back within three days.
    ...(await borrowWork(me, dayStart)),
    // Outgoing (2026-10-15): what was issued to me and is waiting for me to
    // confirm I received it — the slip is my receive proof.
    ...(await outgoingToConfirm(me)),
    // Memos (2026-10-20): what was issued to me and I have not acknowledged.
    ...(await memosToAcknowledge(me)),
    ...(await evaluationRunWork(me)),
    // Commissions (2026-12-02): my sales orders fully collected and waiting
    // for their commission request.
    ...(await commissionsToFile(me)),
    // Attendance corrections (2026-10-23): my own waiting for approval, and
    // those rejected this week (the drafts are under My drafts).
    ...(await attendanceCorrectionWork(me, 'open')),
  ];
  return rows.sort(byUrgency);
}

/**
 * The borrow slips that are somebody's next move: for the warehouse
 * (`gchain.borrow_slips.edit_all`), every approved request not yet released;
 * for anyone, what they hold that is due back within three days or late. A
 * Team Leader's requests to decide are in the approvals queue already.
 */
async function borrowWork(me: ResolvedUser, dayStart: Date): Promise<WorkRow[]> {
  const soon = new Date(dayStart.getTime() + 3 * 86_400_000);
  const [toRelease, dueBack] = await Promise.all([
    can(me, 'gchain.borrow_slips.edit_all')
      ? prisma.borrowSlip.findMany({
          where: { status: 'APPROVED' },
          select: { id: true, number: true, borrowerName: true, neededOn: true, warehouse: { select: { name: true } } },
          orderBy: [{ neededOn: 'asc' }, { createdAt: 'asc' }],
          take: 10,
        })
      : [],
    prisma.borrowSlip.findMany({
      where: { borrowerId: me.id, status: { in: ['OUT', 'PARTIALLY_RETURNED'] }, dueAt: { lte: soon } },
      select: { id: true, number: true, purpose: true, dueAt: true, warehouse: { select: { name: true } } },
      orderBy: { dueAt: 'asc' },
      take: 10,
    }),
  ]);
  return [
    ...toRelease.map((r) => ({
      id: r.id,
      kind: 'borrow_slip',
      title: r.borrowerName,
      subtitle: `${r.number} · approved — to release from ${r.warehouse.name}`,
      when: r.neededOn,
      overdue: isOverdue(r.neededOn, dayStart),
      link: `/g-chain/borrow-slips/${r.id}`,
    })),
    ...dueBack.map((r) => ({
      id: r.id,
      kind: 'borrow_slip',
      title: r.purpose,
      subtitle: `${r.number} · due back to ${r.warehouse.name}`,
      when: r.dueAt,
      overdue: isOverdue(r.dueAt, dayStart),
      link: `/g-chain/borrow-slips/${r.id}`,
    })),
  ];
}

/** Outgoing slips issued to me that I have not yet confirmed receiving. */
async function outgoingToConfirm(me: ResolvedUser): Promise<WorkRow[]> {
  const rows = await prisma.stockIssue.findMany({
    where: { issuedToId: me.id, status: 'ISSUED', receivedAt: null },
    select: { id: true, number: true, purpose: true, issuedAt: true, issueDate: true, warehouse: { select: { name: true } } },
    orderBy: { issueDate: 'asc' },
    take: 10,
  });
  return rows.map((r) => ({
    id: r.id,
    kind: 'stock_issue',
    title: r.purpose,
    subtitle: `${r.number} · issued to you from ${r.warehouse.name} — confirm you received it`,
    when: r.issuedAt ?? r.issueDate,
    link: `/g-chain/outgoing/${r.id}`,
  }));
}

/**
 * Documents I started and never submitted. A draft is invisible to everyone
 * else by design, which is exactly why it needs a place on my own screen —
 * nobody will chase it. Overtime has no draft: filing it submits it.
 */
async function draftsOf(me: ResolvedUser): Promise<WorkRow[]> {
  const [revisions, prs, claims, advances, leave, jobOrders] = await Promise.all([
    prisma.quotationRevision.findMany({
      where: { status: 'DRAFT', quotation: { ownerId: me.id } },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: {
        id: true,
        revision: true,
        updatedAt: true,
        quotation: { select: { id: true, number: true, subject: true } },
      },
    }),
    prisma.purchaseRequest.findMany({
      where: { requestedById: me.id, status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: { id: true, number: true, purpose: true, updatedAt: true },
    }),
    prisma.expenseClaim.findMany({
      where: { claimedById: me.id, status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: { id: true, number: true, purpose: true, updatedAt: true },
    }),
    prisma.cashAdvance.findMany({
      where: { requestedById: me.id, status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: { id: true, number: true, purpose: true, updatedAt: true },
    }),
    prisma.leaveRequest.findMany({
      where: { status: 'DRAFT', employee: { userId: me.id } },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: { id: true, number: true, reason: true, startDate: true, updatedAt: true, leaveType: { select: { name: true } } },
    }),
    prisma.jobOrder.findMany({
      where: { requestedById: me.id, status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
      take: TAKE,
      select: { id: true, number: true, title: true, updatedAt: true, category: true, customer: { select: { name: true } } },
    }),
  ]);

  const rows: WorkRow[] = [
    ...revisions.map((r) => ({
      id: r.quotation.id,
      kind: 'quotation',
      title: r.quotation.subject,
      subtitle: `${r.quotation.number} · revision ${r.revision}`,
      when: r.updatedAt,
      link: `/g-ops/quotations/${r.quotation.id}`,
    })),
    ...prs.map((r) => ({
      id: r.id,
      kind: 'purchase_request',
      title: r.purpose,
      subtitle: r.number,
      when: r.updatedAt,
      link: `/g-chain/purchase-requests/${r.id}`,
    })),
    ...claims.map((r) => ({
      id: r.id,
      kind: 'expense_claim',
      title: r.purpose,
      subtitle: r.number,
      when: r.updatedAt,
      link: `/g-fin/expenses/${r.id}`,
    })),
    ...advances.map((r) => ({
      id: r.id,
      kind: 'cash_advance',
      title: r.purpose,
      subtitle: r.number,
      when: r.updatedAt,
      link: `/g-fin/cash-advances/${r.id}`,
    })),
    ...leave.map((r) => ({
      id: r.id,
      kind: 'leave_request',
      title: `${r.leaveType.name} from ${formatDate(r.startDate)}`,
      subtitle: `${r.number} · ${r.reason}`,
      when: r.updatedAt,
      link: `/g-hr/leave/${r.id}`,
    })),
    ...jobOrders.map((r) => ({
      id: r.id,
      kind: r.category === 'SERVICE' ? 'service_job_order' : 'job_order',
      title: r.title,
      subtitle: `${r.number} · ${r.customer.name}`,
      when: r.updatedAt,
      link: jobOrderLink(r),
    })),
    ...(await attendanceCorrectionWork(me, 'drafts')),
  ];
  // Most recently touched first — the one you were in the middle of.
  return rows.sort((a, b) => (b.when?.getTime() ?? 0) - (a.when?.getTime() ?? 0));
}

/**
 * What is about to run out, for the people who sell renewals. Read off the
 * aftermarket module's own pipeline so this list and Service Contracts agree.
 */
async function renewalsFor(me: ResolvedUser) {
  if (!can(me, 'gops.service_contracts.view_all')) return [];
  const settings = await aftermarketSettings();
  const rows = await renewalPipeline(settings.expiryWarningDays);
  return rows.slice(0, TAKE).map((r) => ({
    ...r,
    link: r.kind === 'CONTRACT' ? `/g-ops/service-contracts/${r.id}` : `/g-ops/installed-base/${r.id}`,
  }));
}

export const myWorkRoutes = Router();
myWorkRoutes.use(authenticate);

myWorkRoutes.get(
  '/',
  handler(async (req, res) => {
    const me = currentUser(req);

    // Today on the server's clock — local midnight to the next one, a window
    // over timestamps. (HR's dayKey() is a key for @db.Date columns, which is
    // a different thing: it is UTC midnight of the local date.)
    const now = new Date();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayEnd = new Date(dayStart.getTime() + 86400000);

    // Expiry and missed visits are derived on read (Phase 8). Once per
    // request, before the queries that depend on the result run.
    await sweepOverdue();

    const [approvals, submitted, unread, recentActivity, todaysSchedule, assignedToMe, myDrafts, renewals] =
      await Promise.all([
        pendingFor(me.id),
        prisma.approvalRequest.findMany({
          where: { requesterId: me.id, status: 'PENDING' },
          orderBy: { createdAt: 'desc' },
          take: TAKE,
        }),
        prisma.notification.count({ where: { userId: me.id, isRead: false } }),
        // The person's own trail, as one line each: never the before/after,
        // which can hold what the line deliberately leaves out (whose face a
        // refused clock-in came near is HR's, not the person's).
        prisma.auditLog.findMany({
          where: { actorId: me.id },
          select: { id: true, at: true, action: true, entityType: true, entityId: true, summary: true },
          orderBy: { at: 'desc' },
          take: 8,
        }),
        scheduleFor(me, { from: dayStart, to: dayEnd }),
        assignedTo(me, dayStart),
        draftsOf(me),
        renewalsFor(me),
      ]);

    res.json({
      awaitingMyApproval: approvals.map((a) => ({
        id: a.id,
        subject: a.subject,
        documentType: a.documentType,
        documentNumber: a.documentNumber,
        amount: a.amount ? Number(a.amount) : null,
        link: a.link,
        createdAt: a.createdAt,
        requester: { name: a.requester.name },
        // Followed up to the viewer by the requester (2026-10-17): the
        // approver's manager, who is otherwise never queued.
        followedUpBy: a.followedUpBy ?? null,
      })),
      myPendingSubmissions: submitted.map((s) => ({
        id: s.id,
        subject: s.subject,
        documentType: s.documentType,
        documentNumber: s.documentNumber,
        link: s.link,
        createdAt: s.createdAt,
      })),
      unreadNotifications: unread,
      recentActivity,
      assignedToMe,
      todaysSchedule,
      myDrafts,
      renewals,
    });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  ATTACHMENTS
// ════════════════════════════════════════════════════════════════════

export const attachmentRoutes = Router();
attachmentRoutes.use(authenticate);

/*
  /file/:id has to be registered before the generic /:entityType/:entityId
  routes below, or Express matches it there first — "file" becomes the
  entityType, "id" the entityId, and the ORM query simply finds nothing,
  which came back as a 200 with an empty list rather than an error. Nothing
  had called this route until the account-photo avatar did (see ui.tsx's
  Avatar), so it sat wrong, unnoticed, for however long it's been here — the
  same class of route-order fault the Phase 6 notes already flag for
  /overtime/chargeable. Keep this one on top.
*/
attachmentRoutes.get(
  '/file/:id',
  handler(async (req, res) => {
    const row = await prisma.attachment.findUnique({ where: { id: req.params.id } });
    if (!row) throw notFound('Attachment not found');
    // Knowing a file's id is not the same right as seeing the record it is on.
    // (An account photo is filed under `user`, which every signed-in person
    // reads; a face sample's photo never is one — see accountPhotoFrom.)
    if (!(await mayAccessAttachments(currentUser(req), row.entityType, row.entityId))) {
      throw notFound('Attachment not found');
    }

    const full = attachmentPath(row.storedName);
    if (!fs.existsSync(full)) throw notFound('The stored file is missing from disk');

    res.setHeader('Content-Type', row.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(row.fileName)}"`,
    );
    fs.createReadStream(full).pipe(res);
  }),
);

/** Refuses before multer writes anything to disk, so a refused upload leaves no stray file. */
const guardRecord = handler(async (req, _res, next) => {
  if (!(await mayAccessAttachments(currentUser(req), req.params.entityType, req.params.entityId))) {
    throw notFound('Record not found');
  }
  next();
});

/**
 * Adding a file: the record's own rule, and for a record whose files its own
 * routes manage (a face sample, a clock-in photo), a refusal — those files
 * come and go with their record, never through this door.
 */
const guardWrite = handler(async (req, _res, next) => {
  const me = currentUser(req);
  const { entityType, entityId } = req.params;
  if (!(await mayAccessAttachments(me, entityType, entityId))) throw notFound('Record not found');
  if (!(await mayAccessAttachments(me, entityType, entityId, 'add'))) {
    throw forbidden('Files on this record are added and removed through its own screen');
  }
  next();
});

/** The upload ceilings, so a form refuses a file too large before sending it. */
attachmentRoutes.get(
  '/limits',
  handler(async (req, res) => {
    const type = String(req.query.entityType ?? '');
    res.json({ maxMb: type && isCadEntity(type) ? env.maxCadUploadMb : env.maxUploadMb });
  }),
);

attachmentRoutes.get(
  '/:entityType/:entityId',
  guardRecord,
  handler(async (req, res) => {
    const rows = await prisma.attachment.findMany({
      where: { entityType: req.params.entityType, entityId: req.params.entityId },
      include: { uploadedBy: { select: { id: true, name: true } } },
      orderBy: { uploadedAt: 'asc' },
    });
    res.json(rows);
  }),
);

attachmentRoutes.post(
  '/:entityType/:entityId',
  guardWrite,
  // A CAD record's files take the CAD ceiling (MAX_CAD_UPLOAD_MB); everything else the ordinary one.
  (req, res, next) => {
    const cad = isCadEntity(req.params.entityType);
    (cad ? cadUpload : upload).array('files', 20)(req, res, (err?: unknown) => {
      // Say the ceiling in the refusal: "too large" alone left people guessing.
      if ((err as { code?: string } | undefined)?.code === 'LIMIT_FILE_SIZE') {
        const mb = cad ? env.maxCadUploadMb : env.maxUploadMb;
        return next(new HttpError(413, `That file is larger than ${mb} MB, the most one file may be. Make it smaller (save the PDF again at a lower quality, or split it) and try again`));
      }
      next(err);
    });
  },
  handler(async (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) throw badRequest('No files were uploaded');

    const capturedAt = req.body.capturedAt ? new Date(req.body.capturedAt) : undefined;
    const saved = [];
    for (const file of files) {
      saved.push(
        await saveAttachment({
          entityType: req.params.entityType,
          entityId: req.params.entityId,
          file,
          uploadedById: currentUser(req).id,
          caption: req.body.caption,
          capturedAt,
        }),
      );
    }
    // The record's history says what was added, as it says what was removed.
    await audit(
      {
        entityType: req.params.entityType,
        entityId: req.params.entityId,
        action: 'UPDATED',
        summary: `Added file${saved.length === 1 ? '' : 's'} ${saved.map((a) => a.fileName).join(', ')}`,
        after: { attachmentIds: saved.map((a) => a.id) },
      },
      req,
    );
    res.status(201).json(saved);
  }),
);

attachmentRoutes.delete(
  '/:id',
  handler(async (req, res) => {
    const me = currentUser(req);
    const row = await prisma.attachment.findUnique({ where: { id: req.params.id } });
    if (!row) throw notFound('Attachment not found');
    if (row.uploadedById !== me.id && !me.isSuperAdmin) {
      throw badRequest('Only the person who uploaded a file can remove it');
    }
    if (!(await mayAccessAttachments(me, row.entityType, row.entityId, 'write'))) {
      throw forbidden('This file cannot be removed now — a record waiting for approval, or one decided, keeps the files it was sent with');
    }
    await deleteAttachment(req.params.id);
    // Filed under the record it came off, so its history says so; the
    // recycle bin finds it by `after.attachmentId`.
    await audit(
      {
        entityType: row.entityType,
        entityId: row.entityId,
        action: 'DELETED',
        summary: `Removed file ${row.fileName}`,
        after: { attachmentId: row.id, fileName: row.fileName },
      },
      req,
    );
    res.json({ ok: true });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  SAVED FILTERS  (the shared list pattern)
// ════════════════════════════════════════════════════════════════════

export const savedFilterRoutes = Router();
savedFilterRoutes.use(authenticate);

/** A list's key: what DataList and the board name themselves by. */
const listKeyParam = z.string().trim().min(1).max(80);
const hiddenColumnsSchema = z.array(z.string().trim().min(1).max(60)).max(100).nullable();
/** The most views one person keeps on one list. */
const MAX_VIEWS_PER_LIST = 50;

/**
 * A view saved as the list's opening view (2026-10-12, the owner's call:
 * "custom column and save so this will be the one who always pops up") is
 * the ONLY default its owner has on that list — the others are cleared in
 * the same transaction, so two can never both claim the bare visit.
 */
async function clearOtherDefaults(tx: Prisma.TransactionClient, userId: string, listKey: string, keepId: string) {
  await tx.savedFilter.updateMany({
    where: { userId, listKey, isDefault: true, id: { not: keepId } },
    data: { isDefault: false },
  });
}

savedFilterRoutes.get(
  '/:listKey',
  handler(async (req, res) => {
    const me = currentUser(req);
    const listKey = parseBody(listKeyParam, req.params.listKey);
    const rows = await prisma.savedFilter.findMany({
      where: { listKey, OR: [{ userId: me.id }, { isShared: true }] },
      orderBy: { name: 'asc' },
    });
    // `mine` says which views are the caller's own — only those open a list
    // or may be changed; a colleague's shared view is a view, never a default.
    res.json(rows.map((r) => ({ ...r, mine: r.userId === me.id, isDefault: r.userId === me.id && r.isDefault })));
  }),
);

savedFilterRoutes.post(
  '/:listKey',
  handler(async (req, res) => {
    const me = currentUser(req);
    const listKey = parseBody(listKeyParam, req.params.listKey);
    const body = parseBody(
      z.object({
        name: z.string().trim().min(1).max(60),
        query: z.record(z.unknown()),
        isShared: z.boolean().default(false),
        hiddenColumns: hiddenColumnsSchema.optional(),
        isDefault: z.boolean().default(false),
      }),
      req.body,
    );
    const count = await prisma.savedFilter.count({ where: { userId: me.id, listKey } });
    if (count >= MAX_VIEWS_PER_LIST) throw badRequest(`You keep ${MAX_VIEWS_PER_LIST} views on this list at most — forget one first`);
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.savedFilter.create({
        data: {
          listKey,
          userId: me.id,
          name: body.name,
          query: body.query as object,
          isShared: body.isShared,
          hiddenColumns: body.hiddenColumns ?? Prisma.DbNull,
          isDefault: body.isDefault,
        },
      });
      if (body.isDefault) await clearOtherDefaults(tx, me.id, listKey, created.id);
      return created;
    });
    res.status(201).json({ ...row, mine: true });
  }),
);

/** Rename, re-point, share or make it the opening view — the owner's only, scoped like delete. */
savedFilterRoutes.patch(
  '/:id',
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(
      z.object({
        name: z.string().trim().min(1).max(60).optional(),
        query: z.record(z.unknown()).optional(),
        isShared: z.boolean().optional(),
        hiddenColumns: hiddenColumnsSchema.optional(),
        isDefault: z.boolean().optional(),
      }),
      req.body,
    );
    const row = await prisma.$transaction(async (tx) => {
      const result = await tx.savedFilter.updateMany({
        where: { id: req.params.id, userId: me.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.query !== undefined ? { query: body.query as object } : {}),
          ...(body.isShared !== undefined ? { isShared: body.isShared } : {}),
          ...(body.hiddenColumns !== undefined ? { hiddenColumns: body.hiddenColumns ?? Prisma.DbNull } : {}),
          ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
        },
      });
      if (!result.count) throw notFound('Saved filter not found');
      const updated = await tx.savedFilter.findUniqueOrThrow({ where: { id: req.params.id } });
      if (body.isDefault) await clearOtherDefaults(tx, me.id, updated.listKey, updated.id);
      return updated;
    });
    res.json({ ...row, mine: true });
  }),
);

savedFilterRoutes.delete(
  '/:id',
  handler(async (req, res) => {
    const result = await prisma.savedFilter.deleteMany({
      where: { id: req.params.id, userId: currentUser(req).id },
    });
    if (!result.count) throw notFound('Saved filter not found');
    res.json({ ok: true });
  }),
);

// ════════════════════════════════════════════════════════════════════
//  PDF ENGINE — proof that branding is uniform before any module uses it
// ════════════════════════════════════════════════════════════════════

export const pdfRoutes = Router();
pdfRoutes.use(authenticate);

/**
 * A print ticket (2026-10-12, shared/printTickets.ts): `openPdf()` asks for
 * one and opens `path?ticket=…` in a new tab, so the paper is a real address
 * and the browser saves it under the server's standard name. Only a paper's
 * address (a `/pdf` path under /api) takes one; nothing is checked here
 * beyond that — the GET the ticket opens runs every check a bearer would.
 */
pdfRoutes.post(
  '/tickets',
  handler(async (req, res) => {
    const { path } = parseBody(z.object({ path: z.string().min(1).max(2000) }), req.body);
    const at = ticketPath(path);
    if (!at || !/(\/pdf(\/|$)|\.pdf$)/.test(at.split('?')[0])) throw badRequest('A print ticket is for a paper\'s address under /api');
    res.json({ ticket: issueTicket(currentUser(req).id, at), expiresInSeconds: TICKET_TTL_MS / 1000 });
  }),
);

/**
 * Renders a specimen of every section kind the engine supports — fields,
 * text, a table with a subheading row and title-over-description cells, the
 * totals block, a Gantt appendix on landscape pages of its own — with a
 * footer note and sign-offs both signed and pending. This is not a toy: it is
 * how you check the company header, fonts, table rules, sign-off block and
 * page numbering after changing Company Settings — without needing a real
 * quotation to exist first. The figures and names are samples; the words and
 * formats are the real ones (rule 6): money through formatMoney with the
 * company's currency, a table's amounts bare under a head that names it, a
 * status through statusLabel, and each sign-off in the step's own name.
 */
pdfRoutes.get(
  '/specimen',
  handler(async (req, res) => {
    const me = currentUser(req);
    const company = await prisma.company.findUnique({ where: { id: 'company' } });
    const currency = await companyCurrency();
    const contact = await contactOf(me.id);
    const vatRate = Number(company?.vatRate) || 0;
    const ewtRate = Number(company?.ewtRate) || 0;

    // The lines, in centavos so the sample adds up exactly.
    const lines: { group: string; title: string; body: string; qty: number; unit: string; price: number }[] = [
      { group: 'Equipment and materials', title: 'Oxygen generator skid', body: 'PSA unit, 30 Nm³/h at 93% ±3, with controller', qty: 1, unit: 'unit', price: 2_400_000_00 },
      { group: 'Equipment and materials', title: 'Piping, fittings and valves', body: 'Stainless steel interconnection, flanges and supports', qty: 1, unit: 'lot', price: 850_000_00 },
      { group: 'Services', title: 'Fabrication and installation', body: 'Crew of six, twenty working days on site', qty: 20, unit: 'day', price: 31_000_00 },
      { group: 'Services', title: 'Testing and commissioning', body: 'Purity, pressure and alarm tests; turnover documents', qty: 1, unit: 'lot', price: 180_000_00 },
    ];
    const rows: PdfRow[] = [];
    let group = '';
    let subtotal = 0;
    lines.forEach((l, i) => {
      if (l.group !== group) rows.push({ heading: (group = l.group) });
      const amount = l.qty * l.price;
      subtotal += amount;
      rows.push([String(i + 1), { title: l.title, body: l.body }, String(l.qty), l.unit, formatAmount(l.price / 100), formatAmount(amount / 100)]);
    });
    const vat = Math.round(subtotal * vatRate);
    const ewt = Math.round(subtotal * ewtRate);
    const peso = (centavos: number) => formatMoney(centavos / 100, currency);

    const documentNumber = `${company?.numberPrefix ?? 'GT'}-SPEC-${new Date().getFullYear()}-0001`;
    const pdf = await renderDocument({
      title: 'Document Specimen',
      documentNumber,
      revision: '0',
      date: new Date(),
      reference: 'Specimen — every G-Core document renders through this one engine',
      sections: [
        {
          kind: 'fields',
          title: 'Header fields',
          columns: 3,
          fields: [
            { label: 'Customer', value: 'Sample Customer Inc.' },
            { label: 'Project', value: 'Oxygen Plant Expansion' },
            { label: 'Site', value: 'Cagayan de Oro' },
            { label: 'Prepared by', value: me.name },
            { label: 'Currency', value: currency },
            { label: 'Date', value: formatDate(new Date()) },
            { label: 'Status', value: statusLabel('PENDING_APPROVAL') },
          ],
        },
        {
          kind: 'text',
          title: 'Scope of work',
          body:
            'Supply, fabrication, installation, testing and commissioning of the ' +
            'oxygen generation skid including controller assembly, piping ' +
            'interconnection, and turnover documentation. This paragraph exists to ' +
            'show how body text wraps inside the content column.',
        },
        {
          kind: 'table',
          title: 'Cost summary',
          head: ['No.', 'Description', 'Qty', 'Unit', `Unit price (${currency})`, `Amount (${currency})`],
          align: ['right', 'left', 'right', 'left', 'right', 'right'],
          // The subheading wraps across the narrow "No." and the description.
          headingSpan: 2,
          rows,
        },
        {
          kind: 'totals',
          rows: [
            { label: 'Subtotal', value: peso(subtotal) },
            { label: `VAT (${ratePct(vatRate)})`, value: peso(vat) },
            { label: 'Total', value: peso(subtotal + vat) },
            // EWT is withheld on the gross, never on the VAT.
            { label: `Less: EWT (${ratePct(ewtRate)})`, value: peso(ewt) },
            { label: 'Net collectible', value: peso(subtotal + vat - ewt), bold: true },
          ],
        },
        {
          kind: 'fields',
          title: 'Tax treatment',
          columns: 3,
          fields: [
            { label: 'VAT rate', value: ratePct(vatRate) },
            { label: 'EWT rate', value: ratePct(ewtRate) },
            // Words, not "≠": a standard PDF font has no such glyph, and its
            // base character is "=", which says the opposite.
            { label: 'Note', value: 'EWT is withheld at source — invoiced is not collectible' },
          ],
        },
        {
          kind: 'gantt',
          title: 'Schedule',
          landscape: true,
          legend: 'Planned duration in working days (Mon–Sat) — 30 working days in all.',
          groups: [
            {
              name: 'Mobilisation',
              tasks: [
                { name: 'Site survey', start: 1, days: 2 },
                { name: 'Permits and clearances', start: 2, days: 4 },
              ],
            },
            {
              name: 'Installation',
              tasks: [
                { name: 'Skid placement', start: 6, days: 3 },
                { name: 'Piping interconnection', start: 9, days: 10 },
                { name: 'Controller wiring', start: 14, days: 6 },
              ],
            },
            // A phase with no tasks of its own is a bar over its planned days.
            { name: 'Testing and commissioning', tasks: [], start: 21, days: 7 },
            { name: 'Turnover', tasks: [{ name: 'Documents and training', start: 28, days: 3 }] },
          ],
        },
      ],
      footerNote: 'Specimen — the customer, figures and approvers on this page are samples.',
      signatories: [
        // The author's slot, dated, with the contact lines every real
        // document prints under the name.
        { role: 'Prepared by', name: me.name, ...contact, at: new Date(Date.now() - 36 * 3600_000) },
        // A step that has signed, in the step's own name.
        { role: 'Technical review', name: me.name, at: new Date(Date.now() - 20 * 3600_000) },
        // A step still open: who may sign it, over "Pending".
        { role: 'Finance approval', name: 'Maria Santos or Juan dela Cruz' },
        // A step nobody can sign yet: the role alone, "Pending".
        { role: 'CEO approval' },
      ],
    });

    await audit({ entityType: 'pdf_specimen', entityId: 'specimen', action: 'EXPORTED', summary: `Printed the document specimen ${documentNumber}` }, req);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Specimen', author: currentUser(req).name, date: new Date() })));
    res.send(pdf);
  }),
);
