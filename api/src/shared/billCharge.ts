import type { Prisma } from '@prisma/client';
import { OFFICE_LINE_SELECT } from './officeBudget';

/**
 * What a supplier bill is charged to (2026-12-25, help tickets
 * GT-HT-2026-0060 and 0061: "please indicate which project allocated").
 *
 * READ off the bill and the order it names, never stored: the bill's own
 * project or office budget line, else what its purchase order was bought for
 * — a project (several, on a batch order), a sales order, a quotation, office
 * budget lines or the warehouse's stock. A bill naming none of them is NONE,
 * said as "Not allocated" — a warning, never a refusal (the owner's call).
 */
export type BillChargeKind = 'PROJECT' | 'OFFICE' | 'SALES_ORDER' | 'QUOTATION' | 'STOCK' | 'NONE';

export interface BillCharge {
  kind: BillChargeKind;
  /** Each place in words, "GT-PRJ-2026-0008 — Name", with the page that shows it. */
  places: { label: string; link: string | null }[];
  /** The places in one line. */
  label: string;
}

export const NOT_ALLOCATED = 'Not allocated';

const JOB = { select: { id: true, number: true, name: true } } as const;

/** What a query of bills must read for `billCharge()`. */
export const BILL_CHARGE_SELECT = {
  job: JOB,
  costCategory: { select: { id: true, name: true } },
  officeBudgetLine: OFFICE_LINE_SELECT,
  order: {
    select: {
      id: true,
      number: true,
      kind: true,
      job: JOB,
      salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
      quotation: { select: { id: true, number: true, customer: { select: { name: true } } } },
      warehouse: { select: { name: true } },
      items: {
        select: {
          officeBudgetLine: OFFICE_LINE_SELECT,
          requestItem: { select: { request: { select: { job: JOB } } } },
        },
        orderBy: { sortOrder: 'asc' as const },
      },
    },
  },
} satisfies Prisma.SupplierBillSelect;

type ChargeRow = Prisma.SupplierBillGetPayload<{ select: typeof BILL_CHARGE_SELECT }>;

/** A live bill that names no project, order or office budget line. */
export const NOT_ALLOCATED_WHERE: Prisma.SupplierBillWhereInput = {
  jobId: null,
  orderId: null,
  officeBudgetLineId: null,
  status: { not: 'CANCELLED' },
};

type Place = BillCharge['places'][number];

export function billCharge(row: ChargeRow): BillCharge {
  const of = (kind: BillChargeKind, found: Place[]): BillCharge => {
    const places = [...new Map(found.map((p) => [p.label, p])).values()];
    return { kind, places, label: places.map((p) => p.label).join('; ') };
  };
  const project = (j: { id: string; number: string; name: string }, line?: string | null): Place => ({
    label: `${j.number} — ${j.name}${line ? ` · ${line}` : ''}`,
    link: `/g-ops/projects/${j.id}`,
  });
  const office = (l: NonNullable<ChargeRow['officeBudgetLine']>): Place => ({
    label: `${l.budget.name} — ${l.code} ${l.name}`,
    link: `/g-fin/operations-budget?budget=${l.budget.id}&line=${l.id}`,
  });

  if (row.job) return of('PROJECT', [project(row.job, row.costCategory?.name)]);
  if (row.officeBudgetLine) return of('OFFICE', [office(row.officeBudgetLine)]);

  const o = row.order;
  if (!o) return of('NONE', [{ label: NOT_ALLOCATED, link: null }]);
  if (o.job) return of('PROJECT', [project(o.job)]);
  if (o.salesOrder) {
    return of('SALES_ORDER', [{ label: `Sales order ${o.salesOrder.number} — ${o.salesOrder.customer.name}`, link: `/g-ops/sales-orders/${o.salesOrder.id}` }]);
  }
  if (o.quotation) {
    return of('QUOTATION', [{ label: `Quotation ${o.quotation.number} — ${o.quotation.customer.name}`, link: `/g-ops/quotations/${o.quotation.id}` }]);
  }
  const lines = o.items.flatMap((i) => (i.officeBudgetLine ? [office(i.officeBudgetLine)] : []));
  if (lines.length) return of('OFFICE', lines);
  // One order raised from several projects' requests.
  const projects = o.items.flatMap((i) => (i.requestItem?.request.job ? [project(i.requestItem.request.job)] : []));
  if (projects.length) return of('PROJECT', projects);
  return of('STOCK', [{ label: `Warehouse stock${o.warehouse ? ` — ${o.warehouse.name}` : ''}`, link: null }]);
}
