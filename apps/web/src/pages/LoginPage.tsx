import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ApiFailure } from '../api';
import { Alert, Button, Field, Input, PinInput } from '../components/ui';

export function LoginPage() {
  const { me, login, notice } = useAuth();
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (me) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, pin);
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Login failed.');
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full">
      <aside className="flex w-[460px] flex-col justify-between bg-[#4c1d95] p-10 text-white">
        <div className="flex items-center gap-3">
          <img src="/wfp-logo.png" alt="WFP" className="h-12 w-12 rounded bg-white p-1" />
          <div className="text-sm opacity-90">World Food Programme · Ethiopia</div>
        </div>
        <div>
          <h1 className="text-3xl font-bold leading-tight">ETCO Logistics Contracting Dashboard</h1>
          <p className="mt-3 opacity-80">
            EOIs, RFQs, contracts and reports for the Logistics Contracting Section.
          </p>
        </div>
        <div className="text-xs opacity-60">Shared workspace · every action is recorded</div>
      </aside>

      <main className="flex flex-1 items-center justify-center bg-bg p-8">
        <form onSubmit={submit} className="w-[380px] space-y-5">
          <div>
            <h2 className="text-2xl font-semibold">Log in</h2>
            <p className="text-sm text-muted">Use your username and 4-digit PIN.</p>
          </div>
          {notice && <Alert tone="info">{notice}</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Username">
            <Input
              name="username"
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z]/g, ''))}
              placeholder="e.g. abel"
            />
          </Field>
          <Field label="PIN">
            <PinInput name="pin" value={pin} onChange={setPin} />
          </Field>
          <Button type="submit" className="w-full" disabled={busy || !username || pin.length !== 4}>
            {busy ? 'Checking…' : 'Log in'}
          </Button>
          <p className="text-center text-xs text-muted">
            No account? Ask the installer to create one. ·{' '}
            <Link to="/installer" className="text-primary hover:underline">
              Installer
            </Link>
          </p>
        </form>
      </main>
    </div>
  );
}
