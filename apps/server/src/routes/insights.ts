import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db.js';
import type { SessionRef } from '../locks.js';
import * as collab from '../collab.js';
import * as reports from '../reports/run.js';
import { listRecords } from '../records/service.js';

/** Phase 4 (presence, notes, flags, activity) and Phase 5 (reports, dashboard) API. */
export function insightRoutes(
  app: FastifyInstance,
  deps: { db: Kysely<Database>; requireAuth: preHandlerHookHandler },
) {
  const { db, requireAuth } = deps;
  const who = (req: FastifyRequest): SessionRef => ({
    userId: req.auth!.user.id,
    sessionId: req.auth!.sessionId,
  });
  const id = z.string().regex(/^\d+$/, 'Bad id');
  const pid = (req: FastifyRequest) => id.parse((req.params as { id: string }).id);
  const auth = { preHandler: requireAuth };

  // presence — the heartbeat is a background call (doesn't count as activity)
  app.post('/api/presence', auth, async (req) => {
    const { location } = z.object({ location: z.string() }).parse(req.body);
    await collab.heartbeatPresence(db, who(req), location);
    return { online: await collab.listPresence(db) };
  });
  app.get('/api/presence', auth, async () => ({ online: await collab.listPresence(db) }));

  // notes & flags
  app.get('/api/records/:id/notes', auth, async (req) => {
    const r = pid(req);
    return { notes: await collab.listNotes(db, r), flags: await collab.listFlags(db, r) };
  });
  app.post('/api/records/:id/notes', auth, async (req) => ({
    id: await collab.addNote(db, who(req), pid(req), req.body),
  }));
  app.post('/api/records/:id/flags', auth, async (req) => ({
    id: await collab.raiseFlag(db, who(req), pid(req), req.body),
  }));
  app.post('/api/flags/:id/resolve', auth, async (req) => {
    const { resolution } = z
      .object({ resolution: z.string().nullable().optional() })
      .parse(req.body ?? {});
    await collab.resolveFlag(db, who(req), pid(req), resolution ?? null);
    return { ok: true };
  });

  // activity
  app.get('/api/activity', auth, async (req) => collab.listActivity(db, req.query));
  app.get('/api/members', auth, async () => {
    const rows = await db
      .selectFrom('core.users')
      .select(['id', 'full_name', 'deleted_at'])
      .orderBy('full_name')
      .execute();
    return {
      members: rows.map((r) => ({
        id: String(r.id),
        fullName: r.full_name,
        deleted: !!r.deleted_at,
      })),
    };
  });

  // dashboard (Decision 43): figures + activity + who's online + notes/flags + incomplete
  app.post('/api/dashboard', auth, async (req) => {
    const filters = req.body ?? {};
    const [result, online, flags, notes, activity, incomplete] = await Promise.all([
      reports.runReport(db, filters),
      collab.listPresence(db),
      collab.openFlags(db, 20),
      collab.recentNotes(db, 8),
      collab.listActivity(db, { limit: 15 }),
      listRecords(db, { status: 'draft' }),
    ]);
    const { records: _records, ...rest } = result;
    return {
      result: { ...rest, records: [] },
      online,
      flags,
      notes,
      activity: activity.rows,
      incomplete: incomplete.slice(0, 15),
    };
  });

  // reports
  app.post('/api/reports/run', auth, async (req) => reports.runReport(db, req.body ?? {}));
  app.get('/api/reports', auth, async () => ({ reports: await reports.listReports(db) }));
  app.get('/api/reports/:id', auth, async (req) => ({
    report: await reports.getReport(db, pid(req)),
  }));
  app.post('/api/reports', auth, async (req) => ({
    id: await reports.createReport(db, who(req), req.body),
  }));
  app.put('/api/reports/:id', auth, async (req) => ({
    version: await reports.updateReport(db, who(req), pid(req), req.body),
  }));

  // named periods
  app.get('/api/periods', auth, async () => ({ periods: await reports.listPeriods(db) }));
  app.post('/api/periods', auth, async (req) => ({
    id: await reports.addPeriod(db, who(req), req.body),
  }));
  app.delete('/api/periods/:id', auth, async (req) => {
    await reports.deletePeriod(db, who(req), pid(req));
    return { ok: true };
  });
}
