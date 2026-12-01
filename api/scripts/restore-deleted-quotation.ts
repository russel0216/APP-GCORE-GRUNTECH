/**
 * Puts ONE deleted quotation back from a nightly backup, and nothing else.
 *
 *   npx tsx scripts/restore-deleted-quotation.ts --number 1242611024 --from-db gcore_restore [--uploads <folder>] [--apply]
 *
 * `--from-db` is a SCRATCH database in the same Postgres the backup dump was
 * restored into (never the live one — see deploy/README.md, "Restoring one
 * deleted record"). The live database is DATABASE_URL. Without `--apply` it
 * only says what it would do.
 *
 * What it brings back: the quotation row and every row its delete took with it
 * (found from the live schema's ON DELETE CASCADE keys — revisions, lines,
 * revision costings, its own stock …), the links other records lost to it
 * (ON DELETE SET NULL — a sales activity, a job order …, put back only where
 * they are still empty), its attachment rows whose files can be found (the
 * live upload folder, else `--uploads`, the backup's uploads zip unpacked), and
 * the lead's stage where the delete stepped it back. Approval requests were
 * never deleted (they point at the revision by id), so they reconnect.
 * Everything in ONE transaction; one audit row says it was restored.
 *
 * Anything done to the quotation between the backup and the delete is not in
 * the backup; the live audit rows after the backup are listed so it can be
 * redone by hand.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { env } from '../src/env';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const number = arg('number');
const fromDb = arg('from-db');
const fromUrl = arg('from-url');
const uploadsFrom = arg('uploads');
const apply = process.argv.includes('--apply');
if (!number || (!fromDb && !fromUrl)) {
  console.error('Usage: npx tsx scripts/restore-deleted-quotation.ts --number <quotation no.> --from-db <scratch db> [--uploads <folder>] [--apply]');
  process.exit(2);
}

function scratchUrl(): string {
  if (fromUrl) return fromUrl;
  const u = new URL(env.databaseUrl);
  if (u.pathname.replace('/', '') === fromDb) throw new Error('--from-db names the LIVE database — restore the dump into a scratch database');
  u.pathname = `/${fromDb}`;
  return u.toString();
}

const live = new PrismaClient({ datasourceUrl: env.databaseUrl });
const old = new PrismaClient({ datasourceUrl: scratchUrl() });

type Row = Record<string, unknown>;
type Fk = { child: string; parent: string; col: string; pcol: string; del: string };

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function rowsOf(db: PrismaClient, table: string, col: string, values: string[]): Promise<Row[]> {
  if (!values.length) return [];
  try {
    const r = await db.$queryRawUnsafe<{ rows: string | null }[]>(
      `SELECT json_agg(t)::text AS rows FROM ${q(table)} t WHERE ${q(col)}::text = ANY($1::text[])`,
      values,
    );
    return r[0]?.rows ? (JSON.parse(r[0].rows) as Row[]) : [];
  } catch (err) {
    // A table or column the backup did not have yet held nothing then.
    if (/does not exist/.test(String(err))) return [];
    throw err;
  }
}

async function main() {
  // ---- The live schema: foreign keys, primary keys, columns ---------------
  const fks = await live.$queryRawUnsafe<Fk[]>(`
    SELECT cl.relname AS child, pl.relname AS parent, a.attname AS col, pa.attname AS pcol, c.confdeltype::text AS del
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class pl ON pl.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = cl.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND n.nspname = 'public' AND array_length(c.conkey, 1) = 1`);
  const pkRows = await live.$queryRawUnsafe<{ tbl: string; col: string }[]>(`
    SELECT cl.relname AS tbl, a.attname AS col
    FROM pg_index i JOIN pg_class cl ON cl.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = cl.relnamespace
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indisprimary AND n.nspname = 'public'`);
  const pk = new Map<string, string[]>();
  for (const r of pkRows) pk.set(r.tbl, [...(pk.get(r.tbl) ?? []), r.col]);
  const colRows = await live.$queryRawUnsafe<{ tbl: string; col: string }[]>(
    `SELECT table_name AS tbl, column_name AS col FROM information_schema.columns WHERE table_schema = 'public'`,
  );
  const liveCols = new Map<string, Set<string>>();
  for (const r of colRows) liveCols.set(r.tbl, (liveCols.get(r.tbl) ?? new Set()).add(r.col));
  const keyOf = (table: string, row: Row) => JSON.stringify((pk.get(table) ?? ['id']).map((c) => row[c]));

  // ---- The quotation, in the backup and (not) in live -----------------------
  const [head] = await rowsOf(old, 'Quotation', 'number', [number!]);
  if (!head) throw new Error(`Quotation ${number} is not in the backup database — pick a later dump`);
  const quotationId = String(head.id);
  const already = await live.quotation.findFirst({ where: { OR: [{ id: quotationId }, { number: number! }] }, select: { id: true } });
  if (already) throw new Error(`Quotation ${number} is already in the live database — nothing to restore`);

  // ---- Everything the delete cascaded to ------------------------------------
  const taken = new Map<string, Map<string, Row>>([['Quotation', new Map([[keyOf('Quotation', head), head]])]]);
  const cascades = fks.filter((f) => f.del === 'c');
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of cascades) {
      const parents = taken.get(f.parent);
      if (!parents?.size) continue;
      const vals = [...parents.values()].map((r) => r[f.pcol]).filter((v) => v != null).map(String);
      for (const row of await rowsOf(old, f.child, f.col, vals)) {
        const bucket = taken.get(f.child) ?? new Map<string, Row>();
        const k = keyOf(f.child, row);
        if (!bucket.has(k)) {
          bucket.set(k, row);
          taken.set(f.child, bucket);
          grew = true;
        }
      }
    }
  }

  // Rows that somehow still exist in live are left alone.
  for (const [table, rows] of taken) {
    const cols = pk.get(table) ?? ['id'];
    if (cols.length !== 1) continue;
    const still = await rowsOf(live, table, cols[0], [...rows.values()].map((r) => String(r[cols[0]])));
    for (const r of still) rows.delete(keyOf(table, r));
  }

  // ---- Links that were set to null ------------------------------------------
  type Relink = { table: string; col: string; pkCol: string; pkVal: string; value: string };
  const relinks: Relink[] = [];
  for (const f of fks.filter((x) => x.del === 'n')) {
    const parents = taken.get(f.parent);
    if (!parents?.size) continue;
    const pkCols = pk.get(f.child) ?? ['id'];
    if (pkCols.length !== 1) continue;
    const vals = [...parents.values()].map((r) => r[f.pcol]).filter((v) => v != null).map(String);
    const before = await rowsOf(old, f.child, f.col, vals);
    if (!before.length) continue;
    const now = await rowsOf(live, f.child, pkCols[0], before.map((r) => String(r[pkCols[0]])));
    const nowById = new Map(now.map((r) => [String(r[pkCols[0]]), r]));
    for (const r of before) {
      const id = String(r[pkCols[0]]);
      if (taken.get(f.child)?.has(keyOf(f.child, r))) continue;
      const cur = nowById.get(id);
      if (cur && cur[f.col] == null) relinks.push({ table: f.child, col: f.col, pkCol: pkCols[0], pkVal: id, value: String(r[f.col]) });
    }
  }

  // ---- Attachments and their files ------------------------------------------
  const files = await rowsOf(old, 'Attachment', 'entityId', [quotationId]);
  const attachments: Row[] = [];
  const missing: string[] = [];
  const toCopy: { from: string; to: string }[] = [];
  for (const a of files.filter((x) => x.entityType === 'quotation')) {
    if (await live.attachment.findUnique({ where: { id: String(a.id) }, select: { id: true } })) continue;
    const target = path.join(env.uploadDir, String(a.storedName));
    const source = uploadsFrom ? path.join(uploadsFrom, String(a.storedName)) : null;
    if (fs.existsSync(target)) attachments.push(a);
    else if (source && fs.existsSync(source)) {
      attachments.push(a);
      toCopy.push({ from: source, to: target });
    } else missing.push(String(a.fileName));
  }

  // ---- The lead the delete stepped back -------------------------------------
  let leadBack: { id: string; number: string; from: string; to: string } | null = null;
  if (head.leadId) {
    const [oldLead] = await rowsOf(old, 'Lead', 'id', [String(head.leadId)]);
    const nowLead = await live.lead.findUnique({ where: { id: String(head.leadId) }, select: { id: true, number: true, status: true } });
    if (oldLead && nowLead && ['COSTING', 'QUALIFIED'].includes(nowLead.status) && oldLead.status !== nowLead.status) {
      leadBack = { id: nowLead.id, number: nowLead.number, from: nowLead.status, to: String(oldLead.status) };
    }
  }

  // ---- What happened after the backup ---------------------------------------
  const backupAt = new Date(String(head.updatedAt));
  const after = await live.auditLog.findMany({
    where: { entityId: quotationId, at: { gt: backupAt }, action: { not: 'DELETED' } },
    orderBy: { at: 'asc' },
    select: { at: true, action: true, summary: true, actorName: true },
  });

  // ---- The plan -------------------------------------------------------------
  console.log(`Quotation ${number} — ${head.subject ?? ''} (${quotationId}), as of ${backupAt.toISOString()} in the backup`);
  for (const [table, rows] of taken) if (rows.size) console.log(`  restore ${rows.size} ${table} row(s)`);
  for (const r of relinks) console.log(`  relink ${r.table}.${r.col} on ${r.pkVal}`);
  console.log(`  ${attachments.length} attachment(s) restored${toCopy.length ? `, ${toCopy.length} file(s) copied from --uploads` : ''}`);
  if (missing.length) console.log(`  NOT restored — file not found (unpack the uploads zip and pass --uploads): ${missing.join(', ')}`);
  if (leadBack) console.log(`  lead ${leadBack.number}: ${leadBack.from} → ${leadBack.to}`);
  if (after.length) {
    console.log('  Changed AFTER the backup (not in it — redo by hand):');
    for (const a of after) console.log(`    ${a.at.toISOString()}  ${a.action}  ${a.summary ?? ''}  (${a.actorName ?? ''})`);
  }

  if (!apply) {
    console.log('\nDry run — nothing written. Add --apply to restore.');
    return;
  }

  // ---- Write it, parents before children ------------------------------------
  const tables = [...taken.keys()].filter((t) => taken.get(t)!.size);
  const order: string[] = [];
  while (order.length < tables.length) {
    const next = tables.find(
      (t) => !order.includes(t) && fks.every((f) => f.child !== t || f.parent === t || !tables.includes(f.parent) || order.includes(f.parent)),
    );
    if (!next) throw new Error(`Cannot order the tables: ${tables.filter((t) => !order.includes(t)).join(', ')}`);
    order.push(next);
  }

  for (const c of toCopy) fs.copyFileSync(c.from, c.to);
  await live.$transaction(
    async (tx) => {
      const insert = async (table: string, rows: Row[]) => {
        if (!rows.length) return;
        const known = liveCols.get(table) ?? new Set<string>();
        const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => known.has(c)).map(q).join(', ');
        await tx.$executeRawUnsafe(
          `INSERT INTO ${q(table)} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${q(table)}, $1::json)`,
          JSON.stringify(rows),
        );
      };
      for (const t of order) await insert(t, [...taken.get(t)!.values()]);
      await insert('Attachment', attachments);
      for (const r of relinks) {
        await tx.$executeRawUnsafe(
          `UPDATE ${q(r.table)} SET ${q(r.col)} = $1 WHERE ${q(r.pkCol)}::text = $2 AND ${q(r.col)} IS NULL`,
          r.value,
          r.pkVal,
        );
      }
      if (leadBack) {
        await tx.lead.update({ where: { id: leadBack.id }, data: { status: leadBack.to as never } });
        await tx.auditLog.create({
          data: {
            entityType: 'lead',
            entityId: leadBack.id,
            action: 'UPDATED',
            summary: `Lead ${leadBack.number} back to ${leadBack.to} — its quotation ${number} was restored from backup`,
            actorName: 'restore-deleted-quotation',
          },
        });
      }
      await tx.auditLog.create({
        data: {
          entityType: 'quotation',
          entityId: quotationId,
          action: 'CREATED',
          summary: `Restored quotation ${number} — ${head.subject ?? ''} from backup (as of ${backupAt.toISOString()})`,
          actorName: 'restore-deleted-quotation',
          after: { rows: Object.fromEntries(order.map((t) => [t, taken.get(t)!.size])), attachments: attachments.length, missingFiles: missing },
        },
      });
    },
    { timeout: 60_000 },
  );
  console.log(`\nRestored quotation ${number}.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await live.$disconnect();
    await old.$disconnect();
  });
