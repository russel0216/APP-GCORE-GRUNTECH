/**
 * Audits every active approval workflow for routing that cannot work.
 *
 *   npx tsx scripts/audit-workflows.ts
 *
 * Two seeded workflows shipped with the same latent fault — a step routed to
 * the very role that normally raises the document, so the only eligible
 * approver was the requester and nothing could move. Both were found one at a
 * time, by a document refusing to submit. This finds the rest at once.
 *
 * Read-only. Safe to run against production.
 */

import { prisma } from '../src/prisma';
import { IMPORTATION_ROLES, TEAM_FIRST_ROLES } from '../src/shared/approvals';

/**
 * Who normally raises each document type. Not a rule the system enforces —
 * just the realistic case, which is what a routing check has to consider.
 */
const TYPICAL_REQUESTER: Record<string, string[]> = {
  // A sales order's commission (2026-10-16): the salesperson or their Team Leader.
  commission: ['sales', 'industry_specialist', 'team_leader'],
  // The HR Officer prepares it (2026-12-24).
  payroll_run: ['hr'],
  leave_request: ['employee', 'supervisor', 'project_engineer', 'service_engineer'],
  overtime_request: ['employee', 'project_engineer', 'service_engineer'],
  attendance_correction: ['employee', 'project_engineer', 'service_engineer'],
  // The routing sheet of 2026-10-13: Project Engineers, Industry
  // Specialists, Technical Managers and Team Leaders prepare requisitions.
  purchase_request: ['project_engineer', 'industry_specialist', 'technical_manager', 'team_leader', 'project_manager', 'service_engineer', 'procurement', 'project_lead'],
  // Project cash: the team asks — engineers, specialists, Back Support,
  // Team Leaders and the Finance Manager (the sheet of 2026-10-13).
  travel_request: ['project_engineer', 'industry_specialist', 'back_support', 'team_leader', 'finance_manager', 'project_manager', 'project_lead'],
  budget_request: ['project_engineer', 'industry_specialist', 'back_support', 'team_leader', 'finance_manager', 'project_manager', 'project_lead'],
  // The routing sheet (2026-10-12): Industry Specialists, Team Leaders and
  // the CEO / President all prepare them, on the one route.
  quotation: ['industry_specialist', 'sales', 'team_leader', 'ceo', 'sales_manager'],
  sales_order: ['industry_specialist', 'sales', 'team_leader', 'ceo', 'sales_manager'],
  // The costing route starts with an engineer (2026-10-09); sales and the
  // project managers still cost work too, and a Technical Manager may.
  costing: ['project_engineer', 'sales', 'sales_manager', 'project_manager', 'technical_manager', 'team_leader'],
  progress_report: ['project_engineer', 'sales', 'industry_specialist', 'team_leader', 'project_manager', 'technical_manager', 'project_lead'],
  progress_billing: ['project_engineer', 'sales', 'industry_specialist', 'team_leader', 'project_manager', 'technical_manager'],
  // A project's drawings sent for internal approval (2026-10-13): the
  // engineers and managers on the project raise them, a Technical Manager may.
  plan_approval: ['project_engineer', 'project_manager', 'technical_manager'],
  // The project's kick-off Gantt chart is prepared by its Project Engineer (2026-10-22).
  gantt_chart: ['project_engineer', 'project_lead'],
  schedule_change: ['project_engineer', 'project_lead'],
  stock_adjustment: ['warehouse_supervisor'],
  statement: ['finance', 'credit_collection'],
  // G-HR › Hiring (2026-10-21): the hiring manager raises the request; HR prepares the contract.
  manpower_request: ['technical_manager', 'team_leader', 'service_manager'],
  employment_contract: ['hr'],
  // Admin Back Support and the Purchasing Manager prepare them (2026-10-13).
  // The Purchasing Manager (Importation) signs the no-VAT orders (2026-10-17).
  purchase_order: ['back_support', 'purchasing_manager', 'purchasing_manager_import', 'procurement'],
  receiving: ['warehouse', 'warehouse_supervisor'],
  stock_issue: ['warehouse', 'warehouse_supervisor'],
  // Anyone may ask to borrow a tool (2026-10-14); the warehouse writes a walk-in's.
  borrow_slip: ['employee', 'warehouse'],
  pullout_slip: ['warehouse', 'warehouse_supervisor'],
  expense: ['employee', 'project_engineer', 'sales'],
  // A supplier's invoice arrives in finance, so finance keys it in. Routing a
  // step back to finance is the same fault the budget-request and
  // purchase-order workflows both shipped with.
  supplier_bill: ['finance', 'procurement'],
  invoice_request: ['sales', 'industry_specialist', 'team_leader'],
  cad_job_order: ['sales', 'industry_specialist', 'project_engineer', 'technical_manager'],
  cash_advance: ['employee', 'project_engineer', 'service_engineer', 'sales', 'project_manager', 'finance'],
  job_order: ['sales', 'sales_manager', 'service_engineer'],
  service_job_order: ['service_engineer', 'sales', 'industry_specialist', 'service_manager'],
  // HR raises a clearance for an employee with no login, and an evaluation
  // for one with no supervisor — so HR is a requester on both, and a lone HR
  // holder would be approving their own work.
  clearance: ['employee', 'hr'],
  evaluation: ['supervisor', 'project_manager', 'service_manager', 'sales_manager', 'hr'],
  training_certification: ['employee', 'trainer', 'supervisor', 'project_engineer', 'service_engineer'],
};

async function main() {
  const workflows = await prisma.approvalWorkflow.findMany({
    where: { isActive: true },
    include: {
      steps: { orderBy: { sequence: 'asc' }, include: { role: true, user: true } },
    },
    orderBy: [{ documentType: 'asc' }, { name: 'asc' }],
  });

  const roleMembers = new Map<string, string[]>();
  const roleKeyById = new Map<string, string>();
  for (const role of await prisma.role.findMany({
    include: { users: { where: { user: { isActive: true } }, include: { user: true } } },
  })) {
    roleMembers.set(role.key, role.users.map((u) => u.user.name));
    roleKeyById.set(role.id, role.key);
  }

  // SUPERVISOR falls back to HR when the requester has no supervisor set. That
  // fallback is only a fallback if somebody holds HR — otherwise anyone without
  // a supervisor files into a void.
  const hrHolders = (roleMembers.get('hr') ?? []).length;
  const unsupervised = await prisma.user.count({ where: { isActive: true, supervisorId: null } });
  // A PROJECT_MANAGER step needs the project to name one.
  const unmanagedJobs = await prisma.job.count({
    where: { projectManagerId: null, status: { in: ['PLANNING', 'IN_PROGRESS'] } },
  });

  let problems = 0;
  console.log('\nApproval workflow routing audit\n');

  for (const wf of workflows) {
    const issues: string[] = [];
    const notes: string[] = [];
    // On a route where the preparer signs the steps they hold
    // (`preparerSigns`, 2026-10-12), a step routed to the role that raises
    // the document is not a stall: its holder signs it on submitting.
    const signsOwn = wf.preparerSigns;

    for (const step of wf.steps) {
      if (step.approverType === 'ROLE') {
        const key = step.role?.key;
        const members = key ? (roleMembers.get(key) ?? []) : [];

        if (members.length === 0) {
          issues.push(
            `step ${step.sequence} "${step.name}" routes to ${step.role?.name ?? 'a deleted role'}, which nobody holds — documents will stall`,
          );
        } else if (members.length === 1) {
          // One holder is only a problem if they are also the likely requester.
          const likely = TYPICAL_REQUESTER[wf.documentType] ?? [];
          if (key && likely.includes(key) && !signsOwn) {
            issues.push(
              `step ${step.sequence} "${step.name}" routes to ${step.role?.name} — the role that normally RAISES this document — and only ${members[0]} holds it, so they would be approving their own work`,
            );
          }
        }

        // The structural version of the same fault, independent of headcount.
        const likely = TYPICAL_REQUESTER[wf.documentType] ?? [];
        if (step.sequence === 1 && key && likely.length === 1 && likely[0] === key && !signsOwn) {
          issues.push(
            `step 1 routes to ${step.role?.name}, which is the only role that raises this document — nobody could ever approve it`,
          );
        }
      }

      // A Purchasing Manager step on an importation goes to the Purchasing
      // Manager (Importation) (2026-10-17); unheld, the local manager decides
      // importations too — said, not a problem.
      if (step.approverType === 'ROLE' && step.role?.key && IMPORTATION_ROLES[step.role.key] && !(roleMembers.get(IMPORTATION_ROLES[step.role.key]) ?? []).length) {
        notes.push(`step ${step.sequence} "${step.name}": nobody holds ${IMPORTATION_ROLES[step.role.key]}, so the local ${step.role.name} decides importations too`);
      }

      if (step.approverType === 'USER' && !step.user) {
        issues.push(`step ${step.sequence} "${step.name}" names a person who no longer exists`);
      }
      if (step.approverType === 'HR' && hrHolders === 0) {
        issues.push(`step ${step.sequence} "${step.name}" routes to HR, which nobody holds`);
      }
      // The HR-typed version of the single-holder fault: on a document HR
      // sometimes raises, one HR holder is the requester and the approver.
      if (
        step.approverType === 'HR' &&
        hrHolders === 1 &&
        (TYPICAL_REQUESTER[wf.documentType] ?? []).includes('hr')
      ) {
        issues.push(
          `step ${step.sequence} "${step.name}" routes to HR, which only one person holds — when HR raises this document they would be approving their own work`,
        );
      }
      // A SUPERVISOR step that names a role falls back to that role, not HR.
      if (step.approverType === 'SUPERVISOR' && step.role) {
        const fallback = roleMembers.get(step.role.key) ?? [];
        if (fallback.length === 0 && unsupervised > 0) {
          issues.push(
            `step ${step.sequence} "${step.name}" routes to each requester's supervisor, but ${unsupervised} active user(s) have none — and the ${step.role.name} fallback is unheld, so their documents route to nobody`,
          );
        } else if (fallback.length === 1 && (TYPICAL_REQUESTER[wf.documentType] ?? []).includes(step.role.key) && !signsOwn) {
          issues.push(
            `step ${step.sequence} "${step.name}" falls back to ${step.role.name}, which only ${fallback[0]} holds — set their "Reports to", or a document they raise has nobody to approve it`,
          );
        }
      } else if (step.approverType === 'SUPERVISOR' && hrHolders === 0 && unsupervised > 0) {
        issues.push(
          `step ${step.sequence} "${step.name}" routes to each requester's supervisor, but ${unsupervised} active user(s) have none — and the HR fallback is unheld, so their documents route to nobody`,
        );
      }
      // A PROJECT_MANAGER step resolves to the manager the document names (a
      // job order's own), else the project's, and falls back to its role
      // (the CEO / President unless another is named) when there is none or the manager
      // raised the document. The fallback has to be held: a PM's own request,
      // or one on an unmanaged project, goes there.
      // A statement of account always names its salesperson: nothing to fall back to.
      if ((step.approverType === 'PROJECT_MANAGER' && wf.documentType !== 'statement') || step.approverType === 'PROJECT_MANAGERS') {
        const fallbackKey = step.role?.key ?? 'ceo';
        const fallback = roleMembers.get(fallbackKey) ?? [];
        if (fallback.length === 0) {
          issues.push(
            `step ${step.sequence} "${step.name}" routes to the Technical Manager named on the document or project and falls back to ${step.role?.name ?? 'Executive / Management'}, which nobody holds — their own request, or one with no Technical Manager named, routes to nobody`,
          );
        }
        if (unmanagedJobs > 0 && wf.documentType !== 'job_order') {
          issues.push(
            `step ${step.sequence} "${step.name}" routes to the project's manager, but ${unmanagedJobs} active project(s) have none set — their requests go to the ${step.role?.name ?? 'Executive / Management'} fallback`,
          );
        }
      }
    }

    if (wf.steps.length === 0) {
      issues.push('has no steps — nothing can route through it');
    }

    const route = wf.steps
      .map((s) =>
        s.approverType === 'SUPERVISOR'
          ? `${s.sequence}. ${s.role && TEAM_FIRST_ROLES.includes(s.role.key) ? `the team's ${s.role.key}, else ` : ''}supervisor, else ${s.role?.key ?? 'hr'}${
              s.alsoRoleIds.length ? ` (also ${s.alsoRoleIds.map((id) => roleKeyById.get(id) ?? '?').join(', ')} on the team)` : ''
            }`
          : s.approverType === 'PROJECT_MANAGERS'
            ? `${s.sequence}. every charged project's manager, else ${s.role?.key ?? 'ceo'}`
            : s.approverType === 'PROJECT_MANAGER'
            ? `${s.sequence}. the project's manager, else ${s.role?.key ?? 'ceo'}`
            : `${s.sequence}. ${s.role?.key ?? s.user?.name ?? s.approverType.toLowerCase()}`,
      )
      .join(' → ');

    if (issues.length) {
      problems += issues.length;
      console.log(`  ✗ ${wf.documentType} — ${wf.name}`);
      console.log(`      ${route}`);
      for (const i of issues) console.log(`      · ${i}`);
    } else {
      console.log(`  ✓ ${wf.documentType} — ${wf.name}`);
      console.log(`      ${route}`);
    }
    for (const n of notes) console.log(`      · ${n}`);
  }

  console.log(
    problems === 0
      ? '\nNo routing problems found.\n'
      : `\n${problems} problem(s) found. Fix them in Admin › Approval Workflows, or give someone the role.\n`,
  );
  if (problems > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
