import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { recordLink } from '../../lib/links';
import { DataList, type Column, type FilterDef } from '../../components/DataList';
import { RecordHeader } from '../../components/RecordHeader';
import { useConfirm } from '../../components/Confirm';
import { ErrorBox, Loading, StatusBadge, formatDate, formatDateTime, useToast } from '../../components/ui';

/**
 * Admin › Records › Recycle Bin (2026-12-02, the owner's call: "the system
 * admin can restore what every user accidentally deleted"). The database keeps
 * every deleted row for 90 days (api/src/shared/recycleBin.ts); this lists
 * what PEOPLE deleted — a record and everything that went with it, or a file
 * taken off a record — and the System Administrator puts one back from its page.
 */

interface BinRow {
  txid: string;
  deletedAt: string;
  rows: number;
  tables: { table: string; rows: number }[];
  entityType: string | null;
  entityId: string | null;
  summary: string;
  actorName: string | null;
  fileOnly: boolean;
  restoredAt: string | null;
  restoredBy: string | null;
}

interface BinDetail extends BinRow {
  tables: { table: string; rows: number; examples: string[] }[];
  links: number;
  files: { fileName: string; size: number; available: boolean }[];
  retentionUntil: string;
  canRestore: boolean;
}

/** "SalesOrderLine" → "sales order line". */
const words = (table: string) => table.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

const RESTORE_TONES = { RESTORED: 'ok' as const, IN_BIN: '' as const };

export function RecycleBin() {
  const navigate = useNavigate();
  const columns: Column<BinRow>[] = [
    { key: 'deletedAt', label: 'Deleted', width: '170px', render: (r) => <span className="muted">{formatDateTime(r.deletedAt)}</span> },
    {
      key: 'summary',
      label: 'What',
      render: (r) => (
        <div>
          <strong>{r.summary}</strong>
          <div className="faint">{r.tables.slice(0, 4).map((t) => `${t.rows} ${words(t.table)}`).join(' · ')}</div>
        </div>
      ),
    },
    { key: 'actorName', label: 'By', render: (r) => r.actorName ?? <span className="faint">—</span> },
    { key: 'rows', label: 'Rows', align: 'right', render: (r) => r.rows.toLocaleString('en-PH'), optional: true },
    {
      key: 'restoredAt',
      label: 'Status',
      render: (r) =>
        r.restoredAt ? (
          <StatusBadge status="RESTORED" extra={RESTORE_TONES} label={`Restored ${formatDate(r.restoredAt)}`} />
        ) : (
          <StatusBadge status="IN_BIN" extra={RESTORE_TONES} label="In the bin" />
        ),
    },
  ];
  const filters: FilterDef[] = [
    { key: 'restored', label: 'Status', options: [{ value: 'no', label: 'In the bin' }, { value: 'yes', label: 'Restored' }] },
    { key: 'deletedFrom', toKey: 'deletedTo', label: 'Deleted', type: 'dateRange' },
    { key: 'everything', label: 'Show', options: [{ value: 'true', label: 'Every deletion, a save’s own included' }] },
  ];
  return (
    <div>
      <h1 className="visually-hidden">Recycle Bin</h1>
      <DataList<BinRow>
        printButton
        exportable={false}
        listKey="admin-recycle-bin"
        endpoint="/recycle-bin"
        printPath="/api/recycle-bin/pdf"
        columns={columns}
        filters={filters}
        rowKey={(r) => r.txid}
        rowLabel={(r) => `Select ${r.summary}`}
        selectable
        onRowClick={(r) => navigate(`/admin/recycle-bin/${r.txid}`)}
        searchPlaceholder="Search what was deleted, a number, a person…"
        emptyTitle="Nothing deleted in the last 90 days"
      />
    </div>
  );
}

export function RecycleBinEntry() {
  const { txid } = useParams<{ txid: string }>();
  const toast = useToast();
  const confirm = useConfirm();
  const [row, setRow] = useState<BinDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setRow(await api.get<BinDetail>(`/recycle-bin/${txid}`));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [txid]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <Loading />;
  if (!row) return <ErrorBox error={error ?? new Error('Not in the recycle bin')} />;
  const r = row;
  const link = r.restoredAt && r.entityType && r.entityId ? recordLink(r.entityType, r.entityId) : null;
  const missing = r.files.filter((f) => !f.available);

  return (
    <div className="stack">
      <RecordHeader
        type="Recycle Bin"
        title={r.summary}
        status={r.restoredAt ? 'RESTORED' : 'IN_BIN'}
        statusExtra={RESTORE_TONES}
        statusLabel={r.restoredAt ? 'Restored' : 'In the bin'}
        meta={
          <>
            Deleted {formatDateTime(r.deletedAt)}
            {r.actorName ? ` by ${r.actorName}` : ''}
            {r.restoredAt ? ` · restored ${formatDateTime(r.restoredAt)}${r.restoredBy ? ` by ${r.restoredBy}` : ''}` : ` · kept until ${formatDate(r.retentionUntil)}`}
          </>
        }
        confirm={confirm}
        actions={
          <>
            {r.canRestore && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  confirm.ask({
                    title: `Restore “${r.summary}”?`,
                    body: `Puts back the ${r.rows.toLocaleString('en-PH')} row(s) this delete took${r.files.length ? ` and ${r.files.length} file(s)` : ''}, exactly as they were when deleted. Anything changed on it before the delete stays as it was then.`,
                    confirmLabel: 'Restore',
                    tone: 'primary',
                    onConfirm: async () => {
                      const res = await api.post<{ restored: number; skipped: number; filesMissing: string[] }>(`/recycle-bin/${r.txid}/restore`, {});
                      toast(
                        'ok',
                        `Restored ${res.restored} row(s)${res.skipped ? `, ${res.skipped} already on file` : ''}${res.filesMissing.length ? ` — ${res.filesMissing.length} file(s) not found` : ''}`,
                      );
                      await load();
                    },
                  })
                }
              >
                Restore
              </button>
            )}
            {link && (
              <Link className="btn" to={link}>
                Open it
              </Link>
            )}
          </>
        }
      />
      {error ? <ErrorBox error={error} /> : null}
      {!r.canRestore && !r.restoredAt && <div className="alert">Only the System Administrator restores what is in the bin.</div>}

      <section className="card">
        <div className="card-head">
          <h2>What the delete took</h2>
        </div>
        <table className="data">
          <thead>
            <tr>
              <th>Kind of record</th>
              <th className="right">Rows</th>
              <th>Among them</th>
            </tr>
          </thead>
          <tbody>
            {r.tables.map((t) => (
              <tr key={t.table}>
                <td>{words(t.table)}</td>
                <td className="num">{t.rows.toLocaleString('en-PH')}</td>
                <td className="muted">{t.examples.join(' · ')}{t.rows > t.examples.length ? ' …' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {r.links > 0 && <p className="muted">{r.links} link(s) other records lost to it are reconnected on restore.</p>}
      </section>

      {r.files.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>Files</h2>
          </div>
          <table className="data">
            <thead>
              <tr>
                <th>File</th>
                <th className="right">Size</th>
                <th>Can come back</th>
              </tr>
            </thead>
            <tbody>
              {r.files.map((f, i) => (
                <tr key={`${f.fileName}-${i}`}>
                  <td>{f.fileName}</td>
                  <td className="num">{(f.size / 1024).toLocaleString('en-PH', { maximumFractionDigits: 0 })} KB</td>
                  <td>{f.available ? 'Yes' : <span className="faint">No — the file is gone</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {missing.length > 0 && <p className="muted">A file removed before the recycle bin existed was erased; its row comes back without it.</p>}
        </section>
      )}
    </div>
  );
}
