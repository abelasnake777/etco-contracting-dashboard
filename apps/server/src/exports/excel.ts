import ExcelJS from 'exceljs';
import {
  isVisible,
  type DateRangeValue,
  type FieldDef,
  type FieldValue,
  type MoneyValue,
  type RecordFacts,
  type RecordValues,
  type ServiceDef,
} from '@etco/shared';

/**
 * Excel export (Decision 32): data only, no charts, one sheet per service, plus a sheet
 * listing the filters used. Also used for the readable copy inside backups.
 */

const PURPLE = 'FF4C1D95';
const ADDIS = 'Africa/Addis_Ababa';

export interface ProviderSheetRow {
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  isBlacklisted: boolean;
  removedFromShortlist: boolean;
}

export interface WorkbookInput {
  title: string;
  generatedAt: Date;
  /** Label → value lines shown on the "Filters" sheet. */
  filters: [string, string][];
  services: ServiceDef[];
  records: RecordFacts[];
  values: Map<string, RecordValues>;
  providerName: Map<string, string>;
  providers?: ProviderSheetRow[];
}

/** A column of a service sheet: header text and how to read the cell from a record's values. */
interface Col {
  header: string;
  width: number;
  numFmt?: string;
  get: (values: RecordValues, f: RecordFacts) => ExcelJS.CellValue;
}

const isoDate = (d: string | null | undefined): Date | null =>
  d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : null;
const asMoney = (v: FieldValue): MoneyValue | null =>
  v && typeof v === 'object' && !Array.isArray(v) && 'amount' in v ? (v as MoneyValue) : null;
const asRange = (v: FieldValue): DateRangeValue | null =>
  v && typeof v === 'object' && !Array.isArray(v) && 'start' in v ? (v as DateRangeValue) : null;

function choiceLabel(f: FieldDef, value: string): string {
  return f.options.choices?.find((c) => c.value === value)?.label ?? value;
}

/** Readable text for any value (used inside repeating-group cells). */
function text(f: FieldDef, v: FieldValue, providerName: Map<string, string>): string {
  if (v === null || v === undefined || v === '') return '';
  switch (f.type) {
    case 'money': {
      const m = asMoney(v);
      return m?.amount != null
        ? `${m.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${m.currency ?? ''}`.trim()
        : '';
    }
    case 'daterange': {
      const r = asRange(v);
      return r && (r.start || r.end) ? `${r.start ?? '…'} to ${r.end ?? '…'}` : '';
    }
    case 'select':
      return choiceLabel(f, String(v));
    case 'multiselect':
      return (Array.isArray(v) ? v : []).map((x) => choiceLabel(f, x)).join(', ');
    case 'existnot':
      return v === true ? 'Exist' : v === false ? 'Not' : '';
    case 'provider':
      return providerName.get(String(v)) ?? String(v);
    case 'providers':
      return (Array.isArray(v) ? v : []).map((id) => providerName.get(id) ?? id).join(', ');
    default:
      return String(v);
  }
}

function columnsFor(svc: ServiceDef, providerName: Map<string, string>): Col[] {
  const cols: Col[] = [
    { header: 'Record', width: 12, get: (_, f) => f.code },
    { header: 'Name', width: 30, get: (_, f) => f.name },
    {
      header: 'Status',
      width: 11,
      get: (_, f) => (f.status === 'complete' ? 'Complete' : 'Incomplete'),
    },
    {
      header: 'Created',
      width: 18,
      numFmt: 'dd mmm yyyy hh:mm',
      get: (_, f) => addis(f.createdAt),
    },
    { header: 'Created by', width: 16, get: (_, f) => f.createdBy ?? '' },
    {
      header: 'Last edited',
      width: 18,
      numFmt: 'dd mmm yyyy hh:mm',
      get: (_, f) => addis(f.updatedAt),
    },
  ];
  for (const p of svc.processes) {
    if (p.archivedAt) continue;
    const top = (vals: RecordValues) => vals[p.key] ?? { fields: {}, groups: {} };
    for (const it of p.items) {
      if (it.kind === 'field') {
        const fd = it.field;
        if (fd.archivedAt) continue;
        const h = `${p.name} › ${fd.label}`;
        const val = (vals: RecordValues): FieldValue => {
          const pv = top(vals);
          return isVisible(fd.visibility, pv.fields) ? (pv.fields[fd.key] ?? null) : null;
        };
        if (fd.type === 'money') {
          cols.push({
            header: `${h} (amount)`,
            width: 16,
            numFmt: '#,##0.00',
            get: (v) => asMoney(val(v))?.amount ?? null,
          });
          cols.push({
            header: `${h} (currency)`,
            width: 10,
            get: (v) => asMoney(val(v))?.currency ?? null,
          });
        } else if (fd.type === 'daterange') {
          cols.push({
            header: `${h} (start)`,
            width: 13,
            numFmt: 'dd mmm yyyy',
            get: (v) => isoDate(asRange(val(v))?.start),
          });
          cols.push({
            header: `${h} (end)`,
            width: 13,
            numFmt: 'dd mmm yyyy',
            get: (v) => isoDate(asRange(val(v))?.end),
          });
        } else if (fd.type === 'date') {
          cols.push({
            header: h,
            width: 13,
            numFmt: 'dd mmm yyyy',
            get: (v) => isoDate(val(v) as string),
          });
        } else if (fd.type === 'number' || fd.type === 'calc') {
          cols.push({
            header: h,
            width: 12,
            get: (v) => (typeof val(v) === 'number' ? (val(v) as number) : null),
          });
        } else {
          cols.push({
            header: h,
            width: fd.type === 'longtext' ? 40 : 20,
            get: (v) => text(fd, val(v), providerName) || null,
          });
        }
      } else {
        const g = it.group;
        if (g.archivedAt) continue;
        const fields = g.fields.filter((x) => !x.archivedAt);
        cols.push({
          header: `${p.name} › ${g.label}`,
          width: 45,
          get: (vals) => {
            const pv = top(vals);
            if (!isVisible(g.visibility, pv.fields)) return null;
            const rows = pv.groups[g.key] ?? [];
            const lines = rows.map((r, i) => {
              const parts = fields
                .filter((x) => isVisible(x.visibility, r.values))
                .map((x) => [x.label, text(x, r.values[x.key] ?? null, providerName)] as const)
                .filter(([, t]) => t)
                .map(([l, t]) => `${l}: ${t}`);
              return `${i + 1}. ${parts.join('; ')}`;
            });
            return lines.length ? lines.join('\n') : null;
          },
        });
      }
    }
  }
  return cols;
}

/** Excel has no time zones: write Addis Ababa wall-clock time as a "UTC" date. */
function addis(iso: string): Date {
  const d = new Date(iso);
  const s = d.toLocaleString('sv-SE', { timeZone: ADDIS }); // "2025-10-02 14:05:00"
  return new Date(`${s.replace(' ', 'T')}Z`);
}

/** Excel sheet names: ≤ 31 chars, no []:*?/\ and unique. */
function sheetName(raw: string, used: Set<string>): string {
  let base =
    raw
      .replace(/[[\]:*?/\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 31) || 'Sheet';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

function styleHeader(ws: ExcelJS.Worksheet) {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PURPLE } };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.height = 32;
  ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 2 }];
}

export async function buildRecordsWorkbook(input: WorkbookInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ETCO Contracting Dashboard';
  wb.created = input.generatedAt;
  const used = new Set<string>();

  // Filters / cover sheet
  const cover = wb.addWorksheet(sheetName('Filters', used));
  cover.columns = [{ width: 28 }, { width: 80 }];
  cover.addRow([input.title]).font = { bold: true, size: 14, color: { argb: PURPLE } };
  cover.addRow(['Generated', addis(input.generatedAt.toISOString())]).getCell(2).numFmt =
    'dd mmm yyyy hh:mm';
  cover.addRow(['Records', input.records.length]);
  cover.addRow([]);
  cover.addRow(['Filters used']).font = { bold: true };
  if (!input.filters.length) cover.addRow(['(none)', 'All records']);
  for (const [k, v] of input.filters) cover.addRow([k, v]);
  cover.getColumn(2).alignment = { wrapText: true, vertical: 'top' };

  const byService = new Map<string, RecordFacts[]>();
  for (const r of input.records)
    byService.set(r.serviceId, [...(byService.get(r.serviceId) ?? []), r]);

  for (const svc of input.services) {
    const recs = byService.get(svc.id);
    if (!recs?.length) continue;
    const ws = wb.addWorksheet(sheetName(svc.name, used));
    const cols = columnsFor(svc, input.providerName);
    ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
    for (const f of recs) {
      const vals = input.values.get(f.id) ?? {};
      const row = ws.addRow(cols.map((c) => c.get(vals, f)));
      row.alignment = { vertical: 'top', wrapText: true };
    }
    cols.forEach((c, i) => {
      if (c.numFmt) ws.getColumn(i + 1).numFmt = c.numFmt;
    });
    styleHeader(ws);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  }

  if (input.providers) {
    const ws = wb.addWorksheet(sheetName('Providers', used));
    ws.columns = [
      { header: 'Name', width: 34 },
      { header: 'Contact person', width: 22 },
      { header: 'Phone', width: 16 },
      { header: 'Email', width: 26 },
      { header: 'Blacklisted', width: 12 },
      { header: 'Removed from shortlist', width: 14 },
    ];
    for (const p of input.providers)
      ws.addRow([
        p.name,
        p.contactPerson,
        p.phone,
        p.email,
        p.isBlacklisted ? 'Yes' : 'No',
        p.removedFromShortlist ? 'Yes' : 'No',
      ]);
    styleHeader(ws);
  }
  if (wb.worksheets.length === 1) cover.addRow(['', 'No records match these filters.']);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
