import { sql, type Transaction } from 'kysely';
import type { FieldDef, FieldRules, FieldType } from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';

/**
 * Turns form-builder changes into real Postgres schema changes (Decision 15 / A-1).
 * Every identifier is system-generated (p_<id>, g_<id>, f_<id>, l_<id>) and checked
 * against a strict pattern before use; user text never reaches SQL. Postgres DDL is
 * transactional, so a failed step rolls back the whole form change.
 */

type Trx = Transaction<Database>;
export type DdlLog = string[];

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;
export function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Refusing unsafe identifier: ${name}`);
  return `"${name}"`;
}
export const tableRef = (table: string) => `data.${ident(table)}`;
const num = (n: number) => {
  if (!Number.isFinite(n)) throw new HttpError(400, 'validation', 'Min/max must be numbers.');
  return String(n);
};

async function run(trx: Trx, log: DdlLog, statement: string) {
  log.push(statement);
  await sql.raw(statement).execute(trx);
}

export interface PhysicalField {
  id: string;
  type: FieldType;
  column: string; // base column name f_<id>
  table: string; // p_<processId> or g_<groupId>
  inGroup: boolean;
  rules: FieldRules;
}

/** Physical columns a field type uses. Provider lists use a link table instead. */
export function columnsOf(type: FieldType, base: string): { name: string; type: string }[] {
  switch (type) {
    case 'text':
    case 'longtext':
    case 'reference':
    case 'select':
      return [{ name: base, type: 'text' }];
    case 'number':
    case 'calc':
      return [{ name: base, type: 'numeric' }];
    case 'money':
      return [
        { name: base, type: 'numeric(18,2)' },
        { name: `${base}_cur`, type: 'char(3) references core.currencies(code)' },
        { name: `${base}_rate`, type: 'numeric(18,6)' },
      ];
    case 'date':
      return [{ name: base, type: 'date' }];
    case 'daterange':
      return [
        { name: `${base}_start`, type: 'date' },
        { name: `${base}_end`, type: 'date' },
      ];
    case 'multiselect':
      return [{ name: base, type: 'text[]' }];
    case 'existnot':
      return [{ name: base, type: 'boolean' }];
    case 'provider':
      return [{ name: base, type: 'bigint references core.providers(id)' }];
    case 'providers':
      return [];
  }
}

export const linkTable = (fieldId: string) => `l_${fieldId}`;

export async function createProcessTable(trx: Trx, log: DdlLog, table: string) {
  await run(
    trx,
    log,
    `create table ${tableRef(table)} (record_id bigint primary key references core.records(id))`,
  );
}

export async function createGroupTable(trx: Trx, log: DdlLog, table: string) {
  await run(
    trx,
    log,
    `create table ${tableRef(table)} (id bigint generated always as identity primary key, record_id bigint not null references core.records(id), sort int not null default 0)`,
  );
  await run(
    trx,
    log,
    `create index ${ident(`${table}_record_idx`)} on ${tableRef(table)} (record_id)`,
  );
}

export async function addFieldStorage(trx: Trx, log: DdlLog, f: PhysicalField) {
  if (f.type === 'providers') {
    const owner = f.inGroup ? `${tableRef(f.table)}(id)` : 'core.records(id)';
    await run(
      trx,
      log,
      `create table ${tableRef(linkTable(f.id))} (owner_id bigint not null references ${owner} on delete cascade, provider_id bigint not null references core.providers(id), sort int not null default 0, primary key (owner_id, provider_id))`,
    );
    return;
  }
  for (const c of columnsOf(f.type, f.column)) {
    await run(trx, log, `alter table ${tableRef(f.table)} add column ${ident(c.name)} ${c.type}`);
  }
  if (f.type === 'daterange') {
    await run(
      trx,
      log,
      `alter table ${tableRef(f.table)} add constraint ${ident(`ck_${f.column}_range`)} check (${ident(`${f.column}_end`)} >= ${ident(`${f.column}_start`)})`,
    );
  }
  if (f.type === 'money') {
    await run(
      trx,
      log,
      `alter table ${tableRef(f.table)} add constraint ${ident(`ck_${f.column}_nonneg`)} check (${ident(f.column)} >= 0)`,
    );
  }
  await applyRules(trx, log, f, {}, f.rules);
}

/** Removes a field's storage. Only used when a field never held data (type change). */
export async function dropFieldStorage(trx: Trx, log: DdlLog, f: PhysicalField) {
  if (f.type === 'providers') {
    await run(trx, log, `drop table if exists ${tableRef(linkTable(f.id))}`);
    return;
  }
  for (const c of columnsOf(f.type, f.column)) {
    await run(
      trx,
      log,
      `alter table ${tableRef(f.table)} drop column if exists ${ident(c.name)} cascade`,
    );
  }
}

/** Column that min/max/integer/unique apply to (money → amount). */
function valueColumn(f: PhysicalField): string | null {
  if (
    ['number', 'calc', 'money', 'text', 'longtext', 'reference', 'select', 'date'].includes(f.type)
  )
    return f.column;
  return null;
}

const numericTypes: FieldType[] = ['number', 'calc', 'money'];
const uniqueTypes: FieldType[] = ['text', 'number', 'date', 'select'];

/**
 * Adds/removes CHECK constraints and unique indexes when rules change.
 * Before adding one it looks for existing data that would break it and names the records.
 */
export async function applyRules(
  trx: Trx,
  log: DdlLog,
  f: PhysicalField,
  before: FieldRules,
  after: FieldRules,
) {
  const col = valueColumn(f);
  if (!col) return;
  const T = tableRef(f.table);
  const C = ident(col);
  const isNum = numericTypes.includes(f.type);

  const checks: { name: string; on: boolean; expr: string; describe: string }[] = isNum
    ? [
        {
          name: `ck_${f.column}_int`,
          on: !!after.integer,
          expr: `${C} = trunc(${C})`,
          describe: 'whole number',
        },
        {
          name: `ck_${f.column}_min`,
          on: after.min != null,
          expr: `${C} >= ${after.min != null ? num(after.min) : '0'}`,
          describe: `at least ${after.min}`,
        },
        {
          name: `ck_${f.column}_max`,
          on: after.max != null,
          expr: `${C} <= ${after.max != null ? num(after.max) : '0'}`,
          describe: `at most ${after.max}`,
        },
      ]
    : [];
  const changed = (k: keyof FieldRules) =>
    JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null);

  for (const ck of checks) {
    const key = ck.name.endsWith('_int') ? 'integer' : ck.name.endsWith('_min') ? 'min' : 'max';
    if (!changed(key as keyof FieldRules)) continue;
    await run(trx, log, `alter table ${T} drop constraint if exists ${ident(ck.name)}`);
    if (!ck.on) continue;
    const bad = await sql
      .raw<{ code: string }>(
        `select r.record_code as code from ${T} t join core.records r on r.id = t.record_id where ${C} is not null and not (${ck.expr}) order by r.record_code limit 10`,
      )
      .execute(trx);
    if (bad.rows.length) {
      throw new HttpError(
        409,
        'rule_violated_by_data',
        `Can't add the rule "${ck.describe}": these records already break it: ${bad.rows.map((r) => r.code).join(', ')}. Fix them first.`,
      );
    }
    await run(trx, log, `alter table ${T} add constraint ${ident(ck.name)} check (${ck.expr})`);
  }

  if (changed('unique') && uniqueTypes.includes(f.type)) {
    const idx = `uq_${f.column}`;
    await run(trx, log, `drop index if exists data.${ident(idx)}`);
    if (after.unique) {
      const expr = f.type === 'text' || f.type === 'select' ? `lower(btrim(${C}))` : C;
      const dup = await sql
        .raw<{ v: string; codes: string[] }>(
          `select ${expr}::text as v, array_agg(distinct r.record_code order by r.record_code) as codes from ${T} t join core.records r on r.id = t.record_id where ${C} is not null group by 1 having count(*) > 1 limit 5`,
        )
        .execute(trx);
      if (dup.rows.length) {
        const list = dup.rows.map((d) => `"${d.v}" in ${d.codes.join(', ')}`).join('; ');
        throw new HttpError(
          409,
          'rule_violated_by_data',
          `Can't make this field unique: some values are repeated (${list}). Fix them first.`,
        );
      }
      await run(trx, log, `create unique index ${ident(idx)} on ${T} (${expr})`);
    }
  }
}

/** One round trip: which of these fields already hold any data? (hidden Exist/Not values count) */
export async function fieldsWithData(
  trx: Trx | import('kysely').Kysely<Database>,
  fields: PhysicalField[],
): Promise<Set<string>> {
  if (!fields.length) return new Set();
  const parts = fields.map((f) => {
    let cond: string;
    if (f.type === 'providers')
      return `select ${num(Number(f.id))}::text as id where exists (select 1 from ${tableRef(linkTable(f.id))})`;
    if (f.type === 'daterange')
      cond = `${ident(`${f.column}_start`)} is not null or ${ident(`${f.column}_end`)} is not null`;
    else if (f.type === 'multiselect') cond = `cardinality(${ident(f.column)}) > 0`;
    else cond = `${ident(f.column)} is not null`;
    return `select ${num(Number(f.id))}::text as id where exists (select 1 from ${tableRef(f.table)} where ${cond})`;
  });
  const r = await sql.raw<{ id: string }>(parts.join(' union all ')).execute(trx);
  return new Set(r.rows.map((x) => x.id));
}

export function physical(
  field: Pick<FieldDef, 'id' | 'type' | 'rules'>,
  column: string,
  table: string,
  inGroup: boolean,
): PhysicalField {
  return { id: field.id, type: field.type, column, table, inGroup, rules: field.rules };
}
