/**
 * Form definitions (what the form builder edits) and record values (what users enter).
 * Shared by server and web so validation, visibility and calculations behave identically.
 */

export const FIELD_TYPES = [
  'text',
  'longtext',
  'number',
  'money',
  'date',
  'daterange',
  'select',
  'multiselect',
  'existnot',
  'provider',
  'providers',
  'reference',
  'calc',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_TYPE_INFO: Record<FieldType, { label: string; hint: string }> = {
  text: { label: 'Text', hint: 'Short text, one line' },
  longtext: { label: 'Long text', hint: 'Several lines, e.g. a reason' },
  number: { label: 'Number', hint: 'Numbers only; whole numbers or decimals; optional min/max' },
  money: { label: 'Money', hint: 'Amount + currency (user selects the currency)' },
  date: { label: 'Date', hint: 'Gregorian or Ethiopian entry, shown in both' },
  daterange: { label: 'Date range', hint: 'Start and end date; end must be on/after start' },
  select: { label: 'Dropdown', hint: 'Choose one option from a list' },
  multiselect: { label: 'Multi-select', hint: 'Choose several options from a list' },
  existnot: { label: 'Exist / Not', hint: 'Toggle; other fields can show only when it is "Exist"' },
  provider: {
    label: 'Service provider (one)',
    hint: 'Pick one company from the Provider Register',
  },
  providers: {
    label: 'Service providers (list)',
    hint: 'Pick several companies from the Provider Register',
  },
  reference: { label: 'Reference number', hint: 'Typed by hand; unique across the whole system' },
  calc: { label: 'Calculated', hint: 'Formula over number fields, e.g. {respondents} - {nr}' },
};

/** Semantic roles let reports and warnings find fields regardless of their labels. */
export type FieldRole =
  | 'transport_type'
  | 'eoi_ref'
  | 'eoi_dates'
  | 'existing_providers'
  | 'new_applicants'
  | 'shortlisted'
  | 'rfq_ref'
  | 'rfq_dates'
  | 'invited'
  | 'respondents'
  | 'nr'
  | 'dq'
  | 'iq'
  | 'qualified'
  | 'award_provider'
  | 'award_value'
  | 'contract_value'
  | 'award_date'
  | 'contract_dates'
  | 'tariff_or_single'
  | 'addendum_ref'
  | 'measure_type'
  | 'measure_provider'
  | 'measure_date';

export interface Choice {
  value: string;
  label: string;
  archived?: boolean;
}

export interface FieldRules {
  required?: boolean;
  /** 'service' = no two records of this service share a value. Reference fields are always system-wide. */
  unique?: boolean;
  integer?: boolean;
  min?: number | null;
  max?: number | null;
}

export interface FieldOptions {
  choices?: Choice[];
  /** calc: e.g. "{respondents} - {nr} - {dq} - {iq}" */
  formula?: string;
  /** money: prefill = sum of a money field in a repeating group, e.g. awards. */
  autoSum?: { group: string; field: string };
  role?: FieldRole;
  /** reference: eoi | rfq | addendum | other */
  referenceKind?: string;
  unit?: string;
  placeholder?: string;
  /** text: offer the reference numbers already in the system (EOI, RFQ, addendum) as you type. */
  suggestReferences?: boolean;
}

export type VisibilityOp = 'eq' | 'includes' | 'truthy';
/** Show this field/group only if another (top-level) field of the same process matches. */
export interface Visibility {
  field: string;
  op: VisibilityOp;
  value?: string;
}

export interface FieldDef {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  rules: FieldRules;
  options: FieldOptions;
  visibility: Visibility | null;
  helpText: string | null;
  sort: number;
  archivedAt: string | null;
  /** Filled by the server for the builder. */
  hasData?: boolean;
  pendingArchiveRequest?: string | null;
}

export interface GroupDef {
  id: string;
  key: string;
  label: string;
  visibility: Visibility | null;
  helpText: string | null;
  sort: number;
  archivedAt: string | null;
  fields: FieldDef[];
}

export type ProcessItem = { kind: 'field'; field: FieldDef } | { kind: 'group'; group: GroupDef };

export interface ProcessDef {
  id: string;
  key: string;
  name: string;
  sort: number;
  archivedAt: string | null;
  items: ProcessItem[];
}

export interface ServiceDef {
  id: string;
  code: string;
  name: string;
  recordPrefix: string;
  isBuiltin: boolean;
  schemaVersion: number;
  archivedAt: string | null;
  processes: ProcessDef[];
}

export interface ServiceSummary {
  id: string;
  code: string;
  name: string;
  recordPrefix: string;
  isBuiltin: boolean;
  archivedAt: string | null;
  processCount: number;
  recordCount: number;
  updatedAt: string;
  updatedBy: string | null;
}

// ───────────── values ─────────────

export interface MoneyValue {
  amount: number | null;
  currency: string | null;
  usdRate?: number | null;
}
export interface DateRangeValue {
  start: string | null;
  end: string | null;
}
export type FieldValue = string | number | boolean | string[] | MoneyValue | DateRangeValue | null;

export interface GroupRow {
  /** Present for saved rows; absent for new ones. */
  id?: string;
  values: Record<string, FieldValue>;
}

export interface ProcessValues {
  fields: Record<string, FieldValue>;
  groups: Record<string, GroupRow[]>;
}

export type RecordValues = Record<string, ProcessValues>;

export interface RecordSummary {
  id: string;
  code: string;
  name: string;
  serviceId: string;
  serviceName: string;
  status: 'draft' | 'complete';
  references: string[];
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  lockedBy: string | null;
}

export interface RecordDetail extends RecordSummary {
  version: number;
  values: RecordValues;
  service: ServiceDef;
  lock: LockInfo | null;
}

export interface LockInfo {
  resource: string;
  userId: string;
  userName: string;
  sessionId: string;
  acquiredAt: string;
  mine: boolean;
}

export interface ProviderRow {
  id: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  isBlacklisted: boolean;
  removedFromShortlist: boolean;
  archivedAt: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export interface CurrencyRow {
  code: string;
  name: string;
}

export interface ArchiveRequestRow {
  id: string;
  fieldId: string;
  fieldLabel: string;
  processName: string;
  serviceName: string;
  serviceId: string;
  requestedBy: string;
  requestedAt: string;
  reason: string | null;
  votes: { userId: string; userName: string; approve: boolean | null }[];
  myVote: boolean | null;
}

// ───────────── helpers ─────────────

export function emptyValue(type: FieldType): FieldValue {
  switch (type) {
    case 'money':
      return { amount: null, currency: null, usdRate: null };
    case 'daterange':
      return { start: null, end: null };
    case 'multiselect':
    case 'providers':
      return [];
    default:
      return null;
  }
}

export function isEmptyValue(type: FieldType, v: FieldValue | undefined): boolean {
  if (v === undefined || v === null || v === '') return true;
  switch (type) {
    case 'money':
      return (v as MoneyValue).amount === null || (v as MoneyValue).amount === undefined;
    case 'daterange': {
      const r = v as DateRangeValue;
      return !r.start && !r.end;
    }
    case 'multiselect':
    case 'providers':
      return !Array.isArray(v) || v.length === 0;
    case 'text':
    case 'longtext':
    case 'reference':
      return typeof v === 'string' && v.trim() === '';
    default:
      return false;
  }
}

/** Turns a label into a key: "EOI Launch / Closing Date" → "eoi_launch_closing_date". */
export function slugKey(label: string): string {
  const s = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(s) ? s : `f_${s || 'field'}`;
}

/** All active top-level and group fields of a process (archived excluded unless asked). */
export function processFields(p: ProcessDef, includeArchived = false): FieldDef[] {
  const out: FieldDef[] = [];
  for (const it of p.items) {
    if (it.kind === 'field') {
      if (includeArchived || !it.field.archivedAt) out.push(it.field);
    } else if (includeArchived || !it.group.archivedAt) {
      for (const f of it.group.fields) if (includeArchived || !f.archivedAt) out.push(f);
    }
  }
  return out;
}
