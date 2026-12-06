import { timingSafeEqual, createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import {
  createUser,
  createUserSchema,
  deleteUser,
  fullNameSchema,
  listUsersForInstaller,
  pinSchema,
  unlockUser,
  updateUser,
  type Actor,
} from '../services/users.js';

const INSTALLER: Actor = { userId: null, sessionId: null, via: 'installer' };
const idParam = z.object({ id: z.string().regex(/^\d+$/) });

/**
 * Installer-only account management, unlocked by INSTALLER_KEY from .env
 * (Decision 20 / A-2). Disabled entirely when INSTALLER_KEY is not set on this PC.
 */
export function installerRoutes(
  app: FastifyInstance,
  deps: { db: Kysely<Database>; installerKey?: string },
) {
  const { db } = deps;
  const key = deps.installerKey?.trim();
  const failures: number[] = [];

  function check(req: FastifyRequest) {
    if (!key)
      throw new HttpError(
        404,
        'installer_disabled',
        'The installer page is not enabled on this PC (INSTALLER_KEY is not set in .env).',
      );
    const now = Date.now();
    while (failures.length && failures[0]! < now - 5 * 60_000) failures.shift();
    if (failures.length >= 10)
      throw new HttpError(
        429,
        'too_many_attempts',
        'Too many wrong installer keys. Wait 5 minutes.',
      );
    const given = String(req.headers['x-installer-key'] ?? '');
    const h = (s: string) => createHash('sha256').update(s).digest();
    if (!timingSafeEqual(h(given), h(key))) {
      failures.push(now);
      throw new HttpError(403, 'wrong_installer_key', 'Wrong installer key.');
    }
  }

  app.get('/api/installer/status', async () => ({ enabled: Boolean(key) }));

  app.get('/api/installer/users', async (req) => {
    check(req);
    return listUsersForInstaller(db);
  });

  app.post('/api/installer/users', async (req) => {
    check(req);
    return createUser(db, createUserSchema.parse(req.body), INSTALLER);
  });

  app.patch('/api/installer/users/:id', async (req) => {
    check(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({ fullName: fullNameSchema.optional(), pin: pinSchema.optional() })
      .parse(req.body);
    await updateUser(db, id, body, INSTALLER);
    return { ok: true };
  });

  app.post('/api/installer/users/:id/unlock', async (req) => {
    check(req);
    await unlockUser(db, idParam.parse(req.params).id, INSTALLER);
    return { ok: true };
  });

  app.delete('/api/installer/users/:id', async (req) => {
    check(req);
    await deleteUser(db, idParam.parse(req.params).id, INSTALLER);
    return { ok: true };
  });
}
