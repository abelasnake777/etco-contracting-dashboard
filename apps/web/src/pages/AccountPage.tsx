import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AuditEntry } from '@etco/shared';
import { useAuth } from '../auth';
import { api, ApiFailure } from '../api';
import { Alert, Button, Card, Field, Input, PinInput, fmtDateTime } from '../components/ui';

const ACTION_LABELS: Record<string, string> = {
  login: 'Logged in',
  logout: 'Logged out',
  'logout.inactivity': 'Logged out (30 min inactivity)',
  'logout.account_deleted': 'Logged out (account deleted)',
  'logout.replaced': 'Logged out (logged in on another PC)',
  'login.failed': 'Failed login attempt',
  'login.blocked': 'Login blocked (account locked)',
  'account.locked': 'Account locked (5 wrong PINs)',
  'account.update': 'Changed account details',
  'account.delete': 'Account deleted',
  'account.create': 'Account created',
  'account.unlock': 'Account unlocked',
};

export function AccountPage() {
  const { me, refresh } = useAuth();
  const activity = useQuery({
    queryKey: ['my-activity'],
    queryFn: () => api<AuditEntry[]>('/api/account/activity'),
  });

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-2 gap-6">
      <div className="space-y-6">
        <ProfileCard
          current={me!.user.fullName}
          onSaved={() => {
            void refresh();
            void activity.refetch();
          }}
        />
        <PinCard onSaved={() => void activity.refetch()} />
        <DeleteCard username={me!.user.username} />
      </div>
      <Card title="My recent activity">
        <p className="mb-3 text-xs text-muted">
          Every action is recorded with its exact time. Session started{' '}
          {fmtDateTime(me?.session.loginAt)}.
        </p>
        <ul className="divide-y divide-line text-sm">
          {activity.data?.map((a) => (
            <li key={a.id} className="flex justify-between gap-4 py-2">
              <span>
                {ACTION_LABELS[a.action] ?? a.action}
                {a.action === 'account.update' && a.after ? (
                  <span className="text-muted"> · {describeChange(a.before, a.after)}</span>
                ) : null}
              </span>
              <span className="whitespace-nowrap text-muted">{fmtDateTime(a.at)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function describeChange(before: unknown, after: unknown) {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  return Object.keys(a)
    .map((k) => `${k}: "${String(b[k] ?? '')}" → "${String(a[k] ?? '')}"`)
    .join(', ');
}

function useSubmit() {
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<void>, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'ok', text: okText });
    } catch (e) {
      setMsg({
        tone: 'danger',
        text: e instanceof ApiFailure ? e.message : 'Something went wrong.',
      });
    } finally {
      setBusy(false);
    }
  }
  return { msg, busy, run };
}

function ProfileCard({ current, onSaved }: { current: string; onSaved: () => void }) {
  const [fullName, setFullName] = useState(current);
  const [pin, setPin] = useState('');
  const s = useSubmit();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      await api('/api/account', { method: 'PATCH', body: { fullName, currentPin: pin } });
      setPin('');
      onSaved();
    }, 'Name updated.');
  };
  return (
    <Card title="Profile">
      <form onSubmit={submit} className="space-y-4">
        {s.msg && <Alert tone={s.msg.tone}>{s.msg.text}</Alert>}
        <Field label="Full name">
          <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </Field>
        <Field label="Current PIN" hint="Needed to confirm it's you.">
          <PinInput value={pin} onChange={setPin} />
        </Field>
        <Button disabled={s.busy || pin.length !== 4 || fullName.trim() === current}>
          Save name
        </Button>
      </form>
    </Card>
  );
}

function PinCard({ onSaved }: { onSaved: () => void }) {
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const s = useSubmit();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      if (newPin !== repeat) throw new ApiFailure(400, 'mismatch', 'The new PINs do not match.');
      await api('/api/account', { method: 'PATCH', body: { newPin, currentPin } });
      setCurrentPin('');
      setNewPin('');
      setRepeat('');
      onSaved();
    }, 'PIN changed. Use the new PIN next time you log in.');
  };
  return (
    <Card title="Change PIN">
      <form onSubmit={submit} className="space-y-4">
        {s.msg && <Alert tone={s.msg.tone}>{s.msg.text}</Alert>}
        <div className="flex gap-6">
          <Field label="Current PIN">
            <PinInput value={currentPin} onChange={setCurrentPin} />
          </Field>
          <Field label="New PIN">
            <PinInput value={newPin} onChange={setNewPin} />
          </Field>
          <Field label="Repeat new PIN">
            <PinInput value={repeat} onChange={setRepeat} />
          </Field>
        </div>
        <Button
          disabled={s.busy || currentPin.length !== 4 || newPin.length !== 4 || repeat.length !== 4}
        >
          Change PIN
        </Button>
      </form>
    </Card>
  );
}

function DeleteCard({ username }: { username: string }) {
  const { logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [pin, setPin] = useState('');
  const s = useSubmit();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      await api('/api/account', { method: 'DELETE', body: { pin, confirmUsername: confirm } });
      await logout('Your account was deleted. Your past records and history are kept.');
    }, 'Deleted.');
  };
  return (
    <section className="rounded-2xl border border-danger/40 bg-surface p-6">
      <h2 className="mb-2 text-lg font-semibold text-danger">Delete my account</h2>
      <p className="text-sm text-muted">
        <strong className="text-danger">This cannot be undone.</strong> You will be logged out
        everywhere and can never log in again. Your username can't be reused. Your past records,
        edits, notes and history stay in the system under your name, marked "(deleted)".
      </p>
      {!open ? (
        <Button
          variant="secondary"
          className="mt-4 border-danger/50 text-danger"
          onClick={() => setOpen(true)}
        >
          I want to delete my account…
        </Button>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-4">
          {s.msg && <Alert tone={s.msg.tone}>{s.msg.text}</Alert>}
          <Field label={`Type your username "${username}" to confirm`}>
            <Input
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Your PIN">
            <PinInput value={pin} onChange={setPin} />
          </Field>
          <div className="flex gap-2">
            <Button variant="danger" disabled={s.busy || confirm !== username || pin.length !== 4}>
              Delete my account forever
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
