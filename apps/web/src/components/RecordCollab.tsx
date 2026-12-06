import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FLAG_LABELS,
  type FieldDef,
  type FlagRow,
  type NoteRow,
  type ServiceDef,
} from '@etco/shared';
import { api } from '../api';
import { errMsg, LIVE_MS, useOnline } from '../data';
import { Alert, Button, fmtDateTime } from './ui';

/** "Viewing: … · Editing: …" line for a record (SPEC §7.1). */
export function RecordPresence({ recordId, myId }: { recordId: string; myId?: string }) {
  const { data: online = [] } = useOnline();
  const here = online.filter((o) => o.userId !== myId && o.location === `/records/${recordId}`);
  if (!here.length) return null;
  return (
    <div className="text-xs text-muted">
      <b>Viewing:</b> {here.map((o) => o.userName).join(', ')}
    </div>
  );
}

function allFields(service: ServiceDef): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  for (const p of service.processes) {
    for (const it of p.items) {
      const add = (f: FieldDef, prefix: string) =>
        !f.archivedAt && out.push({ id: f.id, label: `${p.name} › ${prefix}${f.label}` });
      if (it.kind === 'field') add(it.field, '');
      else for (const f of it.group.fields) add(f, `${it.group.label} › `);
    }
  }
  return out;
}

/** Notes (threaded) and flags (resolvable) on a record or one of its fields (SPEC §7.3). */
export function RecordCollab({ recordId, service }: { recordId: string; service: ServiceDef }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['notes', recordId],
    queryFn: () =>
      api<{ notes: NoteRow[]; flags: FlagRow[] }>(`/api/records/${recordId}/notes`, {
        background: true,
      }),
    refetchInterval: LIVE_MS,
  });
  const fields = allFields(service);
  const [body, setBody] = useState('');
  const [fieldId, setFieldId] = useState('');
  const [reply, setReply] = useState<{ to: string; body: string } | null>(null);
  const [flag, setFlag] = useState<{
    label: string;
    custom: string;
    comment: string;
    fieldId: string;
  } | null>(null);
  const [resolve, setResolve] = useState<{ id: string; text: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  async function act(fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['notes', recordId] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      return true;
    } catch (e) {
      setErr(errMsg(e));
      return false;
    }
  }
  const notes = q.data?.notes ?? [];
  const flags = q.data?.flags ?? [];
  const open = flags.filter((f) => !f.resolvedAt);
  const roots = notes.filter((n) => !n.parentId);
  const sel = 'rounded-lg border border-line bg-bg px-2 py-1.5 text-sm';
  const area = 'w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm';

  return (
    <aside className="space-y-5 rounded-2xl border border-line bg-surface p-4">
      {err && <Alert tone="danger">{err}</Alert>}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-semibold text-primary-strong">
            Flags{' '}
            {open.length > 0 && (
              <span className="ml-1 rounded-full bg-warn px-1.5 text-xs text-white">
                {open.length}
              </span>
            )}
          </h3>
          {!flag && (
            <Button
              variant="ghost"
              className="px-2 py-1"
              onClick={() =>
                setFlag({ label: FLAG_LABELS[0], custom: '', comment: '', fieldId: '' })
              }
            >
              + Flag
            </Button>
          )}
        </div>
        {flag && (
          <div className="mb-3 space-y-2 rounded-lg border border-line bg-bg p-3">
            <div className="flex gap-2">
              <select
                className={sel}
                value={flag.label}
                onChange={(e) => setFlag({ ...flag, label: e.target.value })}
              >
                {FLAG_LABELS.map((l) => (
                  <option key={l}>{l}</option>
                ))}
                <option value="__custom">Custom…</option>
              </select>
              {flag.label === '__custom' && (
                <input
                  className={`${sel} flex-1`}
                  placeholder="Flag name"
                  value={flag.custom}
                  onChange={(e) => setFlag({ ...flag, custom: e.target.value })}
                />
              )}
            </div>
            <select
              className={`${sel} w-full`}
              value={flag.fieldId}
              onChange={(e) => setFlag({ ...flag, fieldId: e.target.value })}
            >
              <option value="">Whole record</option>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <textarea
              className={area}
              placeholder="Comment (optional)"
              value={flag.comment}
              onChange={(e) => setFlag({ ...flag, comment: e.target.value })}
            />
            <div className="flex gap-2">
              <Button
                className="py-1"
                disabled={flag.label === '__custom' && !flag.custom.trim()}
                onClick={async () => {
                  if (
                    await act(() =>
                      api(`/api/records/${recordId}/flags`, {
                        method: 'POST',
                        body: {
                          label: flag.label === '__custom' ? flag.custom : flag.label,
                          comment: flag.comment || null,
                          fieldId: flag.fieldId || null,
                        },
                      }),
                    )
                  )
                    setFlag(null);
                }}
              >
                Raise flag
              </Button>
              <Button variant="secondary" className="py-1" onClick={() => setFlag(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        <ul className="space-y-2">
          {flags
            .filter((f) => showResolved || !f.resolvedAt)
            .map((f) => (
              <li
                key={f.id}
                className={`rounded-lg border px-3 py-2 text-sm ${f.resolvedAt ? 'border-line bg-bg opacity-70' : 'border-warn/40 bg-warn/10'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <b>⚑ {f.label}</b>
                    {f.fieldLabel && <span className="text-xs text-muted"> · {f.fieldLabel}</span>}
                    {f.comment && <div>{f.comment}</div>}
                    <div className="text-xs text-muted">
                      {f.raisedBy} · {fmtDateTime(f.raisedAt)}
                    </div>
                    {f.resolvedAt && (
                      <div className="text-xs text-ok">
                        ✓ Resolved by {f.resolvedBy} · {fmtDateTime(f.resolvedAt)}
                        {f.resolution && ` — ${f.resolution}`}
                      </div>
                    )}
                  </div>
                  {!f.resolvedAt && resolve?.id !== f.id && (
                    <Button
                      variant="secondary"
                      className="shrink-0 px-2 py-1"
                      onClick={() => setResolve({ id: f.id, text: '' })}
                    >
                      Resolve
                    </Button>
                  )}
                </div>
                {resolve?.id === f.id && (
                  <div className="mt-2 flex gap-2">
                    <input
                      className={`${sel} flex-1`}
                      placeholder="How was it resolved? (optional)"
                      value={resolve.text}
                      onChange={(e) => setResolve({ ...resolve, text: e.target.value })}
                    />
                    <Button
                      className="py-1"
                      onClick={async () => {
                        if (
                          await act(() =>
                            api(`/api/flags/${f.id}/resolve`, {
                              method: 'POST',
                              body: { resolution: resolve.text || null },
                            }),
                          )
                        )
                          setResolve(null);
                      }}
                    >
                      Done
                    </Button>
                  </div>
                )}
              </li>
            ))}
        </ul>
        {flags.some((f) => f.resolvedAt) && (
          <button
            className="mt-1 text-xs text-primary hover:underline"
            onClick={() => setShowResolved(!showResolved)}
          >
            {showResolved ? 'Hide resolved' : `Show resolved (${flags.length - open.length})`}
          </button>
        )}
      </section>

      <section>
        <h3 className="mb-2 font-semibold text-primary-strong">Notes</h3>
        <ul className="space-y-3">
          {roots.map((n) => (
            <li key={n.id} className="text-sm">
              <NoteItem n={n} />
              <ul className="mt-1 space-y-1.5 border-l-2 border-line pl-3">
                {notes
                  .filter((c) => c.parentId === n.id)
                  .map((c) => (
                    <li key={c.id}>
                      <NoteItem n={c} />
                    </li>
                  ))}
              </ul>
              {reply?.to === n.id ? (
                <div className="mt-1 flex gap-2 pl-3">
                  <input
                    autoFocus
                    className={`${sel} flex-1`}
                    placeholder="Reply…"
                    value={reply.body}
                    onChange={(e) => setReply({ ...reply, body: e.target.value })}
                  />
                  <Button
                    className="py-1"
                    disabled={!reply.body.trim()}
                    onClick={async () => {
                      if (
                        await act(() =>
                          api(`/api/records/${recordId}/notes`, {
                            method: 'POST',
                            body: { body: reply.body, parentId: n.id },
                          }),
                        )
                      )
                        setReply(null);
                    }}
                  >
                    Reply
                  </Button>
                </div>
              ) : (
                <button
                  className="mt-0.5 pl-3 text-xs text-primary hover:underline"
                  onClick={() => setReply({ to: n.id, body: '' })}
                >
                  Reply
                </button>
              )}
            </li>
          ))}
          {!roots.length && <li className="text-sm text-muted">No notes yet.</li>}
        </ul>
        <div className="mt-3 space-y-2">
          <textarea
            className={area}
            placeholder="Add a note…"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="flex gap-2">
            <select
              className={`${sel} min-w-0 flex-1`}
              value={fieldId}
              onChange={(e) => setFieldId(e.target.value)}
            >
              <option value="">About the whole record</option>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <Button
              className="py-1"
              disabled={!body.trim()}
              onClick={async () => {
                if (
                  await act(() =>
                    api(`/api/records/${recordId}/notes`, {
                      method: 'POST',
                      body: { body, fieldId: fieldId || null },
                    }),
                  )
                ) {
                  setBody('');
                  setFieldId('');
                }
              }}
            >
              Add note
            </Button>
          </div>
        </div>
      </section>
    </aside>
  );
}

function NoteItem({ n }: { n: NoteRow }) {
  return (
    <div>
      <div className="text-xs text-muted">
        <b className="text-ink">{n.authorName}</b> · {fmtDateTime(n.createdAt)}
        {n.fieldLabel && (
          <>
            {' '}
            · on <i>{n.fieldLabel}</i>
          </>
        )}
      </div>
      <div className="whitespace-pre-wrap">{n.body}</div>
    </div>
  );
}
