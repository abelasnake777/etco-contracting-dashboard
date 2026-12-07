import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DATASETS,
  DEFAULT_REPORT,
  type DatasetKey,
  type ReportDefinition,
  type ReportFilters,
  type ReportResult,
  type ReportSection,
  type SavedReportRow,
} from '@etco/shared';
import { api } from '../api';
import { errMsg, LIVE_MS, useServices } from '../data';
import { FilterPanel, NarrativeEditor, ReportView } from '../components/report';
import { ExportButtons } from '../components/ExportButtons';
import { Alert, Button, Field, Input, fmtDateTime } from '../components/ui';

/** Strips empty filter values so the server only sees real choices. */
export function cleanFilters(f: ReportFilters): ReportFilters {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (
        ('min' in o || 'max' in o || 'from' in o || 'to' in o) &&
        o.min == null &&
        o.max == null &&
        !o.from &&
        !o.to
      )
        continue;
    }
    out[k] = v;
  }
  return out as ReportFilters;
}

export function useReportRun(filters: ReportFilters) {
  return useQuery({
    queryKey: ['report-run', filters],
    queryFn: () =>
      api<ReportResult>('/api/reports/run', {
        method: 'POST',
        body: cleanFilters(filters),
        background: true,
      }),
    refetchInterval: LIVE_MS * 2,
    placeholderData: (p) => p,
  });
}

export function ReportsPage() {
  const q = useQuery({
    queryKey: ['reports'],
    queryFn: () =>
      api<{ reports: SavedReportRow[] }>('/api/reports', { background: true }).then(
        (r) => r.reports,
      ),
    refetchInterval: LIVE_MS,
  });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  async function create(def: ReportDefinition, name: string) {
    setErr(null);
    try {
      const r = await api<{ id: string }>('/api/reports', {
        method: 'POST',
        body: { name, definition: def },
      });
      await qc.invalidateQueries({ queryKey: ['reports'] });
      navigate(`/reports/${r.id}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-primary-strong">Reports</h1>
          <p className="text-sm text-muted">
            Saved report designs. The numbers are always calculated live; only the layout and
            narrative are saved.
          </p>
        </div>
        <Button
          onClick={() =>
            void create(
              DEFAULT_REPORT,
              `Quarterly Highlights ${new Date().toISOString().slice(0, 10)}`,
            )
          }
        >
          + New report
        </Button>
      </div>
      {err && <Alert tone="danger">{err}</Alert>}
      <div className="overflow-hidden rounded-2xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">Last saved</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {q.data?.map((r) => (
              <tr key={r.id} className="border-t border-line">
                <td className="px-4 py-2">
                  <Link
                    to={`/reports/${r.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {r.name}
                  </Link>
                  <div className="text-xs text-muted">{r.definition.title}</div>
                </td>
                <td className="px-4 py-2 text-xs text-muted">
                  {fmtDateTime(r.updatedAt)} · {r.updatedBy ?? '—'}
                </td>
                <td className="px-4 py-2 text-right">
                  <Link
                    to={`/reports/${r.id}/view`}
                    className="mr-3 text-sm text-primary hover:underline"
                  >
                    View
                  </Link>
                  <button
                    className="text-sm text-primary hover:underline"
                    onClick={() => void create(r.definition, `${r.name} (copy)`)}
                  >
                    Duplicate
                  </button>
                </td>
              </tr>
            ))}
            {q.data?.length === 0 && (
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center text-muted">
                  No saved reports yet. “New report” starts from the Quarterly Highlights layout.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const SECTION_TYPES: { type: ReportSection['type']; label: string }[] = [
  { type: 'summary', label: 'Headline figures' },
  { type: 'chart', label: 'Chart' },
  { type: 'highlights', label: 'Highlights per service' },
  { type: 'narrative', label: 'Narrative text' },
  { type: 'records', label: 'Detailed data table' },
  { type: 'members', label: 'Activity per member' },
];
const newSection = (type: ReportSection['type']): ReportSection => {
  const id = Math.random().toString(36).slice(2, 10);
  if (type === 'chart') return { id, type, dataset: 'valueByService', chart: 'donut' };
  if (type === 'narrative') return { id, type, title: 'Other Updates', html: '' };
  return { id, type } as ReportSection;
};

/** Report designer: filters, sections (charts, narrative…), live preview, save with version check. */
export function ReportEditorPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: services = [] } = useServices();
  const saved = useQuery({
    queryKey: ['report', id],
    queryFn: () =>
      api<{ report: SavedReportRow }>(`/api/reports/${id}`, { background: true }).then(
        (r) => r.report,
      ),
  });
  const [name, setName] = useState('');
  const [def, setDef] = useState<ReportDefinition | null>(null);
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [showFilters, setShowFilters] = useState(true);

  useEffect(() => {
    if (saved.data && !def) {
      setDef(saved.data.definition);
      setName(saved.data.name);
      setVersion(saved.data.version);
    }
  }, [saved.data, def]);
  const run = useReportRun(def?.filters ?? {});

  if (saved.isError) return <Alert tone="danger">{errMsg(saved.error)}</Alert>;
  if (!def) return <div className="text-muted">Loading…</div>;
  const change = (d: ReportDefinition) => {
    setDef(d);
    setDirty(true);
    setMsg(null);
  };
  const setSection = (i: number, s: ReportSection) =>
    change({ ...def, sections: def.sections.map((x, j) => (j === i ? s : x)) });
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= def.sections.length) return;
    const next = [...def.sections];
    [next[i], next[j]] = [next[j]!, next[i]!];
    change({ ...def, sections: next });
  };

  async function save(archive = false) {
    try {
      const r = await api<{ version: number }>(`/api/reports/${id}`, {
        method: 'PUT',
        body: {
          version,
          name,
          definition: { ...def!, filters: cleanFilters(def!.filters) },
          ...(archive ? { archived: true } : {}),
        },
      });
      setVersion(r.version);
      setDirty(false);
      void qc.invalidateQueries({ queryKey: ['reports'] });
      if (archive) navigate('/reports');
      else setMsg({ tone: 'ok', text: 'Saved.' });
    } catch (e) {
      setMsg({ tone: 'danger', text: errMsg(e) });
    }
  }
  const sel = 'rounded-lg border border-line bg-bg px-2 py-1.5 text-sm';

  return (
    <div className="mx-auto max-w-[1500px] space-y-4">
      <div className="text-sm text-muted">
        <Link to="/reports" className="hover:underline">
          Reports
        </Link>{' '}
        › {name}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-72">
          <Field label="Report name">
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setDirty(true);
              }}
            />
          </Field>
        </div>
        <div className="w-80">
          <Field label="Title on the report">
            <Input value={def.title} onChange={(e) => change({ ...def, title: e.target.value })} />
          </Field>
        </div>
        <div className="w-72">
          <Field label="Subtitle">
            <Input
              value={def.subtitle ?? ''}
              onChange={(e) => change({ ...def, subtitle: e.target.value })}
            />
          </Field>
        </div>
        <div className="mb-5 ml-auto flex gap-2">
          <Button variant="secondary" onClick={() => setShowFilters(!showFilters)}>
            {showFilters ? 'Hide filters' : 'Filters'}
          </Button>
          <Link to={`/reports/${id}/view`}>
            <Button variant="secondary">View only</Button>
          </Link>
          <ExportButtons
            def={{ ...def, filters: cleanFilters(def.filters) }}
            result={run.data}
            serviceOrder={services.map((s) => s.id)}
            onMessage={setMsg}
          />
          <Button variant="ghost" onClick={() => void save(true)}>
            Archive
          </Button>
          <Button
            onClick={() => void save()}
            disabled={!dirty || !name.trim() || !def.title.trim()}
          >
            {dirty ? 'Save' : 'Saved'}
          </Button>
        </div>
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {showFilters && (
        <FilterPanel f={def.filters} onChange={(f) => change({ ...def, filters: f })} />
      )}
      {run.isError && <Alert tone="danger">{errMsg(run.error)}</Alert>}

      <div className="grid grid-cols-[22rem_minmax(0,1fr)] items-start gap-6">
        <div className="space-y-2">
          <h2 className="font-semibold text-primary-strong">Sections</h2>
          {def.sections.map((s, i) => (
            <div key={s.id} className="space-y-2 rounded-xl border border-line bg-surface p-3">
              <div className="flex items-center gap-1">
                <span className="flex-1 text-sm font-medium">
                  {SECTION_TYPES.find((t) => t.type === s.type)?.label}
                </span>
                <button
                  className="px-1 text-muted hover:text-primary disabled:opacity-30"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  ▲
                </button>
                <button
                  className="px-1 text-muted hover:text-primary disabled:opacity-30"
                  disabled={i === def.sections.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ▼
                </button>
                <button
                  className="px-1 text-sm text-danger hover:underline"
                  onClick={() =>
                    change({ ...def, sections: def.sections.filter((_, j) => j !== i) })
                  }
                >
                  Remove
                </button>
              </div>
              <Input
                className="py-1"
                placeholder="Heading (optional)"
                value={s.title ?? ''}
                onChange={(e) => setSection(i, { ...s, title: e.target.value })}
              />
              {s.type === 'chart' && (
                <div className="flex gap-2">
                  <select
                    className={`${sel} min-w-0 flex-1`}
                    value={s.dataset}
                    onChange={(e) => {
                      const ds = e.target.value as DatasetKey;
                      setSection(i, { ...s, dataset: ds, chart: DATASETS[ds].kinds[0]! });
                    }}
                  >
                    {Object.entries(DATASETS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className={sel}
                    value={s.chart}
                    onChange={(e) =>
                      setSection(i, { ...s, chart: e.target.value as typeof s.chart })
                    }
                  >
                    {DATASETS[s.dataset].kinds.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {s.type === 'narrative' && (
                <NarrativeEditor
                  key={s.id}
                  html={s.html}
                  onChange={(html) => setSection(i, { ...s, html })}
                />
              )}
            </div>
          ))}
          <select
            className={`${sel} w-full`}
            value=""
            onChange={(e) =>
              e.target.value &&
              change({
                ...def,
                sections: [...def.sections, newSection(e.target.value as ReportSection['type'])],
              })
            }
          >
            <option value="">+ Add section…</option>
            {SECTION_TYPES.map((t) => (
              <option key={t.type} value={t.type}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <div className="rounded-2xl border border-line bg-bg p-6">
          {run.data ? (
            <ReportView def={def} r={run.data} serviceOrder={services.map((s) => s.id)} />
          ) : (
            <div className="text-muted">Calculating…</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** View-only presentation mode: just the visuals, full screen. */
export function ReportViewPage() {
  const { id = '' } = useParams();
  const { data: services = [] } = useServices();
  const saved = useQuery({
    queryKey: ['report', id],
    queryFn: () =>
      api<{ report: SavedReportRow }>(`/api/reports/${id}`, { background: true }).then(
        (r) => r.report,
      ),
    refetchInterval: LIVE_MS,
  });
  const run = useReportRun(saved.data?.definition.filters ?? {});
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  if (saved.isError)
    return (
      <div className="p-8">
        <Alert tone="danger">{errMsg(saved.error)}</Alert>
      </div>
    );
  return (
    <div className="min-h-full bg-bg">
      <div className="no-print sticky top-0 z-20 flex justify-end gap-2 border-b border-line bg-bg/90 px-4 py-2.5 backdrop-blur">
        {saved.data && (
          <ExportButtons
            def={saved.data.definition}
            result={run.data}
            serviceOrder={services.map((s) => s.id)}
            onMessage={setMsg}
          />
        )}
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
        <Link to={`/reports/${id}`}>
          <Button variant="secondary">Close</Button>
        </Link>
      </div>
      <div className="mx-auto max-w-6xl px-10 py-8">
        {msg && (
          <div className="no-print mb-4">
            <Alert tone={msg.tone}>{msg.text}</Alert>
          </div>
        )}
        {saved.data && run.data ? (
          <ReportView
            def={saved.data.definition}
            r={run.data}
            serviceOrder={services.map((s) => s.id)}
          />
        ) : (
          <div className="text-muted">Loading…</div>
        )}
      </div>
    </div>
  );
}
