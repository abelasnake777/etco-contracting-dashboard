import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { BACKGROUND_HEADER } from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import {
  closeSessions,
  closedReason,
  findSession,
  touchSession,
  type SessionUser,
} from './sessions.js';

export const SESSION_COOKIE = 'etco_sid';

declare module 'fastify' {
  interface FastifyRequest {
    auth: SessionUser | null;
  }
}

export function cookieOptions() {
  // Served over http://localhost only, so `secure` would stop the cookie working.
  return { path: '/', httpOnly: true, sameSite: 'strict' as const };
}

/**
 * preHandler: resolves the session cookie, enforces the 30-minute inactivity
 * rule, and counts the request as activity unless it is background polling.
 */
export function makeRequireAuth(db: Kysely<Database>) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    const sid = req.cookies[SESSION_COOKIE];
    const s = sid ? await findSession(db, sid) : null;
    if (!s || s.user.deleted) {
      reply.clearCookie(SESSION_COOKIE, cookieOptions());
      if (sid && (await closedReason(db, sid)) === 'replaced') {
        throw new HttpError(
          401,
          'replaced',
          'You were logged out because your account was used to log in on another PC. An account can only be logged in on one PC at a time.',
        );
      }
      throw new HttpError(401, 'unauthenticated', 'Please log in.');
    }
    if (s.idle) {
      await db
        .transaction()
        .execute((trx) => closeSessions(trx, { sessionId: s.sessionId }, 'inactivity'));
      reply.clearCookie(SESSION_COOKIE, cookieOptions());
      throw new HttpError(401, 'inactivity', 'You were logged out after 30 minutes of inactivity.');
    }
    if (req.headers[BACKGROUND_HEADER] !== '1') await touchSession(db, s.sessionId);
    req.auth = s;
  };
}

export function registerAuth(app: FastifyInstance) {
  app.decorateRequest('auth', null);
}
