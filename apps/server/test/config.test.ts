import { describe, expect, it } from 'vitest';
import { loadConfig, parseDatabaseUrl, redact } from '../src/config.js';
import { withRetry } from '../src/db.js';

describe('config', () => {
  it('rejects a missing DATABASE_URL with a helpful message', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
  it('uses TLS for Supabase-style URLs and strips sslmode from the URL', () => {
    const r = parseDatabaseUrl(
      'postgresql://u.ref:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require',
      false,
    );
    expect(r.ssl).toBe('require');
    expect(r.connectionString).not.toContain('sslmode');
    expect(parseDatabaseUrl('postgresql://u:p@h/db?sslmode=require', true).ssl).toBe('verify-full');
    expect(parseDatabaseUrl('postgresql://u:p@localhost/db', false).ssl).toBe('disable');
  });
  it('never leaks credentials in messages', () => {
    expect(redact('failed postgresql://etco_pc_1.ref:s3cret@host:5432/db')).toBe(
      'failed postgresql://***@host:5432/db',
    );
  });
});

describe('withRetry', () => {
  it('backs off exponentially and eventually succeeds', async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 4) throw new Error('ECONNREFUSED');
        return 'ok';
      },
      { initialDelayMs: 100, maxDelayMs: 300, sleep: async (ms) => void delays.push(ms) },
    );
    expect(result).toBe('ok');
    expect(delays).toEqual([100, 200, 300]);
  });
  it('gives up after maxAttempts', async () => {
    await expect(
      withRetry(
        async () => {
          throw new Error('nope');
        },
        { maxAttempts: 2, sleep: async () => {} },
      ),
    ).rejects.toThrow('nope');
  });
});
