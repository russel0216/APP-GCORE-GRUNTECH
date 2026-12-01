import fs from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { env } from '../env';
import { badRequest, conflict, notFound } from '../http/kit';

/**
 * The recycle bin (2026-12-02, the owner's call: "make the system admin can
 * restore what every user accidentally deleted" — after quotation 1242611024
 * had to be fished out of a backup).
 *
 * It lives in the DATABASE, not in each route, so no delete can forget it:
 * `installRecycleBin()` puts on every table an AFTER DELETE trigger that keeps
 * the row whole in `DeletedRow` (`to_jsonb(OLD)`), cascaded rows included, and
 * on every ON DELETE SET NULL column an AFTER UPDATE trigger that keeps the link
 * the column lost. Everything one delete took is one database transaction
 * (`txid_current()`), so restoring a transaction puts back exactly what that
 * delete took — parents before children, the lost links reconnected, in ONE
 * transaction of its own. A file removed from a record goes to the upload
 * folder's `.trash` rather than being unlinked (`trashFile()`), and comes back
 * with its row.
 *
 * What a person deleted is told apart from a save's own churn (a quotation's
 * lines are replaced whole on every save) by the DELETED audit row the route
 * wrote about one of the transaction's rows; the bin lists those, and every
 * removed file. Kept `RETENTION_DAYS`, then purged with their files.
 *
 * Only the System Administrator restores (the route's `requireSuperAdmin`).
 */

export const RETENTION_DAYS = 90;
/** Tables never kept: the bin itself, the trail, the bells, sign-in tokens and face samples (biometric — removed on purpose). */
const NOT_KEPT = new Set(['DeletedRow', 'AuditLog', 'Notification', 'AccountToken', 'FaceEnrollment', '_prisma_migrations']);
/** A record's files are removed after its delete commits — in a transaction of their own, this soon after. */
const FILES_FOLLOW_MS = 10 * 60_000;

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

// ─── Installing the triggers ───────────────────────────────────────────────

type Fk = { child: string; parent: string; col: string; pcol: string; del: string };

async function foreignKeys(db: Prisma.TransactionClient | typeof prisma = prisma): Promise<Fk[]> {
  return db.$queryRawUnsafe<Fk[]>(`
    SELECT cl.relname AS child, pl.relname AS parent, a.attname AS col, pa.attname AS pcol, c.confdeltype::text AS del
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class pl ON pl.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = cl.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND n.nspname = 'public' AND array_length(c.conkey, 1) = 1`);
}

/**
 * Puts the triggers on every table — idempotent, run by the seed on every
 * deploy (after `db push`, so a table added since gets its trigger too).
 */
export async function installRecycleBin(): Promise<{ tables: number; links: number }> {
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION gcore_recycle_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO "DeletedRow" ("txid", "kind", "tableName", "rowId", "data")
      VALUES (txid_current(), 'row', TG_TABLE_NAME, to_jsonb(OLD)->>'id', to_jsonb(OLD));
      RETURN OLD;
    EXCEPTION WHEN OTHERS THEN
      -- The bin must never stand in a delete's way.
      RAISE WARNING 'recycle bin: % not kept (%)', TG_TABLE_NAME, SQLERRM;
      RETURN OLD;
    END $$`);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION gcore_recycle_link() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO "DeletedRow" ("txid", "kind", "tableName", "rowId", "data")
      VALUES (txid_current(), 'link', TG_TABLE_NAME, to_jsonb(OLD)->>'id',
              jsonb_build_object('col', TG_ARGV[0], 'value', to_jsonb(OLD)->>TG_ARGV[0]));
      RETURN NEW;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'recycle bin: link on % not kept (%)', TG_TABLE_NAME, SQLERRM;
      RETURN NEW;
    END $$`);
  const tables = (
    await prisma.$queryRawUnsafe<{ t: string }[]>(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    )
  )
    .map((r) => r.t)
    .filter((t) => !NOT_KEPT.has(t));
  for (const t of tables) {
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE TRIGGER gcore_recycle_row AFTER DELETE ON ${q(t)} FOR EACH ROW EXECUTE FUNCTION gcore_recycle_row()`,
    );
  }
  const links = (await foreignKeys()).filter((f) => f.del === 'n' && !NOT_KEPT.has(f.child));
  for (const f of links) {
    const name = `gcore_rl_${f.col}`.slice(0, 63);
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE TRIGGER ${q(name)} AFTER UPDATE OF ${q(f.col)} ON ${q(f.child)} FOR EACH ROW
       WHEN (OLD.${q(f.col)} IS NOT NULL AND NEW.${q(f.col)} IS NULL) EXECUTE FUNCTION gcore_recycle_link(${`'${f.col.replace(/'/g, "''")}'`})`,
    );
  }
  return { tables: tables.length, links: links.length };
}

// ─── Files ─────────────────────────────────────────────────────────────────

const trashDir = () => path.join(env.uploadDir, '.trash');

function moveFile(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

/** A removed attachment's bytes go to the trash, dated today, rather than away. */
export function trashFile(storedName: string): void {
  const from = path.resolve(env.uploadDir, storedName);
  if (!from.startsWith(path.resolve(env.uploadDir)) || !fs.existsSync(from)) return;
  const to = path.join(trashDir(), storedName);
  moveFile(from, to);
  const now = new Date();
  fs.utimesSync(to, now, now);
}

/** Puts a trashed file back; true when the file is (now) in place. */
function untrashFile(storedName: string): boolean {
  const to = path.resolve(env.uploadDir, storedName);
  if (!to.startsWith(path.resolve(env.uploadDir))) return false;
  if (fs.existsSync(to)) return true;
  const from = path.join(trashDir(), storedName);
  if (!fs.existsSync(from)) return false;
  moveFile(from, to);
  return true;
}

// ─── Purging ───────────────────────────────────────────────────────────────

let lastPurge = 0;

/** Rows and trashed files older than the retention go. Run by the seed, and on reading the bin (hourly at most). */
export async function purgeRecycleBin(force = false): Promise<number> {
  if (!force && Date.now() - lastPurge < 3_600_000) return 0;
  lastPurge = Date.now();
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000);
  const { count } = await prisma.deletedRow.deleteMany({ where: { deletedAt: { lt: cutoff } } });
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (fs.statSync(p).mtime < cutoff) fs.rmSync(p, { force: true });
    }
  };
  try {
    walk(trashDir());
  } catch {
    /* a file the system holds is purged next time */
  }
  return count;
}

// ─── Reading the bin ───────────────────────────────────────────────────────

export interface BinEntry {
  txid: string;
  deletedAt: Date;
  rows: number;
  tables: { table: string; rows: number }[];
  /** The DELETED audit row that names it — what was deleted and by whom. */
  entityType: string | null;
  entityId: string | null;
  summary: string;
  actorId: string | null;
  actorName: string | null;
  /** Only files: removed from a record, not deleted with it. */
  fileOnly: boolean;
  restoredAt: Date | null;
  restoredBy: string | null;
}

type GroupRow = {
  txid: bigint;
  at: Date;
  n: number;
  tables: { table: string; rows: number }[];
  restored_at: Date | null;
  restored_by: string | null;
  file_only: boolean;
  file_name: string | null;
  file_entity: string | null;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
  actor_id: string | null;
  actor_name: string | null;
};

export interface BinQuery {
  search?: string;
  from?: Date;
  to?: Date;
  actorId?: string;
  restored?: 'yes' | 'no';
  everything?: boolean;
  txids?: string[];
  page: number;
  pageSize: number;
}

/** The groups, newest first — what a person deleted (an audit row names it) and every removed file. */
export async function listBin(opts: BinQuery): Promise<{ rows: BinEntry[]; total: number }> {
  const conds: Prisma.Sql[] = [];
  if (!opts.everything) conds.push(Prisma.sql`(e.entity_id IS NOT NULL OR g.file_only)`);
  if (opts.from) conds.push(Prisma.sql`g.at >= ${opts.from}`);
  if (opts.to) conds.push(Prisma.sql`g.at <= ${opts.to}`);
  if (opts.actorId) conds.push(Prisma.sql`e.actor_id = ${opts.actorId}`);
  if (opts.restored === 'yes') conds.push(Prisma.sql`g.restored_at IS NOT NULL`);
  if (opts.restored === 'no') conds.push(Prisma.sql`g.restored_at IS NULL`);
  if (opts.txids?.length) conds.push(Prisma.sql`g.txid::text IN (${Prisma.join(opts.txids)})`);
  if (opts.search) {
    const like = `%${opts.search}%`;
    conds.push(Prisma.sql`(e.summary ILIKE ${like} OR e.actor_name ILIKE ${like} OR g.file_name ILIKE ${like}
      OR EXISTS (SELECT 1 FROM "DeletedRow" s WHERE s.txid = g.txid AND s.kind = 'row' AND s.data::text ILIKE ${like}))`);
  }
  const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;
  const base = Prisma.sql`
    WITH g AS (
      SELECT d.txid, min(d."deletedAt") AS at, count(*)::int AS n,
             max(d."restoredAt") AS restored_at, max(d."restoredById") AS restored_by,
             bool_and(d."tableName" = 'Attachment') AS file_only,
             max(CASE WHEN d."tableName" = 'Attachment' THEN d.data->>'fileName' END) AS file_name,
             max(CASE WHEN d."tableName" = 'Attachment' THEN d.data->>'entityType' END) AS file_entity
      FROM "DeletedRow" d WHERE d.kind = 'row' GROUP BY d.txid
    ),
    e AS (
      SELECT g.txid, a."entityType" AS entity_type, a."entityId" AS entity_id, a.summary, a."actorId" AS actor_id, a."actorName" AS actor_name
      FROM g JOIN LATERAL (
        SELECT a.* FROM "AuditLog" a
        WHERE a.action = 'DELETED' AND a.at BETWEEN g.at - interval '5 seconds' AND g.at + interval '10 minutes'
          AND (a."entityId" IN (SELECT r."rowId" FROM "DeletedRow" r WHERE r.txid = g.txid AND r."rowId" IS NOT NULL)
               OR a.after->>'attachmentId' IN (SELECT r."rowId" FROM "DeletedRow" r WHERE r.txid = g.txid AND r."rowId" IS NOT NULL))
        ORDER BY a.at LIMIT 1
      ) a ON true
    )`;
  const [countRow] = await prisma.$queryRaw<{ n: number }[]>(
    Prisma.sql`${base} SELECT count(*)::int AS n FROM g LEFT JOIN e ON e.txid = g.txid ${where}`,
  );
  const rows = await prisma.$queryRaw<GroupRow[]>(Prisma.sql`${base}
    SELECT g.txid, g.at, g.n, g.restored_at, g.restored_by, g.file_only, g.file_name, g.file_entity,
           e.entity_type, e.entity_id, e.summary, e.actor_id, e.actor_name,
           (SELECT json_agg(json_build_object('table', t."tableName", 'rows', t.c) ORDER BY t.c DESC)
              FROM (SELECT "tableName", count(*)::int AS c FROM "DeletedRow" x WHERE x.txid = g.txid AND x.kind = 'row' GROUP BY "tableName") t) AS tables
    FROM g LEFT JOIN e ON e.txid = g.txid ${where}
    ORDER BY g.at DESC
    LIMIT ${opts.pageSize} OFFSET ${(opts.page - 1) * opts.pageSize}`);
  const restorers = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.restored_by).filter((x): x is string => !!x))] } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );
  return {
    total: countRow?.n ?? 0,
    rows: rows.map((r) => ({
      txid: r.txid.toString(),
      deletedAt: r.at,
      rows: r.n,
      tables: r.tables ?? [],
      entityType: r.entity_type,
      entityId: r.entity_id,
      summary: r.summary ?? (r.file_only ? `Removed file ${r.file_name ?? ''}${r.file_entity ? ` from a ${r.file_entity.replace(/_/g, ' ')}` : ''}` : `${r.n} row(s) deleted`),
      actorId: r.actor_id,
      actorName: r.actor_name,
      fileOnly: r.file_only,
      restoredAt: r.restored_at,
      restoredBy: r.restored_by ? (restorers.get(r.restored_by) ?? null) : null,
    })),
  };
}

type Kept = { id: bigint; txid: bigint; kind: string; tableName: string; rowId: string | null; data: Prisma.JsonValue; deletedAt: Date; restoredAt: Date | null };

/** The rows of one group, and the files its record had (deleted after it, in their own transactions). */
async function groupRows(txid: string): Promise<{ rows: Kept[]; links: Kept[]; files: Kept[]; at: Date }> {
  const all = await prisma.deletedRow.findMany({ where: { txid: BigInt(txid) }, orderBy: { id: 'asc' } });
  const rows = all.filter((r) => r.kind === 'row');
  if (!rows.length) throw notFound('Nothing deleted under that number — it may have been purged');
  const at = rows[0].deletedAt;
  const ids = rows.map((r) => r.rowId).filter((x): x is string => !!x);
  const files = ids.length
    ? (
        await prisma.deletedRow.findMany({
          where: {
            kind: 'row',
            tableName: 'Attachment',
            txid: { not: BigInt(txid) },
            deletedAt: { gte: at, lte: new Date(at.getTime() + FILES_FOLLOW_MS) },
          },
        })
      ).filter((f) => ids.includes(String((f.data as Record<string, unknown>)?.entityId ?? '')))
    : [];
  return { rows, links: all.filter((r) => r.kind === 'link'), files, at };
}

/** One group, for its page: the rows by table, its files, and whether it can come back. */
export async function binEntry(txid: string) {
  const { rows, links, files, at } = await groupRows(txid);
  const [entry] = (await listBin({ txids: [txid], everything: true, page: 1, pageSize: 1 })).rows;
  const byTable = new Map<string, Kept[]>();
  for (const r of rows) byTable.set(r.tableName, [...(byTable.get(r.tableName) ?? []), r]);
  const allFiles = [...rows.filter((r) => r.tableName === 'Attachment'), ...files];
  return {
    ...entry,
    deletedAt: at,
    tables: [...byTable].map(([table, list]) => ({
      table,
      rows: list.length,
      examples: list.slice(0, 5).map((r) => describe(r.data as Record<string, unknown>)),
    })),
    links: links.length,
    files: allFiles.map((f) => {
      const d = f.data as Record<string, unknown>;
      const stored = String(d.storedName ?? '');
      return {
        fileName: String(d.fileName ?? ''),
        size: Number(d.size ?? 0),
        available: !!stored && (fs.existsSync(path.join(trashDir(), stored)) || fs.existsSync(path.resolve(env.uploadDir, stored))),
      };
    }),
    retentionUntil: new Date(at.getTime() + RETENTION_DAYS * 86_400_000),
  };
}

/** A row in a few words: its number, name or title, else its id. */
function describe(d: Record<string, unknown>): string {
  const pick = ['number', 'code', 'name', 'title', 'subject', 'fileName', 'description'].map((k) => d[k]).find((v) => typeof v === 'string' && v);
  return String(pick ?? d.id ?? '—').slice(0, 120);
}

// ─── Restoring ─────────────────────────────────────────────────────────────

/**
 * Puts one group back, in one transaction: rows parents first (a row whose id
 * is on file again is left alone), the links it cut reconnected where still
 * empty, its files moved back from the trash. Refused in words when something
 * since takes its place (the same number) or it pointed at a record since
 * deleted.
 */
export async function restoreGroup(txid: string, actorId: string) {
  const { rows, links, files } = await groupRows(txid);
  const pending = [...rows, ...files].filter((r) => !r.restoredAt);
  if (!pending.length) throw conflict('That was restored already');

  const fks = await foreignKeys();
  const colRows = await prisma.$queryRawUnsafe<{ tbl: string; col: string }[]>(
    `SELECT table_name AS tbl, column_name AS col FROM information_schema.columns WHERE table_schema = 'public'`,
  );
  const liveCols = new Map<string, Set<string>>();
  for (const r of colRows) liveCols.set(r.tbl, (liveCols.get(r.tbl) ?? new Set()).add(r.col));

  const tables = [...new Set(pending.map((r) => r.tableName))];
  for (const t of tables) if (!liveCols.has(t)) throw badRequest(`It held ${t} rows, a table this version of G-CORE no longer has`);
  const order: string[] = [];
  while (order.length < tables.length) {
    const next = tables.find(
      (t) => !order.includes(t) && fks.every((f) => f.child !== t || f.parent === t || !tables.includes(f.parent) || order.includes(f.parent)),
    );
    if (!next) throw badRequest('Its rows point at one another in a circle — restore it by hand');
    order.push(next);
  }

  let restored = 0;
  let skipped = 0;
  try {
    await prisma.$transaction(
      async (tx) => {
        for (const t of order) {
          const known = liveCols.get(t)!;
          for (const r of pending.filter((x) => x.tableName === t)) {
            const data = r.data as Record<string, unknown>;
            if (data.id != null) {
              const [hit] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE "id"::text = $1`, String(data.id));
              if (hit?.n) {
                skipped += 1;
                continue;
              }
            }
            const cols = Object.keys(data).filter((c) => known.has(c)).map(q).join(', ');
            await tx.$executeRawUnsafe(
              `INSERT INTO ${q(t)} (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::${q(t)}, $1::jsonb)`,
              JSON.stringify(data),
            );
            restored += 1;
          }
        }
        for (const l of links) {
          const d = l.data as { col?: string; value?: string };
          if (!l.rowId || !d.col || d.value == null || !liveCols.get(l.tableName)?.has(d.col)) continue;
          await tx.$executeRawUnsafe(
            `UPDATE ${q(l.tableName)} SET ${q(d.col)} = $1 WHERE "id"::text = $2 AND ${q(d.col)} IS NULL`,
            d.value,
            l.rowId,
          );
        }
        await tx.deletedRow.updateMany({
          where: { id: { in: [...rows, ...links, ...files].map((r) => r.id) } },
          data: { restoredAt: new Date(), restoredById: actorId },
        });
      },
      { timeout: 60_000 },
    );
  } catch (err) {
    // A raw statement's refusal arrives as Postgres's own words.
    const text = String((err as Error)?.message ?? err);
    if (/duplicate key|unique constraint/i.test(text)) {
      throw conflict(`Something filed since uses the same number or key, so it cannot come back as it was — ${shortDb(text)}`);
    }
    if (/foreign key/i.test(text)) {
      throw badRequest(`It pointed at a record that has been deleted since — restore that first. ${shortDb(text)}`);
    }
    throw err;
  }

  const filesBack: string[] = [];
  const filesMissing: string[] = [];
  for (const f of [...rows.filter((r) => r.tableName === 'Attachment'), ...files]) {
    if (f.restoredAt) continue;
    const d = f.data as Record<string, unknown>;
    (untrashFile(String(d.storedName ?? '')) ? filesBack : filesMissing).push(String(d.fileName ?? ''));
  }
  return { restored, skipped, links: links.length, filesBack, filesMissing };
}

function shortDb(text: string): string {
  const m = text.match(/(Key \([^)]*\)=\([^)]*\)[^.]*)/) ?? text.match(/(violates [^\n"]*"[^"]+")/);
  return m ? m[1] : 'see the server log';
}
