import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/db.js';
import { sweepInactiveSessions } from '../src/auth/sessions.js';
import { INSTALLER_KEY, cookieFrom, freshDb, testApp } from './helpers.js';

let db: Kysely<Database>;
let app: FastifyInstance;
const K = { 'x-installer-key': INSTALLER_KEY };

beforeAll(async () => {
  db = await freshDb('etco_test_auth');
  app = await testApp(db);
});
afterAll(async () => {
  await app?.close();
  await db?.destroy();
});

async function createUser(username: string, pin = '1234', fullName = 'Test Person') {
  return app.inject({
    method: 'POST',
    url: '/api/installer/users',
    headers: K,
    payload: { username, fullName, pin },
  });
}
async function login(username: string, pin: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, pin } });
}
async function auditActions(): Promise<string[]> {
  const r = await db.selectFrom('core.audit_log').select('action').orderBy('id').execute();
  return r.map((x) => x.action);
}

describe('installer account management', () => {
  it('requires the installer key', async () => {
    const r = await app.inject({
      method: 'GET',
      url: '/api/installer/users',
      headers: { 'x-installer-key': 'nope' },
    });
    expect(r.statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/installer/users' })).statusCode).toBe(403);
  });

  it('creates accounts and validates username, name and PIN', async () => {
    expect((await createUser('abel')).statusCode).toBe(200);
    expect((await createUser('Abel')).statusCode).toBe(400);
    expect((await createUser('abel2')).statusCode).toBe(400);
    expect((await createUser('beti', '12a4')).statusCode).toBe(400);
    expect((await createUser('beti', '12345')).statusCode).toBe(400);
    const dup = await createUser('abel');
    expect(dup.statusCode).toBe(409);
    const list = (
      await app.inject({ method: 'GET', url: '/api/installer/users', headers: K })
    ).json();
    expect(list.map((u: { username: string }) => u.username)).toContain('abel');
    // PIN is stored hashed, never in plain text
    const row = await db
      .selectFrom('core.users')
      .select('pin_hash')
      .where('username', '=', 'abel')
      .executeTakeFirstOrThrow();
    expect(row.pin_hash).toMatch(/^\$2[aby]\$10\$/);
    expect(row.pin_hash).not.toContain('1234');
  });
});

describe('login, sessions and lockout', () => {
  beforeEach(async () => {
    await db.updateTable('core.users').set({ failed_attempts: 0, locked_until: null }).execute();
  });

  it('logs in with the right PIN, sets an httpOnly cookie and records login time', async () => {
    const r = await login('abel', '1234');
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['set-cookie'])).toMatch(/HttpOnly/i);
    expect(String(r.headers['set-cookie'])).toMatch(/SameSite=Strict/i);
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieFrom(r) },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ username: 'abel', fullName: 'Test Person' });
    expect(me.json().session.loginAt).toBeTruthy();
    expect(await auditActions()).toContain('login');
  });

  it('accepts usernames typed with capitals (normalised to lowercase)', async () => {
    expect((await login('ABEL', '1234')).statusCode).toBe(200);
  });

  it('rejects unknown users with the same generic message', async () => {
    const r = await login('nobody', '1234');
    expect(r.statusCode).toBe(401);
    expect(r.json().message).toBe('Wrong username or PIN.');
  });

  it('counts down attempts, locks after 5 wrong PINs for 5 minutes, and audits every failure', async () => {
    for (let i = 1; i <= 4; i++) {
      const r = await login('abel', '0000');
      expect(r.statusCode).toBe(401);
      expect(r.json().details.attemptsLeft).toBe(5 - i);
    }
    const fifth = await login('abel', '0000');
    expect(fifth.statusCode).toBe(423);
    // Even the right PIN is refused while locked
    const blocked = await login('abel', '1234');
    expect(blocked.statusCode).toBe(423);
    expect(blocked.json().details.lockedSeconds).toBeGreaterThan(240);
    const actions = await auditActions();
    expect(actions.filter((a) => a === 'login.failed').length).toBeGreaterThanOrEqual(5);
    expect(actions).toContain('account.locked');
    expect(actions).toContain('login.blocked');
    // After the lock expires, the right PIN works again
    await db
      .updateTable('core.users')
      .set({ locked_until: sql`now() - interval '1 second'` })
      .execute();
    expect((await login('abel', '1234')).statusCode).toBe(200);
  });

  it('counts concurrent wrong attempts exactly (row lock)', async () => {
    await Promise.all([1, 2, 3, 4, 5].map(() => login('abel', '9999')));
    const u = await db
      .selectFrom('core.users')
      .select(['locked_until'])
      .where('username', '=', 'abel')
      .executeTakeFirstOrThrow();
    expect(u.locked_until).not.toBeNull();
  });

  it('installer can unlock a locked account', async () => {
    await Promise.all([1, 2, 3, 4, 5].map(() => login('abel', '9999')));
    const id = (
      await db
        .selectFrom('core.users')
        .select('id')
        .where('username', '=', 'abel')
        .executeTakeFirstOrThrow()
    ).id;
    expect(
      (await app.inject({ method: 'POST', url: `/api/installer/users/${id}/unlock`, headers: K }))
        .statusCode,
    ).toBe(200);
    expect((await login('abel', '1234')).statusCode).toBe(200);
  });

  it('logs out, records the logout time, and the cookie stops working', async () => {
    const c = cookieFrom(await login('abel', '1234'));
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: c } }))
        .statusCode,
    ).toBe(200);
    const sid = c.split('=')[1]!;
    const s = await db
      .selectFrom('core.sessions')
      .selectAll()
      .where('id', '=', sid)
      .executeTakeFirstOrThrow();
    expect(s.logout_at).not.toBeNull();
    expect(s.logout_reason).toBe('manual');
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c } })).statusCode,
    ).toBe(401);
  });
});

describe('one account = one PC (Decision #53)', () => {
  it('a new login logs out the previous PC, which is told why', async () => {
    await createUser('caleb', '2468', 'Caleb One');
    const pc1 = cookieFrom(await login('caleb', '2468'));
    const pc2 = cookieFrom(await login('caleb', '2468'));
    const old = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: pc1 } });
    expect(old.statusCode).toBe(401);
    expect(old.json().error).toBe('replaced');
    expect(old.json().message).toMatch(/another PC/);
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: pc2 } }))
        .statusCode,
    ).toBe(200);
    const actions = await auditActions();
    expect(actions).toContain('logout.replaced');
  });

  it('different people can be logged in at the same time', async () => {
    await createUser('dawit', '1357', 'Dawit Two');
    const a = cookieFrom(await login('caleb', '2468'));
    const b = cookieFrom(await login('dawit', '1357'));
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: a } })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: b } })).statusCode,
    ).toBe(200);
  });

  it('simultaneous logins of the same account leave exactly one open session', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => login('caleb', '2468')));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    const open = await db
      .selectFrom('core.sessions as s')
      .innerJoin('core.users as u', 'u.id', 's.user_id')
      .select(sql<number>`count(*)::int`.as('n'))
      .where('u.username', '=', 'caleb')
      .where('s.logout_at', 'is', null)
      .executeTakeFirstOrThrow();
    expect(open.n).toBe(1);
  });

  it('the database itself refuses a second open session for one account', async () => {
    const u = await db
      .selectFrom('core.users')
      .select('id')
      .where('username', '=', 'caleb')
      .executeTakeFirstOrThrow();
    await expect(
      db.insertInto('core.sessions').values({ user_id: u.id }).execute(),
    ).rejects.toThrow(/duplicate key/);
  });
});

describe('30-minute inactivity', () => {
  it('logs out a session idle for 30+ minutes on its next request', async () => {
    const c = cookieFrom(await login('abel', '1234'));
    const sid = c.split('=')[1]!;
    await db
      .updateTable('core.sessions')
      .set({ last_seen_at: sql`now() - interval '31 minutes'` })
      .where('id', '=', sid)
      .execute();
    const r = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c } });
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('inactivity');
    const s = await db
      .selectFrom('core.sessions')
      .selectAll()
      .where('id', '=', sid)
      .executeTakeFirstOrThrow();
    expect(s.logout_reason).toBe('inactivity');
  });

  it('background polling does not count as activity; user requests do', async () => {
    const c = cookieFrom(await login('abel', '1234'));
    const sid = c.split('=')[1]!;
    await db
      .updateTable('core.sessions')
      .set({ last_seen_at: sql`now() - interval '10 minutes'` })
      .where('id', '=', sid)
      .execute();
    await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: c, 'x-etco-background': '1' },
    });
    let s = await db
      .selectFrom('core.sessions')
      .select(sql<number>`extract(epoch from now() - last_seen_at)`.as('age'))
      .where('id', '=', sid)
      .executeTakeFirstOrThrow();
    expect(Number(s.age)).toBeGreaterThan(590);
    await app.inject({ method: 'POST', url: '/api/auth/activity', headers: { cookie: c } });
    s = await db
      .selectFrom('core.sessions')
      .select(sql<number>`extract(epoch from now() - last_seen_at)`.as('age'))
      .where('id', '=', sid)
      .executeTakeFirstOrThrow();
    expect(Number(s.age)).toBeLessThan(5);
  });

  it('the sweeper closes idle sessions exactly once even when several PCs run it at the same time', async () => {
    const c = cookieFrom(await login('abel', '1234'));
    const sid = c.split('=')[1]!;
    await db
      .updateTable('core.sessions')
      .set({ last_seen_at: sql`now() - interval '45 minutes'` })
      .where('id', '=', sid)
      .execute();
    const before = (await auditActions()).filter((a) => a === 'logout.inactivity').length;
    await Promise.all([
      sweepInactiveSessions(db),
      sweepInactiveSessions(db),
      sweepInactiveSessions(db),
    ]);
    const after = (await auditActions()).filter((a) => a === 'logout.inactivity').length;
    expect(after - before).toBe(1);
  });
});

describe('self-service account', () => {
  it('changes full name and PIN only with the current PIN; audit has before/after but no PIN', async () => {
    await createUser('beti', '4321', 'Bety Old');
    const c = cookieFrom(await login('beti', '4321'));
    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/account',
      headers: { cookie: c },
      payload: { fullName: 'Bety New', currentPin: '0000' },
    });
    expect(bad.statusCode).toBe(403);
    const ok = await app.inject({
      method: 'PATCH',
      url: '/api/account',
      headers: { cookie: c },
      payload: { fullName: 'Bety New', newPin: '5678', currentPin: '4321' },
    });
    expect(ok.statusCode).toBe(200);
    expect((await login('beti', '4321')).statusCode).toBe(401);
    expect((await login('beti', '5678')).statusCode).toBe(200);
    const a = await db
      .selectFrom('core.audit_log')
      .selectAll()
      .where('action', '=', 'account.update')
      .orderBy('id', 'desc')
      .executeTakeFirstOrThrow();
    expect(a.before).toEqual({ fullName: 'Bety Old' });
    expect(a.after).toEqual({ fullName: 'Bety New' });
    expect(a.meta).toMatchObject({ pinChanged: true });
    expect(JSON.stringify(a)).not.toMatch(/5678|4321|\$2[aby]\$/);
  });

  it('shows the member their own activity, including login times', async () => {
    const c = cookieFrom(await login('beti', '5678'));
    const r = await app.inject({
      method: 'GET',
      url: '/api/account/activity',
      headers: { cookie: c },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().map((e: { action: string }) => e.action)).toContain('login');
  });

  it('deletes only after typing the username and PIN; irreversible; history and username kept', async () => {
    const c = cookieFrom(await login('beti', '5678'));
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: '/api/account',
          headers: { cookie: c },
          payload: { pin: '5678', confirmUsername: 'bet' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: '/api/account',
          headers: { cookie: c },
          payload: { pin: '0000', confirmUsername: 'beti' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: '/api/account',
          headers: { cookie: c },
          payload: { pin: '5678', confirmUsername: 'beti' },
        })
      ).statusCode,
    ).toBe(200);
    const c2 = c;
    // all sessions closed, login impossible, username can't be reused
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: c2 } }))
        .statusCode,
    ).toBe(401);
    expect((await login('beti', '5678')).statusCode).toBe(401);
    const reuse = await createUser('beti');
    expect(reuse.statusCode).toBe(409);
    expect(reuse.json().message).toMatch(/deleted account/);
    // the row and their audit history stay
    const u = await db
      .selectFrom('core.users')
      .selectAll()
      .where('username', '=', 'beti')
      .executeTakeFirstOrThrow();
    expect(u.deleted_at).not.toBeNull();
    expect(u.full_name).toBe('Bety New');
    const hist = await db
      .selectFrom('core.audit_log')
      .select('action')
      .where('user_id', '=', u.id)
      .execute();
    expect(hist.map((h) => h.action)).toEqual(
      expect.arrayContaining([
        'login',
        'account.update',
        'account.delete',
        'logout.account_deleted',
      ]),
    );
  });
});

describe('database waking up', () => {
  it('answers 503 for API calls (except health) until the database is ready', async () => {
    const { buildApp } = await import('../src/app.js');
    const { DbStatus } = await import('../src/state.js');
    const status = new DbStatus();
    const a = await buildApp({ db, status, version: 't', logger: false });
    expect(
      (await a.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode,
    ).toBe(503);
    expect((await a.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    await a.close();
  });
});
