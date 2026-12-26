import { Router } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import {
  handler,
  parseBody,
  listQuery,
  listResult,
  orderBy,
  notFound,
  conflict,
  badRequest,
  idsFilter,
} from '../http/kit';
import { authenticate, require_, requireSuperAdmin, currentUser } from '../auth/middleware';
import { can } from '../permissions/resolve';
import { audit } from '../shared/audit';
import { requireCustomerPicker } from '../shared/pickers';
import { customerNameKey, subIndustryFromNotes, tidyPaymentTerms } from '../shared/customerNames';
import { nextNumber, previewNext, setCounter } from '../shared/numbering';
import { manilaDayEnd, manilaDayKey, manilaDayStart } from '../shared/day';
import { formatShortDate, renderDocument } from '../shared/pdf';
import { LIST_CAP, listReference, rangeNamed, recordNamed, sendListPdf, filterDay } from '../shared/listPaper';
import { requireView, requireEdit, ownOnly, assertCanView, assertCanEdit, mayEdit } from '../shared/ownScope';

export const customerRoutes = Router();
customerRoutes.use(authenticate);

const SORTABLE = ['code', 'name', 'createdAt', 'updatedAt'];

/** A quotation still in play — the "Open quotation" filter and column. */
const OPEN_QUOTE: Prisma.QuotationWhereInput = { outcome: { in: ['OPEN', 'SUBMITTED', 'NEGOTIATION'] } };

/** A yes/no filter, or a 400 naming it. */
function yesNo(value: string | undefined, label: string): boolean | null {
  if (!value) return null;
  if (value !== 'yes' && value !== 'no') throw badRequest(`${label} is yes or no`);
  return value === 'yes';
}

/**
 * Which customers a list query means — ONE rule for the list, its summary
 * (the sub-industry counts) and its PDF (the quotation list's pattern,
 * 2026-10-08). `base` is everything but the sub-industry filter
 * (`subIndustry`: an id, or `none` for the customers nobody has filed).
 */
export function customerListWhere(
  me: ReturnType<typeof currentUser>,
  q: ReturnType<typeof listQuery>,
): { base: Prisma.CustomerWhereInput; where: Prisma.CustomerWhereInput } {
  const and: Prisma.CustomerWhereInput[] = [];
  if (q.search) {
    and.push({
      OR: [
        { name: { contains: q.search, mode: 'insensitive' } },
        { code: { contains: q.search, mode: 'insensitive' } },
        { legalName: { contains: q.search, mode: 'insensitive' } },
        { tin: { contains: q.search, mode: 'insensitive' } },
        // Searching a customer by their contact's name is what people
        // actually do — they remember the person, not the company.
        { contacts: { some: { name: { contains: q.search, mode: 'insensitive' } } } },
      ],
    });
  }
  const f = q.filters;
  if (f.isActive) {
    if (f.isActive !== 'true' && f.isActive !== 'false') throw badRequest('Status is one of Active, Inactive');
    and.push({ isActive: f.isActive === 'true' });
  }
  if (q.scope === 'mine') and.push({ createdById: me.id });
  if (f.createdById) and.push({ createdById: f.createdById });
  const from = filterDay(f.createdFrom, 'Added from');
  const to = filterDay(f.createdTo, 'Added to');
  if (from || to) {
    and.push({ createdAt: { ...(from ? { gte: manilaDayStart(from) } : {}), ...(to ? { lte: manilaDayEnd(to) } : {}) } });
  }
  const openQuote = yesNo(f.openQuote, 'Open quotation');
  if (openQuote !== null) and.push(openQuote ? { quotations: { some: OPEN_QUOTE } } : { quotations: { none: OPEN_QUOTE } });
  const project = yesNo(f.project, 'Project');
  if (project !== null) and.push(project ? { jobs: { some: {} } } : { jobs: { none: {} } });
  // Nobody to call (2026-11-15): the customers with no contact person on file.
  const contacts = yesNo(f.contacts, 'Contact person');
  if (contacts !== null) and.push(contacts ? { contacts: { some: {} } } : { contacts: { none: {} } });
  const ids = idsFilter(f.ids);
  if (ids) and.push({ id: { in: ids } });
  // The team who handles them (2026-10-09, the owner's call): an Industry row's id, or 'none'.
  if (f.team) and.push(f.team === 'none' ? { industryId: null } : { industryId: String(f.team) });

  const base: Prisma.CustomerWhereInput = and.length ? { AND: and } : {};
  // The sub-industry is a reference row; the filter takes its id, or 'none'
  // for the customers nobody has filed yet — which is how those get found.
  if (!f.subIndustry) return { base, where: base };
  const subIndustry: Prisma.CustomerWhereInput =
    f.subIndustry === 'none' ? { subIndustryId: null } : { subIndustryId: String(f.subIndustry) };
  return { base, where: { AND: [...and, subIndustry] } };
}

/**
 * The list as THIS caller may read it (2026-10-18): a View Own holder sees the
 * customers they added and nothing else — the rows, the summary cards and the
 * paper alike, since all three read this. `customerListWhere` itself stays the
 * filters' rule.
 */
function visibleCustomers(me: ReturnType<typeof currentUser>, q: ReturnType<typeof listQuery>) {
  const { base, where } = customerListWhere(me, q);
  const mine = (ids: string[]) => ({ createdById: { in: ids } });
  return {
    base: ownOnly(me, 'gops', 'customers', base, mine),
    where: ownOnly(me, 'gops', 'customers', where, mine),
  };
}

/**
 * One customer for a change (2026-10-18): Edit All changes any, Edit Own only
 * the customers the caller added. A contact or a site is a change to its customer.
 */
async function customerForEdit(me: ReturnType<typeof currentUser>, id: string) {
  const customer = await prisma.customer.findUnique({ where: { id } });
  if (!customer) throw notFound('Customer not found');
  assertCanEdit(me, 'gops', 'customers', customer.createdById === me.id, customer.createdById);
  return customer;
}

/**
 * The sub-industry choices — every active one, any inactive one still
 * holding a customer here, and "Not stated" when somebody is — with their
 * counts under `base` ('' is All), and the count and inactive count under
 * `where`. Sent as `tabs` / `tabCounts`: the filter's choices, with counts.
 */
export async function customerListSummary(base: Prisma.CustomerWhereInput, where: Prisma.CustomerWhereInput) {
  const [perSubIndustry, subIndustries, count, inactive, noTeam, noSubIndustry, noContact] = await Promise.all([
    prisma.customer.groupBy({ by: ['subIndustryId'], where: base, _count: { _all: true } }),
    prisma.subIndustry.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, isActive: true } }),
    prisma.customer.count({ where }),
    prisma.customer.count({ where: { AND: [where, { isActive: false }] } }),
    // What is still to be filled in (2026-11-15) — ACTIVE customers only (a merged duplicate is switched off and
    // is nobody's gap); each card opens the list on its gap.
    prisma.customer.count({ where: { AND: [where, { isActive: true, industryId: null }] } }),
    prisma.customer.count({ where: { AND: [where, { isActive: true, subIndustryId: null }] } }),
    prisma.customer.count({ where: { AND: [where, { isActive: true, contacts: { none: {} } }] } }),
  ]);
  const byId = new Map(perSubIndustry.map((r) => [r.subIndustryId, r._count._all]));
  const tabCounts: Record<string, number> = { '': perSubIndustry.reduce((t, r) => t + r._count._all, 0) };
  const tabs: { value: string; label: string }[] = [];
  for (const i of subIndustries) {
    const n = byId.get(i.id) ?? 0;
    if (!i.isActive && n === 0) continue;
    tabs.push({ value: i.id, label: i.name });
    tabCounts[i.id] = n;
  }
  const unclassified = byId.get(null) ?? 0;
  if (unclassified > 0) {
    tabs.push({ value: 'none', label: 'Not stated' });
    tabCounts.none = unclassified;
  }
  return { tabs, tabCounts, count, inactive, noTeam, noSubIndustry, noContact };
}

// ── List ─────────────────────────────────────────────────────────────────────

customerRoutes.get(
  '/',
  requireView('gops', 'customers'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const { base, where } = visibleCustomers(me, q);

    const [rows, total, summary] = await Promise.all([
      prisma.customer.findMany({
        where,
        include: {
          createdBy: { select: { id: true, name: true } },
          subIndustry: { select: { id: true, name: true } },
          industry: { select: { id: true, code: true, name: true } },
          _count: { select: { contacts: true, sites: true, quotations: { where: OPEN_QUOTE }, jobs: true } },
        },
        orderBy: orderBy(q, SORTABLE, { name: 'asc' }),
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.customer.count({ where }),
      customerListSummary(base, where),
    ]);

    res.json({
      ...listResult(
        rows.map((r) => ({
          ...r,
          creditLimit: r.creditLimit ? Number(r.creditLimit) : null,
          contactCount: r._count.contacts,
          siteCount: r._count.sites,
          openQuoteCount: r._count.quotations,
          projectCount: r._count.jobs,
          canEdit: mayEdit(me, 'gops', 'customers', r.createdById === me.id, r.createdById),
        })),
        total,
        q,
      ),
      summary,
    });
  }),
);

/**
 * The customer list on paper — the list as filtered (or the rows ticked,
 * `?ids=`), through `customerListWhere`, so the paper is the screen. Above
 * `/:id`; audited as an export; capped at 1,000 rows. No credit limits:
 * a list leaves the building more easily than a customer record does.
 */
customerRoutes.get(
  '/pdf',
  requireView('gops', 'customers'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const q = listQuery(req);
    const { base, where } = visibleCustomers(me, q);
    const f = q.filters;
    const [rows, summary, adder, team] = await Promise.all([
      prisma.customer.findMany({
        where,
        include: {
          subIndustry: { select: { name: true } },
          industry: { select: { code: true } },
          createdBy: { select: { name: true } },
          _count: { select: { contacts: true, sites: true, quotations: { where: OPEN_QUOTE }, jobs: true } },
        },
        orderBy: orderBy(q, SORTABLE, { name: 'asc' }),
        take: LIST_CAP,
      }),
      customerListSummary(base, where),
      recordNamed('person', f.createdById, 'added by'),
      f.team && f.team !== 'none' ? prisma.industry.findUnique({ where: { id: String(f.team) }, select: { code: true } }) : null,
    ]);
    const subIndustryName = f.subIndustry === 'none' ? 'not stated' : summary.tabs.find((t) => t.value === f.subIndustry)?.label;
    // "12 customers", or "first 1,000 of 1,234 customers printed" when the
    // cap bit — then every filter `customerListWhere` applied, by name.
    const reference = listReference(summary.count, rows.length, ['customer', 'customers'], [
      q.search ? `search "${q.search}"` : null,
      f.subIndustry ? `sub-industry ${subIndustryName ?? 'not found'}` : null,
      f.team === 'none' ? 'team open' : f.team ? `team ${team?.code ?? 'not found'}` : null,
      f.isActive === 'true' ? 'active' : f.isActive === 'false' ? 'inactive' : null,
      adder,
      rangeNamed('added', f.createdFrom, f.createdTo),
      f.openQuote === 'yes' ? 'with an open quotation' : f.openQuote === 'no' ? 'no open quotation' : null,
      f.project === 'yes' ? 'with a project' : f.project === 'no' ? 'no project' : null,
      q.scope === 'mine' ? 'added by me' : null,
      f.ids ? 'the rows selected' : null,
    ]);

    // Ten columns: landscape, each sized from what it holds (rule 6), so a
    // head is never broken mid-word and a code never split over two lines.
    // The code heads its column as the screen heads it: a customer's code
    // is its identifier, not a document number. No credit limits.
    const pdf = await renderDocument({
      title: 'Customers',
      date: new Date(),
      reference,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Code', 'Customer', 'Sub-industry', 'Team', 'Contacts', 'Sites', 'Open quotes', 'Projects', 'Added', 'Status'],
          align: ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'left', 'left'],
          rows: rows.map((c) => [
            c.code,
            { title: c.name, body: c.legalName && c.legalName !== c.name ? c.legalName : undefined },
            c.subIndustry?.name ?? '—',
            c.industry?.code ?? 'Open',
            String(c._count.contacts),
            String(c._count.sites),
            String(c._count.quotations),
            String(c._count.jobs),
            formatShortDate(c.createdAt),
            c.isActive ? 'Active' : 'Inactive',
          ]),
        },
      ],
    });
    await audit(
      { entityType: 'customer', entityId: 'list', action: 'EXPORTED', summary: `Exported the customer list as PDF (${rows.length} customer(s))` },
      req,
    );
    sendListPdf(res, pdf, 'customers.pdf');
  }),
);

/** Lightweight lookup for pickers in other modules. */
customerRoutes.get(
  '/lookup',
  // Names only: open to whoever fills a form that picks a customer (2026-10-31).
  requireCustomerPicker,
  handler(async (req, res) => {
    const term = String(req.query.q ?? '').trim();
    res.json(
      await prisma.customer.findMany({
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
        select: { id: true, code: true, name: true, subIndustry: { select: { name: true } } },
        orderBy: { name: 'asc' },
        take: 25,
      }),
    );
  }),
);

/**
 * The next code, so the form can show it before anything is saved. The same
 * template and counter lookup nextNumber() uses, without the reservation —
 * a hand-rolled year key here once disagreed with a monthly template.
 */
/** A customer code already on file — what the series steps over. */
const codeTaken = (tx: Prisma.TransactionClient) => async (code: string) =>
  !!(await tx.customer.findUnique({ where: { code }, select: { id: true } }));

/**
 * A customer filed twice (2026-11-14, the owner's report: the Sankey drew
 * INTELLIGENT BEAUTY twice — the SCORO import's record and one added by hand).
 *
 * `GET /customers/:id/duplicates` lists the other customers of the SAME NAME
 * (trimmed, case-blind) with what each holds; `POST /customers/:id/merge-into
 * { targetId }` moves EVERYTHING the duplicate holds onto the customer kept —
 * leads, costings, quotations, sales orders, projects, invoices, collections,
 * machines, visits, job orders, service reports, CAD J.O., commissions,
 * activities — with its contacts and sites (one of the same name as the
 * keeper's is folded into the keeper's, its documents repointed), fills the
 * keeper's blanks from it, and switches the duplicate OFF with a note. One
 * transaction, the System Administrator alone, audited on both. Nothing is
 * deleted but a folded contact or site row.
 */
const HOLDS = ['lead', 'costing', 'quotation', 'salesOrder', 'job', 'invoice', 'payment', 'installedAsset', 'serviceVisit', 'jobOrder', 'serviceReport', 'cadJobOrder', 'commissionRequest', 'salesActivity', 'statementOfAccount'] as const;
const HOLD_WORDS: Record<(typeof HOLDS)[number], string> = {
  lead: 'lead', costing: 'costing', quotation: 'quotation', salesOrder: 'sales order', job: 'project', invoice: 'invoice', payment: 'collection',
  installedAsset: 'machine', serviceVisit: 'service visit', jobOrder: 'job order', serviceReport: 'service report', cadJobOrder: 'CAD J.O.',
  commissionRequest: 'commission request', salesActivity: 'activity', statementOfAccount: 'statement of account',
};
const CONTACT_HOLDERS = ['quotation', 'salesOrder', 'salesActivity', 'job', 'jobOrder', 'customerSite'] as const;
const SITE_HOLDERS = ['lead', 'costing', 'quotation', 'job', 'installedAsset', 'serviceVisit', 'jobOrder', 'serviceReport'] as const;
const nameKey = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
type Counted = { count: (args: { where: Record<string, unknown> }) => Promise<number> };
type Moved = { updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }> };

async function holdings(customerId: string, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const out: Record<string, number> = {};
  for (const m of HOLDS) out[m] = await (db[m] as unknown as Counted).count({ where: { customerId } });
  return out;
}

/**
 * Every group of look-alike customers (2026-11-15) — the clean-up page's list.
 * The System Administrator's, as the merge is. Each row says what it holds, so
 * the one to keep is plain; inactive ones (already merged away) are left out.
 */
customerRoutes.get(
  '/duplicates',
  requireSuperAdmin,
  handler(async (_req, res) => {
    const all = await prisma.customer.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true, address: true, createdAt: true, createdBy: { select: { name: true } }, industry: { select: { code: true } }, _count: { select: { contacts: true, sites: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const groups = new Map<string, typeof all>();
    for (const c of all) {
      const key = customerNameKey(c.name);
      if (key) groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    const out = [];
    for (const [key, rows] of groups) {
      if (rows.length < 2) continue;
      const withHolds = await Promise.all(
        rows.map(async (c) => {
          const holds = await holdings(c.id);
          return { id: c.id, code: c.code, name: c.name, address: c.address, team: c.industry?.code ?? null, createdAt: c.createdAt, createdBy: c.createdBy, contacts: c._count.contacts, sites: c._count.sites, holds, documents: Object.values(holds).reduce((n, v) => n + v, 0) };
        }),
      );
      // The one holding the most is the natural keeper, and listed first.
      out.push({ key, rows: withHolds.sort((a, b) => b.documents - a.documents || b.contacts - a.contacts) });
    }
    res.json({ words: HOLD_WORDS, groups: out.sort((a, b) => a.key.localeCompare(b.key)) });
  }),
);

/**
 * The sub-industry the SCORO import left in a customer's notes ("SCORO tags:
 * Healthcare, …") filed as its sub-industry where it has none (2026-11-15):
 * a dry run that says how many, or — `{ apply: true }` — the fill, one audit
 * row. Only a tag that IS an active sub-industry by name; never over one set.
 */
customerRoutes.post(
  '/fill-sub-industries',
  require_('gops.customers.edit_all'),
  handler(async (req, res) => {
    const { apply } = parseBody(z.object({ apply: z.boolean().optional() }), req.body ?? {});
    const subs = await prisma.subIndustry.findMany({ where: { isActive: true }, select: { id: true, name: true } });
    const blank = await prisma.customer.findMany({ where: { subIndustryId: null, notes: { contains: 'SCORO tag', mode: 'insensitive' } }, select: { id: true, code: true, name: true, notes: true } });
    const found = blank.map((c) => ({ c, sub: subIndustryFromNotes(c.notes, subs) })).filter((x): x is { c: (typeof blank)[number]; sub: { id: string; name: string } } => !!x.sub);
    const bySub = new Map<string, number>();
    for (const x of found) bySub.set(x.sub.name, (bySub.get(x.sub.name) ?? 0) + 1);
    let filled = 0;
    if (apply) {
      for (const x of found) filled += (await prisma.customer.updateMany({ where: { id: x.c.id, subIndustryId: null }, data: { subIndustryId: x.sub.id } })).count;
      if (filled) await audit({ entityType: 'customer', entityId: 'list', action: 'UPDATED', summary: `Filled the sub-industry of ${filled} customer${filled === 1 ? '' : 's'} from their SCORO tags`, after: Object.fromEntries(bySub) }, req);
    }
    res.json({
      withoutSubIndustry: await prisma.customer.count({ where: { subIndustryId: null } }),
      canFill: found.length,
      filled,
      bySubIndustry: [...bySub.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
      sample: found.slice(0, 8).map((x) => ({ code: x.c.code, name: x.c.name, subIndustry: x.sub.name })),
    });
  }),
);

customerRoutes.get(
  '/:id/duplicates',
  requireSuperAdmin,
  handler(async (req, res) => {
    const me = await prisma.customer.findUnique({ where: { id: req.params.id }, select: { id: true, name: true } });
    if (!me) throw notFound('Customer not found');
    // Look-alike names (2026-11-15): "OLEO FATS, INC" and "OLEO-FATS, INCORPORATED" are offered to each other.
    const key = customerNameKey(me.name);
    const alike = key ? (await prisma.customer.findMany({ where: { id: { not: me.id } }, select: { id: true, name: true } })).filter((c) => customerNameKey(c.name) === key).map((c) => c.id) : [];
    const same = await prisma.customer.findMany({
      where: { id: { in: alike } },
      select: { id: true, code: true, name: true, isActive: true, address: true, createdAt: true, createdBy: { select: { name: true } }, _count: { select: { contacts: true, sites: true } } },
      orderBy: { createdAt: 'asc' },
    });
    res.json({
      holds: await holdings(me.id),
      words: HOLD_WORDS,
      rows: await Promise.all(same.map(async (c) => ({ ...c, contacts: c._count.contacts, sites: c._count.sites, holds: await holdings(c.id) }))),
    });
  }),
);

customerRoutes.post(
  '/:id/merge-into',
  requireSuperAdmin,
  handler(async (req, res) => {
    const { targetId } = parseBody(z.object({ targetId: z.string().min(1) }), req.body);
    if (targetId === req.params.id) throw badRequest('Choose another customer to merge this one into');
    const [dup, keep] = await Promise.all([
      prisma.customer.findUnique({ where: { id: req.params.id }, include: { contacts: true, sites: true } }),
      prisma.customer.findUnique({ where: { id: targetId }, include: { contacts: true, sites: true } }),
    ]);
    if (!dup) throw notFound('Customer not found');
    if (!keep) throw notFound('The customer to keep was not found');
    if (!keep.isActive) throw badRequest(`${keep.code} is inactive — merge into the customer that stays in use`);

    const moved = await prisma.$transaction(
      async (tx) => {
        const counts: Record<string, number> = {};
        // Contacts and sites first: one the keeper already has by name is folded into it.
        const fold = async (rows: { id: string; name: string }[], kept: { id: string; name: string }[], holders: readonly string[], key: 'contactId' | 'siteId', table: 'customerContact' | 'customerSite') => {
          let folded = 0;
          for (const row of rows) {
            const twin = kept.find((k) => nameKey(k.name) === nameKey(row.name));
            if (!twin) continue;
            for (const m of holders) await (tx[m as 'quotation'] as unknown as Moved).updateMany({ where: { [key]: row.id }, data: { [key]: twin.id } });
            await (tx[table] as unknown as { delete: (a: { where: { id: string } }) => Promise<unknown> }).delete({ where: { id: row.id } });
            folded += 1;
          }
          return folded;
        };
        // Sites before contacts: a site names its contact.
        const sitesFolded = await fold(dup.sites, keep.sites, SITE_HOLDERS, 'siteId', 'customerSite');
        const contactsFolded = await fold(dup.contacts, keep.contacts, CONTACT_HOLDERS, 'contactId', 'customerContact');
        counts.site = (await tx.customerSite.updateMany({ where: { customerId: dup.id }, data: { customerId: keep.id } })).count;
        // The keeper keeps its own primary contact.
        counts.contact = (await tx.customerContact.updateMany({ where: { customerId: dup.id }, data: { customerId: keep.id, ...(keep.contacts.length ? { isPrimary: false } : {}) } })).count;
        for (const m of HOLDS) counts[m] = (await (tx[m] as unknown as Moved).updateMany({ where: { customerId: dup.id }, data: { customerId: keep.id } })).count;

        // The keeper's blanks, from the duplicate.
        const fill: Prisma.CustomerUncheckedUpdateInput = {};
        for (const k of ['legalName', 'tin', 'address', 'phone', 'email', 'website', 'paymentTerms'] as const) {
          const mine = (keep as unknown as Record<string, unknown>)[k];
          const theirs = (dup as unknown as Record<string, unknown>)[k];
          if ((mine === null || mine === undefined || mine === '') && theirs) (fill as Record<string, unknown>)[k] = theirs;
        }
        if (!keep.industryId && dup.industryId) fill.industryId = dup.industryId;
        if (!keep.subIndustryId && dup.subIndustryId) fill.subIndustryId = dup.subIndustryId;
        const day = manilaDayKey(new Date());
        fill.notes = [keep.notes, `Merged ${dup.code} into this customer on ${day}.`].filter(Boolean).join('\n');
        await tx.customer.update({ where: { id: keep.id }, data: fill });
        await tx.customer.update({
          where: { id: dup.id },
          data: { isActive: false, notes: [dup.notes, `Merged into ${keep.code} on ${day} — everything it held is there now.`].filter(Boolean).join('\n') },
        });
        return { counts, contactsFolded, sitesFolded };
      },
      { maxWait: 15_000, timeout: 60_000 },
    );

    const said = Object.entries(moved.counts)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${k in HOLD_WORDS ? HOLD_WORDS[k as keyof typeof HOLD_WORDS] : k}${n === 1 ? '' : 's'}`)
      .join(', ');
    const summary = `Merged ${dup.code} ${dup.name} into ${keep.code}${said ? ` — moved ${said}` : ' — it held nothing'}`;
    await audit({ entityType: 'customer', entityId: keep.id, action: 'UPDATED', summary, after: moved }, req);
    await audit({ entityType: 'customer', entityId: dup.id, action: 'UPDATED', summary: `${summary}; switched off`, after: { mergedInto: keep.id } }, req);
    res.json({ ok: true, targetId: keep.id, ...moved });
  }),
);

customerRoutes.get(
  '/next-code',
  require_('gops.customers.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const preview = await previewNext('customer', { ownerId: me.id }, prisma, codeTaken(prisma));
    res.json({ code: preview.number });
  }),
);

// ── Customer 360 ─────────────────────────────────────────────────────────────

/**
 * Everything about one customer in one payload (model §3).
 *
 * Every collection is behind the permission that guards the screen it comes
 * from, and arrives as an empty array when the caller cannot see it. That is
 * the point of the view — a customer's whole history in one place, not five
 * menus to visit — without becoming a way around those menus' permissions.
 */
customerRoutes.get(
  '/:id',
  requireView('gops', 'customers'),
  handler(async (req, res) => {
    const customer = await prisma.customer.findUnique({
      where: { id: req.params.id },
      include: {
        createdBy: { select: { id: true, name: true } },
        subIndustry: { select: { id: true, name: true } },
        industry: { select: { id: true, code: true, name: true } },
        contacts: { orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }] },
        sites: {
          orderBy: { name: 'asc' },
          include: { contact: { select: { id: true, name: true } } },
        },
      },
    });
    if (!customer) throw notFound('Customer not found');
    // View Own reads only the customers the caller added (2026-10-18).
    assertCanView(currentUser(req), 'gops', 'customers', customer.createdById === currentUser(req).id, customer.createdById);

    /*
      The commercial history, each collection behind the permission that guards
      the screen it comes from. Somebody who may see customers but not invoices
      sees the customer without them — the 360 view is a window onto those
      modules, never a way around their permissions.
    */
    const me = currentUser(req);
    const customerId = customer.id;

    // Leads ARE the opportunities (Phase 3 note: no Opportunity entity). A
    // salesperson with only view_own sees the ones assigned to them.
    const leadWhere: Prisma.LeadWhereInput | null = can(me, 'gops.leads.view_all')
      ? { customerId }
      : can(me, 'gops.leads.view_own')
        ? { customerId, assignedToId: me.id }
        : null;
    const anyReportView =
      can(me, 'gops.pm_reports.view_all') ||
      can(me, 'gops.commissioning_reports.view_all') ||
      can(me, 'gops.inspection_reports.view_all');

    const [
      quotations,
      projects,
      invoices,
      serviceContracts,
      leads,
      installedAssets,
      serviceReports,
      payments,
      jobOrders,
    ] = await Promise.all([
      can(me, 'gops.quotations.view_all')
        ? prisma.quotation.findMany({
            where: { customerId },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              number: true,
              subject: true,
              outcome: true,
              createdAt: true,
              currency: true,
              exchangeRate: true,
              revisions: {
                orderBy: { revision: 'desc' },
                select: { revision: true, status: true, total: true },
              },
            },
          })
        : [],
      can(me, 'gops.projects.view_all')
        ? prisma.job.findMany({
            where: { customerId },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              number: true,
              name: true,
              status: true,
              contractValue: true,
              type: true,
            },
          })
        : [],
      can(me, 'gfin.ar.view_all')
        ? prisma.invoice.findMany({
            where: { customerId },
            orderBy: { invoiceDate: 'desc' },
            select: {
              id: true,
              number: true,
              status: true,
              invoiceDate: true,
              dueDate: true,
              invoiceTotal: true,
              netCollectible: true,
              amountCollected: true,
            },
          })
        : [],
      can(me, 'gops.service_contracts.view_all')
        ? prisma.serviceContract.findMany({
            where: { job: { customerId } },
            orderBy: { endsAt: 'desc' },
            select: {
              id: true,
              number: true,
              status: true,
              startsAt: true,
              endsAt: true,
              frequencyMonths: true,
              job: { select: { id: true, number: true, name: true } },
            },
          })
        : [],
      leadWhere
        ? prisma.lead.findMany({
            where: leadWhere,
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: {
              id: true,
              number: true,
              status: true,
              description: true,
              estimatedValue: true,
              expectedClosing: true,
              nextActionDate: true,
              createdAt: true,
              assignedTo: { select: { id: true, name: true } },
            },
          })
        : [],
      can(me, 'gops.installed_base.view_all')
        ? prisma.installedAsset.findMany({
            where: { customerId },
            orderBy: [{ status: 'asc' }, { name: 'asc' }],
            take: 50,
            select: {
              id: true,
              code: true,
              name: true,
              status: true,
              manufacturer: true,
              model: true,
              serialNo: true,
              warrantyEndsAt: true,
              site: { select: { id: true, name: true } },
            },
          })
        : [],
      anyReportView
        ? prisma.serviceReport.findMany({
            where: { customerId },
            orderBy: { performedAt: 'desc' },
            take: 50,
            select: {
              id: true,
              number: true,
              kind: true,
              status: true,
              performedAt: true,
              billable: true,
              underWarranty: true,
              asset: { select: { id: true, name: true } },
              performedBy: { select: { id: true, name: true } },
            },
          })
        : [],
      can(me, 'gfin.payments.view_all') || can(me, 'gfin.ar.view_all')
        ? prisma.payment.findMany({
            where: { customerId },
            orderBy: { paymentDate: 'desc' },
            take: 50,
            select: {
              id: true,
              number: true,
              kind: true,
              method: true,
              paymentDate: true,
              amount: true,
              reference: true,
              clearedAt: true,
            },
          })
        : [],
      can(me, 'gops.job_orders.view_all')
        ? prisma.jobOrder.findMany({
            where: { customerId },
            orderBy: { requestedFor: 'desc' },
            take: 50,
            select: {
              id: true,
              number: true,
              status: true,
              kind: true,
              title: true,
              projectName: true,
              urgent: true,
              chargeBasis: true,
              requestedFor: true,
              targetFinish: true,
              amount: true,
              assignedTo: { select: { id: true, name: true } },
              projectManager: { select: { id: true, name: true } },
            },
          })
        : [],
    ]);

    // Its sales orders (2026-11-15) — the booking record — behind the sales order list's own right.
    const salesOrders = can(me, 'gops.sales_orders.view_all')
      ? await prisma.salesOrder.findMany({
          where: { customerId },
          orderBy: { orderDate: 'desc' },
          select: { id: true, number: true, status: true, orderDate: true, poNumber: true, total: true, vatAmount: true, owner: { select: { id: true, name: true } }, team: { select: { code: true } }, quotation: { select: { currency: true, exchangeRate: true } } },
        })
      : null;
    // The money at a glance, in pesos — each figure only where the reader may
    // open the list it comes from (null otherwise, never a zero).
    const pesos = (v: number, q: { currency: string; exchangeRate: Prisma.Decimal | null }) => (q.currency !== 'PHP' && q.exchangeRate ? v * Number(q.exchangeRate) : v);
    const round = (n: number) => Math.round(n * 100) / 100;
    const valueOf = (q: (typeof quotations)[number]) => {
      const best = q.revisions.find((r) => r.status === 'APPROVED') ?? q.revisions[0];
      return best ? pesos(Number(best.total), q) : 0;
    };
    const liveOrders = (salesOrders ?? []).filter((o) => o.status !== 'CANCELLED');
    const liveInvoices = invoices.filter((i) => i.status !== 'CANCELLED');
    const figures = {
      quoted: can(me, 'gops.quotations.view_all') ? { count: quotations.length, value: round(quotations.reduce((n, q) => n + valueOf(q), 0)) } : null,
      won: can(me, 'gops.quotations.view_all')
        ? { count: quotations.filter((q) => q.outcome === 'WON').length, value: round(quotations.filter((q) => q.outcome === 'WON').reduce((n, q) => n + valueOf(q), 0)) }
        : null,
      open: can(me, 'gops.quotations.view_all')
        ? { count: quotations.filter((q) => ['OPEN', 'SUBMITTED', 'NEGOTIATION'].includes(q.outcome)).length, value: round(quotations.filter((q) => ['OPEN', 'SUBMITTED', 'NEGOTIATION'].includes(q.outcome)).reduce((n, q) => n + valueOf(q), 0)) }
        : null,
      booked: salesOrders ? { count: liveOrders.length, value: round(liveOrders.reduce((n, o) => n + pesos(Number(o.total), o.quotation), 0)) } : null,
      invoiced: can(me, 'gfin.ar.view_all') ? { count: liveInvoices.length, value: round(liveInvoices.reduce((n, i) => n + Number(i.invoiceTotal), 0)) } : null,
      outstanding: can(me, 'gfin.ar.view_all')
        ? round(liveInvoices.filter((i) => ['ISSUED', 'PARTIALLY_PAID'].includes(i.status)).reduce((n, i) => n + Math.max(0, Number(i.netCollectible) - Number(i.amountCollected)), 0))
        : null,
    };

    res.json({
      ...customer,
      figures,
      salesOrders: salesOrders?.map((o) => ({ id: o.id, number: o.number, status: o.status, orderDate: o.orderDate, poNumber: o.poNumber, total: Number(o.total), currency: o.quotation.currency, owner: o.owner, team: o.team?.code ?? null })) ?? [],
      creditLimit: customer.creditLimit ? Number(customer.creditLimit) : null,
      canEdit: mayEdit(me, 'gops', 'customers', customer.createdById === me.id, customer.createdById),
      quotations: quotations.map((q) => {
        // What the quotation is worth: its latest approved revision, else its
        // latest — the same rule Insights uses, so the two cannot disagree.
        const best = q.revisions.find((r) => r.status === 'APPROVED') ?? q.revisions[0];
        return {
          id: q.id,
          number: q.number,
          subject: q.subject,
          outcome: q.outcome,
          createdAt: q.createdAt,
          revisionNo: best?.revision ?? null,
          revisionStatus: best?.status ?? null,
          total: best ? Number(best.total) : null,
          // The figure is in the quotation's own currency (2026-10-17).
          currency: q.currency,
        };
      }),
      projects: projects.map((j) => ({ ...j, contractValue: Number(j.contractValue) })),
      invoices: invoices.map((i) => ({
        ...i,
        invoiceTotal: Number(i.invoiceTotal),
        netCollectible: Number(i.netCollectible),
        amountCollected: Number(i.amountCollected),
        outstanding: Number(i.netCollectible) - Number(i.amountCollected),
      })),
      serviceContracts,
      leads: leads.map((l) => ({
        ...l,
        estimatedValue: l.estimatedValue == null ? null : Number(l.estimatedValue),
      })),
      installedAssets,
      serviceReports,
      payments: payments.map((p) => ({ ...p, amount: Number(p.amount) })),
      jobOrders: jobOrders.map((j) => ({ ...j, amount: j.amount == null ? null : Number(j.amount) })),
    });
  }),
);

/** The sub-industry a customer is filed under, when one is, must exist and be in use. */
async function activeSubIndustry(tx: Prisma.TransactionClient, subIndustryId: string) {
  const row = await tx.subIndustry.findUnique({ where: { id: subIndustryId } });
  if (!row || !row.isActive) throw badRequest('Choose an active sub-industry');
  return row;
}

/** The team who handles a customer (KAT, HIT, UIT, GIB, SIT — an Industry row), when one is set, must be active. */
async function activeTeam(tx: Prisma.TransactionClient, industryId: string) {
  const row = await tx.industry.findUnique({ where: { id: industryId } });
  if (!row || !row.isActive) throw badRequest('Choose an active team');
  return row;
}

// ── Create / update / delete ─────────────────────────────────────────────────

const customerSchema = z.object({
  code: z.string().trim().optional(),
  name: z.string().trim().min(2, 'Company name is required'),
  legalName: z.string().trim().optional().nullable(),
  tin: z.string().trim().optional().nullable(),
  // Optional, and clearable (2026-10-08, the owner's call): the sub-industry
  // is typed in by hand, later. The customer's industry — the sales team's
  // list — is no longer taken here at all.
  subIndustryId: z.string().optional().nullable(),
  /** The team who handles them (2026-10-09, the owner's call) — open until somebody sets it. */
  industryId: z.string().optional().nullable(),
  paymentTerms: z.string().trim().optional().nullable(),
  creditLimit: z.number().nonnegative().optional().nullable(),
  phone: z.string().trim().optional().nullable(),
  email: z.string().trim().email('Enter a valid email').optional().nullable().or(z.literal('')),
  website: z.string().trim().optional().nullable(),
  /** The address a quotation prints unless a site is chosen on it (2026-10-11). */
  address: z.string().trim().max(500).optional().nullable(),
  notes: z.string().optional().nullable(),
  isActive: z.boolean().default(true),
});

customerRoutes.post(
  '/',
  require_('gops.customers.create'),
  handler(async (req, res) => {
    const me = currentUser(req);
    const body = parseBody(customerSchema, req.body);

    const { customer, subIndustry } = await prisma.$transaction(async (tx) => {
      const subIndustry = body.subIndustryId ? await activeSubIndustry(tx, body.subIndustryId) : null;
      const team = body.industryId ? await activeTeam(tx, body.industryId) : null;
      // Only consume a number when none was supplied — an operator pasting
      // their own code should not silently burn a sequence value.
      // A typed code is checked, then the series FOLLOWS it (the quotation
      // number's rule): the next automatic code is the typed one plus one.
      // An automatic one steps over codes already on file (typed or imported).
      if (body.code && (await tx.customer.findUnique({ where: { code: body.code } }))) {
        throw conflict(`Customer code "${body.code}" is already in use`);
      }
      const code = body.code || (await nextNumber('customer', tx, { ownerId: me.id }, codeTaken(tx)));
      const customer = await tx.customer.create({
        data: {
          code,
          name: body.name,
          legalName: body.legalName || null,
          tin: body.tin || null,
          subIndustryId: subIndustry?.id ?? null,
          industryId: team?.id ?? null,
          paymentTerms: tidyPaymentTerms(body.paymentTerms),
          creditLimit: body.creditLimit != null ? new Prisma.Decimal(body.creditLimit) : null,
          phone: body.phone || null,
          email: body.email || null,
          website: body.website || null,
          address: body.address || null,
          notes: body.notes || null,
          isActive: body.isActive,
          createdById: me.id,
        },
      });
      if (body.code) await setCounter('customer', body.code, tx, { mode: 'set' });
      return { customer, subIndustry };
    });

    await audit(
      {
        entityType: 'customer',
        entityId: customer.id,
        action: 'CREATED',
        summary: `Created customer ${customer.code} — ${customer.name}${subIndustry ? ` (${subIndustry.name})` : ''}`,
      },
      req,
    );
    res.status(201).json(customer);
  }),
);

customerRoutes.patch(
  '/:id',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    const body = parseBody(customerSchema.partial(), req.body);
    const before = await customerForEdit(currentUser(req), req.params.id);

    if (body.code && body.code !== before.code) {
      const clash = await prisma.customer.findUnique({ where: { code: body.code } });
      if (clash) throw conflict(`Customer code "${body.code}" is already in use`);
    }
    // Reclassifying never regenerates the code — identifiers do not move under
    // the quotations and invoices that carry them. The audit row records it.
    if (body.subIndustryId) await activeSubIndustry(prisma, body.subIndustryId);
    if (body.industryId) await activeTeam(prisma, body.industryId);

    const customer = await prisma.customer.update({
      where: { id: req.params.id },
      data: {
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.legalName !== undefined ? { legalName: body.legalName || null } : {}),
        ...(body.tin !== undefined ? { tin: body.tin || null } : {}),
        ...(body.subIndustryId !== undefined ? { subIndustryId: body.subIndustryId || null } : {}),
        ...(body.industryId !== undefined ? { industryId: body.industryId || null } : {}),
        ...(body.paymentTerms !== undefined ? { paymentTerms: tidyPaymentTerms(body.paymentTerms) } : {}),
        ...(body.creditLimit !== undefined
          ? { creditLimit: body.creditLimit != null ? new Prisma.Decimal(body.creditLimit) : null }
          : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
        ...(body.website !== undefined ? { website: body.website || null } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });

    await audit(
      {
        entityType: 'customer',
        entityId: customer.id,
        action: 'UPDATED',
        summary: `Updated customer ${customer.code} — ${customer.name}`,
        before,
        after: customer,
      },
      req,
    );
    res.json(customer);
  }),
);

customerRoutes.delete(
  '/:id',
  require_('gops.customers.delete'),
  handler(async (req, res) => {
    const customer = await prisma.customer.findUnique({ where: { id: req.params.id } });
    if (!customer) throw notFound('Customer not found');

    // Nothing references a customer yet. From Phase 3 a customer with
    // quotations, projects or invoices must be deactivated, never deleted —
    // commercial history cannot be allowed to lose its counterparty.
    await prisma.customer.delete({ where: { id: req.params.id } });
    await audit(
      {
        entityType: 'customer',
        entityId: req.params.id,
        action: 'DELETED',
        summary: `Deleted customer ${customer.code} — ${customer.name}`,
        before: customer,
      },
      req,
    );
    res.json({ ok: true });
  }),
);

// ── Contacts ─────────────────────────────────────────────────────────────────

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Contact name is required'),
  position: z.string().trim().optional().nullable(),
  email: z.string().trim().email('Enter a valid email').optional().nullable().or(z.literal('')),
  phone: z.string().trim().optional().nullable(),
  mobile: z.string().trim().optional().nullable(),
  isPrimary: z.boolean().default(false),
  notes: z.string().optional().nullable(),
});

customerRoutes.post(
  '/:id/contacts',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    const body = parseBody(contactSchema, req.body);
    const customer = await customerForEdit(currentUser(req), req.params.id);

    const contact = await prisma.$transaction(async (tx) => {
      // One person once per customer (2026-10-12): the quotation editor files
      // a contact as it is typed, and a double click or two people at once
      // must not file the same name twice. Locked on the customer's row so
      // the check and the insert are one decision.
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${req.params.id} FOR UPDATE`;
      const name = body.name.replace(/\s+/g, ' ');
      const same = await tx.customerContact.findFirst({
        where: { customerId: req.params.id, name: { equals: name, mode: 'insensitive' } },
        select: { name: true },
      });
      if (same) throw conflict(`${same.name} is already a contact of ${customer.name} — pick them from the list`);
      body.name = name;
      if (body.isPrimary) {
        await tx.customerContact.updateMany({
          where: { customerId: req.params.id },
          data: { isPrimary: false },
        });
      }
      return tx.customerContact.create({
        data: {
          customerId: req.params.id,
          name: body.name,
          position: body.position || null,
          email: body.email || null,
          phone: body.phone || null,
          mobile: body.mobile || null,
          isPrimary: body.isPrimary,
          notes: body.notes || null,
        },
      });
    });

    await audit(
      {
        entityType: 'customer',
        entityId: req.params.id,
        action: 'UPDATED',
        summary: `Added contact ${contact.name}`,
      },
      req,
    );
    res.status(201).json(contact);
  }),
);

customerRoutes.patch(
  '/:id/contacts/:contactId',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    await customerForEdit(currentUser(req), req.params.id);
    const body = parseBody(contactSchema.partial(), req.body);

    const contact = await prisma.$transaction(async (tx) => {
      const existing = await tx.customerContact.findFirst({
        where: { id: req.params.contactId, customerId: req.params.id },
      });
      if (!existing) throw notFound('Contact not found');

      if (body.isPrimary) {
        await tx.customerContact.updateMany({
          where: { customerId: req.params.id },
          data: { isPrimary: false },
        });
      }
      return tx.customerContact.update({
        where: { id: req.params.contactId },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.position !== undefined ? { position: body.position || null } : {}),
          ...(body.email !== undefined ? { email: body.email || null } : {}),
          ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
          ...(body.mobile !== undefined ? { mobile: body.mobile || null } : {}),
          ...(body.isPrimary !== undefined ? { isPrimary: body.isPrimary } : {}),
          ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        },
      });
    });

    await audit(
      {
        entityType: 'customer',
        entityId: req.params.id,
        action: 'UPDATED',
        summary: `Updated contact ${contact.name}`,
      },
      req,
    );
    res.json(contact);
  }),
);

customerRoutes.delete(
  '/:id/contacts/:contactId',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    await customerForEdit(currentUser(req), req.params.id);
    const contact = await prisma.customerContact.findFirst({
      where: { id: req.params.contactId, customerId: req.params.id },
    });
    if (!contact) throw notFound('Contact not found');

    await prisma.customerContact.delete({ where: { id: req.params.contactId } });
    await audit(
      {
        entityType: 'customer',
        entityId: req.params.id,
        action: 'UPDATED',
        summary: `Removed contact ${contact.name}`,
      },
      req,
    );
    res.json({ ok: true });
  }),
);

// ── Sites ────────────────────────────────────────────────────────────────────

const siteSchema = z.object({
  name: z.string().trim().min(2, 'Site name is required'),
  address: z.string().trim().optional().nullable(),
  city: z.string().trim().optional().nullable(),
  region: z.string().trim().optional().nullable(),
  contactId: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  isActive: z.boolean().default(true),
});

customerRoutes.post(
  '/:id/sites',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    const body = parseBody(siteSchema, req.body);
    await customerForEdit(currentUser(req), req.params.id);

    if (body.contactId) {
      const belongs = await prisma.customerContact.findFirst({
        where: { id: body.contactId, customerId: req.params.id },
      });
      if (!belongs) throw badRequest('That contact belongs to a different customer');
    }

    const site = await prisma.customerSite.create({
      data: {
        customerId: req.params.id,
        name: body.name,
        address: body.address || null,
        city: body.city || null,
        region: body.region || null,
        contactId: body.contactId || null,
        notes: body.notes || null,
        isActive: body.isActive,
      },
    });

    await audit(
      {
        entityType: 'customer',
        entityId: req.params.id,
        action: 'UPDATED',
        summary: `Added site ${site.name}`,
      },
      req,
    );
    res.status(201).json(site);
  }),
);

customerRoutes.patch(
  '/:id/sites/:siteId',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    await customerForEdit(currentUser(req), req.params.id);
    const body = parseBody(siteSchema.partial(), req.body);
    const existing = await prisma.customerSite.findFirst({
      where: { id: req.params.siteId, customerId: req.params.id },
    });
    if (!existing) throw notFound('Site not found');

    if (body.contactId) {
      const belongs = await prisma.customerContact.findFirst({
        where: { id: body.contactId, customerId: req.params.id },
      });
      if (!belongs) throw badRequest('That contact belongs to a different customer');
    }

    const site = await prisma.customerSite.update({
      where: { id: req.params.siteId },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.city !== undefined ? { city: body.city || null } : {}),
        ...(body.region !== undefined ? { region: body.region || null } : {}),
        ...(body.contactId !== undefined ? { contactId: body.contactId || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });

    await audit(
      { entityType: 'customer', entityId: req.params.id, action: 'UPDATED', summary: `Updated site ${site.name}` },
      req,
    );
    res.json(site);
  }),
);

customerRoutes.delete(
  '/:id/sites/:siteId',
  requireEdit('gops', 'customers'),
  handler(async (req, res) => {
    await customerForEdit(currentUser(req), req.params.id);
    const site = await prisma.customerSite.findFirst({
      where: { id: req.params.siteId, customerId: req.params.id },
    });
    if (!site) throw notFound('Site not found');

    await prisma.customerSite.delete({ where: { id: req.params.siteId } });
    await audit(
      { entityType: 'customer', entityId: req.params.id, action: 'UPDATED', summary: `Removed site ${site.name}` },
      req,
    );
    res.json({ ok: true });
  }),
);
