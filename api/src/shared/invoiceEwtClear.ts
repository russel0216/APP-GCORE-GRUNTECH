import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { audit } from './audit';
import { cents, num, refreshSettlement } from './finance';

/**
 * The EWT invoices were raised with is taken off them, once (2026-12-02, the
 * owner's call: "Less: EWT 2% is showing — remove this, it is confusing, the
 * previous records too"). Since 2026-12-02 an invoice carries no EWT; what the
 * customer withholds is stated on the collection. For every live invoice whose
 * EWT came from the rate it was raised with (no collection states one):
 *
 * - paid short by it — the customer really withheld it — the shortfall is
 *   written onto its latest collection as the EWT withheld, so the invoice
 *   stays PAID and the EWT is the collection's (awaiting its BIR 2307);
 * - otherwise the EWT goes: the net collectible is the invoice total, and
 *   what is still owed follows (a partly paid invoice owes the EWT too).
 *
 * One audit row per invoice; marked by `seed.invoiceEwtCleared20261202`.
 */
export const INVOICE_EWT_CLEAR_MARK = 'seed.invoiceEwtCleared20261202';

export async function clearBilledInvoiceEwt(): Promise<{ cleared: number; movedToCollection: number } | null> {
  if (await prisma.setting.findUnique({ where: { key: INVOICE_EWT_CLEAR_MARK } })) return null;
  const invoices = await prisma.invoice.findMany({
    where: { status: { not: 'CANCELLED' }, ewtAmount: { gt: 0 }, allocations: { none: { ewtWithheld: { not: null } } } },
    select: { id: true, number: true, siNumber: true, status: true, invoiceTotal: true, ewtAmount: true, netCollectible: true },
  });
  let cleared = 0;
  let movedToCollection = 0;
  for (const inv of invoices) {
    await prisma.$transaction(async (tx) => {
      const allocations = await tx.paymentAllocation.findMany({
        where: { invoiceId: inv.id },
        select: { id: true, amount: true, payment: { select: { paymentDate: true, createdAt: true } } },
      });
      const collected = cents(allocations.reduce((s, a) => s + num(a.amount), 0));
      const total = num(inv.invoiceTotal);
      const short = cents(total - collected);
      const name = inv.siNumber ?? inv.number;
      if (inv.status === 'PAID' && short > 0.004 && allocations.length) {
        const latest = allocations
          .slice()
          .sort((a, b) => +b.payment.paymentDate - +a.payment.paymentDate || +b.payment.createdAt - +a.payment.createdAt)[0];
        await tx.paymentAllocation.update({ where: { id: latest.id }, data: { ewtWithheld: new Prisma.Decimal(short) } });
        await refreshSettlement(tx, 'invoice', inv.id);
        movedToCollection++;
        await audit({
          entityType: 'invoice',
          entityId: inv.id,
          action: 'UPDATED',
          summary: `${name}: the EWT it was raised with (${short.toFixed(2)}) is now stated on its collection as withheld by the customer`,
          before: { ewtAmount: num(inv.ewtAmount) },
          after: { ewtWithheldOnCollection: short },
        });
        return;
      }
      await tx.invoice.update({
        where: { id: inv.id },
        data: { ewtRate: new Prisma.Decimal(0), ewtAmount: new Prisma.Decimal(0), ewtAsBilled: null, netCollectible: inv.invoiceTotal },
      });
      await refreshSettlement(tx, 'invoice', inv.id);
      cleared++;
      await audit({
        entityType: 'invoice',
        entityId: inv.id,
        action: 'UPDATED',
        summary: `${name}: the EWT it was raised with (${num(inv.ewtAmount).toFixed(2)}) taken off — the invoice total is owed; a collection states what the customer withholds`,
        before: { ewtAmount: num(inv.ewtAmount), netCollectible: num(inv.netCollectible) },
        after: { ewtAmount: 0, netCollectible: total },
      });
    });
  }
  await prisma.setting.create({ data: { key: INVOICE_EWT_CLEAR_MARK, value: { at: new Date().toISOString(), cleared, movedToCollection }, description: 'seed: the EWT invoices were raised with taken off, once (2026-12-02)' } });
  return { cleared, movedToCollection };
}
