import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE = process.env.TEST_DATABASE_URL_BASE ?? 'postgresql://etco:etco@127.0.0.1:54329';
export const E2E = { port: 8740, key: 'e2e-installer-key', db: 'etco_e2e' };

export default async function setup() {
  const admin = new pg.Client({ connectionString: `${BASE}/etco` });
  await admin.connect();
  await admin.query(`drop database if exists ${E2E.db} with (force)`);
  await admin.query(`create database ${E2E.db}`);
  await admin.end();

  // Only what the server needs: never inherit the developer's .env / Supabase settings.
  const child = spawn(process.execPath, ['apps/server/dist/index.js'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: `${BASE}/${E2E.db}`,
      APP_PORT: String(E2E.port),
      INSTALLER_KEY: E2E.key,
      WEB_DIST: path.join(ROOT, 'apps/web/dist'),
      BACKUP_DIR: mkdtempSync(path.join(tmpdir(), 'etco-e2e-backups-')),
      UPDATE_CHECK_REPO: 'off',
      LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
  });
  writeFileSync(path.join(tmpdir(), 'etco-e2e.pid'), String(child.pid));
  child.unref();

  const url = `http://127.0.0.1:${E2E.port}`;
  for (let i = 0; i < 120; i++) {
    try {
      const h = (await (await fetch(`${url}/api/health`)).json()) as { db?: { state?: string } };
      if (h.db?.state === 'ready') break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  for (const [username, fullName] of [
    ['alem', 'Alem Tesfaye'],
    ['bety', 'Bety Kebede'],
  ]) {
    const r = await fetch(`${url}/api/installer/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-installer-key': E2E.key },
      body: JSON.stringify({ username, fullName, pin: '1234' }),
    });
    if (!r.ok) throw new Error(`Could not create ${username}: ${await r.text()}`);
  }
}
