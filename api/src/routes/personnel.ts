import { Router } from 'express';
import { prisma } from '../prisma';
import { handler, badRequest, forbidden } from '../http/kit';
import { authenticate, requireAny, currentUser } from '../auth/middleware';
import type { ResolvedUser } from '../permissions/resolve';
import { manilaDayKey } from '../shared/day';
import { holidays } from '../shared/holidays';
import { hrSettings } from '../shared/hr';
import { cutoffFor, daysOf, dtrDay, type CutoffRule, type DtrDay } from '../shared/records';
import { maskPrivate } from '../shared/activities';
import { statusLabel } from '../shared/pdf';

/**
 * G-HR › PERSONNEL OVERVIEW (2026-12-03, the owner's call: "Team Leader can
 * view attendance, leave, calendar, C.A. — downline; upline can view
 * attendance; same view as the help ticket where you can select person").
 *
 * One page over records G-HR, the calendar and G-FIN already keep — nothing
 * is stored. WHO is one function, `downlineOf()`:
 *  - everyone under the viewer in the "Reports to" chain, every level down
 *    (the UPLINE's view: their attendance);
 *  - a Team Leader (role `team_leader`) also everyone on their own team, and
 *    sees each person's leave, calendar and cash advances beside the
 *    attendance (`full`);
 *  - the CEO / President and a super admin: everyone active, in full.
 * Anyone else gets a 403 for a person not in their downline.
 */
export const personnelRoutes = Router();
personnelRoutes.use(authenticate);

const RIGHT = 'ghr.personnel_overview.view_own';
const MAX_PEOPLE = 30;
const MAX_DAYS = 62;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

interface Downline {
  /** Whether the viewer sees leave, calendar and cash advances too. */
  full: boolean;
  /** userId → how they are the viewer's: a level down the "Reports to" chain, else on the team. */
  people: Map<string, { depth: number | null; team: boolean }>;
}

export async function downlineOf(me: ResolvedUser): Promise<Downline> {
  const everyone = me.isSuperAdmin || me.roleKeys.includes('ceo');
  const full = everyone || me.roleKeys.includes('team_leader');
  const users = await prisma.user.findMany({ where: { isActive: true, isExternal: false }, select: { id: true, supervisorId: true } });
  const people = new Map<string, { depth: number | null; team: boolean }>();
  // Down the "Reports to" chain, level by level (a loop in the data stops at a seen id).
  const under = new Map<string, string[]>();
  for (const u of users) if (u.supervisorId) under.set(u.supervisorId, [...(under.get(u.supervisorId) ?? []), u.id]);
  let level = [me.id];
  for (let depth = 1; level.length && depth <= 12; depth++) {
    const next: string[] = [];
    for (const id of level) {
      for (const child of under.get(id) ?? []) {
        if (child === me.id || people.has(child)) continue;
        people.set(child, { depth, team: false });
        next.push(child);
      }
    }
    level = next;
  }
  if (me.roleKeys.includes('team_leader')) {
    for (const id of me.teamMemberIds) {
      if (id === me.id) continue;
      const had = people.get(id);
      people.set(id, { depth: had?.depth ?? null, team: true });
    }
  }
  if (everyone) for (const u of users) if (u.id !== me.id && !people.has(u.id)) people.set(u.id, { depth: null, team: false });
  return { full, people };
}

/** The people the viewer may pick, with their team and picture — the help ticket picker's list. */
personnelRoutes.get(
  '/people',
  requireAny(RIGHT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const { full, people } = await downlineOf(me);
    const rows = await prisma.user.findMany({
      where: { id: { in: [...people.keys()] } },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        position: true,
        photoPath: true,
        supervisor: { select: { name: true } },
        employee: { select: { id: true, industry: { select: { code: true, name: true } } } },
      },
    });
    res.json({
      full,
      people: rows.map((u) => {
        const how = people.get(u.id)!;
        return {
          id: u.id,
          name: u.name,
          position: u.position,
          photoPath: u.photoPath,
          reportsTo: u.supervisor?.name ?? null,
          team: u.employee?.industry ?? null,
          hasEmployee: !!u.employee,
          direct: how.depth === 1,
          depth: how.depth,
          onTeam: how.team,
        };
      }),
    });
  }),
);

/**
 * The chosen people over a range of Manila days (the current cutoff by
 * default, 62 days at most): attendance for everyone in the viewer's
 * downline; leave, calendar and cash advances for a Team Leader's.
 */
personnelRoutes.get(
  '/overview',
  requireAny(RIGHT),
  handler(async (req, res) => {
    const me = currentUser(req);
    const ids = String(req.query.userIds ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const unique = [...new Set(ids)];
    if (!unique.length) throw badRequest('Choose at least one person');
    if (unique.length > MAX_PEOPLE) throw badRequest(`Choose ${MAX_PEOPLE} people at most`);
    const { full, people } = await downlineOf(me);
    const outside = unique.filter((id) => !people.has(id));
    if (outside.length) throw forbidden('You can view only the people under you');

    const settings = await hrSettings();
    const rule: CutoffRule = { mode: settings.cutoffMode, firstEnds: settings.cutoffFirstEnds };
    const now = new Date();
    const today = manilaDayKey(now);
    const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const cutoff = cutoffFor(today, rule);
    const fromKey = isDay(req.query.from) ? req.query.from : cutoff.from;
    const toKey = isDay(req.query.to) ? req.query.to : cutoff.to;
    if (fromKey > toKey) throw badRequest('The range ends before it starts');
    const span = daysOf(fromKey, toKey);
    if (span.length > MAX_DAYS) throw badRequest(`Choose ${MAX_DAYS} days at most`);
    const from = new Date(`${fromKey}T00:00:00Z`);
    const to = new Date(`${toKey}T00:00:00Z`);
    // Timestamps (the calendar): Manila midnight of the first day to the end of the last.
    const fromAt = new Date(`${fromKey}T00:00:00+08:00`);
    const toAt = new Date(`${toKey}T23:59:59.999+08:00`);

    const users = await prisma.user.findMany({
      where: { id: { in: unique } },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        position: true,
        photoPath: true,
        employee: { select: { id: true, dateHired: true, workWeek: true, industry: { select: { code: true, name: true } } } },
      },
    });
    const employeeIds = users.map((u) => u.employee?.id).filter((x): x is string => !!x);

    const [punches, approvedLeave, holidayList] = await Promise.all([
      prisma.attendance.findMany({ where: { employeeId: { in: employeeIds }, date: { gte: from, lte: to } } }),
      prisma.leaveRequest.findMany({
        where: { employeeId: { in: employeeIds }, status: 'APPROVED', startDate: { lte: to }, endDate: { gte: from } },
        select: { employeeId: true, startDate: true, endDate: true, leaveType: { select: { name: true } } },
      }),
      holidays(),
    ]);
    const holidayByDay = new Map(holidayList.map((h) => [h.date, h.name]));

    const attendance = users.map((u) => {
      const emp = u.employee;
      if (!emp) return { userId: u.id, employee: false, days: [] as DtrDay[], totals: null };
      const byDay = new Map(punches.filter((p) => p.employeeId === emp.id).map((p) => [day(p.date)!, p]));
      const leaveByDay = new Map<string, string>();
      for (const l of approvedLeave.filter((l) => l.employeeId === emp.id)) {
        for (const k of daysOf(day(l.startDate)!, day(l.endDate)!)) leaveByDay.set(k, l.leaveType.name);
      }
      const days = span.map((date) =>
        dtrDay({ date, today, now, punch: byDay.get(date) ?? null, holiday: holidayByDay.get(date) ?? null, leave: leaveByDay.get(date) ?? null, hired: day(emp.dateHired), workWeek: emp.workWeek }),
      );
      return {
        userId: u.id,
        employee: true,
        days,
        totals: {
          present: days.filter((d) => ['PRESENT', 'LATE', 'HALF_DAY', 'OPEN'].includes(d.status)).length,
          late: days.filter((d) => d.lateMinutes > 0).length,
          lateMinutes: days.reduce((t, d) => t + d.lateMinutes, 0),
          undertimeMinutes: days.reduce((t, d) => t + d.undertimeMinutes, 0),
          workedMinutes: days.reduce((t, d) => t + d.workedMinutes, 0),
          absent: days.filter((d) => d.status === 'ABSENT').length,
          onLeave: days.filter((d) => d.status === 'ON_LEAVE').length,
          noClockOut: days.filter((d) => d.timeIn && !d.timeOut && !d.open).length,
        },
      };
    });

    const base = {
      full,
      range: { from: fromKey, to: toKey, cutoff },
      people: users.map((u) => ({ id: u.id, name: u.name, position: u.position, photoPath: u.photoPath, team: u.employee?.industry ?? null })),
      attendance,
    };
    if (!full) {
      res.json({ ...base, leave: null, calendar: null, cashAdvances: null });
      return;
    }

    const userOfEmployee = new Map(users.filter((u) => u.employee).map((u) => [u.employee!.id, u.id]));
    const [leave, activities, meetings, advances] = await Promise.all([
      prisma.leaveRequest.findMany({
        where: { employeeId: { in: employeeIds }, status: { not: 'DRAFT' }, startDate: { lte: to }, endDate: { gte: from } },
        orderBy: { startDate: 'asc' },
        select: {
          id: true,
          number: true,
          employeeId: true,
          status: true,
          startDate: true,
          startTime: true,
          endDate: true,
          endTime: true,
          days: true,
          reason: true,
          leaveType: { select: { name: true } },
        },
      }),
      prisma.salesActivity.findMany({
        where: {
          startsAt: { gte: fromAt, lte: toAt },
          OR: [{ assignedToId: { in: unique } }, { invitees: { some: { userId: { in: unique } } } }],
        },
        orderBy: { startsAt: 'asc' },
        take: 500,
        select: {
          id: true,
          subject: true,
          status: true,
          typeKey: true,
          type: true,
          startsAt: true,
          durationMinutes: true,
          allDay: true,
          isPrivate: true,
          location: true,
          assignedToId: true,
          createdById: true,
          invitees: { select: { userId: true, response: true } },
          customer: { select: { name: true } },
        },
      }),
      prisma.meeting.findMany({
        where: {
          startsAt: { gte: fromAt, lte: toAt },
          OR: [{ organizerId: { in: unique } }, { invitees: { some: { userId: { in: unique } } } }],
        },
        orderBy: { startsAt: 'asc' },
        take: 500,
        select: {
          id: true,
          number: true,
          title: true,
          status: true,
          startsAt: true,
          endsAt: true,
          location: true,
          organizerId: true,
          invitees: { select: { userId: true, response: true } },
        },
      }),
      prisma.cashAdvance.findMany({
        where: {
          requestedById: { in: unique },
          status: { notIn: ['DRAFT', 'CANCELLED'] },
          OR: [{ status: { in: ['PENDING_APPROVAL', 'APPROVED', 'RELEASED', 'REFUND_DUE'] } }, { requestDate: { gte: from, lte: to } }],
        },
        orderBy: { requestDate: 'desc' },
        select: {
          id: true,
          number: true,
          status: true,
          requestedById: true,
          requestDate: true,
          purpose: true,
          amount: true,
          amountReleased: true,
          amountSpent: true,
          amountRefunded: true,
          repayable: true,
          job: { select: { number: true, name: true } },
        },
      }),
    ]);

    const chosen = new Set(unique);
    const calendar = [
      ...activities.map((raw) => {
        const a = maskPrivate({ ...raw, lead: null, quotation: null, contact: null, job: null }, me);
        const end = new Date(raw.startsAt.getTime() + raw.durationMinutes * 60_000);
        return {
          id: a.id,
          kind: 'activity' as const,
          title: a.subject,
          type: a.masked ? null : (raw.typeKey ?? raw.type),
          status: raw.status,
          startsAt: raw.startsAt.toISOString(),
          endsAt: end.toISOString(),
          allDay: raw.allDay,
          where: a.masked ? null : (a.customer?.name ?? a.location ?? null),
          masked: !!a.masked,
          userIds: [raw.assignedToId, ...raw.invitees.map((i) => i.userId)].filter((id) => chosen.has(id)),
        };
      }),
      ...meetings.map((m) => ({
        id: m.id,
        kind: 'meeting' as const,
        title: `${m.number} — ${m.title}`,
        type: 'MEETING',
        status: m.status,
        startsAt: m.startsAt.toISOString(),
        endsAt: m.endsAt.toISOString(),
        allDay: false,
        where: m.location,
        masked: false,
        userIds: [...new Set([m.organizerId, ...m.invitees.map((i) => i.userId)])].filter((id) => chosen.has(id)),
      })),
    ].sort((a, b) => a.startsAt.localeCompare(b.startsAt));

    res.json({
      ...base,
      leave: leave.map((l) => ({
        id: l.id,
        number: l.number,
        userId: userOfEmployee.get(l.employeeId) ?? null,
        type: l.leaveType.name,
        status: l.status,
        statusLabel: statusLabel(l.status),
        startDate: day(l.startDate),
        startTime: l.startTime,
        endDate: day(l.endDate),
        endTime: l.endTime,
        days: Number(l.days),
        reason: l.reason,
      })),
      calendar,
      cashAdvances: advances.map((a) => {
        const released = Number(a.amountReleased);
        const back = Number(a.amountRefunded) + (a.repayable ? 0 : Number(a.amountSpent));
        return {
          id: a.id,
          number: a.number,
          userId: a.requestedById,
          status: a.status,
          statusLabel: a.repayable && a.status === 'RELEASED' ? 'Repaying' : statusLabel(a.status),
          requestDate: day(a.requestDate),
          purpose: a.purpose,
          project: a.job ? `${a.job.number} — ${a.job.name}` : null,
          amount: Number(a.amount),
          released,
          settled: back,
          balance: ['RELEASED', 'REFUND_DUE'].includes(a.status) ? Math.max(0, Math.round((released - back) * 100) / 100) : 0,
          repayable: a.repayable,
        };
      }),
    });
  }),
);
