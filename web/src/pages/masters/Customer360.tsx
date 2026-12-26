import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, openPdf, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ActivityLog } from '../../components/ActivityLog';
import { Stat } from '../../components/charts';
import { useConfirm } from '../../components/Confirm';
import { RecordHeader } from '../../components/RecordHeader';
import {
  Checkbox,
  Empty,
  ErrorBox,
  Field,
  Loading,
  Modal,
  ModalFoot,
  StatusBadge,
  formatDate,
  formatDateTime,
  formatMoney,
  formatWholeMoney,
  humanise,
  useToast,
} from '../../components/ui';
import { CustomerForm, SubIndustryLabel, TeamLabel, type CustomerRow } from './Customers';
import { SearchSelect } from '../../components/SearchSelect';

/**
 * Customer 360 (model §3).
 *
 * One record workspace instead of menu-hopping: the customer, their people,
 * their sites, and everything the business has done with them — leads,
 * quotations, projects, job orders, service cover, installed equipment,
 * service reports, invoices and payments — each reachable without leaving the
 * page, and each a link to the record itself.
 *
 * Every collection arrives from the server behind the permission of the
 * screen it comes from. A collection the caller cannot see comes back empty,
 * which reads the same as having none: this page is a window onto those
 * modules, never a way around them.
 */

interface Contact {
  id: string;
  name: string;
  position: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  isPrimary: boolean;
  notes: string | null;
}

interface Site {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  region: string | null;
  contactId: string | null;
  contact: { id: string; name: string } | null;
  notes: string | null;
  isActive: boolean;
}

interface QuotationLine {
  id: string;
  number: string;
  subject: string;
  outcome: string;
  createdAt: string;
  revisionNo: number | null;
  revisionStatus: string | null;
  total: number | null;
  /** The quotation's own currency — its value is in it. */
  currency?: string;
}

interface ProjectLine {
  id: string;
  number: string;
  name: string;
  status: string;
  type: string;
  contractValue: number;
}

interface InvoiceLine {
  id: string;
  number: string;
  status: string;
  invoiceDate: string;
  dueDate: string;
  invoiceTotal: number;
  netCollectible: number;
  amountCollected: number;
  outstanding: number;
}

interface ContractLine {
  id: string;
  number: string;
  status: string;
  startsAt: string;
  endsAt: string;
  frequencyMonths: number;
  job: { id: string; number: string; name: string };
}

interface LeadLine {
  id: string;
  number: string;
  status: string;
  description: string | null;
  estimatedValue: number | null;
  expectedClosing: string | null;
  nextActionDate: string | null;
  createdAt: string;
  assignedTo: { id: string; name: string } | null;
}

interface AssetLine {
  id: string;
  code: string;
  name: string;
  status: string;
  manufacturer: string | null;
  model: string | null;
  serialNo: string | null;
  warrantyEndsAt: string | null;
  site: { id: string; name: string } | null;
}

interface ReportLine {
  id: string;
  number: string;
  kind: string;
  status: string;
  performedAt: string | null;
  billable: boolean;
  underWarranty: boolean;
  asset: { id: string; name: string } | null;
  performedBy: { id: string; name: string } | null;
}

interface PaymentLine {
  id: string;
  number: string;
  kind: string;
  method: string;
  paymentDate: string;
  amount: number;
  reference: string | null;
  clearedAt: string | null;
}

interface JobOrderLine {
  id: string;
  number: string;
  status: string;
  kind: string;
  title: string;
  projectName: string | null;
  urgent: boolean;
  chargeBasis: string;
  requestedFor: string;
  targetFinish: string | null;
  amount: number | null;
  assignedTo: { id: string; name: string } | null;
  projectManager: { id: string; name: string } | null;
}

interface Customer360 extends CustomerRow {
  createdAt: string;
  updatedAt: string;
  contacts: Contact[];
  sites: Site[];
  quotations: QuotationLine[];
  projects: ProjectLine[];
  invoices: InvoiceLine[];
  serviceContracts: ContractLine[];
  // Optional so a response from before these collections existed still renders.
  leads?: LeadLine[];
  installedAssets?: AssetLine[];
  serviceReports?: ReportLine[];
  payments?: PaymentLine[];
  jobOrders?: JobOrderLine[];
  /** Its sales orders, and the money at a glance — each only where the reader may open the list (2026-11-15). */
  salesOrders?: { id: string; number: string; status: string; orderDate: string; poNumber: string | null; total: number; currency: string; owner: { id: string; name: string }; team: string | null }[];
  figures?: {
    quoted: { count: number; value: number } | null;
    won: { count: number; value: number } | null;
    open: { count: number; value: number } | null;
    booked: { count: number; value: number } | null;
    invoiced: { count: number; value: number } | null;
    outstanding: number | null;
  };
}

interface HistoryRow {
  id: string;
  action: string;
  summary: string | null;
  actorName: string | null;
  at: string;
}

/** Audit verbs are not statuses — every one of them is neutral. */
const ACTION_TONES = { CREATED: '', UPDATED: '', DELETED: '', EXPORTED: '', APPROVED: '', REJECTED: '' } as const;

const REPORT_KIND: Record<string, string> = {
  COMMISSIONING: 'Commissioning',
  PREVENTIVE_MAINTENANCE: 'Preventive maintenance',
  INSPECTION: 'Inspection',
  CORRECTIVE: 'Corrective',
};

export function Customer360Page() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { can, me } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [merging, setMerging] = useState(false);
  // Another record opened in this same page (a bell, Ctrl+K) withdraws a question about the last one.
  const closeConfirm = confirm.close;
  useEffect(() => closeConfirm(), [id, closeConfirm]);

  const [customer, setCustomer] = useState<Customer360 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState(false);
  const [contactModal, setContactModal] = useState<Contact | 'new' | null>(null);
  const [siteModal, setSiteModal] = useState<Site | 'new' | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      setCustomer(await api.get<Customer360>(`/customers/${id}`));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!id) return;
    api
      .get<HistoryRow[]>(`/audit/customer/${id}`)
      .then(setHistory)
      .catch(() => setHistory([]));
  }, [id]);

  // Edit All, or Edit Own on a customer the viewer added — the API says which (2026-10-18).
  const mayEdit = customer?.canEdit ?? can('gops.customers.edit_all');

  if (loading) return <Loading />;
  if (!customer) return <ErrorBox error={error ?? new Error('Customer not found')} />;

  /** Asked through the confirm bar, which shows a refusal and stays open — so this throws. */
  async function remove() {
    if (!customer) return;
    await api.del(`/customers/${customer.id}`);
    toast('ok', `${customer.name} deleted`);
    navigate('/g-ops/customers');
  }

  const leads = customer.leads ?? [];
  const installedAssets = customer.installedAssets ?? [];
  const serviceReports = customer.serviceReports ?? [];
  const payments = customer.payments ?? [];
  const jobOrders = customer.jobOrders ?? [];
  const forCustomer = `new=1&customerId=${encodeURIComponent(customer.id)}`;
  const legalName = customer.legalName && customer.legalName !== customer.name ? customer.legalName : null;

  return (
    <div>
      <RecordHeader
        type="Customer"
        code={customer.code}
        title={customer.name}
        status={customer.isActive ? 'ACTIVE' : 'INACTIVE'}
        statusExtra={{ INACTIVE: 'danger' }}
        meta={
          <>
            Sub-industry <SubIndustryLabel subIndustry={customer.subIndustry} /> · Team{' '}
            <TeamLabel industry={customer.industry} />
            {legalName && <> · {legalName}</>}
          </>
        }
        more={[
          // Handoffs: start the next document already pointed at this customer.
          can('gops.leads.create') && { label: 'New lead for this customer', to: `/g-ops/leads?${forCustomer}` },
          can('gops.quotations.create') && {
            label: 'New quotation for this customer',
            to: `/g-ops/quotations/new?customerId=${encodeURIComponent(customer.id)}`,
          },
          can('gops.costing.create') && {
            label: 'New costing for this customer',
            to: `/g-ops/costing/new?customerId=${encodeURIComponent(customer.id)}`,
          },
          can('gops.job_orders.create') && { label: 'Request a job order', to: `/g-ops/job-orders?${forCustomer}` },
          // Open invoices as of today, with the last ninety days' collections (2026-10-20).
          can('gfin.ar.view_all') && {
            label: 'Print statement of account (unsigned)',
            hint: 'Open invoices as of today and the last 90 days’ collections',
            onSelect: () => openPdf(`/api/invoices/statement/${customer.id}/pdf`, (e) => setError(e)),
          },
          can('gfin.ar.create') && {
            label: 'New statement for signature',
            hint: 'Signed by the salesperson, Princess and the Finance Manager',
            to: `/g-fin/ar/statements/new${qs({ customerId: customer.id, customer: customer.name })}`,
          },
          // A customer filed twice (2026-11-14): everything it holds moves onto the one kept.
          me?.user.isSuperAdmin && {
            label: 'Merge into another customer…',
            hint: 'For a customer filed twice — its documents move to the one you keep',
            onSelect: () => setMerging(true),
          },
          mayEdit &&
            can('gops.customers.delete') && {
              label: 'Delete',
              danger: true,
              confirm: {
                title: `Delete ${customer.name}?`,
                body: 'It cannot be undone. To keep a customer with work on file out of new work, mark it inactive under Modify instead.',
                confirmLabel: 'Delete',
                onConfirm: remove,
              },
            },
        ]}
        modify={mayEdit ? () => setEditing(true) : undefined}
        confirm={confirm}
      />

      <ErrorBox error={error} />

      {merging && (
        <MergePanel
          customer={customer}
          onCancel={() => setMerging(false)}
          onMerged={(targetId, said) => {
            setMerging(false);
            toast('ok', said);
            navigate(`/g-ops/customers/${targetId}`);
          }}
        />
      )}

      {customer.figures && Object.values(customer.figures).some((v) => v !== null) && (
        <div className="kpi-grid list-summary">
          {customer.figures.quoted && <Stat label="Quoted" value={formatWholeMoney(customer.figures.quoted.value)} figure sub={`${customer.figures.quoted.count} quotation${customer.figures.quoted.count === 1 ? '' : 's'}`} />}
          {customer.figures.open && <Stat label="Still open" value={formatWholeMoney(customer.figures.open.value)} figure sub={`${customer.figures.open.count} in play`} />}
          {customer.figures.won && <Stat label="Won" value={formatWholeMoney(customer.figures.won.value)} figure sub={`${customer.figures.won.count} quotation${customer.figures.won.count === 1 ? '' : 's'}`} />}
          {customer.figures.booked && <Stat label="Booked" value={formatWholeMoney(customer.figures.booked.value)} figure sub={`${customer.figures.booked.count} sales order${customer.figures.booked.count === 1 ? '' : 's'}`} />}
          {customer.figures.invoiced && <Stat label="Invoiced" value={formatWholeMoney(customer.figures.invoiced.value)} figure sub={`${customer.figures.invoiced.count} invoice${customer.figures.invoiced.count === 1 ? '' : 's'}`} />}
          {customer.figures.outstanding !== null && (
            <Stat label="Outstanding" value={formatWholeMoney(customer.figures.outstanding)} figure accent={customer.figures.outstanding > 0 ? 'warn' : undefined} sub="still to collect" />
          )}
        </div>
      )}

      <div className="stack">
        <div className="grid grid-2">
          <div className="card">
            <h3 className="card-title">Company</h3>
            <dl className="m-details">
              <Detail label="Code" value={<span className="mono">{customer.code}</span>} />
              <Detail label="Registered name" value={customer.legalName} />
              <Detail label="TIN" value={customer.tin} />
              <Detail label="Sub-industry" value={<SubIndustryLabel subIndustry={customer.subIndustry} />} />
              <Detail label="Team" value={<TeamLabel industry={customer.industry} />} />
              <Detail label="Phone" value={customer.phone} />
              <Detail label="Email" value={customer.email} />
              <Detail label="Website" value={customer.website} />
              <Detail label="Address" value={customer.address} />
            </dl>
          </div>

          <div className="card">
            <h3 className="card-title">Commercial</h3>
            <dl className="m-details">
              <Detail label="Payment terms" value={customer.paymentTerms} />
              <Detail
                label="Credit limit"
                value={customer.creditLimit === null ? null : formatMoney(customer.creditLimit)}
              />
              <Detail label="Primary contact" value={customer.contacts.find((c) => c.isPrimary)?.name ?? null} />
              <Detail label="Sites" value={String(customer.sites.length)} />
              <Detail label="Added by" value={customer.createdBy?.name ?? null} />
              <Detail label="Added" value={formatDateTime(customer.createdAt)} />
            </dl>
          </div>

          {customer.notes && (
            <div className="card m-span-all">
              <h3 className="card-title">Notes</h3>
              <div className="m-prewrap">{customer.notes}</div>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Contacts</h3>
            {mayEdit && (
              <button className="btn btn-sm" onClick={() => setContactModal('new')}>
                + Add contact
              </button>
            )}
          </div>

          {customer.contacts.length === 0 ? (
            <Empty
              title="No contacts yet"
              hint="A customer often has several — purchasing, engineering, accounts payable."
            />
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Position</th>
                    <th>Email</th>
                    <th>Phone</th>
                    <th>Mobile</th>
                    {mayEdit && <th className="m-col-action" />}
                  </tr>
                </thead>
                <tbody>
                  {customer.contacts.map((c) => (
                    <tr key={c.id}>
                      <td>
                        {c.name}
                        {c.isPrimary && <span className="badge ok m-inline">primary</span>}
                      </td>
                      <td>{c.position ?? '—'}</td>
                      <td className="mono">{c.email ?? '—'}</td>
                      <td>{c.phone ?? '—'}</td>
                      <td>{c.mobile ?? '—'}</td>
                      {mayEdit && (
                        <td className="m-col-action">
                          <button className="btn btn-sm" onClick={() => setContactModal(c)}>
                            Modify
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h3 className="card-title">Sites</h3>
            {mayEdit && (
              <button className="btn btn-sm" onClick={() => setSiteModal('new')}>
                + Add site
              </button>
            )}
          </div>

          {customer.sites.length === 0 ? (
            <Empty
              title="No sites yet"
              hint="Projects and service contracts attach to a site, not just a customer."
            />
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>Address</th>
                    <th>City</th>
                    <th>Site contact</th>
                    <th>Status</th>
                    {mayEdit && <th className="m-col-action" />}
                  </tr>
                </thead>
                <tbody>
                  {customer.sites.map((s) => (
                    <tr key={s.id}>
                      <td>{s.name}</td>
                      <td>{s.address ?? '—'}</td>
                      <td>{[s.city, s.region].filter(Boolean).join(', ') || '—'}</td>
                      <td>{s.contact?.name ?? '—'}</td>
                      <td>
                        <StatusBadge status={s.isActive ? 'ACTIVE' : 'INACTIVE'} extra={{ INACTIVE: '' }} />
                      </td>
                      {mayEdit && (
                        <td className="m-col-action">
                          <button className="btn btn-sm" onClick={() => setSiteModal(s)}>
                            Modify
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Leads ARE the opportunities — there is no separate Opportunity record. */}
        <Collection
          title="Leads"
          count={leads.length}
          empty="No leads recorded for this customer."
          head={['Number', 'Enquiry', 'Assigned to', 'Est. value', 'Expected closing', 'Status']}
        >
          {leads.map((l) => (
            <tr key={l.id}>
              <td>
                <Link className="mono" to={`/g-ops/leads/${l.id}`}>
                  {l.number}
                </Link>
              </td>
              <td>{l.description ?? '—'}</td>
              <td>{l.assignedTo?.name ?? <span className="faint">unassigned</span>}</td>
              <td className="num">{l.estimatedValue === null ? '—' : formatMoney(l.estimatedValue)}</td>
              <td>{formatDate(l.expectedClosing)}</td>
              <td>
                <StatusBadge status={l.status} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Quotations"
          count={customer.quotations.length}
          empty="No quotations raised for this customer."
          head={['Number', 'Subject', 'Revision', 'Value', 'Outcome']}
        >
          {customer.quotations.map((q) => (
            <tr key={q.id}>
              <td>
                <Link className="mono" to={`/g-ops/quotations/${q.id}`}>
                  {q.number}
                </Link>
              </td>
              <td>{q.subject}</td>
              <td>{q.revisionNo === null ? '—' : `Rev ${q.revisionNo} · ${humanise(q.revisionStatus ?? '')}`}</td>
              <td className="num">{q.total === null ? '—' : formatMoney(q.total, q.currency)}</td>
              <td>
                <StatusBadge status={q.outcome} />
              </td>
            </tr>
          ))}
        </Collection>

        {can('gops.sales_orders.view_all') && (
          <Collection
            title="Sales orders"
            count={(customer.salesOrders ?? []).length}
            empty="Nothing booked for this customer yet."
            head={['Number', 'Date', 'Customer PO', 'Booked by', 'Team', 'Total', 'Status']}
          >
            {(customer.salesOrders ?? []).map((o) => (
              <tr key={o.id}>
                <td>
                  <Link className="mono" to={`/g-ops/sales-orders/${o.id}`}>
                    {o.number}
                  </Link>
                </td>
                <td>{formatDate(o.orderDate)}</td>
                <td>{o.poNumber ?? '—'}</td>
                <td>{o.owner.name}</td>
                <td>{o.team ?? '—'}</td>
                <td className="num">{formatMoney(o.total, o.currency)}</td>
                <td>
                  <StatusBadge status={o.status} />
                </td>
              </tr>
            ))}
          </Collection>
        )}

        <Collection
          title="Projects"
          count={customer.projects.length}
          empty="Nothing has been awarded yet."
          head={['Number', 'Project', 'Kind', 'Contract value', 'Status']}
        >
          {customer.projects.map((j) => (
            <tr key={j.id}>
              <td>
                <Link className="mono" to={`/g-ops/projects/${j.id}`}>
                  {j.number}
                </Link>
              </td>
              <td>{j.name}</td>
              <td className="muted">
                {j.type === 'SERVICE_CONTRACT' ? 'Service contract' : 'Project'}
              </td>
              <td className="num">{formatMoney(j.contractValue)}</td>
              <td>
                <StatusBadge status={j.status} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Job orders"
          count={jobOrders.length}
          empty="No service work has been requested for this customer."
          head={['Number', 'Project', 'Target', 'Amount', 'Technical Manager', 'Status']}
        >
          {jobOrders.map((j) => (
            <tr key={j.id}>
              <td>
                <Link className="mono" to={`/g-ops/job-orders/${j.id}`}>
                  {j.number}
                </Link>
              </td>
              <td>
                {j.projectName ?? j.title}
                {j.projectName && <span className="m-subname">{j.title}</span>}
              </td>
              <td>
                {formatDate(j.requestedFor)}
                {j.targetFinish ? ` → ${formatDate(j.targetFinish)}` : ''}
              </td>
              <td>{j.amount !== null ? formatMoney(j.amount) : <span className="faint">—</span>}</td>
              <td>{j.projectManager?.name ?? j.assignedTo?.name ?? <span className="faint">none named</span>}</td>
              <td>
                <StatusBadge status={j.status} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Service contracts"
          count={customer.serviceContracts.length}
          empty="No service cover on record."
          head={['Number', 'Covers', 'From', 'Until', 'PM every', 'Status']}
        >
          {customer.serviceContracts.map((c) => (
            <tr key={c.id}>
              <td>
                <Link className="mono" to={`/g-ops/service-contracts/${c.id}`}>
                  {c.number}
                </Link>
              </td>
              <td>{c.job.name}</td>
              <td>{formatDate(c.startsAt)}</td>
              <td>{formatDate(c.endsAt)}</td>
              <td>{c.frequencyMonths} months</td>
              <td>
                <StatusBadge status={c.status} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Installed base"
          count={installedAssets.length}
          empty="No equipment of ours is recorded at this customer."
          head={['Code', 'Equipment', 'Make / model', 'Site', 'Warranty until', 'Status']}
        >
          {installedAssets.map((a) => (
            <tr key={a.id}>
              <td>
                <Link className="mono" to={`/g-ops/installed-base/${a.id}`}>
                  {a.code}
                </Link>
              </td>
              <td>
                {a.name}
                {a.serialNo && <span className="m-subname mono">S/N {a.serialNo}</span>}
              </td>
              <td>{[a.manufacturer, a.model].filter(Boolean).join(' ') || '—'}</td>
              <td>{a.site?.name ?? '—'}</td>
              <td>{formatDate(a.warrantyEndsAt)}</td>
              <td>
                <StatusBadge status={a.status} extra={{ INACTIVE: 'warn', DECOMMISSIONED: '' }} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Service reports"
          count={serviceReports.length}
          empty="No service reports filed for this customer."
          head={['Number', 'Kind', 'Equipment', 'Performed', 'By', 'Status']}
        >
          {serviceReports.map((r) => (
            <tr key={r.id}>
              <td>
                <Link className="mono" to={`/g-ops/service-reports/${r.id}`}>
                  {r.number}
                </Link>
              </td>
              <td>
                {REPORT_KIND[r.kind] ?? humanise(r.kind)}
                {r.underWarranty && <span className="m-subname">under warranty</span>}
              </td>
              <td>{r.asset?.name ?? '—'}</td>
              <td>{formatDate(r.performedAt)}</td>
              <td>{r.performedBy?.name ?? '—'}</td>
              <td>
                <StatusBadge status={r.status} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Invoices"
          count={customer.invoices.length}
          empty="Nothing invoiced yet."
          head={['Number', 'Issued', 'Due', 'Invoiced', 'Collectible', 'Outstanding', 'Status']}
        >
          {customer.invoices.map((i) => (
            <tr key={i.id}>
              <td>
                <Link className="mono" to={`/g-fin/ar/${i.id}`}>
                  {i.number}
                </Link>
              </td>
              <td>{formatDate(i.invoiceDate)}</td>
              <td>{formatDate(i.dueDate)}</td>
              <td className="num">{formatMoney(i.invoiceTotal)}</td>
              <td className="num">{formatMoney(i.netCollectible)}</td>
              <td className="num">{formatMoney(i.outstanding)}</td>
              <td>
                <StatusBadge status={i.status} />
              </td>
            </tr>
          ))}
        </Collection>

        <Collection
          title="Payments"
          count={payments.length}
          empty="No payments recorded from this customer."
          head={['Number', 'Date', 'Method', 'Reference', 'Amount', 'Cleared']}
        >
          {payments.map((p) => (
            <tr key={p.id}>
              <td>
                <Link className="mono" to={`/g-fin/payments/${encodeURIComponent(p.id)}`}>
                  {p.number}
                </Link>
              </td>
              <td>{formatDate(p.paymentDate)}</td>
              <td>{humanise(p.method)}</td>
              <td>{p.reference ?? '—'}</td>
              <td className="num">{formatMoney(p.amount)}</td>
              <td>
                {p.clearedAt ? (
                  formatDate(p.clearedAt)
                ) : (
                  <StatusBadge status="UNCLEARED" extra={{ UNCLEARED: 'warn' }} label="Not cleared" />
                )}
              </td>
            </tr>
          ))}
        </Collection>

        {/* ActivityLog draws its own "Activity" card. */}
        {can('gops.calendar.view_all') && <ActivityLog customerId={customer.id} />}

        <div className="card">
          <h3 className="card-title">History</h3>
          {history.length === 0 ? (
            <p className="collection-empty">No recorded changes.</p>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Action</th>
                    <th>Who</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((a) => (
                    <tr key={a.id}>
                      <td className="muted">{formatDateTime(a.at)}</td>
                      <td>
                        <StatusBadge status={a.action} extra={ACTION_TONES} />
                      </td>
                      <td>{a.actorName ?? '—'}</td>
                      <td>{a.summary ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {editing && (
        <CustomerForm
          customer={customer}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      )}

      {contactModal && (
        <ContactModal
          customerId={customer.id}
          contact={contactModal === 'new' ? null : contactModal}
          onClose={() => setContactModal(null)}
          onSaved={() => {
            setContactModal(null);
            void load();
          }}
        />
      )}

      {siteModal && (
        <SiteModal
          customerId={customer.id}
          site={siteModal === 'new' ? null : siteModal}
          contacts={customer.contacts}
          onClose={() => setSiteModal(null)}
          onSaved={() => {
            setSiteModal(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

/**
 * One collection of the customer's history. Same card, same table, same empty
 * line, so the page reads as one document rather than nine screens stacked.
 */
export function Collection({
  title,
  count,
  empty,
  head,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  head: string[];
  children: ReactNode;
}) {
  return (
    <div className="card">
      <h3 className="card-title">
        {title}
        {count > 0 && <span className="badge">{count}</span>}
      </h3>
      {count === 0 ? (
        /* One faint line, not a full empty state: nine of those stacked turned
           a customer with no history into a page of blank panels. */
        <p className="collection-empty">{empty}</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                {head.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value || <span className="faint">—</span>}</dd>
    </div>
  );
}

// ── Contact modal ────────────────────────────────────────────────────────────

export function ContactModal({
  customerId,
  contact,
  presetName,
  onClose,
  onSaved,
}: {
  customerId: string;
  contact: Contact | null;
  /** A new contact's name to start with — what was typed in a picker. */
  presetName?: string;
  onClose: () => void;
  onSaved: (saved?: { id: string; name: string }) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({
    name: contact?.name ?? presetName ?? '',
    position: contact?.position ?? '',
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    mobile: contact?.mobile ?? '',
    isPrimary: contact?.isPrimary ?? false,
    notes: contact?.notes ?? '',
  });

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        name: form.name,
        position: form.position || null,
        email: form.email || null,
        phone: form.phone || null,
        mobile: form.mobile || null,
        isPrimary: form.isPrimary,
        notes: form.notes || null,
      };
      const saved = contact
        ? await api.patch<{ id: string; name: string }>(`/customers/${customerId}/contacts/${contact.id}`, payload)
        : await api.post<{ id: string; name: string }>(`/customers/${customerId}/contacts`, payload);
      toast('ok', `${form.name} saved`);
      onSaved(saved);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  /** Asked in the modal's foot, which shows a refusal — so this throws. */
  async function remove() {
    if (!contact) return;
    await api.del(`/customers/${customerId}/contacts/${contact.id}`);
    toast('ok', `${contact.name} removed`);
    onSaved();
  }

  return (
    <Modal
      title={contact ? `Modify contact ${contact.name}` : 'Add contact'}
      onClose={onClose}
      footer={
        <ModalFoot
          onCancel={onClose}
          busy={busy}
          danger={
            contact
              ? { label: 'Remove', question: `Remove ${contact.name} from this customer's contacts?`, onConfirm: remove }
              : undefined
          }
        >
          <button className="btn btn-primary" onClick={save} disabled={busy || form.name.length < 2}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />
      <Field label="Name">
        <input value={form.name} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </Field>
      <Field label="Position">
        <input
          value={form.position}
          placeholder="Purchasing Officer, Chief Engineer…"
          onChange={(e) => setForm({ ...form, position: e.target.value })}
        />
      </Field>
      <div className="grid grid-2">
        <Field label="Email">
          <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field label="Mobile">
          <input value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} />
        </Field>
      </div>
      <Field label="Phone">
        <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
      </Field>
      <Field label="Notes">
        <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </Field>
      <Checkbox
        checked={form.isPrimary}
        onChange={(v) => setForm({ ...form, isPrimary: v })}
        label="Primary contact — quotations default to this person"
      />
    </Modal>
  );
}

// ── Site modal ───────────────────────────────────────────────────────────────

function SiteModal({
  customerId,
  site,
  contacts,
  onClose,
  onSaved,
}: {
  customerId: string;
  site: Site | null;
  contacts: Contact[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({
    name: site?.name ?? '',
    address: site?.address ?? '',
    city: site?.city ?? '',
    region: site?.region ?? '',
    contactId: site?.contactId ?? '',
    notes: site?.notes ?? '',
    isActive: site?.isActive ?? true,
  });

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        name: form.name,
        address: form.address || null,
        city: form.city || null,
        region: form.region || null,
        contactId: form.contactId || null,
        notes: form.notes || null,
        isActive: form.isActive,
      };
      if (site) await api.patch(`/customers/${customerId}/sites/${site.id}`, payload);
      else await api.post(`/customers/${customerId}/sites`, payload);
      toast('ok', `${form.name} saved`);
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  /** Asked in the modal's foot, which shows a refusal — so this throws. */
  async function remove() {
    if (!site) return;
    await api.del(`/customers/${customerId}/sites/${site.id}`);
    toast('ok', `${site.name} removed`);
    onSaved();
  }

  return (
    <Modal
      title={site ? `Modify site ${site.name}` : 'Add site'}
      onClose={onClose}
      footer={
        <ModalFoot
          onCancel={onClose}
          busy={busy}
          danger={site ? { label: 'Remove', question: `Remove the site ${site.name}?`, onConfirm: remove } : undefined}
        >
          <button className="btn btn-primary" onClick={save} disabled={busy || form.name.length < 2}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </ModalFoot>
      }
    >
      <ErrorBox error={error} />
      <Field label="Site name" hint="What people call it — Main Plant, Building B, Cebu Branch">
        <input value={form.name} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </Field>
      <Field label="Address">
        <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
      </Field>
      <div className="grid grid-2">
        <Field label="City">
          <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
        </Field>
        <Field label="Region / province">
          <input value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} />
        </Field>
      </div>
      <Field label="Site contact" hint="Who to reach on site — often different from head office">
        <SearchSelect value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}>
          <option value="">— none —</option>
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.position ? ` — ${c.position}` : ''}
            </option>
          ))}
        </SearchSelect>
      </Field>
      <Field label="Notes">
        <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </Field>
      <Checkbox
        checked={form.isActive}
        onChange={(v) => setForm({ ...form, isActive: v })}
        label="Active"
      />
    </Modal>
  );
}

/**
 * "Merge into another customer…" — in the page, no dialog. Lists the other
 * customers of the same name with what each holds; the one picked is KEPT and
 * this one's documents, contacts and sites move onto it.
 */
interface Twin {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  address: string | null;
  createdAt: string;
  createdBy: { name: string } | null;
  contacts: number;
  sites: number;
  holds: Record<string, number>;
}

function MergePanel({ customer, onCancel, onMerged }: { customer: Customer360; onCancel: () => void; onMerged: (targetId: string, said: string) => void }) {
  const [data, setData] = useState<{ holds: Record<string, number>; words: Record<string, string>; rows: Twin[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ holds: Record<string, number>; words: Record<string, string>; rows: Twin[] }>(`/customers/${customer.id}/duplicates`).then(setData).catch(setError);
  }, [customer.id]);

  const said = (holds: Record<string, number>, words: Record<string, string>) =>
    Object.entries(holds)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${words[k] ?? k}${n === 1 ? '' : 's'}`)
      .join(', ') || 'nothing on file';

  async function merge(target: Twin) {
    setBusy(target.id);
    setError(null);
    try {
      await api.post(`/customers/${customer.id}/merge-into`, { targetId: target.id });
      onMerged(target.id, `${customer.code} merged into ${target.code}`);
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  }

  return (
    <section className="card" aria-labelledby="merge-title">
      <div className="card-head">
        <h3 id="merge-title" className="card-title">
          Merge {customer.code} into another customer
        </h3>
        <button type="button" className="btn btn-sm" onClick={onCancel} disabled={!!busy}>
          Cancel
        </button>
      </div>
      <p className="faint">
        For a customer filed twice. Everything {customer.code} holds — {data ? said(data.holds, data.words) : '…'} — moves onto the customer you keep, with its
        contacts and sites; {customer.code} is then switched off. It cannot be undone from here.
      </p>
      <ErrorBox error={error} />
      {!data ? (
        <Loading />
      ) : data.rows.length === 0 ? (
        <p className="faint">No other customer is filed under exactly this name. Rename one of the two to match first, then merge.</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Keep</th>
                <th>Added</th>
                <th>It holds</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.rows.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link to={`/g-ops/customers/${t.id}`} className="mono">
                      {t.code}
                    </Link>
                    <div>{t.name}</div>
                    {!t.isActive && <div className="faint">Inactive</div>}
                  </td>
                  <td>
                    {formatDate(t.createdAt)}
                    {t.createdBy && <div className="faint">{t.createdBy.name}</div>}
                  </td>
                  <td>
                    {said(t.holds, data.words)}
                    <div className="faint">
                      {t.contacts} contact{t.contacts === 1 ? '' : 's'} · {t.sites} site{t.sites === 1 ? '' : 's'}
                    </div>
                  </td>
                  <td className="right">
                    {sure === t.id ? (
                      <button type="button" className="btn btn-sm btn-danger" disabled={!!busy || !t.isActive} onClick={() => void merge(t)}>
                        {busy === t.id ? 'Merging…' : `Yes, merge into ${t.code}`}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" disabled={!!busy || !t.isActive} onClick={() => setSure(t.id)}>
                        Keep this one
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
