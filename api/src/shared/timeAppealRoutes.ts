import { prisma } from '../prisma';

/**
 * TIME APPEALS (attendance corrections) route by WHO files them (2026-12-03,
 * the owner's call):
 *
 *   field crew  — Project Support, Project Lead, Technician:
 *                 Project Engineer › Team Leader › HR Officer
 *   engineers   — Project, Sales and Service Engineers:
 *                 Team Leader › HR Officer
 *   team heads  — Team Leader, Technical / Sales / Aftermarket Manager:
 *                 HR Officer
 *   BOSS staff  — everyone else holding a role (finance, accounting, HR,
 *                 purchasing, warehouse, design, marketing, admin):
 *                 their "Reports to" › HR Officer › HR Manager
 *
 * The four are ordinary `attendance_correction` workflows told apart by
 * their `optionLabel` (seeded in workflowSeeds.ts; an administrator edits
 * them in Admin › Approval Workflows). A person holding roles from two groups
 * takes the first that applies in the order above, from the top: heads, then
 * engineers, then crew, then BOSS. Only roles on the chart count (a role
 * with a level, `Role.rank`): anyone holding none, a route switched off or
 * its label changed, keeps the standard route (supervisor, then HR).
 */
export const TIME_APPEAL_OPTIONS = {
  crew: 'Time appeal — field crew',
  engineers: 'Time appeal — engineers',
  heads: 'Time appeal — team heads',
  boss: 'Time appeal — BOSS staff',
} as const;

export type TimeAppealGroup = keyof typeof TIME_APPEAL_OPTIONS;

const HEADS = ['team_leader', 'technical_manager', 'sales_manager', 'service_manager'];
const ENGINEERS = ['project_engineer', 'industry_specialist', 'service_engineer'];
const CREW = ['project_lead', 'service_technician', 'project_support'];

/** Which group the keys of a person's roles ON THE CHART put them in; null with none. Pure. */
export function timeAppealGroup(roleKeys: string[]): TimeAppealGroup | null {
  if (!roleKeys.length) return null;
  if (roleKeys.some((k) => HEADS.includes(k))) return 'heads';
  if (roleKeys.some((k) => ENGINEERS.includes(k))) return 'engineers';
  if (roleKeys.some((k) => CREW.includes(k))) return 'crew';
  return 'boss';
}

/** The route this requester's time appeal takes: `{ optionId }` for the engine (null is the standard route). */
export async function timeAppealRoute(requesterId: string | null | undefined): Promise<{ optionId: string | null; group: TimeAppealGroup | null }> {
  if (!requesterId) return { optionId: null, group: null };
  const roles = await prisma.userRole.findMany({ where: { userId: requesterId, role: { rank: { not: null } } }, select: { role: { select: { key: true } } } });
  const group = timeAppealGroup(roles.map((r) => r.role.key));
  if (!group) return { optionId: null, group: null };
  const workflow = await prisma.approvalWorkflow.findFirst({
    where: { documentType: 'attendance_correction', isActive: true, optionLabel: TIME_APPEAL_OPTIONS[group] },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return workflow ? { optionId: workflow.id, group } : { optionId: null, group: null };
}
