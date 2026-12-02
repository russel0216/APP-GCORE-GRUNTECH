import { Prisma } from '@prisma/client';

/**
 * Whether a purchase order is an IMPORTATION (2026-12-02, the owner's call:
 * "how should we change the P.O. as non VAT in local purchase"). Until then
 * an order with no VAT WAS an importation, so a local supplier selling
 * without VAT went to the Purchasing Manager (Importation). The order now
 * says so itself (`PurchaseOrder.importation`); an order saved before keeps
 * the old reading — no VAT is an importation — until somebody saves it.
 */
export function isImportationOrder(po: { importation?: boolean | null; vatRate: Prisma.Decimal | number }): boolean {
  if (po.importation !== null && po.importation !== undefined) return po.importation;
  return Number(po.vatRate) === 0;
}
