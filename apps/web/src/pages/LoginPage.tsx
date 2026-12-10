import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ApiFailure } from '../api';
import { Alert, Button, Field, Input, PinInput } from '../components/ui';
import { LogoTile, WfpEmblem } from '../components/Logo';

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
      <aside className="relative flex w-[480px] shrink-0 flex-col justify-between overflow-hidden bg-gradient-to-br from-[#2e1065] via-[#4c1d95] to-[#6d28d9] p-10 text-white">
        {/* Large faded emblem in the corner, part of the background. */}
        <WfpEmblem
          label=""
          className="pointer-events-none absolute -right-24 -bottom-[210px] h-[420px] w-[420px] text-white opacity-[0.07]"
        />
        <div className="relative flex items-center gap-4">
          <WfpEmblem className="h-16 w-16 text-white" />
          <div className="border-l border-white/25 pl-4 leading-tight">
            <div className="font-semibold">World Food Programme</div>
            <div className="text-sm text-white/75">Ethiopia Country Office</div>
          </div>
        </div>
        <div className="relative">
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.18em] text-[#c4b5fd]">
            Logistics Contracting Section
          </div>
          <h1 className="text-4xl font-bold leading-tight">ETCO Logistics Contracting Dashboard</h1>
          <p className="mt-4 max-w-sm text-white/80">
            Manage and track all contracting activities in one centralized platform, from planning
            to contract award.
          </p>
          <ul className="mt-8 space-y-2.5 text-sm text-white/85">
            {[
              'End-to-end contracting management: EOIs, RFQs, evaluations, awards, and contracts',
              'A shared, real-time workspace for the Logistics Contracting team',
              'Centralized access to contracts, contracting records, and performance data',
              'Automated reporting and export options for Word and Excel',
              'Improved visibility, collaboration, and document control across all contracting processes',
            ].map((t) => (
              <li key={t} className="flex items-start gap-3">
                <span className="mt-[0.45rem] h-1.5 w-1.5 shrink-0 rounded-full bg-[#c4b5fd]" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="relative text-sm font-medium text-[#c4b5fd]">
          One platform. One source of truth. Complete contracting visibility.
        </div>
      </aside>

      <main className="flex flex-1 items-center justify-center bg-surface p-8">
        <form
          onSubmit={submit}
          className="w-[420px] space-y-5 rounded-2xl border border-line bg-bg p-9 shadow-[0_10px_40px_-12px_rgba(76,29,149,0.25)]"
        >
          <div className="flex items-center gap-3">
            <LogoTile size="md" />
            <div>
              <h2 className="text-2xl font-semibold">Log in</h2>
              <p className="text-sm text-muted">Use your username and 4-digit PIN.</p>
            </div>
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
