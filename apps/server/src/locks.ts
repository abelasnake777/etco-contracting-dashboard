import { sql, type Kysely, type Transaction } from 'kysely';
import type { LockInfo } from '@etco/shared';
import type { Database } from './db.js';
import { HttpError } from './errors.js';
import { audit } from './audit.js';

type Db = Kysely<Database> | Transaction<Database>;

/** A lock without a heartbeat for this long is considered abandoned (A-4). */
export const LOCK_TTL_SECONDS = 60;
const TTL = sql.raw(`interval '${LOCK_TTL_SECONDS} seconds'`);

export const formResource = (serviceId: string | number) => `form:${serviceId}`;
export const recordResource = (recordId: string | number) => `record:${recordId}`;

export interface SessionRef {
  userId: string;
  sessionId: string;
}

/**
 * Takes an exclusive lock. Atomic: INSERT … ON CONFLICT only takes over a lock whose
 * heartbeat has expired, so two people can never hold the same lock.
 * Re-acquiring your own lock just refreshes it.
 */
export async function acquireLock(
  db: Kysely<Database>,
  resource: string,
  who: SessionRef,
): Promise<LockInfo> {
  return db.transaction().execute(async (trx) => {
    const row = await sql<{ session_id: string }>`
      insert into core.record_locks (resource, user_id, session_id)
      values (${resource}, ${who.userId}, ${who.sessionId})
      on conflict (resource) do update
        set user_id = excluded.user_id, session_id = excluded.session_id,
            acquired_at = case when core.record_locks.session_id = excluded.session_id
                               then core.record_locks.acquired_at else clock_timestamp() end,
            heartbeat_at = clock_timestamp()
        where core.record_locks.session_id = excluded.session_id
           or core.record_locks.heartbeat_at < now() - ${TTL}
      returning session_id`.execute(trx);
    if (!row.rows.length) {
      const holder = await lockHolder(trx, resource, who.sessionId);
      throw new HttpError(
        423,
        'locked',
        `${holder?.userName ?? 'Someone'} is editing this right now. Try again when they finish.`,
        {
          lock: holder,
        },
      );
    }
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'lock.acquire',
      entity: 'lock',
      entityId: resource,
    });
    return (await lockHolder(trx, resource, who.sessionId))!;
  });
}

export async function releaseLock(
  db: Kysely<Database>,
  resource: string,
  who: SessionRef,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const r = await trx
      .deleteFrom('core.record_locks')
      .where('resource', '=', resource)
      .where('session_id', '=', who.sessionId)
      .executeTakeFirst();
    if (Number(r.numDeletedRows) > 0) {
      await audit(trx, {
        userId: who.userId,
        sessionId: who.sessionId,
        action: 'lock.release',
        entity: 'lock',
        entityId: resource,
      });
    }
  });
}

/** Renews every lock this session holds (called every ~5 s by the web app while editing). */
export async function heartbeatLocks(db: Db, sessionId: string): Promise<string[]> {
  const rows = await db
    .updateTable('core.record_locks')
    .set({ heartbeat_at: sql`clock_timestamp()` })
    .where('session_id', '=', sessionId)
    .returning('resource')
    .execute();
  return rows.map((r) => r.resource);
}

/** Current live holder (expired locks count as free). */
export async function lockHolder(
  db: Db,
  resource: string,
  mySessionId?: string,
): Promise<LockInfo | null> {
  const r = await db
    .selectFrom('core.record_locks as l')
    .innerJoin('core.users as u', 'u.id', 'l.user_id')
    .select(['l.resource', 'l.user_id', 'u.full_name', 'l.session_id', 'l.acquired_at'])
    .where('l.resource', '=', resource)
    .where('l.heartbeat_at', '>=', sql<Date>`now() - ${TTL}`)
    .executeTakeFirst();
  if (!r) return null;
  return {
    resource: r.resource,
    userId: String(r.user_id),
    userName: r.full_name,
    sessionId: r.session_id,
    acquiredAt: new Date(r.acquired_at).toISOString(),
    mine: r.session_id === mySessionId,
  };
}

/** Inside a write transaction: refuse unless the caller holds a live lock (row locked until commit). */
export async function assertLockHeld(
  trx: Transaction<Database>,
  resource: string,
  who: SessionRef,
): Promise<void> {
  const r = await trx
    .selectFrom('core.record_locks')
    .select(['session_id'])
    .where('resource', '=', resource)
    .where('heartbeat_at', '>=', sql<Date>`now() - ${TTL}`)
    .forUpdate()
    .executeTakeFirst();
  if (!r || r.session_id !== who.sessionId) {
    throw new HttpError(
      409,
      'lock_required',
      'Your edit lock has expired or was never taken. Click Edit again; your changes were not saved.',
    );
  }
}
