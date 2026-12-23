import type { Prisma } from '@prisma/client';
import { badRequest } from '../http/kit';

/** A job order with a commission standing on it is not pulled back or cancelled (2026-12-23) — people are being paid for its work. */
export async function refuseWhileCommissioned(tx: Prisma.TransactionClient, jobOrderId: string, number: string): Promise<void> {
  const standing = await tx.commissionRequest.findFirst({ where: { jobOrderId, status: { not: 'CANCELLED' } }, select: { number: true } });
  if (standing) throw badRequest(`${number} has commission request ${standing.number} on it — cancel that first`);
}
