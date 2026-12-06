import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { ApiError } from '@etco/shared';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      const body: ApiError = { error: err.code, message: err.message, details: err.details };
      return reply.code(err.status).send(body);
    }
    if (err instanceof ZodError) {
      const body: ApiError = {
        error: 'validation',
        // Our own messages are full sentences; zod's short defaults ("Invalid", "Required")
        // get the field path so the user can tell what is wrong.
        message: [
          ...new Set(
            err.issues.map((i) =>
              /^(Invalid|Required|Expected|Number must|String must)/.test(i.message) &&
              i.path.length
                ? `${i.path.join(' › ')}: ${i.message}`
                : i.message,
            ),
          ),
        ].join('; '),
        details: {
          issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      };
      return reply.code(400).send(body);
    }
    // Postgres unique violation that escaped an explicit check.
    if ((err as { code?: string }).code === '23505') {
      return reply.code(409).send({ error: 'conflict', message: 'That value already exists.' });
    }
    req.log.error(err);
    return reply
      .code(500)
      .send({ error: 'internal', message: 'Something went wrong on the local server.' });
  });
}
