/**
 * The sales order's files, given once to the invoice requests (and the invoices
 * they raised) made before a request took them (2026-12-02, the owner's report:
 * "when invoice requested, all the attachments are dropped"). New requests copy
 * them at creation (routes/invoiceRequests.ts, copyOrderFiles).
 *
 * Once, marked by INVOICE_REQUEST_FILES_MARK. A request or invoice that already
 * holds a "From sales order" copy is left alone; a cancelled request is skipped.
 */
import { prisma } from '../prisma';
import { copyAttachments } from './pdfAttachments';

export const INVOICE_REQUEST_FILES_MARK = 'seed.invoiceRequestOrderFiles20261202';

async function hasOrderCopies(entityType: string, entityId: string): Promise<boolean> {
  return !!(await prisma.attachment.findFirst({ where: { entityType, entityId, caption: { startsWith: 'From sales order' } }, select: { id: true } }));
}

export async function backfillInvoiceRequestFiles(): Promise<{ requests: number; invoices: number; files: number } | null> {
  if (await prisma.setting.findUnique({ where: { key: INVOICE_REQUEST_FILES_MARK } })) return null;
  const rows = await prisma.invoiceRequest.findMany({
    where: { status: { not: 'CANCELLED' } },
    select: { id: true, requestedById: true, salesOrderId: true, invoiceId: true, parts: { select: { salesOrderId: true } } },
  });
  let requests = 0;
  let invoices = 0;
  let files = 0;
  for (const r of rows) {
    const orderIds = [...new Set([r.salesOrderId, ...r.parts.map((p) => p.salesOrderId)])];
    const orders = await prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, number: true } });
    const targets: { entityType: string; entityId: string }[] = [];
    if (!(await hasOrderCopies('invoice_request', r.id))) targets.push({ entityType: 'invoice_request', entityId: r.id });
    if (r.invoiceId && !(await hasOrderCopies('invoice', r.invoiceId))) targets.push({ entityType: 'invoice', entityId: r.invoiceId });
    for (const t of targets) {
      let n = 0;
      for (const o of orders) {
        n += await copyAttachments({ entityType: 'sales_order', entityId: o.id }, t, `From sales order ${o.number}`, r.requestedById).catch((err) => {
          console.error('[invoice-request files] could not copy', err);
          return 0;
        });
      }
      if (n) {
        files += n;
        if (t.entityType === 'invoice') invoices++;
        else requests++;
      }
    }
  }
  await prisma.setting.create({ data: { key: INVOICE_REQUEST_FILES_MARK, value: { at: new Date().toISOString(), requests, invoices, files }, description: "seed: the sales order's files given to invoice requests and their invoices, once (2026-12-02)" } });
  return { requests, invoices, files };
}
