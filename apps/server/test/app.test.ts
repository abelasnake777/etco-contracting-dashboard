import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import { buildApp } from '../src/app.js';
import { DbStatus } from '../src/state.js';
import type { Database } from '../src/db.js';

const webDist = path.resolve(import.meta.dirname, '../../web/dist');

describe('serving the web app', () => {
  it('returns index.html for app routes but 404 for missing files', async () => {
    const status = new DbStatus();
    status.set('ready');
    const app = await buildApp({
      db: {} as Kysely<Database>,
      status,
      version: 't',
      webDist,
      logger: false,
    });
    const page = await app.inject({ method: 'GET', url: '/account' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<div id="root">');
    expect((await app.inject({ method: 'GET', url: '/assets/missing-123.js' })).statusCode).toBe(
      404,
    );
    expect((await app.inject({ method: 'GET', url: '/api/nope' })).statusCode).toBe(404);
    await app.close();
  });
});
