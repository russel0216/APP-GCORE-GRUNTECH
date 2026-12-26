/**
 * Rounds a peso figure to the centavo. Kept in a file of its own so stock
 * code (chain.ts) can use it without importing finance.ts, which closed an
 * import loop: chain → finance → inventory → reorder → chain (2026-12-26).
 */
export const cents = (n: number) => Math.round(n * 100) / 100;
