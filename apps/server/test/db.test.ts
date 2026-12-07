import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import { loadConfig } from '../src/config.js';
import { createDb, createPool, type Database } from '../src/db.js';
import { migrateToLatest } from '../src/migrate.js';

// Runs against the local dev database (npm run db:up). Never point this at Supabase.
const url = process.env.TEST_DATABASE_URL ?? 'postgresql://etco:etco@127.0.0.1:54329/etco_test';
let db: Kysely<Database>;

beforeAll(async () => {
  const admin = createDb(
    createPool(loadConfig({ DATABASE_URL: url.replace(/\/[^/]+$/, '/etco') })),
  );
  await sql`drop database if exists etco_test with (force)`.execute(admin);
  await sql`create database etco_test`.execute(admin);
  await admin.destroy();
  db = createDb(createPool(loadConfig({ DATABASE_URL: url })));
});
afterAll(async () => db?.destroy());

describe('migrations (local Postgres)', () => {
  it('creates the core schema, and running concurrently is safe', async () => {
    // Simulate 4 PCs starting at once.
    const runs = await Promise.all([1, 2, 3, 4].map(() => migrateToLatest(db)));
    expect(runs.flatMap((r) => r.applied)).toEqual([
      '0001_core_schema',
      '0002_one_session_per_user',
      '0003_form_builder',
      '0004_reference_picker',
    ]);
    const t = await sql<{
      n: number;
    }>`select count(*)::int as n from information_schema.tables where table_schema = 'core'`.execute(
      db,
    );
    expect(t.rows[0]!.n).toBeGreaterThanOrEqual(20);
  });

  it('keeps the audit log append-only', async () => {
    await sql`insert into core.audit_log (action) values ('test.event')`.execute(db);
    await expect(sql`update core.audit_log set action = 'x'`.execute(db)).rejects.toThrow(
      /append-only/,
    );
    await expect(sql`delete from core.audit_log`.execute(db)).rejects.toThrow(/append-only/);
  });

  it('enforces system-wide, case-insensitive reference uniqueness', async () => {
    await sql`insert into core.users (username, full_name, pin_hash) values ('tester','Test User','x')`.execute(
      db,
    );
    await sql`insert into core.services (code, name, record_prefix) values ('SVC-901','Test','TST')`.execute(
      db,
    );
    await sql`insert into core.processes (service_id, key, name, table_name) values (1,'eoi','EOI','p_test_eoi')`.execute(
      db,
    );
    await sql`insert into core.fields (process_id, key, column_name, label, type) values (1,'ref','f_1','Ref','reference')`.execute(
      db,
    );
    await sql`insert into core.records (service_id, record_code, name, created_by) values (1,'TST-0001','R',1)`.execute(
      db,
    );
    await sql`insert into core.reference_registry (reference, kind, record_id, field_id) values ('EOI/2025/001','eoi',1,1)`.execute(
      db,
    );
    await expect(
      sql`insert into core.reference_registry (reference, kind, record_id, field_id) values (' eoi/2025/001 ','rfq',1,1)`.execute(
        db,
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it('rejects usernames that are not lowercase letters', async () => {
    await expect(
      sql`insert into core.users (username, full_name, pin_hash) values ('Abel','A','x')`.execute(
        db,
      ),
    ).rejects.toThrow(/check/);
  });
});
