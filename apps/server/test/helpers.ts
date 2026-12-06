import { sql, type Kysely } from 'kysely';
import { loadConfig } from '../src/config.js';
import { createDb, createPool, type Database } from '../src/db.js';
import { migrateToLatest } from '../src/migrate.js';
import { buildApp } from '../src/app.js';
import { DbStatus } from '../src/state.js';

const BASE = process.env.TEST_DATABASE_URL_BASE ?? 'postgresql://etco:etco@127.0.0.1:54329';

/** Fresh, migrated database per test file (files run in parallel). Never Supabase. */
export async function freshDb(name: string): Promise<Kysely<Database>> {
  const admin = createDb(createPool(loadConfig({ DATABASE_URL: `${BASE}/etco` })));
  await sql`drop database if exists ${sql.id(name)} with (force)`.execute(admin);
  await sql`create database ${sql.id(name)}`.execute(admin);
  await admin.destroy();
  const db = createDb(createPool(loadConfig({ DATABASE_URL: `${BASE}/${name}` })));
  await migrateToLatest(db);
  return db;
}

export const INSTALLER_KEY = 'test-installer-key';

export async function testApp(db: Kysely<Database>) {
  const status = new DbStatus();
  status.set('ready');
  return buildApp({ db, status, version: 'test', installerKey: INSTALLER_KEY, logger: false });
}

export function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : String(raw ?? '');
  return first.split(';')[0]!;
}
