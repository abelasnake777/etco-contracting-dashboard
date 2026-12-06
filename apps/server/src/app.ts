import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { Kysely } from 'kysely';
import type { Database } from './db.js';
import type { DbStatus } from './state.js';
import { healthRoutes } from './routes/health.js';

export interface AppDeps {
  db: Kysely<Database>;
  status: DbStatus;
  version: string;
  webDist?: string;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      redact: ['req.headers.cookie', 'req.headers.authorization'],
    },
    trustProxy: false,
  });

  healthRoutes(app, deps);

  // Serve the built React app from the same origin (production / Docker).
  if (deps.webDist && existsSync(path.join(deps.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: path.resolve(deps.webDist), wildcard: false });
    // SPA fallback: unknown non-API routes return index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
