import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { HealthResponse } from '@etco/shared';

async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error(`Local server answered ${res.status}`);
  return res.json();
}

export function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    refetchInterval: (q) => (q.state.data?.db.state === 'ready' ? 15_000 : 2_000),
    retry: false,
  });
}

/** Shows the "waking up the database" screen until the shared database is reachable. */
export function DbGate({ children }: { children: ReactNode }) {
  const health = useHealth();
  const db = health.data?.db;
  if (db?.state === 'ready') return <>{children}</>;
  return (
    <div className="flex h-full items-center justify-center p-8">
      <section className="w-[560px] rounded-2xl border border-line bg-surface p-8">
        <div className="mb-6 flex items-center gap-3">
          <img src="/wfp-logo.png" alt="WFP" className="h-10 w-10" />
          <div className="font-semibold text-primary-strong">
            ETCO Logistics Contracting Dashboard
          </div>
        </div>
        {health.isError ? (
          <>
            <h1 className="text-xl font-semibold text-danger">Local server is not running</h1>
            <p className="mt-2 text-sm text-muted">
              Start it with <code className="rounded bg-surface-2 px-1">docker compose up -d</code>,
              then reload this page.
            </p>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <h1 className="text-xl font-semibold">
                {db ? 'Waking up the database…' : 'Starting…'}
              </h1>
            </div>
            {db && (
              <p className="mt-3 text-sm text-muted">
                The free database can take a moment to respond. This page retries automatically
                {db.attempts ? ` (attempt ${db.attempts})` : ''}.
              </p>
            )}
            {db?.message && <p className="mt-3 break-words text-xs text-muted">{db.message}</p>}
          </>
        )}
      </section>
    </div>
  );
}
