import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { Icon } from './Icon';
import { formatMoney, humanise, relativeTime } from './ui';

/*
  The Approvals icon beside the bell (2026-12-11, the owner's call: "a
  notification bell separate for all approvals, that also removes it from the
  list once I already approve").

  It is not a list of messages. It is the live queue — GET /approvals/pending,
  the engine's own `pendingFor`, the list My Work's queue reads — so nothing is
  marked read and nothing is cleared: a document decided, pulled back,
  cancelled or taken by another holder of the step is simply no longer waiting
  on the viewer, and is gone at the next read. A row opens the document, where
  its Approval panel decides it (the one path, POST /approvals/:id/act);
  nothing is decided from the drawer, because a return or a rejection owes the
  requester a reason and money wants its budget card and receipts read first.
*/

export interface WaitingApproval {
  id: string;
  documentType: string;
  documentNumber: string | null;
  subject: string;
  amount: number | null;
  link: string | null;
  createdAt: string;
  stepName: string | null;
  requester?: { name: string };
  followedUpBy?: string | null;
}

/** Fired by any screen that decides a request, so the count drops at once. */
export const APPROVALS_CHANGED = 'gcore:approvals-changed';

export function approvalsChanged() {
  window.dispatchEvent(new Event(APPROVALS_CHANGED));
}

/** The approval types whose key is not the word people use for the document. */
const KIND_LABELS: Record<string, string> = {
  expense: 'Reimbursements and liquidations',
  receiving: 'Incoming reports',
  stock_issue: 'Outgoing slips',
  stock_adjustment: 'Stock adjustments',
  statement: 'Statements of account',
  plan_approval: 'Requests for approval',
  overtime_prior: 'Overtime — prior approval',
  overtime_request: 'Overtime — actual hours',
  gantt_chart: 'Kick-off Gantt charts',
  schedule_change: 'Phase date changes',
  training_certification: 'Training certificates',
  commission: 'Commission requests',
  payroll_run: 'Payroll runs',
};

function kindLabel(type: string): string {
  return KIND_LABELS[type] ?? humanise(type);
}

/** The viewer's queue, read on mount, every minute, and whenever a decision is made. */
export function useWaitingApprovals(enabled: boolean) {
  const [rows, setRows] = useState<WaitingApproval[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      try {
        const res = await api.get<WaitingApproval[]>('/approvals/pending');
        if (live && Array.isArray(res)) {
          setRows(res);
          setLoaded(true);
        }
      } catch {
        /* the icon is not worth an error banner */
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    window.addEventListener(APPROVALS_CHANGED, load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener(APPROVALS_CHANGED, load);
    };
  }, [enabled]);

  return { rows, loaded, reload: approvalsChanged };
}

export function ApprovalsButton({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      className="bell approvals-bell"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={count > 0 ? `Approvals, ${count} waiting on you` : 'Approvals, nothing waiting on you'}
      title="Approvals waiting on you"
    >
      <Icon name="check" size={20} />
      {count > 0 && (
        <span className="bell-dot" aria-hidden="true">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}

export function ApprovalsDrawer({
  rows,
  loaded,
  onOpen,
  onSeeAll,
}: {
  rows: WaitingApproval[];
  loaded: boolean;
  onOpen: (row: WaitingApproval) => void;
  onSeeAll: () => void;
}) {
  // Grouped by kind, the kinds in the order their oldest document was raised;
  // inside a kind the oldest first (the API's order) — what has waited longest
  // is what the eye meets.
  const groups = useMemo(() => {
    const map = new Map<string, WaitingApproval[]>();
    for (const r of rows) {
      const list = map.get(r.documentType);
      if (list) list.push(r);
      else map.set(r.documentType, [r]);
    }
    return [...map.entries()];
  }, [rows]);

  return (
    <div className="drawer approvals-drawer">
      <div className="modal-head">
        <h3>Approvals</h3>
        <button className="btn btn-ghost btn-sm" onClick={onSeeAll}>
          Open My Work
        </button>
      </div>
      <div className="notif-bar">
        <span className="notif-count">
          {rows.length === 0 ? 'Nothing is waiting on you' : `${rows.length} waiting on your decision`}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="empty" style={{ padding: 'var(--s-7)' }}>
          {loaded ? 'Nothing to approve' : 'Loading…'}
        </div>
      ) : (
        groups.map(([type, list]) => (
          <div key={type}>
            <div className="approvals-kind">
              {kindLabel(type)} ({list.length})
            </div>
            {list.map((r) => (
              <button type="button" key={r.id} className="notif waiting" onClick={() => onOpen(r)}>
                <div className="title">
                  <span className="mono">{r.documentNumber ?? humanise(r.documentType)}</span>
                  {r.amount !== null && <span className="approvals-amount">{formatMoney(r.amount)}</span>}
                </div>
                <div className="approvals-subject">{r.subject}</div>
                <div className="meta">
                  {r.requester?.name ? `${r.requester.name} · ` : ''}
                  {r.stepName ? `${r.stepName} · ` : ''}
                  raised {relativeTime(r.createdAt)}
                </div>
                {r.followedUpBy && <div className="meta">Followed up to you by {r.followedUpBy}</div>}
              </button>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
