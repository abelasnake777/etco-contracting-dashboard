import { loadConfig, redact } from '../config.js';
import { createDb, createPool } from '../db.js';
import { migrateToLatest } from '../migrate.js';

const cfg = loadConfig();
const db = createDb(createPool(cfg));
try {
  const { applied, total } = await migrateToLatest(db);
  console.log(
    applied.length ? `Applied: ${applied.join(', ')}` : 'Already up to date.',
    `(${total} total)`,
  );
} catch (e) {
  console.error('Migration failed:', redact((e as Error).message));
  process.exitCode = 1;
} finally {
  await db.destroy();
}
