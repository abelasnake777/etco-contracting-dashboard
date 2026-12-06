/**
 * Make a backup now from the command line (same files as the Backup button).
 *   docker compose exec app node apps/server/dist/cli/backup-create.js
 */
import { readFileSync } from 'node:fs';
import { loadConfig, redact } from '../config.js';
import { createDb, createPool } from '../db.js';
import { makeBackup } from '../backup/run.js';

const cfg = loadConfig();
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const db = createDb(createPool(cfg));
try {
  const { name, counts } = await makeBackup(db, cfg.BACKUP_DIR, pkg.version, false);
  console.log(
    `✅ ${name} (+ Excel copy) written to ${cfg.BACKUP_DIR}: ${counts['core.records'] ?? 0} records.`,
  );
} catch (e) {
  console.error(`❌ ${redact((e as Error).message)}`);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
