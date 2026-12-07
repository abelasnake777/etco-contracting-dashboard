import { Migrator, type Kysely, type Migration, type MigrationProvider } from 'kysely';
import type { Database } from './db.js';
import * as m0001 from './migrations/0001_core_schema.js';
import * as m0002 from './migrations/0002_one_session_per_user.js';
import * as m0003 from './migrations/0003_form_builder.js';
import * as m0004 from './migrations/0004_reference_picker.js';

/** Static list (not file-scanning) so it works the same under tsx and compiled dist. */
const migrations: Record<string, Migration> = {
  '0001_core_schema': m0001,
  '0002_one_session_per_user': m0002,
  '0003_form_builder': m0003,
  '0004_reference_picker': m0004,
};

const provider: MigrationProvider = { getMigrations: async () => migrations };

/**
 * Applies pending migrations. Kysely takes a Postgres advisory lock for the
 * whole run, so 4 PCs starting at the same moment cannot apply one twice.
 */
export async function migrateToLatest(
  db: Kysely<Database>,
): Promise<{ applied: string[]; total: number }> {
  const migrator = new Migrator({
    db,
    provider,
    migrationTableSchema: 'core',
    migrationTableName: 'kysely_migration',
    migrationLockTableName: 'kysely_migration_lock',
  });
  const { error, results } = await migrator.migrateToLatest();
  if (error) throw error instanceof Error ? error : new Error(String(error));
  const applied = (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
  const all = await migrator.getMigrations();
  return { applied, total: all.filter((m) => m.executedAt).length };
}
