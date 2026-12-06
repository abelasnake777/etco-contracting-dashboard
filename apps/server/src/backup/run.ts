import type { Kysely } from 'kysely';
import type { Database } from '../db.js';
import { loadFacts } from '../reports/facts.js';
import { buildRecordsWorkbook } from '../exports/excel.js';
import {
  createBackupJson,
  hasAutomaticBackupToday,
  pruneAutomatic,
  writeBackupFiles,
} from './backup.js';

/** Readable Excel copy of everything (all records, one sheet per service, plus providers). */
export async function fullWorkbook(db: Kysely<Database>, title: string): Promise<Buffer> {
  const bundle = await loadFacts(db);
  const providers = await db
    .selectFrom('core.providers')
    .select([
      'name',
      'contact_person',
      'phone',
      'email',
      'is_blacklisted',
      'removed_from_shortlist',
    ])
    .orderBy('name')
    .execute();
  return buildRecordsWorkbook({
    title,
    generatedAt: new Date(),
    filters: [],
    services: bundle.services,
    records: bundle.facts,
    values: bundle.values,
    providerName: bundle.providerName,
    providers: providers.map((p) => ({
      name: p.name,
      contactPerson: p.contact_person,
      phone: p.phone,
      email: p.email,
      isBlacklisted: p.is_blacklisted,
      removedFromShortlist: p.removed_from_shortlist,
    })),
  });
}

/** Writes a JSON backup + Excel copy into `dir`; automatic ones keep the newest 30. */
export async function makeBackup(
  db: Kysely<Database>,
  dir: string,
  appVersion: string,
  automatic: boolean,
): Promise<{ name: string; counts: Record<string, number> }> {
  const { json, counts } = await createBackupJson(db, appVersion);
  const xlsx = await fullWorkbook(db, 'ETCO Contracting — backup copy (read-only)');
  const name = writeBackupFiles(dir, json, xlsx, automatic);
  if (automatic) pruneAutomatic(dir, 30);
  return { name, counts };
}

/** Last automatic-backup problem on this PC, shown on the Settings page (null = fine). */
export const autoBackupStatus: { lastError: string | null; at: string | null } = {
  lastError: null,
  at: null,
};

/** Daily automatic backup on this PC (Decision 38): checked every 30 minutes. */
export function scheduleDailyBackup(
  db: Kysely<Database>,
  dir: string,
  appVersion: string,
  log: { info: (m: string) => void; warn: (m: string) => void },
): NodeJS.Timeout {
  const tick = async () => {
    try {
      if (hasAutomaticBackupToday(dir)) return;
      const { name } = await makeBackup(db, dir, appVersion, true);
      autoBackupStatus.lastError = null;
      log.info(`[backup] daily backup written: ${name}`);
    } catch (e) {
      const msg = (e as Error).message;
      autoBackupStatus.lastError = /EACCES|EPERM/.test(msg)
        ? 'The app is not allowed to write into the backups folder. See README → Troubleshooting.'
        : msg;
      autoBackupStatus.at = new Date().toISOString();
      log.warn(`[backup] daily backup failed: ${msg}`);
    }
  };
  void tick();
  const t = setInterval(tick, 30 * 60_000);
  t.unref();
  return t;
}
