/**
 * Guided database setup:  npm run setup:db
 *
 * Asks for the Supabase "Session pooler" connection string and the database
 * password (hidden while typing), builds a correct DATABASE_URL (password
 * URL-encoded, TLS on), tests the connection, then writes it into .env while
 * keeping every other setting. The password is never printed.
 */
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { PASSWORD_PLACEHOLDER, buildDatabaseUrl, loadConfig, redact } from '../config.js';
import { createDb, createPool, ping } from '../db.js';
import { sql } from 'kysely';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const ENV_PATH = path.join(ROOT, '.env');

/** Reads lines from stdin; works both interactively and when piped (for tests). */
const lines: string[] = [];
let waiting: ((l: string) => void) | null = null;
let muted = false;
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: process.stdin.isTTY,
});
rl.on('line', (l) => (waiting ? (waiting(l), (waiting = null)) : lines.push(l)));
// Hide what is typed while `muted` (password entry).
const origWrite = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput?.bind(
  rl,
);
(rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
  if (!muted || s.includes('\n')) origWrite?.(muted ? '\n' : s);
};

function ask(question: string, hidden = false): Promise<string> {
  process.stdout.write(question);
  muted = hidden && Boolean(process.stdin.isTTY);
  return new Promise((resolve) => {
    const done = (l: string) => {
      muted = false;
      if (!process.stdin.isTTY) process.stdout.write('\n');
      resolve(l.trim());
    };
    const next = lines.shift();
    if (next !== undefined) done(next);
    else waiting = done;
  });
}

function upsertEnv(content: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(content) ? content.replace(re, line) : `${content.replace(/\s*$/, '\n')}${line}\n`;
}

async function main() {
  console.log('\nETCO dashboard: database setup');
  console.log('In Supabase: Connect → "Direct" tab → choose "Session pooler" → copy the string.\n');

  const pasted = await ask('1) Paste the connection string and press Enter:\n> ');
  const needsPw = PASSWORD_PLACEHOLDER.test(pasted);
  const password = needsPw
    ? await ask('2) Type the database password (hidden) and press Enter: ', true)
    : '';
  if (needsPw && !password) throw new Error('No password entered.');

  const databaseUrl = buildDatabaseUrl(pasted, password);
  const host = new URL(databaseUrl).hostname;
  if (/^db\..+\.supabase\.co$/.test(host)) {
    console.log(
      '\n⚠  This is the "Direct connection" address (IPv6 only); it usually fails from Docker.',
    );
    console.log(
      '   Please copy the "Session pooler" string instead (host ends in pooler.supabase.com).',
    );
  }

  console.log(`\nTesting connection to ${host} …`);
  const db = createDb(createPool(loadConfig({ DATABASE_URL: databaseUrl })));
  try {
    const time = await ping(db);
    const v = await sql<{ v: string }>`select current_setting('server_version') as v`.execute(db);
    console.log(`✅ Connected. Postgres ${v.rows[0]!.v}, database time ${time}`);
  } catch (e) {
    const msg = redact((e as Error).message);
    console.error(`\n❌ Could not connect: ${msg}`);
    if (/password authentication failed/i.test(msg))
      console.error(
        '   → The password is wrong. Reset it in Supabase: Project Settings → Database → Reset database password.',
      );
    if (/ENOTFOUND|EAI_AGAIN/i.test(msg))
      console.error(
        '   → Address not found: check the internet connection and that you copied the Session pooler string.',
      );
    if (/Tenant or user not found/i.test(msg))
      console.error('   → The username part is wrong: copy the whole Session pooler string again.');
    console.error('\n.env was NOT changed.');
    process.exitCode = 1;
    return;
  } finally {
    await db.destroy();
  }

  let env = existsSync(ENV_PATH)
    ? readFileSync(ENV_PATH, 'utf8')
    : readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  if (existsSync(ENV_PATH)) copyFileSync(ENV_PATH, `${ENV_PATH}.backup`);
  env = upsertEnv(env, 'DATABASE_URL', databaseUrl);
  writeFileSync(ENV_PATH, env, { mode: 0o600 });
  console.log(`\n✅ Saved to .env (previous version kept as .env.backup).`);
  console.log('Next: docker compose up -d --build   then open http://localhost:8737\n');
}

main()
  .catch((e) => {
    console.error(`\n❌ ${redact((e as Error).message)}\n.env was NOT changed.`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
