import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { Kysely } from 'kysely';
import type { Database } from './db.js';
import type { DbStatus } from './state.js';
import { registerErrorHandler, HttpError } from './errors.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/account.js';
import { installerRoutes } from './routes/installer.js';
import { workspaceRoutes } from './routes/workspace.js';
import { insightRoutes } from './routes/insights.js';
import { exportRoutes } from './routes/exports.js';
import { systemRoutes } from './routes/system.js';
import { makeRequireAuth, registerAuth } from './auth/plugin.js';

export interface AppDeps {
  db: Kysely<Database>;
  status: DbStatus;
  version: string;
  webDist?: string;
  installerKey?: string;
  /** Folder for backups on this PC (Docker volume ./backups). */
  backupDir?: string;
  /** GitHub "owner/repo" to look for new releases in; 'off' (default) disables. */
  updateCheckRepo?: string;
  fetcher?: typeof fetch;
  logger?: boolean;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      deps.logger === false
        ? false
        : {
            level: process.env.LOG_LEVEL ?? 'info',
            redact: ['req.headers.cookie', 'req.headers["x-installer-key"]'],
          },
    trustProxy: false,
    bodyLimit: 1_048_576,
  });
  registerErrorHandler(app);
  await app.register(fastifyCookie);
  registerAuth(app);

  healthRoutes(app, deps);

  // Every other API call needs the database to be ready (it may still be waking up).
  app.addHook('onRequest', async (req) => {
    if (
      req.url.startsWith('/api/') &&
      !req.url.startsWith('/api/health') &&
      deps.status.state !== 'ready'
    ) {
      throw new HttpError(
        503,
        'db_not_ready',
        'The shared database is still waking up. Please wait a moment.',
      );
    }
  });

  const requireAuth = makeRequireAuth(deps.db);
  authRoutes(app, { db: deps.db, requireAuth });
  accountRoutes(app, { db: deps.db, requireAuth });
  installerRoutes(app, { db: deps.db, installerKey: deps.installerKey });
  workspaceRoutes(app, { db: deps.db, requireAuth });
  insightRoutes(app, { db: deps.db, requireAuth });
  systemRoutes(app, {
    requireAuth,
    version: deps.version,
    repo: deps.updateCheckRepo ?? 'off',
    fetcher: deps.fetcher,
  });
  exportRoutes(app, {
    db: deps.db,
    requireAuth,
    webDist: deps.webDist,
    backupDir: deps.backupDir ?? './backups',
    version: deps.version,
  });

  // Serve the built React app from the same origin (production / Docker).
  if (deps.webDist && existsSync(path.join(deps.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: path.resolve(deps.webDist), wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/'))
        return reply.code(404).send({ error: 'not_found', message: 'Not found' });
      // A missing script/style/image must 404, not get index.html (that shows a blank page).
      const pathOnly = req.url.split('?')[0]!;
      if (pathOnly.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(pathOnly)) {
        return reply.code(404).send('Not found');
      }
      return reply.sendFile('index.html');
    });
  }
  return app;
}
