import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import path from 'node:path';
import fs from 'node:fs';
import { env } from './env';
import { connectDb, prisma } from './prisma';
import { errorMiddleware, notFound } from './http/kit';
import { authRoutes } from './routes/auth';
import { approvalHealthRoutes } from './routes/approvalHealth';
import { appearanceRoutes } from './routes/appearance';
import { pdfTemplateRoutes } from './routes/pdfTemplates';
import { userRoutes, roleRoutes } from './routes/users';
import {
  companyRoutes,
  numberingRoutes,
  workflowRoutes,
  auditRoutes,
  settingRoutes,
} from './routes/admin';
import {
  notificationRoutes,
  searchRoutes,
  approvalRoutes,
  myWorkRoutes,
  attachmentRoutes,
  savedFilterRoutes,
  pdfRoutes,
} from './routes/workspace';
import { customerRoutes } from './routes/customers';
import {
  supplierRoutes,
  employeeRoutes,
  itemRoutes,
  referenceRoutes,
  warehouseRoutes,
} from './routes/masters';
import { importRoutes } from './routes/imports';
import { costingRoutes } from './routes/costing';
import {
  leadRoutes,
  quotationRoutes,
  activityRoutes,
  pipelineRoutes,
} from './routes/sales';
import { jobRoutes } from './routes/jobs';
import { kickoffRoutes } from './routes/kickoff';
import { budgetRequestRoutes } from './routes/budgetRequests';
import { progressRoutes, billingRoutes, planRoutes } from './routes/progress';
import { planApprovalRoutes } from './routes/planApprovals';
import { invoiceRequestRoutes } from './routes/invoiceRequests';
import { commissionRoutes } from './routes/commissions';
import { peopleFlowRoutes } from './routes/peopleFlow';
import {
  purchaseRequestRoutes,
  canvassRoutes,
  purchaseOrderRoutes,
} from './routes/procurement';
import { rfqRoutes } from './routes/rfq';
import { pulloutRoutes } from './routes/pullouts';
import { chainReportRoutes } from './routes/chainReports';
import { finReportRoutes } from './routes/finReports';
import {
  receivingRoutes,
  stockIssueRoutes,
  borrowRoutes,
  inventoryRoutes,
} from './routes/warehouse';
import {
  clockRoutes,
  attendanceRoutes,
  leaveRoutes,
  overtimeRoutes,
  hrSettingsRoutes,
  hrReportRoutes,
} from './routes/hr';
import { warmUpFaceModels } from './shared/face';
import { rederiveFaceSamples, separateAccountPhotos } from './shared/faceSamples';
import {
  invoiceRoutes,
  billRoutes,
  expenseRoutes,
  paymentRoutes,
  financeReportRoutes,
  financeSettingsRoutes,
} from './routes/finance';
import {
  assetRoutes,
  contractRoutes,
  visitRoutes,
  templateRoutes,
  serviceReportRoutes,
  aftermarketRoutes,
} from './routes/aftermarket';
import { insightRoutes } from './routes/insights';
import { gopsRoutes } from './routes/gops';
import { chainRoutes } from './routes/chain';
import { partnerRoutes } from './routes/partners';
import { advanceRoutes } from './routes/advances';
import { jobOrderRoutes } from './routes/jobOrders';
import { serviceJobOrderRoutes } from './routes/serviceJobOrders';
import { serviceDocumentRoutes } from './routes/serviceDocuments';
import { stockMovementRoutes } from './routes/stockMovements';
import { stockAvailabilityRoutes } from './routes/stockAvailability';
import { marketingRoutes } from './routes/marketing';
import { officeBudgetRoutes } from './routes/officeBudgets';
import { procurementSettingsRoutes } from './routes/procurementSettings';
import { payrollRoutes } from './routes/payroll';
import { myRecordsRoutes } from './routes/myRecords';
import { personnelRoutes } from './routes/personnel';
import { memoRoutes } from './routes/memos';
import { attendanceCorrectionRoutes } from './routes/attendanceCorrections';
import { stockAdjustmentRoutes } from './routes/stockAdjustments';
import { statementRoutes } from './routes/statements';
import { assetRoutes as companyAssetRoutes } from './routes/assets';
import { hiringRoutes } from './routes/hiring';
import { examQuestionRoutes, publicExamRoutes } from './routes/employmentExams';
import { evaluationRunRoutes } from './routes/evaluationRuns';
import { cadJobOrderRoutes } from './routes/cadJobOrders';
import { helpTicketRoutes } from './routes/helpTickets';
import { recycleBinRoutes } from './routes/recycleBin';
import { positionRoutes } from './routes/positions';
import { clearanceRoutes, turnoverReportRoutes } from './routes/clearances';
import { meetingRoutes } from './routes/meetings';
import { evaluationRoutes } from './routes/evaluations';
import {
  courseRoutes,
  sessionRoutes,
  passportRoutes,
  academySettingsRoutes,
} from './routes/academy';
import { salesOrderRoutes } from './routes/salesOrders';
import { salesReportRoutes } from './routes/salesReports';
import { startActivityReminders } from './shared/activities';
import { loadHolidays } from './shared/holidays';
import { holidayRoutes } from './routes/holidays';

const app = express();

app.disable('x-powered-by');
app.use(
  helmet({
    // The web build is served from this same origin in production; relaxing
    // CSP only for the SPA's own assets.
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
  }),
);
app.use(compression());
app.use(cors({ origin: env.corsOrigin, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
if (!env.isProduction) app.use(morgan('dev'));

/**
 * The commit this process was started on (2026-11-26, the owner's call: "is
 * the deploy live?" had no answer from outside). Read ONCE at boot, straight
 * from .git's files — no git process, so the checkout's owner does not matter
 * — and the rebuild pulls before it starts the API, so this is the code that
 * is running. Null where there is no checkout to read.
 */
function runningCommit(): string | null {
  try {
    const git = path.resolve(__dirname, '..', '..', '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return /^[0-9a-f]{40}$/.test(head) ? head.slice(0, 7) : null;
    const ref = head.slice(5).trim();
    const loose = path.join(git, ref);
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').trim().slice(0, 7) || null;
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n').find((l) => l.trim().endsWith(` ${ref}`));
    return packed ? packed.trim().slice(0, 7) : null;
  } catch {
    return null;
  }
}
const COMMIT = runningCommit();
const STARTED_AT = new Date().toISOString();

app.get('/api/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, service: 'gcore-api', db: 'up', commit: COMMIT, startedAt: STARTED_AT });
  } catch {
    res.status(503).json({ ok: false, service: 'gcore-api', db: 'down' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/company', companyRoutes);
app.use('/api/holidays', holidayRoutes);
app.use('/api/numbering', numberingRoutes);
app.use('/api/workflows', workflowRoutes);
app.use('/api/approval-health', approvalHealthRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/settings', settingRoutes);
app.use('/api/appearance', appearanceRoutes);
app.use('/api/pdf-templates', pdfTemplateRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/approvals', approvalRoutes);
app.use('/api/my-work', myWorkRoutes);
app.use('/api/attachments', attachmentRoutes);
app.use('/api/saved-filters', savedFilterRoutes);
app.use('/api/pdf', pdfRoutes);

// Masters (Phase 2)
app.use('/api/customers', customerRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/items', itemRoutes);
app.use('/api/reference', referenceRoutes);
app.use('/api/warehouses', warehouseRoutes);
app.use('/api/imports', importRoutes);

// Sales (Phase 3)
app.use('/api/leads', leadRoutes);
app.use('/api/costings', costingRoutes);
app.use('/api/quotations', quotationRoutes);
app.use('/api/activities', activityRoutes);
app.use('/api/pipeline', pipelineRoutes);
app.use('/api/sales-orders', salesOrderRoutes);
app.use('/api/sales-reports', salesReportRoutes);
app.use('/api/partners', partnerRoutes);

// Delivery (Phase 4)
app.use('/api/jobs', jobRoutes);
app.use('/api/jobs', kickoffRoutes);
app.use('/api/jobs', planRoutes);
app.use('/api/plans', planApprovalRoutes);
app.use('/api/budget-requests', budgetRequestRoutes);
app.use('/api/progress-reports', progressRoutes);
app.use('/api/billings', billingRoutes);
app.use('/api/invoice-requests', invoiceRequestRoutes);
app.use('/api/commissions', commissionRoutes);

// G-CHAIN (Phase 5)
app.use('/api/purchase-requests', purchaseRequestRoutes);
app.use('/api/rfqs', rfqRoutes);
app.use('/api/canvasses', canvassRoutes);
app.use('/api/purchase-orders', purchaseOrderRoutes);
app.use('/api/receivings', receivingRoutes);
app.use('/api/stock-issues', stockIssueRoutes);
app.use('/api/borrow-slips', borrowRoutes);
app.use('/api/pullout-slips', pulloutRoutes);
app.use('/api/chain-reports', chainReportRoutes);
app.use('/api/fin-reports', finReportRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/stock-movements', stockMovementRoutes);
app.use('/api/stock-availability', stockAvailabilityRoutes);
app.use('/api/gchain', chainRoutes);

// G-HR (Phase 6)
app.use('/api/clock', clockRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/leave', leaveRoutes);
app.use('/api/overtime', overtimeRoutes);
app.use('/api/hr-settings', hrSettingsRoutes);
app.use('/api/positions', positionRoutes);
app.use('/api/clearances', clearanceRoutes);
app.use('/api/people-flow', peopleFlowRoutes);
// The turnover report shares the hr-reports prefix; it mounts first so its
// own paths are matched before hrReportRoutes gets a look.
app.use('/api/hr-reports', turnoverReportRoutes);
app.use('/api/hr-reports', hrReportRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/evaluations', evaluationRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/training-sessions', sessionRoutes);
app.use('/api/passports', passportRoutes);
app.use('/api/academy-settings', academySettingsRoutes);

// G-FIN (Phase 7)
app.use('/api/invoices', invoiceRoutes);
app.use('/api/supplier-bills', billRoutes);
app.use('/api/expense-claims', expenseRoutes);
app.use('/api/cash-advances', advanceRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/finance-reports', financeReportRoutes);
app.use('/api/finance-settings', financeSettingsRoutes);
app.use('/api/office-budgets', officeBudgetRoutes);
app.use('/api/procurement-settings', procurementSettingsRoutes);
app.use('/api/payroll', payrollRoutes);
app.use('/api/my-records', myRecordsRoutes);
app.use('/api/personnel', personnelRoutes);
app.use('/api/memos', memoRoutes);
app.use('/api/attendance-corrections', attendanceCorrectionRoutes);
app.use('/api/stock-adjustments', stockAdjustmentRoutes);
app.use('/api/statements', statementRoutes);
app.use('/api/assets', companyAssetRoutes);
app.use('/api/hiring', hiringRoutes);
app.use('/api/hiring', examQuestionRoutes);
// The Employment Examination's own page, for an applicant with no login (2026-11-13): the token in the link is the key.
app.use('/api/public/exam', publicExamRoutes);
app.use('/api/evaluation-runs', evaluationRunRoutes);

// Aftermarket (Phase 8)
app.use('/api/installed-assets', assetRoutes);
app.use('/api/service-contracts', contractRoutes);
app.use('/api/service-visits', visitRoutes);
app.use('/api/job-orders', jobOrderRoutes);
app.use('/api/service-job-orders', serviceJobOrderRoutes);
app.use('/api/service-documents', serviceDocumentRoutes);
app.use('/api/marketing', marketingRoutes);
app.use('/api/cad-job-orders', cadJobOrderRoutes);
app.use('/api/help-tickets', helpTicketRoutes);
app.use('/api/recycle-bin', recycleBinRoutes);
app.use('/api/report-templates', templateRoutes);
app.use('/api/service-reports', serviceReportRoutes);
app.use('/api/aftermarket', aftermarketRoutes);

// Insights (Phase 9) — read-only reporting across every division
app.use('/api/insights', insightRoutes);
app.use('/api/gops', gopsRoutes);

app.use('/api', (_req, _res, next) => next(notFound('No such endpoint')));

// In production this process also serves the built SPA, so there is one origin,
// one port and one tunnel — see docs/BUSINESS-OPERATIONS-MODEL.md §12.
const webDist = path.resolve(__dirname, '..', '..', 'web', 'dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get('*', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

app.use(errorMiddleware);

async function start() {
  // Holidays are days off for every working-day count (shared/holidays.ts):
  // loaded before the first request, then every five minutes, so a list
  // saved by another process (the seed) reaches this one.
  await loadHolidays().catch((err) => console.error('Loading holidays failed:', err));
  setInterval(() => void loadHolidays().catch(() => undefined), 5 * 60_000).unref();
  await connectDb();
  app.listen(env.port, () => {
    console.log(`G-CORE API listening on http://localhost:${env.port}`);
    console.log(`  health   http://localhost:${env.port}/api/health`);
    if (!fs.existsSync(webDist)) {
      console.log(`  web dev  http://localhost:5173  (run "npm run dev" in /web)`);
    }
  });

  // Loading the face models takes a few seconds. Doing it now rather than on
  // the first clock-in means nobody stands at the door thinking it is broken.
  // Then any face sample described by an older engine is described again from
  // its photo (shared/faceSamples.ts), so an engine upgrade sends nobody back
  // to the camera, and an account photo that is still a sample's own capture
  // becomes a small picture of its own. Deliberately not awaited — the API
  // serves everything else meanwhile, and a failure is logged, never fatal.
  void warmUpFaceModels()
    .then(() => rederiveFaceSamples())
    .catch((err) => console.error('Re-deriving face samples failed:', err))
    .then(() => separateAccountPhotos())
    .catch((err) => console.error('Separating account photos from face samples failed:', err));

  // Calendar reminders: G-CORE has no scheduler, so the API checks once a
  // minute for activities whose reminder is due (shared/activities.ts).
  startActivityReminders();
}

start().catch((err) => {
  console.error('Failed to start G-CORE API:', err);
  process.exit(1);
});

// Shut down cleanly. On the shared production server we must never be the
// process that lingers and gets killed by something broader.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}
