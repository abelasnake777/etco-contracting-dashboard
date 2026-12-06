import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { AuditEntry } from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { verifyPin } from '../auth/pin.js';
import { SESSION_COOKIE, cookieOptions } from '../auth/plugin.js';
import {
  deleteUser,
  fullNameSchema,
  pinSchema,
  updateUser,
  type Actor,
} from '../services/users.js';

const updateSchema = z.object({
  fullName: fullNameSchema.optional(),
  newPin: pinSchema.optional(),
  currentPin: z.string().optional(),
  theme: z.enum(['light', 'dark']).optional(),
});
const deleteSchema = z.object({ pin: z.string(), confirmUsername: z.string() });

export function accountRoutes(
  app: FastifyInstance,
  deps: { db: Kysely<Database>; requireAuth: preHandlerHookHandler },
) {
  const { db, requireAuth } = deps;
  const actorOf = (req: { auth: { user: { id: string }; sessionId: string } | null }): Actor => ({
    userId: req.auth!.user.id,
    sessionId: req.auth!.sessionId,
    via: 'member',
  });

  async function checkPin(userId: string, pin: string | undefined) {
    const u = await db
      .selectFrom('core.users')
      .select('pin_hash')
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!pin || !(await verifyPin(pin, u?.pin_hash))) {
      throw new HttpError(403, 'wrong_pin', 'Your current PIN is not correct.');
    }
  }

  app.patch('/api/account', { preHandler: requireAuth }, async (req) => {
    const body = updateSchema.parse(req.body);
    const me = req.auth!.user.id;
    // Name and PIN changes need the current PIN; the theme preference doesn't.
    if (body.fullName !== undefined || body.newPin !== undefined)
      await checkPin(me, body.currentPin);
    await updateUser(
      db,
      me,
      { fullName: body.fullName, pin: body.newPin, theme: body.theme },
      actorOf(req),
    );
    return { ok: true };
  });

  app.delete('/api/account', { preHandler: requireAuth }, async (req, reply) => {
    const body = deleteSchema.parse(req.body);
    const me = req.auth!.user;
    if (body.confirmUsername.trim() !== me.username) {
      throw new HttpError(400, 'confirm_mismatch', 'Type your username exactly to confirm.');
    }
    await checkPin(me.id, body.pin);
    await deleteUser(db, me.id, actorOf(req));
    reply.clearCookie(SESSION_COOKIE, cookieOptions());
    return { ok: true };
  });

  /** The member's own recent actions, including login/logout times. */
  app.get(
    '/api/account/activity',
    { preHandler: requireAuth },
    async (req): Promise<AuditEntry[]> => {
      const rows = await db
        .selectFrom('core.audit_log as a')
        .leftJoin('core.users as u', 'u.id', 'a.user_id')
        .select([
          'a.id',
          'a.at',
          'a.action',
          'a.entity',
          'a.entity_id',
          'a.user_id',
          'u.full_name',
          'a.before',
          'a.after',
          'a.meta',
        ])
        .where('a.user_id', '=', req.auth!.user.id)
        .orderBy('a.id', 'desc')
        .limit(50)
        .execute();
      return rows.map((r) => ({
        id: String(r.id),
        at: new Date(r.at).toISOString(),
        action: r.action,
        entity: r.entity,
        entityId: r.entity_id,
        userId: r.user_id ? String(r.user_id) : null,
        userName: r.full_name,
        before: r.before,
        after: r.after,
        meta: r.meta,
      }));
    },
  );
}
