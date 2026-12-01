import type { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { audit } from './audit';

/**
 * Approvers whose "Reports to" may decide, unseen, every step they could —
 * on EVERY route, not only those with "A manager may stand in" ticked
 * (2026-12-01, the owner's call: "while Jeric is reporting to Dina, make her
 * override also all the approval of Jeric"). One Setting row,
 * `approvals.alwaysStandIn` = { userIds }, read by `deciderFor()`. The
 * manager is never listed, queued or told — the stand-in rule — and their
 * decision is recorded in their own name, "standing in for" the approver.
 */
export const ALWAYS_STAND_IN_KEY = 'approvals.alwaysStandIn';
export const ALWAYS_STAND_IN_MARK = 'seed.alwaysStandInJeric20261201';

export async function alwaysStandInFor(tx: Prisma.TransactionClient = prisma): Promise<string[]> {
  const row = await tx.setting.findUnique({ where: { key: ALWAYS_STAND_IN_KEY } });
  const ids = (row?.value as { userIds?: unknown } | null)?.userIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}

/** Once, by the seed: Jeric Gasiong (Warehouse Officer) on the list, so Dina Gasiong, his "Reports to", may decide whatever waits on him. */
export async function seedAlwaysStandIn(): Promise<{ done: boolean; reason?: string } | null> {
  if (await prisma.setting.findUnique({ where: { key: ALWAYS_STAND_IN_MARK } })) return null;
  const jeric =
    (await prisma.user.findFirst({ where: { email: { equals: 'jericgasiong@gruntechnology.com', mode: 'insensitive' } }, select: { id: true } })) ??
    (await prisma.user.findFirst({ where: { name: { equals: 'Jeric Gasiong', mode: 'insensitive' } }, select: { id: true } }));
  if (!jeric) return { done: false, reason: 'no login for Jeric Gasiong' };
  await prisma.$transaction(async (tx) => {
    const now = await alwaysStandInFor(tx);
    const userIds = [...new Set([...now, jeric.id])];
    await tx.setting.upsert({
      where: { key: ALWAYS_STAND_IN_KEY },
      create: { key: ALWAYS_STAND_IN_KEY, value: { userIds }, description: 'Approvers whose "Reports to" may decide every step they could, on every route' },
      update: { value: { userIds } },
    });
    await audit(
      {
        entityType: 'setting',
        entityId: ALWAYS_STAND_IN_KEY,
        action: 'UPDATED',
        summary: "Jeric Gasiong's \"Reports to\" (Dina Gasiong) may decide every approval that waits on him (the owner's call)",
        before: { userIds: now },
        after: { userIds },
        actorName: 'System (seed)',
      },
      undefined,
      tx,
    );
    await tx.setting.create({ data: { key: ALWAYS_STAND_IN_MARK, value: { at: new Date().toISOString() }, description: "seed: Jeric Gasiong's approvals may be decided by his \"Reports to\", once (2026-12-01)" } });
  });
  return { done: true };
}
