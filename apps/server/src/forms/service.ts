import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import {
  FIELD_TYPES,
  formulaRefs,
  slugKey,
  type ArchiveRequestRow,
  type FieldDef,
  type FieldOptions,
  type FieldRules,
  type GroupDef,
  type ProcessDef,
  type ServiceDef,
  type ServiceSummary,
  type Visibility,
} from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { audit, diff } from '../audit.js';
import { assertLockHeld, formResource } from '../locks.js';
import {
  addFieldStorage,
  applyRules,
  createGroupTable,
  createProcessTable,
  dropFieldStorage,
  fieldsWithData,
  physical,
  type DdlLog,
  type PhysicalField,
} from './ddl.js';

type Trx = Transaction<Database>;
export interface Actor {
  userId: string | null;
  sessionId: string | null;
  /** System seeding bypasses the form lock. */
  system?: boolean;
}

// ───────────── input schemas ─────────────

const label = z
  .string()
  .trim()
  .min(1, 'A name is required.')
  .max(80, 'Keep names under 80 characters.');
const visibilitySchema = z
  .object({
    field: z.string(),
    op: z.enum(['eq', 'includes', 'truthy']),
    value: z.string().optional(),
  })
  .nullable();
const rulesSchema = z
  .object({
    required: z.boolean().optional(),
    unique: z.boolean().optional(),
    integer: z.boolean().optional(),
    min: z.number().finite().nullable().optional(),
    max: z.number().finite().nullable().optional(),
  })
  .strict();
const choiceSchema = z.object({
  // '' = a new option; the server names it from its label.
  value: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .regex(/^[a-z0-9_]{1,40}$/)
      .optional(),
  ),
  label: z.string().trim().min(1, 'Every option needs a name.').max(80),
  archived: z.boolean().optional(),
});
const optionsSchema = z
  .object({
    choices: z.array(choiceSchema).max(200).optional(),
    formula: z.string().max(300).optional(),
    autoSum: z.object({ group: z.string(), field: z.string() }).nullable().optional(),
    role: z.string().optional(),
    referenceKind: z.enum(['eoi', 'rfq', 'addendum', 'other']).optional(),
    unit: z.string().max(20).optional(),
    placeholder: z.string().max(80).optional(),
    suggestReferences: z.boolean().optional(),
  })
  .strict();

export const fieldInputSchema = z.object({
  label,
  type: z.enum(FIELD_TYPES),
  groupId: z.string().regex(/^\d+$/).nullable().optional(),
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .optional(),
  rules: rulesSchema.default({}),
  options: optionsSchema.default({}),
  visibility: visibilitySchema.optional(),
  helpText: z.string().max(300).nullable().optional(),
});
export type FieldInput = z.infer<typeof fieldInputSchema>;
export const fieldPatchSchema = fieldInputSchema.omit({ groupId: true, key: true }).partial();

// ───────────── loading ─────────────

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

interface FieldRow {
  id: string;
  process_id: string;
  group_id: string | null;
  key: string;
  column_name: string;
  label: string;
  type: FieldDef['type'];
  rules: FieldRules;
  visibility: Visibility | null;
  options: FieldOptions | null;
  help_text: string | null;
  sort: number;
  archived_at: Date | null;
}

export interface LoadedService {
  def: ServiceDef;
  /** Physical storage of every field (active and archived), by field id. */
  storage: Map<string, PhysicalField>;
  processTables: Map<string, string>;
  groupTables: Map<string, string>;
}

export async function loadService(
  db: Kysely<Database> | Trx,
  serviceId: string,
  opts: { withDataFlags?: boolean } = {},
): Promise<LoadedService> {
  const svc = await db
    .selectFrom('core.services')
    .selectAll()
    .where('id', '=', serviceId)
    .executeTakeFirst();
  if (!svc) throw new HttpError(404, 'not_found', 'Service not found.');
  const procs = await db
    .selectFrom('core.processes')
    .selectAll()
    .where('service_id', '=', serviceId)
    .orderBy('sort')
    .orderBy('id')
    .execute();
  const pids = procs.map((p) => p.id);
  const groups = pids.length
    ? await db
        .selectFrom('core.field_groups')
        .selectAll()
        .where('process_id', 'in', pids)
        .orderBy('sort')
        .orderBy('id')
        .execute()
    : [];
  const fields = (
    pids.length
      ? await db
          .selectFrom('core.fields')
          .selectAll()
          .where('process_id', 'in', pids)
          .orderBy('sort')
          .orderBy('id')
          .execute()
      : []
  ) as FieldRow[];
  const pending = fields.length
    ? await db
        .selectFrom('core.archive_requests')
        .select(['id', 'field_id'])
        .where('status', '=', 'pending')
        .where(
          'field_id',
          'in',
          fields.map((f) => f.id),
        )
        .execute()
    : [];
  const pendingBy = new Map(pending.map((p) => [String(p.field_id), String(p.id)]));

  const processTables = new Map(procs.map((p) => [String(p.id), p.table_name as string]));
  const groupTables = new Map(groups.map((g) => [String(g.id), g.table_name as string]));
  const storage = new Map<string, PhysicalField>();
  const toDef = (f: FieldRow): FieldDef => ({
    id: String(f.id),
    key: f.key,
    label: f.label,
    type: f.type,
    rules: f.rules ?? {},
    options: f.options ?? {},
    visibility: f.visibility ?? null,
    helpText: f.help_text,
    sort: f.sort,
    archivedAt: iso(f.archived_at),
    pendingArchiveRequest: pendingBy.get(String(f.id)) ?? null,
  });
  for (const f of fields) {
    const inGroup = f.group_id != null;
    const table = inGroup
      ? groupTables.get(String(f.group_id))!
      : processTables.get(String(f.process_id))!;
    storage.set(String(f.id), physical(toDef(f), f.column_name, table, inGroup));
  }
  let withData = new Set<string>();
  if (opts.withDataFlags) withData = await fieldsWithData(db, [...storage.values()]);

  const def: ServiceDef = {
    id: String(svc.id),
    code: svc.code,
    name: svc.name,
    recordPrefix: svc.record_prefix,
    isBuiltin: svc.is_builtin,
    schemaVersion: svc.schema_version,
    archivedAt: iso(svc.archived_at),
    processes: procs.map((p): ProcessDef => {
      const items: { sort: number; id: number; item: ProcessDef['items'][number] }[] = [];
      for (const f of fields.filter(
        (x) => String(x.process_id) === String(p.id) && x.group_id == null,
      )) {
        const d = toDef(f);
        if (opts.withDataFlags) d.hasData = withData.has(d.id);
        items.push({ sort: f.sort, id: Number(f.id), item: { kind: 'field', field: d } });
      }
      for (const g of groups.filter((x) => String(x.process_id) === String(p.id))) {
        const gd: GroupDef = {
          id: String(g.id),
          key: g.key,
          label: g.label,
          visibility: g.visibility ?? null,
          helpText: g.help_text,
          sort: g.sort,
          archivedAt: iso(g.archived_at),
          fields: fields
            .filter((f) => String(f.group_id) === String(g.id))
            .map((f) => {
              const d = toDef(f);
              if (opts.withDataFlags) d.hasData = withData.has(d.id);
              return d;
            }),
        };
        items.push({ sort: g.sort, id: Number(g.id), item: { kind: 'group', group: gd } });
      }
      items.sort((a, b) => a.sort - b.sort || a.id - b.id);
      return {
        id: String(p.id),
        key: p.key,
        name: p.name,
        sort: p.sort,
        archivedAt: iso(p.archived_at),
        items: items.map((i) => i.item),
      };
    }),
  };
  return { def, storage, processTables, groupTables };
}

export async function listServices(db: Kysely<Database>): Promise<ServiceSummary[]> {
  const rows = await db
    .selectFrom('core.services as s')
    .leftJoin('core.users as u', 'u.id', 's.updated_by')
    .select([
      's.id',
      's.code',
      's.name',
      's.record_prefix',
      's.is_builtin',
      's.archived_at',
      's.updated_at',
      'u.full_name as updated_by_name',
      sql<number>`(select count(*)::int from core.processes p where p.service_id = s.id and p.archived_at is null)`.as(
        'process_count',
      ),
      sql<number>`(select count(*)::int from core.records r where r.service_id = s.id)`.as(
        'record_count',
      ),
    ])
    .orderBy('s.sort')
    .orderBy('s.id')
    .execute();
  return rows.map((r) => ({
    id: String(r.id),
    code: r.code,
    name: r.name,
    recordPrefix: r.record_prefix,
    isBuiltin: r.is_builtin,
    archivedAt: iso(r.archived_at),
    processCount: r.process_count,
    recordCount: r.record_count,
    updatedAt: iso(r.updated_at)!,
    updatedBy: r.updated_by_name ?? null,
  }));
}

// ───────────── transaction wrapper ─────────────

/**
 * Runs one form change atomically: per-service advisory lock, edit-lock check,
 * DDL + metadata + schema_changes + audit in a single transaction.
 */
export async function mutateForm<T>(
  db: Kysely<Database>,
  serviceId: string,
  actor: Actor,
  fn: (trx: Trx, log: DdlLog) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext(${'form:' + serviceId}))`.execute(trx);
    if (!actor.system)
      await assertLockHeld(trx, formResource(serviceId), {
        userId: actor.userId!,
        sessionId: actor.sessionId!,
      });
    const before = await trx
      .selectFrom('core.services')
      .select(['schema_version'])
      .where('id', '=', serviceId)
      .executeTakeFirst();
    if (!before) throw new HttpError(404, 'not_found', 'Service not found.');
    const log: DdlLog = [];
    const result = await fn(trx, log);
    const version = before.schema_version + 1;
    await trx
      .updateTable('core.services')
      .set({
        schema_version: version,
        updated_by: actor.userId,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', serviceId)
      .execute();
    if (log.length) {
      await trx
        .insertInto('core.schema_changes')
        .values({ service_id: serviceId, version, user_id: actor.userId, ddl: log.join(';\n') })
        .execute();
    }
    return result;
  });
}

async function serviceOfProcess(db: Kysely<Database> | Trx, processId: string): Promise<string> {
  const p = await db
    .selectFrom('core.processes')
    .select('service_id')
    .where('id', '=', processId)
    .executeTakeFirst();
  if (!p) throw new HttpError(404, 'not_found', 'Process not found.');
  return String(p.service_id);
}
export async function serviceOfField(db: Kysely<Database> | Trx, fieldId: string): Promise<string> {
  const f = await db
    .selectFrom('core.fields as f')
    .innerJoin('core.processes as p', 'p.id', 'f.process_id')
    .select('p.service_id')
    .where('f.id', '=', fieldId)
    .executeTakeFirst();
  if (!f) throw new HttpError(404, 'not_found', 'Field not found.');
  return String(f.service_id);
}
export async function serviceOfGroup(db: Kysely<Database> | Trx, groupId: string): Promise<string> {
  const g = await db
    .selectFrom('core.field_groups as g')
    .innerJoin('core.processes as p', 'p.id', 'g.process_id')
    .select('p.service_id')
    .where('g.id', '=', groupId)
    .executeTakeFirst();
  if (!g) throw new HttpError(404, 'not_found', 'Group not found.');
  return String(g.service_id);
}
export { serviceOfProcess };

// ───────────── services & processes ─────────────

async function uniquePrefix(trx: Trx, name: string, wanted?: string): Promise<string> {
  const letters = name
    .toUpperCase()
    .replace(/[^A-Z ]/g, ' ')
    .trim();
  const words = letters.split(/\s+/).filter((w) => w && !['AND', 'OF', 'THE'].includes(w));
  let base = (
    wanted ?? (words.length >= 2 ? words.map((w) => w[0]).join('') : (words[0] ?? 'SVC'))
  ).slice(0, 3);
  if (base.length < 2) base = (base + 'XX').slice(0, 2);
  const taken = new Set(
    (await trx.selectFrom('core.services').select('record_prefix').execute()).map(
      (r) => r.record_prefix,
    ),
  );
  if (!taken.has(base)) return base;
  for (const extra of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    if (!taken.has(base + extra)) return base + extra;
  throw new HttpError(409, 'conflict', 'Could not find a free record prefix.');
}

export async function createService(
  db: Kysely<Database>,
  actor: Actor,
  input: { name: string; recordPrefix?: string; isBuiltin?: boolean; sort?: number },
  build?: (trx: Trx, log: DdlLog, serviceId: string) => Promise<void>,
): Promise<string> {
  const name = label.parse(input.name);
  return db.transaction().execute(async (trx) => {
    const dup = await trx
      .selectFrom('core.services')
      .select('id')
      .where(sql`lower(name)`, '=', name.toLowerCase())
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    if (dup) throw new HttpError(409, 'conflict', `A service called "${name}" already exists.`);
    const prefix = await uniquePrefix(trx, name, input.recordPrefix);
    const row = await trx
      .insertInto('core.services')
      .values({
        code: 'pending',
        name,
        record_prefix: prefix,
        is_builtin: !!input.isBuiltin,
        sort: input.sort ?? 100,
        created_by: actor.userId,
        updated_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const id = String(row.id);
    const code = `SVC-${id.padStart(3, '0')}`;
    await trx.updateTable('core.services').set({ code }).where('id', '=', id).execute();
    const log: DdlLog = [];
    if (build) await build(trx, log, id);
    if (log.length)
      await trx
        .insertInto('core.schema_changes')
        .values({ service_id: id, version: 0, user_id: actor.userId, ddl: log.join(';\n') })
        .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'service.create',
      entity: 'service',
      entityId: id,
      after: { name, code, recordPrefix: prefix },
    });
    return id;
  });
}

export async function updateService(
  db: Kysely<Database>,
  actor: Actor,
  serviceId: string,
  patch: { name?: string; archived?: boolean },
) {
  return mutateForm(db, serviceId, actor, async (trx) => {
    const s = await trx
      .selectFrom('core.services')
      .selectAll()
      .where('id', '=', serviceId)
      .executeTakeFirstOrThrow();
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set.name = label.parse(patch.name);
    if (patch.archived !== undefined)
      set.archived_at = patch.archived ? sql`clock_timestamp()` : null;
    if (!Object.keys(set).length) return;
    await trx.updateTable('core.services').set(set).where('id', '=', serviceId).execute();
    const d = diff(
      { name: s.name, archived: !!s.archived_at },
      { name: set.name ?? s.name, archived: patch.archived ?? !!s.archived_at },
    );
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'service.update',
      entity: 'service',
      entityId: serviceId,
      before: d?.before,
      after: d?.after,
    });
  });
}

async function uniqueKey(trx: Trx, processId: string, wanted: string): Promise<string> {
  const used = new Set([
    ...(
      await trx
        .selectFrom('core.fields')
        .select('key')
        .where('process_id', '=', processId)
        .execute()
    ).map((r) => r.key),
    ...(
      await trx
        .selectFrom('core.field_groups')
        .select('key')
        .where('process_id', '=', processId)
        .execute()
    ).map((r) => r.key),
  ]);
  if (!used.has(wanted)) return wanted;
  for (let i = 2; ; i++) if (!used.has(`${wanted}_${i}`)) return `${wanted}_${i}`;
}

export async function createProcessIn(
  trx: Trx,
  log: DdlLog,
  actor: Actor,
  serviceId: string,
  input: { name: string; key?: string },
): Promise<string> {
  const name = label.parse(input.name);
  const keyBase = input.key ?? slugKey(name);
  const used = new Set(
    (
      await trx
        .selectFrom('core.processes')
        .select('key')
        .where('service_id', '=', serviceId)
        .execute()
    ).map((r) => r.key),
  );
  let key = keyBase;
  for (let i = 2; used.has(key); i++) key = `${keyBase}_${i}`;
  const sortRow = await trx
    .selectFrom('core.processes')
    .select(sql<number>`coalesce(max(sort), 0) + 10`.as('s'))
    .where('service_id', '=', serviceId)
    .executeTakeFirst();
  const row = await trx
    .insertInto('core.processes')
    .values({
      service_id: serviceId,
      key,
      name,
      table_name: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      sort: sortRow?.s ?? 10,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const id = String(row.id);
  const table = `p_${id}`;
  await trx.updateTable('core.processes').set({ table_name: table }).where('id', '=', id).execute();
  await createProcessTable(trx, log, table);
  await audit(trx, {
    userId: actor.userId,
    sessionId: actor.sessionId,
    action: 'process.create',
    entity: 'process',
    entityId: id,
    after: { name, key, serviceId },
  });
  return id;
}

export async function updateProcess(
  db: Kysely<Database>,
  actor: Actor,
  processId: string,
  patch: { name?: string; archived?: boolean },
) {
  const serviceId = await serviceOfProcess(db, processId);
  return mutateForm(db, serviceId, actor, async (trx) => {
    const p = await trx
      .selectFrom('core.processes')
      .selectAll()
      .where('id', '=', processId)
      .executeTakeFirstOrThrow();
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set.name = label.parse(patch.name);
    if (patch.archived === true && !p.archived_at) {
      const { storage } = await loadService(trx, serviceId);
      const own = (
        await trx
          .selectFrom('core.fields')
          .select('id')
          .where('process_id', '=', processId)
          .where('archived_at', 'is', null)
          .execute()
      ).map((r) => String(r.id));
      const withData = await fieldsWithData(
        trx,
        own.map((id) => storage.get(id)!),
      );
      if (withData.size)
        throw new HttpError(
          409,
          'has_data',
          "This process still has fields with data. Archive those fields first (that needs everyone's approval).",
        );
      set.archived_at = sql`clock_timestamp()`;
    }
    if (patch.archived === false) set.archived_at = null;
    if (!Object.keys(set).length) return;
    await trx.updateTable('core.processes').set(set).where('id', '=', processId).execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'process.update',
      entity: 'process',
      entityId: processId,
      before: { name: p.name, archived: !!p.archived_at },
      after: { name: set.name ?? p.name, archived: patch.archived ?? !!p.archived_at },
    });
  });
}

export async function reorderProcesses(
  db: Kysely<Database>,
  actor: Actor,
  serviceId: string,
  ids: string[],
) {
  return mutateForm(db, serviceId, actor, async (trx) => {
    for (const [i, id] of ids.entries())
      await trx
        .updateTable('core.processes')
        .set({ sort: (i + 1) * 10 })
        .where('id', '=', id)
        .where('service_id', '=', serviceId)
        .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'process.reorder',
      entity: 'service',
      entityId: serviceId,
      after: { order: ids },
    });
  });
}

// ───────────── groups ─────────────

export async function createGroupIn(
  trx: Trx,
  log: DdlLog,
  actor: Actor,
  processId: string,
  input: { label: string; key?: string; visibility?: Visibility | null; helpText?: string | null },
): Promise<string> {
  const lbl = label.parse(input.label);
  await checkVisibility(trx, processId, input.visibility ?? null, null);
  const key = await uniqueKey(trx, processId, input.key ?? slugKey(lbl));
  const sortRow = await nextSort(trx, processId);
  const row = await trx
    .insertInto('core.field_groups')
    .values({
      process_id: processId,
      kind: 'repeat',
      key,
      label: lbl,
      visibility: input.visibility ? JSON.stringify(input.visibility) : null,
      help_text: input.helpText ?? null,
      sort: sortRow,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const id = String(row.id);
  const table = `g_${id}`;
  await trx
    .updateTable('core.field_groups')
    .set({ table_name: table })
    .where('id', '=', id)
    .execute();
  await createGroupTable(trx, log, table);
  await audit(trx, {
    userId: actor.userId,
    sessionId: actor.sessionId,
    action: 'group.create',
    entity: 'group',
    entityId: id,
    after: { label: lbl, key, visibility: input.visibility ?? null },
  });
  return id;
}

export async function updateGroup(
  db: Kysely<Database>,
  actor: Actor,
  groupId: string,
  patch: {
    label?: string;
    visibility?: Visibility | null;
    helpText?: string | null;
    archived?: boolean;
  },
) {
  const serviceId = await serviceOfGroup(db, groupId);
  return mutateForm(db, serviceId, actor, async (trx) => {
    const g = await trx
      .selectFrom('core.field_groups')
      .selectAll()
      .where('id', '=', groupId)
      .executeTakeFirstOrThrow();
    const set: Record<string, unknown> = {};
    if (patch.label !== undefined) set.label = label.parse(patch.label);
    if (patch.visibility !== undefined) {
      await checkVisibility(trx, String(g.process_id), patch.visibility, null);
      set.visibility = patch.visibility ? JSON.stringify(patch.visibility) : null;
    }
    if (patch.helpText !== undefined) set.help_text = patch.helpText;
    if (patch.archived === true && !g.archived_at) {
      const { storage } = await loadService(trx, serviceId);
      const own = (
        await trx
          .selectFrom('core.fields')
          .select('id')
          .where('group_id', '=', groupId)
          .where('archived_at', 'is', null)
          .execute()
      ).map((r) => String(r.id));
      const withData = await fieldsWithData(
        trx,
        own.map((id) => storage.get(id)!),
      );
      if (withData.size)
        throw new HttpError(
          409,
          'has_data',
          "This group still has fields with data. Archive those fields first (that needs everyone's approval).",
        );
      set.archived_at = sql`clock_timestamp()`;
    }
    if (patch.archived === false) set.archived_at = null;
    if (!Object.keys(set).length) return;
    await trx.updateTable('core.field_groups').set(set).where('id', '=', groupId).execute();
    const d = diff(
      {
        label: g.label,
        visibility: g.visibility ?? null,
        helpText: g.help_text,
        archived: !!g.archived_at,
      },
      {
        label: set.label ?? g.label,
        visibility: patch.visibility !== undefined ? patch.visibility : (g.visibility ?? null),
        helpText: patch.helpText !== undefined ? patch.helpText : g.help_text,
        archived: patch.archived ?? !!g.archived_at,
      },
    );
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'group.update',
      entity: 'group',
      entityId: groupId,
      before: d?.before,
      after: d?.after,
    });
  });
}

// ───────────── fields ─────────────

async function nextSort(trx: Trx, processId: string, groupId?: string | null): Promise<number> {
  if (groupId) {
    const r = await trx
      .selectFrom('core.fields')
      .select(sql<number>`coalesce(max(sort), 0) + 10`.as('s'))
      .where('group_id', '=', groupId)
      .executeTakeFirst();
    return r?.s ?? 10;
  }
  const r = await sql<{ s: number }>`
    select greatest(
      (select coalesce(max(sort), 0) from core.fields where process_id = ${processId} and group_id is null),
      (select coalesce(max(sort), 0) from core.field_groups where process_id = ${processId})) + 10 as s`.execute(
    trx,
  );
  return r.rows[0]?.s ?? 10;
}

/** Visibility may only point at an active top-level field of the same process (not itself). */
async function checkVisibility(
  trx: Trx,
  processId: string,
  vis: Visibility | null,
  selfKey: string | null,
) {
  if (!vis) return;
  const target = await trx
    .selectFrom('core.fields')
    .select(['key', 'type', 'options'])
    .where('process_id', '=', processId)
    .where('group_id', 'is', null)
    .where('key', '=', vis.field)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (!target || vis.field === selfKey)
    throw new HttpError(
      400,
      'validation',
      '"Show only if" must point to another field at the top of this process.',
    );
  if (!['existnot', 'select', 'multiselect'].includes(target.type)) {
    throw new HttpError(
      400,
      'validation',
      '"Show only if" can depend on an Exist/Not, Dropdown or Multi-select field.',
    );
  }
}

function normaliseChoices(opts: FieldOptions, previous?: FieldOptions): FieldOptions {
  if (!opts.choices) return opts;
  const used = new Set<string>();
  const prevValues = new Set((previous?.choices ?? []).map((c) => c.value));
  const choices = opts.choices.map((c) => {
    let v =
      c.value && prevValues.has(c.value)
        ? c.value
        : (c.value ?? slugKey(c.label).replace(/^f_/, ''));
    const base = v;
    for (let i = 2; used.has(v); i++) v = `${base}_${i}`;
    used.add(v);
    return { value: v, label: c.label.trim(), ...(c.archived ? { archived: true } : {}) };
  });
  return { ...opts, choices };
}

/** Checks that a field's options make sense for its type and its process. */
async function checkFieldOptions(
  trx: Trx,
  processId: string,
  groupId: string | null,
  type: FieldDef['type'],
  o: FieldOptions,
) {
  if (
    (type === 'select' || type === 'multiselect') &&
    !(o.choices ?? []).filter((c) => !c.archived).length
  ) {
    throw new HttpError(400, 'validation', 'Add at least one option to the list.');
  }
  if (type === 'calc') {
    if (!o.formula)
      throw new HttpError(
        400,
        'validation',
        'A calculated field needs a formula, e.g. {respondents} - {nr}.',
      );
    let refs: string[];
    try {
      refs = formulaRefs(o.formula);
    } catch (e) {
      throw new HttpError(400, 'validation', `Formula problem: ${(e as Error).message}`);
    }
    const scope = await trx
      .selectFrom('core.fields')
      .select(['key', 'type'])
      .where('process_id', '=', processId)
      .where(groupId ? sql<boolean>`group_id = ${groupId}` : sql<boolean>`group_id is null`)
      .where('archived_at', 'is', null)
      .execute();
    const numeric = new Set(
      scope.filter((f) => ['number', 'calc', 'money'].includes(f.type)).map((f) => f.key),
    );
    const missing = refs.filter((r) => !numeric.has(r));
    if (missing.length)
      throw new HttpError(
        400,
        'validation',
        `The formula uses unknown or non-number fields: ${missing.map((m) => `{${m}}`).join(', ')}.`,
      );
  }
  if (o.autoSum) {
    if (type !== 'money')
      throw new HttpError(400, 'validation', 'Auto-sum is only for money fields.');
    const g = await trx
      .selectFrom('core.field_groups')
      .select('id')
      .where('process_id', '=', processId)
      .where('key', '=', o.autoSum.group)
      .executeTakeFirst();
    const f =
      g &&
      (await trx
        .selectFrom('core.fields')
        .select('type')
        .where('group_id', '=', g.id)
        .where('key', '=', o.autoSum.field)
        .executeTakeFirst());
    if (!f || f.type !== 'money')
      throw new HttpError(
        400,
        'validation',
        'Auto-sum must point to a money field inside a repeating group.',
      );
  }
}

export async function createFieldIn(
  trx: Trx,
  log: DdlLog,
  actor: Actor,
  processId: string,
  raw: FieldInput,
): Promise<string> {
  const input = fieldInputSchema.parse(raw);
  const groupId = input.groupId ?? null;
  let table: string;
  if (groupId) {
    const g = await trx
      .selectFrom('core.field_groups')
      .select(['table_name', 'process_id'])
      .where('id', '=', groupId)
      .executeTakeFirst();
    if (!g || String(g.process_id) !== String(processId))
      throw new HttpError(400, 'validation', 'That group is not part of this process.');
    table = g.table_name!;
  } else {
    const p = await trx
      .selectFrom('core.processes')
      .select('table_name')
      .where('id', '=', processId)
      .executeTakeFirstOrThrow();
    table = p.table_name;
  }
  const options = normaliseChoices(input.options as FieldOptions);
  if (input.type === 'reference' && !options.referenceKind) options.referenceKind = 'other';
  await checkFieldOptions(trx, processId, groupId, input.type, options);
  await assertLabelFree(trx, processId, groupId, input.label);
  const key = await uniqueKey(trx, processId, input.key ?? slugKey(input.label));
  await checkVisibility(trx, processId, groupId ? null : (input.visibility ?? null), key);
  const rules = cleanRules(input.type, input.rules);
  const row = await trx
    .insertInto('core.fields')
    .values({
      process_id: processId,
      group_id: groupId,
      key,
      column_name: 'pending',
      label: input.label,
      type: input.type,
      rules: JSON.stringify(rules),
      options: JSON.stringify(options),
      visibility: !groupId && input.visibility ? JSON.stringify(input.visibility) : null,
      help_text: input.helpText ?? null,
      sort: await nextSort(trx, processId, groupId),
      created_by: actor.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const id = String(row.id);
  const column = `f_${id}`;
  await trx.updateTable('core.fields').set({ column_name: column }).where('id', '=', id).execute();
  await addFieldStorage(trx, log, {
    id,
    type: input.type,
    column,
    table,
    inGroup: !!groupId,
    rules,
  });
  await audit(trx, {
    userId: actor.userId,
    sessionId: actor.sessionId,
    action: 'field.create',
    entity: 'field',
    entityId: id,
    after: {
      label: input.label,
      key,
      type: input.type,
      rules,
      options,
      visibility: input.visibility ?? null,
      groupId,
    },
  });
  return id;
}

function cleanRules(type: FieldDef['type'], r: FieldRules): FieldRules {
  const numeric = ['number', 'calc', 'money'].includes(type);
  const out: FieldRules = {};
  if (r.required && type !== 'calc') out.required = true;
  if (r.unique && ['text', 'number', 'date', 'select'].includes(type)) out.unique = true;
  if (numeric && r.integer && type !== 'money') out.integer = true;
  if (numeric && r.min != null) out.min = r.min;
  if (numeric && r.max != null) out.max = r.max;
  if (out.min != null && out.max != null && out.min > out.max)
    throw new HttpError(400, 'validation', 'Minimum is larger than maximum.');
  return out;
}

export async function createField(
  db: Kysely<Database>,
  actor: Actor,
  processId: string,
  input: FieldInput,
) {
  const serviceId = await serviceOfProcess(db, processId);
  return mutateForm(db, serviceId, actor, (trx, log) =>
    createFieldIn(trx, log, actor, processId, input),
  );
}

export async function createGroup(
  db: Kysely<Database>,
  actor: Actor,
  processId: string,
  input: { label: string; visibility?: Visibility | null; helpText?: string | null },
) {
  const serviceId = await serviceOfProcess(db, processId);
  return mutateForm(db, serviceId, actor, (trx, log) =>
    createGroupIn(trx, log, actor, processId, input),
  );
}

export async function createProcess(
  db: Kysely<Database>,
  actor: Actor,
  serviceId: string,
  input: { name: string },
) {
  return mutateForm(db, serviceId, actor, (trx, log) =>
    createProcessIn(trx, log, actor, serviceId, input),
  );
}

/** Two active fields with the same label in one place would be ambiguous in forms, reports and exports. */
async function assertLabelFree(
  trx: Kysely<Database>,
  processId: string,
  groupId: string | null,
  label: string,
  exceptFieldId?: string,
) {
  let q = trx
    .selectFrom('core.fields')
    .select('id')
    .where('process_id', '=', processId)
    .where('archived_at', 'is', null)
    .where(sql<boolean>`lower(trim(label)) = lower(trim(${label}))`);
  q = groupId ? q.where('group_id', '=', groupId) : q.where('group_id', 'is', null);
  if (exceptFieldId) q = q.where('id', '<>', exceptFieldId);
  if (await q.executeTakeFirst())
    throw new HttpError(
      409,
      'duplicate_label',
      `There is already a field called “${label.trim()}” here. Use a different name.`,
    );
}

/** Rename, change rules/options/visibility, or change type (only while the field holds no data). */
export async function updateField(
  db: Kysely<Database>,
  actor: Actor,
  fieldId: string,
  raw: z.infer<typeof fieldPatchSchema>,
) {
  const patch = fieldPatchSchema.parse(raw);
  const serviceId = await serviceOfField(db, fieldId);
  return mutateForm(db, serviceId, actor, async (trx, log) => {
    const f = await trx
      .selectFrom('core.fields')
      .selectAll()
      .where('id', '=', fieldId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (f.archived_at)
      throw new HttpError(409, 'archived', 'Restore this field before changing it.');
    const { storage } = await loadService(trx, serviceId);
    const phys = storage.get(fieldId)!;
    const hasData = (await fieldsWithData(trx, [phys])).has(fieldId);
    const type = patch.type ?? f.type;
    const set: Record<string, unknown> = {};

    if (patch.type && patch.type !== f.type) {
      if (hasData) {
        throw new HttpError(
          409,
          'has_data',
          "This field already holds data, so its type can't change. Add a new field with the new type instead (A-9).",
        );
      }
      await dropFieldStorage(trx, log, phys);
      set.type = patch.type;
    }
    const prevOptions: FieldOptions = f.options ?? {};
    let options = prevOptions;
    if (patch.options !== undefined || (patch.type && patch.type !== f.type)) {
      options = normaliseChoices(
        { ...((patch.options as FieldOptions) ?? prevOptions), role: prevOptions.role },
        prevOptions,
      );
      if (type === 'reference' && !options.referenceKind) options.referenceKind = 'other';
      // Removing an option that records use would orphan their data → refuse.
      if ((f.type === 'select' || f.type === 'multiselect') && hasData && !set.type) {
        const removed = (prevOptions.choices ?? [])
          .filter((c) => !(options.choices ?? []).some((n) => n.value === c.value))
          .map((c) => c.value);
        for (const v of removed) {
          const used = await sql
            .raw<{ n: number }>(
              f.type === 'select'
                ? `select count(*)::int as n from data."${phys.table}" where "${phys.column}" = '${v.replace(/'/g, "''")}'`
                : `select count(*)::int as n from data."${phys.table}" where '${v.replace(/'/g, "''")}' = any("${phys.column}")`,
            )
            .execute(trx);
          if (used.rows[0]!.n > 0)
            throw new HttpError(
              409,
              'has_data',
              `The option "${(prevOptions.choices ?? []).find((c) => c.value === v)?.label}" is used by ${used.rows[0]!.n} record(s). Hide it (archive) instead of removing it.`,
            );
        }
      }
      await checkFieldOptions(
        trx,
        String(f.process_id),
        f.group_id ? String(f.group_id) : null,
        type,
        options,
      );
      set.options = JSON.stringify(options);
    }
    let rules: FieldRules = f.rules ?? {};
    if (patch.rules !== undefined || set.type) {
      rules = cleanRules(type, patch.rules ?? f.rules ?? {});
      set.rules = JSON.stringify(rules);
    }
    if (patch.label !== undefined) {
      await assertLabelFree(
        trx,
        String(f.process_id),
        f.group_id ? String(f.group_id) : null,
        patch.label,
        fieldId,
      );
      set.label = patch.label;
    }
    if (patch.helpText !== undefined) set.help_text = patch.helpText;
    if (patch.visibility !== undefined) {
      if (f.group_id)
        throw new HttpError(
          400,
          'validation',
          'Fields inside a group follow the group\'s "show only if" rule.',
        );
      await checkVisibility(trx, String(f.process_id), patch.visibility, f.key);
      set.visibility = patch.visibility ? JSON.stringify(patch.visibility) : null;
    }
    if (!Object.keys(set).length) return;

    if (set.type) {
      await addFieldStorage(trx, log, { ...phys, type, rules });
    } else if (set.rules) {
      await applyRules(trx, log, phys, f.rules ?? {}, rules);
    }
    await trx.updateTable('core.fields').set(set).where('id', '=', fieldId).execute();
    const d = diff(
      {
        label: f.label,
        type: f.type,
        rules: f.rules ?? {},
        options: prevOptions,
        visibility: f.visibility ?? null,
        helpText: f.help_text,
      },
      {
        label: set.label ?? f.label,
        type,
        rules,
        options,
        visibility: patch.visibility !== undefined ? patch.visibility : (f.visibility ?? null),
        helpText: patch.helpText !== undefined ? patch.helpText : f.help_text,
      },
    );
    if (d)
      await audit(trx, {
        userId: actor.userId,
        sessionId: actor.sessionId,
        action: 'field.update',
        entity: 'field',
        entityId: fieldId,
        before: d.before,
        after: d.after,
      });
  });
}

/** Reorders the items of a process (fields and groups) or the fields of one group. */
export async function reorderItems(
  db: Kysely<Database>,
  actor: Actor,
  processId: string,
  items: { kind: 'field' | 'group'; id: string }[],
  groupId?: string,
) {
  const serviceId = await serviceOfProcess(db, processId);
  return mutateForm(db, serviceId, actor, async (trx) => {
    for (const [i, it] of items.entries()) {
      const sort = (i + 1) * 10;
      if (it.kind === 'group')
        await trx
          .updateTable('core.field_groups')
          .set({ sort })
          .where('id', '=', it.id)
          .where('process_id', '=', processId)
          .execute();
      else {
        let q = trx
          .updateTable('core.fields')
          .set({ sort })
          .where('id', '=', it.id)
          .where('process_id', '=', processId);
        q = groupId ? q.where('group_id', '=', groupId) : q.where('group_id', 'is', null);
        await q.execute();
      }
    }
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'form.reorder',
      entity: 'process',
      entityId: processId,
      after: { items, groupId: groupId ?? null },
    });
  });
}

// ───────────── archiving (Decision 18) ─────────────

async function activeUserIds(trx: Trx): Promise<string[]> {
  return (
    await trx.selectFrom('core.users').select('id').where('deleted_at', 'is', null).execute()
  ).map((r) => String(r.id));
}

async function setFieldArchived(
  trx: Trx,
  actor: Actor,
  fieldId: string,
  archived: boolean,
  meta?: Record<string, unknown>,
) {
  await trx
    .updateTable('core.fields')
    .set({ archived_at: archived ? sql`clock_timestamp()` : null })
    .where('id', '=', fieldId)
    .execute();
  await audit(trx, {
    userId: actor.userId,
    sessionId: actor.sessionId,
    action: archived ? 'field.archive' : 'field.restore',
    entity: 'field',
    entityId: fieldId,
    meta,
  });
}

/** A field with no data is archived at once; a field with data needs every active member's approval. */
export async function archiveField(
  db: Kysely<Database>,
  actor: Actor,
  fieldId: string,
  reason?: string,
): Promise<{ archived: boolean; requestId?: string }> {
  const serviceId = await serviceOfField(db, fieldId);
  return mutateForm(db, serviceId, actor, async (trx) => {
    const f = await trx
      .selectFrom('core.fields')
      .selectAll()
      .where('id', '=', fieldId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (f.archived_at) return { archived: true };
    const dependants = await trx
      .selectFrom('core.fields')
      .select('label')
      .where('process_id', '=', f.process_id)
      .where('archived_at', 'is', null)
      .where(sql<boolean>`visibility->>'field' = ${f.key}`)
      .execute();
    const groupDeps = await trx
      .selectFrom('core.field_groups')
      .select('label')
      .where('process_id', '=', f.process_id)
      .where('archived_at', 'is', null)
      .where(sql<boolean>`visibility->>'field' = ${f.key}`)
      .execute();
    const deps = [...dependants, ...groupDeps].map((d) => d.label);
    if (deps.length)
      throw new HttpError(
        409,
        'in_use',
        `Other parts depend on this field ("show only if"): ${deps.join(', ')}. Change those first.`,
      );

    const { storage } = await loadService(trx, serviceId);
    const hasData = (await fieldsWithData(trx, [storage.get(fieldId)!])).has(fieldId);
    if (!hasData) {
      await setFieldArchived(trx, actor, fieldId, true, { hadData: false });
      return { archived: true };
    }
    const existing = await trx
      .selectFrom('core.archive_requests')
      .select('id')
      .where('field_id', '=', fieldId)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    if (existing) return { archived: false, requestId: String(existing.id) };
    const req = await trx
      .insertInto('core.archive_requests')
      .values({ field_id: fieldId, requested_by: actor.userId!, reason: reason ?? null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('core.archive_votes')
      .values({ request_id: req.id, user_id: actor.userId!, approve: true })
      .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'field.archive_request',
      entity: 'field',
      entityId: fieldId,
      meta: { requestId: String(req.id), reason: reason ?? null },
    });
    const done = await settleRequest(trx, actor, String(req.id));
    return { archived: done === 'approved', requestId: String(req.id) };
  });
}

/** Approves when every active member has approved; any rejection cancels. */
async function settleRequest(
  trx: Trx,
  actor: Actor,
  requestId: string,
): Promise<'pending' | 'approved' | 'rejected'> {
  const votes = await trx
    .selectFrom('core.archive_votes')
    .select(['user_id', 'approve'])
    .where('request_id', '=', requestId)
    .execute();
  const req = await trx
    .selectFrom('core.archive_requests')
    .select(['field_id', 'status'])
    .where('id', '=', requestId)
    .executeTakeFirstOrThrow();
  if (votes.some((v) => !v.approve)) {
    await trx
      .updateTable('core.archive_requests')
      .set({ status: 'rejected', decided_at: sql`clock_timestamp()` })
      .where('id', '=', requestId)
      .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'field.archive_rejected',
      entity: 'field',
      entityId: String(req.field_id),
      meta: { requestId },
    });
    return 'rejected';
  }
  const active = await activeUserIds(trx);
  const approved = new Set(votes.filter((v) => v.approve).map((v) => String(v.user_id)));
  if (active.every((u) => approved.has(u))) {
    await trx
      .updateTable('core.archive_requests')
      .set({ status: 'approved', decided_at: sql`clock_timestamp()` })
      .where('id', '=', requestId)
      .execute();
    await setFieldArchived(trx, actor, String(req.field_id), true, {
      hadData: true,
      requestId,
      approvedBy: [...approved],
    });
    return 'approved';
  }
  return 'pending';
}

export async function voteArchive(
  db: Kysely<Database>,
  actor: Actor,
  requestId: string,
  approve: boolean,
) {
  return db.transaction().execute(async (trx) => {
    const req = await trx
      .selectFrom('core.archive_requests')
      .selectAll()
      .where('id', '=', requestId)
      .forUpdate()
      .executeTakeFirst();
    if (!req) throw new HttpError(404, 'not_found', 'Request not found.');
    if (req.status !== 'pending')
      throw new HttpError(409, 'decided', `This request was already ${req.status}.`);
    await trx
      .insertInto('core.archive_votes')
      .values({ request_id: requestId, user_id: actor.userId!, approve })
      .onConflict((oc) =>
        oc.columns(['request_id', 'user_id']).doUpdateSet({ approve, at: sql`clock_timestamp()` }),
      )
      .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: approve ? 'field.archive_approve' : 'field.archive_reject',
      entity: 'field',
      entityId: String(req.field_id),
      meta: { requestId },
    });
    return settleRequest(trx, actor, requestId);
  });
}

export async function cancelArchiveRequest(db: Kysely<Database>, actor: Actor, requestId: string) {
  return db.transaction().execute(async (trx) => {
    const req = await trx
      .selectFrom('core.archive_requests')
      .selectAll()
      .where('id', '=', requestId)
      .forUpdate()
      .executeTakeFirst();
    if (!req || req.status !== 'pending')
      throw new HttpError(409, 'decided', 'This request is no longer pending.');
    if (String(req.requested_by) !== actor.userId)
      throw new HttpError(403, 'forbidden', 'Only the person who asked can cancel the request.');
    await trx
      .updateTable('core.archive_requests')
      .set({ status: 'cancelled', decided_at: sql`clock_timestamp()` })
      .where('id', '=', requestId)
      .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'field.archive_cancel',
      entity: 'field',
      entityId: String(req.field_id),
      meta: { requestId },
    });
  });
}

export async function restoreField(db: Kysely<Database>, actor: Actor, fieldId: string) {
  const serviceId = await serviceOfField(db, fieldId);
  return mutateForm(db, serviceId, actor, async (trx) => {
    const f = await trx
      .selectFrom('core.fields')
      .select(['process_id', 'group_id', 'label'])
      .where('id', '=', fieldId)
      .executeTakeFirstOrThrow();
    await assertLabelFree(
      trx,
      String(f.process_id),
      f.group_id ? String(f.group_id) : null,
      f.label,
      fieldId,
    );
    await setFieldArchived(trx, actor, fieldId, false);
  });
}

export async function listArchiveRequests(
  db: Kysely<Database>,
  me: string,
): Promise<ArchiveRequestRow[]> {
  const reqs = await db
    .selectFrom('core.archive_requests as r')
    .innerJoin('core.fields as f', 'f.id', 'r.field_id')
    .innerJoin('core.processes as p', 'p.id', 'f.process_id')
    .innerJoin('core.services as s', 's.id', 'p.service_id')
    .innerJoin('core.users as u', 'u.id', 'r.requested_by')
    .select([
      'r.id',
      'r.field_id',
      'f.label',
      'p.name as process_name',
      's.name as service_name',
      's.id as service_id',
      'u.full_name',
      'r.requested_at',
      'r.reason',
    ])
    .where('r.status', '=', 'pending')
    .orderBy('r.id')
    .execute();
  if (!reqs.length) return [];
  const users = await db
    .selectFrom('core.users')
    .select(['id', 'full_name'])
    .where('deleted_at', 'is', null)
    .orderBy('full_name')
    .execute();
  const votes = await db
    .selectFrom('core.archive_votes')
    .select(['request_id', 'user_id', 'approve'])
    .where(
      'request_id',
      'in',
      reqs.map((r) => r.id),
    )
    .execute();
  return reqs.map((r) => {
    const vs = users.map((u) => {
      const v = votes.find(
        (x) => String(x.request_id) === String(r.id) && String(x.user_id) === String(u.id),
      );
      return { userId: String(u.id), userName: u.full_name, approve: v ? v.approve : null };
    });
    return {
      id: String(r.id),
      fieldId: String(r.field_id),
      fieldLabel: r.label,
      processName: r.process_name,
      serviceName: r.service_name,
      serviceId: String(r.service_id),
      requestedBy: r.full_name,
      requestedAt: iso(r.requested_at)!,
      reason: r.reason,
      votes: vs,
      myVote: vs.find((v) => v.userId === me)?.approve ?? null,
    };
  });
}
