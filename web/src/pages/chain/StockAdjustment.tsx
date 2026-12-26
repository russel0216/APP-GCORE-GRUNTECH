import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useBackLink } from '../../components/Navigation';
import { DecisionNote, DocumentApproval } from '../../components/ApprovalStepper';
import { useConfirm } from '../../components/Confirm';
import { RecordHeader } from '../../components/RecordHeader';
import { ErrorBox, Loading, StatusBadge, formatDateTime, formatMoney, useToast } from '../../components/ui';

/**
 * A stock adjustment asked for on the stock card (2026-12-26): the Finance
 * Manager approves it here, and only then does the stock move. No web Guard —
 * the API opens it to whoever reads the inventory or decides it.
 */

interface Adjustment {
  id: string;
  number: string;
  status: string;
  expectedQty: number;
  countedQty: number;
  change: number;
  unitCost: number | null;
  value: number;
  onHandNow: number;
  reason: string;
  closeNote: string | null;
  createdAt: string;
  appliedAt: string | null;
  canCancel: boolean;
  item: { id: string; code: string; name: string; partNumber: string | null; unit: string };
  warehouse: { id: string; name: string };
  requestedBy: { id: string; name: string };
}

const signed = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)}`;

export function StockAdjustmentPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const confirm = useConfirm();
  const [row, setRow] = useState<Adjustment | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  useBackLink(row ? `/g-chain/inventory/${row.item.id}` : '/g-chain/inventory', row ? row.item.code : 'Inventory');

  const load = useCallback(async () => {
    try {
      setRow(await api.get<Adjustment>(`/stock-adjustments/${id}`));
      setReload((n) => n + 1);
    } catch (err) {
      setError(err);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error && !row) return <ErrorBox error={error} />;
  if (!row) return <Loading />;
  const unit = row.item.unit;

  return (
    <div>
      <RecordHeader
        type="Stock Adjustment"
        code={row.number}
        title={row.item.name}
        status={row.status}
        meta={
          <>
            Asked {formatDateTime(row.createdAt)} by {row.requestedBy.name}
          </>
        }
        more={[
          row.canCancel && {
            label: 'Cancel adjustment',
            danger: true,
            confirm: {
              title: `Cancel ${row.number}?`,
              body: 'The stock stays as it is, and the approver is told.',
              reason: 'required',
              minReason: 3,
              confirmLabel: 'Cancel adjustment',
              onConfirm: async (reason: string) => {
                await api.post(`/stock-adjustments/${row.id}/cancel`, { reason });
                toast('ok', 'Cancelled');
                await load();
              },
            },
          },
        ]}
        confirm={confirm}
      />
      <ErrorBox error={error} />
      {row.status === 'PENDING_APPROVAL' && <div className="alert info">Awaiting approval. The stock moves only once it is approved.</div>}
      {row.status === 'APPROVED' && <div className="alert ok">Posted to the stock card{row.appliedAt ? ` on ${formatDateTime(row.appliedAt)}` : ''}.</div>}
      {row.status === 'REJECTED' && row.closeNote && <div className="alert warn">Approved, but not posted: {row.closeNote}. Count the item and adjust it again.</div>}
      <DecisionNote documentType="stock_adjustment" documentId={row.id} reloadToken={reload} />
      <DocumentApproval documentType="stock_adjustment" documentId={row.id} reloadToken={reload} />
      <div className="card">
        <h3 className="card-title">Adjustment</h3>
        <dl className="kv">
          <dt>Item</dt>
          <dd>
            <Link to={`/g-chain/inventory/${row.item.id}`}>{row.item.name}</Link>{' '}
            <span className="faint mono">{row.item.partNumber ?? row.item.code}</span>
          </dd>
          <dt>Warehouse</dt>
          <dd>{row.warehouse.name}</dd>
          <dt>In G-CORE when counted</dt>
          <dd>
            {row.expectedQty} {unit}
          </dd>
          <dt>Counted on the shelf</dt>
          <dd>
            {row.countedQty} {unit}
          </dd>
          <dt>Difference</dt>
          <dd>
            <strong>
              {signed(row.change)} {unit}
            </strong>{' '}
            · {formatMoney(row.value)}
          </dd>
          {row.unitCost != null && (
            <>
              <dt>Unit cost</dt>
              <dd>{formatMoney(row.unitCost)}</dd>
            </>
          )}
          {row.status === 'PENDING_APPROVAL' && (
            <>
              <dt>On hand now</dt>
              <dd>
                {row.onHandNow} {unit}
                {row.onHandNow !== row.expectedQty && <span className="faint"> · stock moved since the count; approving still applies the difference</span>}
              </dd>
            </>
          )}
          <dt>Reason</dt>
          <dd>{row.reason}</dd>
          {row.status === 'CANCELLED' && row.closeNote && (
            <>
              <dt>Cancelled because</dt>
              <dd>{row.closeNote}</dd>
            </>
          )}
        </dl>
      </div>
    </div>
  );
}

export interface AdjustmentRow {
  id: string;
  number: string;
  status: string;
  change: number;
  reason: string;
  createdAt: string;
  warehouse: { name: string };
  requestedBy: { name: string };
}

/** The item's latest adjustments on its stock card, the ones waiting among them. */
export function StockAdjustmentsCard({ rows, unit }: { rows: AdjustmentRow[]; unit: string }) {
  if (!rows.length) return null;
  return (
    <div className="card">
      <h3 className="card-title">Stock adjustments</h3>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Number</th>
              <th>Asked</th>
              <th>Warehouse</th>
              <th className="right">Difference</th>
              <th>Reason</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="mono">
                  <Link to={`/g-chain/inventory/adjustments/${r.id}`}>{r.number}</Link>
                </td>
                <td className="muted">
                  {formatDateTime(r.createdAt)} · {r.requestedBy.name}
                </td>
                <td>{r.warehouse.name}</td>
                <td className="right">
                  {signed(r.change)} {unit}
                </td>
                <td>{r.reason}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
