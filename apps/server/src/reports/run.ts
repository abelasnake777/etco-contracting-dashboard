import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import {
  type CountPoint,
  type MoneyValue,
  type NamedPeriod,
  type RecordFacts,
  type ReportDefinition,
  type ReportFilters,
  type ReportResult,
  type SavedReportRow,
} from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { audit, diff } from '../audit.js';
import type { SessionRef } from '../locks.js';
import { loadFacts } from './facts.js';

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const id = z.string().regex(/^\d+$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be YYYY-MM-DD.');
const n = z.number().finite().nullable().optional();

export const filtersSchema = z
  .object({
    from: date.nullable().optional(),
    to: date.nullable().optional(),
    periodId: id.nullable().optional(),
    elapsedClose: z
      .object({ stage: z.enum(['eoi', 'rfq', 'any']), min: n, max: n })
      .nullable()
      .optional(),
    elapsedAward: z.object({ min: n, max: n }).nullable().optional(),
    recordTime: z
      .object({
        kind: z.enum(['created', 'updated']),
        from: date.nullable().optional(),
        to: date.nullable().optional(),
      })
      .nullable()
      .optional(),
    serviceIds: z.array(id).max(100).optional(),
    subTypes: z.array(z.string().max(40)).max(50).optional(),
    memberIds: z.array(id).max(50).optional(),
    contractValue: z
      .object({ currency: z.string().length(3), min: n, max: n })
      .nullable()
      .optional(),
    reference: z.string().trim().max(100).nullable().optional(),
    providerIds: z.array(id).max(200).optional(),
    providerRole: z
      .enum(['any', 'existing', 'applicant', 'shortlisted', 'awarded', 'measured', 'extension'])
      .optional(),
    status: z.enum(['draft', 'complete']).nullable().optional(),
  })
  .strict();

const inRange = (v: number | null, min?: number | null, max?: number | null) =>
  v != null && (min == null || v >= min) && (max == null || v <= max);
const dateIn = (d: string | null | undefined, from?: string | null, to?: string | null) =>
  !!d && (!from || d >= from) && (!to || d <= to);

/** Dates that place a round in a period: launches, closings, award and measures (A-24). */
export function roundDates(f: RecordFacts): string[] {
  return [
    f.eoiStart,
    f.eoiEnd,
    f.rfqStart,
    f.rfqEnd,
    f.awardDate,
    ...f.measures.map((m) => m.date),
  ].filter((x): x is string => !!x);
}

export function matches(f: RecordFacts, q: ReportFilters): boolean {
  if (q.from || q.to) {
    if (!roundDates(f).some((d) => dateIn(d, q.from, q.to))) return false;
  }
  if (q.elapsedClose && (q.elapsedClose.min != null || q.elapsedClose.max != null)) {
    const { stage, min, max } = q.elapsedClose;
    const candidates =
      stage === 'eoi' ? [f.eoiDays] : stage === 'rfq' ? [f.rfqDays] : [f.eoiDays, f.rfqDays];
    if (!candidates.some((d) => inRange(d, min, max))) return false;
  }
  if (q.elapsedAward && (q.elapsedAward.min != null || q.elapsedAward.max != null)) {
    if (!inRange(f.awardDays, q.elapsedAward.min, q.elapsedAward.max)) return false;
  }
  if (q.recordTime && (q.recordTime.from || q.recordTime.to)) {
    const at = (q.recordTime.kind === 'created' ? f.createdAt : f.updatedAt).slice(0, 10);
    if (!dateIn(at, q.recordTime.from, q.recordTime.to)) return false;
  }
  if (q.serviceIds?.length && !q.serviceIds.includes(f.serviceId)) return false;
  if (q.subTypes?.length && !(f.subType && q.subTypes.includes(f.subType))) return false;
  if (q.memberIds?.length && !f.editorIds.some((u) => q.memberIds!.includes(u))) return false;
  if (q.contractValue && (q.contractValue.min != null || q.contractValue.max != null)) {
    const cur = q.contractValue.currency.toUpperCase();
    const v =
      cur === 'USD' && f.contractValueUsd != null
        ? f.contractValueUsd
        : (f.contractValue.find((m) => m.currency === cur)?.amount ?? null);
    if (!inRange(v, q.contractValue.min, q.contractValue.max)) return false;
  }
  if (q.reference?.trim()) {
    const s = q.reference.trim().toLowerCase();
    if (!f.references.some((r) => r.toLowerCase().includes(s))) return false;
  }
  if (q.providerIds?.length) {
    const role = q.providerRole ?? 'any';
    if (
      !f.providers.some((p) => q.providerIds!.includes(p.id) && (role === 'any' || p.role === role))
    )
      return false;
  }
  if (q.status && f.status !== q.status) return false;
  return true;
}

function addMoney(into: Map<string, number>, list: MoneyValue[]) {
  for (const m of list) {
    if (m.amount == null) continue;
    const c = m.currency ?? '—';
    into.set(c, Math.round(((into.get(c) ?? 0) + m.amount) * 100) / 100);
  }
}
const moneyList = (m: Map<string, number>): MoneyValue[] =>
  [...m.entries()]
    .sort((a, b) => (a[0] === 'USD' ? -1 : b[0] === 'USD' ? 1 : b[1] - a[1]))
    .map(([currency, amount]) => ({ currency, amount }));
const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};

const HIST_BINS: [string, number, number][] = [
  ['0–30 days', 0, 30],
  ['31–60', 31, 60],
  ['61–90', 61, 90],
  ['91–120', 91, 120],
  ['121–180', 121, 180],
  ['181+', 181, Infinity],
];

export async function runReport(db: Kysely<Database>, raw: unknown): Promise<ReportResult> {
  const filters = filtersSchema.parse(raw ?? {}) as ReportFilters;
  let periodLabel: string | null = null;
  const q: ReportFilters = { ...filters };
  if (filters.periodId) {
    const p = await db
      .selectFrom('core.named_periods')
      .selectAll()
      .where('id', '=', filters.periodId)
      .executeTakeFirst();
    if (!p) throw new HttpError(404, 'not_found', 'That named period no longer exists.');
    q.from = p.start_date as unknown as string;
    q.to = p.end_date as unknown as string;
    periodLabel = p.name;
  } else if (filters.from || filters.to) {
    periodLabel = `${filters.from ?? '…'} – ${filters.to ?? '…'}`;
  }
  if (q.from && q.to && q.from > q.to)
    throw new HttpError(400, 'validation', 'The period starts after it ends.');

  const { facts, services } = await loadFacts(db);
  const records = facts.filter((f) => matches(f, q));
  const inPeriod = (d: string | null) => (!q.from && !q.to) || dateIn(d, q.from, q.to);

  const total = new Map<string, number>();
  const shortlisted = new Set<string>();
  let usd: number | null = 0;
  for (const r of records) {
    addMoney(total, r.contractValue);
    for (const p of r.providers) if (p.role === 'shortlisted') shortlisted.add(p.id);
    usd =
      usd == null || r.contractValueUsd == null
        ? r.contractValue.length
          ? null
          : usd
        : usd + r.contractValueUsd;
  }

  // value per service, per currency
  const perCur = new Map<string, Map<string, number>>();
  for (const r of records)
    for (const m of r.contractValue) {
      if (m.amount == null) continue;
      const c = m.currency ?? '—';
      const byS = perCur.get(c) ?? new Map<string, number>();
      byS.set(r.serviceId, (byS.get(r.serviceId) ?? 0) + m.amount);
      perCur.set(c, byS);
    }
  const svcName = new Map(services.map((s) => [s.id, s.name]));
  const valueByService = [...perCur.entries()]
    .sort((a, b) => (a[0] === 'USD' ? -1 : b[0] === 'USD' ? 1 : 0))
    .map(([currency, m]) => ({
      currency,
      points: services
        .filter((s) => m.has(s.id))
        .map((s) => ({ key: s.id, label: s.name, value: Math.round(m.get(s.id)! * 100) / 100 })),
    }));

  const recordsByService: CountPoint[] = services
    .map((s) => ({
      key: s.id,
      label: s.name,
      value: records.filter((r) => r.serviceId === s.id).length,
    }))
    .filter((p) => p.value > 0);

  const months = new Map<string, { eoi: number; rfq: number }>();
  for (const r of records) {
    for (const [d, k] of [
      [r.eoiStart, 'eoi'],
      [r.rfqStart, 'rfq'],
    ] as const) {
      if (!d || !inPeriod(d)) continue;
      const m = d.slice(0, 7);
      const e = months.get(m) ?? { eoi: 0, rfq: 0 };
      e[k]++;
      months.set(m, e);
    }
  }
  const launchesByMonth = fillMonths([...months.keys()]).map((m) => ({
    month: m,
    ...(months.get(m) ?? { eoi: 0, rfq: 0 }),
  }));

  const mCount = new Map<string, CountPoint>();
  let measureTotal = 0;
  for (const r of records)
    for (const m of r.measures) {
      if (m.date && !inPeriod(m.date)) continue;
      measureTotal++;
      const c = mCount.get(m.type) ?? { key: m.type, label: m.typeLabel, value: 0 };
      c.value++;
      mCount.set(m.type, c);
    }

  const awardDaysHistogram = HIST_BINS.map(([label, lo, hi]) => ({
    key: label,
    label,
    value: records.filter((r) => r.awardDays != null && r.awardDays >= lo && r.awardDays <= hi)
      .length,
  }));

  const perService = services
    .map((s) => {
      const rs = records.filter((r) => r.serviceId === s.id);
      const v = new Map<string, number>();
      for (const r of rs) addMoney(v, r.contractValue);
      return {
        serviceId: s.id,
        serviceName: s.name,
        records: rs.length,
        eois: rs.filter((r) => r.eoiRef).length,
        rfqs: rs.filter((r) => r.rfqRef).length,
        agreements: rs.reduce((a, r) => a + r.agreements, 0),
        shortlisted: new Set(
          rs.flatMap((r) => r.providers.filter((p) => p.role === 'shortlisted').map((p) => p.id)),
        ).size,
        addenda: rs.reduce((a, r) => a + r.addenda, 0),
        extensions: rs.reduce((a, r) => a + r.extensions, 0),
        measures: rs.reduce(
          (a, r) => a + r.measures.filter((m) => !m.date || inPeriod(m.date)).length,
          0,
        ),
        value: moneyList(v),
      };
    })
    .filter((s) => s.records > 0);

  return {
    generatedAt: new Date().toISOString(),
    filters,
    periodLabel,
    records,
    summary: {
      records: records.length,
      complete: records.filter((r) => r.status === 'complete').length,
      incomplete: records.filter((r) => r.status === 'draft').length,
      totalValue: moneyList(total),
      totalValueUsd: records.some((r) => r.contractValue.length) ? usd : null,
      agreements: records.reduce((a, r) => a + r.agreements, 0),
      shortlisted: shortlisted.size,
      eois: records.filter((r) => r.eoiRef).length,
      rfqs: records.filter((r) => r.rfqRef).length,
      addenda: records.reduce((a, r) => a + r.addenda, 0),
      extensions: records.reduce((a, r) => a + r.extensions, 0),
      measures: measureTotal,
      avgEoiDays: avg(records.map((r) => r.eoiDays)),
      avgRfqDays: avg(records.map((r) => r.rfqDays)),
      avgAwardDays: avg(records.map((r) => r.awardDays)),
    },
    valueByService,
    recordsByService,
    launchesByMonth,
    measuresByType: [...mCount.values()].sort((a, b) => b.value - a.value),
    awardDaysHistogram,
    perService,
    memberActivity: await memberActivity(db, q),
  };
}

function fillMonths(keys: string[]): string[] {
  if (!keys.length) return [];
  const sorted = [...keys].sort();
  const out: string[] = [];
  let [y, m] = sorted[0]!.split('-').map(Number) as [number, number];
  const last = sorted[sorted.length - 1]!;
  for (let i = 0; i < 240; i++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    out.push(k);
    if (k >= last) break;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** Activity report per member (Decision 28), over the period if one is set. */
async function memberActivity(db: Kysely<Database>, q: ReportFilters) {
  let query = db
    .selectFrom('core.users as u')
    .leftJoin('core.audit_log as a', (j) => {
      let on = j.onRef('a.user_id', '=', 'u.id').on('a.action', 'not like', 'lock.%');
      if (q.from)
        on = on.on(
          'a.at',
          '>=',
          sql<Date>`(${q.from}::date)::timestamp at time zone 'Africa/Addis_Ababa'`,
        );
      if (q.to)
        on = on.on(
          'a.at',
          '<',
          sql<Date>`((${q.to}::date + 1)::timestamp at time zone 'Africa/Addis_Ababa')`,
        );
      return on;
    })
    .select([
      'u.id',
      'u.full_name',
      'u.deleted_at',
      sql<number>`count(a.id) filter (where a.action = 'record.create')::int`.as('created'),
      sql<number>`count(a.id) filter (where a.action = 'record.update')::int`.as('edited'),
      sql<number>`count(a.id)::int`.as('actions'),
    ])
    .groupBy(['u.id', 'u.full_name', 'u.deleted_at'])
    .orderBy('u.full_name');
  if (q.memberIds?.length) query = query.where('u.id', 'in', q.memberIds);
  const rows = await query.execute();
  return rows
    .filter((r) => !r.deleted_at || r.actions > 0)
    .map((r) => ({
      userId: String(r.id),
      userName: `${r.full_name}${r.deleted_at ? ' (deleted)' : ''}`,
      created: r.created,
      edited: r.edited,
      actions: r.actions,
    }));
}

// ───────────── named periods (Decision 31) ─────────────

export const periodSchema = z
  .object({ name: z.string().trim().min(1).max(60), start: date, end: date })
  .refine((p) => p.end >= p.start, 'The period ends before it starts.');

export async function listPeriods(db: Kysely<Database>): Promise<NamedPeriod[]> {
  const rows = await db
    .selectFrom('core.named_periods')
    .selectAll()
    .orderBy('start_date', 'desc')
    .execute();
  return rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    start: String(r.start_date),
    end: String(r.end_date),
  }));
}
export async function addPeriod(db: Kysely<Database>, who: SessionRef, raw: unknown) {
  const p = periodSchema.parse(raw);
  return db.transaction().execute(async (trx) => {
    const dup = await trx
      .selectFrom('core.named_periods')
      .select('id')
      .where(sql`lower(name)`, '=', p.name.toLowerCase())
      .executeTakeFirst();
    if (dup) throw new HttpError(409, 'conflict', `A period called "${p.name}" already exists.`);
    const r = await trx
      .insertInto('core.named_periods')
      .values({ name: p.name, start_date: p.start, end_date: p.end, created_by: who.userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'period.create',
      entity: 'period',
      entityId: String(r.id),
      after: p,
    });
    return String(r.id);
  });
}
export async function deletePeriod(db: Kysely<Database>, who: SessionRef, periodId: string) {
  await db.transaction().execute(async (trx) => {
    const p = await trx
      .selectFrom('core.named_periods')
      .selectAll()
      .where('id', '=', periodId)
      .executeTakeFirst();
    if (!p) return;
    await trx.deleteFrom('core.named_periods').where('id', '=', periodId).execute();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'period.delete',
      entity: 'period',
      entityId: periodId,
      before: { name: p.name, start: String(p.start_date), end: String(p.end_date) },
    });
  });
}

// ───────────── saved reports (Decision 29) ─────────────

const sectionSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string().max(20),
    type: z.literal('summary'),
    title: z.string().max(120).optional(),
  }),
  z.object({
    id: z.string().max(20),
    type: z.literal('chart'),
    title: z.string().max(120).optional(),
    dataset: z.enum([
      'valueByService',
      'recordsByService',
      'launchesByMonth',
      'measuresByType',
      'awardDaysHistogram',
    ]),
    chart: z.enum(['bar', 'donut', 'line', 'histogram', 'table']),
  }),
  z.object({
    id: z.string().max(20),
    type: z.literal('highlights'),
    title: z.string().max(120).optional(),
  }),
  z.object({
    id: z.string().max(20),
    type: z.literal('records'),
    title: z.string().max(120).optional(),
  }),
  z.object({
    id: z.string().max(20),
    type: z.literal('members'),
    title: z.string().max(120).optional(),
  }),
  z.object({
    id: z.string().max(20),
    type: z.literal('narrative'),
    title: z.string().max(120).optional(),
    html: z.string().max(50_000),
  }),
]);
export const definitionSchema = z.object({
  title: z.string().trim().min(1).max(150),
  subtitle: z.string().max(200).optional(),
  filters: filtersSchema,
  sections: z.array(sectionSchema).max(40),
});

/** Narrative HTML is stored only with a small whitelist of tags and no attributes. */
export function sanitizeHtml(html: string): string {
  const allowed = new Set([
    'b',
    'strong',
    'i',
    'em',
    'u',
    'ul',
    'ol',
    'li',
    'p',
    'br',
    'div',
    'h3',
    'h4',
  ]);
  return html
    .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([a-z0-9]+)\b[^>]*>/gi, (m, tag: string) => {
      const t = tag.toLowerCase();
      if (!allowed.has(t)) return '';
      return m.startsWith('</') ? `</${t}>` : t === 'br' ? '<br>' : `<${t}>`;
    });
}
export function cleanDefinition(raw: unknown): ReportDefinition {
  const d = definitionSchema.parse(raw) as ReportDefinition;
  return {
    ...d,
    sections: d.sections.map((s) =>
      s.type === 'narrative' ? { ...s, html: sanitizeHtml(s.html) } : s,
    ),
  };
}

function toRow(r: {
  id: string;
  name: string;
  version: number;
  definition: unknown;
  updated_at: Date;
  updated_by_name: string | null;
  created_by_name: string | null;
}): SavedReportRow {
  return {
    id: String(r.id),
    name: r.name,
    version: r.version,
    definition: r.definition as ReportDefinition,
    updatedAt: iso(r.updated_at)!,
    updatedBy: r.updated_by_name,
    createdBy: r.created_by_name,
  };
}
function reportQuery(db: Kysely<Database>) {
  return db
    .selectFrom('core.saved_reports as r')
    .leftJoin('core.users as uu', 'uu.id', 'r.updated_by')
    .leftJoin('core.users as cu', 'cu.id', 'r.created_by')
    .select([
      'r.id',
      'r.name',
      'r.version',
      'r.definition',
      'r.updated_at',
      'uu.full_name as updated_by_name',
      'cu.full_name as created_by_name',
    ])
    .where('r.archived_at', 'is', null);
}
export async function listReports(db: Kysely<Database>): Promise<SavedReportRow[]> {
  return (await reportQuery(db).orderBy('r.updated_at', 'desc').execute()).map(toRow);
}
export async function getReport(db: Kysely<Database>, reportId: string): Promise<SavedReportRow> {
  const r = await reportQuery(db).where('r.id', '=', reportId).executeTakeFirst();
  if (!r) throw new HttpError(404, 'not_found', 'Report not found.');
  return toRow(r);
}
export async function createReport(
  db: Kysely<Database>,
  who: SessionRef,
  raw: unknown,
): Promise<string> {
  const { name, definition } = z
    .object({ name: z.string().trim().min(1).max(120), definition: z.unknown() })
    .parse(raw);
  const def = cleanDefinition(definition);
  return db.transaction().execute(async (trx) => {
    const r = await trx
      .insertInto('core.saved_reports')
      .values({
        name,
        definition: JSON.stringify(def),
        created_by: who.userId,
        updated_by: who.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'report.create',
      entity: 'report',
      entityId: String(r.id),
      after: { name },
    });
    return String(r.id);
  });
}
/** Optimistic: refuses if someone else saved the report since `version` was read. */
export async function updateReport(
  db: Kysely<Database>,
  who: SessionRef,
  reportId: string,
  raw: unknown,
): Promise<number> {
  const body = z
    .object({
      version: z.number().int(),
      name: z.string().trim().min(1).max(120).optional(),
      definition: z.unknown().optional(),
      archived: z.boolean().optional(),
    })
    .parse(raw);
  return db.transaction().execute(async (trx) => {
    const cur = await trx
      .selectFrom('core.saved_reports')
      .selectAll()
      .where('id', '=', reportId)
      .forUpdate()
      .executeTakeFirst();
    if (!cur || cur.archived_at) throw new HttpError(404, 'not_found', 'Report not found.');
    if (cur.version !== body.version) {
      const by = cur.updated_by
        ? await trx
            .selectFrom('core.users')
            .select('full_name')
            .where('id', '=', cur.updated_by)
            .executeTakeFirst()
        : null;
      throw new HttpError(
        409,
        'stale',
        `${by?.full_name ?? 'Someone'} saved this report after you opened it. Reload to see their version.`,
      );
    }
    const def =
      body.definition !== undefined
        ? cleanDefinition(body.definition)
        : (cur.definition as ReportDefinition);
    const name = body.name ?? cur.name;
    await trx
      .updateTable('core.saved_reports')
      .set({
        name,
        definition: JSON.stringify(def),
        version: cur.version + 1,
        updated_by: who.userId,
        updated_at: sql`clock_timestamp()`,
        ...(body.archived ? { archived_at: sql`clock_timestamp()` } : {}),
      })
      .where('id', '=', reportId)
      .execute();
    const d = diff({ name: cur.name, definition: cur.definition }, { name, definition: def });
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: body.archived ? 'report.archive' : 'report.update',
      entity: 'report',
      entityId: reportId,
      before: d?.before,
      after: { ...(d?.after ?? {}), name },
    });
    return cur.version + 1;
  });
}
