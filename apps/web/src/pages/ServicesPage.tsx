import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { errMsg, useServices } from '../data';
import { Alert, Button, Card, Field, Input, fmtDateTime } from '../components/ui';

export function ServicesPage() {
  const { data = [] } = useServices();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      const r = await api<{ id: string }>('/api/services', { method: 'POST', body: { name } });
      await qc.invalidateQueries({ queryKey: ['services'] });
      navigate(`/services/${r.id}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-primary-strong">Services & Forms</h1>
          <p className="text-sm text-muted">
            Open a service to change its processes and fields. Changes apply to everyone at once.
          </p>
        </div>
        <Button onClick={() => setOpen(!open)}>+ New service</Button>
      </div>
      {open && (
        <Card title="New service">
          <form onSubmit={create} className="flex items-end gap-3">
            <div className="flex-1">
              <Field
                label="Service name"
                hint="e.g. Pest Control. You'll add its processes (EOI, RFQ…) and fields next."
              >
                <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
            </div>
            <Button type="submit" disabled={!name.trim()} className="mb-5">
              Create
            </Button>
          </form>
          {err && <Alert tone="danger">{err}</Alert>}
        </Card>
      )}
      <div className="grid grid-cols-2 gap-4">
        {data.map((s) => (
          <Link
            key={s.id}
            to={`/services/${s.id}`}
            className={`rounded-2xl border border-line bg-surface p-5 transition hover:border-primary ${s.archivedAt ? 'opacity-60' : ''}`}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-primary-strong">{s.name}</h2>
              <span className="rounded bg-surface-2 px-2 py-0.5 font-mono text-xs">
                {s.recordPrefix}
              </span>
            </div>
            <div className="mt-2 text-sm text-muted">
              {s.processCount} processes · {s.recordCount} records{s.archivedAt && ' · archived'}
            </div>
            <div className="mt-1 text-xs text-muted">
              Form changed {fmtDateTime(s.updatedAt)}
              {s.updatedBy && ` by ${s.updatedBy}`}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
