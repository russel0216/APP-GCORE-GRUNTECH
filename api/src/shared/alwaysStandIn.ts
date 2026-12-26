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

/** Who is on the list, each put there once by the seed under their own mark. */
export const ALWAYS_STAND_IN_PEOPLE = [
  // Warehouse Officer: Dina Gasiong decides (2026-12-01).
  { mark: 'seed.alwaysStandInJeric20261201', email: 'jericgasiong@gruntechnology.com', name: 'Jeric Gasiong' },
  // Cost Controller: Carter Gasiong decides (2026-12-26, GT-PS-2026-0073).
  { mark: 'seed.alwaysStandInAyessa20261226', email: 'ayessayaya@gruntechnology.com', name: 'Ayessa Jane Yaya' },
] as const;

export async function alwaysStandInFor(tx: Prisma.TransactionClient = prisma): Promise<string[]> {
  const row = await tx.setting.findUnique({ where: { key: ALWAYS_STAND_IN_KEY } });
  const ids = (row?.value as { userIds?: unknown } | null)?.userIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * The ONE exception to "nobody decides a document they raised" (2026-12-26,
 * the owner's call on GT-PS-2026-0073): a named manager may stand in for a
 * named approver on their own document, on the document types listed. One
 * Setting row, `approvals.standInOwn` = [{ managerId, approverId,
 * documentTypes }] — both people are named, so it never passes to the
 * approver's next "Reports to". Read by `deciderFor()` alone.
 */
export const STAND_IN_OWN_KEY = 'approvals.standInOwn';
export const STAND_IN_OWN_MARK = 'seed.standInOwnCarter20261226';

export async function ownStandInFor(managerId: string, documentType: string, tx: Prisma.TransactionClient = prisma): Promise<string[]> {
  const row = await tx.setting.findUnique({ where: { key: STAND_IN_OWN_KEY } });
  if (!Array.isArray(row?.value)) return [];
  return (row.value as { managerId?: string; approverId?: string; documentTypes?: string[] }[])
    .filter((x) => x?.managerId === managerId && !!x.approverId && Array.isArray(x.documentTypes) && x.documentTypes.includes(documentType))
    .map((x) => x.approverId as string);
}

/** Once, by the seed: Carter Gasiong for Ayessa Jane Yaya, on pull-out slips he raised himself. */
export async function seedOwnStandIn(): Promise<{ done: boolean; reason?: string } | null> {
  if (await prisma.setting.findUnique({ where: { key: STAND_IN_OWN_MARK } })) return null;
  const login = (email: string) => prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
  const [carter, ayessa] = [await login('cartergasiong@gruntechnology.com'), await login('ayessayaya@gruntechnology.com')];
  if (!carter || !ayessa) return { done: false, reason: 'no login for Carter Gasiong or Ayessa Jane Yaya' };
  await prisma.$transaction(async (tx) => {
    const before = await tx.setting.findUnique({ where: { key: STAND_IN_OWN_KEY } });
    const value = [...(Array.isArray(before?.value) ? before.value : []), { managerId: carter.id, approverId: ayessa.id, documentTypes: ['pullout_slip'] }] as Prisma.InputJsonValue;
    await tx.setting.upsert({
      where: { key: STAND_IN_OWN_KEY },
      create: { key: STAND_IN_OWN_KEY, value, description: 'Managers who may stand in for a named approver on a document they raised themselves' },
      update: { value },
    });
    await audit(
      {
        entityType: 'setting',
        entityId: STAND_IN_OWN_KEY,
        action: 'UPDATED',
        summary: "Carter Gasiong may decide Ayessa Jane Yaya's step on pull-out slips he raised himself (the owner's call)",
        before: { value: before?.value ?? [] },
        after: { value },
        actorName: 'System (seed)',
      },
      undefined,
      tx,
    );
    await tx.setting.create({ data: { key: STAND_IN_OWN_MARK, value: { at: new Date().toISOString() }, description: "seed: Carter Gasiong for Ayessa Jane Yaya on his own pull-out slips, once" } });
  });
  return { done: true };
}

/** Once per person, by the seed: their "Reports to" may decide whatever waits on them. */
export async function seedAlwaysStandIn(): Promise<{ name: string; done: boolean; reason?: string }[]> {
  const results: { name: string; done: boolean; reason?: string }[] = [];
  for (const person of ALWAYS_STAND_IN_PEOPLE) {
    if (await prisma.setting.findUnique({ where: { key: person.mark } })) continue;
    const select = { id: true, name: true, supervisor: { select: { name: true } } } as const;
    const login =
      (await prisma.user.findFirst({ where: { email: { equals: person.email, mode: 'insensitive' } }, select })) ??
      (await prisma.user.findFirst({ where: { name: { equals: person.name, mode: 'insensitive' } }, select }));
    if (!login) {
      results.push({ name: person.name, done: false, reason: `no login for ${person.name}` });
      continue;
    }
    await prisma.$transaction(async (tx) => {
      const now = await alwaysStandInFor(tx);
      const userIds = [...new Set([...now, login.id])];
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
          summary: `${login.name}'s "Reports to" (${login.supervisor?.name ?? 'none set'}) may decide every approval that waits on them (the owner's call)`,
          before: { userIds: now },
          after: { userIds },
          actorName: 'System (seed)',
        },
        undefined,
        tx,
      );
      await tx.setting.create({ data: { key: person.mark, value: { at: new Date().toISOString() }, description: `seed: ${login.name}'s approvals may be decided by their "Reports to", once` } });
    });
    results.push({ name: login.name, done: true });
  }
  return results;
}
