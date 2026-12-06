/**
 * Installer command: create a member account.
 *   npm run user:create                         (this PC, uses .env)
 *   docker compose exec app npm run user:create (inside the container)
 */
import { loadConfig, redact } from '../config.js';
import { createDb, createPool } from '../db.js';
import { createUser } from '../services/users.js';
import { HttpError } from '../errors.js';
import { createPrompter } from './prompt.js';

const p = createPrompter();
const db = createDb(createPool(loadConfig()));
try {
  console.log('\nCreate an ETCO dashboard account');
  const username = await p.ask('Username (lowercase letters only): ');
  const fullName = await p.ask('Full name: ');
  const pin = await p.ask('4-digit PIN (hidden): ', true);
  const pin2 = await p.ask('Repeat PIN (hidden): ', true);
  if (pin !== pin2) throw new Error('The two PINs do not match.');
  const u = await createUser(
    db,
    { username, fullName, pin },
    { userId: null, sessionId: null, via: 'cli' },
  );
  console.log(`\n✅ Created ${u.fullName} (${u.username}). They can log in now.`);
} catch (e) {
  const msg =
    e instanceof HttpError
      ? e.message
      : ((e as { issues?: { message: string }[] }).issues?.map((i) => i.message).join('; ') ??
        redact((e as Error).message));
  console.error(`\n❌ ${msg}`);
  process.exitCode = 1;
} finally {
  p.close();
  await db.destroy();
}
