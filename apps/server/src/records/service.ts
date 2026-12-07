import { CompiledQuery, sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import {
  computeProcess,
  isEmptyValue,
  isVisible,
  validateProcess,
  type DateRangeValue,
  type FieldDef,
  type FieldValue,
  type GroupDef,
  type Issue,
  type MoneyValue,
  type ProcessDef,
  type ProcessValues,
  type RecordDetail,
  type RecordSummary,
  type RecordValues,
} from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { audit, diff } from '../audit.js';
import { assertLockHeld, lockHolder, recordResource, type SessionRef } from '../locks.js';
import { loadService, type LoadedService } from '../forms/service.js';
import { ident, linkTable, tableRef, type PhysicalField } from '../forms/ddl.js';

type Trx = Transaction<Database>;
type Db = Kysely<Database> | Trx;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

// ───────────── create & list ─────────────

export async function createRecord(
  db: Kysely<Database>,
  who: SessionRef,
  serviceId: string,
  name: string,
): Promise<string> {
  const clean = z.string().trim().min(1, 'Give the record a name.').max(150).parse(name);
  return db.transaction().execute(async (trx) => {
    const svc = await trx
      .selectFrom('core.services')
      .select(['id', 'record_prefix', 'archived_at', 'name'])
      .where('id', '=', serviceId)
      .executeTakeFirst();
    if (!svc) throw new HttpError(404, 'not_found', 'Service not found.');
    if (svc.archived_at)
      throw new HttpError(409, 'archived', 'This service is archived; restore it to add records.');
    const c = await sql<{ n: number }>`
      insert into core.record_counters (service_id, last_value) values (${serviceId}, 1)
      on conflict (service_id) do update set last_value = core.record_counters.last_value + 1
      returning last_value as n`.execute(trx);
    const code = `${svc.record_prefix}-${String(c.rows[0]!.n).padStart(4, '0')}`;
    const r = await trx
      .insertInto('core.records')
      .values({
        service_id: serviceId,
        record_code: code,
        name: clean,
        created_by: who.userId,
        updated_by: who.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'record.create',
      entity: 'record',
      entityId: String(r.id),
      after: { code, name: clean, service: svc.name },
    });
    return String(r.id);
  });
}

/** All registered reference numbers with the record they belong to, newest first. */
export async function listReferences(db: Kysely<Database>) {
  const rows = await db
    .selectFrom('core.reference_registry as rr')
    .innerJoin('core.records as r', 'r.id', 'rr.record_id')
    .select(['rr.reference', 'rr.kind', 'r.record_code', 'r.name'])
    .orderBy('rr.id', 'desc')
    .limit(5000)
    .execute();
  return rows.map((x) => ({
    reference: x.reference,
    kind: x.kind,
    recordCode: x.record_code,
    recordName: x.name,
  }));
}

export async function listRecords(
  db: Kysely<Database>,
  q: { serviceId?: string; search?: string; status?: string },
): Promise<RecordSummary[]> {
  let query = db
    .selectFrom('core.records as r')
    .innerJoin('core.services as s', 's.id', 'r.service_id')
    .leftJoin('core.users as cu', 'cu.id', 'r.created_by')
    .leftJoin('core.users as uu', 'uu.id', 'r.updated_by')
    .leftJoin(
      (eb) =>
        eb
          .selectFrom('core.record_locks as l')
          .innerJoin('core.users as lu', 'lu.id', 'l.user_id')
          .select(['l.resource', 'lu.full_name'])
          .where('l.heartbeat_at', '>=', sql<Date>`now() - interval '60 seconds'`)
          .as('lk'),
      (join) => join.on(sql`lk.resource`, '=', sql`'record:' || r.id`),
    )
    .select([
      'r.id',
      'r.record_code',
      'r.name',
      'r.status',
      'r.service_id',
      's.name as service_name',
      'r.created_at',
      'r.updated_at',
      sql<
        string | null
      >`case when cu.deleted_at is null then cu.full_name else cu.full_name || ' (deleted)' end`.as(
        'created_by',
      ),
      sql<
        string | null
      >`case when uu.deleted_at is null then uu.full_name else uu.full_name || ' (deleted)' end`.as(
        'updated_by',
      ),
      sql<string | null>`lk.full_name`.as('locked_by'),
      sql<
        string[]
      >`coalesce((select array_agg(reference order by kind, id) from core.reference_registry rr where rr.record_id = r.id), '{}')`.as(
        'refs',
      ),
    ])
    .where('r.archived_at', 'is', null);
  if (q.serviceId) query = query.where('r.service_id', '=', q.serviceId);
  if (q.status === 'draft' || q.status === 'complete')
    query = query.where('r.status', '=', q.status);
  if (q.search?.trim()) {
    const like = `%${q.search.trim().toLowerCase()}%`;
    query = query.where((eb) =>
      eb.or([
        eb(sql`lower(r.name)`, 'like', like),
        eb(sql`lower(r.record_code)`, 'like', like),
        eb(
          sql<boolean>`exists (select 1 from core.reference_registry rr where rr.record_id = r.id and lower(rr.reference) like ${like})`,
          '=',
          true,
        ),
      ]),
    );
  }
  const rows = await query.orderBy('r.updated_at', 'desc').limit(500).execute();
  return rows.map((r) => ({
    id: String(r.id),
    code: r.record_code,
    name: r.name,
    serviceId: String(r.service_id),
    serviceName: r.service_name,
    status: r.status,
    references: r.refs ?? [],
    createdAt: iso(r.created_at)!,
    createdBy: r.created_by,
    updatedAt: iso(r.updated_at)!,
    updatedBy: r.updated_by,
    lockedBy: r.locked_by,
  }));
}

// ───────────── reading values ─────────────

const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function readCell(
  f: FieldDef,
  p: PhysicalField,
  row: Record<string, unknown>,
  links: Map<string, string[]>,
  ownerId: string,
): FieldValue {
  const c = p.column;
  switch (f.type) {
    case 'number':
    case 'calc':
      return numOrNull(row[c]);
    case 'money':
      return {
        amount: numOrNull(row[c]),
        currency: (row[`${c}_cur`] as string | null) ?? null,
        usdRate: numOrNull(row[`${c}_rate`]),
      };
    case 'daterange':
      return {
        start: (row[`${c}_start`] as string | null) ?? null,
        end: (row[`${c}_end`] as string | null) ?? null,
      };
    case 'multiselect':
      return (row[c] as string[] | null) ?? [];
    case 'providers':
      return links.get(`${f.id}:${ownerId}`) ?? [];
    case 'provider':
      return row[c] == null ? null : String(row[c]);
    case 'existnot':
      return (row[c] as boolean | null) ?? null;
    default:
      return (row[c] as string | null) ?? null;
  }
}

async function loadLinks(
  db: Db,
  fields: FieldDef[],
  ownerIds: string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  const pf = fields.filter((f) => f.type === 'providers');
  if (!pf.length || !ownerIds.length) return map;
  const owners = ownerIds.map((o) => String(Number(o))).join(',');
  const q = pf
    .map(
      (f) =>
        `select ${Number(f.id)}::text as fid, owner_id::text, provider_id::text, sort from ${tableRef(linkTable(f.id))} where owner_id in (${owners})`,
    )
    .join(' union all ');
  const rows = await sql
    .raw<{ fid: string; owner_id: string; provider_id: string; sort: number }>(`${q} order by sort`)
    .execute(db);
  for (const r of rows.rows) {
    const k = `${r.fid}:${r.owner_id}`;
    map.set(k, [...(map.get(k) ?? []), r.provider_id]);
  }
  return map;
}

/** Reads every process (including archived fields' values, shown read-only). */
export async function readValues(
  db: Db,
  loaded: LoadedService,
  recordId: string,
): Promise<RecordValues> {
  const out: RecordValues = {};
  for (const p of loaded.def.processes) {
    const table = loaded.processTables.get(p.id)!;
    const row = ((
      await sql
        .raw(`select * from ${tableRef(table)} where record_id = ${Number(recordId)}`)
        .execute(db)
    ).rows[0] ?? {}) as Record<string, unknown>;
    const topFields = p.items
      .filter((i) => i.kind === 'field')
      .map((i) => (i as { field: FieldDef }).field);
    const groups = p.items
      .filter((i) => i.kind === 'group')
      .map((i) => (i as { group: GroupDef }).group);
    const groupRows = new Map<string, Record<string, unknown>[]>();
    for (const g of groups) {
      const gt = loaded.groupTables.get(g.id)!;
      groupRows.set(
        g.id,
        (
          await sql
            .raw(
              `select * from ${tableRef(gt)} where record_id = ${Number(recordId)} order by sort, id`,
            )
            .execute(db)
        ).rows as Record<string, unknown>[],
      );
    }
    const links = await loadLinks(db, topFields, [recordId]);
    const pv: ProcessValues = { fields: {}, groups: {} };
    for (const f of topFields)
      pv.fields[f.key] = readCell(f, loaded.storage.get(f.id)!, row, links, recordId);
    for (const g of groups) {
      const rows = groupRows.get(g.id)!;
      const glinks = await loadLinks(
        db,
        g.fields,
        rows.map((r) => String(r.id)),
      );
      pv.groups[g.key] = rows.map((r) => ({
        id: String(r.id),
        values: Object.fromEntries(
          g.fields.map((f) => [
            f.key,
            readCell(f, loaded.storage.get(f.id)!, r, glinks, String(r.id)),
          ]),
        ),
      }));
    }
    out[p.key] = pv;
  }
  return out;
}

export async function getRecord(
  db: Kysely<Database>,
  recordId: string,
  mySessionId: string,
): Promise<RecordDetail> {
  const r = await db
    .selectFrom('core.records as r')
    .innerJoin('core.services as s', 's.id', 'r.service_id')
    .leftJoin('core.users as cu', 'cu.id', 'r.created_by')
    .leftJoin('core.users as uu', 'uu.id', 'r.updated_by')
    .select([
      'r.id',
      'r.record_code',
      'r.name',
      'r.status',
      'r.version',
      'r.service_id',
      's.name as service_name',
      'r.created_at',
      'r.updated_at',
      'cu.full_name as created_by',
      'uu.full_name as updated_by',
      'cu.deleted_at as cu_del',
      'uu.deleted_at as uu_del',
    ])
    .where('r.id', '=', recordId)
    .executeTakeFirst();
  if (!r) throw new HttpError(404, 'not_found', 'Record not found.');
  const loaded = await loadService(db, String(r.service_id));
  const values = await readValues(db, loaded, recordId);
  const lock = await lockHolder(db, recordResource(recordId), mySessionId);
  const refs = await db
    .selectFrom('core.reference_registry')
    .select('reference')
    .where('record_id', '=', recordId)
    .orderBy('kind')
    .orderBy('id')
    .execute();
  return {
    id: String(r.id),
    code: r.record_code,
    name: r.name,
    serviceId: String(r.service_id),
    serviceName: r.service_name,
    status: r.status,
    version: r.version,
    references: refs.map((x) => x.reference),
    createdAt: iso(r.created_at)!,
    createdBy: r.created_by ? `${r.created_by}${r.cu_del ? ' (deleted)' : ''}` : null,
    updatedAt: iso(r.updated_at)!,
    updatedBy: r.updated_by ? `${r.updated_by}${r.uu_del ? ' (deleted)' : ''}` : null,
    lockedBy: lock && !lock.mine ? lock.userName : null,
    values,
    service: loaded.def,
    lock,
  };
}

// ───────────── saving ─────────────

export const saveSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  version: z.number().int(),
  values: z.record(
    z.string(),
    z.object({
      fields: z.record(z.string(), z.any()).default({}),
      groups: z
        .record(
          z.string(),
          z.array(
            z.object({
              id: z.string().regex(/^\d+$/).optional(),
              values: z.record(z.string(), z.any()).default({}),
            }),
          ),
        )
        .default({}),
    }),
  ),
});

function cellsFor(
  f: FieldDef,
  p: PhysicalField,
  v: FieldValue | undefined,
): Record<string, unknown> {
  const c = p.column;
  const empty = isEmptyValue(f.type, v ?? null);
  switch (f.type) {
    case 'money': {
      const m = (v ?? {}) as MoneyValue;
      return {
        [c]: empty ? null : m.amount,
        [`${c}_cur`]: m.currency ?? null,
        [`${c}_rate`]: m.usdRate ?? null,
      };
    }
    case 'daterange': {
      const r = (v ?? {}) as DateRangeValue;
      return { [`${c}_start`]: r.start || null, [`${c}_end`]: r.end || null };
    }
    case 'multiselect':
      return { [c]: empty ? null : (v as string[]) };
    case 'providers':
      return {};
    case 'text':
    case 'longtext':
    case 'reference':
      return { [c]: empty ? null : String(v).trim() };
    default:
      return { [c]: empty ? null : v };
  }
}

async function writeRow(
  trx: Trx,
  table: string,
  cells: Record<string, unknown>,
  where: { recordId?: string; rowId?: string; insertGroupRow?: { recordId: string; sort: number } },
): Promise<string> {
  const cols = Object.keys(cells);
  const vals = cols.map((c) => cells[c]);
  const T = tableRef(table);
  if (where.recordId) {
    // process row: upsert by record_id
    const colSql = ['record_id', ...cols].map(ident).join(', ');
    const placeholders = [where.recordId, ...vals].map((_, i) => `$${i + 1}`).join(', ');
    const update = cols.length
      ? `do update set ${cols.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(', ')}`
      : 'do nothing';
    await trx.executeQuery(
      CompiledQuery.raw(
        `insert into ${T} (${colSql}) values (${placeholders}) on conflict (record_id) ${update}`,
        [where.recordId, ...vals],
      ),
    );
    return where.recordId;
  }
  if (where.rowId) {
    if (cols.length) {
      await trx.executeQuery(
        CompiledQuery.raw(
          `update ${T} set ${cols.map((c, i) => `${ident(c)} = $${i + 1}`).join(', ')} where id = $${cols.length + 1}`,
          [...vals, where.rowId],
        ),
      );
    }
    return where.rowId;
  }
  const g = where.insertGroupRow!;
  const colSql = ['record_id', 'sort', ...cols].map(ident).join(', ');
  const params = [g.recordId, g.sort, ...vals];
  const r = await trx.executeQuery<{ id: string }>(
    CompiledQuery.raw(
      `insert into ${T} (${colSql}) values (${params.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      params,
    ),
  );
  return String(r.rows[0]!.id);
}

async function writeLinks(trx: Trx, fieldId: string, ownerId: string, providerIds: string[]) {
  const T = tableRef(linkTable(fieldId));
  await trx.executeQuery(CompiledQuery.raw(`delete from ${T} where owner_id = $1`, [ownerId]));
  for (const [i, pid] of providerIds.entries()) {
    await trx.executeQuery(
      CompiledQuery.raw(`insert into ${T} (owner_id, provider_id, sort) values ($1, $2, $3)`, [
        ownerId,
        pid,
        i,
      ]),
    );
  }
}

/** Human-readable flat view of values, for field-level audit (labels, provider names). */
function flatten(
  def: ProcessDef[],
  values: RecordValues,
  providerNames: Map<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const show = (f: FieldDef, v: FieldValue | undefined): unknown => {
    if (isEmptyValue(f.type, v ?? null)) return null;
    if (f.type === 'provider') return providerNames.get(String(v)) ?? `#${v}`;
    if (f.type === 'providers')
      return (v as string[]).map((id) => providerNames.get(id) ?? `#${id}`);
    if (f.type === 'select') return f.options.choices?.find((c) => c.value === v)?.label ?? v;
    if (f.type === 'multiselect')
      return (v as string[]).map((x) => f.options.choices?.find((c) => c.value === x)?.label ?? x);
    if (f.type === 'existnot') return v ? 'Exist' : 'Not';
    if (f.type === 'money') {
      const m = v as MoneyValue;
      return `${m.amount} ${m.currency ?? ''}${m.usdRate ? ` @${m.usdRate}` : ''}`.trim();
    }
    if (f.type === 'daterange') {
      const r = v as DateRangeValue;
      return `${r.start ?? '…'} → ${r.end ?? '…'}`;
    }
    return v;
  };
  for (const p of def) {
    const pv = values[p.key];
    if (!pv) continue;
    for (const it of p.items) {
      if (it.kind === 'field')
        out[`${p.name} › ${it.field.label}`] = show(it.field, pv.fields[it.field.key]);
      else
        (pv.groups[it.group.key] ?? []).forEach((row, i) => {
          for (const f of it.group.fields)
            out[`${p.name} › ${it.group.label} #${i + 1} › ${f.label}`] = show(
              f,
              row.values[f.key],
            );
        });
    }
  }
  return out;
}

export interface SaveResult {
  version: number;
  status: 'draft' | 'complete';
  warnings: Issue[];
  missingRequired: Issue[];
}

/**
 * Saves a whole record atomically (Decision 23 + atomicity): caller must hold the record
 * lock; the version must match; everything (process rows, group rows, provider links,
 * reference registry, provider flags, audit) commits together or not at all.
 */
export async function saveRecord(
  db: Kysely<Database>,
  who: SessionRef,
  recordId: string,
  raw: unknown,
): Promise<SaveResult> {
  const input = saveSchema.parse(raw);
  return db.transaction().execute(async (trx) => {
    await assertLockHeld(trx, recordResource(recordId), who);
    const rec = await trx
      .selectFrom('core.records')
      .selectAll()
      .where('id', '=', recordId)
      .forUpdate()
      .executeTakeFirst();
    if (!rec) throw new HttpError(404, 'not_found', 'Record not found.');
    if (rec.version !== input.version) {
      throw new HttpError(
        409,
        'stale',
        'This record changed since you opened it. Reload to see the latest version.',
      );
    }
    const loaded = await loadService(trx, String(rec.service_id));
    const before = await readValues(trx, loaded, recordId);
    const active = loaded.def.processes.filter((p) => !p.archivedAt);

    // 1) compute + validate everything first
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    const missing: Issue[] = [];
    const computed: RecordValues = {};
    for (const p of active) {
      const incoming = (input.values[p.key] ?? { fields: {}, groups: {} }) as ProcessValues;
      const pv = computeProcess(p, incoming);
      const v = validateProcess(p, pv);
      errors.push(...v.errors);
      warnings.push(...v.warnings);
      missing.push(...v.missingRequired);
      computed[p.key] = pv;
    }
    // providers referenced must exist
    const providerIds = new Set<string>();
    for (const p of active)
      for (const f of collectFields(p)) {
        for (const v of valuesOf(computed[p.key]!, f)) {
          if (f.type === 'provider' && v) providerIds.add(String(v));
          if (f.type === 'providers') for (const x of (v as string[]) ?? []) providerIds.add(x);
        }
      }
    const known = providerIds.size
      ? await trx
          .selectFrom('core.providers')
          .select(['id', 'name', 'is_blacklisted', 'removed_from_shortlist'])
          .where('id', 'in', [...providerIds])
          .execute()
      : [];
    if (known.length !== providerIds.size)
      errors.push({
        path: '',
        label: 'Providers',
        message: 'A selected service provider no longer exists. Pick it again.',
      });
    if (errors.length)
      throw new HttpError(400, 'validation', errors.map((e) => e.message).join(' · '), {
        errors,
        warnings,
      });

    // 2) references: unique across the whole system (Decision 2)
    const refs: { reference: string; kind: string; fieldId: string; rowRef: string }[] = [];
    for (const p of active) {
      for (const it of p.items) {
        if (it.kind === 'field' && it.field.type === 'reference' && !it.field.archivedAt) {
          const v = computed[p.key]!.fields[it.field.key];
          if (typeof v === 'string' && v.trim())
            refs.push({
              reference: v.trim(),
              kind: it.field.options.referenceKind ?? 'other',
              fieldId: it.field.id,
              rowRef: '',
            });
        }
        if (it.kind === 'group' && !it.group.archivedAt) {
          for (const f of it.group.fields.filter((x) => x.type === 'reference' && !x.archivedAt)) {
            (computed[p.key]!.groups[it.group.key] ?? []).forEach((row, i) => {
              const v = row.values[f.key];
              if (typeof v === 'string' && v.trim())
                refs.push({
                  reference: v.trim(),
                  kind: f.options.referenceKind ?? 'other',
                  fieldId: f.id,
                  rowRef: `${it.group.key}[${i}]`,
                });
            });
          }
        }
      }
    }
    const seen = new Map<string, string>();
    for (const r of refs) {
      const k = r.reference.toLowerCase();
      if (seen.has(k))
        throw new HttpError(
          409,
          'duplicate_reference',
          `The reference "${r.reference}" is used twice in this record. References must be unique.`,
        );
      seen.set(k, r.reference);
    }
    if (refs.length) {
      const clash = await trx
        .selectFrom('core.reference_registry as rr')
        .innerJoin('core.records as r', 'r.id', 'rr.record_id')
        .select(['rr.reference', 'r.record_code', 'r.name'])
        .where(sql<string>`lower(btrim(rr.reference))`, 'in', [...seen.keys()])
        .where('rr.record_id', '<>', recordId)
        .executeTakeFirst();
      if (clash) {
        throw new HttpError(
          409,
          'duplicate_reference',
          `The reference "${clash.reference}" is already used by ${clash.record_code} (${clash.name}). References must be unique across the whole system.`,
        );
      }
    }

    // 3) write process rows, group rows and provider links
    for (const p of active) {
      const pv = computed[p.key]!;
      const pTable = loaded.processTables.get(p.id)!;
      const cells: Record<string, unknown> = {};
      for (const it of p.items) {
        if (it.kind !== 'field' || it.field.archivedAt) continue;
        Object.assign(
          cells,
          cellsFor(it.field, loaded.storage.get(it.field.id)!, pv.fields[it.field.key]),
        );
      }
      await writeRow(trx, pTable, cells, { recordId });
      for (const it of p.items) {
        if (it.kind === 'field' && it.field.type === 'providers' && !it.field.archivedAt) {
          await writeLinks(trx, it.field.id, recordId, (pv.fields[it.field.key] as string[]) ?? []);
        }
      }
      for (const it of p.items) {
        if (it.kind !== 'group' || it.group.archivedAt) continue;
        const g = it.group;
        const gTable = loaded.groupTables.get(g.id)!;
        const rows = pv.groups[g.key] ?? [];
        const existing = new Set((before[p.key]?.groups[g.key] ?? []).map((r) => r.id!));
        const kept = new Set<string>();
        for (const [i, row] of rows.entries()) {
          const cells2: Record<string, unknown> = {};
          for (const f of g.fields.filter((x) => !x.archivedAt))
            Object.assign(cells2, cellsFor(f, loaded.storage.get(f.id)!, row.values[f.key]));
          let rowId: string;
          if (row.id) {
            if (!existing.has(row.id))
              throw new HttpError(
                400,
                'validation',
                'A row does not belong to this record. Reload and try again.',
              );
            rowId = await writeRow(trx, gTable, cells2, { rowId: row.id });
            await trx.executeQuery(
              CompiledQuery.raw(`update ${tableRef(gTable)} set sort = $1 where id = $2`, [
                i,
                row.id,
              ]),
            );
          } else {
            rowId = await writeRow(trx, gTable, cells2, { insertGroupRow: { recordId, sort: i } });
          }
          kept.add(rowId);
          for (const f of g.fields.filter((x) => x.type === 'providers' && !x.archivedAt)) {
            await writeLinks(trx, f.id, rowId, (row.values[f.key] as string[]) ?? []);
          }
        }
        const removed = [...existing].filter((id) => !kept.has(id));
        if (removed.length) {
          await trx.executeQuery(
            CompiledQuery.raw(
              `delete from ${tableRef(gTable)} where record_id = $1 and id = any($2::bigint[])`,
              [recordId, removed],
            ),
          );
        }
      }
    }

    // 4) reference registry
    await trx.deleteFrom('core.reference_registry').where('record_id', '=', recordId).execute();
    for (const r of refs) {
      await trx
        .insertInto('core.reference_registry')
        .values({ reference: r.reference, kind: r.kind, record_id: recordId, field_id: r.fieldId })
        .execute();
    }

    // 5) contractual measures flag providers (warning only, Decision 10)
    const names = new Map(known.map((k) => [String(k.id), k.name]));
    for (const p of active) {
      for (const it of p.items) {
        if (it.kind !== 'group' || it.group.archivedAt) continue;
        const typeF = it.group.fields.find((f) => f.options.role === 'measure_type');
        const provF = it.group.fields.find((f) => f.options.role === 'measure_provider');
        if (!typeF || !provF) continue;
        for (const row of computed[p.key]!.groups[it.group.key] ?? []) {
          const t = row.values[typeF.key];
          const pid = row.values[provF.key];
          if (!pid || (t !== 'blacklist' && t !== 'removal_from_shortlist')) continue;
          const col = t === 'blacklist' ? 'is_blacklisted' : 'removed_from_shortlist';
          const upd = await trx
            .updateTable('core.providers')
            .set({ [col]: true, updated_by: who.userId, updated_at: sql`clock_timestamp()` })
            .where('id', '=', String(pid))
            .where(col, '=', false)
            .executeTakeFirst();
          if (Number(upd.numUpdatedRows) > 0) {
            await audit(trx, {
              userId: who.userId,
              sessionId: who.sessionId,
              action: 'provider.flag',
              entity: 'provider',
              entityId: String(pid),
              after: { [col]: true },
              meta: { fromRecord: rec.record_code, name: names.get(String(pid)) },
            });
          }
        }
      }
    }

    // 6) status, version, audit
    const after = await readValues(trx, loaded, recordId);
    const allProviderIds = new Set<string>(providerIds);
    for (const p of loaded.def.processes)
      for (const f of collectFields(p))
        for (const v of valuesOf(before[p.key] ?? { fields: {}, groups: {} }, f)) {
          if (f.type === 'provider' && v) allProviderIds.add(String(v));
          if (f.type === 'providers') for (const x of (v as string[]) ?? []) allProviderIds.add(x);
        }
    const nameRows = allProviderIds.size
      ? await trx
          .selectFrom('core.providers')
          .select(['id', 'name'])
          .where('id', 'in', [...allProviderIds])
          .execute()
      : [];
    const pnames = new Map(nameRows.map((r) => [String(r.id), r.name]));
    const d = diff(
      flatten(loaded.def.processes, before, pnames),
      flatten(loaded.def.processes, after, pnames),
    );
    const status = missing.length ? 'draft' : 'complete';
    const newName = input.name ?? rec.name;
    const meta = diff({ name: rec.name, status: rec.status }, { name: newName, status });
    const version = rec.version + 1;
    await trx
      .updateTable('core.records')
      .set({
        name: newName,
        status,
        version,
        updated_by: who.userId,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', recordId)
      .execute();
    if (d || meta) {
      await audit(trx, {
        userId: who.userId,
        sessionId: who.sessionId,
        action: 'record.update',
        entity: 'record',
        entityId: recordId,
        before: { ...(meta?.before ?? {}), ...(d?.before ?? {}) },
        after: { ...(meta?.after ?? {}), ...(d?.after ?? {}) },
        meta: { code: rec.record_code, version },
      });
    }
    return { version, status, warnings, missingRequired: missing };
  });
}

function collectFields(p: ProcessDef): FieldDef[] {
  const out: FieldDef[] = [];
  for (const it of p.items) {
    if (it.kind === 'field') out.push(it.field);
    else out.push(...it.group.fields);
  }
  return out;
}
function valuesOf(pv: ProcessValues, f: FieldDef): FieldValue[] {
  if (f.key in (pv.fields ?? {})) return [pv.fields[f.key] ?? null];
  const out: FieldValue[] = [];
  for (const rows of Object.values(pv.groups ?? {}))
    for (const r of rows) if (f.key in r.values) out.push(r.values[f.key] ?? null);
  return out;
}

export async function renameRecord(
  db: Kysely<Database>,
  who: SessionRef,
  recordId: string,
  name: string,
) {
  const clean = z.string().trim().min(1).max(150).parse(name);
  await db.transaction().execute(async (trx) => {
    await assertLockHeld(trx, recordResource(recordId), who);
    const r = await trx
      .selectFrom('core.records')
      .select(['name', 'version'])
      .where('id', '=', recordId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('core.records')
      .set({
        name: clean,
        version: r.version + 1,
        updated_by: who.userId,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', recordId)
      .execute();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'record.update',
      entity: 'record',
      entityId: recordId,
      before: { name: r.name },
      after: { name: clean },
    });
  });
}

export async function recordHistory(db: Kysely<Database>, recordId: string) {
  const rows = await db
    .selectFrom('core.audit_log as a')
    .leftJoin('core.users as u', 'u.id', 'a.user_id')
    .select([
      'a.id',
      'a.at',
      'a.action',
      'a.before',
      'a.after',
      'a.meta',
      'u.full_name',
      'u.deleted_at',
    ])
    .where('a.entity', '=', 'record')
    .where('a.entity_id', '=', recordId)
    .orderBy('a.id', 'desc')
    .limit(200)
    .execute();
  return rows.map((r) => ({
    id: String(r.id),
    at: iso(r.at)!,
    action: r.action,
    userName: r.full_name ? `${r.full_name}${r.deleted_at ? ' (deleted)' : ''}` : 'System',
    before: r.before,
    after: r.after,
    meta: r.meta,
  }));
}

export { isVisible };
