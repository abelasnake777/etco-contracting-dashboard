import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ProviderRow } from '@etco/shared';
import { api } from '../api';
import { errMsg, useProviders } from '../data';
import { Alert, Button, Card, Field, Input, fmtDateTime } from '../components/ui';

type Form = { name: string; contactPerson: string; phone: string; email: string; notes: string };
const blank: Form = { name: '', contactPerson: '', phone: '', email: '', notes: '' };

/** Provider Register (Decision 9): one master list; flags are warnings, never blocks (Decision 10). */
export function ProvidersPage() {
  const [showArchived, setShowArchived] = useState(false);
  const { data = [] } = useProviders(true);
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [err, setErr] = useState<string | null>(null);

  const list = data.filter(
    (p) => (showArchived || !p.archivedAt) && p.name.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const refresh = () => qc.invalidateQueries({ queryKey: ['providers'] });

  function open(p?: ProviderRow) {
    setErr(null);
    setEditing(p ? p.id : 'new');
    setForm(
      p
        ? {
            name: p.name,
            contactPerson: p.contactPerson ?? '',
            phone: p.phone ?? '',
            email: p.email ?? '',
            notes: p.notes ?? '',
          }
        : blank,
    );
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      if (editing === 'new') await api('/api/providers', { method: 'POST', body: form });
      else await api(`/api/providers/${editing}`, { method: 'PATCH', body: form });
      setEditing(null);
      await refresh();
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function patch(id: string, body: Record<string, boolean>) {
    try {
      await api(`/api/providers/${id}`, { method: 'PATCH', body });
      await refresh();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-primary-strong">Provider Register</h1>
        <Button onClick={() => open()}>+ Add provider</Button>
      </div>
      {editing && (
        <Card title={editing === 'new' ? 'New service provider' : 'Edit service provider'}>
          <form onSubmit={submit} className="grid grid-cols-2 gap-4">
            <Field label="Company name *">
              <Input
                autoFocus
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Contact person">
              <Input
                value={form.contactPerson}
                onChange={(e) => setForm({ ...form, contactPerson: e.target.value })}
              />
            </Field>
            <Field label="Phone">
              <Input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </Field>
            <Field label="Email">
              <Input
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Field>
            <div className="col-span-2">
              <Field label="Notes">
                <textarea
                  className="min-h-16 w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </Field>
            </div>
            <div className="col-span-2 flex gap-2">
              <Button type="submit" disabled={!form.name.trim()}>
                Save
              </Button>
              <Button type="button" variant="secondary" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}
      {err && <Alert tone="danger">{err}</Alert>}
      <div className="flex items-center gap-4">
        <Input
          placeholder="Search providers…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="max-w-md"
        />
        <label className="flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />{' '}
          Show archived
        </label>
        <span className="ml-auto text-sm text-muted">{list.length} providers</span>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-2">Company</th>
              <th className="px-4 py-2">Contact</th>
              <th className="px-4 py-2">Flags</th>
              <th className="px-4 py-2">Last change</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id} className={`border-t border-line ${p.archivedAt ? 'opacity-60' : ''}`}>
                <td className="px-4 py-2 font-medium">
                  {p.name}
                  {p.archivedAt && <span className="ml-2 text-xs text-muted">(archived)</span>}
                </td>
                <td className="px-4 py-2 text-xs text-muted">
                  {[p.contactPerson, p.phone, p.email].filter(Boolean).join(' · ') || '—'}
                </td>
                <td className="px-4 py-2">
                  <div className="flex flex-col gap-1 text-xs">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={p.isBlacklisted}
                        onChange={(e) => void patch(p.id, { isBlacklisted: e.target.checked })}
                      />
                      <span
                        className={p.isBlacklisted ? 'font-semibold text-danger' : 'text-muted'}
                      >
                        Blacklisted
                      </span>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={p.removedFromShortlist}
                        onChange={(e) =>
                          void patch(p.id, { removedFromShortlist: e.target.checked })
                        }
                      />
                      <span
                        className={
                          p.removedFromShortlist ? 'font-semibold text-warn' : 'text-muted'
                        }
                      >
                        Removed from shortlist
                      </span>
                    </label>
                  </div>
                </td>
                <td className="px-4 py-2 text-xs text-muted">
                  {fmtDateTime(p.updatedAt)}
                  {p.updatedBy && <> · {p.updatedBy}</>}
                </td>
                <td className="px-4 py-2 text-right">
                  <Button variant="ghost" onClick={() => open(p)}>
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => void patch(p.id, { archived: !p.archivedAt })}
                  >
                    {p.archivedAt ? 'Restore' : 'Archive'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
