import type { CommissionStatus, PayrollRunStatus, Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { cents, num } from './finance';

/**
 * What a person may still have deducted on each cash advance they are
 * repaying: its balance less what other documents already RESERVE of it — a
 * commission not yet paid, a payslip not yet released (2026-12-24). One
 * reading for the commission's and the payslip's deduction, so the same
 * balance is never promised twice.
 */
export interface OpenAdvance {
  id: string;
  number: string;
  balance: number;
  reserved: number;
  free: number;
}

const COMMISSION_UNPAID: CommissionStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'];
const PAYROLL_UNRELEASED: PayrollRunStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'];

export async function openAdvances(
  userIds: string[],
  except: { commissionId?: string; payslipId?: string } = {},
  tx: Prisma.TransactionClient = prisma,
): Promise<Map<string, OpenAdvance[]>> {
  const out = new Map<string, OpenAdvance[]>();
  if (!userIds.length) return out;
  const rows = await tx.cashAdvance.findMany({
    where: { requestedById: { in: userIds }, repayable: true, status: 'RELEASED' },
    orderBy: { releasedAt: 'asc' },
    select: {
      id: true,
      number: true,
      requestedById: true,
      amountReleased: true,
      amountRefunded: true,
      commissionDeductions: {
        where: { request: { status: { in: COMMISSION_UNPAID }, ...(except.commissionId ? { id: { not: except.commissionId } } : {}) } },
        select: { caDeduction: true },
      },
      payslipLines: {
        where: { payslip: { included: true, run: { status: { in: PAYROLL_UNRELEASED } }, ...(except.payslipId ? { id: { not: except.payslipId } } : {}) } },
        select: { amount: true },
      },
    },
  });
  for (const r of rows) {
    const balance = cents(num(r.amountReleased) - num(r.amountRefunded));
    if (balance <= 0.005) continue;
    const reserved = cents(r.commissionDeductions.reduce((s, d) => s + num(d.caDeduction), 0) + r.payslipLines.reduce((s, l) => s + num(l.amount), 0));
    const list = out.get(r.requestedById) ?? [];
    list.push({ id: r.id, number: r.number, balance, reserved, free: cents(Math.max(0, balance - reserved)) });
    out.set(r.requestedById, list);
  }
  return out;
}
