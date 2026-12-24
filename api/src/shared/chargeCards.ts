import { prisma } from '../prisma';
import { chargeAgainstBudget, type ChargeBasis } from './projectBudget';
import { chargeAgainstOffice } from './officeBudget';
import { chargeGroups, linesAsCharges, type LineCharge } from './lineCharges';
import { salesOrderSpend } from './orderStock';
import { requestGroups } from './budgetRequestCharges';

/**
 * "Against the budgets" for a document charged line by line (2026-11-11): one
 * card per place its lines land — a project's budget line (Budget Monitoring's
 * own figures) or an office line — each in the one-place card's shape
 * (`chargeAgainstBudget()` / `chargeAgainstOffice()`), so the page and the
 * paper draw every block alike. `title` names the place.
 */
export interface PlaceCard {
  title: string;
  budget: NonNullable<Awaited<ReturnType<typeof chargeAgainstOffice>>> | Awaited<ReturnType<typeof chargeAgainstBudget>> | OrderCharge;
}

/**
 * "Against the sales order's cost" for a reimbursement (2026-12-24): the
 * order's quoted cost less what was bought and spent for it
 * (`salesOrderSpend()`), this claim, and what is left — the project card's
 * shape, one whole-cost row. Over is said, never refused.
 */
export async function chargeAgainstOrder(input: { salesOrderId: string; amount: number; basis: ChargeBasis; claimId: string }) {
  const settled = input.basis === 'settled' || input.basis === 'closed';
  const spend = await salesOrderSpend(input.salesOrderId, prisma, settled ? {} : { excludeClaimId: input.claimId });
  if (!spend) return null;
  const line = {
    id: 'whole',
    code: '',
    name: `Sales order ${spend.number}`,
    budgeted: spend.quoted,
    committed: spend.committed,
    incurred: spend.incurred,
    consumed: 0,
    requested: spend.requested,
    available: spend.left,
  };
  const thisDocument = settled ? 0 : Math.round(input.amount * 100) / 100;
  const after = Math.round((spend.left - thisDocument) * 100) / 100;
  return {
    source: 'sales_order' as const,
    perLine: false,
    line,
    lines: [line],
    total: line,
    availableBefore: spend.left,
    thisRequest: thisDocument,
    availableAfter: after,
    over: after < 0,
    overBy: after < 0 ? Math.round(-after * 100) / 100 : 0,
    requested: spend.requested,
    settled,
    basis: input.basis,
  };
}

export type OrderCharge = NonNullable<Awaited<ReturnType<typeof chargeAgainstOrder>>>;

const claimBasis = (status: string): ChargeBasis =>
  ['APPROVED', 'REIMBURSED', 'SETTLED'].includes(status) ? 'settled' : ['REJECTED', 'CANCELLED'].includes(status) ? 'closed' : 'asked';

/** A claim charged whole to a sales order; null for any other. */
export async function claimOrder(claim: { id: string; salesOrderId?: string | null; status: string; total: unknown }) {
  if (!claim.salesOrderId) return null;
  return chargeAgainstOrder({ salesOrderId: claim.salesOrderId, amount: Number(claim.total), basis: claimBasis(claim.status), claimId: claim.id });
}

async function cardsFor(
  groups: { charge: LineCharge; amount: number }[],
  basis: ChargeBasis,
  own: { expenseClaimId?: string; budgetRequestId?: string },
  exclude?: { sourceType: string; sourceId: string },
): Promise<PlaceCard[]> {
  const jobIds = [...new Set(groups.map((g) => g.charge.jobId).filter((id): id is string => !!id))];
  const jobs = jobIds.length ? await prisma.job.findMany({ where: { id: { in: jobIds } }, select: { id: true, number: true, name: true } }) : [];
  const out: PlaceCard[] = [];
  for (const g of groups) {
    if (g.charge.officeBudgetLineId) {
      const card = await chargeAgainstOffice({ lineId: g.charge.officeBudgetLineId, amount: g.amount, basis, own });
      if (card) out.push({ title: `Office · ${card.office.name} · ${card.line.name}`, budget: card });
    } else if (g.charge.salesOrderId && own.expenseClaimId) {
      const card = await chargeAgainstOrder({ salesOrderId: g.charge.salesOrderId, amount: g.amount, basis, claimId: own.expenseClaimId });
      if (card) out.push({ title: card.line.name, budget: card });
    } else if (g.charge.jobId && g.charge.costCategoryId) {
      const card = await chargeAgainstBudget({ jobId: g.charge.jobId, costCategoryId: g.charge.costCategoryId, amount: g.amount, basis, exclude, own });
      const job = jobs.find((j) => j.id === g.charge.jobId);
      out.push({ title: `${job?.number ?? 'Project'} — ${job?.name ?? ''} · ${card.line?.name ?? 'budget line'}`, budget: card });
    }
  }
  return out;
}

/** A split claim's places: its receipts' amounts per place, until approved; then each place as it stands. */
export async function claimCards(claim: { id: string; split: boolean; status: string; jobId: string | null; costCategoryId: string | null; officeBudgetLineId: string | null }): Promise<PlaceCard[]> {
  if (!claim.split) return [];
  const lines = await prisma.expenseClaimLine.findMany({ where: { claimId: claim.id }, orderBy: { sortOrder: 'asc' } });
  return cardsFor(
    chargeGroups(linesAsCharges(claim, lines)),
    claimBasis(claim.status),
    { expenseClaimId: claim.id },
    { sourceType: 'expense_claim', sourceId: claim.id },
  );
}

/** A split budget request's places: what each item group asks, then the cash out by share once released. */
export async function requestCards(request: { id: string; split: boolean; status: string; amount: unknown; amountReleased: unknown; amountRefunded: unknown }): Promise<PlaceCard[]> {
  if (!request.split) return [];
  const settled = ['LIQUIDATED', 'REJECTED', 'CANCELLED'].includes(request.status);
  const out = ['RELEASED', 'REFUND_DUE'].includes(request.status);
  const groups = await requestGroups(request.id);
  const asked = Number(request.amount);
  const cash = Math.max(0, Number(request.amountReleased) - Number(request.amountRefunded));
  const scaled = out && asked > 0 ? groups.map((g) => ({ ...g, amount: Math.round(((cash * g.amount) / asked) * 100) / 100 })) : groups;
  return cardsFor(
    scaled,
    settled ? (['REJECTED', 'CANCELLED'].includes(request.status) ? 'closed' : 'settled') : out ? 'released' : 'asked',
    { budgetRequestId: request.id },
    { sourceType: 'budget_request', sourceId: request.id },
  );
}

/** The approvers' bell: each place and what is left after, in a few words. */
export function cardsPosition(cards: PlaceCard[], money: (n: number) => string): string {
  return cards
    .map((c) => `${c.title.split(' · ').slice(-1)[0]} ${c.budget.over ? `over by ${money(c.budget.overBy)}` : `${money(c.budget.availableAfter)} left`}`)
    .join('; ');
}
