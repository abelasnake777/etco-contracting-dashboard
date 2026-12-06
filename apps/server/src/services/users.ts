import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import { AUTH_RULES, PIN_PATTERN, USERNAME_PATTERN, type InstallerUserRow } from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { audit, diff } from '../audit.js';
import { hashPin } from '../auth/pin.js';
import { closeSessions } from '../auth/sessions.js';

export const usernameSchema = z
  .string()
  .trim()
  .regex(USERNAME_PATTERN, 'Username must be 3–30 lowercase letters (a–z), no digits or spaces.');
export const pinSchema = z.string().regex(PIN_PATTERN, 'PIN must be exactly 4 digits.');
export const fullNameSchema = z
  .string()
  .trim()
  .min(2, 'Full name is required.')
  .max(100, 'Full name is too long.');

export const createUserSchema = z.object({
  username: usernameSchema,
  fullName: fullNameSchema,
  pin: pinSchema,
});

type Db = Kysely<Database> | Transaction<Database>;

export interface Actor {
  userId: string | null;
  sessionId: string | null;
  /** 'installer' for installer page / CLI actions. */
  via: 'member' | 'installer' | 'cli';
}

export async function createUser(
  db: Kysely<Database>,
  input: z.infer<typeof createUserSchema>,
  actor: Actor,
) {
  const data = createUserSchema.parse(input);
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('core.users')
      .select(['id', 'deleted_at'])
      .where('username', '=', data.username)
      .executeTakeFirst();
    if (existing) {
      throw new HttpError(
        409,
        'username_taken',
        existing.deleted_at
          ? `The username "${data.username}" belonged to a deleted account and can't be reused.`
          : `The username "${data.username}" is already taken.`,
      );
    }
    const row = await trx
      .insertInto('core.users')
      .values({
        username: data.username,
        full_name: data.fullName,
        pin_hash: await hashPin(data.pin),
      })
      .returning(['id', 'username', 'full_name'])
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'account.create',
      entity: 'user',
      entityId: row.id,
      after: { username: row.username, fullName: row.full_name },
      meta: { via: actor.via },
    });
    return { id: String(row.id), username: row.username, fullName: row.full_name };
  });
}

async function lockUserRow(trx: Transaction<Database>, userId: string) {
  const u = await trx
    .selectFrom('core.users')
    .selectAll()
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
  if (!u) throw new HttpError(404, 'not_found', 'Account not found.');
  return u;
}

/** Changes full name and/or PIN. Members must give their current PIN (checked by the caller). */
export async function updateUser(
  db: Kysely<Database>,
  userId: string,
  changes: { fullName?: string; pin?: string; theme?: 'light' | 'dark' },
  actor: Actor,
) {
  return db.transaction().execute(async (trx) => {
    const u = await lockUserRow(trx, userId);
    if (u.deleted_at) throw new HttpError(410, 'deleted', 'This account has been deleted.');
    const patch: Record<string, unknown> = {};
    if (changes.fullName !== undefined) patch.full_name = fullNameSchema.parse(changes.fullName);
    if (changes.pin !== undefined) patch.pin_hash = await hashPin(pinSchema.parse(changes.pin));
    if (changes.theme !== undefined) patch.theme = changes.theme;
    if (!Object.keys(patch).length) return;
    await trx
      .updateTable('core.users')
      .set({ ...patch, updated_at: sql`clock_timestamp()` })
      .where('id', '=', userId)
      .execute();
    const d = diff(
      { fullName: u.full_name, theme: u.theme },
      { fullName: patch.full_name ?? u.full_name, theme: patch.theme ?? u.theme },
    );
    // Every change is audited (Decision 26), including theme switches.
    if (d || changes.pin !== undefined) {
      await audit(trx, {
        userId: actor.userId,
        sessionId: actor.sessionId,
        action: 'account.update',
        entity: 'user',
        entityId: userId,
        before: d?.before,
        after: d?.after,
        meta: { via: actor.via, pinChanged: changes.pin !== undefined },
      });
    }
  });
}

/** Irreversible. The row stays (history + username never reused); login is disabled for good. */
export async function deleteUser(db: Kysely<Database>, userId: string, actor: Actor) {
  return db.transaction().execute(async (trx) => {
    const u = await lockUserRow(trx, userId);
    if (u.deleted_at) throw new HttpError(410, 'deleted', 'This account is already deleted.');
    await trx
      .updateTable('core.users')
      .set({
        deleted_at: sql`clock_timestamp()`,
        pin_hash: '!deleted',
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', userId)
      .execute();
    await closeSessions(trx, { userId }, 'account_deleted');
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'account.delete',
      entity: 'user',
      entityId: userId,
      before: { username: u.username, fullName: u.full_name },
      meta: { via: actor.via },
    });
  });
}

export async function unlockUser(db: Kysely<Database>, userId: string, actor: Actor) {
  return db.transaction().execute(async (trx) => {
    await lockUserRow(trx, userId);
    await trx
      .updateTable('core.users')
      .set({ locked_until: null, failed_attempts: 0 })
      .where('id', '=', userId)
      .execute();
    await audit(trx, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      action: 'account.unlock',
      entity: 'user',
      entityId: userId,
      meta: { via: actor.via },
    });
  });
}

export async function listUsersForInstaller(db: Db): Promise<InstallerUserRow[]> {
  const rows = await db
    .selectFrom('core.users as u')
    .select([
      'u.id',
      'u.username',
      'u.full_name',
      'u.locked_until',
      'u.created_at',
      'u.deleted_at',
      sql<boolean>`u.locked_until is not null and u.locked_until > now()`.as('is_locked'),
      sql<Date | null>`(select max(s.login_at) from core.sessions s where s.user_id = u.id)`.as(
        'last_login_at',
      ),
    ])
    .orderBy('u.deleted_at', (ob) => ob.nullsFirst())
    .orderBy('u.username')
    .execute();
  return rows.map((r) => ({
    id: String(r.id),
    username: r.username,
    fullName: r.full_name,
    status: r.deleted_at ? 'deleted' : r.is_locked ? 'locked' : 'active',
    lockedUntil: r.locked_until ? new Date(r.locked_until).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
    deletedAt: r.deleted_at ? new Date(r.deleted_at).toISOString() : null,
  }));
}

export { AUTH_RULES };
