import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { AppConfig } from './config.js';
import { redact } from './config.js';

// bigint ids stay strings (no precision loss).
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);
// Calendar dates stay plain 'YYYY-MM-DD' strings (no timezone shifting).
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
// numeric → JS number (amounts are numeric(18,2); counts are small).
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => (v === null ? null : Number(v)));

// Typed table interfaces are added per phase; Phase 0 only needs raw SQL.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Database = any;

export function createPool(cfg: AppConfig): pg.Pool {
  const ssl =
    cfg.db.ssl === 'disable'
      ? undefined
      : cfg.db.ssl === 'verify-full'
        ? {
            rejectUnauthorized: true,
            ca: cfg.DATABASE_CA_CERT ? readFileSync(cfg.DATABASE_CA_CERT, 'utf8') : undefined,
          }
        : { rejectUnauthorized: false };
  const pool = new pg.Pool({
    connectionString: cfg.db.connectionString,
    ssl,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'etco-dashboard',
  });
  // An idle client erroring (e.g. the pooler dropped it) must not crash the app.
  pool.on('error', (err) => console.error('[db] idle client error:', redact(err.message)));
  return pool;
}

export function createDb(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

export async function ping(db: Kysely<Database>): Promise<string> {
  const r = await sql<{ now: Date }>`select clock_timestamp() as now`.execute(db);
  return r.rows[0]!.now.toISOString();
}

export interface RetryOptions {
  /** First delay in ms; doubles each attempt up to maxDelayMs. */
  initialDelayMs?: number;
  maxDelayMs?: number;
  /** Give up after this many attempts (Infinity = keep trying; used for the app). */
  maxAttempts?: number;
  onAttempt?: (attempt: number, error?: Error, nextDelayMs?: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** Retries `fn` with exponential backoff: rides out a waking or briefly unreachable database. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { initialDelayMs = 1000, maxDelayMs = 30_000, maxAttempts = Infinity } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let delay = initialDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      opts.onAttempt?.(attempt);
      return await fn();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (attempt >= maxAttempts) throw err;
      opts.onAttempt?.(attempt, err, delay);
      await sleep(delay);
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }
}
