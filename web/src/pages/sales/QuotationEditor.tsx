import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { upperText } from '../../lib/caps';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { addDays, dayKeyOf, daysBetween, isDayKey, parseDay, todayLocal } from '../../lib/day';
import { quotationTotals, type LineMargin } from '../../lib/quotationMath';
import { ContactPicker, type ContactRef } from '../../components/ContactPicker';
import { MemoryInput, QUOTATION_MEMORY } from '../../components/MemoryInput';
import { CustomerPicker, type CustomerRef } from '../../components/CustomerPicker';
import { PersonSelect, loadPeople, type PersonRow } from '../../components/People';
import { useConfirm } from '../../components/Confirm';
import { useBackLink, useUnsavedChanges } from '../../components/Navigation';
import { Icon } from '../../components/Icon';
import { Checkbox, ErrorBox, Field, Loading, StatusBadge, formatDate, formatDateTime, formatMoney, useToast } from '../../components/ui';
import {
  CostPanelBlock,
  NEXT_OUTCOMES,
  STAGE_TONES,
  stageKeyFor,
  stageLabelFor,
  type Item,
  type QuotationDetail,
  type Revision,
} from './Quotations';
import { NumberInput } from '../../components/NumberInput';
import {
  DiscountCalculator,
  ProductCells,
  partsFromSuggestion,
  productSentence,
  knownGroupOf,
  groupProblem,
  type KnownGroup,
  blankLine,
  CellError,
  DescriptionBox,
  UnitBox,
  CostCell,
  figure,
  isBlank,
  lineField,
  linePayload,
  LooseField,
  moneyOf,
  nextKey,
  numberOk,
  pct,
  Static,
  withTax,
  taxKey,
  withOwnTax,
  type Line,
  type Option,
  type ProductSuggestion,
  type QuotationListRow,
  type TaxOption,
} from './editorParts';
import { SearchSelect } from '../../components/SearchSelect';

/*
  SCORO's "Modify quote details", as a page rather than a dialog.

  `/g-ops/quotations/new` writes a new quotation and `/g-ops/quotations/:id/edit`
  modifies its DRAFT revision — or, when no revision is a draft, the
  quotation's own details (number, name, contact, site, closing date, status)
  while the sent revision's lines stay as they were sent. No dialog anywhere:
  appending another quote and confirming a replace happen in the page; Back
  is the Shell's line (to the quotation, or the list for a new one), and
  leaving with unsaved changes asks there (useUnsavedChanges). Save sits top
  right and again at the foot (2026-10-09, the owner's call: buttons in the
  same place everywhere). Everything is typed in place — the header in two
  columns, then the lines table with an empty row to start in, then the totals
  and the cost panel — and one Save sends it all:

    new  → POST /quotations with the header AND the lines: the number, the
           quotation, its lines and their totals in ONE transaction.
    edit → PUT …/lines (every line replaced atomically), then the revision's
           and the quotation's own PATCHes for the header.

  The figures beside the lines are computed here, live, by lib/quotationMath —
  a mirror of the server's `quotationTotals`, pinned equal to it by
  verify-sales — so what the page shows before saving is what gets stored.
*/

interface Header {
  /** The quote number — the suggested next one, or typed by hand. */
  number: string;
  customer: CustomerRef | null;
  contactId: string;
  siteId: string;
  subject: string;
  ownerId: string;
  /** SCORO's "Comment" — the revision's notes, printed under Notes. */
  notes: string;
  /** SCORO's "Due date": the day the offer lapses, stored as validity days. */
  dueDate: string;
  expectedClosing: string;
  leadId: string;
  costingId: string;
  /** The other costings, after the first (2026-10-19: a quotation may come from two costings). */
  otherCostingIds: string[];
  /** The costings that count for their INSTALLATION only — sales quotes the equipment on its own lines (2026-11-14). */
  installationOnly: string[];
  prNumber: string;
  delivery: string;
  paymentTerms: string;
  terms: string;
  vatInclusive: boolean;
  /** SCORO's Tax dropdown: the company's rate, or 0% for a zero-rated sale. */
  vatRate: number;
  /** Which option, where two share a rate ("0% DR sale only"); null is "by its rate". */
  taxKind: string | null;
  /** SCORO's "Hide total": the PDF prints the lines without the totals. */
  hideTotal: boolean;
  /** Every figure's currency: PHP unless another is picked (2026-10-11). */
  currency: string;
  /** Pesos per unit of the currency (2026-10-17) — what the lists' totals convert at. '' for PHP. */
  exchangeRate: string;
  /** The team it counts under — the author's unless picked (2026-10-12). '' follows the author's. */
  teamId: string;
  discountPct: string;
  /** SCORO's Status on the Modify page (edit only); applied on Save through the same move rules. */
  outcome: string;
  lostReason: string;
}

interface Preview {
  number: string;
  /** The author's latest quotation — what the suggestion follows on from. */
  lastNumber: string | null;
  taxOptions: TaxOption[];
  employeeNo: string | null;
  linked: boolean;
  /** A person on the register with no employee number yet — the save is refused until one is set (2026-10-18). */
  missingNumber: string | null;
  usesEmployeeDigits: boolean;
  vatRate: number;
  currency: string;
  currencies: { code: string; label: string }[];
  /** Settings' rates, pesos per unit — a new quotation's default. */
  exchangeRates?: Record<string, number>;
  /** The author's own team — what a new quotation counts under unless another is picked. */
  ownerTeamId: string | null;
  teams: { id: string; code: string; name: string }[];
}

interface LeadForQuote {
  id: string;
  number?: string;
  companyName: string;
  description: string | null;
  contactPerson: string | null;
  expectedClosing: string | null;
  customer: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
  costings: { id: string; number: string; title: string; status: string }[];
}

interface CostingLine {
  /** A subheading naming its costing, where the lines come from more than one. */
  isHeading?: boolean;
  title: string;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
}

/** The shape the API takes for a quote number. */
const NUMBER_RX = /^[A-Za-z0-9][A-Za-z0-9\-/_.]{0,39}$/;
type CostingOption = { id: string; number: string; title: string };

function fromItem(i: Item): Line {
  return {
    key: nextKey(),
    isHeading: !!i.isHeading,
    group: i.group ?? '',
    brand: i.brand ?? '',
    productType: i.productType ?? (i.brand || i.partNumber ? '' : (i.title ?? '')),
    partNumber: i.partNumber ?? '',
    title: i.title ?? '',
    description: i.description ?? '',
    quantity: String(i.quantity),
    unit: i.unit,
    unitPrice: String(i.unitPrice),
    unitCost: i.unitCost == null ? '' : String(i.unitCost),
    providerKind: i.providerUserId ? 'user' : i.providerSupplierId ? 'supplier' : 'none',
    provider: i.providerUser
      ? { id: i.providerUser.id, name: i.providerUser.name }
      : i.providerSupplier
        ? { id: i.providerSupplier.id, name: i.providerSupplier.name }
        : null,
    costNote: i.costNote ?? '',
  };
}

/** Saved lines as the table edits them — groups, subheadings and all. The sales order editor appends through it too. */
export function linesFromItems(items: Item[]): Line[] {
  return items.map(fromItem);
}

function fromCostingLine(c: CostingLine): Line {
  if (c.isHeading) return { ...blankLine(true), title: c.title };
  return { ...blankLine(), productType: c.title, title: c.title, description: c.description, quantity: String(c.quantity), unit: c.unit, unitPrice: String(c.unitPrice) };
}

export function QuotationEditor() {
  const { id } = useParams<{ id: string }>();
  const editing = !!id;
  const { me, can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  /** "Replace the lines?" asks in the bar under the editor's head. */
  const confirm = useConfirm();

  const preset = useMemo(
    () => ({
      leadId: params.get('leadId') ?? '',
      costingId: params.get('costingId') ?? '',
      customerId: params.get('customerId') ?? '',
      // SCORO's "Duplicate": the quotation, and which of its revisions, to copy.
      duplicate: params.get('duplicate') ?? '',
      revision: params.get('revision') ?? '',
    }),
    // The preset is read once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const today = todayLocal();
  const myId = me?.user.id ?? '';
  const canPickAuthor = !editing && can('gops.quotations.edit_all');

  const [loading, setLoading] = useState(editing);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [quotation, setQuotation] = useState<QuotationDetail | null>(null);
  const [revision, setRevision] = useState<Revision | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [authors, setAuthors] = useState<PersonRow[]>([]);
  const [contacts, setContacts] = useState<ContactRef[]>([]);
  const [sites, setSites] = useState<Option[]>([]);
  const [customerTerms, setCustomerTerms] = useState<string | null>(null);
  // The customer's own address — what the quotation prints unless a site is chosen (2026-10-11).
  const [customerAddress, setCustomerAddress] = useState<string | null>(null);
  const [siteAddresses, setSiteAddresses] = useState<Record<string, string>>({});
  const [leads, setLeads] = useState<{ id: string; companyName: string }[]>([]);
  const [lead, setLead] = useState<LeadForQuote | null>(null);
  const [costings, setCostings] = useState<CostingOption[]>([]);
  const [pinnedCostings, setPinnedCostings] = useState<CostingOption[]>([]);
  /** The Quotation Groups master (Admin › Categories), active ones only: what the Group dropdown offers. */
  const [knownGroups, setKnownGroups] = useState<KnownGroup[]>([]);
  useEffect(() => {
    api
      .get<KnownGroup[]>('/reference/quotation-groups?active=true')
      .then((rows) => setKnownGroups(rows.map((g) => ({ name: g.name, description: g.description, brand: g.brand }))))
      .catch(() => setKnownGroups([]));
  }, []);
  /** SCORO's discount calculator, open under the totals. */
  const [calcOpen, setCalcOpen] = useState(false);
  /** The contact to pick once the customer's contacts arrive, by name (a lead's). */
  const [wantContact, setWantContact] = useState<string | null>(null);

  const [header, setHeader] = useState<Header>(() => ({
    number: '',
    customer: null,
    contactId: '',
    siteId: '',
    subject: '',
    ownerId: myId,
    notes: '',
    dueDate: addDays(today, 30),
    expectedClosing: addDays(today, 30),
    leadId: preset.leadId,
    costingId: preset.costingId,
    otherCostingIds: [],
    installationOnly: [],
    prNumber: '',
    delivery: '',
    paymentTerms: '',
    terms: '',
    vatInclusive: false,
    vatRate: 0.12,
    taxKind: null,
    hideTotal: false,
    currency: 'PHP',
    exchangeRate: '',
    teamId: '',
    discountPct: '0',
    outcome: 'OPEN',
    lostReason: '',
  }));
  /** Once somebody picks a tax rate, the company rate arriving late never replaces it. */
  const vatTouched = useRef(false);
  /** Once somebody types a number, the suggestion never replaces it. */
  const numberTouched = useRef(false);
  /** Once somebody picks a team, the author's team arriving late never replaces it. */
  const teamTouched = useRef(false);
  const [teams, setTeams] = useState<{ id: string; code: string; name: string; isActive?: boolean }[]>([]);
  useEffect(() => {
    api
      .get<{ id: string; code: string; name: string; isActive: boolean }[]>('/reference/industries')
      .then(setTeams)
      .catch(() => setTeams([]));
  }, []);
  /** Why the typed number cannot be used — said beside the box as it is typed. */
  const [numberProblem, setNumberProblem] = useState<string | null>(null);
  /** Bumped to re-read the quotation (after raising a new revision here). */
  const [reloadKey, setReloadKey] = useState(0);
  const [lines, setLines] = useState<Line[]>(() => [blankLine()]);
  const [appendOpen, setAppendOpen] = useState(false);
  /** Once somebody has typed in the table, a costing never replaces it unasked. */
  const linesTouched = useRef(false);
  const termsTouched = useRef(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  /** Ids to focus once the table has redrawn (see the layout effect below). */
  const focusAfterRender = useRef<string[] | null>(null);

  // Back goes to the quotation being modified (a new one keeps the Shell's
  // list), and leaving with unsaved changes asks first — in the Shell's bar
  // for a link, through the browser for a reload or a closed tab.
  useBackLink(editing ? `/g-ops/quotations/${id}` : null, editing ? (quotation?.number ?? null) : null);
  useUnsavedChanges(dirty);

  const issueDate = editing && revision ? dayKeyOf(new Date(revision.createdAt)) : today;
  const showCost = editing ? !!quotation?.canSeeCost : true;
  const vatRate = header.vatRate;
  /** What the Tax dropdown offers: the company's rate, and 0% (see checkVatRate on the server). */
  const companyRate = editing ? (quotation?.companyVatRate ?? revision?.vatRate ?? 0.12) : (preview?.vatRate ?? 0.12);
  const currency = header.currency || 'PHP';
  /** What the Currency dropdown offers — the server's list, and the one the quotation is in. */
  const currencyOptions = (() => {
    const listed = (editing ? quotation?.currencies : preview?.currencies) ?? [{ code: 'PHP', label: 'PHP — Philippine peso' }];
    return listed.some((c) => c.code === currency) ? listed : [...listed, { code: currency, label: currency }];
  })();
  /** Settings' rates (pesos per unit): what a change of currency starts from. */
  const settingsRates = (editing ? quotation?.exchangeRates : preview?.exchangeRates) ?? {};

  /** A change somebody made — as opposed to a prefill — marks the page dirty. */
  const set = useCallback(<K extends keyof Header>(key: K, value: Header[K]) => {
    setHeader((h) => ({ ...h, [key]: value }));
    setDirty(true);
    setErrors((e) => {
      if (!(key in e)) return e;
      const next = { ...e };
      delete next[key as string];
      return next;
    });
  }, []);

  // ── Loading an existing quotation (edit) ──────────────────────────────────
  useEffect(() => {
    if (!id) return;
    // A superseded load (the id changed, or React re-ran the effect) must not
    // land after the current one: its lines would replace the table under
    // somebody already typing in it.
    let live = true;
    api
      .get<QuotationDetail>(`/quotations/${id}`)
      .then((q) => {
        if (!live) return;
        setQuotation(q);
        const draft = q.revisions.find((r) => r.status === 'DRAFT') ?? null;
        setRevision(draft);
        if (draft) {
          const issued = dayKeyOf(new Date(draft.createdAt));
          termsTouched.current = true;
          setHeader({
            number: q.number,
            customer: { id: q.customer.id, name: q.customer.name },
            contactId: q.contact?.id ?? '',
            siteId: q.site?.id ?? '',
            subject: q.subject,
            ownerId: q.owner.id,
            notes: draft.notes ?? '',
            dueDate: addDays(issued, draft.validityDays),
            expectedClosing: q.expectedClosing?.slice(0, 10) ?? '',
            leadId: q.lead?.id ?? '',
            costingId: draft.costing?.id ?? '',
            otherCostingIds: (draft.costings ?? []).slice(1).map((c) => c.id),
            installationOnly: (draft.costings ?? []).filter((c) => c.scope === 'INSTALLATION').map((c) => c.id),
            prNumber: draft.prNumber ?? '',
            delivery: draft.delivery ?? '',
            paymentTerms: draft.paymentTerms ?? '',
            terms: draft.terms ?? '',
            vatInclusive: draft.vatInclusive,
            vatRate: draft.vatRate,
            taxKind: draft.taxKind ?? null,
            hideTotal: draft.hideTotal ?? false,
            currency: q.currency ?? 'PHP',
            exchangeRate: q.exchangeRate ? String(q.exchangeRate) : '',
            teamId: q.team?.id ?? '',
            discountPct: String(draft.discountPct ?? 0),
            outcome: q.outcome,
            lostReason: q.lostReason ?? '',
          });
          vatTouched.current = true;
          if (draft.costing) setPinnedCostings(draft.costings?.length ? draft.costings : [draft.costing]);
          setLines(draft.items.length ? linesFromItems(draft.items) : [blankLine()]);
          linesTouched.current = draft.items.length > 0;
        }
      })
      .catch((err) => live && setLoadError(err))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [id, reloadKey]);

  // ── Lookups ───────────────────────────────────────────────────────────────
  useEffect(() => {
    api.get<CostingOption[]>('/costings/lookup').then(setCostings).catch(() => {});
    if (editing) return;
    /*
      Leads still open, so a quotation can say which enquiry it answers — the
      link is what writes the quotation's outcome back onto the lead.
    */
    api
      .get<{ rows: { id: string; companyName: string }[] }>(
        '/leads?pageSize=200&status=NEW,CONTACTED,QUALIFIED,SITE_VISIT,COSTING,QUOTATION_CREATED,NEGOTIATION',
      )
      .then((r) => setLeads(r.rows))
      .catch(() => {});
    if (canPickAuthor) {
      loadPeople('gops.quotations.create')
        .then(setAuthors)
        .catch(() => setAuthors([]));
    }
  }, [editing, canPickAuthor]);

  /*
    The number this quotation will get, before it is saved — with the chosen
    author's own employee digits. Read-only: nothing is consumed until Save.
  */
  useEffect(() => {
    if (editing) return;
    api
      .get<Preview>(`/quotations/next-number${qs({ ownerId: header.ownerId && header.ownerId !== myId ? header.ownerId : undefined })}`)
      .then((p) => {
        setPreview(p);
        setHeader((h) => ({
          ...h,
          ...(vatTouched.current ? {} : { vatRate: p.vatRate }),
          ...(numberTouched.current ? {} : { number: p.number }),
          ...(teamTouched.current ? {} : { teamId: p.ownerTeamId ?? '' }),
        }));
      })
      .catch(() => setPreview(null));
  }, [editing, header.ownerId, myId]);

  /** Take what the lead already knows. Only fills; every field stays editable. */
  const adoptLead = useCallback(async (leadId: string) => {
    if (!leadId) {
      setLead(null);
      return;
    }
    try {
      const l = await api.get<LeadForQuote>(`/leads/${leadId}`);
      setLead(l);
      const firstLine = (l.description ?? '').split('\n')[0].trim();
      setHeader((h) => ({
        ...h,
        leadId,
        customer: l.customer ? { id: l.customer.id, name: l.customer.name } : h.customer,
        contactId: l.customer && l.customer.id !== h.customer?.id ? '' : h.contactId,
        siteId: l.customer ? (l.site?.id ?? '') : h.siteId,
        subject: h.subject || firstLine.slice(0, 120),
        expectedClosing: l.expectedClosing ? l.expectedClosing.slice(0, 10) : h.expectedClosing,
        // Every costing of the lead comes along (2026-11-14): a lead's costing
        // may be split between people, each their part, and the quotation is
        // built from them together.
        // …added to whatever was already chosen, never in its place.
        costingId: h.costingId || l.costings[0]?.id || '',
        otherCostingIds: (() => {
          const first = h.costingId || l.costings[0]?.id || '';
          return [...new Set([...h.otherCostingIds, ...l.costings.map((c) => c.id)])].filter((cid) => cid && cid !== first);
        })(),
      }));
      setWantContact(l.contactPerson);
      setPinnedCostings((list) => [...l.costings, ...list]);
    } catch (err) {
      setError(err);
    }
  }, []);

  // ── The preset: ?leadId, ?costingId, ?customerId (create only) ────────────
  useEffect(() => {
    if (editing) return;
    if (preset.leadId) {
      void adoptLead(preset.leadId);
    } else if (preset.costingId) {
      /*
        Raised from a costing: the costing names the customer, the site, the
        subject and — when it was started from a lead — the lead, which then
        fills in the rest.
      */
      api
        .get<{
          id: string;
          number: string;
          title: string;
          customer: { id: string; name: string } | null;
          site: { id: string; name: string } | null;
          lead: { id: string } | null;
        }>(`/costings/${preset.costingId}`)
        .then((c) => {
          setPinnedCostings((list) => [{ id: c.id, number: c.number, title: c.title }, ...list]);
          setHeader((h) => ({
            ...h,
            costingId: c.id,
            customer: h.customer ?? (c.customer ? { id: c.customer.id, name: c.customer.name } : null),
            siteId: h.siteId || c.site?.id || '',
            subject: h.subject || c.title,
          }));
          if (c.lead) void adoptLead(c.lead.id);
        })
        .catch(() => {});
    }
    if (preset.customerId && !preset.leadId) {
      // The name arrives with the customer's details below.
      setHeader((h) => (h.customer ? h : { ...h, customer: { id: preset.customerId, name: '' } }));
    }
  }, [editing, preset, adoptLead]);

  /*
    ── Duplicate (?duplicate=&revision=, create only) ─────────────────────────
    SCORO's most-used button: a new quotation starting from an old one. It
    copies the customer, contact, site, name, terms and lines — cost included
    only where the server sent it to this viewer — and leaves the PR number,
    the enquiry and the costing to be set, because those belong to the new
    request. Nothing is written, and no number used, until Save.
  */
  const [duplicateOf, setDuplicateOf] = useState<string | null>(null);
  useEffect(() => {
    if (editing || !preset.duplicate) return;
    let live = true;
    api
      .get<QuotationDetail>(`/quotations/${preset.duplicate}`)
      .then((q) => {
        if (!live) return;
        const src = q.revisions.find((r) => r.id === preset.revision) ?? q.revisions[0];
        if (!src) return;
        termsTouched.current = true;
        linesTouched.current = src.items.length > 0;
        setHeader((h) => ({
          ...h,
          customer: { id: q.customer.id, name: q.customer.name },
          contactId: q.contact?.id ?? '',
          siteId: q.site?.id ?? '',
          subject: q.subject,
          notes: src.notes ?? '',
          dueDate: addDays(today, src.validityDays),
          delivery: src.delivery ?? '',
          paymentTerms: src.paymentTerms ?? '',
          terms: src.terms ?? '',
          vatInclusive: src.vatInclusive,
          // A zero-rated quote stays zero-rated; any other takes today's company
          // rate, which is what a new quotation may carry.
          ...(src.vatRate === 0 ? { vatRate: 0, taxKind: src.taxKind ?? null } : {}),
          hideTotal: src.hideTotal ?? false,
          currency: q.currency ?? 'PHP',
          exchangeRate: q.exchangeRate ? String(q.exchangeRate) : '',
          discountPct: String(src.discountPct ?? 0),
        }));
        if (src.vatRate === 0) vatTouched.current = true;
        if (src.items.length) setLines(linesFromItems(src.items));
        setDuplicateOf(src.revision > 0 ? `${q.number} R${src.revision}` : q.number);
      })
      .catch((err) => live && setError(err));
    return () => {
      live = false;
    };
  }, [editing, preset, today]);

  // ── The number, checked as it is typed ───────────────────────────────────
  const original = editing ? (quotation?.number ?? '') : (preview?.number ?? '');
  useEffect(() => {
    const n = header.number.trim();
    if (!n || n === original) {
      setNumberProblem(null);
      return;
    }
    if (!NUMBER_RX.test(n)) {
      setNumberProblem('Letters, digits and - / _ . only — up to 40 characters');
      return;
    }
    const t = setTimeout(() => {
      api
        .get<{ available: boolean; message: string | null }>(
          `/quotations/number-available${qs({ number: n, excludeId: editing ? id : undefined })}`,
        )
        .then((r) => setNumberProblem(r.available ? null : r.message))
        .catch(() => setNumberProblem(null));
    }, 350);
    return () => clearTimeout(t);
  }, [header.number, original, editing, id]);

  // ── The chosen customer's contacts, sites and payment terms ───────────────
  const customerId = header.customer?.id ?? '';
  useEffect(() => {
    if (!customerId) {
      setContacts([]);
      setSites([]);
      setCustomerTerms(null);
      setCustomerAddress(null);
      setSiteAddresses({});
      return;
    }
    api
      .get<{
        name: string;
        paymentTerms: string | null;
        address: string | null;
        contacts: ContactRef[];
        sites: (Option & { address?: string | null; city?: string | null })[];
      }>(`/customers/${customerId}`)
      .then((c) => {
        setContacts(c.contacts);
        setSites(c.sites);
        setCustomerTerms(c.paymentTerms);
        setCustomerAddress(c.address?.trim() || null);
        setSiteAddresses(
          Object.fromEntries(c.sites.map((st) => [st.id, [st.address, st.city].map((p) => (p ?? '').trim()).filter(Boolean).join(', ')])),
        );
        setHeader((h) => {
          if (h.customer?.id !== customerId) return h;
          const next = { ...h };
          if (!h.customer.name) next.customer = { id: customerId, name: c.name };
          // Contacts arrive primary first, so the fallback is the primary one.
          // Only on a new quotation: an existing one keeps the contact it has.
          if (!editing && !h.contactId) {
            const byName = wantContact
              ? c.contacts.find((x) => x.name.trim().toLowerCase() === wantContact.trim().toLowerCase())
              : undefined;
            next.contactId = (byName ?? c.contacts[0])?.id ?? '';
          }
          // "Payment terms default to the customer's own" — until somebody types some.
          if (!termsTouched.current) next.paymentTerms = c.paymentTerms ?? '';
          return next;
        });
      })
      .catch(() => {});
  }, [customerId, wantContact, editing]);

  /*
    A costing chosen before anything was typed in the table previews its
    scope of work as the lines — the same mapping "Fill from costing" writes.
    Once the table has been touched, only the button replaces it.
  */
  const loadCostingLines = useCallback(async (costingIds: string, installation = '') => {
    const rows = await api.get<CostingLine[]>(`/quotations/costing-lines${qs({ costingIds, installation: installation || undefined })}`);
    return rows.map(fromCostingLine);
  }, []);

  /** Every costing chosen, the first first, as the API takes them. */
  const costingIds = [header.costingId, ...header.otherCostingIds].filter(Boolean);
  const costingKey = costingIds.join(',');
  const installationKey = header.installationOnly.filter((cid) => costingIds.includes(cid)).join(',');
  const costingScopes = Object.fromEntries(costingIds.map((cid) => [cid, header.installationOnly.includes(cid) ? 'INSTALLATION' : 'WHOLE']));
  /** "The whole costing" or "Its installation only", for one costing. */
  const scopeSelect = (cid: string) => (
    <select
      aria-label="What this costing counts for"
      value={header.installationOnly.includes(cid) ? 'INSTALLATION' : 'WHOLE'}
      onChange={(e) => {
        const only = e.target.value === 'INSTALLATION';
        setHeader((h) => ({ ...h, installationOnly: only ? [...new Set([...h.installationOnly, cid])] : h.installationOnly.filter((x) => x !== cid) }));
        setDirty(true);
      }}
    >
      <option value="WHOLE">Counts whole — equipment and installation</option>
      <option value="INSTALLATION">Installation only — I quote the equipment on my own lines</option>
    </select>
  );

  useEffect(() => {
    if (editing || !costingKey || linesTouched.current) return;
    let live = true;
    loadCostingLines(costingKey, installationKey)
      .then((filled) => {
        if (!live || linesTouched.current || filled.length === 0) return;
        setLines((prev) => (prev.every(isBlank) ? filled : prev));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [editing, costingKey, installationKey, loadCostingLines]);

  /** The table becomes the costing's scope of work. Throws, so the confirm bar can say why not. */
  async function fillLines() {
    const filled = await loadCostingLines(costingKey, installationKey);
    if (!filled.length) throw new Error('That costing has no scope of work yet — add sections to it first');
    setLines(filled);
    linesTouched.current = true;
    setDirty(true);
  }

  function fillFromCosting() {
    if (!header.costingId) return;
    if (lines.some((l) => !isBlank(l))) {
      confirm.ask({
        title: costingIds.length > 1 ? 'Replace the lines with the costings’ scope of work?' : 'Replace the lines with the costing’s scope of work?',
        body: 'What is in the table now is replaced. Nothing is saved until you press Save.',
        confirmLabel: 'Replace',
        tone: 'primary',
        onConfirm: fillLines,
      });
      return;
    }
    fillLines().catch(setError);
  }

  // The question is about the costing chosen when it was asked: choosing another
  // (or none) withdraws it, as the old in-line question went with the button.
  const closeConfirm = confirm.close;
  useEffect(() => closeConfirm(), [costingKey, closeConfirm]);

  // ── Lines ─────────────────────────────────────────────────────────────────
  function updateLine(key: string, patch: Partial<Line>) {
    linesTouched.current = true;
    setDirty(true);
    setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setErrors((e) => {
      const stale = Object.keys(patch).map((f) => lineField(key, f));
      if (!stale.some((k) => k in e) && !('lines' in e)) return e;
      const next = { ...e };
      for (const k of stale) delete next[k];
      delete next.lines;
      return next;
    });
  }

  function addLine(after?: string, heading = false) {
    const fresh = blankLine(heading);
    linesTouched.current = true;
    setLines((list) => {
      if (!after) return [...list, fresh];
      const at = list.findIndex((l) => l.key === after);
      return [...list.slice(0, at + 1), fresh, ...list.slice(at + 1)];
    });
    setFocusKey(fresh.key);
  }

  function removeLine(key: string) {
    linesTouched.current = true;
    setDirty(true);
    const at = lines.findIndex((l) => l.key === key);
    const rest = lines.filter((l) => l.key !== key);
    const next = rest.length ? rest : [blankLine()];
    setLines(next);
    // The button pressed goes with its row. Keep the keyboard in the table: the
    // line that took its place, else the one above, else the fresh empty row.
    const neighbour = next[Math.min(Math.max(at, 0), next.length - 1)];
    focusAfterRender.current = rest.length ? [lineField(neighbour.key, 'remove')] : [lineField(neighbour.key, 'title')];
  }

  /**
   * SCORO's "Append quote": another quotation's lines, added under these —
   * the starter row and any other empty line give way to them. The keyboard
   * lands on the first line appended.
   */
  function appendLines(items: Item[], from: string) {
    setAppendOpen(false);
    if (!items.length) {
      setError(new Error(`${from} has no lines to append`));
      return;
    }
    const added = linesFromItems(items);
    linesTouched.current = true;
    setDirty(true);
    setLines((list) => [...list.filter((l) => !isBlank(l)), ...added]);
    focusAfterRender.current = [lineField(added[0].key, 'title')];
    toast('ok', `Appended ${added.length} line${added.length === 1 ? '' : 's'} from ${from}`);
  }

  function moveLine(key: string, by: -1 | 1) {
    linesTouched.current = true;
    setDirty(true);
    setLines((list) => {
      const at = list.findIndex((l) => l.key === key);
      const to = at + by;
      if (at < 0 || to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[at], next[to]] = [next[to], next[at]];
      return next;
    });
    // Keep the keyboard on the moved line: the button pressed, or — when the
    // line reached the top or bottom and that button is now disabled — its twin.
    focusAfterRender.current = [lineField(key, by < 0 ? 'up' : 'down'), lineField(key, by < 0 ? 'down' : 'up')];
  }

  useEffect(() => {
    if (!focusKey) return;
    document.getElementById(lineField(focusKey, 'title'))?.focus();
    setFocusKey(null);
  }, [focusKey, lines]);

  /*
    Where the keyboard goes once a reorder or a removal has been drawn — the
    first of these ids that exists and is enabled. Run after the commit rather
    than in a frame callback: a moved row's DOM is re-inserted, which drops
    focus to <body>, and a frame callback is not guaranteed to run after it.
  */
  useLayoutEffect(() => {
    const ids = focusAfterRender.current;
    if (!ids) return;
    focusAfterRender.current = null;
    for (const fid of ids) {
      const el = document.getElementById(fid) as HTMLButtonElement | HTMLInputElement | null;
      if (el && !el.disabled) {
        el.focus();
        return;
      }
    }
  }, [lines]);

  /** A product picked from what was quoted before: its words, unit and price come with it. */
  /** The dropdown's rows for a line: the master, plus the line's own group when it is not on it (an older spelling, or one since deactivated). */
  function groupOptions(current: string): KnownGroup[] {
    return current.trim() && !knownGroupOf(knownGroups, current) ? [...knownGroups, { name: current, description: null, brand: null }] : knownGroups;
  }
  /** Choosing a group fills an empty Brand box with the brand the group carries. */
  function pickGroup(l: Line, name: string) {
    const brand = knownGroupOf(knownGroups, name)?.brand;
    updateLine(l.key, { group: name, ...(brand && !l.brand.trim() ? { brand } : {}) });
  }
  function pickProduct(l: Line, sg: ProductSuggestion) {
    updateLine(l.key, {
      ...partsFromSuggestion(l, sg),
      description: l.description.trim() ? l.description : sg.description,
      unit: sg.unit || l.unit,
      unitPrice: sg.unitPrice != null ? String(sg.unitPrice) : l.unitPrice,
      ...(sg.unitCost != null && l.unitCost.trim() === '' ? { unitCost: String(sg.unitCost) } : {}),
    });
    focusAfterRender.current = [lineField(l.key, 'quantity')];
  }

  // ── Live figures (the server's arithmetic, mirrored) ──────────────────────
  const priced = useMemo(() => lines.filter((l) => !isBlank(l)), [lines]);
  const totals = useMemo(
    () =>
      quotationTotals({
        lines: priced.map(moneyOf),
        discountPct: figure(header.discountPct),
        vatRate,
        vatInclusive: header.vatInclusive,
      }),
    [priced, header.discountPct, header.vatInclusive, vatRate],
  );
  const marginByKey = new Map<string, LineMargin>(priced.map((l, i) => [l.key, totals.lines[i]]));

  // ── Validation and save ───────────────────────────────────────────────────
  function validate(): { errors: Record<string, string>; first: string | null } {
    const found: Record<string, string> = {};
    const order: string[] = [];
    const flag = (key: string, message: string, fieldId = key) => {
      if (found[key]) return;
      found[key] = message;
      order.push(fieldId);
    };
    if (!header.customer) flag('customer', 'Choose the customer, or add them as a new one', 'qe-customer');
    if (header.subject.trim().length < 2) flag('subject', 'Give the quotation a name', 'qe-subject');
    if (!isDayKey(header.dueDate) || daysBetween(issueDate, header.dueDate) < 1) {
      flag('dueDate', 'The due date must be after the date of issue', 'qe-dueDate');
    }
    if (!header.number.trim()) flag('number', 'Give the quotation a number', 'qe-number');
    else if (numberProblem) flag('number', numberProblem, 'qe-number');

    if (!priced.some((l) => !l.isHeading)) flag('lines', 'Add at least one line', lines[0] ? lineField(lines[0].key, 'productType') : 'qe-add-line');
    for (const l of priced) {
      if (l.isHeading) continue;
      // The owner's call (2026-10-08): a quotation cannot proceed with a line that names no product group.
      const groupWrong = groupProblem(l, knownGroups);
      if (groupWrong) flag(lineField(l.key, 'group'), groupWrong);
      if (!productSentence(l) && !l.title.trim() && !l.description.trim()) {
        flag(lineField(l.key, 'productType'), 'Give the line a brand, product type or part number, or a description');
      }
      if (!numberOk(l.quantity)) flag(lineField(l.key, 'quantity'), 'Quantity must be zero or more');
      if (!numberOk(l.unitPrice)) flag(lineField(l.key, 'unitPrice'), 'Price must be zero or more');
      if (l.unitCost.trim() !== '' && !numberOk(l.unitCost)) flag(lineField(l.key, 'unitCost'), 'Cost must be zero or more');
    }
    const disc = Number(header.discountPct || 0);
    if (!Number.isFinite(disc) || disc < 0 || disc > 100) flag('discountPct', 'A discount from 0 to 100%', 'qe-discount');
    if (editing && header.outcome === 'LOST' && header.outcome !== quotation?.outcome && !header.lostReason.trim()) {
      flag('lostReason', 'Say why it was lost — Sales Analytics reports the reasons', 'qe-lostReason');
    }
    return { errors: found, first: order[0] ?? null };
  }

  async function save() {
    const check = validate();
    setErrors(check.errors);
    if (check.first) {
      setError(new Error('Some fields need attention — they are marked below.'));
      document.getElementById(check.first)?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    const validityDays = daysBetween(issueDate, header.dueDate);
    const payloadLines = priced.map(linePayload);
    try {
      if (!editing) {
        const created = await api.post<{ id: string; number: string }>('/quotations', {
          customerId: header.customer!.id,
          contactId: header.contactId || null,
          siteId: header.siteId || null,
          leadId: header.leadId || null,
          costingIds,
          costingScopes,
          subject: upperText(header.subject.trim()),
          // Sent only when it is not the suggestion: otherwise the next free
          // number is issued as the quotation is saved.
          ...(header.number.trim() && header.number.trim() !== preview?.number ? { number: header.number.trim() } : {}),
          expectedClosing: header.expectedClosing || null,
          validityDays,
          notes: header.notes || null,
          terms: header.terms || null,
          prNumber: header.prNumber || null,
          delivery: header.delivery || null,
          paymentTerms: header.paymentTerms || null,
          vatInclusive: header.vatInclusive,
          vatRate: header.vatRate,
          taxKind: header.taxKind,
          hideTotal: header.hideTotal,
          currency: header.currency,
          ...(header.currency !== 'PHP' && Number(header.exchangeRate) > 0 ? { exchangeRate: Number(header.exchangeRate) } : {}),
          ...(header.teamId ? { teamId: header.teamId } : {}),
          discountPct: Number(header.discountPct || 0),
          ...(canPickAuthor && header.ownerId && header.ownerId !== myId ? { ownerId: header.ownerId } : {}),
          lines: payloadLines,
        });
        setDirty(false);
        toast('ok', `Created ${created.number}`);
        navigate(`/g-ops/quotations/${created.id}`, { replace: true });
        // Save sits at the foot of a long page; the quotation opens at its top.
        window.scrollTo(0, 0);
        return;
      }

      // Edit: the lines (atomic, and safe to repeat), then the header.
      const base = `/quotations/${quotation!.id}/revisions/${revision!.id}`;
      await api.put(`${base}/lines`, { lines: payloadLines });
      await api.patch(base, {
        costingIds,
        costingScopes,
        validityDays,
        notes: header.notes || null,
        terms: header.terms || null,
        prNumber: header.prNumber || null,
        delivery: header.delivery || null,
        paymentTerms: header.paymentTerms || null,
        vatInclusive: header.vatInclusive,
        vatRate: header.vatRate,
        taxKind: header.taxKind,
        hideTotal: header.hideTotal,
        discountPct: Number(header.discountPct || 0),
      });
      // The status last: the server checks the same move rules as the
      // quotation page and the board, and a refusal leaves the lines saved.
      const moved = header.outcome !== quotation!.outcome;
      await api.patch(`/quotations/${quotation!.id}`, {
        subject: upperText(header.subject.trim()),
        ...(header.number.trim() !== quotation!.number ? { number: header.number.trim() } : {}),
        expectedClosing: header.expectedClosing || null,
        contactId: header.contactId || null,
        siteId: header.siteId || null,
        ...(header.currency !== quotation!.currency ? { currency: header.currency } : {}),
        ...(header.currency !== 'PHP' && Number(header.exchangeRate) > 0 && Number(header.exchangeRate) !== (quotation!.exchangeRate ?? 0)
          ? { exchangeRate: Number(header.exchangeRate) }
          : {}),
        ...((header.teamId || null) !== (quotation!.team?.id ?? null) ? { teamId: header.teamId || null } : {}),
        ...(moved ? { outcome: header.outcome } : {}),
        ...(moved && header.outcome === 'LOST' ? { lostReason: header.lostReason.trim() } : {}),
      });
      setDirty(false);
      toast('ok', `Saved ${header.number.trim() || quotation!.number}`);
      navigate(`/g-ops/quotations/${quotation!.id}`);
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  // ── What to draw ──────────────────────────────────────────────────────────
  if (loading) return <Loading />;
  if (editing && !quotation) return <ErrorBox error={loadError ?? new Error('Quotation not found')} />;
  if (editing && quotation && quotation.canEdit && !revision) {
    return <QuotationDetailsEditor quotation={quotation} onRevisionRaised={() => setReloadKey((k) => k + 1)} />;
  }
  if (editing && quotation && (!quotation.canEdit || !quotation.canSeeCost)) {
    // The way back is the Shell's line, to the quotation (useBackLink above).
    return (
      <div className="card">
        <h3 className="card-title">{quotation.number} cannot be modified here</h3>
        <p className="muted">
          {!quotation.canEdit
            ? 'Only the author can edit this quotation (or someone who may edit every quotation).'
            : 'Its cost is not visible to you, so its lines cannot be rewritten here.'}
        </p>
      </div>
    );
  }

  const costingOptions = merge(pinnedCostings, costings);
  const leadOptions =
    lead && !leads.some((l) => l.id === lead.id) ? [{ id: lead.id, companyName: lead.companyName }, ...leads] : leads;
  const ownerName = editing ? quotation!.owner.name : (authors.find((a) => a.id === header.ownerId)?.name ?? me?.user.name ?? '');
  const leadWithoutCustomer = !editing && !!lead && !lead.customer;
  const validityDays = isDayKey(header.dueDate) ? daysBetween(issueDate, header.dueDate) : null;

  // SCORO's Status on the Modify page: where the quotation may go from here,
  // by the same rules as the quotation page and the board. Won needs an
  // approved revision; one that became a project stays won. Named by STAGE
  // (2026-10-08) — the word the board and the list use — while the value
  // stays the fine outcome the PATCH takes.
  const jobs = quotation ? quotation.revisions.flatMap((r) => r.jobs ?? []) : [];
  const hasApproved = !!quotation?.revisions.some((r) => r.status === 'APPROVED');
  const current = quotation?.outcome ?? 'OPEN';
  const statusOptions = [
    current,
    ...(current === 'WON' && jobs.length > 0 ? [] : (NEXT_OUTCOMES[current] ?? [])),
  ].map((value) => ({
    value,
    label: `${value === current && quotation?.stageLabel ? quotation.stageLabel : stageLabelFor(value, quotation?.quotationStages)}${value === 'WON' && value !== current && !hasApproved ? ' (needs an approved revision)' : ''}`,
    disabled: value === 'WON' && value !== current && !hasApproved,
  }));
  const wonMove = quotation?.statusHistory ? [...quotation.statusHistory].reverse().find((c) => c.to === 'WON') : undefined;
  const confirmedAt = wonMove?.at ?? quotation?.decidedAt ?? null;

  // The Tax dropdown: the company rate, 8%, 6% (Government) and 0% — and a
  // draft's own snapshot, should Settings have moved since.
  const pctLabel = (r: number) => `${Number((r * 100).toFixed(2))}%`;
  const serverTax: TaxOption[] = (editing ? quotation?.taxOptions : preview?.taxOptions) ?? [
    { key: taxKey(companyRate), rate: companyRate, label: pctLabel(companyRate), taxKind: null },
    { key: taxKey(0), rate: 0, label: '0% (zero-rated)', taxKind: null },
  ];
  const taxOptions = withOwnTax(serverTax, header.vatRate, header.taxKind, 'this draft');

  return (
    <div className="qe">
      <ErrorBox error={error} />
      {duplicateOf && (
        <div className="alert info">
          Copied from <span className="mono">{duplicateOf}</span> — customer, terms and lines. Set the PR
          Number, the enquiry and the costing for this request, then Save; the new number is issued then.
        </div>
      )}
      {leadWithoutCustomer && (
        <div className="alert warn">
          This lead is not linked to a customer yet. Choose the customer below, or open the lead, Modify,
          and pick or add the company first.
        </div>
      )}
      {!editing && preview && preview.usesEmployeeDigits && preview.missingNumber && (
        <div className="alert warn">
          {preview.missingNumber} has no employee number yet, and the quotation number carries it — Save will be
          refused until one is typed on their login (Admin › Users) or their employee record (G-HR › Employees).
        </div>
      )}
      {!editing && preview && preview.usesEmployeeDigits && !preview.linked && !preview.missingNumber && (
        <div className="alert info">
          {header.ownerId === myId ? 'Your account is' : 'That author’s account is'} not linked to an
          employee record, so this number carries 000 where the employee digits would be. HR can link it
          under G-HR › Employees.
        </div>
      )}

      {/*
        One card, as SCORO lays out "Modify quote details": the header in two
        columns with the labels beside the values, the custom fields, the
        lines, the totals beside the cost panel, and Save at both ends.
      */}
      <section className="card qe-card" aria-labelledby="qe-title">
        <div className="qe-head">
          <div>
            <h1 id="qe-title" className="qe-heading">
              {editing ? `Modify quotation ${quotation!.number}` : 'New quotation'}
            </h1>
            <p className="faint qe-lead">
              {editing
                ? revision!.importedUnchanged
                  ? `Draft revision ${revision!.revision}, as imported from SCORO. Saving a change means it goes through approval like any other quotation.`
                  : `Draft revision ${revision!.revision}. Nothing changes until you save.`
                : 'Nothing is saved — and no number is used — until you press Save.'}
            </p>
          </div>
          <div className="row qe-actions">
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>

        {confirm.bar}

        <div className="qe-header qe-rows">
          <div className="qe-col">
            <NumberField
              value={header.number}
              error={errors.number ?? numberProblem ?? undefined}
              suggestion={editing ? null : (preview?.number ?? null)}
              lastNumber={editing ? null : (preview?.lastNumber ?? null)}
              revision={editing && revision!.revision > 0 ? revision!.revision : null}
              editing={editing}
              onChange={(v) => {
                numberTouched.current = true;
                set('number', v);
              }}
            />
            <Static label="Date of issue">{formatDate(parseDay(issueDate))}</Static>

            {/* SCORO puts the contact beside the customer, on the same line. */}
            {editing ? (
              <Static label="Customer">
                <div className="qe-client">
                  <Link to={`/g-ops/customers/${quotation!.customer.id}`}>{quotation!.customer.name}</Link>
                  <ContactPicker
                    customerId={quotation!.customer.id}
                    contacts={contacts}
                    value={header.contactId}
                    onChange={(v) => set('contactId', v)}
                    onAdded={(c) => setContacts((cs) => [...cs, c])}
                    onError={setError}
                  />
                </div>
              </Static>
            ) : (
              <LooseField label="Customer" htmlFor="qe-customer" required error={errors.customer}>
                <div className="qe-client">
                  <CustomerPicker
                    inputId="qe-customer"
                    value={header.customer}
                    invalid={!!errors.customer}
                    describedBy={errors.customer ? 'qe-customer-error' : undefined}
                    autoFocus={!preset.leadId && !preset.costingId && !preset.customerId && !preset.duplicate}
                    onError={setError}
                    onChange={(c) => {
                      setHeader((h) => ({ ...h, customer: c, contactId: '', siteId: '' }));
                      setWantContact(null);
                      setDirty(true);
                      setErrors((e) => {
                        const next = { ...e };
                        delete next.customer;
                        return next;
                      });
                    }}
                  />
                  <ContactPicker
                    customerId={header.customer?.id ?? null}
                    contacts={contacts}
                    value={header.contactId}
                    onChange={(v) => set('contactId', v)}
                    onAdded={(c) => setContacts((cs) => [...cs, c])}
                    onError={setError}
                  />
                </div>
              </LooseField>
            )}
            {header.customer &&
              // The customer's own address prints; a site, when one is chosen, prints instead (2026-10-11).
              (sites.length > 0 ? (
                <Field
                  label="Address"
                  hint={
                    (header.siteId ? siteAddresses[header.siteId] : customerAddress) ||
                    (header.siteId ? 'This site has no address' : 'No address on the customer yet — add one on the customer')
                  }
                >
                  <SearchSelect value={header.siteId} onChange={(e) => set('siteId', e.target.value)}>
                    <option value="">The customer’s address</option>
                    {sites.map((st) => (
                      <option key={st.id} value={st.id}>
                        Site: {st.name}
                      </option>
                    ))}
                  </SearchSelect>
                </Field>
              ) : (
                <Static label="Address">
                  {customerAddress ?? <span className="faint">No address on the customer yet — add one on the customer</span>}
                </Static>
              ))}
            <Field label="Quote name" required error={errors.subject}>
              <MemoryInput
                source={QUOTATION_MEMORY}
                field="subject"
                id="qe-subject"
                className="caps-input"
                value={header.subject}
                autoFocus={!!(preset.leadId || preset.costingId || preset.customerId || preset.duplicate) && !editing}
                onChange={(e) => set('subject', e.target.value)}
              />
            </Field>
            {canPickAuthor ? (
              <Field
                label="Author"
                hint={
                  header.ownerId && header.ownerId !== myId
                    ? 'Raised in their name: they are asked to acknowledge it before it can be sent for approval or to the customer'
                    : 'Their employee digits go into the number, and only they, their team leader or sales manager, or the CEO can edit it'
                }
                htmlFor="qe-author"
              >
                {/* You are always offered, even when you do not hold the create right yourself. */}
                <PersonSelect
                  id="qe-author"
                  value={header.ownerId}
                  onChange={(v) => set('ownerId', v)}
                  people={authors}
                  current={me ? { id: myId, name: me.user.name } : null}
                  required
                />
              </Field>
            ) : (
              <Static label="Author">{ownerName}</Static>
            )}
            <Field label="Comment" hint="Printed under Notes on the quotation">
              <MemoryInput multiline source={QUOTATION_MEMORY} field="notes" rows={3} value={header.notes} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </div>

          <div className="qe-col">
            <Field
              label="Due date"
              required
              error={errors.dueDate}
              hint={validityDays && validityDays > 0 ? `Valid for ${validityDays} day${validityDays === 1 ? '' : 's'} from the date of issue` : undefined}
            >
              <input
                id="qe-dueDate"
                type="date"
                min={addDays(issueDate, 1)}
                value={header.dueDate}
                onChange={(e) => set('dueDate', e.target.value)}
              />
            </Field>
            <Field label="Estimated closing date" hint="When you expect the decision — the pipeline forecast reads it">
              <input
                type="date"
                value={header.expectedClosing}
                onChange={(e) => set('expectedClosing', e.target.value)}
              />
            </Field>
            <Field
              label="Team"
              hint="The team this quotation and its sales orders count under — the team cards, the Team view and the forecast. It starts as the author's team."
            >
              <select
                id="qe-team"
                value={header.teamId}
                onChange={(e) => {
                  teamTouched.current = true;
                  set('teamId', e.target.value);
                }}
              >
                <option value="">— the author's team —</option>
                {teams
                  .filter((t) => t.isActive !== false || t.id === header.teamId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} — {t.name}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Currency" hint="Every figure on this quotation is in it — nothing is converted">
              <select
                id="qe-currency"
                value={currency}
                onChange={(e) => {
                  set('currency', e.target.value);
                  // A new currency starts from the rate Settings keep for it.
                  const r = settingsRates[e.target.value];
                  set('exchangeRate', e.target.value === 'PHP' || !r ? '' : String(r));
                }}
              >
                {currencyOptions.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            {currency !== 'PHP' && (
              <Field
                label={`Rate to PHP`}
                hint={`Pesos per 1 ${currency} — the lists, the board and the forecast add this quotation at it. The quotation itself stays in ${currency}.`}
              >
                <NumberInput kind="decimal" min={0} value={header.exchangeRate} onChange={(e) => set('exchangeRate', e.target.value)} />
              </Field>
            )}
            {editing ? (
              <Field
                label="Status"
                hint={
                  quotation && quotation.canMove === false
                    ? 'Moved by its owner, their Team Leader or Sales Manager, the CEO or the System Administrator'
                    : statusOptions.length > 1
                    ? 'Applied when you save — it moves the lead too, so the pipeline stays honest'
                    : current === 'WON' && jobs.length > 0
                      ? 'It became a project, so it stays won'
                      : undefined
                }
              >
                <select
                  id="qe-outcome"
                  value={header.outcome}
                  disabled={statusOptions.length <= 1 || quotation?.canMove === false}
                  onChange={(e) => set('outcome', e.target.value)}
                >
                  {statusOptions.map((o) => (
                    <option key={o.value} value={o.value} disabled={o.disabled}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Static label="Status">
                <StatusBadge status={stageKeyFor('OPEN')} extra={STAGE_TONES} label={stageLabelFor('OPEN')} />{' '}
                <span className="faint">— it moves once the quotation is saved</span>
              </Static>
            )}
            {editing && header.outcome === 'LOST' && current !== 'LOST' && (
              <Field label="Why it was lost" required error={errors.lostReason} hint="Sales Analytics reports the reasons">
                <MemoryInput
                  multiline
                  source={QUOTATION_MEMORY}
                  field="lostReason"
                  id="qe-lostReason"
                  rows={2}
                  value={header.lostReason}
                  onChange={(e) => set('lostReason', e.target.value)}
                />
              </Field>
            )}
            {editing && current === 'WON' && (
              <Static label="Date confirmed">
                {confirmedAt ? formatDateTime(confirmedAt) : <span className="faint">—</span>}
                {wonMove?.by ? <span className="faint"> · {wonMove.by.name}</span> : null}
              </Static>
            )}
            {editing && (
              <Static label="Project">
                {jobs.length > 0 ? (
                  jobs.map((j, i) => (
                    <span key={j.id}>
                      {i > 0 && ', '}
                      <Link to={`/g-ops/projects/${j.id}`} className="mono">
                        {j.number}
                      </Link>{' '}
                      {j.name}
                    </span>
                  ))
                ) : (
                  <span className="faint">Created from the quotation page once it is won</span>
                )}
              </Static>
            )}
            {editing ? (
              <Static label="Lead">
                {quotation!.lead ? (
                  <Link to={`/g-ops/leads/${quotation!.lead.id}`}>
                    {quotation!.lead.number} — {quotation!.lead.companyName}
                  </Link>
                ) : (
                  <span className="faint">—</span>
                )}
              </Static>
            ) : (
              leadOptions.length > 0 && (
                <Field
                  label="Lead"
                  hint="Keeps the lead's status in step with this quotation, fills in the rest, and adds every costing made for it"
                >
                  <SearchSelect
                    value={header.leadId}
                    onChange={(e) => {
                      const leadId = e.target.value;
                      set('leadId', leadId);
                      void adoptLead(leadId);
                    }}
                  >
                    <option value="">— none —</option>
                    {leadOptions.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.companyName}
                      </option>
                    ))}
                  </SearchSelect>
                </Field>
              )
            )}
            <Field label="Costing" hint="Links the pricing to what you estimated; its scope of work can fill the lines">
              <SearchSelect
                value={header.costingId}
                onChange={(e) => {
                  const first = e.target.value;
                  // No first costing, no others; the others never repeat the first.
                  setHeader((h) => ({ ...h, costingId: first, otherCostingIds: first ? h.otherCostingIds.filter((x) => x !== first) : [] }));
                  setDirty(true);
                }}
              >
                <option value="">— none yet —</option>
                {costingOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.number} — {c.title}
                  </option>
                ))}
              </SearchSelect>
            </Field>
            {header.costingId && (
              <Field
                label="It counts for"
                hint="Never printed. Installation only: the costing gives one installation line, and a project built from it budgets only that part"
              >
                {scopeSelect(header.costingId)}
              </Field>
            )}
            {/* A second (third…) costing, 2026-10-19: its scope follows the first's, under a subheading each. */}
            {header.costingId &&
              header.otherCostingIds.map((cid, i) => {
                const c = costingOptions.find((o) => o.id === cid);
                return (
                  <Field key={cid} label={`Costing ${i + 2}`}>
                    <div className="row">
                      <span>{c ? `${c.number} — ${c.title}` : 'A costing'}</span>
                      {scopeSelect(cid)}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setHeader((h) => ({ ...h, otherCostingIds: h.otherCostingIds.filter((x) => x !== cid) }));
                          setDirty(true);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </Field>
                );
              })}
            {header.costingId && costingOptions.some((c) => !costingIds.includes(c.id)) && (
              <Field label="Another costing" hint="When the work was costed in two (or more) costings — the quotation takes them all">
                <select
                  value=""
                  onChange={(e) => {
                    const add = e.target.value;
                    if (!add) return;
                    setHeader((h) => ({ ...h, otherCostingIds: [...h.otherCostingIds, add] }));
                    setDirty(true);
                  }}
                >
                  <option value="">+ Add another costing</option>
                  {costingOptions
                    .filter((c) => !costingIds.includes(c.id))
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.number} — {c.title}
                      </option>
                    ))}
                </select>
              </Field>
            )}
          </div>
        </div>

        {/* SCORO's custom fields: PR Number beside Delivery, Payment Terms under. */}
        <div className="qe-terms qe-rows">
          <Field label="PR Number" hint="The customer's purchase request reference">
            <input value={header.prNumber} onChange={(e) => set('prNumber', e.target.value)} />
          </Field>
          <Field label="Delivery" hint="e.g. 4 to 6 weeks upon receipt of PO">
            <MemoryInput source={QUOTATION_MEMORY} field="delivery" value={header.delivery} onChange={(e) => set('delivery', e.target.value)} />
          </Field>
          <Field
            label="Payment Terms"
            hint={customerTerms ? `The customer's usual: ${customerTerms}` : undefined}
          >
            <MemoryInput
              source={QUOTATION_MEMORY}
              field="paymentTerms"
              value={header.paymentTerms}
              onChange={(e) => {
                termsTouched.current = true;
                set('paymentTerms', e.target.value);
              }}
            />
          </Field>
          <Field label="Terms and conditions">
            <MemoryInput multiline source={QUOTATION_MEMORY} field="terms" rows={3} value={header.terms} onChange={(e) => set('terms', e.target.value)} />
          </Field>
        </div>

        {/* ── Lines ── */}
        <h2 className="visually-hidden">Lines</h2>
        {errors.lines && (
          <div className="alert error" role="alert">
            {errors.lines}
          </div>
        )}

        {/*
          SCORO's "Modify quote" lines: one row per line — group, the product
          over its description, quantity beside unit, price, amount (the grey
          with-tax figure under it), and, for whoever may see cost, the cost and
          who carries it, then the margin, on the same row. The product and its
          description take whatever width the fixed columns leave. A subheading
          is one wide row.
        */}
        <div className="table-wrap qe-table-wrap">
          <table className={`data qe-lines${showCost ? '' : ' qe-lines-nocost'}`}>
            <thead>
              <tr>
                <th className="qe-col-move">
                  <span className="visually-hidden">Order</span>
                </th>
                <th className="qe-col-group">Group</th>
                <th className="qe-col-product">Brand | Prod. | Part No.</th>
                <th className="qe-col-qty">Quantity | Unit</th>
                <th className="qe-col-price right">Unit price</th>
                <th className="qe-col-amount right">Amount</th>
                {showCost && <th className="qe-col-cost">Cost and provider info</th>}
                {showCost && <th className="qe-col-margin right">Margin</th>}
                <th className="qe-col-remove">
                  <span className="visually-hidden">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const n = i + 1;
                const m = marginByKey.get(l.key);
                const last = i === lines.length - 1;
                const err = (f: string) => errors[lineField(l.key, f)];
                const amount = m?.amount ?? 0;
                const what = l.isHeading ? `subheading ${n}` : `line ${n}`;
                const moveCell = (
                  <td className="qe-col-move">
                    <div className="qe-move">
                      <span className="mono faint">{n}</span>
                      <button
                        type="button"
                        id={lineField(l.key, 'up')}
                        className="btn btn-sm btn-icon btn-ghost"
                        aria-label={`Move ${what} up`}
                        disabled={i === 0}
                        onClick={() => moveLine(l.key, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        id={lineField(l.key, 'down')}
                        className="btn btn-sm btn-icon btn-ghost"
                        aria-label={`Move ${what} down`}
                        disabled={last}
                        onClick={() => moveLine(l.key, 1)}
                      >
                        ↓
                      </button>
                    </div>
                  </td>
                );
                const removeCell = (
                  <td className="qe-col-remove">
                    <button
                      type="button"
                      id={lineField(l.key, 'remove')}
                      className="btn btn-sm btn-icon"
                      title="Remove"
                      aria-label={`Remove ${what}`}
                      onClick={() => removeLine(l.key)}
                    >
                      ✕
                    </button>
                  </td>
                );
                if (l.isHeading) {
                  return (
                    <tr key={l.key} id={`line-${n}`} className="qe-line-heading">
                      {moveCell}
                      <td colSpan={showCost ? 7 : 5}>
                        <input
                          id={lineField(l.key, 'title')}
                          className="qe-heading-input"
                          aria-label={`Subheading ${n}`}
                          placeholder="Subheading — e.g. General Requirements"
                          value={l.title}
                          aria-invalid={err('title') ? true : undefined}
                          onChange={(e) => updateLine(l.key, { title: e.target.value })}
                        />
                        <CellError message={err('title')} />
                      </td>
                      {removeCell}
                    </tr>
                  );
                }
                return (
                  <tr key={l.key} id={`line-${n}`}>
                    {moveCell}
                    <td>
                      <select
                        id={lineField(l.key, 'group')}
                        className="qe-group-select"
                        aria-label={`Line ${n} group`}
                        aria-invalid={err('group') ? true : undefined}
                        value={knownGroupOf(knownGroups, l.group)?.name ?? l.group}
                        onChange={(e) => pickGroup(l, e.target.value)}
                      >
                        <option value="">— choose —</option>
                        {groupOptions(l.group).map((g) => (
                          <option key={g.name} value={g.name}>
                            {g.name}
                            {knownGroupOf(knownGroups, g.name) ? '' : ' — not on the list'}
                          </option>
                        ))}
                      </select>
                      {knownGroupOf(knownGroups, l.group)?.description && (
                        <span className="qe-group-hint">{knownGroupOf(knownGroups, l.group)?.description}</span>
                      )}
                      <CellError message={err('group')} />
                    </td>
                    <td>
                      <ProductCells
                        line={l}
                        n={n}
                        invalid={!!err('productType')}
                        describedBy={err('productType') ? `${lineField(l.key, 'productType')}-error` : undefined}
                        onChange={(patch) => updateLine(l.key, patch)}
                        onPick={(sg) => pickProduct(l, sg)}
                      />
                      <DescriptionBox line={l} n={n} source={QUOTATION_MEMORY} onChange={(v) => updateLine(l.key, { description: v })} />
                      <CellError id={`${lineField(l.key, 'productType')}-error`} message={err('productType')} />
                    </td>
                    <td>
                      {/* Quantity and unit side by side, as SCORO sets them. */}
                      <div className="qe-qty">
                        <NumberInput
                          kind="quantity"
                          id={lineField(l.key, 'quantity')}
                          className="qe-num"
                          min={0}
                          step="any"
                          aria-label={`Line ${n} quantity`}
                          value={l.quantity}
                          aria-invalid={err('quantity') ? true : undefined}
                          onChange={(e) => updateLine(l.key, { quantity: e.target.value })}
                        />
                        <UnitBox line={l} n={n} source={QUOTATION_MEMORY} onChange={(v) => updateLine(l.key, { unit: v })} />
                      </div>
                      <CellError message={err('quantity')} />
                    </td>
                    <td>
                      <NumberInput
                        kind="money"
                        id={lineField(l.key, 'unitPrice')}
                        className="qe-num"
                        min={0}
                        step="0.01"
                        aria-label={`Line ${n} unit price`}
                        value={l.unitPrice}
                        aria-invalid={err('unitPrice') ? true : undefined}
                        onChange={(e) => updateLine(l.key, { unitPrice: e.target.value })}
                        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                          // Enter on the last row's price starts the next line.
                          if (e.key === 'Enter' && last) {
                            e.preventDefault();
                            addLine(l.key);
                          }
                        }}
                      />
                      <CellError message={err('unitPrice')} />
                    </td>
                    <td className="right mono">
                      {formatMoney(amount, currency)}
                      {/* SCORO's grey figure under the amount: the same line with the tax on. */}
                      {!header.vatInclusive && header.vatRate > 0 && amount > 0 && (
                        <div className="faint qe-with-vat" title={`With ${pctLabel(header.vatRate)} VAT`}>
                          <span className="visually-hidden">With VAT: </span>
                          {formatMoney(withTax(amount, header.vatRate), currency)}
                        </div>
                      )}
                    </td>
                    {showCost && (
                      <td>
                        <CostCell
                          line={l}
                          n={n}
                          costError={err('unitCost')}
                          amount={m?.costAmount ?? null}
                          currency={currency}
                          onChange={(patch) => updateLine(l.key, patch)}
                        />
                      </td>
                    )}
                    {showCost && (
                      <td className="right mono">
                        {m?.netMargin == null ? (
                          <span className="faint">—</span>
                        ) : (
                          <>
                            <div className={m.netMargin < 0 ? 'quote-negative' : undefined}>{formatMoney(m.netMargin, currency)}</div>
                            <div className="faint">{pct(m.netMarginPct)}</div>
                          </>
                        )}
                      </td>
                    )}
                    {removeCell}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* SCORO's buttons under the lines, in SCORO's order. */}
        <div className="row qe-line-actions">
          <button type="button" className="btn btn-sm" onClick={() => addLine(undefined, true)}>
            + Add subheading
          </button>
          <button type="button" id="qe-add-line" className="btn btn-sm" onClick={() => addLine()}>
            + Add row
          </button>
          <button type="button" className="btn btn-sm" aria-expanded={appendOpen} onClick={() => setAppendOpen((v) => !v)}>
            + Append quote
          </button>
          {header.costingId && (
            <button type="button" className="btn btn-sm" onClick={fillFromCosting}>
              Fill from costing
            </button>
          )}
        </div>
        {appendOpen && <AppendQuotePanel excludeId={quotation?.id} onClose={() => setAppendOpen(false)} onPick={appendLines} />}
        <p className="faint sales-hint">
          Every priced line needs a product group. Brand, product type and part number print as one line — type a part number and pick
          from what was quoted before. Enter on the last line’s price adds a line; empty lines are left out when you save. A subheading
          prints as a heading over its lines; a group does not, unless the PDF layout has a Group column.
          {showCost ? ' Cost, provider and margin are internal — never printed.' : ''}
        </p>

        {/* ── Totals and the cost panel ── */}
        <div className={`quote-summary${showCost && priced.length > 0 ? '' : ' quote-summary-single'}`}>
          <div>
            <dl className="quote-totals" aria-label="Totals">
              <div>
                <dt>Subtotal</dt>
                <dd className="mono">{formatMoney(totals.subtotal, currency)}</dd>
              </div>
              <div>
                <dt>
                  <label className="quote-discount" htmlFor="qe-discount">
                    Discount
                    <NumberInput
                      kind="percent"
                      id="qe-discount"
                      min={0}
                      max={100}
                      step="any"
                      value={header.discountPct}
                      aria-invalid={errors.discountPct ? true : undefined}
                      onChange={(e) => set('discountPct', e.target.value)}
                    />
                    %
                    <button
                      type="button"
                      className={`btn btn-sm${calcOpen ? ' is-on' : ''}`}
                      aria-label="Discount calculator — set the sum you want"
                      title="Discount calculator — set the sum you want"
                      aria-expanded={calcOpen}
                      onClick={() => setCalcOpen((o) => !o)}
                    >
                      Σ
                    </button>
                  </label>
                </dt>
                <dd className="mono">
                  {totals.discountAmount > 0 ? `−${formatMoney(totals.discountAmount, currency)}` : formatMoney(0, currency)}
                </dd>
              </div>
              <div>
                <dt>Sum without tax</dt>
                <dd className="mono">{formatMoney(totals.netOfTax, currency)}</dd>
              </div>
              <div>
                <dt>
                  <label className="quote-discount" htmlFor="qe-tax">
                    {header.vatInclusive ? 'Tax included' : 'Tax'}
                    <select
                      id="qe-tax"
                      value={taxKey(header.vatRate, header.taxKind)}
                      aria-describedby="qe-tax-hint"
                      onChange={(e) => {
                        const picked = taxOptions.find((o) => o.key === e.target.value);
                        if (!picked) return;
                        vatTouched.current = true;
                        set('vatRate', picked.rate);
                        set('taxKind', picked.taxKind);
                      }}
                    >
                      {taxOptions.map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </dt>
                <dd className="mono">{formatMoney(totals.vatAmount, currency)}</dd>
              </div>
              <div className="quote-totals-grand">
                <dt>Total</dt>
                <dd className="mono">{formatMoney(totals.total, currency)}</dd>
              </div>
            </dl>
            {calcOpen && (
              <DiscountCalculator
                subtotal={totals.subtotal}
                vatRate={vatRate}
                vatInclusive={header.vatInclusive}
                currency={currency}
                onInsert={(v) => {
                  set('discountPct', v);
                  setCalcOpen(false);
                }}
                onClose={() => setCalcOpen(false)}
              />
            )}
            <p id="qe-tax-hint" className="faint sales-hint">
              6% is for a government customer; 0% for a zero-rated sale — a PEZA or BOI-registered customer, or an export; 0% DR sale only prints as
              such on the paper.
            </p>
            {errors.discountPct && <CellError message={errors.discountPct} />}
            <Checkbox
              checked={header.vatInclusive}
              onChange={(v) => set('vatInclusive', v)}
              label="Prices are VAT inclusive — the tax is backed out rather than added on"
            />
            <Checkbox
              checked={header.hideTotal}
              onChange={(v) => set('hideTotal', v)}
              label="Hide total — the PDF prints the lines and their prices, without the totals"
            />
          </div>
          {showCost && priced.length > 0 && <CostPanelBlock panel={totals.cost} currency={currency} />}
        </div>

        <div className="row qe-foot">
          <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </section>
    </div>
  );
}

function merge<T extends { id: string }>(pinned: T[], list: T[]) {
  const seen = new Set<string>();
  return [...pinned, ...list].filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}

/**
 * SCORO's "Append quote", in the page: find another quotation and its newest
 * revision's lines are added under these. The search is the quotation list's
 * own, so it finds only what this person may read, and a line's cost comes
 * along only where the server sends it to them. The sales order editor opens
 * the same panel (2026-10-09, the owner's call: "add also add button in
 * sales order").
 */
export function AppendQuotePanel({
  excludeId,
  onClose,
  onPick,
}: {
  excludeId?: string;
  onClose: () => void;
  onPick: (items: Item[], from: string) => void;
}) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<QuotationListRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .get<{ rows: QuotationListRow[] }>(`/quotations${qs({ search: text.trim() || undefined, pageSize: 8 })}`)
        .then((r) => setRows(r.rows.filter((q) => q.id !== excludeId)))
        .catch(setError);
    }, 250);
    return () => clearTimeout(t);
  }, [text, excludeId]);

  async function pick(id: string) {
    setBusy(true);
    setError(null);
    try {
      const q = await api.get<QuotationDetail>(`/quotations/${id}`);
      const src = q.revisions[0];
      onPick(src?.items ?? [], src && src.revision > 0 ? `${q.number} R${src.revision}` : q.number);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <section className="qe-append" aria-label="Append quote">
      <div className="row qe-append-head">
        <label htmlFor="qe-append-find" className="qe-append-title">
          Append another quotation’s lines
        </label>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <ErrorBox error={error} />
      <input
        id="qe-append-find"
        autoFocus
        placeholder="Find by number, name or customer"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      />
      {rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="faint">No quotation matches.</p>
      ) : (
        <ul className="qe-append-list">
          {rows.map((q) => (
            <li key={q.id}>
              <button type="button" className="qe-append-item" disabled={busy} onClick={() => void pick(q.id)}>
                <span className="mono">{q.number}</span>
                <span className="qe-append-name">{q.subject}</span>
                <span className="faint">
                  {q.customer.name}
                  {q.latest ? ` · ${formatMoney(q.latest.total)}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Search-as-you-type for who carries a cost. Names come from
 * `/quotations/providers`, which the sales role may read without the supplier
 * master permission.
 */
/**
 * The quote number: the next free one in the author's series, suggested and
 * already filled in — or typed by hand. A number another quotation already
 * uses is said beside the box as it is typed, and Save refuses it; "Use the
 * suggested number" puts it back.
 */
function NumberField({
  value,
  error,
  suggestion,
  lastNumber,
  revision,
  editing,
  onChange,
}: {
  value: string;
  error?: string;
  suggestion: string | null;
  lastNumber: string | null;
  revision: number | null;
  editing: boolean;
  onChange: (v: string) => void;
}) {
  // A typed number moves its series (2026-10-10, the owner's call: "remember
  // the manual edit, start there from the last edit"), and the hint says so.
  const hint = editing
    ? 'Changing it renumbers this quotation, and the series continues from the new number; a number already used is refused.'
    : suggestion
      ? `Suggested: the next in your series${lastNumber ? ` after ${lastNumber}` : ''}. Type another if you need to — the series continues from it.`
      : 'The next in your series is filled in when it loads.';
  return (
    <div className={`field${error ? ' invalid' : ''}`}>
      <label htmlFor="qe-number">
        Quote No.
        <span className="req" aria-hidden="true">
          *
        </span>
      </label>
      <div>
        <div className="row qe-number">
          <input
            id="qe-number"
            className="mono"
            value={value}
            maxLength={40}
            autoComplete="off"
            aria-invalid={error ? true : undefined}
            aria-describedby="qe-number-hint"
            onChange={(e) => onChange(e.target.value.trim())}
          />
          {revision !== null && <span className="mono faint">R{revision}</span>}
          {!editing && suggestion && value !== suggestion && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onChange(suggestion)}>
              Use {suggestion}
            </button>
          )}
        </div>
        <div className="hint" id="qe-number-hint">
          {hint}
        </div>
        {error && (
          <div className="field-error">
            <Icon name="alert" size={14} className="field-error-icon" />
            {error}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Modify, once no revision is a draft: the quotation's own details — number,
 * name, contact, site, closing date and status — on the page, with the sent
 * revision's lines, prices, terms and tax left exactly as they were sent. To
 * change those, a new revision is raised right here and the full editor opens
 * on it.
 */
function QuotationDetailsEditor({ quotation, onRevisionRaised }: { quotation: QuotationDetail; onRevisionRaised: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  /** "Pull it back?" asks in the bar under the editor's head. */
  const confirm = useConfirm();
  const latest = quotation.revisions[0] ?? null;
  const [initial] = useState(() => ({
    number: quotation.number,
    subject: quotation.subject,
    contactId: quotation.contact?.id ?? '',
    siteId: quotation.site?.id ?? '',
    expectedClosing: quotation.expectedClosing?.slice(0, 10) ?? '',
    outcome: quotation.outcome,
    lostReason: quotation.lostReason ?? '',
  }));
  const [form, setForm] = useState(initial);
  const [contacts, setContacts] = useState<ContactRef[]>([]);
  const [sites, setSites] = useState<Option[]>([]);
  const [numberProblem, setNumberProblem] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Leaving with changes typed asks first (Back is the Shell's line, to the quotation).
  useUnsavedChanges(JSON.stringify(form) !== JSON.stringify(initial));

  useEffect(() => {
    api
      .get<{ contacts: ContactRef[]; sites: Option[] }>(`/customers/${quotation.customer.id}`)
      .then((c) => {
        setContacts(c.contacts);
        setSites(c.sites);
      })
      .catch(() => {});
  }, [quotation.customer.id]);

  useEffect(() => {
    const n = form.number.trim();
    if (!n || n === quotation.number) {
      setNumberProblem(null);
      return;
    }
    if (!NUMBER_RX.test(n)) {
      setNumberProblem('Letters, digits and - / _ . only — up to 40 characters');
      return;
    }
    const t = setTimeout(() => {
      api
        .get<{ available: boolean; message: string | null }>(`/quotations/number-available${qs({ number: n, excludeId: quotation.id })}`)
        .then((r) => setNumberProblem(r.available ? null : r.message))
        .catch(() => setNumberProblem(null));
    }, 350);
    return () => clearTimeout(t);
  }, [form.number, quotation.id, quotation.number]);

  const jobs = quotation.revisions.flatMap((r) => r.jobs ?? []);
  const hasApproved = quotation.revisions.some((r) => r.status === 'APPROVED');
  const current = quotation.outcome;
  // Named by stage (2026-10-08), the value the fine outcome the PATCH takes.
  const statusOptions = [current, ...(current === 'WON' && jobs.length > 0 ? [] : (NEXT_OUTCOMES[current] ?? []))].map((value) => ({
    value,
    label: `${value === current && quotation.stageLabel ? quotation.stageLabel : stageLabelFor(value, quotation.quotationStages)}${value === 'WON' && value !== current && !hasApproved ? ' (needs an approved revision)' : ''}`,
    disabled: value === 'WON' && value !== current && !hasApproved,
  }));

  async function save() {
    if (!form.number.trim() || numberProblem) {
      setError(new Error(numberProblem ?? 'Give the quotation a number'));
      return;
    }
    if (form.subject.trim().length < 2) {
      setError(new Error('Give the quotation a name'));
      return;
    }
    if (form.outcome === 'LOST' && current !== 'LOST' && !form.lostReason.trim()) {
      setError(new Error('Say why it was lost — Sales Analytics reports the reasons'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const moved = form.outcome !== current;
      await api.patch(`/quotations/${quotation.id}`, {
        ...(form.number.trim() !== quotation.number ? { number: form.number.trim() } : {}),
        subject: upperText(form.subject.trim()),
        contactId: form.contactId || null,
        siteId: form.siteId || null,
        expectedClosing: form.expectedClosing || null,
        ...(moved ? { outcome: form.outcome } : {}),
        ...(moved && form.outcome === 'LOST' ? { lostReason: form.lostReason.trim() } : {}),
      });
      toast('ok', `Saved ${form.number.trim()}`);
      navigate(`/g-ops/quotations/${quotation.id}`);
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  /*
    An APPROVED revision the customer has not been sent yet is usually better
    pulled back to draft than raised again (help ticket GT-HT-2026-0010:
    "modify without reflecting as R1"): the engine's one reopen path, offered
    here only when `GET /approvals/history` says `canReopen` — the same test
    the Approval panel reads, with the module's own refusals (won, booked,
    built on) said in the bar.
  */
  const [canReopen, setCanReopen] = useState(false);
  useEffect(() => {
    if (latest?.status !== 'APPROVED') return;
    api
      .get<{ status: string; canReopen?: boolean }[]>(`/approvals/history/quotation/${latest.id}`)
      .then((rows) => setCanReopen(!!rows[0]?.canReopen))
      .catch(() => {});
  }, [latest?.id, latest?.status]);

  async function reopenApproved(reason: string) {
    if (!latest) return;
    await api.post(`/approvals/reopen/quotation/${latest.id}`, { reason: reason.trim() });
    toast('ok', `R${latest.revision} pulled back to draft — its lines are ready to change`);
    onRevisionRaised();
  }

  async function raiseRevision() {
    setBusy(true);
    try {
      await api.post(`/quotations/${quotation.id}/revisions`);
      toast('ok', 'New revision raised — its lines are ready to change');
      onRevisionRaised();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  /*
    A revision with the approver can be pulled back to draft (the owner's
    call): the author spotted something and must get to it before the approver
    does. The withdrawal tells the approvers, and the page reloads straight
    into the full editor — same revision number, nothing the customer saw.
    Asked in the confirm bar, which shows a refusal and stays open.
  */
  async function pullBack() {
    if (!latest) return;
    await api.post(`/quotations/${quotation.id}/revisions/${latest.id}/withdraw`);
    toast('ok', `R${latest.revision} pulled back to draft — its lines are ready to change`);
    onRevisionRaised();
  }

  return (
    <div className="qe">
      <section className="card qe-card" aria-labelledby="qe-details-title">
        <div className="qe-head">
          <div>
            <h1 id="qe-details-title" className="qe-heading">
              Modify quotation {quotation.number}
            </h1>
            <p className="faint qe-lead">Nothing changes until you save.</p>
          </div>
          <div className="row qe-actions">
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
        {confirm.bar}
        <ErrorBox error={error} />
        {latest && (
          <div className="alert info row qe-locked">
            <span>
              R{latest.revision} is {latest.status.toLowerCase().replace(/_/g, ' ')}: its lines, prices, terms and tax are
              what the customer was sent, and stay as they are.
            </span>
            {latest.status === 'APPROVED' && canReopen && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  confirm.ask({
                    title: `Pull R${latest.revision} back to draft?`,
                    body: `Its approval is undone and R${latest.revision} goes through approval again once you submit it — no new revision number. Raise a new revision instead if the customer already has R${latest.revision}.`,
                    confirmLabel: `Pull R${latest.revision} back`,
                    tone: 'primary',
                    reason: 'required',
                    reasonLabel: 'Why?',
                    onConfirm: reopenApproved,
                  })
                }
              >
                Pull R{latest.revision} back and edit
              </button>
            )}
            {latest.status !== 'PENDING_APPROVAL' && (
              <button type="button" className="btn btn-sm" onClick={() => void raiseRevision()} disabled={busy}>
                Raise a new revision to change them
              </button>
            )}
            {latest.status === 'PENDING_APPROVAL' && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  confirm.ask({
                    title: `Pull R${latest.revision} back to draft?`,
                    body: 'It is withdrawn from the approver — they are told, and nothing can be approved until you submit it again.',
                    confirmLabel: `Pull R${latest.revision} back`,
                    tone: 'primary',
                    onConfirm: pullBack,
                  })
                }
              >
                Pull it back and edit
              </button>
            )}
          </div>
        )}
        <div className="qe-header qe-rows">
          <div className="qe-col">
            <NumberField
              value={form.number}
              error={numberProblem ?? undefined}
              suggestion={null}
              lastNumber={null}
              revision={null}
              editing
              onChange={(v) => setForm((f) => ({ ...f, number: v }))}
            />
            <Static label="Customer">
              <Link to={`/g-ops/customers/${quotation.customer.id}`}>{quotation.customer.name}</Link>
            </Static>
            <Field label="Contact person">
              <ContactPicker
                customerId={quotation.customer.id}
                contacts={contacts}
                value={form.contactId}
                onChange={(v) => setForm((f) => ({ ...f, contactId: v }))}
                onAdded={(c) => setContacts((cs) => [...cs, c])}
                onError={setError}
              />
            </Field>
            {sites.length > 0 && (
              <Field label="Address" hint="The customer’s address prints unless a site is chosen.">
                <SearchSelect value={form.siteId} onChange={(e) => setForm((f) => ({ ...f, siteId: e.target.value }))}>
                  <option value="">The customer’s address</option>
                  {sites.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </SearchSelect>
              </Field>
            )}
            <Field label="Quote name" required>
              <MemoryInput
                source={QUOTATION_MEMORY}
                field="subject"
                className="caps-input"
                value={form.subject}
                onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))}
              />
            </Field>
          </div>
          <div className="qe-col">
            <Static label="Author">{quotation.owner.name}</Static>
            <Field label="Estimated closing date" hint="When you expect the decision — the pipeline forecast reads it">
              <input
                type="date"
                value={form.expectedClosing}
                onChange={(e) => setForm((f) => ({ ...f, expectedClosing: e.target.value }))}
              />
            </Field>
            <Field
              label="Status"
              hint={quotation.canMove === false ? 'Moved by its owner, their Team Leader or Sales Manager, the CEO or the System Administrator' : 'Applied when you save — it moves the lead too'}
            >
              <select
                value={form.outcome}
                disabled={statusOptions.length <= 1 || quotation.canMove === false}
                onChange={(e) => setForm((f) => ({ ...f, outcome: e.target.value }))}
              >
                {statusOptions.map((o) => (
                  <option key={o.value} value={o.value} disabled={o.disabled}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
            {form.outcome === 'LOST' && current !== 'LOST' && (
              <Field label="Why it was lost" required hint="Sales Analytics reports the reasons">
                <MemoryInput
                  multiline
                  source={QUOTATION_MEMORY}
                  field="lostReason"
                  rows={2}
                  value={form.lostReason}
                  onChange={(e) => setForm((f) => ({ ...f, lostReason: e.target.value }))}
                />
              </Field>
            )}
          </div>
        </div>

        <div className="row qe-foot">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </section>
    </div>
  );
}
