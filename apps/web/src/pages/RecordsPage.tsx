import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { RecordSummary } from '@etco/shared';
import { api } from '../api';
import { errMsg, LIVE_MS, useServices } from '../data';
import { Alert, Button, Card, Field, Input, fmtDateTime } from '../components/ui';

/** "Create New" or "Select Saved" (Decision 1: one record = one whole contracting round). */
export function RecordsPage() {
  const [params, setParams] = useSearchParams();
  const serviceId = params.get('service') ?? '';
  const [search, setSearch] = useState('');
  const { data: services = [] } = useServices();
  const navigate = useNavigate();
  const records = useQuery({
    queryKey: ['records', serviceId, search],
    queryFn: () => {
      const q = new URLSearchParams();
      if (serviceId) q.set('serviceId', serviceId);
      if (search.trim()) q.set('search', search.trim());
      return api<{ records: RecordSummary[] }>(`/api/records?${q}`, { background: true }).then(
        (r) => r.records,
      );
    },
    refetchInterval: LIVE_MS,
  });

  const [newOpen, setNewOpen] = useState(false);
  const [newService, setNewService] = useState('');
  const [newName, setNewName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      const r = await api<{ id: string }>('/api/records', {
        method: 'POST',
        body: { serviceId: newService, name: newName },
      });
      navigate(`/records/${r.id}?edit=1`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  const active = services.filter((s) => !s.archivedAt);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-primary-strong">Records</h1>
        <Button
          onClick={() => {
            setNewOpen(!newOpen);
            setNewService(serviceId || active[0]?.id || '');
          }}
        >
          + Create New
        </Button>
      </div>

      {newOpen && (
        <Card title="Create a new record">
          <form onSubmit={create} className="flex items-end gap-3">
            <div className="w-72">
              <Field label="Service">
                <select
                  className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm"
                  value={newService}
                  onChange={(e) => setNewService(e.target.value)}
                >
                  {active.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="flex-1">
              <Field label="Record name" hint="e.g. Inland transport tender 2025">
                <Input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} />
              </Field>
            </div>
            <Button type="submit" disabled={!newService || !newName.trim()} className="mb-5">
              Create
            </Button>
          </form>
          {err && <Alert tone="danger">{err}</Alert>}
        </Card>
      )}

      <div className="flex gap-3">
        <select
          className="rounded-lg border border-line bg-bg px-3 py-2 text-sm"
          value={serviceId}
          onChange={(e) => setParams(e.target.value ? { service: e.target.value } : {})}
        >
          <option value="">All services</option>
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <Input
          placeholder="Search by name, record code or reference number…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="overflow-hidden rounded-2xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-2">Code</th>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">Service</th>
              <th className="px-4 py-2">References</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Last change</th>
            </tr>
          </thead>
          <tbody>
            {records.data?.map((r) => (
              <tr key={r.id} className="border-t border-line hover:bg-surface-2/60">
                <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">
                  <Link to={`/records/${r.id}`} className="text-primary hover:underline">
                    {r.code}
                  </Link>
                </td>
                <td className="px-4 py-2">
                  <Link to={`/records/${r.id}`} className="hover:underline">
                    {r.name}
                  </Link>
                  {r.lockedBy && (
                    <span className="ml-2 rounded bg-warn/15 px-1.5 text-xs text-warn">
                      ✎ {r.lockedBy} is editing
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 text-muted">{r.serviceName}</td>
                <td className="px-4 py-2 text-xs text-muted">{r.references.join(', ') || '—'}</td>
                <td className="px-4 py-2">
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${r.status === 'complete' ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'}`}
                  >
                    {r.status === 'complete' ? 'Complete' : 'Incomplete'}
                  </span>
                </td>
                <td className="px-4 py-2 text-xs text-muted">
                  {fmtDateTime(r.updatedAt)}
                  {r.updatedBy && <> · {r.updatedBy}</>}
                </td>
              </tr>
            ))}
            {records.data?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted">
                  No records yet. Use “Create New”.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
