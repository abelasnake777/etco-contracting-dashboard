import { describe, expect, it } from 'vitest';
import { buildDatabaseUrl, loadConfig, parseDatabaseUrl, redact } from '../src/config.js';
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

describe('buildDatabaseUrl (setup:db)', () => {
  const pasted =
    'postgresql://postgres.rxwq:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
  it('inserts the password URL-encoded and enables TLS for Supabase', () => {
    const url = buildDatabaseUrl(pasted, 'p@ss:w/rd#1');
    expect(url).toContain('postgres.rxwq:p%40ss%3Aw%2Frd%231@aws-0-eu-west-1.pooler.supabase.com');
    expect(url).toContain('sslmode=require');
    // round-trips back to the exact password
    expect(decodeURIComponent(new URL(url).password)).toBe('p@ss:w/rd#1');
  });
  it('accepts the [YOUR-DATABASE-PASSWORD] placeholder and a password with $ signs', () => {
    const real =
      'postgresql://postgres.rxwqbtmyfqmrihzlizha:[YOUR-DATABASE-PASSWORD]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres';
    const url = buildDatabaseUrl(real, 'Pa$$w0rd');
    expect(url).toBe(
      'postgresql://postgres.rxwqbtmyfqmrihzlizha:Pa%24%24w0rd@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require',
    );
    expect(decodeURIComponent(new URL(url).password)).toBe('Pa$$w0rd');
  });
  it('leaves local URLs without TLS and rejects non-URLs', () => {
    expect(buildDatabaseUrl('postgresql://etco:etco@127.0.0.1:54329/etco', '')).not.toContain(
      'sslmode',
    );
    expect(() => buildDatabaseUrl('hello', 'x')).toThrow(/postgresql:\/\//);
  });
});
