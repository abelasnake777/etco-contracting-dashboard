import { sql, type Kysely } from 'kysely';
import {
  daysBetween,
  isEmptyValue,
  isVisible,
  sumMoney,
  type DateRangeValue,
  type FieldDef,
  type FieldValue,
  type GroupDef,
  type MoneyValue,
  type ProcessDef,
  type ProcessValues,
  type ProviderRole,
  type RecordFacts,
  type RecordValues,
  type ServiceDef,
} from '@etco/shared';
import type { Database } from '../db.js';
import { loadService, type LoadedService } from '../forms/service.js';
import { linkTable, tableRef } from '../forms/ddl.js';
import { readCell } from '../records/service.js';

/**
 * Reads every record of every service in one pass (one query per data table, run in
 * parallel) and flattens each round through field roles. Cached until any record,
 * provider or form changes, so dashboards refreshing every few seconds stay cheap.
 */

type Row = Record<string, unknown>;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export interface FactsBundle {
  key: string;
  facts: RecordFacts[];
  services: ServiceDef[];
  /** Full form values per record id (for the Excel export). */
  values: Map<string, RecordValues>;
  providerName: Map<string, string>;
}
const caches = new WeakMap<object, FactsBundle>();

async function cacheKey(db: Kysely<Database>): Promise<string> {
  const r = await sql<{ k: string }>`
    select concat_ws(':',
      (select count(*) from core.records),
      (select max(updated_at) from core.records),
      (select count(*) from core.services), (select sum(schema_version) from core.services),
      (select max(updated_at) from core.services),
      (select count(*) from core.providers), (select max(updated_at) from core.providers)) as k`.execute(
    db,
  );
  return r.rows[0]!.k;
}

export async function loadFacts(db: Kysely<Database>): Promise<FactsBundle> {
  const key = await cacheKey(db);
  const hit = caches.get(db);
  if (hit?.key === key) return hit;

  const serviceRows = await db
    .selectFrom('core.services')
    .select('id')
    .orderBy('sort')
    .orderBy('id')
    .execute();
  const loaded = await Promise.all(serviceRows.map((s) => loadService(db, String(s.id))));

  const records = await db
    .selectFrom('core.records as r')
    .leftJoin('core.users as u', 'u.id', 'r.created_by')
    .select([
      'r.id',
      'r.record_code',
      'r.name',
      'r.service_id',
      'r.status',
      'r.created_at',
      'r.updated_at',
      'u.full_name',
    ])
    .where('r.archived_at', 'is', null)
    .orderBy('r.id')
    .execute();

  // Bulk reads: every process, group and link table once.
  const tableRows = new Map<string, Row[]>();
  const linkRows = new Map<string, { owner_id: string; provider_id: string }[]>();
  const tasks: (() => Promise<void>)[] = [];
  for (const l of loaded) {
    for (const t of [...l.processTables.values(), ...l.groupTables.values()]) {
      tasks.push(async () => {
        const order = t.startsWith('g_') ? ' order by sort, id' : '';
        tableRows.set(
          t,
          (await sql.raw<Row>(`select * from ${tableRef(t)}${order}`).execute(db)).rows,
        );
      });
    }
    for (const f of l.storage.values()) {
      if (f.type !== 'providers') continue;
      tasks.push(async () => {
        linkRows.set(
          f.id,
          (
            await sql
              .raw<{ owner_id: string; provider_id: string }>(
                `select owner_id::text, provider_id::text from ${tableRef(linkTable(f.id))} order by sort`,
              )
              .execute(db)
          ).rows,
        );
      });
    }
  }
  await runLimited(tasks, 5);

  const [providers, refs, editors] = await Promise.all([
    db.selectFrom('core.providers').select(['id', 'name']).execute(),
    db
      .selectFrom('core.reference_registry')
      .select(['record_id', 'reference'])
      .orderBy('kind')
      .orderBy('id')
      .execute(),
    sql<{ record_id: string; users: string[] }>`
      select entity_id as record_id, array_agg(distinct user_id::text) as users
      from core.audit_log where entity = 'record' and action in ('record.create','record.update') and user_id is not null
      group by entity_id`.execute(db),
  ]);
  const providerName = new Map(providers.map((p) => [String(p.id), p.name]));
  const refsBy = new Map<string, string[]>();
  for (const r of refs)
    refsBy.set(String(r.record_id), [...(refsBy.get(String(r.record_id)) ?? []), r.reference]);
  const editorsBy = new Map(editors.rows.map((e) => [String(e.record_id), e.users]));

  const byService = new Map(loaded.map((l) => [l.def.id, l]));
  const facts: RecordFacts[] = [];
  const valuesBy = new Map<string, RecordValues>();
  for (const rec of records) {
    const l = byService.get(String(rec.service_id));
    if (!l) continue;
    const values = assemble(l, String(rec.id), tableRows, linkRows);
    valuesBy.set(String(rec.id), values);
    facts.push(
      flatten(l.def, values, {
        id: String(rec.id),
        code: rec.record_code,
        name: rec.name,
        status: rec.status,
        createdAt: iso(rec.created_at)!,
        updatedAt: iso(rec.updated_at)!,
        createdBy: rec.full_name ?? null,
        editorIds: editorsBy.get(String(rec.id)) ?? [],
        references: refsBy.get(String(rec.id)) ?? [],
        providerName,
      }),
    );
  }
  const entry: FactsBundle = {
    key,
    facts,
    services: loaded.map((l) => l.def),
    values: valuesBy,
    providerName,
  };
  caches.set(db, entry);
  return entry;
}

async function runLimited(tasks: (() => Promise<void>)[], n: number) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, tasks.length) }, async () => {
      while (i < tasks.length) await tasks[i++]!();
    }),
  );
}

function assemble(
  l: LoadedService,
  recordId: string,
  tableRows: Map<string, Row[]>,
  linkRows: Map<string, { owner_id: string; provider_id: string }[]>,
): RecordValues {
  const out: RecordValues = {};
  const links = new Map<string, string[]>();
  const linksFor = (f: FieldDef, ownerIds: Set<string>) => {
    for (const r of linkRows.get(f.id) ?? []) {
      if (!ownerIds.has(r.owner_id)) continue;
      const k = `${f.id}:${r.owner_id}`;
      links.set(k, [...(links.get(k) ?? []), r.provider_id]);
    }
  };
  for (const p of l.def.processes) {
    const pTable = l.processTables.get(p.id)!;
    const row = (tableRows.get(pTable) ?? []).find((r) => String(r.record_id) === recordId) ?? {};
    const pv: ProcessValues = { fields: {}, groups: {} };
    for (const it of p.items) {
      if (it.kind === 'field') {
        linksFor(it.field, new Set([recordId]));
        pv.fields[it.field.key] = readCell(
          it.field,
          l.storage.get(it.field.id)!,
          row,
          links,
          recordId,
        );
      } else {
        const gRows = (tableRows.get(l.groupTables.get(it.group.id)!) ?? []).filter(
          (r) => String(r.record_id) === recordId,
        );
        const ids = new Set(gRows.map((r) => String(r.id)));
        for (const f of it.group.fields) linksFor(f, ids);
        pv.groups[it.group.key] = gRows.map((r) => ({
          id: String(r.id),
          values: Object.fromEntries(
            it.group.fields.map((f) => [
              f.key,
              readCell(f, l.storage.get(f.id)!, r, links, String(r.id)),
            ]),
          ),
        }));
      }
    }
    out[p.key] = pv;
  }
  return out;
}

// ───────────── role lookups ─────────────

interface Found {
  process: ProcessDef;
  field: FieldDef;
  group: GroupDef | null;
}
function findRole(def: ServiceDef, role: string): Found | null {
  for (const p of def.processes) {
    for (const it of p.items) {
      if (it.kind === 'field' && it.field.options.role === role)
        return { process: p, field: it.field, group: null };
      if (it.kind === 'group') {
        const f = it.group.fields.find((x) => x.options.role === role);
        if (f) return { process: p, field: f, group: it.group };
      }
    }
  }
  return null;
}
function topValue(values: RecordValues, f: Found | null): FieldValue {
  if (!f || f.group) return null;
  const pv = values[f.process.key];
  if (!pv || !isVisible(f.field.visibility, pv.fields)) return null;
  return pv.fields[f.field.key] ?? null;
}
function groupRows(values: RecordValues, f: Found | null) {
  if (!f?.group) return [];
  const pv = values[f.process.key];
  if (!pv || !isVisible(f.group.visibility, pv.fields)) return [];
  return pv.groups[f.group.key] ?? [];
}
const num = (v: FieldValue) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: FieldValue) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const range = (v: FieldValue) =>
  v && typeof v === 'object' && !Array.isArray(v) && 'start' in v
    ? (v as DateRangeValue)
    : { start: null, end: null };

function toUsd(values: MoneyValue[]): number | null {
  let total = 0;
  for (const m of values) {
    if (m.amount == null) continue;
    if (m.currency === 'USD') total += m.amount;
    else if (m.usdRate && m.usdRate > 0) total += m.amount / m.usdRate;
    else return null;
  }
  return Math.round(total * 100) / 100;
}

function flatten(
  def: ServiceDef,
  values: RecordValues,
  base: Pick<
    RecordFacts,
    | 'id'
    | 'code'
    | 'name'
    | 'status'
    | 'createdAt'
    | 'updatedAt'
    | 'createdBy'
    | 'editorIds'
    | 'references'
  > & { providerName: Map<string, string> },
): RecordFacts {
  const { providerName, ...rest } = base;
  const sub = findRole(def, 'transport_type');
  const subVal = str(topValue(values, sub));
  const eoiD = range(topValue(values, findRole(def, 'eoi_dates')));
  const rfqD = range(topValue(values, findRole(def, 'rfq_dates')));
  const conD = range(topValue(values, findRole(def, 'contract_dates')));
  const awardDate = str(topValue(values, findRole(def, 'award_date')));

  // contract value: explicit field, else award rows
  const cvField = findRole(def, 'contract_value');
  const awardValueF = findRole(def, 'award_value');
  const awardProvF = findRole(def, 'award_provider');
  const awardRows = groupRows(values, awardProvF ?? awardValueF);
  let contractValue: MoneyValue[] = [];
  const cv = topValue(values, cvField) as MoneyValue | null;
  if (cv && !isEmptyValue('money', cv))
    contractValue = [{ amount: cv.amount, currency: cv.currency, usdRate: cv.usdRate ?? null }];
  else if (awardValueF) contractValue = sumMoney(awardRows, awardValueF.field.key);
  const usdParts =
    contractValue.length === 1 && cv && !isEmptyValue('money', cv)
      ? contractValue
      : awardValueF
        ? awardRows
            .map((r) => r.values[awardValueF.field.key] as MoneyValue)
            .filter((m) => m && m.amount != null)
        : contractValue;

  const providers: RecordFacts['providers'] = [];
  const add = (ids: FieldValue, role: ProviderRole) => {
    for (const id of Array.isArray(ids) ? ids : ids ? [String(ids)] : []) {
      if (!providers.some((p) => p.id === id && p.role === role))
        providers.push({ id, name: providerName.get(id) ?? `#${id}`, role });
    }
  };
  add(topValue(values, findRole(def, 'existing_providers')), 'existing');
  add(topValue(values, findRole(def, 'new_applicants')), 'applicant');
  add(topValue(values, findRole(def, 'shortlisted')), 'shortlisted');
  if (awardProvF) for (const r of awardRows) add(r.values[awardProvF.field.key] ?? null, 'awarded');

  // measures
  const mType = findRole(def, 'measure_type');
  const mProv = findRole(def, 'measure_provider');
  const mDate = findRole(def, 'measure_date');
  const measures: RecordFacts['measures'] = groupRows(values, mType).map((r) => {
    const t = str(r.values[mType!.field.key] ?? null) ?? 'other';
    const pid = mProv ? (r.values[mProv.field.key] as string | null) : null;
    if (pid) add(pid, 'measured');
    return {
      type: t,
      typeLabel: mType!.field.options.choices?.find((c) => c.value === t)?.label ?? t,
      providerId: pid ?? null,
      providerName: pid ? (providerName.get(String(pid)) ?? null) : null,
      date: mDate ? str(r.values[mDate.field.key] ?? null) : null,
    };
  });

  // addenda & extensions (repeating groups found by role / key)
  const addenda = groupRows(values, findRole(def, 'addendum_ref')).length;
  let extensions = 0;
  for (const p of def.processes) {
    for (const it of p.items) {
      if (it.kind !== 'group' || it.group.key !== 'extension' || it.group.archivedAt) continue;
      const pv = values[p.key];
      if (!pv || !isVisible(it.group.visibility, pv.fields)) continue;
      const rows = pv.groups[it.group.key] ?? [];
      extensions += rows.length;
      for (const r of rows)
        for (const f of it.group.fields)
          if (f.type === 'providers') add(r.values[f.key] ?? null, 'extension');
    }
  }

  const eoiRef = str(topValue(values, findRole(def, 'eoi_ref')));
  const rfqRef = str(topValue(values, findRole(def, 'rfq_ref')));
  const launch = rfqD.start ?? eoiD.start;
  const awardedCount = awardRows.filter((r) => awardProvF && r.values[awardProvF.field.key]).length;

  return {
    ...rest,
    serviceId: def.id,
    serviceName: def.name,
    subType: subVal,
    subTypeLabel: subVal
      ? (sub!.field.options.choices?.find((c) => c.value === subVal)?.label ?? subVal)
      : null,
    eoiRef,
    eoiStart: eoiD.start,
    eoiEnd: eoiD.end,
    rfqRef,
    rfqStart: rfqD.start,
    rfqEnd: rfqD.end,
    awardDate,
    contractStart: conD.start,
    contractEnd: conD.end,
    contractValue,
    contractValueUsd: contractValue.length ? toUsd(usdParts) : null,
    agreements: awardedCount || (contractValue.length ? 1 : 0),
    invited: num(topValue(values, findRole(def, 'invited'))),
    respondents: num(topValue(values, findRole(def, 'respondents'))),
    nr: num(topValue(values, findRole(def, 'nr'))),
    dq: num(topValue(values, findRole(def, 'dq'))),
    iq: num(topValue(values, findRole(def, 'iq'))),
    qualified: num(topValue(values, findRole(def, 'qualified'))),
    addenda,
    extensions,
    providers,
    measures,
    eoiDays: daysBetween(eoiD.start, eoiD.end),
    rfqDays: daysBetween(rfqD.start, rfqD.end),
    awardDays: daysBetween(launch, awardDate),
  };
}
