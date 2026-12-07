import { Router } from 'express';
import { z } from 'zod';
import { Prisma, EmploymentType } from '@prisma/client';
import { prisma } from '../prisma';
import { TAX_STATUS_CODES } from '../shared/records';
import { PAY_BASES } from '../shared/payroll';
import {
  handler,
  parseBody,
  listQuery,
  listResult,
  orderBy,
  idsFilter,
  notFound,
  conflict,
  badRequest,
  forbidden,
  type ListQuery,
} from '../http/kit';
import { authenticate, require_, requireAny, currentUser } from '../auth/middleware';
import { audit } from '../shared/audit';
import { deletePhotoIfUnused, dropAccountPhotoFromSamples } from '../shared/faceSamples';
import { deleteAttachment, deleteAttachmentsOf, registerAttachmentGuard } from '../shared/attachments';
import { nextNumber, setCounter, type CounterMove } from '../shared/numbering';
import { can, type ResolvedUser } from '../permissions/resolve';
import { requireView, requireEdit, ownOnly, assertCanView, assertCanEdit, mayEdit, editScope } from '../shared/ownScope';
import { positionFields, setEmployeePosition, setExtraPositions } from '../shared/plantilla';
import { MAX_ROLES, tooManyRoles } from '../shared/roleRev1';
import { sweepSeparations } from '../shared/clearance';
import { createLogin, defaultRoleIds, deliverLink, personName, syncLoginFromEmployee } from '../shared/accounts';
import { celebrationsBetween } from '../shared/celebrations';
import { renderDocument, formatShortDate, statusLabel } from '../shared/pdf';
import { LIST_CAP, choice, listReference, sendListPdf } from '../shared/listPaper';

// ════════════════════════════════════════════════════════════════════
//  EMPLOYEES
// ════════════════════════════════════════════════════════════════════

export const employeeRoutes = Router();
employeeRoutes.use(authenticate);

/**
 * Pay data is stripped unless the caller holds ghr.employee_rates.view_all.
 *
 * Done on the way OUT of the API rather than by hiding fields in the UI — a
 * project manager listing employees must not receive salaries in the JSON and
 * simply not see them rendered.
 */
/** What Employees › Edit Own changes on one's own record (2026-10-18). */
const OWN_EDITABLE = ['firstName', 'lastName', 'middleName', 'suffix', 'mobile', 'personalEmail', 'address', 'birthDate', 'emergencyContactName', 'emergencyContactPhone'];

const RATE_FIELDS = [
  'dailyRate',
  'burdenMultiplier',
  'sssNo',
  'philhealthNo',
  'pagibigNo',
  'tin',
  // Payroll (2026-12-03): the pay basis, the monthly salary and the allowances.
  'payBasis',
  'monthlyRate',
  'allowances',
] as const;

function stripRates<T extends Record<string, unknown>>(row: T, allowed: boolean): T {
  if (allowed) return row;
  const out = { ...row };
  for (const f of RATE_FIELDS) delete out[f];
  return out;
}

/**
 * Whose pay data the caller may read (2026-10-18): View All reads every
 * employee's; View Own only the employee record linked to their own login —
 * never a colleague's, whatever else they hold.
 */
function seesRatesOf(me: ResolvedUser, employeeUserId: string | null): boolean {
  if (can(me, 'ghr.employee_rates.view_all')) return true;
  return !!employeeUserId && employeeUserId === me.id && can(me, 'ghr.employee_rates.view_own');
}

/** And whose the caller may change — Edit All, or Edit Own on their own record. */
function setsRatesOf(me: ResolvedUser, employeeUserId: string | null): boolean {
  return mayEdit(me, 'ghr', 'employee_rates', !!employeeUserId && employeeUserId === me.id, employeeUserId);
}

/**
 * "Own" on the employee register (2026-10-18) is the caller's own employee
 * record — the one linked to their login. View Own lists that one row and
 * opens no other; Edit Own changes that one alone.
 */
const myRecord = (me: ResolvedUser): Prisma.EmployeeWhereInput => ({ userId: me.id });
/** The records of these logins — View Own reads one's own, View Team the team's (2026-10-19). */
const myRecords = (ids: string[]): Prisma.EmployeeWhereInput => ({ userId: { in: ids } });

function decimalsToNumbers(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  if (out.dailyRate != null) out.dailyRate = Number(out.dailyRate);
  if (out.burdenMultiplier != null) out.burdenMultiplier = Number(out.burdenMultiplier);
  if (out.monthlyRate != null) out.monthlyRate = Number(out.monthlyRate);
  if (Array.isArray(out.allowances)) {
    out.allowances = (out.allowances as { amount: unknown }[]).map((a) => ({ ...a, amount: Number(a.amount) }));
  }
  return out;
}

/**
 * The employee list's where-builder — the register's rows and its printed
 * twin read the same set; `?ids=` narrows to the rows ticked.
 */
function employeeListWhere(q: ListQuery): Prisma.EmployeeWhereInput {
  const where: Prisma.EmployeeWhereInput = {};
  if (q.search) {
    where.OR = [
      { firstName: { contains: q.search, mode: 'insensitive' } },
      { lastName: { contains: q.search, mode: 'insensitive' } },
      { employeeNo: { contains: q.search, mode: 'insensitive' } },
      { position: { contains: q.search, mode: 'insensitive' } },
    ];
  }
  const f = q.filters;
  if (f.isActive) where.isActive = f.isActive === 'true';
  // The team: an industry id, or `none` for nobody assigned yet.
  if (f.industryId === 'none') where.industryId = null;
  else if (f.industryId) where.industryId = f.industryId;
  // Checked against the enum's values: an unknown type ('toString' included)
  // is a 400 naming the choices, never a 500 from the database.
  const employmentType = choice(f.employmentType, EmploymentType, 'Employment type');
  if (employmentType) where.employmentType = employmentType;
  // `none` = unclassified: an active employee with no plantilla position.
  if (f.positionId === 'none') where.positionId = null;
  // A position also held counts as held (2026-10-19).
  else if (f.positionId) {
    where.AND = [
      ...((where.AND as Prisma.EmployeeWhereInput[] | undefined) ?? []),
      { OR: [{ positionId: f.positionId }, { extraPositions: { some: { positionId: f.positionId } } }] },
    ];
  }
  // `?login=none`: an active employee with no G-CORE login yet (2026-10-16,
  // Admin › Users' Unlinked card links here); `yes` the rest.
  const login = choice(f.login, { none: 'none', yes: 'yes' }, 'Login');
  if (login === 'none') where.userId = null;
  if (login === 'yes') where.userId = { not: null };
  // `?number=none`: a person with no employee number yet (2026-10-18, the
  // numbers cleared for the owner's scheme) — no `{EMP}` number is issued
  // in their name until one is typed; `yes` the rest.
  const number = choice(f.number, { none: 'none', yes: 'yes' }, 'Employee number');
  if (number === 'none') where.employeeNo = null;
  if (number === 'yes') where.employeeNo = { not: null };
  const ids = idsFilter(f.ids);
  if (ids) where.id = { in: ids };
  return where;
}

const EMPLOYEE_SORTS = ['employeeNo', 'lastName', 'dateHired', 'createdAt'];

employeeRoutes.get(
  '/',
  requireView('ghr', 'employees'),
  handler(async (req, res) => {
    // Sweep-on-read: anyone past their separation date drops out here.
    await sweepSeparations();
    const me = currentUser(req);
    const q = listQuery(req);
    const where = ownOnly(me, 'ghr', 'employees', employeeListWhere(q), myRecords);

    const [rows, total] = await Promise.all([
      prisma.employee.findMany({
        where,
        include: {
          positionRef: { select: { id: true, code: true, title: true } },
        extraPositions: {
          orderBy: { sortOrder: 'asc' },
          select: { position: { select: { id: true, code: true, title: true } } },
        },
          industry: { select: { id: true, code: true, name: true } },
          user: { select: { id: true, email: true, isActive: true, invitePending: true } },
        },
        orderBy: orderBy(q, EMPLOYEE_SORTS, {
          lastName: 'asc',
        }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.employee.count({ where }),
    ]);
    // The people still without a number (the card over the list), under the
    // register as a whole — a tile equals the list it opens (`?number=none`).
    const withoutNumber = await prisma.employee.count({
      where: ownOnly(me, 'ghr', 'employees', { employeeNo: null, isActive: true }, myRecords),
    });

    res.json({
      summary: { withoutNumber },
      ...listResult(
        rows.map((r) => ({
          ...stripRates(decimalsToNumbers(r) as typeof r, seesRatesOf(me, r.userId)),
          canEdit: mayEdit(me, 'ghr', 'employees', r.userId === me.id, r.userId),
        })),
        total,
        q,
      ),
    });
  }),
);

/**
 * The employee register on paper — the list as filtered (or the rows
 * ticked), through `employeeListWhere`, so the paper is the screen it was
 * printed off. NEVER the pay data, whoever prints it: the select names the
 * columns it prints and nothing else, so a daily rate, a burden or a
 * statutory number cannot reach the page even for a holder of
 * `ghr.employee_rates.view_all` — a printed list travels further than a
 * screen. Declared above `/:id`, or that route swallows it.
 */
employeeRoutes.get(
  '/pdf',
  requireView('ghr', 'employees'),
  handler(async (req, res) => {
    await sweepSeparations();
    const q = listQuery(req);
    const me = currentUser(req);
    const where = ownOnly(me, 'ghr', 'employees', employeeListWhere(q), myRecords);
    const f = q.filters;
    const [rows, count, team, position] = await Promise.all([
      prisma.employee.findMany({
        where,
        select: {
          employeeNo: true,
          firstName: true,
          middleName: true,
          lastName: true,
          position: true,
          positionId: true,
          employmentType: true,
          dateHired: true,
          isActive: true,
          positionRef: { select: { title: true } },
          industry: { select: { code: true, name: true } },
          user: { select: { email: true, invitePending: true } },
        },
        orderBy: orderBy(q, EMPLOYEE_SORTS, { lastName: 'asc' }),
        take: LIST_CAP,
      }),
      prisma.employee.count({ where }),
      f.industryId && f.industryId !== 'none'
        ? prisma.industry.findUnique({ where: { id: f.industryId }, select: { name: true } })
        : null,
      f.positionId && f.positionId !== 'none'
        ? prisma.position.findUnique({ where: { id: f.positionId }, select: { title: true } })
        : null,
    ]);

    const reference = listReference(count, rows.length, ['employee', 'employees'], [
      q.search && `search "${q.search}"`,
      f.isActive && (f.isActive === 'true' ? 'active' : 'inactive'),
      f.industryId && (f.industryId === 'none' ? 'no team yet' : `team ${team?.name ?? 'not found'}`),
      f.employmentType && `type ${statusLabel(f.employmentType)}`,
      f.positionId && (f.positionId === 'none' ? 'no plantilla position' : `position ${position?.title ?? 'not found'}`),
      f.number && (f.number === 'none' ? 'no employee number yet' : 'with an employee number'),
      f.login && (f.login === 'none' ? 'no login yet' : 'with a login'),
      f.ids && 'the rows selected',
    ]);

    // Seven columns: landscape (rule 6).
    const pdf = await renderDocument({
      title: 'Employees',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Name', 'Team', 'Type', 'Hired', 'Login', 'Status'],
          rows: rows.map((e) => {
            const initial = e.middleName?.trim()?.[0];
            const post = e.positionRef?.title ?? e.position;
            return [
              e.employeeNo ?? '—',
              {
                title: `${e.lastName}, ${e.firstName}${initial ? ` ${initial}.` : ''}`,
                body: post ? `${post}${!e.positionId ? ' · unclassified' : ''}` : undefined,
              },
              e.industry?.code ?? '—',
              statusLabel(e.employmentType),
              e.dateHired ? formatShortDate(e.dateHired) : '—',
              e.user ? { title: e.user.email, body: e.user.invitePending ? 'Invited' : undefined } : 'None',
              e.isActive ? 'Active' : 'Inactive',
            ];
          }),
        },
      ],
    });
    await audit(
      { entityType: 'employee', entityId: 'list', action: 'EXPORTED', summary: `Exported the employee list as PDF (${rows.length} employee(s))` },
      req,
    );
    sendListPdf(res, pdf, 'employees.pdf');
  }),
);

/**
 * Birthdays and work anniversaries in a window of days (2026-10-08): the
 * sales calendar's People layer and My Work read it. For anyone signed in —
 * the owner's call: a colleague's birthday, age and years with the company
 * are the office's to know — names, days and years only, nothing else off
 * the record. Above `/:id`, like `/lookup`.
 */
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
employeeRoutes.get(
  '/celebrations',
  handler(async (req, res) => {
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? from);
    const isDay = (v: string) => DAY_KEY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
    if (!isDay(from) || !isDay(to)) throw badRequest('from and to are days written YYYY-MM-DD');
    if (to < from) throw badRequest('from is after to');
    const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (span > 366) throw badRequest('At most a year at a time');
    res.json({ from, to, celebrations: await celebrationsBetween(from, to) });
  }),
);

/**
 * Naming a colleague — as a trainee, an evaluation subject or a leaver — is not
 * the same right as reading the employee register, so the pickers on those
 * screens come here rather than to the list. Names and posts only: no pay
 * data, no user id. Must sit above `/:id` or that route swallows it.
 */
employeeRoutes.get(
  '/lookup',
  requireAny(
    'ghr.employees.view_all',
    // Admin › Users' "an employee already on the register" branch is offered
    // on edit_all (2026-10-10), and whoever may change every employee may
    // surely list them — without this the branch could name nobody.
    'ghr.employees.edit_all',
    'ghr.training_sessions.create',
    'ghr.training_sessions.edit_all',
    'ghr.evaluations.create',
    'ghr.clearances.create',
    // Issuing a company asset names its holder (2026-10-21).
    'ghr.assets.create',
    'ghr.assets.edit_own',
    'ghr.assets.edit_all',
  ),
  handler(async (req, res) => {
    const term = String(req.query.q ?? '').trim();
    const where: Prisma.EmployeeWhereInput = {};
    if (req.query.active === 'true') where.isActive = true;
    if (req.query.active === 'false') where.isActive = false;
    if (term) {
      where.OR = [
        { firstName: { contains: term, mode: 'insensitive' } },
        { lastName: { contains: term, mode: 'insensitive' } },
        { employeeNo: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await prisma.employee.findMany({
      where,
      select: {
        id: true,
        employeeNo: true,
        firstName: true,
        lastName: true,
        position: true,
        employmentType: true,
        userId: true,
        industry: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      take: 50,
    });

    res.json(
      rows.map(({ userId, ...r }) => ({ ...r, hasUser: userId != null })),
    );
  }),
);

employeeRoutes.get(
  '/:id',
  requireView('ghr', 'employees'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const employee = await prisma.employee.findUnique({
      where: { id: req.params.id },
      include: {
        positionRef: { select: { id: true, code: true, title: true } },
        extraPositions: {
          orderBy: { sortOrder: 'asc' },
          select: { position: { select: { id: true, code: true, title: true } } },
        },
        industry: { select: { id: true, code: true, name: true } },
        user: {
          select: {
            id: true,
            email: true,
            isActive: true,
            invitePending: true,
            supervisor: { select: { id: true, name: true } },
          },
        },
        allowances: { orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, amount: true, taxable: true } },
      },
    });
    if (!employee) throw notFound('Employee not found');
    const isMine = employee.userId === me.id;
    assertCanView(me, 'ghr', 'employees', isMine, employee.userId);
    const seeRates = seesRatesOf(me, employee.userId);

    res.json({
      ...stripRates(decimalsToNumbers(employee) as typeof employee, seeRates),
      canSeeRates: seeRates,
      // What the page may offer (2026-10-18): Modify, and the pay fields in it.
      canEdit: mayEdit(me, 'ghr', 'employees', isMine, employee.userId),
      canEditRates: setsRatesOf(me, employee.userId),
      // Filled by Phase 6.
      attendance: [],
      leaveRequests: [],
      overtimeRequests: [],
    });
  }),
);

const EMPLOYMENT_TYPES = [
  'REGULAR',
  'PROBATIONARY',
  'PROJECT_BASED',
  'CONTRACTUAL',
  'PART_TIME',
  'TRAINEE',
] as const;

const employeeSchema = z.object({
  employeeNo: z.string().trim().optional(),
  firstName: z.string().trim().min(1, 'First name is required'),
  lastName: z.string().trim().min(1, 'Last name is required'),
  middleName: z.string().trim().optional().nullable(),
  suffix: z.string().trim().optional().nullable(),
  userId: z.string().optional().nullable(),
  // No departmentId (2026-10-19, the owner's call: the department is gone
  // everywhere — the team is the one grouping). A sent one is stripped.
  /** The industry team (Utilities, Healthcare…) — an Industry row. */
  industryId: z.string().optional().nullable(),
  position: z.string().trim().optional().nullable(),
  /** The plantilla slot; when set, `position` mirrors its title (shared/plantilla.ts). */
  positionId: z.string().optional().nullable(),
  /** Positions also held beside the main one (2026-10-19), replaced whole. */
  extraPositionIds: z.array(z.string()).max(10).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).default('REGULAR'),
  dateHired: z.string().optional().nullable(),
  dateRegularized: z.string().optional().nullable(),
  dateSeparated: z.string().optional().nullable(),
  // End of the current probationary or training period.
  periodEndDate: z.string().optional().nullable(),
  mobile: z.string().trim().optional().nullable(),
  personalEmail: z.string().trim().email('Enter a valid email').optional().nullable().or(z.literal('')),
  address: z.string().trim().optional().nullable(),
  birthDate: z.string().optional().nullable(),
  emergencyContactName: z.string().trim().optional().nullable(),
  emergencyContactPhone: z.string().trim().optional().nullable(),
  dailyRate: z.number().nonnegative().optional().nullable(),
  burdenMultiplier: z.number().min(1, 'A burden multiplier is at least 1.0').max(5).optional().nullable(),
  sssNo: z.string().trim().optional().nullable(),
  philhealthNo: z.string().trim().optional().nullable(),
  pagibigNo: z.string().trim().optional().nullable(),
  tin: z.string().trim().optional().nullable(),
  /** Payroll (2026-12-03): how the person is paid, and a monthly salary. */
  payBasis: z.enum(PAY_BASES).optional().nullable(),
  monthlyRate: z.number().nonnegative().optional().nullable(),
  /** The allowances paid each cutoff, replaced whole when sent. */
  allowances: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Name the allowance').max(80),
        amount: z.number().nonnegative('An allowance is not below zero'),
        taxable: z.boolean().default(false),
      }),
    )
    .max(20)
    .optional(),
  /** The BIR tax status (2026-10-20) — HR's, never Edit Own's. */
  taxStatus: z.enum(TAX_STATUS_CODES).optional().nullable(),
  /** Monday to Saturday, or Monday to Friday (payroll push 3) — HR's. */
  workWeek: z.enum(['MON_SAT', 'MON_FRI']).optional(),
  isActive: z.boolean().default(true),
  notes: z.string().optional().nullable(),
});

/**
 * The G-CORE login made with the employee — "one creation": HR saves the
 * person and their sign-in together, and the invitation goes out. Making a
 * login is the administrator's right (admin.users.create), so a form without
 * it saves the person and leaves the login to an administrator.
 */
const loginSchema = z.object({
  email: z.string().trim().email('Enter the email they will sign in with'),
  /** Defaults to the self-service Employee role. */
  roleIds: z.array(z.string()).optional(),
  supervisorId: z.string().optional().nullable(),
  /** Set a password now instead of inviting them to choose one. */
  password: z.string().min(8, 'Use at least 8 characters').max(128, 'Use at most 128 characters').optional().nullable(),
});

const createEmployeeSchema = employeeSchema.extend({ login: loginSchema.optional().nullable() });

const fullName = personName;

function asDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw badRequest(`"${value}" is not a valid date`);
  return d;
}

/** Rate fields are only accepted from someone allowed to set them. */
function rateData(
  body: z.infer<typeof employeeSchema> | Partial<z.infer<typeof employeeSchema>>,
  allowed: boolean,
) {
  if (!allowed) return {};
  const out: Record<string, unknown> = {};
  if (body.dailyRate !== undefined) {
    out.dailyRate = body.dailyRate != null ? new Prisma.Decimal(body.dailyRate) : null;
  }
  if (body.burdenMultiplier !== undefined) {
    out.burdenMultiplier =
      body.burdenMultiplier != null ? new Prisma.Decimal(body.burdenMultiplier) : null;
  }
  for (const f of ['sssNo', 'philhealthNo', 'pagibigNo', 'tin'] as const) {
    if (body[f] !== undefined) out[f] = body[f] || null;
  }
  if (body.payBasis !== undefined) out.payBasis = body.payBasis || null;
  if (body.monthlyRate !== undefined) {
    out.monthlyRate = body.monthlyRate != null ? new Prisma.Decimal(body.monthlyRate) : null;
  }
  return out;
}

/**
 * The allowances (2026-12-03, Payroll), replaced whole in the save's
 * transaction — sent only by someone who may set the person's pay.
 */
async function writeAllowances(
  tx: Prisma.TransactionClient,
  employeeId: string,
  list: { name: string; amount: number; taxable: boolean }[] | undefined,
  allowed: boolean,
): Promise<boolean> {
  if (!allowed || list === undefined) return false;
  await tx.employeeAllowance.deleteMany({ where: { employeeId } });
  if (list.length) {
    await tx.employeeAllowance.createMany({
      data: list.map((a, i) => ({
        employeeId,
        name: a.name,
        amount: new Prisma.Decimal(a.amount),
        taxable: a.taxable,
        sortOrder: i,
      })),
    });
  }
  return true;
}

/**
 * A team is an Industry row that exists and is in use. One already on the
 * record may stay after it is deactivated — the PATCH only checks a change.
 */
async function teamId(tx: Prisma.TransactionClient, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const industry = await tx.industry.findUnique({ where: { id }, select: { isActive: true } });
  if (!industry) throw badRequest('That team (industry) does not exist', [{ field: 'industryId', message: 'Choose a team from the list' }]);
  if (!industry.isActive) throw badRequest('That team (industry) is switched off', [{ field: 'industryId', message: 'Choose an active team' }]);
  return id;
}

/**
 * The roles a new login starts with, each checked to exist — a 400 naming
 * the unknown one, where the foreign key used to answer with a 500 after the
 * employee was already written. `field` is the path the REQUEST has: the
 * login is nested on `POST /employees` and the whole body on `/:id/login`,
 * and an error box that highlights by field must find the right box.
 */
async function checkRoleIds(
  tx: Prisma.TransactionClient,
  roleIds: string[] | undefined,
  field: 'login.roleIds' | 'roleIds',
): Promise<string[]> {
  const ids = [...new Set(roleIds ?? [])];
  if (!ids.length) return defaultRoleIds(tx);
  const tooMany = tooManyRoles(ids.length);
  if (tooMany) throw badRequest(tooMany, [{ field, message: `${MAX_ROLES} roles at most` }]);
  const found = await tx.role.findMany({ where: { id: { in: ids } }, select: { id: true } });
  const known = new Set(found.map((r) => r.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) {
    throw badRequest(`Unknown role${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, [
      { field, message: 'Choose roles from the list' },
    ]);
  }
  return ids;
}

/**
 * The same rule for the two other references a creation carries (2026-10-10):
 * an unknown "Reports to" is a 400 naming the field, checked before the
 * person is written, where the foreign key answered 500. The web cannot send
 * one (PersonSelect), but a script can.
 */
async function checkSupervisorId(
  tx: Prisma.TransactionClient,
  id: string | null | undefined,
  field: 'login.supervisorId' | 'supervisorId',
): Promise<string | null> {
  if (!id) return null;
  if (!(await tx.user.findUnique({ where: { id }, select: { id: true } }))) {
    throw badRequest('That "Reports to" login does not exist', [{ field, message: 'Choose someone from the list' }]);
  }
  return id;
}

/**
 * The login mirrors its employee's number (`User.employeeNo` — the `{EMP}`
 * in their quotation numbers, and what the face clock reads). The column is
 * unique on User too. Until 2026-10-16 a number an older login still carried
 * was silently left off the new login; now it is a 409 naming that login, so
 * somebody links or fixes it — a login without its number reads `000` in
 * every quotation number it raises.
 */
async function mirrorEmployeeNo(tx: Prisma.TransactionClient, employeeNo: string | null): Promise<string | null> {
  if (!employeeNo) return null;
  const taken = await tx.user.findUnique({ where: { employeeNo }, select: { email: true } });
  if (taken) {
    throw conflict(
      `Employee number "${employeeNo}" is already on the login ${taken.email} — link that login to this person instead, or change its number first`,
    );
  }
  return employeeNo;
}

employeeRoutes.post(
  '/',
  require_('ghr.employees.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(createEmployeeSchema, req.body);
    const maySetRates = can(me, 'ghr.employee_rates.edit_all');
    // Refused before anything is written: no half-made person without their login.
    if (body.login && !can(me, 'admin.users.create')) {
      throw forbidden('Creating a G-CORE login needs admin.users.create — save the employee, and an administrator can invite them from their record');
    }
    if (body.login && body.userId) throw badRequest('Link an existing login or create a new one — not both');
    // The same rule as /:id/login: nobody signs in as someone who is not on the
    // active register. Refused before the transaction, so no employee is left.
    if (body.login && !body.isActive) {
      throw badRequest('An inactive employee cannot be given a login — save them active, or leave the login for later', [
        { field: 'isActive', message: 'Tick Active, or untick the login' },
      ]);
    }

    const { employee, login, counter } = await prisma.$transaction(async (tx) => {
      // The automatic number carries the year HIRED (`GTC-{SEQ}-{YY}`, the
      // owner's scheme of 2026-10-18); a number typed by hand moves the
      // series up to it, never down, so the next automatic one never repeats
      // a typed one (`setCounter`, raise — the quotation's rule).
      const employeeNo = body.employeeNo || (await nextNumber('employee', tx, { at: asDate(body.dateHired) ?? undefined }));
      if (await tx.employee.findUnique({ where: { employeeNo } })) {
        throw conflict(`Employee number "${employeeNo}" is already in use`);
      }
      const counter: CounterMove | null = body.employeeNo ? await setCounter('employee', employeeNo, tx, { mode: 'raise' }) : null;
      if (body.userId) {
        if (!(await tx.user.findUnique({ where: { id: body.userId }, select: { id: true } }))) {
          throw notFound('User not found');
        }
        const taken = await tx.employee.findUnique({ where: { userId: body.userId } });
        if (taken) throw conflict('That user account is already linked to another employee');
      }
      // Checked before the person is written: the login's email first.
      if (body.login) await assertLoginEmailFree(tx, body.login.email);
      const roleIds = body.login ? await checkRoleIds(tx, body.login.roleIds, 'login.roleIds') : [];
      const supervisorId = body.login ? await checkSupervisorId(tx, body.login.supervisorId, 'login.supervisorId') : null;

      const created = await tx.employee.create({
        data: {
          employeeNo,
          firstName: body.firstName,
          lastName: body.lastName,
          middleName: body.middleName || null,
          suffix: body.suffix || null,
          userId: body.userId || null,
          industryId: await teamId(tx, body.industryId),
          ...(await positionFields(tx, body.positionId, body.position)),
          employmentType: body.employmentType,
          dateHired: asDate(body.dateHired),
          dateRegularized: asDate(body.dateRegularized),
          dateSeparated: asDate(body.dateSeparated),
          periodEndDate: asDate(body.periodEndDate),
          mobile: body.mobile || null,
          personalEmail: body.personalEmail || null,
          address: body.address || null,
          birthDate: asDate(body.birthDate),
          emergencyContactName: body.emergencyContactName || null,
          emergencyContactPhone: body.emergencyContactPhone || null,
          taxStatus: body.taxStatus || null,
          ...(body.workWeek ? { workWeek: body.workWeek } : {}),
          isActive: body.isActive,
          notes: body.notes || null,
          ...rateData(body, maySetRates),
        },
      });
      await writeAllowances(tx, created.id, body.allowances, maySetRates);
      // An existing login linked here takes the record's identity (2026-10-16).
      if (!body.login) {
        if (created.userId) await syncLoginFromEmployee(tx, created.id);
        return { employee: created, login: null, counter };
      }

      // The login, in the same transaction: a refused email leaves no person behind.
      const login = await createLogin(
        tx,
        {
          email: body.login.email,
          name: fullName(created),
          password: body.login.password,
          roleIds,
          supervisorId,
          position: created.position,
          phone: created.mobile,
          employeeNo: await mirrorEmployeeNo(tx, created.employeeNo),
        },
        me.id,
      );
      const linked = await tx.employee.update({ where: { id: created.id }, data: { userId: login.user.id } });
      return { employee: linked, login, counter };
    });

    await audit(
      {
        entityType: 'employee',
        entityId: employee.id,
        action: 'CREATED',
        summary: `Created employee ${employee.employeeNo} — ${employee.firstName} ${employee.lastName}${login ? `, with the login ${login.user.email}` : ''}${counter && counter.after !== counter.before ? ' (the employee series continues from the typed number)' : ''}`,
        ...(counter ? { after: { counter } } : {}),
      },
      req,
    );
    if (login) {
      await audit(
        {
          entityType: 'user',
          entityId: login.user.id,
          action: 'CREATED',
          summary: `Created user ${login.user.email} with employee ${employee.employeeNo}${login.invite ? ' — invited' : ''}`,
        },
        req,
      );
    }
    const invite = login?.invite ? await deliverLink('INVITE', login.user, login.invite, me.name) : null;
    res.status(201).json({
      ...stripRates(decimalsToNumbers(employee) as typeof employee, maySetRates),
      login: login ? { user: login.user, invite } : null,
    });
  }),
);

/**
 * An email that is already somebody's login, said in words the person at the
 * form can act on (2026-10-13, the owner's report: "I can't add employee" —
 * the bare "Someone already uses that email address" named nobody and offered
 * nothing). A login with no employee record yet is LINKABLE: the 409 carries
 * it (`details[0].existingLogin`) so the form offers "Link … existing login"
 * instead of making a second account. One already on another employee's
 * record names that record — adding the person again would be a duplicate.
 * Checked before anything is written; `createLogin()` keeps its own check.
 */
async function assertLoginEmailFree(tx: Prisma.TransactionClient, rawEmail: string): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  const user = await tx.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, isActive: true, employee: { select: { id: true, employeeNo: true, firstName: true, lastName: true } } },
  });
  if (!user) return;
  const field = 'login.email';
  if (user.employee) {
    const who = `${user.employee.employeeNo} — ${user.employee.firstName} ${user.employee.lastName}`;
    const message = `${user.email} is already the G-CORE login of ${who} on the register. Open their record instead of adding them again, or use another email.`;
    throw conflict(message, [
      { field, message, existingLogin: { id: user.id, name: user.name, email: user.email, linkable: false, employeeId: user.employee.id, employeeNo: user.employee.employeeNo } },
    ]);
  }
  const message = `${user.email} is already the G-CORE login of ${user.name}${user.isActive ? '' : ' (switched off)'}, who has no employee record yet. Link this employee to that login instead of making a new one.`;
  throw conflict(message, [{ field, message, existingLogin: { id: user.id, name: user.name, email: user.email, linkable: true, isActive: user.isActive } }]);
}

/**
 * A login for someone already on the register — the employee HR added before
 * logins could be made here, or one who never had one. Same account, same
 * invitation as making them together.
 */
employeeRoutes.post(
  '/:id/login',
  require_('ghr.employees.edit_all'),
  handler(async (req, res) => {
    const me = currentUser(req);
    if (!can(me, 'admin.users.create')) {
      throw forbidden('Creating a G-CORE login needs admin.users.create — ask an administrator');
    }
    const body = parseBody(loginSchema, req.body);

    const made = await prisma.$transaction(async (tx) => {
      // The row is LOCKED first (2026-10-10, the expense claim's rule): two of
      // these at once both read "no login" otherwise, and the loser died on
      // User.employeeNo's unique index with a 500 — or, with the number held
      // by an older login, both passed and the first login was orphaned. The
      // second waits here until the first commits, reads the link it made and
      // is refused with the 409 the sequential case gives.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Employee" WHERE id = ${req.params.id} FOR UPDATE`;
      if (!locked.length) throw notFound('Employee not found');
      const employee = await tx.employee.findUnique({ where: { id: req.params.id } });
      if (!employee) throw notFound('Employee not found');
      if (employee.userId) throw conflict(`${employee.firstName} ${employee.lastName} already has a login`);
      if (!employee.isActive) throw badRequest('This employee is inactive — reactivate them before giving them a login');
      await assertLoginEmailFree(tx, body.email);
      const login = await createLogin(
        tx,
        {
          email: body.email,
          name: fullName(employee),
          password: body.password,
          roleIds: await checkRoleIds(tx, body.roleIds, 'roleIds'),
          supervisorId: await checkSupervisorId(tx, body.supervisorId, 'supervisorId'),
          position: employee.position,
          phone: employee.mobile,
          employeeNo: await mirrorEmployeeNo(tx, employee.employeeNo),
        },
        me.id,
      );
      // And the link is CLAIMED, never written over: the lock above decides
      // the race, this keeps an unconditional update from ever orphaning a
      // login should the lock be lost in a refactor.
      const claimed = await tx.employee.updateMany({ where: { id: employee.id, userId: null }, data: { userId: login.user.id } });
      if (claimed.count !== 1) throw conflict(`${employee.firstName} ${employee.lastName} already has a login`);
      return { employee, login };
    });

    await audit(
      {
        entityType: 'user',
        entityId: made.login.user.id,
        action: 'CREATED',
        summary: `Created user ${made.login.user.email} for employee ${made.employee.employeeNo}${made.login.invite ? ' — invited' : ''}`,
      },
      req,
    );
    // The register's own history says the person got their login (2026-10-10).
    await audit(
      {
        entityType: 'employee',
        entityId: made.employee.id,
        action: 'UPDATED',
        summary: `Linked the login ${made.login.user.email}`,
        after: { userId: made.login.user.id },
      },
      req,
    );
    const invite = made.login.invite ? await deliverLink('INVITE', made.login.user, made.login.invite, me.name) : null;
    res.status(201).json({ user: made.login.user, invite });
  }),
);

employeeRoutes.patch(
  '/:id',
  requireEdit('ghr', 'employees'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(employeeSchema.partial(), req.body);

    const before = await prisma.employee.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('Employee not found');
    // Edit Own (2026-10-18) changes the caller's own record alone. Every
    // rule below still holds for it — linking a login needs
    // admin.users.edit_all, the login mirrors what is written.
    assertCanEdit(me, 'ghr', 'employees', before.userId === me.id, before.userId);
    const maySetRates = setsRatesOf(me, before.userId);
    // Edit Own is self-service, never self-promotion: on one's own record it
    // changes the personal and contact details alone (and the pay fields only
    // where Employee Pay Rates › Edit Own lets them). The employment facts —
    // number, position, team, dates, status, login — stay HR's (Edit All).
    if (editScope(me, 'ghr', 'employees') !== 'all') {
      const allowed = new Set<string>([...OWN_EDITABLE, ...(maySetRates ? RATE_FIELDS : [])]);
      const refused = Object.keys(body).filter((k) => (body as Record<string, unknown>)[k] !== undefined && !allowed.has(k));
      if (refused.length) {
        throw forbidden(`On your own record you may change your personal and contact details only — not ${refused.join(', ')}`);
      }
    }

    if (body.employeeNo && body.employeeNo !== before.employeeNo) {
      if (await prisma.employee.findUnique({ where: { employeeNo: body.employeeNo } })) {
        throw conflict(`Employee number "${body.employeeNo}" is already in use`);
      }
    }
    if (body.userId) {
      const taken = await prisma.employee.findUnique({ where: { userId: body.userId } });
      if (taken && taken.id !== req.params.id) {
        throw conflict('That user account is already linked to another employee');
      }
    }
    // Linking or unlinking a login is an account decision as well as HR's
    // (2026-10-16): an unlinked login keeps no employee, and a linked one
    // takes the record's identity.
    if (body.userId !== undefined && (body.userId || null) !== before.userId && !can(me, 'admin.users.edit_all')) {
      throw forbidden('Linking or unlinking a login needs admin.users.edit_all');
    }

    const data: Record<string, unknown> = { ...rateData(body, maySetRates) };
    for (const f of [
      'employeeNo',
      'firstName',
      'lastName',
      'middleName',
      'suffix',
      'mobile',
      'personalEmail',
      'address',
      'emergencyContactName',
      'emergencyContactPhone',
      'taxStatus',
      'notes',
    ] as const) {
      if (body[f] !== undefined) data[f] = body[f] || null;
    }
    if (body.userId !== undefined) data.userId = body.userId || null;
    if (body.industryId !== undefined && body.industryId !== before.industryId) {
      data.industryId = await teamId(prisma, body.industryId);
    }
    if (body.employmentType !== undefined) data.employmentType = body.employmentType;
    if (body.workWeek !== undefined) data.workWeek = body.workWeek;
    if (body.isActive !== undefined) data.isActive = body.isActive;
    for (const f of [
      'dateHired',
      'dateRegularized',
      'dateSeparated',
      'periodEndDate',
      'birthDate',
    ] as const) {
      if (body[f] !== undefined) data[f] = asDate(body[f]);
    }

    let loginSynced: string[] = [];
    let extrasBefore: string[] | null = null;
    let counter: CounterMove | null = null;
    let allowancesChanged = false;
    const employee = await prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({ where: { id: req.params.id }, data });
      allowancesChanged = await writeAllowances(tx, updated.id, body.allowances, maySetRates);
      // A number typed by hand moves the employee series up to it (never down).
      if (body.employeeNo && body.employeeNo !== before.employeeNo) {
        counter = await setCounter('employee', body.employeeNo, tx, { mode: 'raise' });
      }
      // The position goes through the one writer of the mirror. A free-text
      // title on an employee who holds a plantilla position is ignored: the
      // title belongs to the position, and is changed there.
      let result = updated;
      if (body.positionId !== undefined) {
        result = await setEmployeePosition(tx, updated.id, body.positionId || null, body.position ?? before.position);
      } else if (body.position !== undefined && !before.positionId) {
        result = await setEmployeePosition(tx, updated.id, null, body.position);
      }
      if (body.extraPositionIds !== undefined) {
        const was = await tx.employeeExtraPosition.findMany({
          where: { employeeId: updated.id },
          orderBy: { sortOrder: 'asc' },
          select: { positionId: true },
        });
        extrasBefore = was.map((x) => x.positionId);
        result = await setExtraPositions(tx, updated.id, body.extraPositionIds);
      }
      // The login mirrors what was just written (`syncLoginFromEmployee`).
      loginSynced = await syncLoginFromEmployee(tx, updated.id);
      return result;
    });
    await audit(
      {
        entityType: 'employee',
        entityId: employee.id,
        action: 'UPDATED',
        summary: `Updated employee ${employee.employeeNo ?? '(no number)'} — ${employee.firstName} ${employee.lastName}`,
        // `redact()` in the audit service strips costRate/salary; the explicit
        // field list here keeps the statutory numbers out too.
        before: stripRates(before as Record<string, unknown>, false),
        after: {
          ...stripRates(employee as Record<string, unknown>, false),
          ...(loginSynced.length ? { loginSynced } : {}),
          ...(counter ? { counter } : {}),
          // Pay data never reaches the trail: only that the allowances changed.
          ...(allowancesChanged ? { allowancesChanged: true } : {}),
          ...(extrasBefore ? { extraPositionsBefore: extrasBefore, extraPositionIds: body.extraPositionIds } : {}),
        },
      },
      req,
    );
    res.json(stripRates(decimalsToNumbers(employee) as typeof employee, maySetRates));
  }),
);

employeeRoutes.delete(
  '/:id',
  require_('ghr.employees.delete'),
  handler(async (req, res) => {
    const employee = await prisma.employee.findUnique({
      where: { id: req.params.id },
      include: {
        _count: {
          select: { clearances: true, evaluations: true, trainingRecords: true, attendance: true },
        },
      },
    });
    if (!employee) throw notFound('Employee not found');

    // An employee with a clearance, an evaluation, a training record or an
    // attendance row is deactivated rather than deleted — those records are
    // HR and payroll evidence, and deleting the person would orphan them.
    const held = [
      [employee._count.clearances, 'clearance(s)'],
      [employee._count.evaluations, 'evaluation(s)'],
      [employee._count.trainingRecords, 'training record(s)'],
      [employee._count.attendance, 'attendance row(s)'],
    ] as const;
    const parts = held.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
    if (parts.length > 0) {
      throw conflict(
        `${employee.firstName} ${employee.lastName} has ${parts.join(', ')} — deactivate instead`,
      );
    }

    // The face samples go with the person (the rows cascade), and so do their
    // photos and any clock capture filed under them: a face is not kept for a
    // record that no longer exists — nor the account picture cut from one.
    const samples = await prisma.faceEnrollment.findMany({ where: { employeeId: employee.id }, select: { id: true } });
    await prisma.employee.delete({ where: { id: req.params.id } });
    await deleteAttachmentsOf('employee_201', [req.params.id]);
    await dropAccountPhotoFromSamples(
      employee.userId,
      samples.map((s) => s.id),
    );
    const faces = await prisma.attachment.findMany({
      where: { entityType: { in: ['face_enrollment', 'attendance'] }, entityId: employee.id },
      select: { id: true },
    });
    for (const f of faces) await deletePhotoIfUnused(f.id);
    // Their People Flow rows cascade; the files filed on those items go too.
    const flowFiles = await prisma.attachment.findMany({
      where: { entityType: 'employee_flow_item', entityId: { startsWith: `${employee.id}~` } },
      select: { id: true },
    });
    for (const f of flowFiles) await deleteAttachment(f.id);
    await audit(
      {
        entityType: 'employee',
        entityId: req.params.id,
        action: 'DELETED',
        summary: `Deleted employee ${employee.employeeNo} — ${employee.firstName} ${employee.lastName}`,
      },
      req,
    );
    res.json({ ok: true });
  }),
);

/**
 * The 201 file's documents (2026-11-13, the owner's call: "Employees 201
 * File, attachment can be uploaded by HR Officer or HR Manager"; his answer:
 * HR and the employee see them). Attachments on `employee_201`, the
 * employee's id: HR — Employees › Manage All, which the HR Officer and HR
 * Manager roles carry — uploads, reads and removes; the employee's own login
 * reads them on My Records; nobody else.
 */
const HR_201 = 'ghr.employees.edit_all';
registerAttachmentGuard(
  'employee_201',
  async (user, employeeId) => {
    if (can(user, HR_201)) return true;
    return !!(await prisma.employee.findFirst({ where: { id: employeeId, userId: user.id }, select: { id: true } }));
  },
  { write: async (user) => user.isSuperAdmin || can(user, HR_201) },
);
