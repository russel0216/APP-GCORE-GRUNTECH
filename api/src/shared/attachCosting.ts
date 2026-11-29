import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { audit } from './audit';
import { revisionCostingIds, setRevisionCostings } from './costingSets';

/**
 * A costing made AFTER its quotation was approved, put in its real author's
 * name and attached to that approved quotation ONCE, by the seed (2026-11-29,
 * the owner's call on GT-COST-2026-0074, the Amherst R.O. VFD controller:
 * "the author of costing should be Jhon Russel Balicas" and "force it for this
 * costing" — link it to Camille's approved quotation without pulling it back).
 *
 * Only which costing stands behind the approved revision changes: its lines,
 * prices, totals and approval stay as they are (the link is internal, never
 * printed). The costing keeps its status, so it still goes for approval in its
 * author's name; a job order approved after that builds the project from it.
 *
 * Waits, unmarked, while anything is not as expected: the costing or the
 * quotation is missing, the costing is with the approver, the revision is not
 * the approved one, or a project already stands on the quotation.
 */
export interface AttachCosting {
  mark: string;
  costingNumber: string;
  quotationNumber: string;
  /** The author by name, as Admin › Users has them. */
  authorName: string;
}

export const AMHERST_RO_COSTING: AttachCosting = {
  mark: 'seed.amherstRoCosting20261129',
  costingNumber: 'GT-COST-2026-0074',
  quotationNumber: '0832610003',
  authorName: 'Jhon Russel Balicas',
};

type Result = { done: true; summary: string } | { done: false; reason: string } | null;

export async function attachCostingOnce(p: AttachCosting, opts: { force?: boolean } = {}): Promise<Result> {
  if (!opts.force && (await prisma.setting.findUnique({ where: { key: p.mark } }))) return null;

  const costing = await prisma.costing.findFirst({
    where: { number: p.costingNumber },
    select: { id: true, number: true, status: true, ownerId: true, customerId: true, owner: { select: { name: true } } },
  });
  if (!costing) return { done: false, reason: `${p.costingNumber} is not on file` };
  if (costing.status === 'PENDING_APPROVAL') return { done: false, reason: `${p.costingNumber} is with the approver` };

  const quotation = await prisma.quotation.findFirst({
    where: { number: p.quotationNumber },
    select: { id: true, number: true, customerId: true, revisions: { where: { status: 'APPROVED' }, select: { id: true, revision: true, costingId: true } } },
  });
  if (!quotation) return { done: false, reason: `quotation ${p.quotationNumber} is not on file` };
  if (quotation.revisions.length !== 1) return { done: false, reason: `quotation ${p.quotationNumber} has ${quotation.revisions.length} approved revisions` };
  if (costing.customerId && costing.customerId !== quotation.customerId) {
    return { done: false, reason: `${p.costingNumber} was costed for another customer` };
  }
  const revision = quotation.revisions[0];
  const built = await prisma.job.count({ where: { quotationRevision: { quotationId: quotation.id }, status: { not: 'CANCELLED' } } });
  if (built) return { done: false, reason: `a project already stands on quotation ${p.quotationNumber}` };

  const author = await prisma.user.findFirst({ where: { name: p.authorName, isActive: true }, select: { id: true, name: true } });
  if (!author) return { done: false, reason: `no active login named ${p.authorName}` };

  const said: string[] = [];
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (costing.ownerId !== author.id) {
      await tx.costing.update({ where: { id: costing.id }, data: { ownerId: author.id } });
      await audit(
        {
          entityType: 'costing',
          entityId: costing.id,
          action: 'UPDATED',
          summary: `Author of costing ${costing.number} changed from ${costing.owner.name} to ${author.name} (the owner's call)`,
          before: { ownerId: costing.ownerId },
          after: { ownerId: author.id },
          actorName: 'System (seed)',
        },
        undefined,
        tx,
      );
      said.push(`in ${author.name}'s name`);
    }
    const ids = await revisionCostingIds(revision, tx);
    if (!ids.includes(costing.id)) {
      await setRevisionCostings(tx, revision.id, [...ids, costing.id]);
      await audit(
        {
          entityType: 'quotation',
          entityId: quotation.id,
          action: 'UPDATED',
          summary: `Revision ${revision.revision}: costing ${costing.number} attached behind the approved revision (the owner's call; lines, prices and approval unchanged)`,
          after: { costingIds: [...ids, costing.id] },
          actorName: 'System (seed)',
        },
        undefined,
        tx,
      );
      said.push(`attached to ${quotation.number} R${revision.revision}`);
    }
    await tx.setting.upsert({ where: { key: p.mark }, create: { key: p.mark, value: { at: new Date().toISOString() } }, update: { value: { at: new Date().toISOString() } } });
  });
  return { done: true, summary: said.join(', ') || 'already as asked' };
}
