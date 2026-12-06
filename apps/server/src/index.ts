import { readFileSync } from 'node:fs';
import { loadConfig, redact } from './config.js';
import { createDb, createPool, ping, withRetry } from './db.js';
import { migrateToLatest } from './migrate.js';
import { DbStatus } from './state.js';
import { buildApp } from './app.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

async function main() {
  const cfg = loadConfig();
  const pool = createPool(cfg);
  const db = createDb(pool);
  const status = new DbStatus();

  // Start the HTTP server first so the UI can show "waking up the database…" immediately.
  const app = await buildApp({ db, status, version: pkg.version, webDist: cfg.WEB_DIST });
  await app.listen({ host: cfg.HOST, port: cfg.APP_PORT });

  // Connect (with backoff) and migrate in the background.
  void (async () => {
    await withRetry(
      async () => {
        await ping(db);
        const { applied, total } = await migrateToLatest(db);
        if (applied.length) app.log.info({ applied }, 'migrations applied');
        status.migrations = total;
      },
      {
        onAttempt: (attempt, err, nextDelayMs) => {
          status.attempts = attempt;
          if (err) {
            const msg = redact(err.message);
            status.set(
              'connecting',
              `Waking up / reaching the database (attempt ${attempt}): ${msg}. Retrying in ${Math.round((nextDelayMs ?? 0) / 1000)} s…`,
            );
            app.log.warn(`[db] attempt ${attempt} failed: ${msg}`);
          }
        },
      },
    );
    status.set('ready');
    app.log.info('[db] connected and up to date');
  })();

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    await app.close();
    await db.destroy();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  console.error(redact(e instanceof Error ? e.message : String(e)));
  process.exit(1);
});
