import { Router } from 'express';
import { handler, listQuery, listResult, badRequest } from '../http/kit';
import { authenticate, currentUser, requireSuperAdmin } from '../auth/middleware';
import { requireView } from '../shared/ownScope';
import { audit } from '../shared/audit';
import { renderDocument, formatShortDate } from '../shared/pdf';
import { LIST_CAP, listReference, rangeNamed, filterDay, sendListPdf, recordNamed, choice } from '../shared/listPaper';
import { manilaDayStart, manilaDayEnd } from '../shared/day';
import { listBin, binEntry, restoreGroup, purgeRecycleBin, RETENTION_DAYS, type BinQuery } from '../shared/recycleBin';

/**
 * Admin › Records › Recycle Bin (2026-12-02): what people deleted, kept
 * `RETENTION_DAYS` by the database's own triggers (shared/recycleBin.ts).
 * `admin.recycle_bin.view_all` reads it; only the System Administrator puts
 * something back (`requireSuperAdmin`).
 */
export const recycleBinRoutes = Router();
recycleBinRoutes.use(authenticate);

const TXID = /^\d{1,19}$/;

function binQuery(req: Parameters<typeof listQuery>[0], all = false): BinQuery {
  const q = listQuery(req);
  const f = q.filters;
  const restored = choice(f.restored, ['yes', 'no'] as const, 'restored');
  const from = filterDay(f.deletedFrom, 'deleted from');
  const to = filterDay(f.deletedTo, 'deleted to');
  return {
    search: q.search || undefined,
    from: from ? manilaDayStart(from) : undefined,
    to: to ? manilaDayEnd(to) : undefined,
    actorId: f.actorId || undefined,
    restored: restored ?? undefined,
    everything: f.everything === 'true',
    txids: f.ids ? f.ids.split(',').filter((x) => TXID.test(x)).slice(0, 500) : undefined,
    page: all ? 1 : q.page,
    pageSize: all ? LIST_CAP : q.pageSize,
  };
}

recycleBinRoutes.get(
  '/',
  requireView('admin', 'recycle_bin'),
  handler(async (req, res) => {
    await purgeRecycleBin();
    const q = listQuery(req);
    const opts = binQuery(req);
    const { rows, total } = await listBin(opts);
    res.json({ ...listResult(rows, total, q), summary: { retentionDays: RETENTION_DAYS, canRestore: currentUser(req).isSuperAdmin } });
  }),
);

// The printed list — above /:txid (route order).
recycleBinRoutes.get(
  '/pdf',
  requireView('admin', 'recycle_bin'),
  handler(async (req, res) => {
    const q = listQuery(req);
    const opts = binQuery(req, true);
    const { rows, total } = await listBin(opts);
    const f = q.filters;
    const filters = [
      q.search ? `search "${q.search}"` : null,
      rangeNamed('deleted', f.deletedFrom, f.deletedTo),
      await recordNamed('person', f.actorId, 'deleted by'),
      f.restored === 'yes' ? 'restored' : f.restored === 'no' ? 'not restored' : null,
      f.everything === 'true' ? 'every deletion, a save’s own included' : null,
      f.ids ? 'the rows selected' : null,
    ].filter(Boolean);
    const noun = ['deletion', 'deletions'] as const;
    const pdf = await renderDocument({
      title: 'Recycle Bin',
      date: new Date(),
      reference: `${listReference(total, rows.length, noun, [])}, kept ${RETENTION_DAYS} days${filters.length ? ` — ${filters.join(' · ')}` : ''}`,
      landscape: true,
      sections: [
        {
          kind: 'table',
          head: ['Deleted', 'What', 'By', 'Rows', 'Restored'],
          align: ['left', 'left', 'left', 'right', 'left'],
          rows: rows.map((r) => [
            formatShortDate(r.deletedAt),
            r.summary,
            r.actorName ?? '—',
            String(r.rows),
            r.restoredAt ? `${formatShortDate(r.restoredAt)}${r.restoredBy ? ` — ${r.restoredBy}` : ''}` : '—',
          ]),
        },
      ],
      signatories: [],
    });
    await audit(
      { entityType: 'recycle_bin', entityId: 'list', action: 'EXPORTED', summary: `Exported the recycle bin as PDF (${listReference(total, rows.length, noun, [])})` },
      req,
    );
    sendListPdf(res, pdf, 'recycle-bin.pdf');
  }),
);

recycleBinRoutes.get(
  '/:txid',
  requireView('admin', 'recycle_bin'),
  handler(async (req, res) => {
    if (!TXID.test(req.params.txid)) throw badRequest('Not a recycle bin entry');
    const entry = await binEntry(req.params.txid);
    res.json({ ...entry, canRestore: currentUser(req).isSuperAdmin && !entry.restoredAt });
  }),
);

recycleBinRoutes.post(
  '/:txid/restore',
  requireSuperAdmin,
  handler(async (req, res) => {
    if (!TXID.test(req.params.txid)) throw badRequest('Not a recycle bin entry');
    const me = currentUser(req);
    const entry = await binEntry(req.params.txid);
    const result = await restoreGroup(req.params.txid, me.id);
    await audit(
      {
        // Filed under the record that came back, so its own history says so.
        entityType: entry.entityType ?? 'recycle_bin',
        entityId: entry.entityId ?? req.params.txid,
        action: 'CREATED',
        summary: `Restored from the recycle bin: ${entry.summary}`,
        after: { txid: req.params.txid, ...result },
      },
      req,
    );
    res.json(result);
  }),
);
