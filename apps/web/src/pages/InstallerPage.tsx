import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { InstallerUserRow } from '@etco/shared';
import { api, ApiFailure } from '../api';
import { Alert, Button, Card, Field, Input, PinInput, fmtDateTime } from '../components/ui';
import { LogoTile } from '../components/Logo';

const KEY_STORE = 'etco-installer-key';

/** Installer-only account management (unlocked by INSTALLER_KEY from .env on this PC). */
export function InstallerPage() {
  const [key, setKey] = useState(() => sessionStorage.getItem(KEY_STORE) ?? '');
  const [draft, setDraft] = useState('');
  const status = useQuery({
    queryKey: ['installer-status'],
    queryFn: () => api<{ enabled: boolean }>('/api/installer/status'),
  });
  const headers = { 'x-installer-key': key };
  const users = useQuery({
    queryKey: ['installer-users', key],
    queryFn: () => api<InstallerUserRow[]>('/api/installer/users', { headers }),
    enabled: !!key,
    retry: false,
  });

  const wrongKey = users.error instanceof ApiFailure && users.error.status === 403;
  const lock = () => {
    sessionStorage.removeItem(KEY_STORE);
    setKey('');
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <LogoTile size="md" />
          <div>
            <h1 className="text-2xl font-semibold">Installer · Accounts</h1>
            <p className="text-sm text-muted">
              Only the installer creates accounts. Every action here is recorded.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          {key && !wrongKey && (
            <Button variant="secondary" onClick={lock}>
              Lock installer page
            </Button>
          )}
          <Link to="/login">
            <Button variant="ghost">← Back to login</Button>
          </Link>
        </div>
      </div>

      {status.data && !status.data.enabled ? (
        <Alert tone="warn">
          The installer page is turned off on this PC. To turn it on, set{' '}
          <code>INSTALLER_KEY=…</code> in this PC's <code>.env</code> and restart (
          <code>docker compose up -d</code>).
        </Alert>
      ) : !key || wrongKey ? (
        <Card title="Enter the installer key" className="max-w-md">
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              sessionStorage.setItem(KEY_STORE, draft);
              setKey(draft);
              setDraft('');
            }}
          >
            {wrongKey && <Alert tone="danger">{(users.error as ApiFailure).message}</Alert>}
            {users.error instanceof ApiFailure && users.error.status === 429 && (
              <Alert tone="danger">{users.error.message}</Alert>
            )}
            <Field label="Installer key" hint="The INSTALLER_KEY value from this PC's .env file.">
              <Input
                type="password"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                autoFocus
              />
            </Field>
            <Button disabled={!draft}>Unlock</Button>
          </form>
        </Card>
      ) : (
        <div className="grid grid-cols-[380px_1fr] gap-6">
          <CreateUser headers={headers} onCreated={() => void users.refetch()} />
          <Card
            title={`Accounts (${users.data?.filter((u) => u.status !== 'deleted').length ?? 0} active)`}
          >
            <UsersTable
              rows={users.data ?? []}
              headers={headers}
              onChanged={() => void users.refetch()}
            />
          </Card>
        </div>
      )}
    </div>
  );
}

function CreateUser({
  headers,
  onCreated,
}: {
  headers: Record<string, string>;
  onCreated: () => void;
}) {
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await api('/api/installer/users', {
        method: 'POST',
        headers,
        body: { username, fullName, pin },
      });
      setMsg({
        tone: 'ok',
        text: `Created ${fullName} (${username}). Give them their PIN privately.`,
      });
      setUsername('');
      setFullName('');
      setPin('');
      onCreated();
    } catch (err) {
      setMsg({ tone: 'danger', text: err instanceof ApiFailure ? err.message : 'Failed.' });
    }
  }
  return (
    <Card title="Create account">
      <form onSubmit={submit} className="space-y-4">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Field label="Username" hint="Lowercase letters only (a–z), 3–30 characters.">
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z]/g, ''))}
          />
        </Field>
        <Field label="Full name">
          <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </Field>
        <Field label="4-digit PIN" hint="They can change it later from their account page.">
          <PinInput value={pin} onChange={setPin} />
        </Field>
        <Button disabled={username.length < 3 || fullName.trim().length < 2 || pin.length !== 4}>
          Create account
        </Button>
      </form>
    </Card>
  );
}

function UsersTable({
  rows,
  headers,
  onChanged,
}: {
  rows: InstallerUserRow[];
  headers: Record<string, string>;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : 'Failed.');
    }
  };
  return (
    <div className="space-y-3">
      {error && <Alert tone="danger">{error}</Alert>}
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase text-muted">
          <tr>
            <th className="py-2">User</th>
            <th>Status</th>
            <th>Created</th>
            <th>Last login</th>
            <th />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((u) => (
            <tr key={u.id} className={u.status === 'deleted' ? 'text-muted' : ''}>
              <td className="py-2">
                <div className="font-medium">
                  {u.fullName}
                  {u.status === 'deleted' && ' (deleted)'}
                </div>
                <div className="text-xs text-muted">{u.username}</div>
                {deleting === u.id && (
                  <form
                    className="mt-3 space-y-2 rounded-lg border border-danger/40 bg-bg p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act(() =>
                        api(`/api/installer/users/${u.id}`, { method: 'DELETE', headers }),
                      ).then(() => {
                        setDeleting(null);
                        setConfirmText('');
                      });
                    }}
                  >
                    <p className="text-xs text-danger">
                      Permanently delete this account? This cannot be undone. History is kept. Type{' '}
                      <strong>{u.username}</strong> to confirm.
                    </p>
                    <Input
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      autoFocus
                    />
                    <Button
                      variant="danger"
                      className="px-3 py-1"
                      disabled={confirmText !== u.username}
                    >
                      Delete forever
                    </Button>
                  </form>
                )}
                {editing === u.id && (
                  <EditUser
                    user={u}
                    headers={headers}
                    onDone={() => {
                      setEditing(null);
                      onChanged();
                    }}
                  />
                )}
              </td>
              <td>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    u.status === 'active'
                      ? 'bg-ok/15 text-ok'
                      : u.status === 'locked'
                        ? 'bg-warn/15 text-warn'
                        : 'bg-surface-2 text-muted'
                  }`}
                >
                  {u.status}
                </span>
              </td>
              <td className="text-xs">{fmtDateTime(u.createdAt)}</td>
              <td className="text-xs">{fmtDateTime(u.lastLoginAt)}</td>
              <td className="space-x-1 whitespace-nowrap text-right">
                {u.status === 'locked' && (
                  <Button
                    variant="secondary"
                    className="px-2 py-1"
                    onClick={() =>
                      act(() =>
                        api(`/api/installer/users/${u.id}/unlock`, { method: 'POST', headers }),
                      )
                    }
                  >
                    Unlock
                  </Button>
                )}
                {u.status !== 'deleted' && (
                  <>
                    <Button
                      variant="ghost"
                      className="px-2 py-1"
                      onClick={() => setEditing(editing === u.id ? null : u.id)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-danger"
                      onClick={() => setDeleting(deleting === u.id ? null : u.id)}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EditUser({
  user,
  headers,
  onDone,
}: {
  user: InstallerUserRow;
  headers: Record<string, string>;
  onDone: () => void;
}) {
  const [fullName, setFullName] = useState(user.fullName);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const body: Record<string, string> = {};
      if (fullName.trim() !== user.fullName) body.fullName = fullName;
      if (pin) body.pin = pin;
      await api(`/api/installer/users/${user.id}`, { method: 'PATCH', headers, body });
      onDone();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Failed.');
    }
  }
  return (
    <form onSubmit={save} className="mt-3 space-y-3 rounded-lg border border-line bg-bg p-3">
      {error && <Alert tone="danger">{error}</Alert>}
      <Field label="Full name">
        <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
      </Field>
      <Field label="Reset PIN (optional)">
        <PinInput value={pin} onChange={setPin} />
      </Field>
      <Button disabled={pin.length > 0 && pin.length !== 4}>Save</Button>
    </form>
  );
}
