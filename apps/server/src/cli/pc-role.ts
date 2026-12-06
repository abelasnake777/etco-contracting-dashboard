/**
 * Per-PC database roles (Decision 37, ARCHITECTURE). Run by the INSTALLER only, with the
 * Supabase admin connection (the `postgres` user) in this PC's .env:
 *
 *   npm run pc:role -- create 1     → role etco_pc_1, writes pc-envs/etco_pc_1.env
 *   npm run pc:role -- rotate 1     → new password for etco_pc_1, new env file
 *   npm run pc:role -- revoke 1     → etco_pc_1 can no longer log in (its sessions are ended)
 *   npm run pc:role -- list
 *
 * Layout:
 *  - Group role `etco_app` (cannot log in) owns schemas core + data and every table in them,
 *    so form-builder changes made from any PC work on tables made from any other PC.
 *  - core.audit_log stays owned by the admin role; etco_app may only read and append to it,
 *    so no PC can edit or delete history (append-only, SPEC §7.4).
 *  - Each PC logs in as its own `etco_pc_<n>` (member of etco_app, `SET ROLE etco_app` on
 *    login). One PC can be revoked without touching the others.
 *
 * The new password is written only to pc-envs/etco_pc_<n>.env (git-ignored, readable only by
 * you); it is never printed. Copy that file to the PC as `.env`, then delete it here.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadConfig, redact } from '../config.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const OUT_DIR = process.env.PC_ENV_DIR ?? path.join(ROOT, 'pc-envs');
const [cmd, nRaw] = process.argv.slice(2).filter((a) => a !== '--');

function usage(): never {
  console.error(
    'Usage: npm run pc:role -- create <n> | rotate <n> | revoke <n> | list   (n = 1…20)',
  );
  process.exit(1);
}

function client(url: string) {
  const cfg = loadConfig({ DATABASE_URL: url });
  return new pg.Client({
    connectionString: cfg.db.connectionString,
    ssl: cfg.db.ssl === 'disable' ? false : { rejectUnauthorized: false },
  });
}

/** Supabase's pooler wants "role.projectref" as the user name. */
function pcUrl(adminUrl: string, role: string, password: string): string {
  const u = new URL(adminUrl);
  const ref = u.username.includes('.') ? u.username.slice(u.username.indexOf('.')) : '';
  u.username = `${role}${ref}`;
  u.password = encodeURIComponent(password);
  return u.toString();
}

async function setupGroup(db: pg.Client) {
  const me = (
    await db.query<{ u: string; v: number }>(
      `select current_user as u, current_setting('server_version_num')::int as v`,
    )
  ).rows[0]!;
  const exists = (await db.query(`select 1 from pg_roles where rolname = 'etco_app'`)).rowCount;
  if (!exists) await db.query(`create role etco_app nologin`);
  // The admin must be able to act as etco_app to hand ownership over.
  await db.query(
    me.v >= 160000
      ? `grant etco_app to current_user with set true`
      : `grant etco_app to current_user`,
  );

  await db.query('begin');
  try {
    for (const s of ['core', 'data']) await db.query(`alter schema ${s} owner to etco_app`);
    const rels = (
      await db.query<{ name: string; kind: string }>(`
        select format('%I.%I', n.nspname, c.relname) as name, c.relkind as kind
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('core', 'data') and c.relkind in ('r', 'p', 'v', 'm', 'S')
          and not (c.relkind = 'S' and exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('a', 'i')))
          and not (n.nspname = 'core' and c.relname = 'audit_log')`)
    ).rows;
    for (const r of rels)
      await db.query(
        `alter ${r.kind === 'S' ? 'sequence' : r.kind === 'v' ? 'view' : r.kind === 'm' ? 'materialized view' : 'table'} ${r.name} owner to etco_app`,
      );
    const fns = (
      await db.query<{ sig: string }>(`
        select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('core', 'data')`)
    ).rows;
    for (const f of fns) await db.query(`alter function ${f.sig} owner to etco_app`);

    // Audit log: owned by the admin, append-only for the app.
    await db.query(`alter table core.audit_log owner to current_user`);
    await db.query(`revoke all on core.audit_log from etco_app`);
    await db.query(`grant select, insert on core.audit_log to etco_app`);
    const seq = (
      await db.query<{ s: string | null }>(
        `select pg_get_serial_sequence('core.audit_log', 'id') as s`,
      )
    ).rows[0]!.s;
    if (seq) await db.query(`grant usage on sequence ${seq} to etco_app`);
    await db.query('commit');
  } catch (e) {
    await db.query('rollback');
    throw e;
  }
}

/**
 * SCRAM-SHA-256 verifier computed here (like psql's \password), so the plain password never
 * appears in any SQL statement or server log.
 */
export function scramVerifier(password: string, salt = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return [
    'SCRAM-SHA-256',
    `${iterations}:${salt.toString('base64')}`,
    `${storedKey.toString('base64')}:${serverKey.toString('base64')}`,
  ].join('$');
}

function writeEnv(role: string, url: string): string {
  mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(OUT_DIR, `${role}.env`);
  writeFileSync(
    file,
    [
      `# .env for the PC that uses ${role}. Copy to that PC as .env, then delete this file.`,
      `DATABASE_URL=${url}`,
      'INSTALLER_KEY=',
      'APP_PORT=8737',
      'TZ=Africa/Addis_Ababa',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  chmodSync(file, 0o600);
  return file;
}

async function main() {
  if (!cmd) usage();
  const adminUrl = loadConfig().DATABASE_URL;
  const db = client(adminUrl);
  await db.connect();
  try {
    if (cmd === 'list') {
      const r = await db.query<{ rolname: string; rolcanlogin: boolean }>(
        `select rolname, rolcanlogin from pg_roles where rolname ~ '^etco_pc_[0-9]+$' order by length(rolname), rolname`,
      );
      if (!r.rows.length) console.log('No PC roles yet.');
      for (const x of r.rows) console.log(`${x.rolname}  ${x.rolcanlogin ? 'active' : 'REVOKED'}`);
      return;
    }
    const n = Number(nRaw);
    if (!Number.isInteger(n) || n < 1 || n > 20) usage();
    const role = `etco_pc_${n}`;
    const exists = !!(await db.query(`select 1 from pg_roles where rolname = $1`, [role])).rowCount;

    if (cmd === 'revoke') {
      if (!exists) throw new Error(`${role} does not exist.`);
      await db.query(`alter role ${role} nologin`);
      try {
        await db.query(
          `select pg_terminate_backend(pid) from pg_stat_activity where usename = $1`,
          [role],
        );
      } catch {
        console.log(
          '(Could not end its open connections; they close by themselves within minutes.)',
        );
      }
      console.log(`✅ ${role} can no longer log in. Undo with: npm run pc:role -- rotate ${n}`);
      return;
    }
    if (cmd !== 'create' && cmd !== 'rotate') usage();
    if (cmd === 'create' && exists)
      throw new Error(`${role} already exists. Use "rotate ${n}" for a new password.`);
    if (cmd === 'rotate' && !exists) throw new Error(`${role} does not exist. Use "create ${n}".`);

    await setupGroup(db);
    const password = randomBytes(24).toString('base64url');
    // Identifiers are fixed (etco_pc_<number>); only the SCRAM verifier (base64, '$' and ':') is sent.
    const verifier = scramVerifier(password);
    if (!/^SCRAM-SHA-256[$]\d+:[A-Za-z0-9+/=]+[$][A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier))
      throw new Error('Unexpected password verifier.');
    if (cmd === 'create')
      await db.query(
        `create role ${role} login password '${verifier}' connection limit 15 in role etco_app`,
      );
    else await db.query(`alter role ${role} login password '${verifier}'`);
    await db.query(`alter role ${role} set role = 'etco_app'`);

    const url = pcUrl(adminUrl, role, password);
    // Check the new role really works and acts as etco_app.
    const test = client(url);
    let who = '';
    for (let i = 0; i < 5 && !who; i++) {
      try {
        await test.connect();
        who = (await test.query<{ u: string }>('select current_user as u')).rows[0]!.u;
      } catch (e) {
        if (i === 4) throw e;
        await new Promise((r) => setTimeout(r, 2000)); // the pooler may need a moment to see a new role
      }
    }
    await test.end();
    if (who !== 'etco_app') throw new Error(`${role} logged in but acts as ${who}, not etco_app.`);
    const file = writeEnv(role, url);
    console.log(`✅ ${role} ${cmd === 'create' ? 'created' : 'has a new password'} and tested.`);
    console.log(`   Its settings file: ${path.relative(ROOT, file)}`);
    console.log(
      '   Copy it to that PC as .env (USB stick or in person), restart the app there, then delete the file here.',
    );
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(`❌ ${redact((e as Error).message)}`);
  process.exitCode = 1;
});
