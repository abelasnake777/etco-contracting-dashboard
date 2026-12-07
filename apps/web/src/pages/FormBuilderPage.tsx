import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FIELD_TYPES,
  FIELD_TYPE_INFO,
  computeProcess,
  type Choice,
  type FieldDef,
  type FieldType,
  type GroupDef,
  type LockInfo,
  type ProcessDef,
  type ProcessValues,
  type ServiceDef,
  type Visibility,
} from '@etco/shared';
import { api } from '../api';
import { errMsg, LIVE_MS, useEditLock } from '../data';
import { ProcessForm } from '../components/fields';
import { Alert, Button, Card, Field, Input, fmtDateTime } from '../components/ui';

const sel = 'w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm';

interface FieldDraft {
  label: string;
  type: FieldType;
  required: boolean;
  unique: boolean;
  integer: boolean;
  min: string;
  max: string;
  choices: Choice[];
  formula: string;
  unit: string;
  suggestRefs: boolean;
  helpText: string;
  visField: string;
  visValue: string;
}
const newDraft = (): FieldDraft => ({
  label: '',
  type: 'text',
  required: false,
  unique: false,
  integer: false,
  min: '',
  max: '',
  choices: [],
  formula: '',
  unit: '',
  suggestRefs: false,
  helpText: '',
  visField: '',
  visValue: '',
});
function draftOf(f: FieldDef): FieldDraft {
  return {
    label: f.label,
    type: f.type,
    required: !!f.rules.required,
    unique: !!f.rules.unique,
    integer: !!f.rules.integer,
    min: f.rules.min != null ? String(f.rules.min) : '',
    max: f.rules.max != null ? String(f.rules.max) : '',
    choices: f.options.choices ?? [],
    formula: f.options.formula ?? '',
    unit: f.options.unit ?? '',
    suggestRefs: !!f.options.suggestReferences,
    helpText: f.helpText ?? '',
    visField: f.visibility?.field ?? '',
    visValue: f.visibility?.value ?? '',
  };
}

/** The visual form builder (Decision 15): every change becomes a real database change for everyone. */
export function FormBuilderPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const lock = useEditLock(`form:${id}`);
  const svc = useQuery({
    queryKey: ['service', id],
    queryFn: () =>
      api<{ service: ServiceDef; lock: LockInfo | null }>(`/api/services/${id}`, {
        background: true,
      }).then((r) => r.service),
    refetchInterval: LIVE_MS,
  });
  const [tab, setTab] = useState('');
  const [editor, setEditor] = useState<
    | null
    | { mode: 'new'; groupId: string | null }
    | { mode: 'edit'; field: FieldDef; inGroup: boolean }
  >(null);
  const [draft, setDraft] = useState<FieldDraft>(newDraft());
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<Record<string, ProcessValues>>({});
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<null | {
    title: string;
    value: string;
    hint?: string;
    optional?: boolean;
    onOk: (v: string) => void;
  }>(null);
  const prompt = (
    title: string,
    value: string,
    onOk: (v: string) => void,
    opts: { hint?: string; optional?: boolean } = {},
  ) => setAsk({ title, value, onOk, ...opts });

  const s = svc.data;
  const processes = s?.processes ?? [];
  useEffect(() => {
    if (!tab && processes[0]) setTab(processes[0].id);
  }, [processes, tab]);
  const proc = processes.find((p) => p.id === tab) ?? processes[0];
  const canEdit = lock.editing;

  async function run<T>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
    setErr(null);
    setNote(null);
    setBusy(true);
    try {
      const r = await fn();
      await qc.invalidateQueries({ queryKey: ['service', id] });
      void qc.invalidateQueries({ queryKey: ['services'] });
      if (ok) setNote(ok);
      return r;
    } catch (e) {
      setErr(errMsg(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const topChoiceFields = useMemo(
    () =>
      (proc?.items ?? []).flatMap((i) =>
        i.kind === 'field' &&
        !i.field.archivedAt &&
        ['existnot', 'select', 'multiselect'].includes(i.field.type)
          ? [i.field]
          : [],
      ),
    [proc],
  );

  function visibilityFrom(d: FieldDraft): Visibility | null {
    if (!d.visField) return null;
    const target = topChoiceFields.find((f) => f.key === d.visField);
    if (!target) return null;
    return {
      field: d.visField,
      op: target.type === 'multiselect' ? 'includes' : 'eq',
      value: target.type === 'existnot' ? 'true' : d.visValue,
    };
  }
  function payload(d: FieldDraft) {
    const num = (v: string) => (v.trim() === '' ? null : Number(v));
    return {
      label: d.label,
      type: d.type,
      rules: {
        required: d.required,
        unique: d.unique,
        integer: d.integer,
        min: num(d.min),
        max: num(d.max),
      },
      options: {
        ...(editor?.mode === 'edit' ? editor.field.options : {}),
        ...(d.type === 'select' || d.type === 'multiselect'
          ? { choices: d.choices.filter((c) => c.label.trim()) }
          : { choices: undefined }),
        ...(d.type === 'calc' ? { formula: d.formula } : { formula: undefined }),
        ...(d.unit ? { unit: d.unit } : { unit: undefined }),
        suggestReferences: d.type === 'text' && d.suggestRefs ? true : undefined,
      },
      helpText: d.helpText || null,
      ...(editor?.mode === 'edit' && editor.inGroup ? {} : { visibility: visibilityFrom(d) }),
    };
  }
  async function saveField() {
    if (!editor || !proc) return;
    const body = payload(draft);
    const done =
      editor.mode === 'new'
        ? await run(
            () =>
              api(`/api/processes/${proc.id}/fields`, {
                method: 'POST',
                body: { ...body, groupId: editor.groupId },
              }),
            `Added “${draft.label}”.`,
          )
        : await run(
            () => api(`/api/fields/${editor.field.id}`, { method: 'PATCH', body }),
            `Saved “${draft.label}”.`,
          );
    if (done !== undefined) setEditor(null);
  }
  async function archive(f: FieldDef, reason?: string) {
    if (f.hasData && reason === undefined) {
      prompt(
        `Archive “${f.label}”? It already holds data, so every member must approve.`,
        '',
        (v) => void archive(f, v),
        { hint: 'Reason (optional), shown to the others', optional: true },
      );
      return;
    }
    const r = await run(() =>
      api<{ archived: boolean; requestId?: string }>(`/api/fields/${f.id}/archive`, {
        method: 'POST',
        body: { reason: reason || undefined },
      }),
    );
    if (r && !r.archived)
      setNote(
        `Approval request sent for “${f.label}”. It is archived once every member approves (see the banner at the top).`,
      );
  }
  async function move(
    items: { kind: 'field' | 'group'; id: string }[],
    i: number,
    dir: -1 | 1,
    groupId?: string,
  ) {
    const j = i + dir;
    if (j < 0 || j >= items.length || !proc) return;
    const next = [...items];
    [next[i], next[j]] = [next[j]!, next[i]!];
    await run(() =>
      api(`/api/processes/${proc.id}/order`, { method: 'POST', body: { items: next, groupId } }),
    );
  }

  if (svc.isError) return <Alert tone="danger">{errMsg(svc.error)}</Alert>;
  if (!s) return <div className="text-muted">Loading…</div>;
  const order = (proc?.items ?? []).map((i) =>
    i.kind === 'field'
      ? { kind: 'field' as const, id: i.field.id }
      : { kind: 'group' as const, id: i.group.id },
  );
  const previewValues = proc
    ? computeProcess(proc, preview[proc.key] ?? { fields: {}, groups: {} })
    : null;

  const fieldRow = (
    f: FieldDef,
    idx: number,
    list: { kind: 'field' | 'group'; id: string }[],
    groupId?: string,
  ) => (
    <li
      key={f.id}
      className={`flex items-center gap-2 rounded-lg border border-line bg-bg px-3 py-2 text-sm ${f.archivedAt ? 'opacity-50' : ''}`}
    >
      {canEdit && !f.archivedAt && (
        <span className="flex flex-col text-xs leading-none text-muted">
          <button
            disabled={busy || idx === 0}
            onClick={() => void move(list, idx, -1, groupId)}
            className="hover:text-primary disabled:opacity-30"
          >
            ▲
          </button>
          <button
            disabled={busy || idx === list.length - 1}
            onClick={() => void move(list, idx, 1, groupId)}
            className="hover:text-primary disabled:opacity-30"
          >
            ▼
          </button>
        </span>
      )}
      <div className="flex-1">
        <div className="font-medium">
          {f.label}
          {f.rules.required && <span className="text-danger"> *</span>}
        </div>
        <div className="text-xs text-muted">
          {FIELD_TYPE_INFO[f.type].label}
          {f.rules.unique && ' · unique'}
          {f.visibility && ` · shows if ${f.visibility.field} = ${f.visibility.value}`}
          {f.hasData && ' · has data'}
          {f.archivedAt && ' · archived'}
          {f.pendingArchiveRequest && ' · archive vote pending'}
        </div>
      </div>
      {canEdit &&
        (f.archivedAt ? (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(
                () => api(`/api/fields/${f.id}/restore`, { method: 'POST' }),
                `Restored “${f.label}”.`,
              )
            }
          >
            Restore
          </Button>
        ) : (
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditor({ mode: 'edit', field: f, inGroup: !!groupId });
                setDraft(draftOf(f));
              }}
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              disabled={busy || !!f.pendingArchiveRequest}
              onClick={() => void archive(f)}
            >
              Archive
            </Button>
          </>
        ))}
    </li>
  );

  const groupBlock = (g: GroupDef, idx: number) => {
    const gOrder = g.fields.map((f) => ({ kind: 'field' as const, id: f.id }));
    return (
      <li
        key={`g${g.id}`}
        className={`rounded-xl border border-dashed border-primary/40 bg-surface p-3 ${g.archivedAt ? 'opacity-50' : ''}`}
      >
        <div className="mb-2 flex items-center gap-2">
          {canEdit && (
            <span className="flex flex-col text-xs leading-none text-muted">
              <button
                disabled={busy || idx === 0}
                onClick={() => void move(order, idx, -1)}
                className="hover:text-primary disabled:opacity-30"
              >
                ▲
              </button>
              <button
                disabled={busy || idx === order.length - 1}
                onClick={() => void move(order, idx, 1)}
                className="hover:text-primary disabled:opacity-30"
              >
                ▼
              </button>
            </span>
          )}
          <div className="flex-1">
            <div className="font-semibold text-primary-strong">↻ {g.label}</div>
            <div className="text-xs text-muted">
              Repeating group
              {g.visibility ? ` · shows if ${g.visibility.field} = ${g.visibility.value}` : ''}
            </div>
          </div>
          {canEdit && (
            <>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  prompt(
                    'Group name',
                    g.label,
                    (l) =>
                      void run(() =>
                        api(`/api/groups/${g.id}`, { method: 'PATCH', body: { label: l } }),
                      ),
                  );
                }}
              >
                Rename
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    api(`/api/groups/${g.id}`, {
                      method: 'PATCH',
                      body: { archived: !g.archivedAt },
                    }),
                  )
                }
              >
                {g.archivedAt ? 'Restore' : 'Archive'}
              </Button>
            </>
          )}
        </div>
        <ul className="space-y-1.5 pl-4">{g.fields.map((f, i) => fieldRow(f, i, gOrder, g.id))}</ul>
        {canEdit && !g.archivedAt && (
          <Button
            variant="secondary"
            className="mt-2 ml-4"
            disabled={busy}
            onClick={() => {
              setEditor({ mode: 'new', groupId: g.id });
              setDraft(newDraft());
            }}
          >
            + Field in this group
          </Button>
        )}
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="text-sm text-muted">
        <Link to="/services" className="hover:underline">
          Services & Forms
        </Link>{' '}
        › {s.name}
      </div>
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-primary-strong">{s.name}</h1>
          <div className="text-xs text-muted">
            Record codes {s.recordPrefix}-0001… · form version {s.schemaVersion}
          </div>
        </div>
        <div className="flex gap-2">
          {canEdit ? (
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  prompt(
                    'Service name',
                    s.name,
                    (n) =>
                      void run(() =>
                        api(`/api/services/${s.id}`, { method: 'PATCH', body: { name: n } }),
                      ),
                  );
                }}
              >
                Rename service
              </Button>
              <Button
                onClick={() => {
                  setEditor(null);
                  void lock.stop();
                }}
              >
                Done editing
              </Button>
            </>
          ) : (
            <Button disabled={!!lock.other} onClick={() => void lock.start()}>
              Edit form
            </Button>
          )}
        </div>
      </div>
      {lock.other && (
        <Alert tone="info">
          ✎ {lock.other.userName} is changing this form (since {fmtDateTime(lock.other.acquiredAt)}
          ). You can look; editing unlocks when they finish.
        </Alert>
      )}
      {lock.error && <Alert tone="danger">{lock.error}</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}
      {note && <Alert tone="ok">{note}</Alert>}
      {ask && (
        <Card title={ask.title} className="border-primary/50">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!ask.optional && !ask.value.trim()) return;
              const a = ask;
              setAsk(null);
              a.onOk(a.value.trim());
            }}
          >
            <div className="flex-1">
              <Field label={ask.hint ?? 'Name'}>
                <Input
                  autoFocus
                  value={ask.value}
                  onChange={(e) => setAsk({ ...ask, value: e.target.value })}
                />
              </Field>
            </div>
            <Button type="submit" disabled={!ask.optional && !ask.value.trim()}>
              OK
            </Button>
            <Button type="button" variant="secondary" onClick={() => setAsk(null)}>
              Cancel
            </Button>
          </form>
        </Card>
      )}

      <div className="flex items-center gap-1 border-b border-line">
        {processes.map((p) => (
          <button
            key={p.id}
            onClick={() => setTab(p.id)}
            className={`-mb-px rounded-t-lg border px-4 py-2 text-sm ${proc?.id === p.id ? 'border-line border-b-bg bg-bg font-semibold text-primary-strong' : 'border-transparent text-muted hover:text-ink'} ${p.archivedAt ? 'line-through' : ''}`}
          >
            {p.name}
          </button>
        ))}
        {canEdit && (
          <button
            className="ml-2 rounded-lg px-3 py-1.5 text-sm text-primary hover:bg-surface-2"
            disabled={busy}
            onClick={() => {
              prompt(
                'New process name (e.g. "Expressions of Interest (EOI)")',
                '',
                (n) =>
                  void run(
                    () =>
                      api(`/api/services/${s.id}/processes`, { method: 'POST', body: { name: n } }),
                    `Added process “${n}”.`,
                  ),
              );
            }}
          >
            + Process
          </button>
        )}
      </div>

      {proc && (
        <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-6">
          <div className="space-y-3">
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy}
                  onClick={() => {
                    setEditor({ mode: 'new', groupId: null });
                    setDraft(newDraft());
                  }}
                >
                  + Field
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    prompt(
                      'Repeating group name (e.g. "Addendum RFQ")',
                      '',
                      (l) =>
                        void run(
                          () =>
                            api(`/api/processes/${proc.id}/groups`, {
                              method: 'POST',
                              body: { label: l },
                            }),
                          `Added group “${l}”.`,
                        ),
                    );
                  }}
                >
                  + Repeating group
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    prompt(
                      'Process name',
                      proc.name,
                      (n) =>
                        void run(() =>
                          api(`/api/processes/${proc.id}`, { method: 'PATCH', body: { name: n } }),
                        ),
                    );
                  }}
                >
                  Rename process
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      api(`/api/processes/${proc.id}`, {
                        method: 'PATCH',
                        body: { archived: !proc.archivedAt },
                      }),
                    )
                  }
                >
                  {proc.archivedAt ? 'Restore process' : 'Archive process'}
                </Button>
              </div>
            )}
            {editor && (
              <FieldEditor
                draft={draft}
                setDraft={setDraft}
                editor={editor}
                topChoiceFields={topChoiceFields}
                proc={proc}
                busy={busy}
                onSave={() => void saveField()}
                onCancel={() => setEditor(null)}
              />
            )}
            <ul className="space-y-1.5">
              {proc.items.map((it, i) =>
                it.kind === 'field' ? fieldRow(it.field, i, order) : groupBlock(it.group, i),
              )}
            </ul>
            {proc.items.length === 0 && (
              <div className="text-sm text-muted">
                No fields yet. {canEdit ? 'Click “+ Field”.' : 'Click “Edit form” to add some.'}
              </div>
            )}
          </div>
          <div>
            <div className="sticky top-0 rounded-2xl border border-line bg-surface p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-semibold text-primary-strong">Live preview</h2>
                <span className="text-xs text-muted">Try it here; nothing is saved</span>
              </div>
              {previewValues && (
                <ProcessForm
                  process={proc}
                  values={previewValues}
                  showArchived={false}
                  onChange={(v) => setPreview({ ...preview, [proc.key]: v })}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FieldEditor({
  draft: d,
  setDraft,
  editor,
  topChoiceFields,
  proc,
  busy,
  onSave,
  onCancel,
}: {
  draft: FieldDraft;
  setDraft: (d: FieldDraft) => void;
  editor:
    { mode: 'new'; groupId: string | null } | { mode: 'edit'; field: FieldDef; inGroup: boolean };
  topChoiceFields: FieldDef[];
  proc: ProcessDef;
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const set = (p: Partial<FieldDraft>) => setDraft({ ...d, ...p });
  const numeric = ['number', 'calc', 'money'].includes(d.type);
  const typeLocked = editor.mode === 'edit' && !!editor.field.hasData;
  const inGroup = editor.mode === 'new' ? !!editor.groupId : editor.inGroup;
  const target = topChoiceFields.find((f) => f.key === d.visField);
  const numberKeys = proc.items.flatMap((i) =>
    i.kind === 'field' && ['number', 'calc', 'money'].includes(i.field.type) && !i.field.archivedAt
      ? [i.field.key]
      : [],
  );
  return (
    <Card
      title={editor.mode === 'new' ? 'New field' : `Edit “${editor.field.label}”`}
      className="border-primary/50"
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="Label">
          <Input autoFocus value={d.label} onChange={(e) => set({ label: e.target.value })} />
        </Field>
        <Field
          label="Type"
          hint={
            typeLocked
              ? 'Holds data, so the type is fixed. Add a new field instead.'
              : FIELD_TYPE_INFO[d.type].hint
          }
        >
          <select
            className={sel}
            disabled={typeLocked}
            value={d.type}
            onChange={(e) => set({ type: e.target.value as FieldType })}
          >
            {FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {FIELD_TYPE_INFO[t].label}
              </option>
            ))}
          </select>
        </Field>
        <div className="col-span-2 flex flex-wrap gap-5 text-sm">
          {d.type !== 'calc' && (
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={d.required}
                onChange={(e) => set({ required: e.target.checked })}
              />{' '}
              Required
            </label>
          )}
          {['text', 'number', 'date', 'select'].includes(d.type) && (
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={d.unique}
                onChange={(e) => set({ unique: e.target.checked })}
              />{' '}
              <span title="For uniqueness across the whole system, use the “Reference number” type.">
                Unique within this service
              </span>
            </label>
          )}
          {d.type === 'text' && (
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={d.suggestRefs}
                onChange={(e) => set({ suggestRefs: e.target.checked })}
              />{' '}
              Suggest existing reference numbers
            </label>
          )}
          {numeric && d.type !== 'money' && (
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={d.integer}
                onChange={(e) => set({ integer: e.target.checked })}
              />{' '}
              Whole numbers only
            </label>
          )}
        </div>
        {numeric && (
          <>
            <Field label="Minimum (optional)">
              <Input
                inputMode="decimal"
                value={d.min}
                onChange={(e) => set({ min: e.target.value })}
              />
            </Field>
            <Field label="Maximum (optional)">
              <Input
                inputMode="decimal"
                value={d.max}
                onChange={(e) => set({ max: e.target.value })}
              />
            </Field>
          </>
        )}
        {d.type === 'number' && (
          <Field label="Unit (optional)" hint="e.g. MT, m²">
            <Input value={d.unit} onChange={(e) => set({ unit: e.target.value })} />
          </Field>
        )}
        {d.type === 'calc' && (
          <div className="col-span-2">
            <Field
              label="Formula"
              hint={`Use + − × ÷ and field keys in braces. Available: ${numberKeys.map((k) => `{${k}}`).join(' ') || 'add number fields first'}`}
            >
              <Input
                value={d.formula}
                placeholder="{respondents} - {nr} - {dq} - {iq}"
                onChange={(e) => set({ formula: e.target.value })}
              />
            </Field>
          </div>
        )}
        {(d.type === 'select' || d.type === 'multiselect') && (
          <div className="col-span-2">
            <div className="mb-1 text-sm font-medium">Options</div>
            <div className="space-y-1.5">
              {d.choices.map((c, i) => (
                <div key={c.value || `n${i}`} className="flex items-center gap-2">
                  <Input
                    value={c.label}
                    className={c.archived ? 'opacity-50' : ''}
                    onChange={(e) =>
                      set({
                        choices: d.choices.map((x, j) =>
                          j === i ? { ...x, label: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  {c.value ? (
                    <Button
                      variant="ghost"
                      onClick={() =>
                        set({
                          choices: d.choices.map((x, j) =>
                            j === i ? { ...x, archived: !x.archived } : x,
                          ),
                        })
                      }
                    >
                      {c.archived ? 'Show' : 'Hide'}
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      onClick={() => set({ choices: d.choices.filter((_, j) => j !== i) })}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              ))}
              <Button
                variant="secondary"
                onClick={() => set({ choices: [...d.choices, { value: '', label: '' }] })}
              >
                + Option
              </Button>
            </div>
          </div>
        )}
        {!inGroup && (
          <div className="col-span-2 grid grid-cols-2 gap-4">
            <Field
              label="Show only if (optional)"
              hint="Hide this field unless another field has a value, e.g. Exist"
            >
              <select
                className={sel}
                value={d.visField}
                onChange={(e) => set({ visField: e.target.value, visValue: '' })}
              >
                <option value="">Always show</option>
                {topChoiceFields
                  .filter((f) => editor.mode === 'new' || f.id !== editor.field.id)
                  .map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
              </select>
            </Field>
            {target && target.type !== 'existnot' && (
              <Field label="…has the value">
                <select
                  className={sel}
                  value={d.visValue}
                  onChange={(e) => set({ visValue: e.target.value })}
                >
                  <option value="">—</option>
                  {(target.options.choices ?? []).map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {target?.type === 'existnot' && (
              <div className="self-end pb-2 text-sm text-muted">…is “Exist”</div>
            )}
          </div>
        )}
        <div className="col-span-2">
          <Field label="Help text (optional)">
            <Input value={d.helpText} onChange={(e) => set({ helpText: e.target.value })} />
          </Field>
        </div>
      </div>
      <div className="mt-4 flex gap-2">
        <Button disabled={busy || !d.label.trim()} onClick={onSave}>
          {editor.mode === 'new' ? 'Add field' : 'Save field'}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}
