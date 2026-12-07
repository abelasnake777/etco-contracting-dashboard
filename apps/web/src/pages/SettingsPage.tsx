import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { downloadFile } from '../download';
import { errMsg, useCurrencies } from '../data';
import { Alert, Button, Card, Field, Input, fmtDateTime } from '../components/ui';

interface BackupInfo {
  name: string;
  size: number;
  createdAt: string;
  automatic: boolean;
  hasExcel: boolean;
}
export interface VersionInfo {
  version: string;
  latest: string | null;
  url: string | null;
  updateAvailable: boolean;
  updateCommand: string;
}

export function useVersion() {
  return useQuery({
    queryKey: ['version'],
    queryFn: () => api<VersionInfo>('/api/version', { background: true }),
    staleTime: 3600_000,
    refetchInterval: 6 * 3600_000,
  });
}

const size = (n: number) =>
  n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/** Settings: backups on this PC (SPEC §11), full data export, version and updates. */
export function SettingsPage() {
  const qc = useQueryClient();
  const backups = useQuery({
    queryKey: ['backups'],
    queryFn: () =>
      api<{ files: BackupInfo[]; autoError: string | null; autoErrorAt: string | null }>(
        '/api/backups',
        { background: true },
      ),
  });
  const version = useVersion();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  async function backupNow() {
    setBusy('backup');
    setMsg(null);
    try {
      const r = await api<{ name: string; excel: string; records: number }>('/api/backups', {
        method: 'POST',
        body: {},
      });
      await downloadFile(`/api/backups/${encodeURIComponent(r.name)}`);
      await downloadFile(`/api/backups/${encodeURIComponent(r.excel)}`);
      setMsg({
        tone: 'ok',
        text: `Backup made (${r.records} records). A copy is also kept in this PC's backups folder.`,
      });
      void qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) {
      setMsg({ tone: 'danger', text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }
  async function exportAll() {
    setBusy('excel');
    setMsg(null);
    try {
      const name = await downloadFile('/api/exports/records.xlsx', {
        filters: {},
        title: 'ETCO Contracting — all records',
      });
      setMsg({ tone: 'ok', text: `Downloaded ${name}.` });
    } catch (e) {
      setMsg({ tone: 'danger', text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }
  const get = (name: string) =>
    downloadFile(`/api/backups/${encodeURIComponent(name)}`).catch((e) =>
      setMsg({ tone: 'danger', text: errMsg(e) }),
    );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <h1 className="text-2xl font-semibold text-primary-strong">Settings</h1>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <Card title="Backups">
        <p className="mb-3 text-sm text-muted">
          A backup is a complete copy of the shared database (forms, records, providers, notes,
          flags, reports, accounts and the activity log) as a<b> JSON</b> file that can be restored,
          plus a readable <b>Excel</b> copy. Every PC also makes one automatically each day into its
          own <code>backups</code> folder and keeps the last 30. Restoring is done by the installer
          from the command line (see the README).
        </p>
        {backups.data?.autoError && (
          <div className="mb-3">
            <Alert tone="danger">
              The daily backup on this PC failed ({fmtDateTime(backups.data.autoErrorAt)}):{' '}
              {backups.data.autoError}
            </Alert>
          </div>
        )}
        <div className="mb-4 flex gap-2">
          <Button onClick={() => void backupNow()} disabled={!!busy}>
            {busy === 'backup' ? 'Making backup…' : 'Make backup now and download'}
          </Button>
          <Button variant="secondary" onClick={() => void exportAll()} disabled={!!busy}>
            {busy === 'excel' ? 'Preparing…' : 'Export all records to Excel'}
          </Button>
        </div>
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="py-1.5">Backups on this PC</th>
              <th className="py-1.5">Made</th>
              <th className="py-1.5">Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {backups.data?.files.map((b) => (
              <tr key={b.name} className="border-t border-line">
                <td className="py-1.5 font-mono text-xs">
                  {b.name}{' '}
                  {b.automatic && (
                    <span className="ml-1 rounded bg-surface-2 px-1.5 py-0.5 font-sans text-muted">
                      daily
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-xs text-muted">{fmtDateTime(b.createdAt)}</td>
                <td className="py-1.5 text-xs text-muted">{size(b.size)}</td>
                <td className="py-1.5 text-right">
                  <button
                    className="mr-3 text-primary hover:underline"
                    onClick={() => void get(b.name)}
                  >
                    JSON
                  </button>
                  {b.hasExcel && (
                    <button
                      className="text-primary hover:underline"
                      onClick={() => void get(b.name.replace(/\.json$/, '.xlsx'))}
                    >
                      Excel
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {backups.data?.files.length === 0 && (
              <tr>
                <td colSpan={4} className="py-3 text-muted">
                  No backups on this PC yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <CurrenciesCard />

      <Card title="Version">
        <div className="space-y-1 text-sm">
          <div>
            This PC runs version <b>{version.data?.version ?? '…'}</b>.
          </div>
          {version.data?.updateAvailable ? (
            <div>
              Version <b>{version.data.latest}</b> is available
              {version.data.url && (
                <>
                  {' '}
                  (
                  <a
                    className="text-primary hover:underline"
                    href={version.data.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    release notes
                  </a>
                  )
                </>
              )}
              . To update, run in the app folder:{' '}
              <code className="rounded bg-surface-2 px-1.5 py-0.5">
                {version.data.updateCommand}
              </code>
            </div>
          ) : (
            <div className="text-muted">
              {version.data?.latest ? 'This is the latest version.' : 'No newer release found.'}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

/** The currency list used by every money field (SPEC §9). Members can add more. */
function CurrenciesCard() {
  const qc = useQueryClient();
  const { data: list = [] } = useCurrencies();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('/api/currencies', { method: 'POST', body: { code, name } });
      await qc.invalidateQueries({ queryKey: ['currencies'] });
      setMsg({ tone: 'ok', text: `${code.toUpperCase()} added. It is now in every money field.` });
      setCode('');
      setName('');
    } catch (err) {
      setMsg({ tone: 'danger', text: errMsg(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Currencies">
      <p className="mb-3 text-sm text-muted">
        Every money field picks its currency from this list. Reports never add different currencies
        together.
      </p>
      <ul className="mb-4 flex flex-wrap gap-2">
        {list.map((c) => (
          <li
            key={c.code}
            className="rounded-full border border-line bg-bg px-3 py-1 text-sm"
            title={c.name}
          >
            <b>{c.code}</b> <span className="text-muted">· {c.name}</span>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex items-end gap-3">
        <div className="w-28">
          <Field label="Code">
            <Input
              value={code}
              maxLength={3}
              placeholder="EUR"
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
            />
          </Field>
        </div>
        <div className="flex-1">
          <Field label="Name">
            <Input value={name} placeholder="Euro" onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" disabled={busy || code.length !== 3 || !name.trim()}>
          Add currency
        </Button>
      </form>
      {msg && (
        <div className="mt-3">
          <Alert tone={msg.tone}>{msg.text}</Alert>
        </div>
      )}
    </Card>
  );
}
