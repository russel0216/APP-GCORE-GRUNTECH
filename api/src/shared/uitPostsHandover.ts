import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { audit } from './audit';
import { TEAM_POST_KEYS } from './teamPosts';

/**
 * Brian Jay Torres, UIT's Team Leader, Technical Manager, Sales Manager and
 * Aftermarket Manager, resigned (2026-12-01, the owner's call: "make Ricardo
 * Martinez and Salvador Ugaban either of them approve this for now as we
 * consolidate the personnel under Brian"). Once, by the seed: UIT's four
 * posts on Admin › Categories › Team managers become "These people" —
 * Ricardo and Salvador — so every UIT step those roles decide, and every
 * project still naming Brian as its Technical Manager, goes to either of
 * them. A UIT person whose "Reports to" is still Brian reaches them too
 * (`approversFor`'s SUPERVISOR case reads the team's Team Leader post when
 * the "Reports to" is inactive). Put a post back to "Its own team" when
 * UIT has its own manager again.
 */
export const UIT_HANDOVER_MARK = 'seed.uitPostsToRicardoSalvador20261201';
const PEOPLE = [
  { email: 'ricmartinez@gruntechnology.com', name: 'Ricardo Martinez' },
  { email: 'salvadorugaban@gruntechnology.com', name: 'Salvador Ugaban' },
];

export async function handOverUitPosts(): Promise<{ done: boolean; reason?: string; summary?: string } | null> {
  if (await prisma.setting.findUnique({ where: { key: UIT_HANDOVER_MARK } })) return null;
  const team = await prisma.industry.findFirst({ where: { code: 'UIT' }, select: { id: true } });
  if (!team) return { done: false, reason: 'no UIT team on file' };
  const ids: string[] = [];
  for (const p of PEOPLE) {
    const u =
      (await prisma.user.findFirst({ where: { email: { equals: p.email, mode: 'insensitive' }, isActive: true }, select: { id: true } })) ??
      (await prisma.user.findFirst({ where: { name: { equals: p.name, mode: 'insensitive' }, isActive: true }, select: { id: true } }));
    if (!u) return { done: false, reason: `no active login for ${p.name}` };
    ids.push(u.id);
  }
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const before = await tx.teamPost.findMany({ where: { teamId: team.id }, select: { roleKey: true, mode: true, sharedTeamIds: true, userIds: true } });
    for (const roleKey of TEAM_POST_KEYS) {
      await tx.teamPost.upsert({
        where: { teamId_roleKey: { teamId: team.id, roleKey } },
        create: { teamId: team.id, roleKey, mode: 'PEOPLE', userIds: ids },
        update: { mode: 'PEOPLE', userIds: ids, sharedTeamIds: [] },
      });
    }
    await audit(
      {
        entityType: 'industry',
        entityId: team.id,
        action: 'UPDATED',
        summary: "UIT's Team Leader, Technical Manager, Sales Manager and Aftermarket Manager posts given to Ricardo Martinez and Salvador Ugaban while Brian Jay Torres's people are consolidated (the owner's call)",
        before: { posts: before },
        after: { mode: 'PEOPLE', userIds: ids, roles: TEAM_POST_KEYS },
        actorName: 'System (seed)',
      },
      undefined,
      tx,
    );
    await tx.setting.create({
      data: { key: UIT_HANDOVER_MARK, value: { at: new Date().toISOString(), userIds: ids }, description: "seed: UIT's posts to Ricardo Martinez and Salvador Ugaban after Brian Jay Torres resigned, once (2026-12-01)" },
    });
  });
  return { done: true, summary: 'UIT posts → Ricardo Martinez, Salvador Ugaban' };
}
