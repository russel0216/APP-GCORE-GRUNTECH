import { placeMainWarehouseAtOffice } from '../src/shared/mainWarehouse';
import { routePurchaseRequestsByProject } from '../src/shared/prTechnicalManager';
import { clearListLayoutNudges } from '../src/shared/listLayoutNudges';
import { clearDecidedApprovalBells } from '../src/shared/approvalBells';
import { fixStandInOwners } from '../src/shared/directOrders';
import { markScoroCancelledQuotations } from '../src/shared/scoroCancelled';
import { syncCatalogue } from '../src/shared/catalogue';
import { splitBorrowedRights } from '../src/shared/accessSplit';
import { backfillProjectStock } from '../src/shared/projectStock';
import { shelveSiteDeliveries } from '../src/shared/siteWarehouse';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { allPermissions, permissionsFor } from '../src/permissions/registry';
import { ROLE_SEEDS as ROLES } from '../src/shared/roleSeeds';
import { DOCUMENT_TYPES } from '../src/shared/numbering';
import { moveCanvassCode } from '../src/shared/canvassCode';
import { backfillPositions } from '../src/shared/plantilla';
import { markUnchangedScoroImports, withdrawStaleQuotationApprovals } from '../src/shared/quotation';
import { linkLegacyBookings } from '../src/shared/salesOrderBooking';
import { closeLegacyBudgetIncreases, syncBudgetRequestCommitments } from '../src/shared/budgetRequests';
import { markBookedTravelRequests } from '../src/shared/travelSplit';
import { fillTypedItemDescriptions, splitMergedTypedItems } from '../src/shared/typedItemSplit';
import { fixPartNumbers } from '../src/shared/partNumberFixes';
import { seedOfficeBudgets } from '../src/shared/officeBudget';
import { applyDeclaredValueRule } from '../src/shared/declaredValue';
import { migrateCostingMargins } from '../src/shared/costingLegacy';
import { seedOwnerGroups, seedQuotationGroups } from '../src/shared/quotationGroups';
import { seedActivityTypes } from '../src/shared/activityTypes';
import { TEAMS, fillOrderTeams, fillQuotationTeams, retireFirstIndustries } from '../src/shared/team';
import { fillQuotationRates } from '../src/shared/exchangeRates';
import { prefillHolidays } from '../src/shared/holidays';
import { SUB_INDUSTRIES, seedSubIndustries } from '../src/shared/subIndustries';
import { CAD_DRAWING_TYPES, seedCadDrawingTypes } from '../src/shared/cadDrawingTypes';
import { COURSE_CATEGORIES, seedCourseCategories } from '../src/shared/courseCategories';
import { SERVICE_DOCUMENT_CATEGORIES, seedServiceDocumentCategories } from '../src/shared/serviceDocumentCategories';
import { EXHIBITION_BRANDS, seedMarketing } from '../src/shared/marketing';
import { ASSET_TYPES, moveAssetTagCode, seedAssetTypes } from '../src/shared/assets';
import { ENTRANCE_EXAMS, seedEntranceExams } from '../src/shared/hiring';
import { flushFaceSamples, migrateFaceThreshold } from '../src/shared/faceSamples';
import { removeScoroArchive } from '../src/shared/scoroArchive';
import { backfillCustomerAddresses } from '../src/shared/customerAddress';
import { tidyCustomerTerms } from '../src/shared/customerNames';
import { backfillInvoiceCountering, fillInvoiceCredit } from '../src/shared/receivables';
import { fillBillTerms } from '../src/shared/payables';
import { renumberProgressDocs } from '../src/shared/progressReport';
import { repairProjectlessReceipts, repairTypedStockReceipts } from '../src/shared/typedItems';
import { fillOrderRates, restateForeignReceipts } from '../src/shared/receiptCost';
import { backfillLineAwards } from '../src/shared/canvassAwards';
import { backfillLoginMirrors, linkAdminEmployees } from '../src/shared/personMirror';
import { CHART_DEPARTMENTS, applyOrgChart, grantSupervisorRole } from '../src/shared/orgChart';
import { applyEmployeeNumbering, clearEmployeeNumbers } from '../src/shared/employeeNumbers';
import { clearRoles, rolesCleared } from '../src/shared/rolesClear';
import { installRecycleBin, purgeRecycleBin, RETENTION_DAYS } from '../src/shared/recycleBin';
import { replaceRolesWithChart } from '../src/shared/rolesFromChart';
import { applyRoleRev1, refreshUserTitle } from '../src/shared/roleRev1';
import { applyMoneyRoutes } from '../src/shared/moneyRoutes';
import { applyRoutes20261226 } from '../src/shared/routes20261226';
import { seedSharedPosts } from '../src/shared/teamPosts';
import { handOverUitPosts } from '../src/shared/uitPostsHandover';
import { seedAlwaysStandIn, seedOwnStandIn } from '../src/shared/alwaysStandIn';
import { dropOverrides } from '../src/shared/overridesDrop';
import { applyEmployeeNumberList } from '../src/shared/employeeNumbersFromList';
import { applyHrAccess } from '../src/shared/hrAccess';
import { applyPayrollAccess } from '../src/shared/payrollAccess';
import { applyFinAccess, applyMoneyInAccess } from '../src/shared/finAccess';
import { applyAdvancePrivacy } from '../src/shared/advancePrivacy';
import { clearBilledInvoiceEwt } from '../src/shared/invoiceEwtClear';
import { backfillInvoiceRequestFiles } from '../src/shared/invoiceRequestFiles';
import { applyChainAccess } from '../src/shared/chainAccess';
import { backfillOwnAuthors } from '../src/shared/ownBackfill';
import { importBuilkTpsc } from '../src/shared/builkTpsc';
import { importBuilkAjoya } from '../src/shared/builkAjoya';
import { importBuilkAmherst } from '../src/shared/builkAmherst';
import { AMHERST_RO_COSTING, attachCostingOnce } from '../src/shared/attachCosting';
import { AMHERST_ENCLOSURE, moveStockPurchaseToProject } from '../src/shared/stockToProject';
import { prisma as sharedPrisma } from '../src/prisma';
import { ADMIN_EMAIL as SEEDED_ADMIN_EMAIL, OLD_ADMIN_EMAIL, moveAdminEmail } from '../src/shared/adminEmail';

const prisma = new PrismaClient();

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? SEEDED_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!2026';

// The role definitions live in src/shared/roleSeeds.ts (2026-10-18), so the
// verify scripts can give a throwaway role a seeded role's rights now that the
// install's own roles are the owner's and may hold anything or nothing.

import { WORKFLOWS, type SeedStep } from '../src/shared/workflowSeeds';

async function main() {
  console.log('Seeding G-CORE…\n');

  // ── Company ────────────────────────────────────────────────────────────────
  await prisma.company.upsert({
    where: { id: 'company' },
    // The company record as it stood in SCORO (Settings > Company data and
    // logo), so a fresh database prints the letterhead Gruntech already issues.
    // Create only: `update` stays empty, so an existing database keeps
    // whatever an administrator typed in Settings.
    create: {
      id: 'company',
      name: 'GRUNTECHNOLOGY CORPORATION',
      legalName: 'GRUNTECHNOLOGY CORPORATION',
      address: '2 Rajah Soliman Street, Parang',
      city: 'Marikina City 1809',
      country: 'Philippines',
      tin: '008-847-780-000',
      regNo: 'CS201416452',
      phone: '(02) 8 655 4063',
      fax: '(02) 9 794 6560',
      email: 'customercare@gruntechnology.com',
      website: 'http://www.gruntechnology.com/',
      bankName: 'Bank of Philippine Islands',
      bankBranch: 'Marikina',
      bankAccount: '9731 0004 22',
      documentTagline: 'INDUSTRIAL UTILITY SOLUTIONS  WWW.GRUNTECHNOLOGY.COM',
      currency: 'PHP',
      numberPrefix: 'GT',
    },
    update: {},
  });
  console.log('  ✓ Company');

  // ── Permissions ────────────────────────────────────────────────────────────
  const defs = allPermissions();
  for (const def of defs) {
    await prisma.permission.upsert({
      where: { key: def.key },
      create: def,
      update: { label: def.label, module: def.module, submodule: def.submodule, action: def.action },
    });
  }
  // Drop permissions that no longer exist in the registry, so the registry
  // really is the source of truth rather than an append-only list.
  const stale = await prisma.permission.findMany({
    where: { key: { notIn: defs.map((d) => d.key) } },
    select: { key: true },
  });
  if (stale.length) {
    await prisma.permission.deleteMany({ where: { key: { in: stale.map((s) => s.key) } } });
    console.log(`  ✓ Permissions (${defs.length}, removed ${stale.length} stale)`);
  } else {
    console.log(`  ✓ Permissions (${defs.length})`);
  }

  const permissionByKey = new Map(
    (await prisma.permission.findMany({ select: { id: true, key: true } })).map((p) => [p.key, p.id]),
  );

  // ── Roles ──────────────────────────────────────────────────────────────────
  //
  // Re-running the seed must never undo an administrator's deliberate change,
  // but it must still deliver permissions introduced by a later phase —
  // otherwise every new screen stays invisible to every existing role until
  // someone notices and ticks it by hand.
  //
  // Those two requirements only reconcile if the seed remembers what it has
  // already offered. A pair it has never offered is granted; a pair it has
  // offered before is left alone, because its absence now means someone
  // revoked it on purpose.
  //
  // Since 2026-10-18 (the owner's call: "delete all roles, I will create the
  // roles later" — shared/rolesClear.ts) the loop runs only until the roles
  // have been emptied once: from then on the grid is the owner's, and the
  // seed neither recreates a role nor offers one a permission.
  const OFFER_KEY = 'seed.offeredRolePermissions';
  const offeredSetting = await prisma.setting.findUnique({ where: { key: OFFER_KEY } });
  const offered = new Set<string>((offeredSetting?.value as string[] | undefined) ?? []);
  const isFirstEverRun = offeredSetting === null;
  const rolesAreOwners = await rolesCleared();

  let grantedLater = 0;
  for (const seed of rolesAreOwners ? [] : ROLES) {
    const keys = new Set<string>(seed.only ?? []);
    for (const [mod, sub] of seed.grants ?? []) {
      for (const key of permissionsFor(mod, sub)) keys.add(key);
    }
    const ids = [...keys].map((k) => permissionByKey.get(k)).filter((id): id is string => !!id);

    const role = await prisma.role.upsert({
      where: { key: seed.key },
      create: { key: seed.key, name: seed.name, description: seed.description, isSystem: true },
      update: { name: seed.name, description: seed.description },
    });

    const neverOffered = [...keys].filter((k) => !offered.has(`${seed.key}:${k}`));
    const additions = neverOffered
      .map((k) => permissionByKey.get(k))
      .filter((id): id is string => !!id);

    if (additions.length) {
      await prisma.rolePermission.createMany({
        data: additions.map((permissionId) => ({ roleId: role.id, permissionId })),
        skipDuplicates: true,
      });
      if (!isFirstEverRun) grantedLater += additions.length;
    }

    for (const k of keys) offered.add(`${seed.key}:${k}`);
  }

  await prisma.setting.upsert({
    where: { key: OFFER_KEY },
    create: {
      key: OFFER_KEY,
      value: [...offered],
      description:
        'Role/permission pairs the seed has already offered. Prevents re-granting anything an administrator revoked, while still delivering permissions added by a later phase.',
    },
    update: { value: [...offered] },
  });

  if (rolesAreOwners) {
    console.log("  ✓ Roles — the owner's (emptied once on 2026-10-18; the seed makes and fills none)");
  } else {
    console.log(
      `  ✓ Roles (${ROLES.length})${grantedLater ? ` — granted ${grantedLater} newly introduced permission(s)` : ''}`,
    );
  }
  // The boxes of 2026-10-18: Calendar, Attendance, Service Schedule and
  // Report Templates got their own write rights, given once to whoever held
  // the right they borrowed (shared/accessSplit.ts).
  {
    // Project goods received into a warehouse before they were kept as the
    // project's own stock (2026-10-18) go on the shelf, once — no cost posted.
    const stocked = await backfillProjectStock(prisma);
    if (stocked) console.log(`  · Put ${stocked} earlier project receipt line(s) on the shelf as project stock`);
  }
  {
    // A project's goods delivered straight to site are held at "Delivered to
    // site" until the requestor's pull-out slip confirms them (2026-11-06);
    // the ones received before, once — no cost posted.
    const atSite = await shelveSiteDeliveries(prisma);
    if (atSite?.receipts) console.log(`  · Held ${atSite.lines} line(s) of ${atSite.receipts} earlier site deliveries as project stock at "Delivered to site"`);
  }
  {
    const split = await splitBorrowedRights();
    if (split) console.log(`  · Gave ${split} new Access box(es) to the roles that held the rights they replace`);
  }
  // A "CTG" role was seeded for the costing route's last step for a few
  // minutes on 2026-10-09 before the owner said CTG is the CEO: that step is
  // the executive role, and the role goes — unless somebody was given it.
  {
    const ctg = await prisma.role.findUnique({ where: { key: 'ctg' }, include: { _count: { select: { users: true } } } });
    if (ctg && ctg._count.users === 0) {
      await prisma.role.delete({ where: { id: ctg.id } });
      console.log('  · Removed the unused "CTG" role — the costing route\'s last step is the CEO (executive)');
    }
  }

  // ── Numbering ──────────────────────────────────────────────────────────────
  // A type's own default (the quotation's per-salesperson monthly pattern)
  // applies only to a fresh database: `update` is the label alone, so a
  // pattern an administrator configured is never overwritten.
  const STOCK_NUMBERING = {
    pattern: '{PREFIX}-{TYPE}-{YYYY}-{SEQ}',
    padding: 4,
    period: 'YEAR',
    scope: 'GLOBAL',
  } as const;
  const ownDefault: string[] = [];
  for (const dt of DOCUMENT_TYPES) {
    if (dt.defaults) ownDefault.push(dt.type);
    await prisma.numberSequence.upsert({
      where: { documentType_periodKey: { documentType: dt.type, periodKey: '' } },
      create: {
        documentType: dt.type,
        label: dt.label,
        typeCode: dt.code,
        ...(dt.defaults ?? STOCK_NUMBERING),
        periodKey: '',
        lastNumber: 0,
      },
      update: { label: dt.label },
    });
  }
  console.log(
    `  ✓ Numbering (${DOCUMENT_TYPES.length} document types${
      ownDefault.length ? `; own default on ${ownDefault.join(', ')}` : ''
    })`,
  );
  // The employee number's own pattern (2026-10-18): GTC-{SEQ}-{YY}, the year
  // hired, once, where the stock pattern still stood; then every number
  // cleared once for the owner to type the real ones (shared/employeeNumbers.ts).
  {
    const numbering = await applyEmployeeNumbering();
    if (numbering === 'applied') console.log('  · Employee numbering set to GTC-{SEQ}-{YY} (the sequence, then the year hired)');
    else if (numbering === 'kept') console.log("  · Employee numbering left as the administrator set it (the owner's GTC-{SEQ}-{YY} is Admin › Numbering's to apply)");
    const cleared = await clearEmployeeNumbers();
    if (cleared) console.log(`  · Cleared ${cleared.employees} employee number(s) and ${cleared.logins} login mirror(s) — to be typed under the GTC-0001-14 scheme`);
  }
  // The RFQ took the canvass's code on 2026-10-14; a stored canvass template
  // still on it moves to CVS, once.
  if ((await moveCanvassCode()).moved) console.log('  · Canvass numbering code moved from RFQ to CVS');

  // Quotation.expectedClosing arrived after quotations existed. Copy the lead's
  // date onto any quotation still without one — nulls only, so a date a
  // salesperson set is never overwritten and every later run is a no-op.
  const backfilled = await prisma.$executeRawUnsafe(
    `UPDATE "Quotation" q SET "expectedClosing" = l."expectedClosing"
       FROM "Lead" l
      WHERE q."leadId" = l.id AND q."expectedClosing" IS NULL AND l."expectedClosing" IS NOT NULL`,
  );
  if (backfilled) console.log(`  · Copied the lead's expected closing onto ${backfilled} quotation(s)`);

  // ── Approval workflows ─────────────────────────────────────────────────────
  const roleByKey = new Map(
    (await prisma.role.findMany({ select: { id: true, key: true } })).map((r) => [r.key, r.id]),
  );
  const alsoRoles = (st: SeedStep) => (st.alsoRoleKeys ?? []).map((k) => roleByKey.get(k)).filter((id): id is string => !!id);
  // A step naming a person by email is a USER step on their active login,
  // else the ROLE step it names (2026-12-02).
  const stepUserByEmail = new Map<string, string>();
  for (const w of WORKFLOWS) for (const st of w.steps) {
    if (!st.userEmail || stepUserByEmail.has(st.userEmail)) continue;
    const u = await prisma.user.findFirst({ where: { email: { equals: st.userEmail, mode: 'insensitive' }, isActive: true }, select: { id: true } });
    if (u) stepUserByEmail.set(st.userEmail, u.id);
  }
  const stepTarget = (st: SeedStep) => {
    const userId = st.userEmail ? stepUserByEmail.get(st.userEmail) : undefined;
    return userId
      ? { approverType: 'USER' as const, userId, roleId: null }
      : { approverType: st.approverType, roleId: st.roleKey ? (roleByKey.get(st.roleKey) ?? null) : null };
  };

  // Seeded workflows that were superseded by a corrected version. Left in place
  // but deactivated, so they stop matching new documents while any history
  // routed through them stays readable. Deleting them would orphan that.
  const RETIRED = [
    // The routes of 2026-12-26 (the CRD thread): a document pending on one of
    // these finishes on it (shared/routes20261226.ts).
    'Budget Request — team leader, project budget agreed, back support, cost controller, finance checker, finance manager',
    'Reimbursement — team leader, project budget agreed, cost controller, finance checker, finance manager',
    'Cash advance — team leader, cost controller, finance checker, finance manager',
    // The money routes of 2026-11-26 (shared/moneyRoutes.ts): no CEO /
    // President step on a budget request, reimbursement, cash advance or
    // travel request; the Cost Controller and the Finance Checker check the
    // money, and a liquidation takes a route of its own. A document pending
    // on a route before finishes on it.
    'Budget Request — team leader, project budget agreed, back support, finance manager',
    'Budget Request — team leader, project budget agreed, back support, finance manager, then CEO / President over ₱100,000',
    'Reimbursement — team leader, project budget agreed, back support, checking, finance manager, CEO / President',
    'Cash advance — team leader, back support, checking, finance manager, CEO / President',
    'Travel request — technical manager, team leader, back support, finance manager',
    'Travel request — technical manager, team leader, back support, finance manager, then CEO / President over ₱100,000',
    // The project budget agreement (2026-11-11): the reimbursement and the
    // budget request routes gain each charged project's Technical Manager; a
    // document pending on the route before finishes on it.
    'Reimbursement — team leader, back support, checking, finance manager, CEO / President',
    'Budget Request — team leader, back support, finance manager',
    'Budget Request — team leader, back support, finance manager, then CEO / President over ₱100,000',
    // The money-out routes of 2026-10-15: reimbursements and cash advances
    // take five signatures; a claim or advance pending on the old two-step
    // route finishes on it.
    'Expense claim — supervisor then finance',
    'Cash advance — supervisor then finance',
    // Incoming routes to Back Support, then the Purchasing Manager
    // (2026-10-14); a report pending on the supervisor's route finishes on it.
    "Incoming — the receiver's supervisor",
    'Budget Request — management',
    // A budget request stopped changing the budget and became project cash
    // (2026-10-07); its route now opens with the project's manager.
    'Budget Request — finance then management',
    'Purchase Order — procurement then finance',
    // The sales order's route became four signatures (2026-10-08): the two
    // routes before it — one step, and the CEO as an option — stop matching
    // new orders; an order already pending on one finishes on it.
    'Sales Order — sales manager',
    'Sales Order — with the CEO',
    // The costing's one-step management approval gave way to the owner's
    // three-signature route (2026-10-09).
    'Costing — management approval',
    // The job order became a project work order routed to its own project
    // manager, then the team leader (2026-10-09).
    'Job order — service manager',
    // The owner's routing sheet (2026-10-11): the quotation routes by who
    // prepared it, the CEO a fixed step over ₱1,000,000 rather than an option.
    'Quotation — sales manager',
    'Quotation — over ₱1,000,000, with the CEO',
    // The routing sheet of 2026-10-12: one route per document whoever
    // prepared it; what the preparer holds, they sign at submit.
    'Quotation — prepared by the CEO / President: no approval',
    'Quotation — prepared by a Team Leader: CEO / President',
    'Sales Order — prepared by the CEO / President: back support, cost controller',
    'Sales Order — prepared by a Team Leader: back support, cost controller, CEO / President',
    // The routing sheet of 2026-10-13 (APPROVAL_ROUTE.xlsx): the costing
    // loses its CEO step, the purchase requisition its amount bands, the
    // purchase order and the budget request their project manager and
    // finance steps.
    'Costing — technical manager, team leader, CTG',
    'Purchase Request — up to ₱50,000',
    'Purchase Request — ₱50,000 and above',
    'Purchase Order — project manager then finance',
    'Budget Request — project manager then finance',
    // The Request for Approval loses its CEO band (2026-10-20): one route,
    // Technical Manager › Team Leader, whatever the project's value.
    'Request for Approval — technical manager, team leader',
    'Request for Approval — technical manager, team leader, then CEO / President over ₱1,000,000',
    // The commission takes the owner's four signatures (2026-12-02):
    // Princess Martinez, the Team Leader, the Finance Manager, the CEO.
    'Commission — finance manager, CEO / President',
    'Invoice request — back support',
    // The Man Power Request takes five signatures (2026-12-03): Team Leader /
    // BOSS manager, HR Officer, HR Manager, Finance Manager, CEO / President.
    'Man Power Request — team leader, HR officer, CEO / President',
  ];
  for (const name of RETIRED) {
    const stale = await prisma.approvalWorkflow.findFirst({ where: { name, isActive: true } });
    if (stale) {
      await prisma.approvalWorkflow.update({ where: { id: stale.id }, data: { isActive: false } });
      console.log(`  · Retired superseded workflow "${name}"`);
    }
  }

  for (const seed of WORKFLOWS) {
    const already = await prisma.approvalWorkflow.findFirst({
      where: { documentType: seed.documentType, name: seed.name },
      include: { _count: { select: { requests: true } } },
    });

    // In use, but still exactly as first seeded: nobody edited it, so the
    // correction reaches it — in place, step by step (see `previously`).
    if (already && already._count.requests > 0 && seed.previously) {
      const current = await prisma.approvalStep.findMany({
        where: { workflowId: already.id },
        orderBy: { sequence: 'asc' },
      });
      const same = (a: typeof current, b: SeedStep[]) =>
        a.length === b.length &&
        b.every(
          (s, i) =>
            a[i].sequence === s.sequence &&
            a[i].name === s.name &&
            a[i].approverType === s.approverType &&
            a[i].userId === null &&
            a[i].roleId === (s.roleKey ? (roleByKey.get(s.roleKey) ?? null) : null),
        );
      const priors: SeedStep[][] = Array.isArray(seed.previously[0]) ? (seed.previously as SeedStep[][]) : [seed.previously as SeedStep[]];
      if (priors.some((prior) => same(current, prior)) && seed.steps.length === current.length) {
        await prisma.$transaction(
          seed.steps.map((s, i) =>
            prisma.approvalStep.update({
              where: { id: current[i].id },
              data: {
                sequence: s.sequence,
                name: s.name,
                approverType: s.approverType,
                roleId: s.roleKey ? (roleByKey.get(s.roleKey) ?? null) : null,
              },
            }),
          ),
        );
        console.log(`  · Updated "${seed.name}" to its corrected route (it was still as first seeded)`);
      }
      continue;
    }

    if (already) {
      // An unused seeded workflow is refreshed, so a corrected routing reaches
      // an existing database. One that has already routed documents is left
      // alone: it is in use, and the customer may have edited it deliberately.
      if (already._count.requests === 0) {
        await prisma.$transaction(async (tx) => {
          await tx.approvalWorkflow.update({
            where: { id: already.id },
            data: { requesterRoleId: seed.requesterRoleKey ? (roleByKey.get(seed.requesterRoleKey) ?? null) : null },
          });
          await tx.approvalStep.deleteMany({ where: { workflowId: already.id } });
          await tx.approvalStep.createMany({
            data: seed.steps.map((s) => ({
              workflowId: already.id,
              sequence: s.sequence,
              name: s.name,
              ...stepTarget(s),
              alsoRoleIds: alsoRoles(s),
            })),
          });
        });
      }
      continue;
    }

    await prisma.approvalWorkflow.create({
      data: {
        documentType: seed.documentType,
        name: seed.name,
        minAmount: seed.minAmount ?? null,
        maxAmount: seed.maxAmount ?? null,
        optionLabel: seed.optionLabel ?? null,
        requesterRoleId: seed.requesterRoleKey ? (roleByKey.get(seed.requesterRoleKey) ?? null) : null,
        preparerSigns: seed.preparerSigns ?? false,
        standIns: seed.standIns ?? false,
        steps: {
          create: seed.steps.map((s) => ({
            sequence: s.sequence,
            name: s.name,
            ...stepTarget(s),
            alsoRoleIds: alsoRoles(s),
          })),
        },
      },
    });
  }
  console.log(`  ✓ Approval workflows (${WORKFLOWS.length})`);
  {
    const routes = await applyRoutes20261226();
    if (routes?.off.length) console.log(`  · Switched off ${routes.off.length} standing route(s) the routes of 26 Dec 2026 replace: ${routes.off.join('; ')}`);
    if (routes?.bills) console.log(`  · ${routes.bills} supplier bill route(s) now take one signature per person`);
  }

  // The preparer's signature and the stand-in (2026-10-12) reach the seeded
  // routes ONCE, marked by a setting: an administrator who later unticks
  // either on a route keeps it unticked.
  {
    const MARK = 'seed.preparerSignsApplied';
    if (!(await prisma.setting.findUnique({ where: { key: MARK } }))) {
      let flagged = 0;
      for (const seed of WORKFLOWS.filter((w) => w.preparerSigns || w.standIns)) {
        const { count } = await prisma.approvalWorkflow.updateMany({
          where: { documentType: seed.documentType, name: seed.name },
          data: { preparerSigns: seed.preparerSigns ?? false, standIns: seed.standIns ?? false },
        });
        flagged += count;
      }
      await prisma.setting.create({
        data: { key: MARK, value: { at: new Date().toISOString(), flagged }, description: 'seed: the preparer signs / stand-ins were applied to the seeded routes once' },
      });
      if (flagged) console.log(`  · The preparer signs the steps they hold on ${flagged} route(s); managers may stand in`);
    }
  }

  // A purchase request's Technical Manager is the project's (2026-11-19):
  // every purchase request route's Technical Manager step, once.
  {
    const moved = await routePurchaseRequestsByProject();
    if (moved) console.log(`  · A purchase request's Technical Manager step goes to the project's Technical Manager (${moved} step(s))`);
  }

  // An importation's Incoming goes to the LOCAL Purchasing Manager, never the
  // CEO (2026-12-18, the owner's call): a report already waiting with the
  // importation flag moves to the local manager's queue. Every deploy, idempotent.
  {
    const { count } = await prisma.approvalRequest.updateMany({
      where: { documentType: 'receiving', status: 'PENDING', importation: true },
      data: { importation: false },
    });
    if (count) console.log(`  · ${count} importation Incoming report(s) moved to the local Purchasing Manager`);
  }

  // The job order's route takes the preparer's signature and stand-ins once
  // (2026-10-16), after the general mark above had already run on live.
  {
    const MARK = 'seed.jobOrderPreparerSigns';
    if (!(await prisma.setting.findUnique({ where: { key: MARK } }))) {
      const { count } = await prisma.approvalWorkflow.updateMany({
        where: { documentType: 'job_order', name: 'Job order — project manager then team leader' },
        data: { preparerSigns: true, standIns: true },
      });
      await prisma.setting.create({
        data: { key: MARK, value: { at: new Date().toISOString(), flagged: count }, description: 'seed: the job order route lets the preparer sign and managers stand in, once' },
      });
    }
  }

  // The Service JO register (2026-10-20): job orders raised as service calls
  // before the project work order of 2026-10-09 — on a machine, on a
  // contract, or with no project name (the project shape requires one) —
  // belong under Aftermarket. Marked SERVICE once; a row raised since is
  // written with its category.
  {
    const MARK = 'seed.serviceJobOrders20261020';
    if (!(await prisma.setting.findUnique({ where: { key: MARK } }))) {
      const { count } = await prisma.jobOrder.updateMany({
        where: { category: 'PROJECT', OR: [{ projectName: null }, { assetId: { not: null } }, { contractId: { not: null } }] },
        data: { category: 'SERVICE' },
      });
      if (count) {
        await prisma.auditLog.create({
          data: {
            entityType: 'service_job_order',
            entityId: 'list',
            action: 'UPDATED',
            summary: `Moved ${count} job order(s) raised as service calls to the Service JO register`,
          },
        });
      }
      await prisma.setting.create({
        data: { key: MARK, value: { at: new Date().toISOString(), moved: count }, description: 'seed: service-shaped job orders marked SERVICE once' },
      });
      if (count) console.log(`  · ${count} job order(s) raised as service calls moved to the Service JO register`);
    }
  }

  // Raising a quotation revision once superseded the last one without
  // withdrawing its approval request, which then sat in the approver's queue
  // for good. Any still open is withdrawn — CANCELLED, never deleted. One
  // definition, shared with the API; a second run withdraws nothing.
  {
    const withdrawn = await withdrawStaleQuotationApprovals();
    // Orders made before progress booking link up to the quotation lines they book.
    const legacy = await linkLegacyBookings();
    if (legacy.linked || legacy.summarised) console.log(`Linked ${legacy.linked} sales order line(s) and ${legacy.summarised} summarised line(s) to their quotation lines`);
    // Budget requests approved as budget INCREASES (the rule before
    // 2026-10-07) are closed, so they do not read as cash finance still owes.
    // Stock order lines typed without an item built no stock when received
    // (until 2026-10-16); each now takes its item and its stock, once.
    // The employee owns identity (2026-10-16): every super admin is a person on
    // the register, and every linked login is brought in step with its record.
    const admins = await linkAdminEmployees();
    if (admins) console.log(`  · Gave ${admins} administrator login(s) an employee record`);
    const mirrors = await backfillLoginMirrors();
    if (mirrors.changed || mirrors.refused.length) {
      console.log(`  · Brought ${mirrors.changed} login(s) in step with their employee records${mirrors.refused.length ? `; ${mirrors.refused.length} left (number clash)` : ''}`);
    }
    const typedReceipts = await repairTypedStockReceipts();
    if (typedReceipts) console.log(`  · Posted the stock of ${typedReceipts} received line(s) typed without an item`);
    const projectless = await repairProjectlessReceipts();
    if (projectless.lines || projectless.orders) console.log(`  · Orders raised with no project are stock orders: ${projectless.lines} received line(s) put on the shelf, ${projectless.orders} order(s) re-kinded`);
    // A foreign-currency order is received in PESOS (2026-10-23): orders with
    // no rate take Settings', then receipts posted at the foreign price are
    // restated — shared/receiptCost.ts.
    const ratedOrders = await fillOrderRates();
    if (ratedOrders) console.log(`  · ${ratedOrders} foreign-currency purchase order(s) took their rate to PHP from Company Settings`);
    const restated = await restateForeignReceipts();
    if (restated.lines) console.log(`  · Restated ${restated.lines} received line(s) of foreign-currency orders in pesos`);
    if (restated.waiting) console.log(`  · ${restated.waiting} received line(s) of foreign-currency orders wait for a rate to PHP (Company Settings › Exchange rates)`);
    // The canvass award is line by line (2026-11-04): an award made before
    // marks its winner's quotes — shared/canvassAwards.ts.
    const lineAwards = await backfillLineAwards();
    if (lineAwards) console.log(`  · Marked the awarded lines of ${lineAwards} canvass(es) awarded before the award went line by line`);
    const closedIncreases = await closeLegacyBudgetIncreases();
    if (closedIncreases) console.log(`  · Closed ${closedIncreases} budget request(s) approved as budget increases under the old rule`);
    // Travel requests booked whole before the split (2026-11-21): their lines are finance's, once.
    const bookedTravel = await markBookedTravelRequests();
    if (bookedTravel) console.log(`  · Marked ${bookedTravel} travel request(s) booked by finance before the split`);
    // Typed order lines of one name told apart only by their descriptions
    // were filed as one item before 2026-11-23 (THHN WIRE RED / YELLOW / BLUE): split once.
    const typedSplit = await splitMergedTypedItems();
    if (typedSplit?.split.length) console.log(`  · Split ${typedSplit.split.length} item(s) merged by name: ${typedSplit.split.join('; ')}`);
    if (typedSplit?.skipped.length) console.log(`  · Left for a hand repair — item(s) merged by name: ${typedSplit.skipped.join('; ')}`);
    const typedDescs = await fillTypedItemDescriptions();
    if (typedDescs?.length) console.log(`  · Gave ${typedDescs.length} item(s) the description of their order line`);
    const partFixes = await fixPartNumbers();
    if (partFixes) console.log(`  · Corrected ${partFixes} part number(s) typed wrong on an approved request`);
    const committedRequests = await syncBudgetRequestCommitments();
    if (committedRequests) console.log(`  · Committed the released cash of ${committedRequests} budget request(s) on Budget Monitoring`);
    // Orders issued under the price rule before 2026-10-22: the request's
    // declared value is what Budget Monitoring counts again, once.
    const declaredMoved = await applyDeclaredValueRule(prisma);
    if (declaredMoved) console.log(`  · Put ${declaredMoved} issued order(s) back on their request's declared value`);
    // Costings priced with a markup, a contingency % or a discount (the rule
    // before 2026-10-09) carry over to the margin rule; the contract value
    // never moves.
    const margins = await migrateCostingMargins();
    if (margins.costings) {
      console.log(`  · Carried ${margins.costings} costing(s) over to the margin rule (${margins.contingencyLines} contingency line(s) written)`);
    }
    if (withdrawn.length) {
      console.log(
        `  · Withdrew ${withdrawn.length} approval request(s) left open on quotation revisions no longer awaiting approval: ${withdrawn.join(', ')}`,
      );
    }
  }

  // A plan registered before 2026-10-13 waited "for approval" with no route
  // behind it; it is a draft Request for Approval now, for its requester to
  // send. A second run moves none.
  {
    const { count } = await prisma.approvedPlan.updateMany({ where: { status: 'FOR_APPROVAL' }, data: { status: 'DRAFT' } });
    if (count) console.log(`  · ${count} plan(s) registered before Requests for Approval are drafts now, for their requesters to send`);
  }

  // The Quotation Groups master (Admin › Categories) starts from the groups
  // the quotation lines already use; a second run adds none.
  {
    const added = await seedQuotationGroups();
    if (added) console.log(`  · Added ${added} quotation group(s) from the lines that use them`);
    // The owner's twelve, with what each covers and its brand; blanks filled, nothing overwritten.
    const owned = await seedOwnerGroups();
    // The brands the owner named as imported (2026-11-25: "international like
    // omega, prevost"), ticked ONCE — the rest are his to tick on Admin ›
    // Categories › Quotation groups, and one he unticks stays unticked.
    {
      const MARK = 'seed.importedGroups20261125';
      if (!(await prisma.setting.findUnique({ where: { key: MARK } }))) {
        const { count } = await prisma.quotationGroup.updateMany({ where: { key: { in: ['omega air', 'prevost'] } }, data: { isImported: true } });
        await prisma.setting.create({ data: { key: MARK, value: { at: new Date().toISOString(), marked: count } } });
        if (count) console.log(`  · Marked ${count} product group(s) as imported brands`);
      }
    }
    if (owned) console.log(`  · Seeded ${owned} of the owner's quotation group(s)`);
  }

  // The SCORO archive is gone (2026-10-10, the owner's call: "remove also
  // scoro data" — SCORO's quotations and invoices will arrive again later as
  // real quotations and sales orders). Its rows and PDFs are removed here,
  // audited once; the LegacyQuote table itself was dropped on 2026-10-11, the
  // push after the one that emptied it.
  {
    const archive = await removeScoroArchive();
    // The step still stamps its setting on an install that never had an
    // archive; only a removal that removed something is worth a line.
    if (archive && archive.pdfs + archive.views > 0) {
      console.log(`  · Removed the SCORO archive's leavings: ${archive.pdfs} PDF(s), ${archive.views} saved view(s)`);
    }
  }

  // The customer's own address (2026-10-11): once, every customer without
  // one takes its first site's, so quotations print what they printed before.
  {
    // Payment terms typed as days read one way ("30 Days") — every deploy, idempotent.
    const tidied = await tidyCustomerTerms();
    if (tidied) console.log(`  ✓ ${tidied} customer payment term${tidied === 1 ? '' : 's'} brought to one spelling`);
    const filled = await backfillCustomerAddresses();
    if (filled) console.log(`  · Gave ${filled} customer(s) their first site's address as their own`);
  }

  // Quotations imported from SCORO before the "as imported, unchanged" mark
  // existed (2026-10-11) take it where nobody has changed them since: they
  // need no approval until a change is saved. A second run marks none.
  {
    const marked = await markUnchangedScoroImports();
    if (marked) console.log(`  · Marked ${marked} SCORO-imported quotation revision(s) as unchanged since import`);
  }

  // Old quotations take their author's team (2026-10-12): only those with no
  // team, only from an author who has one. A second run fills none.
  {
    const filled = await fillQuotationTeams();
    if (filled) console.log(`  · Set the team of ${filled} older quotation(s) to their author's team`);
  }

  // Each sales order its own team (2026-11-12): an order with none takes its
  // salesperson's. Only blanks; a second run fills none.
  {
    const filled = await fillOrderTeams();
    if (filled) console.log(`  · Set the team of ${filled} sales order(s) to their salesperson's team`);
  }

  // A quotation in another currency with no rate takes Settings' rate for it
  // (2026-10-17), once Settings has one; a rate on the quotation is never touched.
  {
    const rated = await fillQuotationRates();
    if (rated) console.log(`  · Gave ${rated} foreign-currency quotation(s) the exchange rate in Company Settings`);
  }

  // The Philippine holidays for this year and next (2026-10-17), once per
  // year, so a holiday an administrator removed is never put back.
  {
    const years = await prefillHolidays();
    if (years.length) console.log(`  · Added the Philippine holidays for ${years.join(' and ')}`);
  }

  // Accounts Receivable per the owner's sample (2026-10-15): invoices issued
  // before countering existed are taken as countered on their invoice date
  // (once), and every invoice with no salesperson takes its source's.
  {
    const countered = await backfillInvoiceCountering();
    if (countered) console.log(`  · Took ${countered} older invoice(s) as countered on their invoice date`);
    const credited = await fillInvoiceCredit();
    if (credited) console.log(`  · Credited ${credited} invoice(s) to their salesperson and team`);
    // Accounts Payable: delivery, terms and purchaser from what is on file.
    const renumbered = await renumberProgressDocs();
    if (renumbered) console.log(`  · Numbered ${renumbered} progress report(s) and billing(s) under their project`);
    const bills = await fillBillTerms();
    if (bills) console.log(`  · Gave ${bills} supplier bill(s) their delivery date, terms and purchaser`);
  }

  // Activity types as data (2026-10-08): the six built-ins under the enum's
  // own keys, and every older activity given its typeKey once.
  {
    const types = await seedActivityTypes();
    if (types.created) console.log(`  · Seeded ${types.created} activity type(s)`);
    if (types.backfilled) console.log(`  · Gave ${types.backfilled} activit${types.backfilled === 1 ? 'y' : 'ies'} its type key`);
  }

  // The register's common equipment types (the owner's list, CAPSLOCK), in
  // this order; anything typed on a registration since sorts after them.
  // createMany + skipDuplicates: a second run adds none, renames none.
  {
    const COMMON = ['COMPRESSOR', 'DRYER', 'FILTER', 'GENERATOR', 'PUMPS', 'VFD', 'INSTRUMENT', 'FIRE PUMP', 'OTHERS'];
    const made = await prisma.equipmentType.createMany({
      data: COMMON.map((name, i) => ({ name, key: name, sortOrder: i })),
      skipDuplicates: true,
    });
    if (made.count) console.log(`  · Seeded ${made.count} equipment type(s)`);
  }

  // Costing.finalAt arrived after costings were already final. Their last
  // update is the best date on file; set once, and a second run finds none.
  {
    const dated = await prisma.$executeRaw`UPDATE "Costing" SET "finalAt" = "updatedAt" WHERE "status" = 'FINAL' AND "finalAt" IS NULL`;
    if (dated) console.log(`  · Dated ${dated} final costing(s) from their last update`);
  }

  // ── Departments ────────────────────────────────────────────────────────────
  for (const d of [
    { code: 'MGT', name: 'Management' },
    { code: 'SLS', name: 'Sales' },
    { code: 'ENG', name: 'Engineering' },
    { code: 'SVC', name: 'Service' },
    { code: 'PRC', name: 'Procurement' },
    { code: 'WHS', name: 'Warehouse' },
    { code: 'FIN', name: 'Finance & Accounting' },
    { code: 'HR', name: 'Human Resources' },
    // The owner's chart of 2026-10-17: five departments beside the teams.
    ...CHART_DEPARTMENTS,
  ]) {
    await prisma.department.upsert({ where: { code: d.code }, create: d, update: {} });
  }
  console.log('  ✓ Departments');

  // ── Plantilla ──────────────────────────────────────────────────────────────
  // One definition, shared with the API: every employee whose free-text
  // position names nothing in the plantilla is linked to a Position of that
  // title. Idempotent — a second run links nobody and prints nothing.
  {
    const { linked, positions } = await backfillPositions();
    if (linked) console.log(`  · Plantilla: linked ${linked} employee(s) to ${positions} position(s)`);
  }

  // ── Cost categories ────────────────────────────────────────────────────────
  // The five buckets every costing, budget and cost-ledger row is grouped by
  // (model §5.1). Marked isSystem so they cannot be deleted out from under the
  // ledger; the labels stay editable.
  // Contingency is the SIXTH bucket (2026-10-09, the owner's call): a
  // contingency is a cost line the estimate prices like any other, not a
  // percentage in the summary's foot.
  for (const [i, c] of [
    { code: 'MAT', name: 'Materials' },
    { code: 'EQP', name: 'Equipment' },
    { code: 'LAB', name: 'Labor' },
    { code: 'SUB', name: 'Subcontractor' },
    { code: 'IND', name: 'Indirect Cost' },
    { code: 'CON', name: 'Contingency' },
  ].entries()) {
    await prisma.costCategory.upsert({
      where: { code: c.code },
      create: { ...c, sortOrder: i, isSystem: true },
      update: { isSystem: true },
    });
  }
  console.log('  ✓ Cost categories (6)');

  // ── Item categories ────────────────────────────────────────────────────────
  // A starting tree for an industrial gas and mechanical contractor. Fully
  // editable — this is a head start, not a constraint.
  for (const c of [
    { code: 'PIPE', name: 'Piping & Fittings' },
    { code: 'VALV', name: 'Valves & Regulators' },
    { code: 'ELEC', name: 'Electrical & Controls' },
    { code: 'COMP', name: 'Compressors & Pumps' },
    { code: 'GASE', name: 'Gas Equipment' },
    { code: 'FAB', name: 'Fabrication Materials' },
    { code: 'CONS', name: 'Consumables' },
    { code: 'TOOL', name: 'Tools & Instruments' },
    { code: 'SAFE', name: 'Safety & PPE' },
  ]) {
    await prisma.itemCategory.upsert({ where: { code: c.code }, create: c, update: {} });
  }
  console.log('  ✓ Item categories (9)');
  // The inventory's eight (2026-10-15, the owner's inventory screen), in his
  // order, each with what it covers — a head start, renamed freely; a
  // category on file is never overwritten, only a blank description filled.
  const INVENTORY_CATEGORIES = [
    { code: 'PMP', name: 'Pumps & Motors', description: 'UL/FM Fire, Booster, Submersible' },
    { code: 'CTL', name: 'Industrial Controls', description: 'VFDs, HMI, Starters, Switchgear' },
    { code: 'INS', name: 'Instruments', description: 'Analyzers, Gauges, Flowmeters' },
    { code: 'PRT', name: 'Parts & Hardware', description: 'Impellers, Seals, Fittings, Kits' },
    { code: 'CNS', name: 'Consumables', description: 'Lubricants, Desiccants, Oils' },
    { code: 'FLT', name: 'Filters & Separation', description: 'CO2 Polishing, Water & Air Elements' },
    { code: 'DRY', name: 'Dryers & Treatment', description: 'Refrigerated, Desiccant Skids' },
    { code: 'PIP', name: 'Piping & Valves', description: 'Aluminum Air Loops, Check Valves' },
  ];
  for (const [n, c] of INVENTORY_CATEGORIES.entries()) {
    const found = await prisma.itemCategory.findUnique({ where: { code: c.code } });
    if (!found) await prisma.itemCategory.create({ data: { ...c, sortOrder: n + 1 } });
    else if (!found.description) await prisma.itemCategory.update({ where: { id: found.id }, data: { description: c.description, ...(found.sortOrder ? {} : { sortOrder: n + 1 }) } });
  }
  // The first starting tree goes after them, so the eight lead the screen; an
  // order an administrator set is kept.
  for (const [n, code] of ['PIPE', 'VALV', 'ELEC', 'COMP', 'GASE', 'FAB', 'CONS', 'TOOL', 'SAFE'].entries()) {
    await prisma.itemCategory.updateMany({ where: { code, sortOrder: 0 }, data: { sortOrder: 100 + n } });
  }
  console.log('  ✓ Inventory categories (8)');

  // ── Teams (the Industry master) ────────────────────────────────────────────
  // The owner's five sales teams (2026-10-08): a person's team is the Industry
  // row on their employee record (shared/team.ts). Same contract as the cost
  // categories: system rows cannot be deleted, the labels stay editable. The
  // five industries seeded before them retire once, their people moving to
  // the team that took them over (`retireFirstIndustries`).
  for (const [i, team] of TEAMS.entries()) {
    await prisma.industry.upsert({
      where: { code: team.code },
      create: { ...team, sortOrder: i, isSystem: true },
      update: { isSystem: true },
    });
  }
  console.log(`  ✓ Teams (${TEAMS.length})`);
  const retiredIndustries = await retireFirstIndustries();

  // The organisation chart of 2026-10-17, applied ONCE (shared/orgChart.ts),
  // after the teams and the departments it names: every login's roles,
  // Reports to, team and Supports teams as the chart has them, and an
  // employee record for everyone on it with no login. Then Supervisor for
  // anyone with a direct report, offered once each. Never fatal: a chart
  // that cannot be applied is said, and the rest of the seed runs.
  try {
    const org = await applyOrgChart();
    if (org.applied) {
      console.log(`  · Applied the organisation chart: ${org.people.length} people changed, ${org.unmatched.length} employee record(s) created`);
      for (const p of org.people) console.log(`      ${p.name}: ${p.changes.join('; ')}`);
    }
    const bosses = await grantSupervisorRole();
    if (bosses) console.log(`  · Gave Supervisor to ${bosses} login(s) with direct reports`);
  } catch (err) {
    console.error('  ✗ The organisation chart could not be applied:', err instanceof Error ? err.message : err);
  }
  if (retiredIndustries) {
    console.log(`  ✓ Retired the first industries (${retiredIndustries.retired} switched off, ${retiredIndustries.moved} record(s) moved to their teams)`);
  }

  // ── Sub-industries ─────────────────────────────────────────────────────────
  // Where a customer sits in the market — the owner's eleven, typed in by
  // hand on the customer and optional. System rows: undeletable, renamable.
  const subIndustriesAdded = await seedSubIndustries();
  console.log(`  ✓ Sub-industries (${SUB_INDUSTRIES.length}${subIndustriesAdded ? `, ${subIndustriesAdded} added` : ''})`);

  // What a CAD job order asks for (2026-10-09): the seven, system rows.
  const drawingTypesAdded = await seedCadDrawingTypes();
  console.log(`  ✓ Drawing types (${CAD_DRAWING_TYPES.length}${drawingTypesAdded ? `, ${drawingTypesAdded} added` : ''})`);

  // What a service document is (2026-10-20): the six, system rows.
  const documentCategoriesAdded = await seedServiceDocumentCategories();
  console.log(`  ✓ Service document categories (${SERVICE_DOCUMENT_CATEGORIES.length}${documentCategoriesAdded ? `, ${documentCategoriesAdded} added` : ''})`);
  // Marketing at an exhibition (2026-10-27, PSECE 2026): the owner's nine
  // brands, the first exhibition, and — once — every role may scan.
  const marketing = await seedMarketing();
  console.log(`  ✓ Exhibition brands (${EXHIBITION_BRANDS.length}${marketing.brands ? `, ${marketing.brands} added` : ''})${marketing.exhibition ? ' · PSECE 2026 added' : ''}${marketing.granted !== null ? ` · Marketing given to every role (${marketing.granted} grant(s))` : ''}`);
  // The office budgets (2026-11-10): the owner's two Builk monitors for 2026, once.
  const officeBudgets = await seedOfficeBudgets();
  if (officeBudgets) console.log(`  ✓ Office budgets 2026 brought over from Builk (${officeBudgets})`);
  const assetTypesAdded = await seedAssetTypes();
  console.log(`  ✓ Asset types (${ASSET_TYPES.length}${assetTypesAdded ? `, ${assetTypesAdded} added` : ''})`);
  const tagMoved = await moveAssetTagCode();
  if (tagMoved.moved) console.log(`  · Company asset tag code moved from AST to TAG (${tagMoved.moved} row(s))`);
  // The entrance exams on the owner's Hiring sheet (2026-10-21): system rows.
  const examsAdded = await seedEntranceExams();
  console.log(`  ✓ Entrance exams (${ENTRANCE_EXAMS.length}${examsAdded ? `, ${examsAdded} added` : ''})`);

  // The course categories (2026-10-20, the owner's Academy UI): his four as
  // system rows, the settings' five and every category on file as plain rows.
  const courseCategoriesAdded = await seedCourseCategories();
  console.log(`  ✓ Course categories (${COURSE_CATEGORIES.length}${courseCategoriesAdded ? `, ${courseCategoriesAdded} added` : ''})`);

  // ── Warehouse ──────────────────────────────────────────────────────────────
  await prisma.warehouse.upsert({
    where: { code: 'MAIN' },
    create: { code: 'MAIN', name: 'Main Warehouse' },
    update: {},
  });
  // Gruntech's one warehouse is at the main office (2026-10-25), once.
  const placedAtOffice = await placeMainWarehouseAtOffice();
  console.log(`  ✓ Warehouse${placedAtOffice ? ` (${placedAtOffice})` : ''}`);
  // The Sales and Project Management screens' uniform toolbar and cards (2026-11-17): layout nudges made for the old layout go, once.
  const scoroCancelled = await markScoroCancelledQuotations();
  if (scoroCancelled) console.log(`  ${scoroCancelled}`);
  const nudgesCleared = await clearListLayoutNudges();
  if (nudgesCleared) console.log(`  ✓ Layout (${nudgesCleared})`);
  // Decided approvals' "please decide" bells marked read, once (GT-HT-2026-0025, 2026-11-26).
  const bellsCleared = await clearDecidedApprovalBells();
  if (bellsCleared) console.log(`  ✓ ${bellsCleared} old approval bell(s) marked read`);
  // Stand-in quotations take their order's salesperson, once (GT-HT-2026-0038, 2026-11-26).
  const standIns = await fixStandInOwners();
  if (standIns) console.log(`  ✓ ${standIns} stand-in quotation(s) moved to their order's salesperson`);
  // Every item on the Inventory list, stocked or not (2026-10-25): a
  // placeholder line in the main warehouse for an item with none anywhere.
  const catalogue = await syncCatalogue();
  if (catalogue.placed || catalogue.dropped) console.log(`  ✓ Catalogue: ${catalogue.placed} placeholder line(s) placed, ${catalogue.dropped} dropped`);

  // ── Leave types ────────────────────────────────────────────────────────────
  // Philippine statutory minimum is five days of Service Incentive Leave. Most
  // employers split that into vacation and sick; the allotments here are a
  // starting point HR edits in G-HR › Settings, not a legal position.
  for (const t of [
    { code: 'VL', name: 'Vacation Leave', daysPerYear: 5, isPaid: true, requiresProof: false, sortOrder: 1 },
    { code: 'SL', name: 'Sick Leave', daysPerYear: 5, isPaid: true, requiresProof: true, sortOrder: 2 },
    { code: 'EL', name: 'Emergency Leave', daysPerYear: 3, isPaid: true, requiresProof: false, sortOrder: 3 },
    { code: 'BL', name: 'Bereavement Leave', daysPerYear: 3, isPaid: true, requiresProof: true, sortOrder: 4 },
    { code: 'LWOP', name: 'Leave Without Pay', daysPerYear: 0, isPaid: false, requiresProof: false, sortOrder: 9 },
  ]) {
    await prisma.leaveType.upsert({ where: { code: t.code }, create: t, update: {} });
  }
  console.log('  ✓ Leave types (5)');

  // ── HR rules ───────────────────────────────────────────────────────────────
  // Written once, then owned by HR. The overtime premium is the statutory 125%
  // for ordinary-day overtime; the face threshold is the face engine's 0.55
  // (shared/face.ts FACE_ENGINE — face-api's own 0.6 was the old engine's).
  await prisma.setting.upsert({
    where: { key: 'hr.rules' },
    create: {
      key: 'hr.rules',
      description: 'Working day, breaks, overtime premium and face-match threshold',
      value: {
        workStart: '08:00',
        workEnd: '17:00',
        graceMinutes: 15,
        breakMinutes: 60,
        dinnerBreakStart: '17:00',
        dinnerBreakEnd: '18:00',
        dinnerBreakMinutes: 60,
        overtimeMultiplier: 1.25,
        hoursPerDay: 8,
        faceThreshold: 0.55,
        // Probation: the statutory six months, evaluated at the third and
        // fifth, with HR told two weeks ahead. Ratings are out of five.
        probationMonths: 6,
        evaluationMilestoneMonths: [3, 5],
        evaluationNoticeDays: 14,
        ratingScale: 5,
        ratingLabels: ['Unsatisfactory', 'Needs improvement', 'Meets expectations', 'Exceeds expectations', 'Outstanding'],
      },
    },
    update: {},
  });
  // An install seeded before the new face engine stored 0.6; it moves to 0.55
  // once (marked in seed.faceEngineMigrated). Any other value is HR's choice.
  const faceThreshold = await migrateFaceThreshold();
  console.log(
    faceThreshold?.changed
      ? '  ✓ HR rules (face threshold 0.6 → 0.55 for the new face engine)'
      : '  ✓ HR rules',
  );
  // Every face sample cleared once (2026-10-23, the owner's call) — everyone enrols again.
  const flushed = await flushFaceSamples();
  if (flushed) console.log(`  ✓ Face samples flushed (${flushed.samples} from ${flushed.people} people) — everyone enrols again`);

  // ── Clearance checklist ────────────────────────────────────────────────────
  // The company-property lines on a leaver's clearance. The rest of the
  // checklist is built from records the system already holds (open borrow
  // slips, unpaid claims, pending filings) and needs no seed.
  await prisma.setting.upsert({
    where: { key: 'hr.clearanceChecklist' },
    create: {
      key: 'hr.clearanceChecklist',
      description: 'Company property and accountabilities a leaver turns over, by the area that clears each',
      value: [
        { area: 'ADMIN', description: 'Laptop, charger and peripherals returned' },
        { area: 'ADMIN', description: 'Company mobile phone and SIM returned' },
        { area: 'HR', description: 'Company ID and access cards surrendered' },
        { area: 'HR', description: 'Uniforms and PPE returned' },
        { area: 'WAREHOUSE', description: 'Tools and test instruments returned to the warehouse' },
        { area: 'SUPERVISOR', description: 'Keys, site passes and vehicle handed over' },
        { area: 'FINANCE', description: 'Documents, files and work in progress turned over; no unliquidated advances' },
      ],
    },
    update: {},
  });
  console.log('  ✓ Clearance checklist');

  // ── Evaluation criteria ────────────────────────────────────────────────────
  // What a probationer or trainee is rated on. An evaluation SNAPSHOTS these
  // lines when it is created, so editing the list later never rewrites a
  // rating already given.
  await prisma.setting.upsert({
    where: { key: 'hr.evaluationCriteria' },
    create: {
      key: 'hr.evaluationCriteria',
      description: 'Criteria a probationary or trainee evaluation is scored on, with weights',
      value: [
        { key: 'QUAL', name: 'Quality of work', description: 'Accuracy, thoroughness and adherence to standards', appliesTo: 'BOTH', weight: 1, sortOrder: 1, isActive: true },
        { key: 'PROD', name: 'Productivity', description: 'Output against what the role expects, and meeting deadlines', appliesTo: 'BOTH', weight: 1, sortOrder: 2, isActive: true },
        { key: 'KNOW', name: 'Job knowledge', description: 'Technical skill and understanding of the work', appliesTo: 'BOTH', weight: 1, sortOrder: 3, isActive: true },
        { key: 'ATT', name: 'Attendance and punctuality', description: 'Reliability in reporting for work and on time', appliesTo: 'BOTH', weight: 1, sortOrder: 4, isActive: true },
        { key: 'TEAM', name: 'Teamwork', description: 'Cooperation with colleagues, supervisors and customers', appliesTo: 'BOTH', weight: 1, sortOrder: 5, isActive: true },
        { key: 'INIT', name: 'Initiative', description: 'Acting without being told and taking ownership', appliesTo: 'BOTH', weight: 1, sortOrder: 6, isActive: true },
        { key: 'LEARN', name: 'Learning progress', description: 'How far the trainee has come against the training plan', appliesTo: 'TRAINEE', weight: 1, sortOrder: 7, isActive: true },
      ],
    },
    update: {},
  });
  console.log('  ✓ Evaluation criteria');

  // ── Academy rules ──────────────────────────────────────────────────────────
  await prisma.setting.upsert({
    where: { key: 'academy.rules' },
    create: {
      key: 'academy.rules',
      description: 'Certification expiry warning, self-enrolment and the course categories',
      value: {
        expiryWarningDays: 60,
        allowSelfEnrolment: true,
        categories: ['Safety', 'Technical', 'Quality', 'Compliance', 'Soft skills'],
      },
    },
    update: {},
  });
  console.log('  ✓ Academy rules');

  // ── Finance rules ──────────────────────────────────────────────────────────
  // Supplier withholding follows the usual BIR schedule — 1% on goods, 2% on
  // services — but defaults to zero on each bill, because withholding when you
  // should not have underpays a supplier and is awkward to unwind. These are
  // the SUGGESTIONS the bill screen offers, not an automatic deduction.
  await prisma.setting.upsert({
    where: { key: 'finance.rules' },
    create: {
      key: 'finance.rules',
      description: 'Payment terms, supplier withholding rates, aging buckets, cash-advance and budget-request rules',
      value: {
        defaultTermsDays: 30,
        supplierEwtGoods: 0.01,
        supplierEwtServices: 0.02,
        agingBuckets: [30, 60, 90],
      },
    },
    update: {},
  });
  console.log('  ✓ Finance rules');

  // ── Aftermarket rules ──────────────────────────────────────────────────────
  await prisma.setting.upsert({
    where: { key: 'aftermarket.rules' },
    create: {
      key: 'aftermarket.rules',
      description: 'Warranty length, PM frequency and how far ahead expiry is flagged',
      value: {
        expiryWarningDays: 90,
        defaultWarrantyMonths: 12,
        defaultFrequencyMonths: 3,
        missedAfterDays: 14,
      },
    },
    update: {},
  });
  console.log('  ✓ Aftermarket rules');

  // ── Report templates ───────────────────────────────────────────────────────
  // Starting forms for an industrial gas contractor, versioned from the first
  // day. A template that has been used is never edited in place — editing
  // publishes v2 and leaves v1 exactly as it was signed (model §4.5). These are
  // a head start for a service engineer to customise, not a constraint.
  const TEMPLATES: {
    key: string;
    kind: 'COMMISSIONING' | 'PREVENTIVE_MAINTENANCE' | 'INSPECTION';
    name: string;
    description: string;
    sections: unknown[];
  }[] = [
    {
      key: 'commissioning-oxygen-plant',
      kind: 'COMMISSIONING',
      name: 'Oxygen plant commissioning',
      description: 'Handover check for a PSA oxygen generation plant',
      sections: [
        {
          key: 'installation',
          title: 'Installation',
          allowPhotos: true,
          fields: [
            { key: 'foundation', label: 'Foundation and anchoring', type: 'pass_fail', required: true },
            { key: 'piping', label: 'Piping and supports', type: 'pass_fail', required: true },
            { key: 'electrical', label: 'Electrical termination', type: 'pass_fail', required: true },
            { key: 'labels', label: 'Labelling and signage', type: 'pass_fail' },
          ],
        },
        {
          key: 'performance',
          title: 'Performance test',
          allowPhotos: true,
          fields: [
            { key: 'purity', label: 'Oxygen purity', type: 'number', unit: '%', required: true },
            { key: 'flow', label: 'Flow rate', type: 'number', unit: 'LPM', required: true },
            { key: 'pressure', label: 'Outlet pressure', type: 'number', unit: 'bar', required: true },
            { key: 'dewpoint', label: 'Dew point', type: 'number', unit: '°C' },
            { key: 'noise', label: 'Noise level', type: 'number', unit: 'dB' },
            { key: 'runHours', label: 'Continuous run test', type: 'number', unit: 'hours', required: true },
          ],
        },
        {
          key: 'safety',
          title: 'Safety and alarms',
          fields: [
            { key: 'lowPurity', label: 'Low-purity alarm tested', type: 'boolean', required: true },
            { key: 'lowPressure', label: 'Low-pressure alarm tested', type: 'boolean', required: true },
            { key: 'emergencyStop', label: 'Emergency stop tested', type: 'boolean', required: true },
            { key: 'reliefValve', label: 'Relief valve setting', type: 'number', unit: 'bar' },
          ],
        },
        {
          key: 'handover',
          title: 'Handover',
          fields: [
            { key: 'manuals', label: 'Manuals handed over', type: 'boolean', required: true },
            { key: 'training', label: 'Operator training given', type: 'boolean', required: true },
            { key: 'trainedNames', label: 'Who was trained', type: 'text' },
            { key: 'spares', label: 'Spares left on site', type: 'note' },
          ],
        },
      ],
    },
    {
      key: 'pm-oxygen-plant',
      kind: 'PREVENTIVE_MAINTENANCE',
      name: 'Oxygen plant preventive maintenance',
      description: 'Routine quarterly service of a PSA plant and its compressor',
      sections: [
        {
          key: 'readings',
          title: 'Operating readings',
          fields: [
            { key: 'hours', label: 'Running hours', type: 'number', unit: 'h', required: true },
            { key: 'purity', label: 'Oxygen purity', type: 'number', unit: '%', required: true },
            { key: 'pressure', label: 'Outlet pressure', type: 'number', unit: 'bar', required: true },
            { key: 'dewpoint', label: 'Dew point', type: 'number', unit: '°C' },
          ],
        },
        {
          key: 'compressor',
          title: 'Compressor',
          allowPhotos: true,
          fields: [
            { key: 'oilLevel', label: 'Oil level', type: 'pass_fail', required: true },
            { key: 'oilChanged', label: 'Oil changed', type: 'boolean' },
            { key: 'airFilter', label: 'Air filter', type: 'select', options: ['Clean', 'Cleaned', 'Replaced'], required: true },
            { key: 'beltCondition', label: 'Belt / coupling', type: 'pass_fail' },
            { key: 'leaks', label: 'Air leaks found', type: 'note' },
          ],
        },
        {
          key: 'dryer',
          title: 'Dryer and filtration',
          fields: [
            { key: 'drain', label: 'Auto drain working', type: 'pass_fail', required: true },
            { key: 'prefilter', label: 'Pre-filter', type: 'select', options: ['Clean', 'Cleaned', 'Replaced'] },
            { key: 'postfilter', label: 'Post-filter', type: 'select', options: ['Clean', 'Cleaned', 'Replaced'] },
          ],
        },
        {
          key: 'safety',
          title: 'Safety checks',
          fields: [
            { key: 'alarms', label: 'Alarms tested', type: 'boolean', required: true },
            { key: 'gauges', label: 'Gauges within calibration', type: 'pass_fail' },
            { key: 'housekeeping', label: 'Plant room housekeeping', type: 'pass_fail' },
          ],
        },
      ],
    },
    {
      key: 'inspection-general',
      kind: 'INSPECTION',
      name: 'General service inspection',
      description: 'Site inspection or breakdown call-out',
      sections: [
        {
          key: 'call',
          title: 'The call',
          fields: [
            { key: 'reported', label: 'Reported fault', type: 'note', required: true },
            { key: 'reportedBy', label: 'Reported by', type: 'text' },
            { key: 'downtime', label: 'Equipment down since', type: 'date' },
          ],
        },
        {
          key: 'findings',
          title: 'What was found',
          allowPhotos: true,
          fields: [
            { key: 'cause', label: 'Cause', type: 'note', required: true },
            { key: 'condition', label: 'Overall condition', type: 'select', options: ['Good', 'Fair', 'Poor', 'Unsafe'], required: true },
            { key: 'partsUsed', label: 'Parts used', type: 'note' },
          ],
        },
        {
          key: 'outcome',
          title: 'Outcome',
          fields: [
            { key: 'resolved', label: 'Resolved on this visit', type: 'boolean', required: true },
            { key: 'returnNeeded', label: 'Return visit needed', type: 'boolean' },
            { key: 'partsToOrder', label: 'Parts to order', type: 'note' },
          ],
        },
      ],
    },
  ];

  for (const t of TEMPLATES) {
    const existing = await prisma.reportTemplate.findFirst({ where: { key: t.key } });
    if (existing) continue;
    await prisma.reportTemplate.create({
      data: {
        key: t.key,
        version: 1,
        kind: t.kind,
        name: t.name,
        description: t.description,
        sections: t.sections as never,
      },
    });
  }
  console.log(`  ✓ Report templates (${TEMPLATES.length})`);

  // ── Super admin ────────────────────────────────────────────────────────────
  // Made only on a database with no super admin at all — never because the
  // configured address is not on file (it may have moved, below), which
  // would leave a second super admin behind on the known starting password.
  const existingAdmin =
    (await prisma.user.findUnique({ where: { email: ADMIN_EMAIL } })) ??
    (await prisma.user.findFirst({ where: { isSuperAdmin: true }, orderBy: { createdAt: 'asc' } }));
  if (!existingAdmin) {
    await prisma.user.create({
      data: {
        email: ADMIN_EMAIL,
        name: 'System Administrator',
        position: 'Super Admin',
        passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 10),
        isSuperAdmin: true,
      },
    });
    console.log(`  ✓ Super admin created: ${ADMIN_EMAIL}`);
    console.log(`\n  ⚠  Password: ${ADMIN_PASSWORD}`);
    console.log('     Change it on first sign-in — Account › Change password.\n');
  } else {
    console.log(`  ✓ Super admin already exists: ${existingAdmin.email}`);
  }
  // Once: the seeded admin signs in as gcore@gruntechnology.com (2026-10-13).
  const adminMove = await moveAdminEmail([OLD_ADMIN_EMAIL, process.env.SEED_ADMIN_EMAIL ?? OLD_ADMIN_EMAIL]);
  if (adminMove.moved) console.log(`  ✓ Super admin's sign-in email moved: ${adminMove.from} → ${adminMove.to}`);
  else if (adminMove.reason === 'taken') console.log(`  ⚠  ${adminMove.to} is already another login's email — the admin's address was left as it is`);

  // Last, once (2026-10-18, the owner's call: "delete all roles, I will create
  // the roles later"): every role emptied — no permissions, nobody holding
  // it, the built-in mark lifted — the rows kept so the routes and the
  // engine's keys keep working (shared/rolesClear.ts). After everything
  // above, so a fresh install's chart and grants are emptied with the rest.
  {
    const emptied = await clearRoles();
    if (emptied) {
      console.log(`  ✓ Emptied ${emptied.roles} role(s) — ${emptied.permissions} permission(s) and ${emptied.holders} holder(s) removed; the Access grid is the owner's to fill (sign in as the super admin to build the roles)`);
    }
  }

  // ── Every role replaced by the organisation chart's titles (2026-10-18) ──
  // Once, after the emptying: one role per title, empty of rights, the keys
  // the engine reads kept on the renamed rows, every other role deleted and
  // each person given their titles (shared/rolesFromChart.ts).
  {
    const replaced = await replaceRolesWithChart();
    if (replaced) {
      console.log(
        `  ✓ Roles replaced by the organisation chart: ${replaced.created.length} created, ${replaced.renamed.length} renamed, ${replaced.deleted.length} deleted, ${replaced.assigned} login(s) given their titles`,
      );
    }
  }

  // ── ROLE_REV1 (2026-10-19): ranks, renames, new roles, Plantilla by role ─
  // Once, after the chart's roles (shared/roleRev1.ts); then KAT's shared posts.
  {
    const rev1 = await applyRoleRev1();
    if (rev1) {
      console.log(
        `  ✓ ROLE_REV1: ${rev1.created.length} role(s) created, ${rev1.renamed.length} renamed, ${rev1.deleted.length} deleted, ${rev1.positions} Plantilla slot(s) by role, ${rev1.titles} title(s) from roles`,
      );
    }
    // Every deploy: a title is ALL the roles at a person's highest level
    // (2026-10-19, the owner's call), so titles written before are refreshed.
    let retitled = 0;
    for (const u of await prisma.userRole.findMany({ distinct: ['userId'], select: { userId: true } })) {
      if (await refreshUserTitle(prisma as never, u.userId)) retitled++;
    }
    if (retitled) console.log(`  ✓ Titles refreshed from roles: ${retitled}`);
    const posts = await seedSharedPosts();
    if (posts) console.log(`  ✓ KAT's Technical Manager and Aftermarket Manager shared with GIB, UIT and HIT (${posts} post(s))`);
  }

  // ── The money routes of 2026-11-26: the Finance Checker role, once given ─
  // to Erwen, and the routes' "Finance Checker" steps pointed at it (after
  // the chart's roles, which would delete it on a fresh install).
  {
    const money = await applyMoneyRoutes();
    if (money.created) console.log('  ✓ Finance Checker role created');
    if (money.given) console.log(`  ✓ Finance Checker given to ${money.given}`);
    if (money.steps) console.log(`  ✓ ${money.steps} "Finance Checker" approval step(s) pointed at the role`);
  }

  // ── The permission matrix (2026-10-19): per-person overrides go, once ─────
  {
    const dropped = await dropOverrides();
    if (dropped !== null) console.log(`  ✓ Per-person permission overrides removed: ${dropped} (access is the role matrix alone)`);
  }

  // ── G-HR's common rights on every role; all of G-HR to the HR Officer ────
  // Once, after the chart's roles (shared/hrAccess.ts, 2026-10-18).
  {
    const hr = await applyHrAccess();
    if (hr) console.log(`  ✓ G-HR access: the common set on ${hr.roles} role(s) (${hr.common} boxes), the HR Officer ${hr.officer} more`);
  }

  // ── Payroll to the HR Officer and HR Manager alone ──────────────────────
  // Once (shared/payrollAccess.ts, 2026-12-03).
  {
    const pay = await applyPayrollAccess();
    if (pay) console.log(`  ✓ Payroll access: ${pay.added} box(es) on ${pay.roles} role(s) (HR Officer, HR Manager)`);
  }

  // ── G-FIN's common rights on every role; all of G-FIN to the Finance Manager
  // Once (shared/finAccess.ts, 2026-10-19).
  {
    const fin = await applyFinAccess();
    if (fin) console.log(`  ✓ G-FIN access: the common set on ${fin.roles} role(s), the selling roles' requests, the Finance Manager ${fin.manager} boxes`);
  }

  // ── Money In for Credit and Collection, Account Payable and the Finance
  // Manager. Once (shared/finAccess.ts, 2026-11-13).
  {
    const moneyIn = await applyMoneyInAccess();
    if (moneyIn) console.log(`  ✓ Money In access: ${moneyIn.added} right(s) added on ${moneyIn.roles} role(s)`);
  }

  // ── Everyone's cash advances: four roles only. Once (shared/advancePrivacy.ts, 2026-12-26).
  {
    const privacy = await applyAdvancePrivacy();
    if (privacy) console.log(`  ✓ Cash advances are confidential: ${privacy.closed.length} role(s) limited to their own${privacy.closed.length ? ` — ${privacy.closed.join(', ')}` : ''}`);
  }

  // ── The EWT invoices were raised with, taken off. Once (shared/invoiceEwtClear.ts, 2026-12-02).
  {
    const ewt = await clearBilledInvoiceEwt();
    if (ewt) console.log(`  ✓ Invoice EWT: taken off ${ewt.cleared} invoice(s); ${ewt.movedToCollection} paid short moved onto their collection`);
  }

  // ── The sales order's files onto the invoice requests raised before they
  // were copied, and their invoices. Once (shared/invoiceRequestFiles.ts, 2026-12-02).
  {
    const files = await backfillInvoiceRequestFiles();
    if (files) console.log(`  ✓ Invoice request files: ${files.files} copied onto ${files.requests} request(s) and ${files.invoices} invoice(s)`);
  }

  // ── G-CHAIN's common rights on every role; all of G-CHAIN to both
  // Purchasing Managers. Once (shared/chainAccess.ts, 2026-10-19).
  {
    const chain = await applyChainAccess();
    if (chain) console.log(`  ✓ G-CHAIN access: the common set on ${chain.roles} role(s), the requisition roles' own requests, both Purchasing Managers ${chain.managers} boxes`);
  }

  // ── The employee numbers of the owner's ROLE.xlsx (2026-10-18) ──────────
  // Once, after the clearing and the chart's employee records: each number on
  // the employee record, mirrored to the login, the series raised to it.
  {
    const numbered = await applyEmployeeNumberList();
    if (numbered) {
      console.log(`  ✓ Employee numbers from the owner's list: ${numbered.changed.length} set, ${numbered.unchanged} already so`);
      if (numbered.notFound.length) console.log(`    not on file: ${numbered.notFound.join(', ')}`);
      if (numbered.clashes.length) console.log(`    left (number in use): ${numbered.clashes.join('; ')}`);
    }
  }

  // ── Builk's purchases for RA '26 TPSC - TOSHIBA LTI (2026-11-19) ─────────
  // Once, onto the project built from quotation 1052607084.1; waits, unmarked,
  // until that project exists (shared/builkTpsc.ts).
  {
    const builk = await importBuilkTpsc();
    if (builk?.done) console.log(`  ✓ Builk TPSC: ${builk.orders.length} orders on ${builk.job} (${builk.orders.map((o) => `${o.builk} → ${o.po}`).join(', ')})`);
    else if (builk) console.log(`  · Builk TPSC import waits: ${builk.reason}`);
  }

  // ── Builk's purchases for Ajoya Pampanga, j-2658 (2026-11-20) ─────────────
  // Once, onto the project built from quotation 0062602018.2 (shared/builkAjoya.ts).
  {
    const builk = await importBuilkAjoya();
    if (builk?.done) console.log(`  ✓ Builk Ajoya: ${builk.orders.length} orders on ${builk.job}`);
    else if (builk) console.log(`  · Builk Ajoya import waits: ${builk.reason}`);
  }

  // ── Builk's purchases for CMG '26 AMHERST LAB, j-26103 (2026-11-24) ───────
  // Once, onto the project built from quotation 0832610006 (shared/builkAmherst.ts).
  {
    const builk = await importBuilkAmherst();
    if (builk?.done) console.log(`  ✓ Builk Amherst: ${builk.orders.length} orders on ${builk.job}`);
    else if (builk) console.log(`  · Builk Amherst import waits: ${builk.reason}`);
  }

  // ── GT-PR-2026-0037's enclosure, bought for Amherst, moved onto its project (2026-11-24) ──
  // Once (shared/stockToProject.ts): the request and order become the project's, the enclosure
  // its own stock, and draft pull-out GT-PS-2026-0011 is split into project stock and company stock.
  {
    const moved = await moveStockPurchaseToProject(AMHERST_ENCLOSURE);
    if (moved?.done) console.log(`  ✓ Amherst enclosure moved onto its project: ${moved.moved.join(', ')}`);
    else if (moved) console.log(`  · Amherst enclosure move waits: ${moved.reason}`);
  }

  // ── GT-COST-2026-0074 in Jhon's name, behind approved quotation 0832610003 (2026-11-29) ──
  // Once (shared/attachCosting.ts): the Amherst R.O. VFD costing made after the quotation was approved.
  {
    const attached = await attachCostingOnce(AMHERST_RO_COSTING);
    if (attached?.done) console.log(`  ✓ ${AMHERST_RO_COSTING.costingNumber}: ${attached.summary}`);
    else if (attached) console.log(`  · ${AMHERST_RO_COSTING.costingNumber} attach waits: ${attached.reason}`);
  }

  // ── UIT's posts to Ricardo Martinez and Salvador Ugaban (2026-12-01) ──
  // Once (shared/uitPostsHandover.ts): Brian Jay Torres resigned.
  {
    const uit = await handOverUitPosts();
    if (uit?.done) console.log(`  ✓ ${uit.summary}`);
    else if (uit) console.log(`  · UIT posts handover waits: ${uit.reason}`);
  }

  // ── Dina may decide whatever waits on Jeric (2026-12-01), Carter on Ayessa (2026-12-26) ──
  {
    for (const r of await seedAlwaysStandIn()) {
      if (r.done) console.log(`  ✓ ${r.name}’s approvals: their "Reports to" may decide them`);
      else console.log(`  · Stand-in waits: ${r.reason}`);
    }
    const own = await seedOwnStandIn();
    if (own?.done) console.log('  ✓ Carter Gasiong may stand in for Ayessa Jane Yaya on his own pull-out slips');
    else if (own) console.log(`  · Own stand-in waits: ${own.reason}`);
  }

  // ── "Who added it", for Edit Own (2026-10-18) ─────────────────────────────
  {
    const filled = await backfillOwnAuthors();
    if (filled && Object.keys(filled).length) {
      console.log(`  ✓ "Who added it" filled from the audit trail: ${Object.entries(filled).map(([t, n]) => `${t} ${n}`).join(', ')}`);
    }
  }

  // ── The recycle bin's triggers, on every table (2026-12-02) ──
  // Every deploy, after db push, so a table added since gets one too.
  {
    const bin = await installRecycleBin();
    const purged = await purgeRecycleBin(true);
    console.log(`  ✓ Recycle bin: ${bin.tables} tables and ${bin.links} links kept on delete${purged ? `, ${purged} row(s) past ${RETENTION_DAYS} days purged` : ''}`);
  }

  console.log('Seed complete.');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  // backfillPositions() runs on the API's own client, so close that one too.
  .finally(() => Promise.all([prisma.$disconnect(), sharedPrisma.$disconnect()]));
