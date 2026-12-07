import type { MoneyValue } from './forms.js';

// ───────────── collaboration (Phase 4) ─────────────

export interface PresenceRow {
  userId: string;
  userName: string;
  location: string;
  /** Human label for the location, e.g. "TRN-0003 · Inland 2025" */
  locationLabel: string;
  since: string;
  lastSeen: string;
  editing: string | null;
}

export interface NoteRow {
  id: string;
  recordId: string;
  fieldId: string | null;
  fieldLabel: string | null;
  parentId: string | null;
  body: string;
  authorName: string;
  createdAt: string;
}

export interface FlagRow {
  id: string;
  recordId: string;
  recordCode?: string;
  recordName?: string;
  fieldId: string | null;
  fieldLabel: string | null;
  label: string;
  comment: string | null;
  raisedBy: string;
  raisedAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolution: string | null;
}

export const FLAG_LABELS = ['Needs review', 'Important', 'Check value'] as const;

export interface ActivityRow {
  id: string;
  at: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  userId: string | null;
  userName: string | null;
  /** One-line English summary, e.g. "saved TRN-0001 (3 changes)" */
  summary: string;
  link: string | null;
  before: unknown;
  after: unknown;
}

// ───────────── reports (Phase 5) ─────────────

/** Every filter is optional; all given filters must match (AND). Decision 27/28/31, SPEC §10.2. */
export interface ReportFilters {
  /** (d) free range or a named period: any of the round's dates falls inside. */
  from?: string | null;
  to?: string | null;
  periodId?: string | null;
  /** (a) launch → closing, in days. */
  elapsedClose?: { stage: 'eoi' | 'rfq' | 'any'; min?: number | null; max?: number | null } | null;
  /** (b) launch → award, in days. */
  elapsedAward?: { min?: number | null; max?: number | null } | null;
  /** Record / input time. */
  recordTime?: { kind: 'created' | 'updated'; from?: string | null; to?: string | null } | null;
  serviceIds?: string[];
  /** Sub-type values, e.g. transport_type = overland. */
  subTypes?: string[];
  /** Records created or edited by any of these members. */
  memberIds?: string[];
  contractValue?: { currency: string; min?: number | null; max?: number | null } | null;
  reference?: string | null;
  providerIds?: string[];
  providerRole?: ProviderRole | 'any';
  status?: 'draft' | 'complete' | null;
}

export type ProviderRole =
  'existing' | 'applicant' | 'shortlisted' | 'awarded' | 'measured' | 'extension';

export const PROVIDER_ROLE_LABELS: Record<ProviderRole, string> = {
  existing: 'Existing provider',
  applicant: 'New applicant',
  shortlisted: 'Shortlisted',
  awarded: 'Awarded',
  measured: 'Contractual measure',
  extension: 'Extension accepted/declined',
};

/** One contracting round, flattened through field roles (works for user-built services too). */
export interface RecordFacts {
  id: string;
  code: string;
  name: string;
  serviceId: string;
  serviceName: string;
  status: 'draft' | 'complete';
  subType: string | null;
  subTypeLabel: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  editorIds: string[];
  eoiRef: string | null;
  eoiStart: string | null;
  eoiEnd: string | null;
  rfqRef: string | null;
  rfqStart: string | null;
  rfqEnd: string | null;
  awardDate: string | null;
  contractStart: string | null;
  contractEnd: string | null;
  /** Contract value per currency (contract_value role, else sum of award rows). */
  contractValue: MoneyValue[];
  /** USD equivalent when every value is USD or carries a rate; null otherwise. */
  contractValueUsd: number | null;
  agreements: number;
  invited: number | null;
  respondents: number | null;
  nr: number | null;
  dq: number | null;
  iq: number | null;
  qualified: number | null;
  addenda: number;
  extensions: number;
  providers: { id: string; name: string; role: ProviderRole }[];
  measures: {
    type: string;
    typeLabel: string;
    providerId: string | null;
    providerName: string | null;
    date: string | null;
  }[];
  references: string[];
  /** Days, or null when the dates are missing. */
  eoiDays: number | null;
  rfqDays: number | null;
  awardDays: number | null;
}

export interface CountPoint {
  key: string;
  label: string;
  value: number;
}

export interface ReportResult {
  generatedAt: string;
  filters: ReportFilters;
  periodLabel: string | null;
  records: RecordFacts[];
  summary: {
    records: number;
    complete: number;
    incomplete: number;
    totalValue: MoneyValue[];
    totalValueUsd: number | null;
    agreements: number;
    shortlisted: number;
    eois: number;
    rfqs: number;
    addenda: number;
    extensions: number;
    measures: number;
    avgEoiDays: number | null;
    avgRfqDays: number | null;
    avgAwardDays: number | null;
  };
  /** Contract value per service, one list per currency. */
  valueByService: { currency: string; points: CountPoint[] }[];
  recordsByService: CountPoint[];
  /** Month keys "2025-09" … launches counted by EOI / RFQ start month. */
  launchesByMonth: { month: string; eoi: number; rfq: number }[];
  measuresByType: CountPoint[];
  awardDaysHistogram: CountPoint[];
  perService: {
    serviceId: string;
    serviceName: string;
    records: number;
    eois: number;
    rfqs: number;
    agreements: number;
    shortlisted: number;
    addenda: number;
    extensions: number;
    measures: number;
    value: MoneyValue[];
  }[];
  memberActivity: {
    userId: string;
    userName: string;
    created: number;
    edited: number;
    actions: number;
  }[];
}

export type ChartKind = 'bar' | 'donut' | 'line' | 'histogram' | 'table';
export type DatasetKey =
  | 'valueByService'
  | 'recordsByService'
  | 'launchesByMonth'
  | 'measuresByType'
  | 'awardDaysHistogram';

export const DATASETS: Record<DatasetKey, { label: string; kinds: ChartKind[] }> = {
  valueByService: { label: 'Contract value per service area', kinds: ['donut', 'bar', 'table'] },
  recordsByService: { label: 'Records per service', kinds: ['bar', 'donut', 'table'] },
  launchesByMonth: { label: 'EOIs and RFQs launched per month', kinds: ['line', 'bar', 'table'] },
  measuresByType: { label: 'Contractual measures by type', kinds: ['bar', 'donut', 'table'] },
  awardDaysHistogram: { label: 'Days from launch to award', kinds: ['histogram', 'table'] },
};

export type ReportSection =
  | { id: string; type: 'summary'; title?: string }
  | { id: string; type: 'chart'; title?: string; dataset: DatasetKey; chart: ChartKind }
  | { id: string; type: 'highlights'; title?: string }
  | { id: string; type: 'records'; title?: string }
  | { id: string; type: 'members'; title?: string }
  | { id: string; type: 'narrative'; title?: string; html: string };

export interface ReportDefinition {
  title: string;
  subtitle?: string;
  filters: ReportFilters;
  sections: ReportSection[];
}

export interface SavedReportRow {
  id: string;
  name: string;
  version: number;
  definition: ReportDefinition;
  updatedAt: string;
  updatedBy: string | null;
  createdBy: string | null;
}

export interface NamedPeriod {
  id: string;
  name: string;
  start: string;
  end: string;
}

/** Days between two ISO dates (b − a), or null. */
export function daysBetween(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  if (!a || !b) return null;
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : null;
}

export const DEFAULT_REPORT: ReportDefinition = {
  title: 'Quarterly Highlights',
  subtitle: 'Logistics Contracting Section',
  filters: {},
  sections: [
    { id: 's1', type: 'summary', title: 'Performance Summary' },
    {
      id: 's2',
      type: 'chart',
      title: 'Contract value per service area',
      dataset: 'valueByService',
      chart: 'donut',
    },
    { id: 's3', type: 'highlights', title: 'Highlights per service' },
    {
      id: 's4',
      type: 'chart',
      title: 'EOIs and RFQs launched',
      dataset: 'launchesByMonth',
      chart: 'line',
    },
    {
      id: 's5',
      type: 'chart',
      title: 'Contractual measures',
      dataset: 'measuresByType',
      chart: 'bar',
    },
    { id: 's6', type: 'narrative', title: 'Other Updates', html: '<ul><li>…</li></ul>' },
    { id: 's7', type: 'records', title: 'Detailed data' },
  ],
};

/** Money amount: whole numbers as is ("2,500"), otherwise always two decimals ("150,000.50"). */
export function formatAmount(n: number): string {
  return n.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** Plain-text money list, e.g. "2,500 USD + 40,000 ETB". Currencies are never added together. */
export function moneyListText(list: MoneyValue[]): string {
  if (!list.length) return '—';
  return list.map((m) => `${formatAmount(m.amount ?? 0)} ${m.currency ?? ''}`.trim()).join(' + ');
}

/** Bullet sentences for one service's highlights (used by the web page and the Word export). */
export function highlightLines(s: ReportResult['perService'][number]): string[] {
  const out: string[] = [];
  const pl = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  if (s.eois > 0)
    out.push(
      `${pl(s.eois, 'EOI')} launched; ${pl(s.shortlisted, 'service provider')} shortlisted.`,
    );
  if (s.rfqs > 0)
    out.push(`${pl(s.rfqs, 'RFQ')}${s.addenda ? ` and ${pl(s.addenda, 'addendum RFQ')}` : ''}.`);
  if (s.agreements > 0)
    out.push(`${pl(s.agreements, 'agreement')} worth ${moneyListText(s.value)}.`);
  if (s.extensions > 0) out.push(`${pl(s.extensions, 'contract extension')}.`);
  if (s.measures > 0) out.push(`${pl(s.measures, 'contractual measure')}.`);
  if (!out.length) out.push(`${pl(s.records, 'record')}, no figures yet.`);
  return out;
}
