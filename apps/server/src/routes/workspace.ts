import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db.js';
import {
  acquireLock,
  formResource,
  heartbeatLocks,
  lockHolder,
  releaseLock,
  type SessionRef,
} from '../locks.js';
import * as forms from '../forms/service.js';
import * as records from '../records/service.js';
import * as providers from '../services/providers.js';

/**
 * Phase 2 + 3 API: locks, form builder, records, providers, currencies.
 * Every route needs a logged-in member.
 */
export function workspaceRoutes(
  app: FastifyInstance,
  deps: { db: Kysely<Database>; requireAuth: preHandlerHookHandler },
) {
  const { db, requireAuth } = deps;
  const who = (req: FastifyRequest): SessionRef => ({
    userId: req.auth!.user.id,
    sessionId: req.auth!.sessionId,
  });
  const actor = (req: FastifyRequest): forms.Actor => who(req);
  const id = z.string().regex(/^\d+$/, 'Bad id');
  const pid = (req: FastifyRequest) => id.parse((req.params as { id: string }).id);
  const auth = { preHandler: requireAuth };

  // ───── locks (record:<id> / form:<serviceId>) ─────
  const resourceSchema = z.string().regex(/^(record|form):\d+$/, 'Unknown lock');
  app.post('/api/locks', auth, async (req) => {
    const { resource } = z.object({ resource: resourceSchema }).parse(req.body);
    return { lock: await acquireLock(db, resource, who(req)) };
  });
  app.post('/api/locks/release', auth, async (req) => {
    const { resource } = z.object({ resource: resourceSchema }).parse(req.body);
    await releaseLock(db, resource, who(req));
    return { ok: true };
  });
  // Sent by the browser when a tab closes (navigator.sendBeacon, text/plain body).
  app.post('/api/locks/release-beacon', auth, async (req) => {
    const resource = resourceSchema.safeParse(String(req.body ?? '').trim());
    if (resource.success) await releaseLock(db, resource.data, who(req));
    return { ok: true };
  });
  app.post('/api/locks/heartbeat', auth, async (req) => ({
    held: await heartbeatLocks(db, req.auth!.sessionId),
  }));
  app.get('/api/locks', auth, async (req) => {
    const { resource } = z.object({ resource: resourceSchema }).parse(req.query);
    return { lock: await lockHolder(db, resource, req.auth!.sessionId) };
  });

  // ───── services & form definitions ─────
  app.get('/api/services', auth, async () => ({ services: await forms.listServices(db) }));
  app.post('/api/services', auth, async (req) => {
    const { name } = z.object({ name: z.string() }).parse(req.body);
    return { id: await forms.createService(db, actor(req), { name }) };
  });
  app.get('/api/services/:id', auth, async (req) => {
    const serviceId = pid(req);
    const { def } = await forms.loadService(db, serviceId, { withDataFlags: true });
    return {
      service: def,
      lock: await lockHolder(db, formResource(serviceId), req.auth!.sessionId),
    };
  });
  app.patch('/api/services/:id', auth, async (req) => {
    const body = z
      .object({ name: z.string().optional(), archived: z.boolean().optional() })
      .parse(req.body);
    await forms.updateService(db, actor(req), pid(req), body);
    return { ok: true };
  });
  app.post('/api/services/:id/processes', auth, async (req) => {
    const { name } = z.object({ name: z.string() }).parse(req.body);
    return { id: await forms.createProcess(db, actor(req), pid(req), { name }) };
  });
  app.post('/api/services/:id/processes/order', auth, async (req) => {
    const { ids } = z.object({ ids: z.array(id) }).parse(req.body);
    await forms.reorderProcesses(db, actor(req), pid(req), ids);
    return { ok: true };
  });
  app.patch('/api/processes/:id', auth, async (req) => {
    const body = z
      .object({ name: z.string().optional(), archived: z.boolean().optional() })
      .parse(req.body);
    await forms.updateProcess(db, actor(req), pid(req), body);
    return { ok: true };
  });
  app.post('/api/processes/:id/order', auth, async (req) => {
    const body = z
      .object({
        items: z.array(z.object({ kind: z.enum(['field', 'group']), id })),
        groupId: id.optional(),
      })
      .parse(req.body);
    await forms.reorderItems(db, actor(req), pid(req), body.items, body.groupId);
    return { ok: true };
  });
  const visibility = z
    .object({
      field: z.string(),
      op: z.enum(['eq', 'includes', 'truthy']),
      value: z.string().optional(),
    })
    .nullable();
  app.post('/api/processes/:id/groups', auth, async (req) => {
    const body = z
      .object({
        label: z.string(),
        visibility: visibility.optional(),
        helpText: z.string().max(300).nullable().optional(),
      })
      .parse(req.body);
    return { id: await forms.createGroup(db, actor(req), pid(req), body) };
  });
  app.patch('/api/groups/:id', auth, async (req) => {
    const body = z
      .object({
        label: z.string().optional(),
        visibility: visibility.optional(),
        helpText: z.string().max(300).nullable().optional(),
        archived: z.boolean().optional(),
      })
      .parse(req.body);
    await forms.updateGroup(db, actor(req), pid(req), body);
    return { ok: true };
  });
  app.post('/api/processes/:id/fields', auth, async (req) => ({
    id: await forms.createField(db, actor(req), pid(req), forms.fieldInputSchema.parse(req.body)),
  }));
  app.patch('/api/fields/:id', auth, async (req) => {
    await forms.updateField(db, actor(req), pid(req), forms.fieldPatchSchema.parse(req.body));
    return { ok: true };
  });
  app.post('/api/fields/:id/archive', auth, async (req) => {
    const { reason } = z
      .object({ reason: z.string().trim().max(300).optional() })
      .parse(req.body ?? {});
    return forms.archiveField(db, actor(req), pid(req), reason);
  });
  app.post('/api/fields/:id/restore', auth, async (req) => {
    await forms.restoreField(db, actor(req), pid(req));
    return { ok: true };
  });

  // ───── archive requests (unanimous approval, Decision 18) ─────
  app.get('/api/archive-requests', auth, async (req) => ({
    requests: await forms.listArchiveRequests(db, req.auth!.user.id),
  }));
  app.post('/api/archive-requests/:id/vote', auth, async (req) => {
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    return { status: await forms.voteArchive(db, actor(req), pid(req), approve) };
  });
  app.post('/api/archive-requests/:id/cancel', auth, async (req) => {
    await forms.cancelArchiveRequest(db, actor(req), pid(req));
    return { ok: true };
  });

  // ───── records ─────
  /** Every reference number in the system, for reference pickers (SPEC §4.5). */
  app.get('/api/references', auth, async () => ({
    references: await records.listReferences(db),
  }));
  app.get('/api/records', auth, async (req) => {
    const q = z
      .object({
        serviceId: id.optional(),
        search: z.string().max(100).optional(),
        status: z.string().optional(),
      })
      .parse(req.query);
    return { records: await records.listRecords(db, q) };
  });
  app.post('/api/records', auth, async (req) => {
    const body = z.object({ serviceId: id, name: z.string() }).parse(req.body);
    return { id: await records.createRecord(db, who(req), body.serviceId, body.name) };
  });
  app.get('/api/records/:id', auth, async (req) => ({
    record: await records.getRecord(db, pid(req), req.auth!.sessionId),
  }));
  app.put('/api/records/:id', auth, async (req) =>
    records.saveRecord(db, who(req), pid(req), req.body),
  );
  app.get('/api/records/:id/history', auth, async (req) => ({
    history: await records.recordHistory(db, pid(req)),
  }));

  // ───── providers & currencies ─────
  app.get('/api/providers', auth, async (req) => {
    const { all } = z.object({ all: z.enum(['0', '1']).optional() }).parse(req.query);
    return { providers: await providers.listProviders(db, { includeArchived: all === '1' }) };
  });
  app.post('/api/providers', auth, async (req) => ({
    id: await providers.createProvider(db, who(req), req.body),
  }));
  app.patch('/api/providers/:id', auth, async (req) => {
    await providers.updateProvider(db, who(req), pid(req), req.body);
    return { ok: true };
  });
  app.get('/api/currencies', auth, async () => ({
    currencies: await providers.listCurrencies(db),
  }));
  app.post('/api/currencies', auth, async (req) => {
    await providers.addCurrency(db, who(req), req.body);
    return { ok: true };
  });
}
