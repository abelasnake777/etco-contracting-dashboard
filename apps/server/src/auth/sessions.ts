import { sql, type Kysely, type Transaction } from 'kysely';
import { AUTH_RULES } from '@etco/shared';
import type { Database } from '../db.js';
import { audit } from '../audit.js';

type Db = Kysely<Database> | Transaction<Database>;
export type LogoutReason = 'manual' | 'inactivity' | 'account_deleted' | 'expired' | 'replaced';

const INACTIVITY = sql.raw(`interval '${AUTH_RULES.inactivityMinutes} minutes'`);

/**
 * Closes open sessions (by session or by user), releases their record locks and
 * presence, and audits each logout. Safe to run concurrently from several PCs:
 * the UPDATE … RETURNING only returns rows this call actually closed.
 */
export async function closeSessions(
  db: Db,
  where: { sessionId?: string; userId?: string },
  reason: LogoutReason,
): Promise<number> {
  let q = db
    .updateTable('core.sessions')
    .set({ logout_at: sql`clock_timestamp()`, logout_reason: reason })
    .where('logout_at', 'is', null);
  if (where.sessionId) q = q.where('id', '=', where.sessionId);
  if (where.userId) q = q.where('user_id', '=', where.userId);
  const closed = await q.returning(['id', 'user_id', 'login_at']).execute();
  for (const s of closed) {
    await db.deleteFrom('core.record_locks').where('session_id', '=', s.id).execute();
    await db.deleteFrom('core.presence').where('session_id', '=', s.id).execute();
    await audit(db, {
      userId: String(s.user_id),
      sessionId: s.id,
      action: reason === 'manual' ? 'logout' : `logout.${reason}`,
      entity: 'session',
      entityId: s.id,
      meta: { reason, loginAt: new Date(s.login_at).toISOString() },
    });
  }
  return closed.length;
}

/** Closes every session idle for more than 30 minutes (run every minute by each PC). */
export async function sweepInactiveSessions(db: Kysely<Database>): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const ids = await trx
      .selectFrom('core.sessions')
      .select('id')
      .where('logout_at', 'is', null)
      .where('last_seen_at', '<', sql<Date>`now() - ${INACTIVITY}`)
      .forUpdate()
      .skipLocked()
      .execute();
    let n = 0;
    for (const { id } of ids) n += await closeSessions(trx, { sessionId: id }, 'inactivity');
    return n;
  });
}

export interface SessionUser {
  sessionId: string;
  loginAt: Date;
  lastSeenAt: Date;
  idle: boolean;
  user: {
    id: string;
    username: string;
    fullName: string;
    theme: 'light' | 'dark';
    deleted: boolean;
  };
}

export async function findSession(db: Db, sessionId: string): Promise<SessionUser | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const r = await db
    .selectFrom('core.sessions as s')
    .innerJoin('core.users as u', 'u.id', 's.user_id')
    .select([
      's.id',
      's.login_at',
      's.last_seen_at',
      'u.id as user_id',
      'u.username',
      'u.full_name',
      'u.theme',
      'u.deleted_at',
      sql<boolean>`s.last_seen_at < now() - ${INACTIVITY}`.as('idle'),
    ])
    .where('s.id', '=', sessionId)
    .where('s.logout_at', 'is', null)
    .executeTakeFirst();
  if (!r) return null;
  return {
    sessionId: r.id,
    loginAt: r.login_at,
    lastSeenAt: r.last_seen_at,
    idle: r.idle,
    user: {
      id: String(r.user_id),
      username: r.username,
      fullName: r.full_name,
      theme: r.theme,
      deleted: !!r.deleted_at,
    },
  };
}

/** Why a (now closed) session ended, so the old PC can be told the reason. */
export async function closedReason(db: Db, sessionId: string): Promise<LogoutReason | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const r = await db
    .selectFrom('core.sessions')
    .select('logout_reason')
    .where('id', '=', sessionId)
    .where('logout_at', 'is not', null)
    .executeTakeFirst();
  return (r?.logout_reason as LogoutReason | undefined) ?? null;
}

export async function touchSession(db: Db, sessionId: string) {
  await db
    .updateTable('core.sessions')
    .set({ last_seen_at: sql`clock_timestamp()` })
    .where('id', '=', sessionId)
    .where('logout_at', 'is', null)
    .execute();
}
