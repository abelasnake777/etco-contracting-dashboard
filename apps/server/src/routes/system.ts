import type { FastifyInstance, preHandlerHookHandler } from 'fastify';

/**
 * "New version available" (Decision 40). Asks GitHub for the latest release of the app's
 * repository at most every 6 hours. Only the public releases API is called; nothing about
 * the PC, its users or its data is sent. UPDATE_CHECK_REPO=off switches it off.
 */

export function compareVersions(a: string, b: string): number {
  const pa = a
    .replace(/^v/, '')
    .split(/[.-]/)
    .map((x) => parseInt(x, 10) || 0);
  const pb = b
    .replace(/^v/, '')
    .split(/[.-]/)
    .map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export function systemRoutes(
  app: FastifyInstance,
  deps: {
    requireAuth: preHandlerHookHandler;
    version: string;
    repo?: string;
    fetcher?: typeof fetch;
  },
) {
  const repo = deps.repo ?? 'abelasnake777/etco-contracting-dashboard';
  const doFetch = deps.fetcher ?? fetch;
  let cache: { at: number; latest: string | null; url: string | null } | null = null;

  async function latest() {
    if (repo === 'off' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { latest: null, url: null };
    if (cache && Date.now() - cache.at < 6 * 3600_000) return cache;
    try {
      const r = await doFetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'etco-dashboard-update-check',
        },
        signal: AbortSignal.timeout(5000),
      });
      const j = r.ok ? ((await r.json()) as { tag_name?: string; html_url?: string }) : {};
      cache = { at: Date.now(), latest: j.tag_name ?? null, url: j.html_url ?? null };
    } catch {
      // Offline or GitHub unreachable: try again in 30 minutes.
      cache = { at: Date.now() - 6 * 3600_000 + 30 * 60_000, latest: null, url: null };
    }
    return cache;
  }

  app.get('/api/version', { preHandler: deps.requireAuth }, async () => {
    const l = await latest();
    return {
      version: deps.version,
      latest: l.latest,
      url: l.url,
      updateAvailable: !!l.latest && compareVersions(l.latest, deps.version) > 0,
      updateCommand: 'git pull && docker compose up -d --build',
    };
  });
}
