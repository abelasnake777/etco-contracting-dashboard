/**
 * Restore a JSON backup into a NEW, EMPTY database (SPEC §11). Installer only.
 *
 *   npm run backup:restore -- backups/etco-backup-2026-12-06_1700.json
 *   docker compose run --rm app node apps/server/dist/cli/backup-restore.js /app/backups/<file>.json
 *
 * DATABASE_URL (from .env) must point at the empty target database. The command migrates
 * it, refuses if it already holds accounts, services or data tables, asks you to type
 * RESTORE, and then loads everything in one transaction (all or nothing).
 */
import { readFileSync } from 'node:fs';
import { loadConfig, redact } from '../config.js';
import { createDb, createPool } from '../db.js';
import { migrateToLatest } from '../migrate.js';
import { restoreBackup, validateBackup, type BackupFile } from '../backup/backup.js';
import { createPrompter } from './prompt.js';

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
const yes = process.argv.includes('--yes');
if (!file) {
  console.error('Usage: npm run backup:restore -- <backup file.json> [--yes]');
  process.exit(1);
}

const p = createPrompter();
const db = createDb(createPool(loadConfig()));
try {
  const backup = JSON.parse(readFileSync(file, 'utf8')) as BackupFile;
  validateBackup(backup);
  const target = new URL(loadConfig().DATABASE_URL).hostname;
  console.log(`\nBackup made ${backup.createdAt} (app ${backup.appVersion})`);
  console.log(
    `  records: ${backup.counts['core.records'] ?? 0} · providers: ${backup.counts['core.providers'] ?? 0} · accounts: ${backup.counts['core.users'] ?? 0}`,
  );
  console.log(`Target database host: ${target}`);
  await migrateToLatest(db);
  if (!yes) {
    const ok = await p.ask('\nType RESTORE to load this backup into the (empty) target database: ');
    if (ok.trim() !== 'RESTORE') throw new Error('Cancelled. Nothing was changed.');
  }
  const counts = await restoreBackup(db, backup);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(
    `\n✅ Restored ${total} rows into ${Object.keys(counts).length} tables. Start the app as usual.`,
  );
} catch (e) {
  console.error(`\n❌ ${redact((e as Error).message)}`);
  process.exitCode = 1;
} finally {
  p.close();
  await db.destroy();
}
