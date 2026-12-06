import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import { AUTH_RULES, type MeResponse } from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { audit } from '../audit.js';
import { verifyPin } from '../auth/pin.js';
import { closeSessions } from '../auth/sessions.js';
import { SESSION_COOKIE, cookieOptions } from '../auth/plugin.js';

const loginSchema = z.object({
  username: z.string().trim().toLowerCase().max(60),
  pin: z.string().max(10),
});

type LoginResult = { ok: true; sessionId: string } | { ok: false; error: HttpError };

export function authRoutes(
  app: FastifyInstance,
  deps: { db: Kysely<Database>; requireAuth: preHandlerHookHandler },
) {
  const { db, requireAuth } = deps;

  app.post('/api/auth/login', async (req, reply) => {
    const { username, pin } = loginSchema.parse(req.body);
    const generic = new HttpError(401, 'invalid_credentials', 'Wrong username or PIN.');

    // One transaction with the user row locked: concurrent attempts are counted exactly.
    // Failures are *committed* (not thrown inside) so the counter and audit rows persist.
    const result = await db.transaction().execute(async (trx): Promise<LoginResult> => {
      const u = await trx
        .selectFrom('core.users')
        .select([
          'id',
          'pin_hash',
          'failed_attempts',
          'deleted_at',
          sql<number>`greatest(0, ceil(extract(epoch from (locked_until - now()))))::int`.as(
            'locked_seconds',
          ),
        ])
        .where('username', '=', username)
        .forUpdate()
        .executeTakeFirst();

      if (!u || u.deleted_at) {
        await verifyPin(pin, null); // equalise timing
        await audit(trx, {
          action: 'login.failed',
          entity: 'user',
          meta: { username, reason: u ? 'deleted_account' : 'unknown_user' },
        });
        return { ok: false, error: generic };
      }
      if (u.locked_seconds > 0) {
        await audit(trx, {
          userId: String(u.id),
          action: 'login.blocked',
          entity: 'user',
          entityId: u.id,
          meta: { lockedSeconds: u.locked_seconds },
        });
        return {
          ok: false,
          error: new HttpError(
            423,
            'locked',
            `Too many wrong PINs. Try again in ${Math.ceil(u.locked_seconds / 60)} minute(s).`,
            {
              lockedSeconds: u.locked_seconds,
            },
          ),
        };
      }
      if (!(await verifyPin(pin, u.pin_hash))) {
        const attempts = u.failed_attempts + 1;
        const lock = attempts >= AUTH_RULES.maxFailedAttempts;
        await trx
          .updateTable('core.users')
          .set(
            lock
              ? {
                  failed_attempts: 0,
                  locked_until: sql`now() + ${sql.raw(`interval '${AUTH_RULES.lockoutMinutes} minutes'`)}`,
                }
              : { failed_attempts: attempts },
          )
          .where('id', '=', u.id)
          .execute();
        await audit(trx, {
          userId: String(u.id),
          action: 'login.failed',
          entity: 'user',
          entityId: u.id,
          meta: { reason: 'wrong_pin', attempt: attempts },
        });
        if (lock) {
          await audit(trx, {
            userId: String(u.id),
            action: 'account.locked',
            entity: 'user',
            entityId: u.id,
            meta: { minutes: AUTH_RULES.lockoutMinutes },
          });
          return {
            ok: false,
            error: new HttpError(
              423,
              'locked',
              `Too many wrong PINs. The account is locked for ${AUTH_RULES.lockoutMinutes} minutes.`,
              {
                lockedSeconds: AUTH_RULES.lockoutMinutes * 60,
              },
            ),
          };
        }
        const left = AUTH_RULES.maxFailedAttempts - attempts;
        return {
          ok: false,
          error: new HttpError(
            401,
            'invalid_credentials',
            `Wrong username or PIN. ${left} attempt${left === 1 ? '' : 's'} left before a ${AUTH_RULES.lockoutMinutes}-minute lock.`,
            {
              attemptsLeft: left,
            },
          ),
        };
      }

      await trx
        .updateTable('core.users')
        .set({ failed_attempts: 0, locked_until: null })
        .where('id', '=', u.id)
        .execute();
      // One account = one PC (Decision #53): this login ends any session still open elsewhere.
      const replaced = await closeSessions(trx, { userId: String(u.id) }, 'replaced');
      const s = await trx
        .insertInto('core.sessions')
        .values({ user_id: u.id })
        .returning(['id', 'login_at'])
        .executeTakeFirstOrThrow();
      await audit(trx, {
        userId: String(u.id),
        sessionId: s.id,
        action: 'login',
        entity: 'session',
        entityId: s.id,
        meta: {
          loginAt: new Date(s.login_at).toISOString(),
          userAgent: req.headers['user-agent'] ?? null,
          replacedSessions: replaced,
        },
      });
      return { ok: true, sessionId: s.id };
    });

    if (!result.ok) throw result.error;
    reply.setCookie(SESSION_COOKIE, result.sessionId, cookieOptions());
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const sid = req.cookies[SESSION_COOKIE];
    if (sid && /^[0-9a-f-]{36}$/i.test(sid)) {
      await db.transaction().execute((trx) => closeSessions(trx, { sessionId: sid }, 'manual'));
    }
    reply.clearCookie(SESSION_COOKIE, cookieOptions());
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req): Promise<MeResponse> => {
    const a = req.auth!;
    return {
      user: {
        id: a.user.id,
        username: a.user.username,
        fullName: a.user.fullName,
        theme: a.user.theme,
      },
      session: {
        id: a.sessionId,
        loginAt: a.loginAt.toISOString(),
        lastSeenAt: a.lastSeenAt.toISOString(),
      },
      inactivityMinutes: AUTH_RULES.inactivityMinutes,
    };
  });

  /** Sent by the web app (at most once a minute) while the user is moving/typing. */
  app.post('/api/auth/activity', { preHandler: requireAuth }, async () => ({ ok: true }));
}
