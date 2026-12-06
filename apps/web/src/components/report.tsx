import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DATASETS,
  PROVIDER_ROLE_LABELS,
  formatBothCalendars,
  type ChartKind,
  type DatasetKey,
  type MoneyValue,
  type NamedPeriod,
  type ProviderRole,
  type ReportDefinition,
  type ReportFilters,
  type ReportResult,
  type ReportSection,
} from '@etco/shared';
import { api } from '../api';
import { errMsg, useCurrencies, useProviders, useServices } from '../data';
import { Bars, Columns, DataTable, Donut, Lines, Stat, fmt } from './charts';
import { Button } from './ui';

export const moneyText = (list: MoneyValue[]) =>
  list.length ? list.map((m) => `${fmt(m.amount ?? 0)} ${m.currency ?? ''}`).join(' + ') : '—';

export function useMembers() {
  return useQuery({
    queryKey: ['members'],
    queryFn: () =>
      api<{ members: { id: string; fullName: string; deleted: boolean }[] }>('/api/members', {
        background: true,
      }).then((r) => r.members),
    staleTime: 60_000,
  });
}
export function usePeriods() {
  return useQuery({
    queryKey: ['periods'],
    queryFn: () =>
      api<{ periods: NamedPeriod[] }>('/api/periods', { background: true }).then((r) => r.periods),
    staleTime: 30_000,
  });
}

// ───────────── sections ─────────────

export function SummaryTiles({ r }: { r: ReportResult }) {
  const s = r.summary;
  return (
    <div className="grid grid-cols-4 gap-3">
      <Stat
        label="Total contract value"
        value={<span className="text-xl">{moneyText(s.totalValue)}</span>}
        sub={
          s.totalValueUsd != null && s.totalValue.length > 1
            ? `≈ ${fmt(s.totalValueUsd)} USD`
            : undefined
        }
      />
      <Stat
        label="Agreements"
        value={s.agreements}
        sub={`${s.records} records · ${s.incomplete} incomplete`}
      />
      <Stat label="Shortlisted providers" value={s.shortlisted} sub="unique companies" />
      <Stat
        label="EOIs · RFQs"
        value={`${s.eois} · ${s.rfqs}`}
        sub={`${s.addenda} addenda · ${s.extensions} extensions`}
      />
      <Stat label="Contractual actions" value={s.measures} />
      <Stat
        label="Avg EOI launch → closing"
        value={s.avgEoiDays != null ? `${s.avgEoiDays} d` : '—'}
      />
      <Stat
        label="Avg RFQ launch → closing"
        value={s.avgRfqDays != null ? `${s.avgRfqDays} d` : '—'}
      />
      <Stat
        label="Avg launch → award"
        value={s.avgAwardDays != null ? `${s.avgAwardDays} d` : '—'}
      />
    </div>
  );
}

export function ChartBlock({
  r,
  dataset,
  chart,
  serviceOrder,
}: {
  r: ReportResult;
  dataset: DatasetKey;
  chart: ChartKind;
  serviceOrder: string[];
}) {
  const [cur, setCur] = useState(0);
  if (dataset === 'valueByService') {
    const v = r.valueByService[Math.min(cur, r.valueByService.length - 1)];
    return (
      <div>
        {r.valueByService.length > 1 && (
          <div className="mb-2 flex gap-1">
            {r.valueByService.map((c, i) => (
              <button
                key={c.currency}
                onClick={() => setCur(i)}
                className={`rounded-md px-2 py-0.5 text-xs ${i === cur ? 'bg-primary text-primary-contrast' : 'bg-surface-2'}`}
              >
                {c.currency}
              </button>
            ))}
            <span className="ml-2 self-center text-xs text-muted">
              Currencies are never added together.
            </span>
          </div>
        )}
        {!v ? (
          <Bars points={[]} order={[]} />
        ) : chart === 'table' ? (
          <DataTable
            head={['Service', v.currency, '%']}
            rows={v.points.map((p) => [
              p.label,
              p.value,
              `${((p.value / v.points.reduce((a, x) => a + x.value, 0)) * 100).toFixed(1)}%`,
            ])}
          />
        ) : chart === 'bar' ? (
          <Bars points={v.points} order={serviceOrder} unit={v.currency} />
        ) : (
          <Donut points={v.points} order={serviceOrder} unit={v.currency} />
        )}
      </div>
    );
  }
  if (dataset === 'launchesByMonth') {
    const labels = r.launchesByMonth.map((m) => m.month);
    if (chart === 'table')
      return (
        <DataTable
          head={['Month', 'EOIs', 'RFQs']}
          rows={r.launchesByMonth.map((m) => [m.month, m.eoi, m.rfq])}
        />
      );
    if (chart === 'bar')
      return (
        <Columns
          points={r.launchesByMonth.map((m) => ({
            key: m.month,
            label: m.month,
            value: m.eoi + m.rfq,
          }))}
          unit="launches"
        />
      );
    return (
      <Lines
        labels={labels}
        series={[
          { key: 'eoi', label: 'EOIs', values: r.launchesByMonth.map((m) => m.eoi) },
          { key: 'rfq', label: 'RFQs', values: r.launchesByMonth.map((m) => m.rfq) },
        ]}
      />
    );
  }
  const points =
    dataset === 'recordsByService'
      ? r.recordsByService
      : dataset === 'measuresByType'
        ? r.measuresByType
        : r.awardDaysHistogram;
  const order = dataset === 'recordsByService' ? serviceOrder : points.map((p) => p.key);
  if (chart === 'table')
    return (
      <DataTable
        head={[DATASETS[dataset].label, 'Count']}
        rows={points.map((p) => [p.label, p.value])}
      />
    );
  if (chart === 'donut') return <Donut points={points} order={order} />;
  if (chart === 'histogram' || dataset === 'awardDaysHistogram')
    return <Columns points={points} unit="records" />;
  return <Bars points={points} order={order} single={dataset !== 'recordsByService'} />;
}

export function Highlights({ r }: { r: ReportResult }) {
  if (!r.perService.length)
    return <div className="text-sm text-muted">No records for these filters.</div>;
  return (
    <div className="grid grid-cols-2 gap-4">
      {r.perService.map((s) => (
        <div key={s.serviceId} className="rounded-xl border border-line p-4">
          <h4 className="mb-1 font-semibold text-primary-strong">{s.serviceName}</h4>
          <ul className="list-disc space-y-0.5 pl-5 text-sm">
            {s.eois > 0 && (
              <li>
                {s.eois} EOI{s.eois > 1 ? 's' : ''} launched; {s.shortlisted} service provider
                {s.shortlisted === 1 ? '' : 's'} shortlisted.
              </li>
            )}
            {s.rfqs > 0 && (
              <li>
                {s.rfqs} RFQ{s.rfqs > 1 ? 's' : ''}
                {s.addenda ? ` and ${s.addenda} addendum RFQ${s.addenda > 1 ? 's' : ''}` : ''}.
              </li>
            )}
            {s.agreements > 0 && (
              <li>
                {s.agreements} agreement{s.agreements > 1 ? 's' : ''} worth {moneyText(s.value)}.
              </li>
            )}
            {s.extensions > 0 && (
              <li>
                {s.extensions} contract extension{s.extensions > 1 ? 's' : ''}.
              </li>
            )}
            {s.measures > 0 && (
              <li>
                {s.measures} contractual measure{s.measures > 1 ? 's' : ''}.
              </li>
            )}
            {!s.eois && !s.rfqs && !s.agreements && (
              <li className="text-muted">{s.records} record(s), no figures yet.</li>
            )}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function RecordsTable({ r }: { r: ReportResult }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-line text-left uppercase tracking-wide text-muted">
            {[
              'Record',
              'Service',
              'EOI ref',
              'RFQ ref',
              'RFQ launch',
              'Award date',
              'Contract value',
              'Awarded',
              'Status',
            ].map((h) => (
              <th key={h} className="py-1.5 pr-3">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {r.records.map((f) => (
            <tr key={f.id} className="border-b border-line/60 align-top">
              <td className="py-1.5 pr-3">
                <Link to={`/records/${f.id}`} className="font-mono text-primary hover:underline">
                  {f.code}
                </Link>
                <div className="text-muted">{f.name}</div>
              </td>
              <td className="py-1.5 pr-3">
                {f.serviceName}
                {f.subTypeLabel && <div className="text-muted">{f.subTypeLabel}</div>}
              </td>
              <td className="py-1.5 pr-3">{f.eoiRef ?? '—'}</td>
              <td className="py-1.5 pr-3">{f.rfqRef ?? '—'}</td>
              <td className="py-1.5 pr-3">
                {f.rfqStart ? formatBothCalendars(f.rfqStart, 'en') : '—'}
              </td>
              <td className="py-1.5 pr-3">
                {f.awardDate ? formatBothCalendars(f.awardDate, 'en') : '—'}
              </td>
              <td className="py-1.5 pr-3 tabular-nums">{moneyText(f.contractValue)}</td>
              <td className="py-1.5 pr-3">
                {f.providers
                  .filter((p) => p.role === 'awarded')
                  .map((p) => p.name)
                  .join(', ') || '—'}
              </td>
              <td className="py-1.5 pr-3">{f.status === 'complete' ? 'Complete' : 'Incomplete'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!r.records.length && (
        <div className="py-4 text-center text-sm text-muted">No records for these filters.</div>
      )}
    </div>
  );
}

export function MembersTable({ r }: { r: ReportResult }) {
  return (
    <DataTable
      head={['Member', 'Records created', 'Saves', 'All actions']}
      rows={r.memberActivity.map((m) => [m.userName, m.created, m.edited, m.actions])}
    />
  );
}

/** Whitelist sanitiser for narrative HTML (the server sanitises again on save). */
export function cleanHtml(html: string): string {
  const allowed = new Set([
    'B',
    'STRONG',
    'I',
    'EM',
    'U',
    'UL',
    'OL',
    'LI',
    'P',
    'BR',
    'DIV',
    'H3',
    'H4',
  ]);
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      if (!allowed.has(child.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED'].includes(child.tagName))
          child.remove();
        else child.replaceWith(...child.childNodes);
        continue;
      }
      for (const a of [...child.attributes]) child.removeAttribute(a.name);
      walk(child);
    }
  };
  const root = doc.body.firstElementChild!;
  walk(root);
  return root.innerHTML;
}

export function Narrative({ html }: { html: string }) {
  return (
    <div
      className="narrative text-sm leading-relaxed"
      dangerouslySetInnerHTML={{ __html: cleanHtml(html) }}
    />
  );
}

export function NarrativeEditor({
  html,
  onChange,
}: {
  html: string;
  onChange: (h: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.innerHTML !== html) ref.current.innerHTML = cleanHtml(html);
    // only when switching sections
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const cmd = (c: string) => {
    document.execCommand(c);
    ref.current?.focus();
    onChange(ref.current?.innerHTML ?? '');
  };
  return (
    <div className="rounded-lg border border-line">
      <div className="flex gap-1 border-b border-line bg-surface px-2 py-1">
        {[
          ['bold', 'B', 'font-bold'],
          ['italic', 'I', 'italic'],
          ['underline', 'U', 'underline'],
          ['insertUnorderedList', '• List', ''],
          ['insertOrderedList', '1. List', ''],
        ].map(([c, l, cls]) => (
          <button
            key={c}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => cmd(c!)}
            className={`rounded px-2 py-0.5 text-sm hover:bg-surface-2 ${cls}`}
          >
            {l}
          </button>
        ))}
      </div>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        className="narrative min-h-24 px-3 py-2 text-sm outline-none"
        onInput={() => onChange(ref.current?.innerHTML ?? '')}
      />
    </div>
  );
}

export function SectionView({
  s,
  r,
  serviceOrder,
}: {
  s: ReportSection;
  r: ReportResult;
  serviceOrder: string[];
}) {
  const title = s.title ?? (s.type === 'chart' ? DATASETS[s.dataset].label : '');
  return (
    <section className="break-inside-avoid">
      {title && <h3 className="mb-3 text-lg font-semibold text-primary-strong">{title}</h3>}
      {s.type === 'summary' && <SummaryTiles r={r} />}
      {s.type === 'chart' && (
        <ChartBlock r={r} dataset={s.dataset} chart={s.chart} serviceOrder={serviceOrder} />
      )}
      {s.type === 'highlights' && <Highlights r={r} />}
      {s.type === 'records' && <RecordsTable r={r} />}
      {s.type === 'members' && <MembersTable r={r} />}
      {s.type === 'narrative' && <Narrative html={s.html} />}
    </section>
  );
}

export function ReportView({
  def,
  r,
  serviceOrder,
}: {
  def: ReportDefinition;
  r: ReportResult;
  serviceOrder: string[];
}) {
  return (
    <div className="space-y-8">
      <div className="flex items-center gap-4 border-b border-line pb-4">
        <img src="/wfp-logo.png" alt="WFP" className="h-14 w-14" />
        <div>
          <h2 className="text-2xl font-bold text-primary-strong">{def.title}</h2>
          <div className="text-sm text-muted">
            {def.subtitle && <>{def.subtitle} · </>}
            {r.periodLabel ?? 'All dates'} · generated{' '}
            {new Date(r.generatedAt).toLocaleString('en-GB', { timeZone: 'Africa/Addis_Ababa' })}
          </div>
        </div>
      </div>
      {def.sections.map((s) => (
        <SectionView key={s.id} s={s} r={r} serviceOrder={serviceOrder} />
      ))}
    </div>
  );
}

// ───────────── filters (SPEC §10.2) ─────────────

const sel = 'rounded-lg border border-line bg-bg px-2 py-1.5 text-sm';
const numIn = (v: number | null | undefined) => (v == null ? '' : String(v));
const toNum = (s: string) => {
  const n = Number(s.replace(/[^\d.]/g, ''));
  return s.trim() === '' || !Number.isFinite(n) ? null : n;
};

function MultiPick({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} className={`${sel} min-w-36 text-left`}>
        {label}: {value.length ? `${value.length} chosen` : 'all'} ▾
      </button>
      {open && (
        <div
          className="absolute z-20 mt-1 max-h-64 w-64 overflow-auto rounded-lg border border-line bg-bg p-2 shadow-lg"
          onMouseLeave={() => setOpen(false)}
        >
          {options.map((o) => (
            <label
              key={o.id}
              className="flex items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-surface-2"
            >
              <input
                type="checkbox"
                checked={value.includes(o.id)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id))
                }
              />
              {o.label}
            </label>
          ))}
          {value.length > 0 && (
            <button
              type="button"
              className="mt-1 text-xs text-primary"
              onClick={() => onChange([])}
            >
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Period chooser: named period or free range (Decision 31). Used by the dashboard too. */
export function PeriodPicker({
  f,
  onChange,
}: {
  f: ReportFilters;
  onChange: (f: ReportFilters) => void;
}) {
  const { data: periods = [] } = usePeriods();
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setErr(null);
    try {
      const r = await api<{ id: string }>('/api/periods', {
        method: 'POST',
        body: { name, start: f.from, end: f.to },
      });
      await qc.invalidateQueries({ queryKey: ['periods'] });
      onChange({ ...f, periodId: r.id, from: undefined, to: undefined });
      setSaving(false);
      setName('');
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className={sel}
        value={f.periodId ?? (f.from !== undefined || f.to !== undefined ? 'custom' : '')}
        onChange={(e) => {
          const v = e.target.value;
          if (v === '') onChange({ ...f, periodId: null, from: undefined, to: undefined });
          else if (v === 'custom')
            onChange({ ...f, periodId: null, from: f.from ?? null, to: f.to ?? null });
          else onChange({ ...f, periodId: v, from: undefined, to: undefined });
        }}
      >
        <option value="">All dates</option>
        {periods.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value="custom">Custom range…</option>
      </select>
      {!f.periodId && (f.from !== undefined || f.to !== undefined) && (
        <>
          <input
            type="date"
            className={sel}
            value={f.from ?? ''}
            onChange={(e) => onChange({ ...f, from: e.target.value || null })}
          />
          <span className="text-muted">to</span>
          <input
            type="date"
            className={sel}
            value={f.to ?? ''}
            onChange={(e) => onChange({ ...f, to: e.target.value || null })}
          />
          {f.from && f.to && !saving && (
            <button
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => setSaving(true)}
            >
              Save as named period
            </button>
          )}
          {saving && (
            <span className="flex items-center gap-1">
              <input
                className={`${sel} w-44`}
                placeholder="e.g. Q Sep–Dec 2025"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Button
                type="button"
                className="py-1"
                disabled={!name.trim()}
                onClick={() => void save()}
              >
                Save
              </Button>
            </span>
          )}
        </>
      )}
      {err && <span className="text-xs text-danger">{err}</span>}
    </div>
  );
}

export function FilterPanel({
  f,
  onChange,
}: {
  f: ReportFilters;
  onChange: (f: ReportFilters) => void;
}) {
  const { data: services = [] } = useServices();
  const { data: providers = [] } = useProviders(true);
  const { data: members = [] } = useMembers();
  const { data: currencies = [] } = useCurrencies();
  const set = (p: Partial<ReportFilters>) => onChange({ ...f, ...p });
  const active = Object.entries(f).filter(
    ([, v]) => v != null && !(Array.isArray(v) && !v.length) && v !== '',
  ).length;
  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-28 text-sm font-medium">Period (d)</span>
        <PeriodPicker f={f} onChange={onChange} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-28 text-sm font-medium">Services</span>
        <MultiPick
          label="Service"
          options={services.map((s) => ({ id: s.id, label: s.name }))}
          value={f.serviceIds ?? []}
          onChange={(v) => set({ serviceIds: v })}
        />
        <MultiPick
          label="Transport type"
          options={[
            { id: 'inland', label: 'Inland' },
            { id: 'overland', label: 'Overland' },
            { id: 'river', label: 'River' },
          ]}
          value={f.subTypes ?? []}
          onChange={(v) => set({ subTypes: v })}
        />
        <select
          className={sel}
          value={f.status ?? ''}
          onChange={(e) => set({ status: (e.target.value || null) as ReportFilters['status'] })}
        >
          <option value="">Complete + incomplete</option>
          <option value="complete">Complete only</option>
          <option value="draft">Incomplete only</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-28 text-sm font-medium">Elapsed (a)</span>
        <select
          className={sel}
          value={f.elapsedClose?.stage ?? 'any'}
          onChange={(e) =>
            set({ elapsedClose: { ...f.elapsedClose, stage: e.target.value as 'eoi' } })
          }
        >
          <option value="any">EOI or RFQ</option>
          <option value="eoi">EOI</option>
          <option value="rfq">RFQ</option>
        </select>
        <span className="text-sm text-muted">launch → closing</span>
        <input
          className={`${sel} w-20`}
          placeholder="min"
          inputMode="numeric"
          value={numIn(f.elapsedClose?.min)}
          onChange={(e) =>
            set({
              elapsedClose: {
                stage: f.elapsedClose?.stage ?? 'any',
                max: f.elapsedClose?.max,
                min: toNum(e.target.value),
              },
            })
          }
        />
        <input
          className={`${sel} w-20`}
          placeholder="max"
          inputMode="numeric"
          value={numIn(f.elapsedClose?.max)}
          onChange={(e) =>
            set({
              elapsedClose: {
                stage: f.elapsedClose?.stage ?? 'any',
                min: f.elapsedClose?.min,
                max: toNum(e.target.value),
              },
            })
          }
        />
        <span className="text-sm text-muted">days</span>
        <span className="ml-4 text-sm font-medium">Elapsed (b)</span>
        <span className="text-sm text-muted">launch → award</span>
        <input
          className={`${sel} w-20`}
          placeholder="min"
          inputMode="numeric"
          value={numIn(f.elapsedAward?.min)}
          onChange={(e) => set({ elapsedAward: { ...f.elapsedAward, min: toNum(e.target.value) } })}
        />
        <input
          className={`${sel} w-20`}
          placeholder="max"
          inputMode="numeric"
          value={numIn(f.elapsedAward?.max)}
          onChange={(e) => set({ elapsedAward: { ...f.elapsedAward, max: toNum(e.target.value) } })}
        />
        <span className="text-sm text-muted">days</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-28 text-sm font-medium">Record time</span>
        <select
          className={sel}
          value={f.recordTime?.kind ?? 'created'}
          onChange={(e) =>
            set({ recordTime: { ...f.recordTime, kind: e.target.value as 'created' } })
          }
        >
          <option value="created">Created</option>
          <option value="updated">Last edited</option>
        </select>
        <input
          type="date"
          className={sel}
          value={f.recordTime?.from ?? ''}
          onChange={(e) =>
            set({
              recordTime: {
                kind: f.recordTime?.kind ?? 'created',
                to: f.recordTime?.to,
                from: e.target.value || null,
              },
            })
          }
        />
        <span className="text-muted">to</span>
        <input
          type="date"
          className={sel}
          value={f.recordTime?.to ?? ''}
          onChange={(e) =>
            set({
              recordTime: {
                kind: f.recordTime?.kind ?? 'created',
                from: f.recordTime?.from,
                to: e.target.value || null,
              },
            })
          }
        />
        <span className="ml-4 text-sm font-medium">Members</span>
        <MultiPick
          label="Created/edited by"
          options={members.map((m) => ({
            id: m.id,
            label: m.fullName + (m.deleted ? ' (deleted)' : ''),
          }))}
          value={f.memberIds ?? []}
          onChange={(v) => set({ memberIds: v })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-28 text-sm font-medium">Contract value</span>
        <select
          className={sel}
          value={f.contractValue?.currency ?? 'USD'}
          onChange={(e) => set({ contractValue: { ...f.contractValue, currency: e.target.value } })}
        >
          {currencies.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code}
            </option>
          ))}
        </select>
        <input
          className={`${sel} w-28`}
          placeholder="min"
          inputMode="decimal"
          value={numIn(f.contractValue?.min)}
          onChange={(e) =>
            set({
              contractValue: {
                currency: f.contractValue?.currency ?? 'USD',
                max: f.contractValue?.max,
                min: toNum(e.target.value),
              },
            })
          }
        />
        <input
          className={`${sel} w-28`}
          placeholder="max"
          inputMode="decimal"
          value={numIn(f.contractValue?.max)}
          onChange={(e) =>
            set({
              contractValue: {
                currency: f.contractValue?.currency ?? 'USD',
                min: f.contractValue?.min,
                max: toNum(e.target.value),
              },
            })
          }
        />
        <span className="ml-4 text-sm font-medium">Reference</span>
        <input
          className={`${sel} w-48`}
          placeholder="exact or partial"
          value={f.reference ?? ''}
          onChange={(e) => set({ reference: e.target.value || null })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-28 text-sm font-medium">Providers</span>
        <MultiPick
          label="Provider"
          options={providers.map((p) => ({ id: p.id, label: p.name }))}
          value={f.providerIds ?? []}
          onChange={(v) => set({ providerIds: v })}
        />
        <select
          className={sel}
          value={f.providerRole ?? 'any'}
          onChange={(e) => set({ providerRole: e.target.value as ProviderRole })}
        >
          <option value="any">in any role</option>
          {Object.entries(PROVIDER_ROLE_LABELS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        {active > 0 && (
          <button
            type="button"
            className="ml-auto text-sm text-primary hover:underline"
            onClick={() => onChange({})}
          >
            Clear all filters
          </button>
        )}
      </div>
    </div>
  );
}
