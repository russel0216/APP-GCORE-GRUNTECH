/**
 * "Invoices were just collected" (2026-12-02): the payment route calls
 * `invoicesCollected()` after a collection is committed, and a module that
 * cares subscribes with `onInvoicesCollected()` — the commission tells the
 * salesperson their order is fully collected and its commission may be filed.
 * A listener's failure is logged, never thrown: the collection stands.
 */
type Listener = (invoiceIds: string[]) => Promise<void>;
const listeners: Listener[] = [];

export function onInvoicesCollected(fn: Listener): void {
  listeners.push(fn);
}

export async function invoicesCollected(invoiceIds: string[]): Promise<void> {
  const ids = [...new Set(invoiceIds)].filter(Boolean);
  if (!ids.length) return;
  for (const fn of listeners) {
    try {
      await fn(ids);
    } catch (err) {
      console.error('[collection] a listener failed', err);
    }
  }
}
