import { Router } from 'express';
import { z } from 'zod';
import { Prisma, StatementStatus, type ApprovalRequest } from '@prisma/client';
import { prisma } from '../prisma';
import { assertMayDelete, badRequest, deleteOrRefuse, forbidden, handler, idsFilter, listQuery, listResult, mayDeleteDocument, notFound, orderBy, parseBody, type ListQuery } from '../http/kit';
import { authenticate, currentUser, requireAnyOrDecider, require_ } from '../auth/middleware';
import { can, type ResolvedUser } from '../permissions/resolve';
import {
  approvalSlots,
  cancelOpenRequest,
  contactOf,
  mayDecide,
  onApprovalReopened,
  onApprovalSettled,
  onePerPerson,
  preparedAt,
  routeBrief,
  slotSignatories,
  submitForApproval,
  type ApprovalOutcome,
} from '../shared/approvals';
import { audit } from '../shared/audit';
import { dayKey } from '../shared/day';
import { LIST_CAP, choice, listReference, sendListPdf } from '../shared/listPaper';
import { nextNumber } from '../shared/numbering';
import { contentDisposition, paperFileName } from '../shared/paperName';
import { companyCurrency, formatAmount, formatDate, formatShortDate, renderDocument, statusLabel } from '../shared/pdf';
import { statementData, statementSections, type StatementData } from '../shared/statements';

/**
 * STATEMENTS OF ACCOUNT sent for signature (2026-12-26, Carter Gasiong's call:
 * "Maganda sana nandun digital signature ahente, princess and Dina"). One is
 * made for a customer as of a day, names its SALESPERSON, and goes to them,
 * then Princess Martinez, then the Finance Manager through the one engine;
 * each name prints with its date and time. The figures are kept when it is
 * sent, so what was signed is what prints. The unsigned print
 * (`GET /invoices/statement/:customerId/pdf`) stays for a quick look.
 *
 * The salesperson is the request's `projectManagerId` — "the person the
 * document names", the engine's PROJECT_MANAGER step.
 *
 * Read by Accounts Receivable's View All, whoever made it, its salesperson,
 * and whoever decides or decided it. Made by Accounts Receivable's Create.
 */
export const statementRoutes = Router();
statementRoutes.use(authenticate);

const DOC = 'statement';
const VIEW = 'gfin.ar.view_all';
const MAKE = 'gfin.ar.create';
const LINK = (id: string) => `/g-fin/ar/statements/${id}`;

const include = {
  customer: { select: { id: true, code: true, name: true } },
  salesperson: { select: { id: true, name: true, isActive: true } },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.StatementOfAccountInclude;
type Row = Prisma.StatementOfAccountGetPayload<{ include: typeof include }>;

const mayChange = (me: ResolvedUser, row: { createdById: string }) => row.createdById === me.id || can(me, 'gfin.ar.edit_all');

async function load(me: ResolvedUser, id: string): Promise<Row> {
  const row = await prisma.statementOfAccount.findUnique({ where: { id }, include });
  if (!row) throw notFound('Statement not found');
  const signed = () => prisma.approvalAction.findFirst({ where: { approverId: me.id, request: { documentType: DOC, documentId: id } }, select: { id: true } });
  if (can(me, VIEW) || row.createdById === me.id || row.salespersonId === me.id || (await mayDecide(me.id, DOC, [id])) || (await signed())) return row;
  throw forbidden('That statement is not yours to open');
}

async function present(me: ResolvedUser, row: Row) {
  const mine = mayChange(me, row);
  return {
    ...row,
    total: Number(row.total),
    data: row.data as unknown as StatementData,
    canSubmit: mine && row.status === 'DRAFT',
    canWithdraw: mine && row.status === 'PENDING_APPROVAL',
    canDelete: row.status === 'DRAFT' && mayDeleteDocument(me, row.createdById),
    approvalRoute: row.status === 'DRAFT' ? await routeBrief(DOC, Number(row.total), row.createdById, null, { projectManagerId: row.salespersonId }) : null,
  };
}

function listWhere(q: ListQuery): Prisma.StatementOfAccountWhereInput {
  const status = choice(q.filters.status, StatementStatus, 'Status');
  const ids = idsFilter(q.filters.ids);
  return {
    ...(status ? { status } : {}),
    ...(q.filters.customerId ? { customerId: q.filters.customerId } : {}),
    ...(ids ? { id: { in: ids } } : {}),
    ...(q.search ? { OR: [{ number: { contains: q.search, mode: 'insensitive' } }, { customer: { name: { contains: q.search, mode: 'insensitive' } } }] } : {}),
  };
}

statementRoutes.get(
  '/',
  require_(VIEW),
  handler(async (req, res) => {
    const q = listQuery(req);
    const where = listWhere(q);
    const [rows, total] = await Promise.all([
      prisma.statementOfAccount.findMany({ where, include, orderBy: orderBy(q, ['number', 'asOf', 'total', 'createdAt'], { createdAt: 'desc' }), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      prisma.statementOfAccount.count({ where }),
    ]);
    res.json(listResult(rows.map(({ data: _data, ...r }) => ({ ...r, total: Number(r.total) })), total, q));
  }),
);

statementRoutes.get(
  '/pdf',
  require_(VIEW),
  handler(async (req, res) => {
    const q = listQuery(req);
    const where = listWhere(q);
    const [rows, count, currency] = await Promise.all([
      prisma.statementOfAccount.findMany({ where, include, orderBy: { createdAt: 'desc' }, take: LIST_CAP }),
      prisma.statementOfAccount.count({ where }),
      companyCurrency(),
    ]);
    const pdf = await renderDocument({
      title: 'Statements of Account',
      date: new Date(),
      reference: listReference(count, rows.length, ['statement', 'statements'], [q.search && `search "${q.search}"`, q.filters.status && statusLabel(q.filters.status), q.filters.ids && 'the rows selected']),
      sections: [
        {
          kind: 'table',
          head: ['Number', 'Customer', 'As of', 'Sales personnel', `Total due (${currency})`, 'Status'],
          align: ['left', 'left', 'left', 'left', 'right', 'left'],
          rows: rows.map((r) => [r.number, r.customer.name, formatShortDate(r.asOf), r.salesperson.name, formatAmount(Number(r.total)), statusLabel(r.status)]),
        },
      ],
    });
    await audit({ entityType: DOC, entityId: 'list', action: 'EXPORTED', summary: `Printed the statements of account (${rows.length})` }, req);
    sendListPdf(res, pdf, 'statements-of-account.pdf');
  }),
);

/** Whose account it is: the salesperson on the customer's latest invoice whose login still works. */
statementRoutes.get(
  '/salesperson',
  require_(MAKE),
  handler(async (req, res) => {
    const invoice = await prisma.invoice.findFirst({
      where: { customerId: String(req.query.customerId ?? ''), status: { notIn: ['CANCELLED'] }, salesperson: { isActive: true } },
      orderBy: { invoiceDate: 'desc' },
      select: { salesperson: { select: { id: true, name: true } } },
    });
    res.json({ salesperson: invoice?.salesperson ?? null });
  }),
);

async function figures(customerId: string, asOf: Date): Promise<StatementData> {
  const data = await statementData(customerId, asOf);
  if (!data) throw notFound('Customer not found');
  return data;
}

statementRoutes.post(
  '/',
  require_(MAKE),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(
      z
        .object({
          customerId: z.string().min(1, 'Choose the customer'),
          salespersonId: z.string().min(1, 'Choose the salesperson who signs it'),
          asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'As of is a day').optional(),
        })
        .strict(),
      req.body,
    );
    const today = dayKey(new Date());
    const asOf = body.asOf ? new Date(`${body.asOf}T00:00:00.000Z`) : today;
    if (Number.isNaN(asOf.getTime())) throw badRequest('As of is not a valid date');
    if (asOf > today) throw badRequest('A statement is as of today or a day before');
    const seller = await prisma.user.findUnique({ where: { id: body.salespersonId }, select: { isActive: true, isExternal: true } });
    if (!seller?.isActive || seller.isExternal) throw badRequest('Choose a salesperson whose login is active');
    const data = await figures(body.customerId, asOf);
    if (!data.open.length) throw badRequest(`${data.customer.name} owes nothing as of ${formatDate(asOf)} — there is nothing to state`);
    const row = await prisma.$transaction(async (tx) => {
      const made = await tx.statementOfAccount.create({
        data: {
          number: await nextNumber(DOC, tx),
          customerId: body.customerId,
          salespersonId: body.salespersonId,
          asOf,
          total: new Prisma.Decimal(data.total),
          data: data as unknown as Prisma.InputJsonValue,
          createdById: me.id,
        },
      });
      await audit({ entityType: DOC, entityId: made.id, action: 'CREATED', summary: `${made.number} for ${data.customer.name} as of ${formatDate(asOf)}` }, req, tx);
      return made;
    });
    res.status(201).json(await present(me, await load(me, row.id)));
  }),
);

statementRoutes.get(
  '/:id',
  requireAnyOrDecider(VIEW),
  handler(async (req, res) => {
    const me = currentUser(req);
    res.json(await present(me, await load(me, req.params.id)));
  }),
);

statementRoutes.post(
  '/:id/submit',
  require_(MAKE),
  handler(async (req, res) => {
    const me = currentUser(req);
    const row = await load(me, req.params.id);
    if (!mayChange(me, row)) throw forbidden('That is someone else’s statement');
    if (!row.salesperson.isActive) throw badRequest(`${row.salesperson.name}'s login is no longer active — make a new statement naming who handles the account now`);
    // The figures as they stand now are what is signed, and what prints from here on.
    const data = await figures(row.customerId, row.asOf);
    const claimed = await prisma.statementOfAccount.updateMany({
      where: { id: row.id, status: 'DRAFT', updatedAt: row.updatedAt },
      data: { status: 'PENDING_APPROVAL', total: new Prisma.Decimal(data.total), data: data as unknown as Prisma.InputJsonValue },
    });
    if (!claimed.count) throw badRequest('It was sent or changed a moment ago — reload');
    try {
      await submitForApproval({
        documentType: DOC,
        documentId: row.id,
        documentNumber: row.number,
        subject: `${row.customer.name} — statement of account as of ${formatDate(row.asOf)}`,
        amount: data.total,
        link: LINK(row.id),
        requesterId: row.createdById,
        projectManagerId: row.salespersonId,
      });
    } catch (err) {
      await prisma.statementOfAccount.updateMany({ where: { id: row.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      throw err;
    }
    await audit({ entityType: DOC, entityId: row.id, action: 'SUBMITTED', summary: `${row.number} sent for signature` }, req);
    res.json(await present(me, await load(me, row.id)));
  }),
);

statementRoutes.post(
  '/:id/withdraw',
  require_(MAKE),
  handler(async (req, res) => {
    const me = currentUser(req);
    const row = await load(me, req.params.id);
    if (!mayChange(me, row)) throw forbidden('That is someone else’s statement');
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.statementOfAccount.updateMany({ where: { id: row.id, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
      if (!claimed.count) throw badRequest('It was decided a moment ago — the decision stands');
      await cancelOpenRequest(DOC, row.id, tx, `pulled back by ${me.name}`, me.id);
    });
    await audit({ entityType: DOC, entityId: row.id, action: 'UPDATED', summary: `${row.number} pulled back to draft` }, req);
    res.json(await present(me, await load(me, row.id)));
  }),
);

statementRoutes.delete(
  '/:id',
  require_(MAKE),
  handler(async (req, res) => {
    const me = currentUser(req);
    const row = await load(me, req.params.id);
    assertMayDelete(me, row.createdById, row.number);
    if (row.status !== 'DRAFT') throw badRequest('Only a draft is deleted — pull it back first');
    await deleteOrRefuse(row.number, () => prisma.statementOfAccount.delete({ where: { id: row.id } }));
    await audit({ entityType: DOC, entityId: row.id, action: 'DELETED', summary: `Deleted draft ${row.number}` }, req);
    res.json({ ok: true });
  }),
);

statementRoutes.get(
  '/:id/pdf',
  requireAnyOrDecider(VIEW),
  handler(async (req, res) => {
    const me = currentUser(req);
    const row = await load(me, req.params.id);
    // A draft prints today's figures; once sent, the ones that were signed.
    const data = row.status === 'DRAFT' ? await figures(row.customerId, row.asOf) : (row.data as unknown as StatementData);
    const slots = await approvalSlots(
      DOC,
      row.id,
      row.status === 'DRAFT' ? { amount: data.total, requesterId: row.createdById, projectManagerId: row.salespersonId } : undefined,
    );
    const pdf = await renderDocument({
      title: 'Statement of Account',
      documentNumber: row.number,
      date: row.asOf,
      reference: data.customer.name,
      landscape: true,
      sections: statementSections(data, await companyCurrency()),
      signoffNote: 'The name, date and time are considered a digital signature of approval.',
      signatories: [
        { role: 'Prepared by', name: row.createdBy.name, ...(await contactOf(row.createdById)), at: preparedAt(slots) ?? row.createdAt },
        // One name per person: Princess preparing it prints once.
        ...slotSignatories(onePerPerson(slots, row.createdById)),
      ],
      ...(row.status === 'APPROVED' ? {} : { footerNote: 'NOT YET SIGNED BY ALL.' }),
    });
    await audit({ entityType: DOC, entityId: row.id, action: 'EXPORTED', summary: `Printed ${row.number}` }, req);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(paperFileName({ kind: 'Statement of Account', number: row.number, author: row.createdBy.name, date: row.asOf })));
    res.send(pdf);
  }),
);

export async function settleStatement(approval: Pick<ApprovalRequest, 'documentId'>, outcome: ApprovalOutcome) {
  const claimed = await prisma.statementOfAccount.updateMany({
    where: { id: approval.documentId, status: 'PENDING_APPROVAL' },
    data: { status: outcome === 'APPROVED' ? 'APPROVED' : 'DRAFT' },
  });
  if (!claimed.count) await audit({ entityType: DOC, entityId: approval.documentId, action: 'UPDATED', summary: `${outcome.toLowerCase()} after it was pulled back — not applied`, actorName: 'system' });
}
onApprovalSettled(DOC, settleStatement);

onApprovalReopened(DOC, {
  may: async (actor, id) => {
    const row = await prisma.statementOfAccount.findUnique({ where: { id }, select: { createdById: true } });
    return !!row && can(actor, MAKE) && mayChange(actor, row);
  },
  reopen: async ({ documentId, tx }) => {
    const claimed = await tx.statementOfAccount.updateMany({ where: { id: documentId, status: 'APPROVED' }, data: { status: 'DRAFT' } });
    if (!claimed.count) throw badRequest('It changed a moment ago — reload to see where it stands');
  },
});
