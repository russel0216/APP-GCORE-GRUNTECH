import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { ToastProvider, Loading } from './components/ui';
import { Shell } from './components/Shell';
import { Login } from './pages/Login';
import { ForgotPassword, ResetPassword, Welcome } from './pages/AccountLinks';
import { PublicExam } from './pages/PublicExam';
import { Home } from './pages/Home';
import { FileViewer } from './pages/FileViewer';
import { MyWork } from './pages/MyWork';
import { Account, SystemSettings } from './pages/Misc';
import { OpsDashboard } from './pages/OpsDashboard';
import { Users } from './pages/admin/Users';
import { Roles } from './pages/admin/Roles';
import { Company } from './pages/admin/Company';
import { Appearance } from './pages/admin/Appearance';
import { Numbering } from './pages/admin/Numbering';
import { Workflows } from './pages/admin/Workflows';
import { ApprovalHealth } from './pages/admin/ApprovalHealth';
import { Audit } from './pages/admin/Audit';
import { HelpTickets, HelpTicketPage } from './pages/admin/HelpTickets';
import { RecycleBin, RecycleBinEntry } from './pages/admin/RecycleBin';
import { PdfTemplates } from './pages/admin/PdfTemplates';
import { PipelineStages } from './pages/admin/PipelineStages';
import { Customers } from './pages/masters/Customers';
import { Customer360Page } from './pages/masters/Customer360';
import { CustomerCleanup } from './pages/masters/CustomerCleanup';
import { Suppliers, SupplierDetail } from './pages/masters/Suppliers';
import { Employees } from './pages/masters/Employees';
import { Items } from './pages/masters/Items';
import { Categories, Warehouses } from './pages/masters/Reference';
import { SalesOrders, SalesOrderDetail, SalesOrderEditor } from './pages/sales/SalesOrders';
import { SalesOrderReports } from './pages/sales/SalesOrderReports';
import { Leads, LeadDetail } from './pages/sales/Leads';
import { Costings } from './pages/sales/Costings';
import { CostingDetailPage } from './pages/sales/CostingDetail';
import { CostingSheet } from './pages/sales/CostingSheet';
import { Quotations, QuotationDetail } from './pages/sales/Quotations';
import { QuotationEditor } from './pages/sales/QuotationEditor';
import { SalesCalendar } from './pages/sales/Calendar';
import { ActivityPage } from './pages/sales/ActivityPage';
import { Pipeline } from './pages/sales/Pipeline';
import { Forecast } from './pages/sales/Forecast';
import { Partners, PartnerDetail } from './pages/sales/Partners';
import { Projects } from './pages/delivery/Projects';
import { ProjectWorkspace } from './pages/delivery/ProjectWorkspace';
import {
  ProgressReports,
  ProgressReportDetail,
  BillingDetailPage,
  BudgetMonitoring,
} from './pages/delivery/Progress';
import { PlanApprovalsRegister, PlanApprovalPage } from './pages/delivery/PlanApprovals';
import { PurchaseRequests, PurchaseRequestDetail } from './pages/chain/PurchaseRequests';
import { PurchaseRequisitionEditor } from './pages/chain/PurchaseRequisitionEditor';
import { PurchaseOrderEditor } from './pages/chain/PurchaseOrderEditor';
import { IncomingEditor } from './pages/chain/IncomingEditor';
import { OutgoingEditor, StockIssueDetail, StockIssues } from './pages/chain/Outgoing';
import { ChainReports } from './pages/chain/ChainReports';
import { ProcurementSettings } from './pages/chain/ProcurementSettings';
import { PayrollSettings } from './pages/hr/PayrollSettings';
import { MyPayslipPage, PayrollRuns, PayrollRunPage, PayslipPage } from './pages/hr/Payroll';
import { RfqDetail, RfqEditor, Rfqs } from './pages/chain/Rfq';
import {
  PurchaseOrders,
  PurchaseOrderDetail,
} from './pages/chain/Orders';
import { CanvassDetail, Canvasses } from './pages/chain/Canvass';
import {
  Receivings,
  ReceivingDetail,
  Inventory,
  StockCard,
  ChainDashboard,
} from './pages/chain/Warehouse';
import { StockMovements } from './pages/chain/StockMovements';
import { StockAdjustmentPage } from './pages/chain/StockAdjustment';
import { StatementNew, StatementPage, Statements } from './pages/finance/Statements';
import { StockAvailability } from './pages/chain/StockAvailability';
import { BorrowSlips, BorrowSlipDetail, BorrowRequestEditor } from './pages/chain/BorrowSlips';
import { PulloutSlips, PulloutDetail, PulloutEditor } from './pages/chain/PulloutSlips';
import { Clock } from './pages/hr/Clock';
import { MyRecords } from './pages/hr/MyRecords';
import { PersonnelOverview } from './pages/hr/PersonnelOverview';
import { Memos, MemoPage } from './pages/hr/Memos';
import { Assets, AssetPage } from './pages/hr/Assets';
import { ManpowerRequests, ManpowerRequestPage, Candidates, CandidatePage, EntranceExams, Contracts, ContractPage } from './pages/hr/Hiring';
import { HrDashboard, AttendanceRegister } from './pages/hr/Dashboard';
import { Leave } from './pages/hr/Leave';
import { Overtime, OvertimeDetail } from './pages/hr/Overtime';
import { AttendanceCorrections } from './pages/hr/AttendanceCorrections';
import { HrSettingsPage } from './pages/hr/Settings';
import { HrReports } from './pages/hr/Reports';
import { Plantilla } from './pages/hr/Plantilla';
import { Clearances, ClearanceDetail } from './pages/hr/Clearances';
import { PeopleFlow, PeopleFlowPage } from './pages/hr/PeopleFlow';
import { OrgChartPage, HierarchyChartPage } from './pages/hr/Charts';
import { AssetSlips, AssetSlipPage } from './pages/hr/AssetSlips';
import { ExamQuestionsPage } from './pages/hr/ExamQuestions';
import { EvaluationRuns, EvaluationRunPage, EvaluationAnswerPage, EvaluationResultPage } from './pages/hr/EvaluationRuns';
import { Meetings, MeetingDetail } from './pages/hr/Meetings';
import { Evaluations, EvaluationDetail } from './pages/hr/Evaluations';
import { Courses } from './pages/hr/academy/Courses';
import { CoursePage } from './pages/hr/academy/CoursePage';
import { TrainingCalendar } from './pages/hr/academy/TrainingCalendar';
import { Sessions, SessionDetail } from './pages/hr/academy/Sessions';
import { Passport } from './pages/hr/academy/Passport';
import { Passports } from './pages/hr/academy/Passports';
import { InvoiceRequests, InvoiceRequestPage } from './pages/finance/InvoiceRequests';
import { Receivables, InvoiceDetail, Payments, PaymentDetail } from './pages/finance/Receivables';
import { OfficeBudgets } from './pages/finance/OfficeBudgets';
import { Payables, BillDetail } from './pages/finance/Payables';
import { Expenses, ExpenseClaimDetail } from './pages/finance/Expenses';
import { CashAdvances, CashAdvanceDetail } from './pages/finance/CashAdvances';
import { CashAdvanceEditor } from './pages/finance/CashAdvanceEditor';
import { ClaimEditor } from './pages/finance/ClaimEditor';
import { Commissions, CommissionEditor, CommissionPage } from './pages/finance/Commissions';
import { BudgetRequests, BudgetRequestDetail, FinanceBudgetRequests, FinanceLiquidations, FinanceTravelRequests, TravelRequests } from './pages/delivery/BudgetRequests';
import { BudgetRequestEditor } from './pages/delivery/BudgetRequestEditor';
import {
  FinanceDashboard,
  FinanceReports,
  CashFlow,
  BudgetVsActual,
  FinanceSettings,
} from './pages/finance/Reports';
import { InstalledBase, AssetDetailPage } from './pages/service/InstalledBase';
import { ServiceContracts, ContractDetail } from './pages/service/Contracts';
import { ServiceReports, ServiceReportDetail, Renewals } from './pages/service/Reports';
import { ServiceSchedule } from './pages/service/Schedule';
import { JobOrders, JobOrderDetail } from './pages/service/JobOrders';
import { ServiceJobOrders, ServiceJobOrderDetail } from './pages/service/ServiceJobOrders';
import { ServiceDocuments, ServiceDocumentDetail } from './pages/service/ServiceDocuments';
import { Marketing, VisitorPage } from './pages/sales/Marketing';
import { CadJobOrders, CadJobOrderDetail } from './pages/delivery/CadJobOrders';
import {
  ReportTemplates,
  AftermarketDashboard,
  ServiceCosting,
} from './pages/service/Templates';
import { CompanyOverview, Profitability } from './pages/insights/Overview';
import {
  SalesAnalytics,
  CashForecast,
  InventoryAnalytics,
  PerformanceReport,
} from './pages/insights/Reports';

/**
 * Route guard. Permission checks live on the server — this only decides what to
 * render, so a user who types a URL they lack access to sees the same refusal
 * the API would give rather than a broken screen.
 */
function Guard({ permission, children }: { permission: string; children: React.ReactNode }) {
  const { can } = useAuth();
  // View Own opens a screen as View All does (2026-10-18: every screen with
  // Edit All gained the own pair); the API narrows what it shows.
  const ownTwin = permission.endsWith('.view_all') ? permission.replace(/\.view_all$/, '.view_own') : null;
  if (!can(permission) && !(ownTwin && can(ownTwin))) {
    return (
      <div className="card">
        <h3 className="card-title">No access</h3>
        <p className="muted" style={{ marginBottom: 0 }}>
          You do not have permission to open this screen. Ask an administrator for{' '}
          <span className="mono">{permission}</span>.
        </p>
      </div>
    );
  }
  return <>{children}</>;
}

/**
 * For screens where either view scope is enough — a salesperson with only
 * `view_own` still opens the list, and the server narrows it to their records.
 */
function GuardAny({ permissions, children }: { permissions: string[]; children: React.ReactNode }) {
  const { can } = useAuth();
  if (!permissions.some((p) => can(p))) {
    return (
      <div className="card">
        <h3 className="card-title">No access</h3>
        <p className="muted" style={{ marginBottom: 0 }}>
          You do not have permission to open this screen. Ask an administrator for{' '}
          {permissions.map((p, i) => (
            <span key={p}>
              {i > 0 && ' or '}
              <span className="mono">{p}</span>
            </span>
          ))}
          .
        </p>
      </div>
    );
  }
  return <>{children}</>;
}

/**
 * The pages that open from a link before anyone can sign in — an invitation,
 * a reset, "Forgot password?" — whether or not somebody is signed in already.
 */
/** Where an outside login lands — `EXTERNAL_HOME` in api/src/shared/externalLogins.ts. */
const EXTERNAL_HOME = '/g-chain/stock-availability';

const SIGNED_OUT_PAGES: Record<string, () => JSX.Element> = {
  // The applicant's Employment Examination (2026-11-13): no login, the #t= token is the key.
  '/exam': PublicExam,
  '/welcome': Welcome,
  '/reset-password': ResetPassword,
  '/forgot-password': ForgotPassword,
};

function Routed() {
  const { me, loading } = useAuth();
  const { pathname } = useLocation();

  const SignedOutPage = SIGNED_OUT_PAGES[pathname.replace(/\/+$/, '') || '/'];
  if (SignedOutPage) return <SignedOutPage />;

  if (loading) {
    return (
      <div className="landing">
        <div style={{ margin: 'auto' }}>
          <Loading label="Starting G-CORE…" />
        </div>
      </div>
    );
  }

  if (!me) return <Login />;

  // Someone outside the company (2026-11-29): Stock Availability and their own
  // account, nothing else. The API refuses the rest; this only spares them the
  // refusals.
  if (me.user.isExternal && pathname !== EXTERNAL_HOME && pathname !== '/account') {
    return <Navigate to={EXTERNAL_HOME} replace />;
  }

  return (
    <Routes>
      {/* A stored spreadsheet, read in its own tab and at full width — the
          sheet needs the room the menu would take. The file route behind it
          keeps each record's own guard. */}
      <Route path="/files/:id" element={<FileViewer />} />
      <Route element={<Shell />}>
        <Route path="/" element={<Home />} />
        <Route path="/my-work" element={<MyWork />} />
        <Route path="/account" element={<Account />} />

        <Route
          path="/admin/users"
          element={
            <Guard permission="admin.users.view_all">
              <Users />
            </Guard>
          }
        />
        <Route
          path="/admin/users/:id"
          element={
            <Guard permission="admin.users.view_all">
              <Users />
            </Guard>
          }
        />
        <Route
          path="/admin/roles"
          element={
            <Guard permission="admin.roles.view_all">
              <Roles />
            </Guard>
          }
        />
        <Route
          path="/admin/company"
          element={
            <Guard permission="admin.company.view_all">
              <Company />
            </Guard>
          }
        />
        <Route
          path="/admin/appearance"
          element={
            <Guard permission="admin.appearance.view_all">
              <Appearance />
            </Guard>
          }
        />
        <Route
          path="/admin/numbering"
          element={
            <Guard permission="admin.numbering.view_all">
              <Numbering />
            </Guard>
          }
        />
        <Route
          path="/admin/workflows"
          element={
            <Guard permission="admin.workflows.view_all">
              <Workflows />
            </Guard>
          }
        />
        <Route
          path="/admin/approval-health"
          element={
            <Guard permission="admin.approval_health.view_all">
              <ApprovalHealth />
            </Guard>
          }
        />
        <Route
          path="/admin/audit"
          element={
            <Guard permission="admin.audit.view_all">
              <Audit />
            </Guard>
          }
        />
        <Route
          path="/admin/help-tickets"
          element={
            <Guard permission="admin.help_tickets.view_all">
              <HelpTickets />
            </Guard>
          }
        />
        {/* A ticket's page is its raiser's as well as the administrators': the API decides who may open it. */}
        <Route path="/admin/help-tickets/:id" element={<HelpTicketPage />} />
        <Route
          path="/admin/recycle-bin"
          element={
            <Guard permission="admin.recycle_bin.view_all">
              <RecycleBin />
            </Guard>
          }
        />
        <Route
          path="/admin/recycle-bin/:txid"
          element={
            <Guard permission="admin.recycle_bin.view_all">
              <RecycleBinEntry />
            </Guard>
          }
        />
        <Route
          path="/admin/pdf-templates"
          element={
            <Guard permission="admin.pdf_templates.view_all">
              <PdfTemplates />
            </Guard>
          }
        />
        <Route
          path="/admin/pipeline-stages"
          element={
            <Guard permission="admin.pipeline_stages.view_all">
              <PipelineStages />
            </Guard>
          }
        />
        <Route
          path="/admin/settings"
          element={
            <Guard permission="admin.settings.view_all">
              <SystemSettings />
            </Guard>
          }
        />
        <Route
          path="/admin/categories"
          element={
            <Guard permission="admin.categories.view_all">
              <Categories />
            </Guard>
          }
        />

        {/* Masters (Phase 2) */}
        <Route
          path="/g-ops/customers"
          element={
            <Guard permission="gops.customers.view_all">
              <Customers />
            </Guard>
          }
        />
        {/* Look-alike customers to merge and the sub-industry fill (2026-11-15). Above `:id`. */}
        <Route
          path="/g-ops/customers/clean-up"
          element={
            <Guard permission="gops.customers.view_all">
              <CustomerCleanup />
            </Guard>
          }
        />
        <Route
          path="/g-ops/customers/:id"
          element={
            <Guard permission="gops.customers.view_all">
              <Customer360Page />
            </Guard>
          }
        />
        <Route
          path="/g-chain/suppliers"
          element={
            <Guard permission="gchain.suppliers.view_all">
              <Suppliers />
            </Guard>
          }
        />
        <Route
          path="/g-chain/suppliers/:id"
          element={
            <Guard permission="gchain.suppliers.view_all">
              <SupplierDetail />
            </Guard>
          }
        />
        <Route
          path="/g-chain/items"
          element={
            <Guard permission="gchain.items.view_all">
              <Items />
            </Guard>
          }
        />
        <Route
          path="/g-chain/items/:id"
          element={
            <Guard permission="gchain.items.view_all">
              <Items />
            </Guard>
          }
        />
        <Route
          path="/g-chain/warehouses"
          element={
            <Guard permission="gchain.warehouses.view_all">
              <Warehouses />
            </Guard>
          }
        />
        <Route
          path="/g-hr/employees"
          element={
            <Guard permission="ghr.employees.view_all">
              <Employees />
            </Guard>
          }
        />
        <Route
          path="/g-hr/employees/:id"
          element={
            <Guard permission="ghr.employees.view_all">
              <Employees />
            </Guard>
          }
        />

        {/* Sales (Phase 3) */}
        <Route
          path="/g-ops/leads"
          element={
            <GuardAny permissions={['gops.leads.view_all', 'gops.leads.view_own']}>
              <Leads />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/leads/:id"
          element={
            <GuardAny permissions={['gops.leads.view_all', 'gops.leads.view_own']}>
              <LeadDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/sales-orders"
          element={
            <GuardAny permissions={['gops.sales_orders.view_all', 'gops.sales_orders.view_own']}>
              <SalesOrders />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/sales-orders/report"
          element={
            <GuardAny permissions={['gops.sales_orders.view_all', 'gops.sales_orders.view_own']}>
              <SalesOrderReports />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/sales-orders/:id"
          // No Guard: the API decides — its readers, whoever may decide its open
          // request, and the Back Support handling its team (the SI / DR door).
          element={<SalesOrderDetail />}
        />
        <Route
          path="/g-ops/sales-orders/:id/edit"
          element={
            <GuardAny permissions={['gops.sales_orders.view_all', 'gops.sales_orders.view_own']}>
              <SalesOrderEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/costing"
          element={
            <GuardAny permissions={['gops.costing.view_all', 'gops.costing.view_own']}>
              <Costings />
            </GuardAny>
          }
        />
        {/*
          The costing sheet, a page rather than a dialog. `/new` is a static
          segment, so React Router ranks it above `/:id`. Editing is refused by
          the API to anyone but the author or an edit_all holder, and to a
          costing that is final or with the approver; the page says which.
        */}
        <Route
          path="/g-ops/costing/new"
          element={
            <GuardAny permissions={['gops.costing.view_all', 'gops.costing.view_own']}>
              <Guard permission="gops.costing.create">
                <CostingSheet />
              </Guard>
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/costing/:id"
          element={
            <GuardAny permissions={['gops.costing.view_all', 'gops.costing.view_own']}>
              <CostingDetailPage />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/costing/:id/edit"
          element={
            <GuardAny permissions={['gops.costing.view_all', 'gops.costing.view_own']}>
              <CostingSheet key="edit" />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/quotations"
          element={
            <GuardAny permissions={['gops.quotations.view_all', 'gops.quotations.view_own']}>
              <Quotations />
            </GuardAny>
          }
        />
        {/*
          The full-page editor (SCORO's "Modify quote details"). `/new` is a
          static segment, so React Router ranks it above `/:id` — it is never
          read as a quotation id. Editing is refused by the API to anyone but
          the author or an edit_all holder; the page says so rather than guessing.
        */}
        <Route
          path="/g-ops/quotations/new"
          element={
            <GuardAny permissions={['gops.quotations.view_all', 'gops.quotations.view_own']}>
              <Guard permission="gops.quotations.create">
                <QuotationEditor />
              </Guard>
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/quotations/:id"
          element={
            <GuardAny permissions={['gops.quotations.view_all', 'gops.quotations.view_own']}>
              <QuotationDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/quotations/:id/edit"
          element={
            <GuardAny permissions={['gops.quotations.view_all', 'gops.quotations.view_own']}>
              <QuotationEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/calendar"
          element={
            <Guard permission="gops.calendar.view_all">
              <SalesCalendar />
            </Guard>
          }
        />
        <Route
          path="/g-ops/calendar/activities/:id"
          element={
            <Guard permission="gops.calendar.view_all">
              <ActivityPage />
            </Guard>
          }
        />
        <Route
          path="/g-ops/pipeline"
          element={
            <Guard permission="gops.pipeline.view_all">
              <Pipeline />
            </Guard>
          }
        />
        {/* The Forecast: open quotations by expected closing date, by period. */}
        <Route
          path="/g-ops/forecast"
          element={
            <Guard permission="gops.forecast.view_all">
              <Forecast />
            </Guard>
          }
        />
        {/* Principals and OEM brands Gruntech represents — a supplier flagged
            as a partner, viewed from Sales. */}
        <Route
          path="/g-ops/partners"
          element={
            <Guard permission="gops.partners.view_all">
              <Partners />
            </Guard>
          }
        />
        <Route
          path="/g-ops/partners/:id"
          element={
            <Guard permission="gops.partners.view_all">
              <PartnerDetail />
            </Guard>
          }
        />

        {/* Delivery (Phase 4) */}
        <Route
          path="/g-ops/projects"
          element={
            <GuardAny permissions={['gops.projects.view_all', 'gops.projects.view_own']}>
              <Projects />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/projects/:id"
          element={
            <GuardAny permissions={['gops.projects.view_all', 'gops.projects.view_own']}>
              <ProjectWorkspace />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/progress"
          element={
            <GuardAny permissions={['gops.progress_billing.view_all', 'gops.progress_billing.view_own']}>
              <ProgressReports />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/progress/:id"
          element={
            <GuardAny permissions={['gops.progress_billing.view_all', 'gops.progress_billing.view_own']}>
              <ProgressReportDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/billings/:id"
          element={
            <GuardAny permissions={['gops.progress_billing.view_all', 'gops.progress_billing.view_own']}>
              <BillingDetailPage />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/budget-requests"
          element={
            <GuardAny permissions={['gops.budget_requests.view_all', 'gops.budget_requests.view_own']}>
              <BudgetRequests />
            </GuardAny>
          }
        />
        {/* Travel requests (2026-11-10): the budget request register, travel alone. */}
        <Route
          path="/g-ops/travel-requests"
          element={
            <GuardAny permissions={['gops.travel_requests.view_all', 'gops.travel_requests.view_own']}>
              <TravelRequests />
            </GuardAny>
          }
        />
        {/* A travel request's own pages (2026-11-14): the budget request's, under Sales › Travel
            Requests — they used to open under Project Management. */}
        <Route
          path="/g-ops/travel-requests/new"
          element={
            <Guard permission="gops.budget_requests.create">
              <BudgetRequestEditor />
            </Guard>
          }
        />
        <Route
          path="/g-ops/travel-requests/:id/edit"
          element={
            <GuardAny permissions={['gops.budget_requests.edit_own', 'gops.budget_requests.edit_all']}>
              <BudgetRequestEditor />
            </GuardAny>
          }
        />
        <Route path="/g-ops/travel-requests/:id" element={<BudgetRequestDetail />} />
        <Route path="/g-fin/travel-requests/:id" element={<BudgetRequestDetail />} />
        {/* The request page (2026-10-19): New and Modify, header and breakdown in one save. Above `:id`. */}
        <Route
          path="/g-ops/budget-requests/new"
          element={
            <Guard permission="gops.budget_requests.create">
              <BudgetRequestEditor />
            </Guard>
          }
        />
        <Route
          path="/g-ops/budget-requests/:id/edit"
          element={
            <GuardAny permissions={['gops.budget_requests.edit_own', 'gops.budget_requests.edit_all']}>
              <BudgetRequestEditor />
            </GuardAny>
          }
        />
        {/* One request: the project side's page, where finance releases and the team liquidates.
            No Guard: the API decides — an approver with no right to the register reads what waits on them. */}
        <Route path="/g-ops/budget-requests/:id" element={<BudgetRequestDetail />} />
        <Route
          path="/g-ops/budget-monitoring"
          element={
            <Guard permission="gops.budget_monitoring.view_all">
              <BudgetMonitoring />
            </Guard>
          }
        />
        <Route
          path="/g-ops/plans"
          element={
            <GuardAny permissions={['gops.plans.view_all', 'gops.plans.view_own']}>
              <PlanApprovalsRegister />
            </GuardAny>
          }
        />
        {/* No Guard: an approver standing in may hold no right to the module — the API decides. */}
        <Route path="/g-ops/plans/:id" element={<PlanApprovalPage />} />

        {/* G-CHAIN (Phase 5) */}
        <Route
          path="/g-ops"
          element={
            <Guard permission="gops.dashboard.view_all">
              <OpsDashboard />
            </Guard>
          }
        />
        <Route
          path="/g-chain"
          element={
            <Guard permission="gchain.dashboard.view_all">
              <ChainDashboard />
            </Guard>
          }
        />
        <Route
          path="/g-chain/purchase-requests"
          element={
            <GuardAny permissions={['gchain.purchase_requests.view_all', 'gchain.purchase_requests.view_own']}>
              <PurchaseRequests />
            </GuardAny>
          }
        />
        {/*
            The same screen under G-OPS, because the registry lists Purchase
            Requests in both menus and means it: a project manager raises one
            against a job, procurement works it. It had no route here at all,
            so the Delivery menu entry fell through to "Not built yet" — the
            registry promised a screen the app never rendered.

            Its own path, so the menu can highlight it and the sidebar stays in
            G-OPS; and either module's permission opens it, since the two menu
            entries are the two ways into one register.
        */}
        <Route
          path="/g-ops/purchase-requests"
          element={
            <GuardAny
              permissions={[
                'gops.purchase_requests.view_all',
                'gops.purchase_requests.view_own',
                'gchain.purchase_requests.view_all',
                'gchain.purchase_requests.view_own',
              ]}
            >
              <PurchaseRequests />
            </GuardAny>
          }
        />
        {/* The detail page under both modules too, for the same reason: a
            project manager who raised a PR from the Delivery menu opens it
            from the Delivery menu, and either module's permission is enough. */}
        {/* The requisition page (2026-10-13): New and Modify, header and lines in one save. */}
        <Route
          path="/g-ops/purchase-requests/new"
          element={
            <Guard permission="gchain.purchase_requests.create">
              <PurchaseRequisitionEditor />
            </Guard>
          }
        />
        <Route
          path="/g-ops/purchase-requests/:id/edit"
          element={
            <GuardAny permissions={['gchain.purchase_requests.edit_own', 'gchain.purchase_requests.edit_all']}>
              <PurchaseRequisitionEditor />
            </GuardAny>
          }
        />
        {/* The requisition page (2026-10-13): New and Modify, header and lines in one save. */}
        <Route
          path="/g-chain/purchase-requests/new"
          element={
            <Guard permission="gchain.purchase_requests.create">
              <PurchaseRequisitionEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/purchase-requests/:id/edit"
          element={
            <GuardAny permissions={['gchain.purchase_requests.edit_own', 'gchain.purchase_requests.edit_all']}>
              <PurchaseRequisitionEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/purchase-requests/:id"
          element={
            <GuardAny
              permissions={[
                'gops.purchase_requests.view_all',
                'gops.purchase_requests.view_own',
                'gchain.purchase_requests.view_all',
                'gchain.purchase_requests.view_own',
              ]}
            >
              <PurchaseRequestDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/purchase-requests/:id"
          element={
            <GuardAny
              permissions={[
                'gops.purchase_requests.view_all',
                'gops.purchase_requests.view_own',
                'gchain.purchase_requests.view_all',
                'gchain.purchase_requests.view_own',
              ]}
            >
              <PurchaseRequestDetail />
            </GuardAny>
          }
        />
        {/* The Request for Quotation (2026-10-14): list, the form as a page, the record. */}
        <Route
          path="/g-chain/rfq"
          element={
            <GuardAny permissions={['gchain.rfq.view_all', 'gchain.rfq.view_own']}>
              <Rfqs />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/rfq/new"
          element={
            <Guard permission="gchain.rfq.create">
              <RfqEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/rfq/:id/edit"
          element={
            <GuardAny permissions={['gchain.rfq.edit_own', 'gchain.rfq.edit_all']}>
              <RfqEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/rfq/:id"
          element={
            <GuardAny permissions={['gchain.rfq.view_all', 'gchain.rfq.view_own']}>
              <RfqDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/canvass"
          element={
            <GuardAny permissions={['gchain.canvass.view_all', 'gchain.canvass.view_own']}>
              <Canvasses />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/canvass/:id"
          element={
            <GuardAny permissions={['gchain.canvass.view_all', 'gchain.canvass.view_own']}>
              <CanvassDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/purchase-orders"
          element={
            <GuardAny permissions={['gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own']}>
              <PurchaseOrders />
            </GuardAny>
          }
        />
        {/* The order page (2026-10-13): New and Modify, header and lines in one save. */}
        <Route
          path="/g-chain/purchase-orders/new"
          element={
            <Guard permission="gchain.purchase_orders.create">
              <PurchaseOrderEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/purchase-orders/:id/edit"
          element={
            <GuardAny permissions={['gchain.purchase_orders.edit_own', 'gchain.purchase_orders.edit_all']}>
              <PurchaseOrderEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/purchase-orders/:id"
          element={
            <GuardAny permissions={['gchain.purchase_orders.view_all', 'gchain.purchase_orders.view_own']}>
              <PurchaseOrderDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/incoming"
          element={
            <Guard permission="gchain.receiving.view_all">
              <Receivings />
            </Guard>
          }
        />
        <Route
          path="/g-chain/incoming/new"
          element={
            <Guard permission="gchain.receiving.create">
              <IncomingEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/incoming/:id/edit"
          element={
            <Guard permission="gchain.receiving.create">
              <IncomingEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/incoming/:id"
          // No Guard: the API decides — the register's readers, and Back
          // Support or the Purchasing Manager while it waits on them.
          element={<ReceivingDetail />}
        />
        <Route
          path="/g-chain/outgoing"
          element={
            <Guard permission="gchain.stock_issuance.view_all">
              <StockIssues />
            </Guard>
          }
        />
        <Route
          path="/g-chain/outgoing/new"
          element={
            <Guard permission="gchain.stock_issuance.create">
              <OutgoingEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/outgoing/:id/edit"
          element={
            <GuardAny permissions={['gchain.stock_issuance.create', 'gchain.stock_issuance.edit_all', 'gchain.stock_issuance.edit_own']}>
              <OutgoingEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/outgoing/:id"
          // No Guard: the API decides — the register's readers, the issuer's
          // supervisor while it waits on them, and the person it was issued
          // to (it is their receive proof).
          element={<StockIssueDetail />}
        />
        <Route
          path="/g-chain/borrow-slips"
          element={
            <GuardAny permissions={['gchain.borrow_slips.view_all', 'gchain.borrow_slips.view_own']}>
              <BorrowSlips />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/borrow-slips/new"
          element={
            <Guard permission="gchain.borrow_slips.create">
              <BorrowRequestEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/borrow-slips/:id/edit"
          element={
            <GuardAny permissions={['gchain.borrow_slips.edit_own', 'gchain.borrow_slips.edit_all']}>
              <BorrowRequestEditor />
            </GuardAny>
          }
        />
        {/* No Guard: the API decides — a Team Leader deciding the request may hold no warehouse right. */}
        <Route path="/g-chain/borrow-slips/:id" element={<BorrowSlipDetail />} />
        <Route
          path="/g-chain/pullout-slips"
          element={
            <GuardAny permissions={['gchain.pullout_slips.view_all', 'gchain.pullout_slips.view_own']}>
              <PulloutSlips />
            </GuardAny>
          }
        />
        <Route
          path="/g-chain/pullout-slips/new"
          element={
            <Guard permission="gchain.pullout_slips.create">
              <PulloutEditor />
            </Guard>
          }
        />
        <Route
          path="/g-chain/pullout-slips/:id/edit"
          element={
            <GuardAny permissions={['gchain.pullout_slips.edit_own', 'gchain.pullout_slips.edit_all']}>
              <PulloutEditor />
            </GuardAny>
          }
        />
        {/* No Guard: the API decides — the approver, or who asked for it, may hold no warehouse right. */}
        <Route path="/g-chain/pullout-slips/:id" element={<PulloutDetail />} />
        <Route
          path="/g-chain/inventory"
          element={
            <Guard permission="gchain.inventory.view_all">
              <Inventory />
            </Guard>
          }
        />
        <Route
          path="/g-chain/stock-availability"
          element={
            <Guard permission="gchain.stock_availability.view_all">
              <StockAvailability />
            </Guard>
          }
        />
        <Route
          path="/g-chain/stock-movements"
          element={
            <Guard permission="gchain.stock_movements.view_all">
              <StockMovements />
            </Guard>
          }
        />
        {/* No Guard: the approver may hold no inventory right, and the API decides. */}
        <Route path="/g-chain/inventory/adjustments/:id" element={<StockAdjustmentPage />} />
        <Route
          path="/g-chain/inventory/:itemId"
          element={
            <Guard permission="gchain.inventory.view_all">
              <StockCard />
            </Guard>
          }
        />
        <Route
          path="/g-chain/reports"
          element={
            <Guard permission="gchain.reports.view_all">
              <ChainReports />
            </Guard>
          }
        />
        <Route
          path="/g-chain/settings"
          element={
            <Guard permission="gchain.settings.view_all">
              <ProcurementSettings />
            </Guard>
          }
        />

        {/* G-HR (Phase 6) */}
        {/* The clock is deliberately ungated: "any one who access the web
            application can clock in clock out". */}
        <Route path="/g-hr/clock" element={<Clock />} />
        <Route
          path="/g-hr/personnel"
          element={
            <Guard permission="ghr.personnel_overview.view_own">
              <PersonnelOverview />
            </Guard>
          }
        />
        <Route
          path="/g-hr/my-records"
          element={
            <Guard permission="ghr.my_records.view_own">
              <MyRecords />
            </Guard>
          }
        />
        <Route
          path="/g-hr/memos"
          element={
            <GuardAny permissions={['ghr.memos.view_all', 'ghr.memos.view_team', 'ghr.memos.view_own']}>
              <Memos />
            </GuardAny>
          }
        />
        {/* No Guard: a memo addressed to someone opens for them with no right — the API decides. */}
        <Route path="/g-hr/memos/:id" element={<MemoPage />} />
        <Route
          path="/g-hr/assets"
          element={
            <GuardAny permissions={['ghr.assets.view_all', 'ghr.assets.view_team', 'ghr.assets.view_own']}>
              <Assets />
            </GuardAny>
          }
        />
        {/* Issuance slips (2026-11-13): no Guard on the slip — its holder reads it; the API decides. */}
        <Route
          path="/g-hr/assets/slips"
          element={
            <GuardAny permissions={['ghr.assets.view_all', 'ghr.assets.view_team', 'ghr.assets.view_own']}>
              <AssetSlips />
            </GuardAny>
          }
        />
        <Route path="/g-hr/assets/slips/:id" element={<AssetSlipPage />} />
        <Route
          path="/g-hr/assets/:id"
          element={
            <GuardAny permissions={['ghr.assets.view_all', 'ghr.assets.view_team', 'ghr.assets.view_own']}>
              <AssetPage />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/hiring/mpr"
          element={
            <GuardAny permissions={['ghr.manpower_requests.view_all', 'ghr.manpower_requests.view_team', 'ghr.manpower_requests.view_own']}>
              <ManpowerRequests />
            </GuardAny>
          }
        />
        {/* No Guard: an approver with no right to the register reads the request while it waits on them — the API decides. */}
        <Route path="/g-hr/hiring/mpr/:id" element={<ManpowerRequestPage />} />
        <Route
          path="/g-hr/hiring/candidates"
          element={
            <GuardAny permissions={['ghr.candidates.view_all', 'ghr.candidates.view_team', 'ghr.candidates.view_own']}>
              <Candidates />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/hiring/candidates/:id"
          element={
            <GuardAny permissions={['ghr.candidates.view_all', 'ghr.candidates.view_team', 'ghr.candidates.view_own']}>
              <CandidatePage />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/hiring/exams"
          element={
            <GuardAny permissions={['ghr.entrance_exams.view_all', 'ghr.entrance_exams.view_team', 'ghr.entrance_exams.view_own', 'ghr.candidates.view_all']}>
              <EntranceExams />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/evaluation-runs"
          element={
            <Guard permission="ghr.evaluation_runs.view_all">
              <EvaluationRuns />
            </Guard>
          }
        />
        {/* No Guard on these three: an evaluator answers their own, a person reads their own released result — the API decides. */}
        <Route path="/g-hr/evaluation-runs/answer/:id" element={<EvaluationAnswerPage />} />
        <Route path="/g-hr/evaluation-runs/result/:id" element={<EvaluationResultPage />} />
        <Route
          path="/g-hr/evaluation-runs/:id"
          element={
            <Guard permission="ghr.evaluation_runs.view_all">
              <EvaluationRunPage />
            </Guard>
          }
        />
        <Route
          path="/g-hr/hiring/exams/:id"
          element={
            <GuardAny permissions={['ghr.entrance_exams.view_all', 'ghr.entrance_exams.view_team', 'ghr.entrance_exams.view_own', 'ghr.candidates.view_all']}>
              <ExamQuestionsPage />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/hiring/contracts"
          element={
            <GuardAny permissions={['ghr.employment_contracts.view_all', 'ghr.employment_contracts.view_team', 'ghr.employment_contracts.view_own']}>
              <Contracts />
            </GuardAny>
          }
        />
        {/* No Guard: the contract's approvers read it while it waits on them — the API decides. */}
        <Route path="/g-hr/hiring/contracts/:id" element={<ContractPage />} />
        <Route
          path="/g-hr"
          element={
            <Guard permission="ghr.dashboard.view_all">
              <HrDashboard />
            </Guard>
          }
        />
        <Route
          path="/g-hr/attendance"
          element={
            <GuardAny permissions={['ghr.attendance.view_all', 'ghr.dashboard.view_all']}>
              <AttendanceRegister />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/leave"
          element={
            <GuardAny permissions={['ghr.leave.view_all', 'ghr.leave.view_own']}>
              <Leave />
            </GuardAny>
          }
        />
        {/* A leave request has a URL of its own, so an approval notification
            lands on the request rather than on the register. No Guard: the
            API lets in the owner, their superior and whoever decides it. */}
        <Route
          path="/g-hr/leave/:id"
          element={<Leave />}
        />
        <Route
          path="/g-hr/attendance-corrections"
          element={
            <GuardAny permissions={['ghr.attendance_corrections.view_all', 'ghr.attendance_corrections.view_own']}>
              <AttendanceCorrections />
            </GuardAny>
          }
        />
        {/* No Guard: the API lets in the person, their superior, an approver and HR. */}
        <Route path="/g-hr/attendance-corrections/:id" element={<AttendanceCorrections />} />
        <Route
          path="/g-hr/overtime"
          element={
            <GuardAny permissions={['ghr.overtime.view_all', 'ghr.overtime.view_own']}>
              <Overtime />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/overtime/:id"
          element={<OvertimeDetail />}
        />
        <Route
          path="/g-hr/reports"
          element={
            <Guard permission="ghr.reports.view_all">
              <HrReports />
            </Guard>
          }
        />
        <Route
          path="/g-hr/payroll/runs"
          element={
            <Guard permission="ghr.payroll_runs.view_all">
              <PayrollRuns />
            </Guard>
          }
        />
        <Route
          path="/g-hr/payroll/runs/:id"
          // No Guard: whoever its approval waits on opens it too — the API decides.
          element={<PayrollRunPage />}
        />
        <Route
          path="/g-hr/payroll/runs/:id/payslips/:payslipId"
          element={<PayslipPage />}
        />
        <Route
          path="/g-hr/my-records/payslips/:payslipId"
          // No Guard: only ever the caller's own.
          element={<MyPayslipPage />}
        />
        <Route
          path="/g-hr/payroll/settings"
          element={
            <Guard permission="ghr.payroll_settings.view_all">
              <PayrollSettings />
            </Guard>
          }
        />
        <Route
          path="/g-hr/settings"
          element={
            <Guard permission="ghr.settings.view_all">
              <HrSettingsPage />
            </Guard>
          }
        />
        {/* Hire-to-separate: the plantilla, evaluations, clearances and
            meetings. All before the /g-hr/* catch-all below. */}
        <Route
          path="/g-hr/plantilla"
          element={
            <Guard permission="ghr.plantilla.view_all">
              <Plantilla />
            </Guard>
          }
        />
        <Route
          path="/g-hr/org-chart"
          element={
            <Guard permission="ghr.org_chart.view_all">
              <OrgChartPage />
            </Guard>
          }
        />
        <Route
          path="/g-hr/hierarchy-chart"
          element={
            <Guard permission="ghr.hierarchy_chart.view_all">
              <HierarchyChartPage />
            </Guard>
          }
        />
        <Route
          path="/g-hr/people-flow"
          element={
            <GuardAny permissions={['ghr.people_flow.view_all', 'ghr.people_flow.view_own']}>
              <PeopleFlow />
            </GuardAny>
          }
        />
        {/* No Guard of its own: the API decides — HR, the person, or their supervisor (a 404 otherwise). */}
        <Route path="/g-hr/people-flow/:employeeId" element={<PeopleFlowPage />} />
        <Route
          path="/g-hr/clearances"
          element={
            <GuardAny permissions={['ghr.clearances.view_all', 'ghr.clearances.view_own']}>
              <Clearances />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/clearances/:id"
          element={
            <GuardAny permissions={['ghr.clearances.view_all', 'ghr.clearances.view_own']}>
              <ClearanceDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/meetings"
          element={
            <GuardAny permissions={['ghr.meetings.view_all', 'ghr.meetings.view_own']}>
              <Meetings />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/meetings/:id"
          element={
            <GuardAny permissions={['ghr.meetings.view_all', 'ghr.meetings.view_own']}>
              <MeetingDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/evaluations"
          element={
            <GuardAny permissions={['ghr.evaluations.view_all', 'ghr.evaluations.view_own']}>
              <Evaluations />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/evaluations/:id"
          element={
            <GuardAny permissions={['ghr.evaluations.view_all', 'ghr.evaluations.view_own']}>
              <EvaluationDetail />
            </GuardAny>
          }
        />
        {/* Gruntech Academy */}
        {/* The course list is the CATALOGUE for anyone who sees the training calendar (2026-10-20). */}
        <Route
          path="/g-hr/academy/courses"
          element={
            <GuardAny permissions={['ghr.courses.view_all', 'ghr.training_calendar.view_all', 'ghr.training_sessions.view_all', 'ghr.training_sessions.view_own']}>
              <Courses />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/academy/courses/:id"
          element={
            <GuardAny permissions={['ghr.courses.view_all', 'ghr.training_calendar.view_all', 'ghr.training_sessions.view_all', 'ghr.training_sessions.view_own']}>
              <CoursePage />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/academy/calendar"
          element={
            <Guard permission="ghr.training_calendar.view_all">
              <TrainingCalendar />
            </Guard>
          }
        />
        <Route
          path="/g-hr/academy/sessions"
          element={
            <GuardAny permissions={['ghr.training_sessions.view_all', 'ghr.training_sessions.view_own']}>
              <Sessions />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/academy/sessions/:id"
          element={
            <GuardAny permissions={['ghr.training_sessions.view_all', 'ghr.training_sessions.view_own']}>
              <SessionDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/academy/passport"
          element={
            <GuardAny permissions={['ghr.passport.view_own', 'ghr.passports.view_all']}>
              <Passport />
            </GuardAny>
          }
        />
        <Route
          path="/g-hr/academy/passports"
          element={
            <Guard permission="ghr.passports.view_all">
              <Passports />
            </Guard>
          }
        />
        <Route
          path="/g-hr/academy/passports/:employeeId"
          element={
            <GuardAny permissions={['ghr.passports.view_all', 'ghr.passport.view_own']}>
              <Passport />
            </GuardAny>
          }
        />

        {/* G-FIN (Phase 7) */}
        <Route
          path="/g-fin"
          element={
            <Guard permission="gfin.dashboard.view_all">
              <FinanceDashboard />
            </Guard>
          }
        />
        {/* Invoice requests (2026-10-15): the register for those who read it;
            the record page has no Guard — Back Support may hold no other right,
            and the API decides. */}
        <Route
          path="/g-fin/invoice-requests"
          element={
            <GuardAny permissions={['gfin.invoice_requests.view_all', 'gfin.invoice_requests.view_own']}>
              <InvoiceRequests />
            </GuardAny>
          }
        />
        <Route path="/g-fin/invoice-requests/:id" element={<InvoiceRequestPage />} />
        <Route
          path="/g-fin/ar"
          element={
            <Guard permission="gfin.ar.view_all">
              <Receivables />
            </Guard>
          }
        />
        <Route
          path="/g-fin/ar/statements"
          element={
            <Guard permission="gfin.ar.view_all">
              <Statements />
            </Guard>
          }
        />
        <Route
          path="/g-fin/ar/statements/new"
          element={
            <Guard permission="gfin.ar.create">
              <StatementNew />
            </Guard>
          }
        />
        {/* No Guard: the salesperson signs it with no Accounts Receivable right, and the API decides. */}
        <Route path="/g-fin/ar/statements/:id" element={<StatementPage />} />
        <Route
          path="/g-fin/ar/:id"
          element={
            <Guard permission="gfin.ar.view_all">
              <InvoiceDetail />
            </Guard>
          }
        />
        <Route
          path="/g-fin/ap"
          element={
            <Guard permission="gfin.ap.view_all">
              <Payables />
            </Guard>
          }
        />
        <Route
          path="/g-fin/ap/:id"
          // No Guard: the API decides — an approver with no A/P right
          // reads the bill while it waits on them (GT-HT-2026-0030).
          element={<BillDetail />}
        />
        <Route
          path="/g-fin/expenses"
          element={
            <GuardAny permissions={['gfin.expenses.view_all', 'gfin.expenses.view_own']}>
              <Expenses />
            </GuardAny>
          }
        />
        {/* The claim page (2026-10-19): a reimbursement, or a liquidation (?advance= / ?budgetRequest=), and Modify. Above `:id`. */}
        <Route
          path="/g-fin/expenses/new"
          element={
            <Guard permission="gfin.expenses.create">
              <ClaimEditor />
            </Guard>
          }
        />
        <Route
          path="/g-fin/expenses/:id/edit"
          element={
            <GuardAny permissions={['gfin.expenses.edit_own', 'gfin.expenses.edit_all']}>
              <ClaimEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-fin/expenses/:id"
          // No Guard: the API decides — an approver with no right to the
          // register opens the claim and its receipts while it waits on them.
          element={<ExpenseClaimDetail />}
        />
        {/* Money issued before it is spent; liquidated through an expense claim. */}
        <Route
          path="/g-fin/cash-advances"
          element={
            <GuardAny permissions={['gfin.cash_advances.view_all', 'gfin.cash_advances.view_own']}>
              <CashAdvances />
            </GuardAny>
          }
        />
        {/* The advance page (2026-10-19): New and Modify, header and breakdown in one save. Above `:id`. */}
        <Route
          path="/g-fin/cash-advances/new"
          element={
            <Guard permission="gfin.cash_advances.create">
              <CashAdvanceEditor />
            </Guard>
          }
        />
        <Route
          path="/g-fin/cash-advances/:id/edit"
          element={
            <GuardAny permissions={['gfin.cash_advances.edit_own', 'gfin.cash_advances.edit_all']}>
              <CashAdvanceEditor />
            </GuardAny>
          }
        />
        <Route
          path="/g-fin/cash-advances/:id"
          element={<CashAdvanceDetail />}
        />
        {/* A sales order's commission, raised once fully collected (2026-10-16). */}
        <Route
          path="/g-fin/commissions"
          element={
            <GuardAny permissions={['gfin.commissions.view_all', 'gfin.commissions.view_own']}>
              <Commissions />
            </GuardAny>
          }
        />
        <Route
          path="/g-fin/commissions/new"
          element={
            <Guard permission="gfin.commissions.create">
              <CommissionEditor />
            </Guard>
          }
        />
        <Route
          path="/g-fin/commissions/:id/edit"
          element={
            <GuardAny permissions={['gfin.commissions.edit_own', 'gfin.commissions.edit_all']}>
              <CommissionEditor />
            </GuardAny>
          }
        />
        <Route path="/g-fin/commissions/:id" element={<CommissionPage />} />
        {/* Project cash: finance's window on every project's budget requests. */}
        <Route
          path="/g-fin/budget-requests"
          element={
            <Guard permission="gfin.budget_requests.view_all">
              <FinanceBudgetRequests />
            </Guard>
          }
        />
        <Route
          path="/g-fin/travel-requests"
          element={
            <Guard permission="gfin.travel_requests.view_all">
              <FinanceTravelRequests />
            </Guard>
          }
        />
        <Route
          path="/g-fin/budget-liquidations"
          element={
            <Guard permission="gfin.budget_liquidations.view_all">
              <FinanceLiquidations />
            </Guard>
          }
        />
        <Route
          path="/g-fin/payments"
          element={
            <Guard permission="gfin.payments.view_all">
              <Payments />
            </Guard>
          }
        />
        {/* Money out and money paid back by people — never a collection (2026-10-20). */}
        <Route
          path="/g-fin/payments-out"
          element={
            <Guard permission="gfin.payments_out.view_all">
              <Payments register="other" />
            </Guard>
          }
        />
        {/* One payment. Whoever may read receivables or payables opens it, as the
            API allows — a collection is linked from the invoice it settled. */}
        <Route
          path="/g-fin/payments/:id"
          element={
            <GuardAny permissions={['gfin.payments.view_all', 'gfin.ar.view_all', 'gfin.ap.view_all', 'gfin.payments_out.view_all']}>
              <PaymentDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-fin/cash-flow"
          element={
            <Guard permission="gfin.cashflow.view_all">
              <CashFlow />
            </Guard>
          }
        />
        <Route
          path="/g-fin/budget-vs-actual"
          element={
            <Guard permission="gfin.budget_vs_actual.view_all">
              <BudgetVsActual />
            </Guard>
          }
        />
        {/* The office's own budget, apart from any project's (2026-10-20). */}
        <Route
          path="/g-fin/operations-budget"
          element={
            <GuardAny permissions={['gfin.operations_budget.view_all', 'gfin.operations_budget.view_own']}>
              <OfficeBudgets />
            </GuardAny>
          }
        />
        <Route
          path="/g-fin/reports"
          element={
            <GuardAny permissions={['gfin.reports.view_all', 'gfin.ar.view_all', 'gfin.ap.view_all']}>
              <FinanceReports />
            </GuardAny>
          }
        />
        <Route
          path="/g-fin/settings"
          element={
            <Guard permission="gfin.settings.view_all">
              <FinanceSettings />
            </Guard>
          }
        />

        {/* Aftermarket (Phase 8) */}
        <Route
          path="/g-ops/aftermarket"
          element={
            <Guard permission="gops.aftermarket.view_all">
              <AftermarketDashboard />
            </Guard>
          }
        />
        <Route
          path="/g-ops/installed-base"
          element={
            <Guard permission="gops.installed_base.view_all">
              <InstalledBase />
            </Guard>
          }
        />
        <Route
          path="/g-ops/installed-base/:id"
          element={
            <Guard permission="gops.installed_base.view_all">
              <AssetDetailPage />
            </Guard>
          }
        />
        <Route
          path="/g-ops/service-contracts"
          element={
            <GuardAny permissions={['gops.service_contracts.view_all', 'gops.service_contracts.view_own']}>
              <ServiceContracts />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/service-contracts/:id"
          element={
            <GuardAny permissions={['gops.service_contracts.view_all', 'gops.service_contracts.view_own']}>
              <ContractDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/visits"
          element={
            <Guard permission="gops.visits.view_all">
              <ServiceSchedule />
            </Guard>
          }
        />
        {/* A job order is the authorisation for one visit — one order, one
            visit, one report. */}
        <Route
          path="/g-ops/job-orders"
          element={
            <GuardAny permissions={['gops.job_orders.view_all', 'gops.job_orders.view_own']}>
              <JobOrders />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/job-orders/:id"
          element={
            <GuardAny permissions={['gops.job_orders.view_all', 'gops.job_orders.view_own']}>
              <JobOrderDetail />
            </GuardAny>
          }
        />
        {/* Service JOs (2026-10-20): the service call on a registered machine
            under Aftermarket — approval books the visit. The record page has no
            Guard: the API lets in the approvers, who may hold no right. */}
        <Route
          path="/g-ops/service-job-orders"
          element={
            <GuardAny permissions={['gops.service_job_orders.view_all', 'gops.service_job_orders.view_own']}>
              <ServiceJobOrders />
            </GuardAny>
          }
        />
        <Route path="/g-ops/service-job-orders/:id" element={<ServiceJobOrderDetail />} />
        {/* Marketing (2026-10-27): exhibition visitors — the scanner, the bar
            graphs and the list on one page, a visitor's page of their own. */}
        <Route
          path="/g-ops/marketing"
          element={
            <GuardAny permissions={['gops.marketing.view_all', 'gops.marketing.view_own']}>
              <Marketing />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/marketing/visitors/:id"
          element={
            <GuardAny permissions={['gops.marketing.view_all', 'gops.marketing.view_own']}>
              <VisitorPage />
            </GuardAny>
          }
        />
        {/* Service Documents (2026-10-20): manuals, drawings, test reports
            filed against a machine or a model. */}
        <Route
          path="/g-ops/service-documents"
          element={
            <GuardAny permissions={['gops.service_documents.view_all', 'gops.service_documents.view_own']}>
              <ServiceDocuments />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/service-documents/:id"
          element={
            <GuardAny permissions={['gops.service_documents.view_all', 'gops.service_documents.view_own']}>
              <ServiceDocumentDetail />
            </GuardAny>
          }
        />
        {/* CAD job orders (2026-10-09): the design team's queue — requests,
            revisions, a comment thread. */}
        <Route
          path="/g-ops/cad-job-orders"
          element={
            <GuardAny permissions={['gops.cad_job_orders.view_all', 'gops.cad_job_orders.view_own']}>
              <CadJobOrders />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/cad-job-orders/:id"
          element={
            <GuardAny permissions={['gops.cad_job_orders.view_all', 'gops.cad_job_orders.view_own']}>
              <CadJobOrderDetail />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/renewals"
          element={
            <Guard permission="gops.renewals.view_all">
              <Renewals />
            </Guard>
          }
        />
        <Route
          path="/g-ops/report-templates"
          element={
            <Guard permission="gops.report_templates.view_all">
              <ReportTemplates />
            </Guard>
          }
        />
        <Route
          path="/g-ops/service-costing"
          element={
            <GuardAny permissions={['gops.service_costing.view_all', 'gops.service_costing.view_own']}>
              <ServiceCosting />
            </GuardAny>
          }
        />
        {/* The three report menus are one screen with a preset filter — the
            fields that differ between them live in the template, not in code. */}
        <Route
          path="/g-ops/service-reports"
          element={
            <GuardAny
              permissions={[
                'gops.pm_reports.view_all',
                'gops.pm_reports.view_own',
                'gops.commissioning_reports.view_all',
                'gops.commissioning_reports.view_own',
                'gops.inspection_reports.view_all',
                'gops.inspection_reports.view_own',
              ]}
            >
              <ServiceReports />
            </GuardAny>
          }
        />
        <Route
          path="/g-ops/service-reports/:id"
          element={
            <GuardAny
              permissions={[
                'gops.pm_reports.view_all',
                'gops.pm_reports.view_own',
                'gops.commissioning_reports.view_all',
                'gops.commissioning_reports.view_own',
                'gops.inspection_reports.view_all',
                'gops.inspection_reports.view_own',
              ]}
            >
              <ServiceReportDetail />
            </GuardAny>
          }
        />
        {/*
            The three report menus render HERE, at their own declared paths,
            rather than redirecting to /g-ops/service-reports with a ?kind= that
            nothing read. Same screen, presetting its own kind — and a URL the
            permission registry actually declares, so the menu can highlight it.
        */}
        {['/g-ops/commissioning', '/g-ops/pm', '/g-ops/inspections'].map((path) => (
          <Route
            key={path}
            path={path}
            element={
              <GuardAny
                permissions={[
                  'gops.pm_reports.view_all',
                  'gops.pm_reports.view_own',
                  'gops.commissioning_reports.view_all',
                  'gops.commissioning_reports.view_own',
                  'gops.inspection_reports.view_all',
                  'gops.inspection_reports.view_own',
                ]}
              >
                <ServiceReports />
              </GuardAny>
            }
          />
        ))}

        {/* Insights (Phase 9) — read-only reporting across every division */}
        <Route
          path="/insights"
          element={
            <Guard permission="insights.dashboard.view_all">
              <CompanyOverview />
            </Guard>
          }
        />
        <Route
          path="/insights/profitability"
          element={
            <Guard permission="insights.profitability.view_all">
              <Profitability />
            </Guard>
          }
        />
        <Route
          path="/insights/pipeline"
          element={
            <Guard permission="insights.pipeline.view_all">
              <SalesAnalytics />
            </Guard>
          }
        />
        <Route
          path="/insights/cash-forecast"
          element={
            <Guard permission="insights.cash.view_all">
              <CashForecast />
            </Guard>
          }
        />
        <Route
          path="/insights/inventory"
          element={
            <Guard permission="insights.inventory.view_all">
              <InventoryAnalytics />
            </Guard>
          }
        />
        <Route
          path="/insights/performance"
          element={
            <Guard permission="insights.performance.view_all">
              <PerformanceReport />
            </Guard>
          }
        />

        {/* Document Templates is the service report template editor — the
            registry lists it under Admin as well as Aftermarket, and it used to
            fall through to the catch-all from here. */}
        <Route
          path="/admin/templates"
          element={
            <Guard permission="admin.templates.view_all">
              <ReportTemplates />
            </Guard>
          }
        />
        {/* An address inside a module that no screen answers to. Every
            registry screen has a route (rule 9a) and the module roots are
            declared above, so what lands here is a stale or mistyped link —
            said plainly, with a way back, rather than sent to the launcher. */}
        <Route path="/g-ops/*" element={<NotFound />} />
        <Route path="/g-hr/*" element={<NotFound />} />
        <Route path="/g-fin/*" element={<NotFound />} />
        <Route path="/g-chain/*" element={<NotFound />} />
        <Route path="/admin/*" element={<NotFound />} />

        {/* The warehouse's old addresses (Receiving and Stock Issuance, renamed
            Incoming and Outgoing on 2026-10-14) still land, query and all. */}
        <Route path="/g-chain/receiving" element={<MovedTo base="/g-chain/incoming" />} />
        <Route path="/g-chain/receiving/:id" element={<MovedTo base="/g-chain/incoming" />} />
        <Route path="/g-chain/stock-issuance" element={<MovedTo base="/g-chain/outgoing" />} />
        <Route path="/g-chain/stock-issuance/:id" element={<MovedTo base="/g-chain/outgoing" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

/**
 * Where a path inside a module matches no screen. Nothing is "coming": every
 * screen the registry declares is built and routed, so this is a link that
 * went stale or an address mistyped. It says which, and offers the module's
 * own first screen (the Shell draws the Back row above it as on any page).
 */
function NotFound() {
  const { me } = useAuth();
  const { pathname } = useLocation();
  const module = me?.menu.find((m) =>
    m.submodules.some((s) => pathname === s.path || pathname.startsWith(`${s.path}/`)),
  );
  const first = module?.submodules.find((s) => !s.hidden) ?? module?.submodules[0];
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>No screen at this address</h1>
          <p>
            Nothing in G-CORE answers to <span className="mono">{pathname}</span> — the link may be out of date, or
            the address mistyped.
          </p>
        </div>
      </div>
      <div className="card muted">
        {module && first ? (
          <>
            Open{' '}
            <Link to={first.path}>
              {module.label} › {first.label}
            </Link>
            , or go <Link to="/">back to the launcher</Link>.
          </>
        ) : (
          <>
            Go <Link to="/">back to the launcher</Link>.
          </>
        )}
      </div>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <Routed />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

/** A renamed screen's old address: the same record and query at the new path. */
function MovedTo({ base }: { base: string }) {
  const { id } = useParams();
  const { search } = useLocation();
  return <Navigate to={`${base}${id ? `/${id}` : ''}${search}`} replace />;
}
