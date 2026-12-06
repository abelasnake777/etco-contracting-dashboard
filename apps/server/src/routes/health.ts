import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { HealthResponse } from '@etco/shared';
import { ping, type Database } from '../db.js';
import type { DbStatus } from '../state.js';
import { redact } from '../config.js';

export function healthRoutes(
  app: FastifyInstance,
  deps: { db: Kysely<Database>; status: DbStatus; version: string },
) {
  app.get('/api/health', async (): Promise<HealthResponse> => {
    const { status } = deps;
    const body: HealthResponse = {
      app: 'ok',
      version: deps.version,
      db: {
        state: status.state,
        attempts: status.attempts,
        message: status.message,
        migrations: status.migrations,
      },
    };
    if (status.state === 'ready') {
      try {
        body.db.serverTime = await ping(deps.db);
      } catch (e) {
        // Connection dropped after start-up: report it; the pool reconnects on the next query.
        body.db.state = 'connecting';
        body.db.message = `Reconnecting to the database… (${redact((e as Error).message)})`;
      }
    }
    return body;
  });
}
