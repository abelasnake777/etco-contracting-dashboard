import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CompiledQuery, sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db.js';

/**
 * Backups (SPEC §11, Decision 38).
 *  - JSON: complete and restorable. Form definitions, records, providers, notes, flags,
 *    reports, accounts and the full audit log, plus the layout of every data table.
 *  - Taken inside one REPEATABLE READ, READ ONLY transaction, so it is a consistent snapshot
 *    even while the other PCs keep working.
 *  - Restore (CLI only) goes into an empty database, never over live data.
 */

export const BACKUP_FORMAT = 'etco-backup';
export const BACKUP_VERSION = 1;

/** Live-only tables that are never backed up (they describe who is connected right now). */
const SKIP = new Set(['presence', 'record_locks', 'kysely_migration', 'kysely_migration_lock']);

export interface DataTableDef {
  name: string;
  columns: {
    name: string;
    type: string;
    notNull: boolean;
    identity: boolean;
    default: string | null;
  }[];
  constraints: { name: string; def: string }[];
  indexes: string[];
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  appVersion: string;
  migrations: string[];
  counts: Record<string, number>;
  core: Record<string, unknown[]>;
  data: (DataTableDef & { rows: unknown[] })[];
}

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const q = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`Unsafe name in backup: ${JSON.stringify(name)}`);
  return `"${name}"`;
};

/**
 * Builds the backup as JSON text. Rows are serialised by Postgres itself (json_agg), so
 * dates, numbers and JSON keep their exact form.
 */
export async function createBackupJson(
  db: Kysely<Database>,
  appVersion: string,
): Promise<{ json: string; counts: Record<string, number>; createdAt: string }> {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (trx) => {
      await sql`set transaction read only`.execute(trx);
      const createdAt = (await sql<{ t: string }>`select to_json(now())#>>'{}' as t`.execute(trx))
        .rows[0]!.t;
      const migrations = (
        await sql<{ name: string }>`select name from core.kysely_migration order by name`.execute(
          trx,
        )
      ).rows.map((r) => r.name);
      const tables = (
        await sql<{ schema: string; name: string }>`
        select n.nspname as schema, c.relname as name
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind = 'r' and n.nspname in ('core', 'data')
        order by n.nspname, c.relname`.execute(trx)
      ).rows.filter((t) => !(t.schema === 'core' && SKIP.has(t.name)));

      const counts: Record<string, number> = {};
      const coreParts: string[] = [];
      const dataParts: string[] = [];
      for (const t of tables) {
        const rows = (
          await sql
            .raw<{ j: string; n: number }>(
              `select coalesce(json_agg(t), '[]'::json)::text as j, count(*)::int as n from ${q(t.schema)}.${q(t.name)} t`,
            )
            .execute(trx)
        ).rows[0]!;
        counts[`${t.schema}.${t.name}`] = rows.n;
        if (t.schema === 'core') coreParts.push(`${JSON.stringify(t.name)}:${rows.j}`);
        else {
          const def = await dataTableDef(trx, t.name);
          const head = JSON.stringify(def);
          dataParts.push(`${head.slice(0, -1)},"rows":${rows.j}}`);
        }
      }
      const meta = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt,
        appVersion,
        migrations,
        counts,
      };
      const json = `${JSON.stringify(meta).slice(0, -1)},"core":{${coreParts.join(',')}},"data":[${dataParts.join(',')}]}`;
      return { json, counts, createdAt };
    });
}

async function dataTableDef(trx: Transaction<Database>, name: string): Promise<DataTableDef> {
  const columns = (
    await sql<{
      name: string;
      type: string;
      not_null: boolean;
      identity: string;
      def: string | null;
    }>`
      select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as not_null,
             a.attidentity as identity, pg_get_expr(d.adbin, d.adrelid) as def
      from pg_attribute a
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = ${`data.${name}`}::regclass and a.attnum > 0 and not a.attisdropped
      order by a.attnum`.execute(trx)
  ).rows;
  const constraints = (
    await sql<{ name: string; def: string }>`
      select conname as name, pg_get_constraintdef(oid) as def from pg_constraint
      where conrelid = ${`data.${name}`}::regclass order by contype = 'f', conname`.execute(trx)
  ).rows;
  const indexes = (
    await sql<{ def: string }>`
      select pg_get_indexdef(i.indexrelid) as def from pg_index i
      where i.indrelid = ${`data.${name}`}::regclass
        and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid)
      order by 1`.execute(trx)
  ).rows.map((r) => r.def);
  return {
    name,
    columns: columns.map((c) => ({
      name: c.name,
      type: c.type,
      notNull: c.not_null,
      identity: c.identity !== '',
      default: c.def,
    })),
    constraints,
    indexes,
  };
}

// ───────────── files on this PC (./backups) ─────────────

const FILE_RE = /^etco-backup-(\d{4}-\d{2}-\d{2})_(\d{4})(-auto)?\.json$/;

export function addisStamp(d = new Date()): { day: string; time: string } {
  const s = d.toLocaleString('sv-SE', { timeZone: 'Africa/Addis_Ababa' }); // 2025-10-02 14:05:09
  return { day: s.slice(0, 10), time: s.slice(11, 16).replace(':', '') };
}

export interface BackupFileInfo {
  name: string;
  size: number;
  createdAt: string;
  automatic: boolean;
  hasExcel: boolean;
}

export function listBackupFiles(dir: string): BackupFileInfo[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .map((f) => {
      const st = statSync(path.join(dir, f));
      return {
        name: f,
        size: st.size,
        createdAt: st.mtime.toISOString(),
        automatic: f.endsWith('-auto.json'),
        hasExcel: existsSync(path.join(dir, f.replace(/\.json$/, '.xlsx'))),
      };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Only names this app writes can be read back (no paths, no other files). */
export function backupPath(dir: string, name: string): string | null {
  const base = name.replace(/\.xlsx$/, '.json');
  if (!FILE_RE.test(base) || name.includes('/') || name.includes('\\')) return null;
  const p = path.join(dir, name);
  return existsSync(p) ? p : null;
}

export function writeBackupFiles(
  dir: string,
  json: string,
  xlsx: Buffer | null,
  automatic: boolean,
): string {
  mkdirSync(dir, { recursive: true });
  const { day, time } = addisStamp();
  const name = `etco-backup-${day}_${time}${automatic ? '-auto' : ''}.json`;
  writeFileSync(path.join(dir, name), json);
  if (xlsx) writeFileSync(path.join(dir, name.replace(/\.json$/, '.xlsx')), xlsx);
  return name;
}

/** Keeps the newest `keep` automatic backups; manual ones are never deleted. */
export function pruneAutomatic(dir: string, keep = 30): string[] {
  const auto = listBackupFiles(dir).filter((f) => f.automatic);
  const removed: string[] = [];
  for (const f of auto.slice(keep)) {
    for (const n of [f.name, f.name.replace(/\.json$/, '.xlsx')]) {
      const p = path.join(dir, n);
      if (existsSync(p)) unlinkSync(p);
    }
    removed.push(f.name);
  }
  return removed;
}

export function hasAutomaticBackupToday(dir: string): boolean {
  const { day } = addisStamp();
  return listBackupFiles(dir).some((f) => f.automatic && f.name.startsWith(`etco-backup-${day}_`));
}

// ───────────── restore (CLI only) ─────────────

const TYPE_OK =
  /^(bigint|integer|smallint|boolean|text|date|jsonb|numeric(\(\d+,\d+\))?|character\(\d+\)|character varying(\(\d+\))?|text\[\]|timestamp with time zone)$/;
const LIST = '[a-z0-9_]+(, [a-z0-9_]+)*';
const CONSTRAINT_OK = [
  new RegExp(`^PRIMARY KEY \\(${LIST}\\)$`),
  new RegExp(`^UNIQUE \\(${LIST}\\)$`),
  /^FOREIGN KEY \([a-z0-9_]+\) REFERENCES (core|data)\.[a-z0-9_]+\([a-z0-9_]+\)( ON DELETE CASCADE)?$/,
  /^CHECK \(\([a-z0-9_ ()<>=!.:+\-*/]+\)\)$/,
];
const INDEX_OK =
  /^CREATE (UNIQUE )?INDEX [a-z0-9_]+ ON data\.[a-z0-9_]+ USING btree \([a-z0-9_, ]+\)( WHERE \([a-z0-9_ ()<>=!.:+\-*/]+\))?$/;

/** Checks every piece of DDL in the file against the shapes the app itself creates. */
export function validateBackup(b: BackupFile): void {
  if (b.format !== BACKUP_FORMAT) throw new Error('This is not an ETCO backup file.');
  if (b.version !== BACKUP_VERSION) throw new Error(`Unsupported backup version ${b.version}.`);
  for (const name of Object.keys(b.core)) q(name);
  for (const t of b.data) {
    if (!/^(p|g)_\d+$|^l_\d+$/.test(t.name))
      throw new Error(`Unexpected table "${t.name}" in backup.`);
    for (const c of t.columns) {
      q(c.name);
      if (!TYPE_OK.test(c.type))
        throw new Error(`Unexpected column type "${c.type}" in data.${t.name}.`);
      if (c.default != null && !c.identity && !/^-?\d+$/.test(c.default))
        throw new Error(`Unexpected default in data.${t.name}.${c.name}.`);
    }
    for (const k of t.constraints) {
      q(k.name);
      if (k.def.includes('--') || !CONSTRAINT_OK.some((re) => re.test(k.def)))
        throw new Error(`Unexpected constraint in data.${t.name}: ${k.def}`);
    }
    for (const i of t.indexes)
      if (i.includes('--') || !INDEX_OK.test(i))
        throw new Error(`Unexpected index in data.${t.name}: ${i}`);
  }
}

/**
 * Restores a backup into an EMPTY database whose core schema has already been migrated
 * to the same migrations as the backup. One transaction: all or nothing.
 */
export async function restoreBackup(
  db: Kysely<Database>,
  b: BackupFile,
): Promise<Record<string, number>> {
  validateBackup(b);
  const have = (
    await sql<{ name: string }>`select name from core.kysely_migration order by name`.execute(db)
  ).rows.map((r) => r.name);
  if (JSON.stringify(have) !== JSON.stringify(b.migrations))
    throw new Error(
      `The backup was made with database version [${b.migrations.join(', ')}] but this database is at [${have.join(', ')}]. Use the app release that made the backup.`,
    );

  return db.transaction().execute(async (trx) => {
    const busy = (
      await sql<{ users: number; services: number; data: number }>`
        select (select count(*) from core.users)::int as users,
               (select count(*) from core.services)::int as services,
               (select count(*) from pg_tables where schemaname = 'data')::int as data`.execute(trx)
    ).rows[0]!;
    if (busy.users || busy.services || busy.data)
      throw new Error(
        'The target database is not empty. Restore only into a new, empty database (see README).',
      );

    // 1. Drop core foreign keys for the load (some tables refer to each other in a cycle), keep their definitions.
    const fks = (
      await sql<{ tbl: string; name: string; def: string }>`
        select c.conrelid::regclass::text as tbl, c.conname as name, pg_get_constraintdef(c.oid) as def
        from pg_constraint c join pg_namespace n on n.oid = c.connamespace
        where n.nspname = 'core' and c.contype = 'f'`.execute(trx)
    ).rows;
    for (const fk of fks)
      await sql.raw(`alter table ${fk.tbl} drop constraint ${q(fk.name)}`).execute(trx);

    // 2. Core rows (migration-seeded rows such as the default currencies are replaced).
    const counts: Record<string, number> = {};
    const coreTables = new Set(
      (
        await sql<{
          t: string;
        }>`select tablename as t from pg_tables where schemaname = 'core'`.execute(trx)
      ).rows.map((r) => r.t),
    );
    for (const [name, rows] of Object.entries(b.core)) {
      if (!coreTables.has(name) || SKIP.has(name))
        throw new Error(`The backup has an unknown table core.${name}.`);
      if (name !== 'audit_log') await sql.raw(`delete from core.${q(name)}`).execute(trx);
      counts[`core.${name}`] = await insertRows(trx, `core.${q(name)}`, rows);
    }

    // 3. Data tables: columns + keys/checks first, rows, then foreign keys and indexes.
    for (const t of b.data) {
      const cols = t.columns.map(
        (c) =>
          `${q(c.name)} ${c.type}${c.identity ? ' generated always as identity' : ''}${c.default != null && !c.identity ? ` default ${c.default}` : ''}${c.notNull ? ' not null' : ''}`,
      );
      await sql.raw(`create table data.${q(t.name)} (${cols.join(', ')})`).execute(trx);
      for (const k of t.constraints.filter((k) => !k.def.startsWith('FOREIGN KEY')))
        await sql
          .raw(`alter table data.${q(t.name)} add constraint ${q(k.name)} ${k.def}`)
          .execute(trx);
    }
    for (const t of b.data)
      counts[`data.${t.name}`] = await insertRows(trx, `data.${q(t.name)}`, t.rows);
    for (const t of b.data) {
      for (const k of t.constraints.filter((k) => k.def.startsWith('FOREIGN KEY')))
        await sql
          .raw(`alter table data.${q(t.name)} add constraint ${q(k.name)} ${k.def}`)
          .execute(trx);
      for (const i of t.indexes) await sql.raw(i).execute(trx);
    }

    // 4. Core foreign keys back on (this re-checks every row).
    for (const fk of fks)
      await sql.raw(`alter table ${fk.tbl} add constraint ${q(fk.name)} ${fk.def}`).execute(trx);

    // 5. Identity counters continue after the highest restored id.
    const ids = (
      await sql<{ tbl: string; col: string }>`
        select format('%I.%I', n.nspname, c.relname) as tbl, a.attname as col
        from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('core', 'data') and a.attidentity <> '' and c.relkind = 'r'`.execute(
        trx,
      )
    ).rows;
    for (const r of ids)
      await sql
        .raw(
          `select setval(pg_get_serial_sequence('${r.tbl}', '${r.col}'), coalesce((select max(${q(r.col)}) from ${r.tbl}), 0) + 1, false)`,
        )
        .execute(trx);

    // 6. Nobody is logged in or online after a restore.
    await sql`update core.sessions set logout_at = last_seen_at, logout_reason = 'expired' where logout_at is null`.execute(
      trx,
    );
    await sql`insert into core.audit_log (action, entity, meta) values ('backup.restore', 'system', ${JSON.stringify({ from: b.createdAt })}::jsonb)`.execute(
      trx,
    );
    return counts;
  });
}

async function insertRows(
  trx: Transaction<Database>,
  table: string,
  rows: unknown[],
): Promise<number> {
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = JSON.stringify(rows.slice(i, i + 500));
    await trx.executeQuery(
      CompiledQuery.raw(
        `insert into ${table} overriding system value select * from json_populate_recordset(null::${table}, $1::json)`,
        [chunk],
      ),
    );
  }
  return rows.length;
}
