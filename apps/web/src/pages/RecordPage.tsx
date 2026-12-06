import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  computeProcess,
  validateProcess,
  type Issue,
  type RecordDetail,
  type RecordValues,
} from '@etco/shared';
import { api } from '../api';
import { errMsg, LIVE_MS, useEditLock } from '../data';
import { ProcessForm } from '../components/fields';
import { RecordCollab, RecordPresence } from '../components/RecordCollab';
import { useAuth } from '../auth';
import { Alert, Button, Input, fmtDateTime } from '../components/ui';

interface HistoryRow {
  id: string;
  at: string;
  action: string;
  userName: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

const show = (v: unknown) =>
  v === null || v === undefined ? '—' : Array.isArray(v) ? v.join(', ') || '—' : String(v);

export function RecordPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const lock = useEditLock(`record:${id}`);
  const { me } = useAuth();
  const rec = useQuery({
    queryKey: ['record', id],
    queryFn: () =>
      api<{ record: RecordDetail }>(`/api/records/${id}`, { background: true }).then(
        (r) => r.record,
      ),
    refetchInterval: lock.editing ? false : LIVE_MS,
  });
  const [tab, setTab] = useState<string>('');
  const [draft, setDraft] = useState<RecordValues | null>(null);
  const [name, setName] = useState('');
  const [serverIssues, setServerIssues] = useState<{ errors: Issue[]; warnings: Issue[] } | null>(
    null,
  );
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger' | 'warn'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const r = rec.data;
  const processes = useMemo(() => r?.service.processes.filter((p) => !p.archivedAt) ?? [], [r]);
  useEffect(() => {
    if (!tab && processes[0]) setTab(processes[0].key);
  }, [processes, tab]);

  async function startEdit() {
    if (!(await lock.start())) return;
    const fresh = await rec.refetch();
    setDraft(structuredClone(fresh.data!.values));
    setName(fresh.data!.name);
    setMsg(null);
    setServerIssues(null);
  }
  useEffect(() => {
    if (params.get('edit') === '1' && r && !lock.editing && !draft) {
      setParams({}, { replace: true });
      void startEdit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r]);

  async function cancel() {
    setDraft(null);
    setServerIssues(null);
    await lock.stop();
  }

  // Live preview of calculated fields + validation while editing.
  const computed = useMemo(() => {
    if (!draft || !r) return null;
    const out: RecordValues = {};
    for (const p of processes)
      out[p.key] = computeProcess(p, draft[p.key] ?? { fields: {}, groups: {} });
    return out;
  }, [draft, processes, r]);
  const local = useMemo(() => {
    if (!computed) return null;
    const errors: Issue[] = [],
      warnings: Issue[] = [],
      missing: Issue[] = [];
    for (const p of processes) {
      const v = validateProcess(p, computed[p.key]!);
      errors.push(...v.errors);
      warnings.push(...v.warnings);
      missing.push(...v.missingRequired);
    }
    return { errors, warnings, missing };
  }, [computed, processes]);

  async function save() {
    if (!r || !draft) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await api<{
        version: number;
        status: string;
        warnings: Issue[];
        missingRequired: Issue[];
      }>(`/api/records/${id}`, {
        method: 'PUT',
        body: { version: r.version, name, values: draft },
      });
      setServerIssues(null);
      setDraft(null);
      await lock.stop();
      await qc.invalidateQueries({ queryKey: ['record', id] });
      void qc.invalidateQueries({ queryKey: ['records'] });
      void qc.invalidateQueries({ queryKey: ['history', id] });
      setMsg(
        res.status === 'complete'
          ? {
              tone: 'ok',
              text: `Saved. ${res.warnings.length ? `Note: ${res.warnings.map((w) => w.message).join(' ')}` : ''}`,
            }
          : {
              tone: 'warn',
              text: `Saved as Incomplete. Still missing: ${res.missingRequired.map((m) => m.label).join(', ')}.${res.warnings.length ? ` Note: ${res.warnings.map((w) => w.message).join(' ')}` : ''}`,
            },
      );
    } catch (e) {
      const details = (e as { details?: { errors?: Issue[]; warnings?: Issue[] } }).details;
      if (details?.errors)
        setServerIssues({ errors: details.errors, warnings: details.warnings ?? [] });
      setMsg({ tone: 'danger', text: `Not saved: ${errMsg(e)}` });
    } finally {
      setSaving(false);
    }
  }

  const history = useQuery({
    queryKey: ['history', id],
    queryFn: () =>
      api<{ history: HistoryRow[] }>(`/api/records/${id}/history`, { background: true }).then(
        (x) => x.history,
      ),
    enabled: showHistory,
  });

  if (rec.isError) return <Alert tone="danger">{errMsg(rec.error)}</Alert>;
  if (!r) return <div className="text-muted">Loading…</div>;
  const editing = lock.editing && !!draft;
  const values = editing ? computed! : r.values;
  const issues = [...(local?.errors ?? []), ...(serverIssues?.errors ?? [])];
  const current = processes.find((p) => p.key === tab) ?? processes[0];
  const tabErrors = (key: string) => issues.filter((i) => i.path.startsWith(`${key}.`)).length;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="text-sm text-muted">
        <Link to="/records" className="hover:underline">
          Records
        </Link>{' '}
        › {r.serviceName}
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1">
          <div className="font-mono text-xs text-muted">{r.code}</div>
          {editing ? (
            <Input
              className="mt-1 max-w-xl text-lg font-semibold"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          ) : (
            <h1 className="text-2xl font-semibold text-primary-strong">{r.name}</h1>
          )}
          <div className="mt-1 text-xs text-muted">
            Created {fmtDateTime(r.createdAt)} by {r.createdBy ?? '—'} · Last change{' '}
            {fmtDateTime(r.updatedAt)} by {r.updatedBy ?? '—'} ·{' '}
            <span className={r.status === 'complete' ? 'text-ok' : 'text-warn'}>
              {r.status === 'complete' ? 'Complete' : 'Incomplete'}
            </span>
          </div>
          <RecordPresence recordId={id} myId={me?.user.id} />
        </div>
        <div className="flex gap-2">
          {editing ? (
            <>
              <Button variant="secondary" onClick={() => void cancel()} disabled={saving}>
                Cancel
              </Button>
              <Button onClick={() => void save()} disabled={saving || !!local?.errors.length}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setShowHistory(!showHistory)}>
                History
              </Button>
              <Button onClick={() => void startEdit()} disabled={!!lock.other}>
                Edit
              </Button>
            </>
          )}
        </div>
      </div>

      {lock.other && !editing && (
        <Alert tone="info">
          🔒 Locked by {lock.other.userName} since{' '}
          {new Date(lock.other.acquiredAt).toLocaleTimeString('en-GB', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Africa/Addis_Ababa',
          })}
          . They are editing; you can view it, and Edit unlocks when they finish.
        </Alert>
      )}
      {lock.error && <Alert tone="danger">{lock.error}</Alert>}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {editing && local && local.errors.length > 0 && (
        <Alert tone="danger">
          Fix before saving: {local.errors.map((e) => `${e.label}: ${e.message}`).join(' · ')}
        </Alert>
      )}
      {editing && local && local.warnings.length > 0 && (
        <Alert tone="warn">Check: {local.warnings.map((e) => e.message).join(' · ')}</Alert>
      )}

      {showHistory && !editing && (
        <div className="max-h-96 overflow-auto rounded-2xl border border-line bg-surface p-4 text-sm">
          <h2 className="mb-2 font-semibold text-primary-strong">History</h2>
          {history.data?.map((h) => (
            <div key={h.id} className="border-t border-line py-2 first:border-0">
              <div className="text-xs text-muted">
                {fmtDateTime(h.at)} · <b className="text-ink">{h.userName}</b> ·{' '}
                {h.action === 'record.create' ? 'created the record' : 'saved changes'}
              </div>
              {h.after && h.action === 'record.update' && (
                <ul className="mt-1 space-y-0.5">
                  {Object.keys(h.after).map((k) => (
                    <li key={k}>
                      <span className="text-muted">{k}:</span>{' '}
                      <s className="text-danger/80">{show(h.before?.[k])}</s> →{' '}
                      <span className="text-ok">{show(h.after![k])}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_22rem] items-start gap-6">
        <div className="min-w-0 space-y-4">
          <div className="flex gap-1 border-b border-line">
            {processes.map((p) => (
              <button
                key={p.key}
                onClick={() => setTab(p.key)}
                className={`-mb-px rounded-t-lg border px-4 py-2 text-sm ${current?.key === p.key ? 'border-line border-b-bg bg-bg font-semibold text-primary-strong' : 'border-transparent text-muted hover:text-ink'}`}
              >
                {p.name}
                {editing && tabErrors(p.key) > 0 && (
                  <span className="ml-1.5 rounded-full bg-danger px-1.5 text-xs text-white">
                    {tabErrors(p.key)}
                  </span>
                )}
              </button>
            ))}
          </div>
          {current && (
            <ProcessForm
              process={current}
              values={values[current.key] ?? { fields: {}, groups: {} }}
              disabled={!editing}
              issues={editing ? issues : []}
              onChange={(pv) =>
                setDraft((d) => {
                  // An auto-summed value the user didn't touch stays empty in the draft, so it keeps following the rows.
                  const prev = d![current.key] ?? { fields: {}, groups: {} };
                  const fields = { ...pv.fields };
                  for (const it of current.items) {
                    if (it.kind !== 'field' || !it.field.options.autoSum) continue;
                    const k = it.field.key;
                    const wasEmpty =
                      prev.fields[k] == null ||
                      (prev.fields[k] as { amount?: unknown }).amount == null;
                    if (
                      wasEmpty &&
                      JSON.stringify(fields[k]) ===
                        JSON.stringify(computed?.[current.key]?.fields[k])
                    )
                      fields[k] = null;
                  }
                  return { ...d!, [current.key]: { ...pv, fields } };
                })
              }
            />
          )}
        </div>
        <RecordCollab recordId={id} service={r.service} />
      </div>
    </div>
  );
}
