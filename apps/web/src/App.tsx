import { useQuery } from '@tanstack/react-query';
import { APP_NAME, APP_TIME_ZONE, type HealthResponse } from '@etco/shared';
import { useTheme } from './useTheme';

async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error(`Local server answered ${res.status}`);
  return res.json();
}

function formatTime(iso?: string) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: APP_TIME_ZONE,
  }).format(new Date(iso));
}

export function App() {
  const [theme, toggleTheme] = useTheme();
  const health = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    // Poll fast while waking up, slower once connected.
    refetchInterval: (q) => (q.state.data?.db.state === 'ready' ? 10_000 : 2_000),
    retry: false,
  });

  const db = health.data?.db;
  const serverDown = health.isError;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-line bg-surface px-8 py-3">
        <div className="flex items-center gap-3">
          <img src="/wfp-logo.png" alt="WFP" className="h-10 w-10" />
          <div>
            <div className="text-lg font-semibold text-primary-strong">{APP_NAME}</div>
            <div className="text-xs text-muted">Logistics Contracting Section · WFP Ethiopia</div>
          </div>
        </div>
        <button
          onClick={toggleTheme}
          className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-surface-2"
          title="Switch theme"
        >
          {theme === 'light' ? '🌙 Dark' : '☀️ Light'}
        </button>
      </header>

      <main className="flex flex-1 items-center justify-center p-8">
        <section className="w-[560px] rounded-2xl border border-line bg-surface p-8 shadow-sm">
          {serverDown ? (
            <Status tone="danger" title="Local server is not running">
              Start it with <code className="rounded bg-surface-2 px-1">docker compose up -d</code>,
              then reload this page.
            </Status>
          ) : !db ? (
            <Status tone="muted" title="Starting…" spinner />
          ) : db.state === 'ready' ? (
            <Status tone="ok" title="Connected to the shared database">
              <dl className="mt-4 grid grid-cols-[160px_1fr] gap-y-1 text-sm">
                <dt className="text-muted">Database time</dt>
                <dd>{formatTime(db.serverTime)}</dd>
                <dt className="text-muted">Schema migrations</dt>
                <dd>{db.migrations ?? '—'}</dd>
                <dt className="text-muted">App version</dt>
                <dd>v{health.data?.version}</dd>
              </dl>
              <p className="mt-6 text-sm text-muted">
                Phase 0 foundation is running. Sign-in, records and reports arrive in the next
                phases.
              </p>
            </Status>
          ) : (
            <Status
              tone={db.state === 'error' ? 'danger' : 'warn'}
              title="Waking up the database…"
              spinner={db.state === 'connecting'}
            >
              <p className="mt-2 text-sm text-muted">
                The free database can take a moment to respond. This page retries automatically
                {db.attempts ? ` (attempt ${db.attempts})` : ''}.
              </p>
              {db.message && <p className="mt-3 break-words text-xs text-muted">{db.message}</p>}
            </Status>
          )}
        </section>
      </main>
    </div>
  );
}

function Status(props: {
  tone: 'ok' | 'warn' | 'danger' | 'muted';
  title: string;
  spinner?: boolean;
  children?: React.ReactNode;
}) {
  const color = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-muted' }[
    props.tone
  ];
  return (
    <div>
      <div className="flex items-center gap-3">
        {props.spinner ? (
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        ) : (
          <span className={`h-3 w-3 rounded-full ${color}`} />
        )}
        <h1 className="text-xl font-semibold">{props.title}</h1>
      </div>
      {props.children}
    </div>
  );
}
