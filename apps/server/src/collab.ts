import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { ActivityRow, FlagRow, NoteRow, PresenceRow } from '@etco/shared';
import type { Database } from './db.js';
import { HttpError } from './errors.js';
import { audit } from './audit.js';
import type { SessionRef } from './locks.js';

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Presence older than this is "gone" (heartbeat every ~5 s). */
export const PRESENCE_TTL_SECONDS = 30;

// ───────────── presence (SPEC §7.1) ─────────────

const locationSchema = z
  .string()
  .max(200)
  .regex(/^\/[a-z0-9/_-]*$/i, 'Bad location');

export async function heartbeatPresence(db: Kysely<Database>, who: SessionRef, location: string) {
  const loc = locationSchema.parse(location);
  await db
    .insertInto('core.presence')
    .values({ session_id: who.sessionId, user_id: who.userId, location: loc })
    .onConflict((oc) =>
      oc.column('session_id').doUpdateSet({
        location: loc,
        heartbeat_at: sql`clock_timestamp()`,
      }),
    )
    .execute();
}

async function locationLabels(db: Kysely<Database>, locs: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const recIds = [
    ...new Set(locs.map((l) => /^\/records\/(\d+)/.exec(l)?.[1]).filter(Boolean)),
  ] as string[];
  const svcIds = [
    ...new Set(locs.map((l) => /^\/services\/(\d+)/.exec(l)?.[1]).filter(Boolean)),
  ] as string[];
  const recs = recIds.length
    ? await db
        .selectFrom('core.records')
        .select(['id', 'record_code', 'name'])
        .where('id', 'in', recIds)
        .execute()
    : [];
  const svcs = svcIds.length
    ? await db
        .selectFrom('core.services')
        .select(['id', 'name'])
        .where('id', 'in', svcIds)
        .execute()
    : [];
  const fixed: Record<string, string> = {
    '/': 'Dashboard',
    '/records': 'Records',
    '/services': 'Services & Forms',
    '/providers': 'Providers',
    '/reports': 'Reports',
    '/activity': 'Activity',
    '/account': 'Account',
  };
  for (const l of locs) {
    const r = /^\/records\/(\d+)/.exec(l);
    const s = /^\/services\/(\d+)/.exec(l);
    const rep = /^\/reports\//.test(l);
    if (r) {
      const x = recs.find((y) => String(y.id) === r[1]);
      out.set(l, x ? `${x.record_code} · ${x.name}` : 'A record');
    } else if (s)
      out.set(l, `Form: ${svcs.find((y) => String(y.id) === s[1])?.name ?? 'a service'}`);
    else if (rep) out.set(l, 'Reports');
    else out.set(l, fixed[l] ?? l);
  }
  return out;
}

export async function listPresence(db: Kysely<Database>): Promise<PresenceRow[]> {
  const rows = await db
    .selectFrom('core.presence as p')
    .innerJoin('core.sessions as s', 's.id', 'p.session_id')
    .innerJoin('core.users as u', 'u.id', 'p.user_id')
    .select([
      'p.user_id',
      'u.full_name',
      'p.location',
      's.login_at',
      'p.heartbeat_at',
      'p.session_id',
    ])
    .where('s.logout_at', 'is', null)
    .where(
      'p.heartbeat_at',
      '>=',
      sql<Date>`now() - ${sql.raw(`interval '${PRESENCE_TTL_SECONDS} seconds'`)}`,
    )
    .orderBy('u.full_name')
    .execute();
  const locks = await db
    .selectFrom('core.record_locks')
    .select(['session_id', 'resource'])
    .where('heartbeat_at', '>=', sql<Date>`now() - interval '60 seconds'`)
    .execute();
  const labels = await locationLabels(db, [
    ...rows.map((r) => r.location),
    ...locks.map((l) =>
      l.resource.replace(/^record:/, '/records/').replace(/^form:/, '/services/'),
    ),
  ]);
  return rows.map((r) => {
    const lock = locks.find((l) => l.session_id === r.session_id);
    const lockLoc = lock?.resource.replace(/^record:/, '/records/').replace(/^form:/, '/services/');
    return {
      userId: String(r.user_id),
      userName: r.full_name,
      location: r.location,
      locationLabel: labels.get(r.location) ?? r.location,
      since: iso(r.login_at)!,
      lastSeen: iso(r.heartbeat_at)!,
      editing: lockLoc ? (labels.get(lockLoc) ?? lockLoc) : null,
    };
  });
}

// ───────────── notes & flags (SPEC §7.3) ─────────────

async function assertRecordField(db: Kysely<Database>, recordId: string, fieldId: string | null) {
  const rec = await db
    .selectFrom('core.records')
    .select(['service_id'])
    .where('id', '=', recordId)
    .executeTakeFirst();
  if (!rec) throw new HttpError(404, 'not_found', 'Record not found.');
  if (fieldId) {
    const f = await db
      .selectFrom('core.fields as f')
      .innerJoin('core.processes as p', 'p.id', 'f.process_id')
      .select('f.id')
      .where('f.id', '=', fieldId)
      .where('p.service_id', '=', rec.service_id)
      .executeTakeFirst();
    if (!f) throw new HttpError(400, 'validation', 'That field is not part of this record.');
  }
}

export const noteSchema = z.object({
  body: z.string().trim().min(1, 'Write something first.').max(4000),
  fieldId: z.string().regex(/^\d+$/).nullable().optional(),
  parentId: z.string().regex(/^\d+$/).nullable().optional(),
});

export async function listNotes(db: Kysely<Database>, recordId: string): Promise<NoteRow[]> {
  const rows = await db
    .selectFrom('core.notes as n')
    .innerJoin('core.users as u', 'u.id', 'n.author_id')
    .leftJoin('core.fields as f', 'f.id', 'n.field_id')
    .select([
      'n.id',
      'n.record_id',
      'n.field_id',
      'f.label as field_label',
      'n.parent_id',
      'n.body',
      'u.full_name',
      'u.deleted_at',
      'n.created_at',
    ])
    .where('n.record_id', '=', recordId)
    .orderBy('n.id')
    .execute();
  return rows.map((r) => ({
    id: String(r.id),
    recordId: String(r.record_id),
    fieldId: r.field_id == null ? null : String(r.field_id),
    fieldLabel: r.field_label ?? null,
    parentId: r.parent_id == null ? null : String(r.parent_id),
    body: r.body,
    authorName: `${r.full_name}${r.deleted_at ? ' (deleted)' : ''}`,
    createdAt: iso(r.created_at)!,
  }));
}

export async function addNote(
  db: Kysely<Database>,
  who: SessionRef,
  recordId: string,
  raw: unknown,
): Promise<string> {
  const n = noteSchema.parse(raw);
  await assertRecordField(db, recordId, n.fieldId ?? null);
  return db.transaction().execute(async (trx) => {
    let fieldId = n.fieldId ?? null;
    if (n.parentId) {
      const parent = await trx
        .selectFrom('core.notes')
        .select(['record_id', 'field_id'])
        .where('id', '=', n.parentId)
        .executeTakeFirst();
      if (!parent || String(parent.record_id) !== recordId)
        throw new HttpError(400, 'validation', 'That note is not on this record.');
      fieldId = parent.field_id == null ? null : String(parent.field_id);
    }
    const r = await trx
      .insertInto('core.notes')
      .values({
        record_id: recordId,
        field_id: fieldId,
        parent_id: n.parentId ?? null,
        body: n.body,
        author_id: who.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'note.add',
      entity: 'record',
      entityId: recordId,
      after: { body: n.body },
      meta: { noteId: String(r.id), fieldId, parentId: n.parentId ?? null },
    });
    return String(r.id);
  });
}

export const flagSchema = z.object({
  label: z.string().trim().min(1).max(60),
  comment: z.string().trim().max(1000).nullable().optional(),
  fieldId: z.string().regex(/^\d+$/).nullable().optional(),
});

function flagRows(
  rows: {
    id: string;
    record_id: string;
    record_code?: string;
    record_name?: string;
    field_id: string | null;
    field_label: string | null;
    label: string;
    comment: string | null;
    raised_by_name: string;
    raised_at: Date;
    resolved_by_name: string | null;
    resolved_at: Date | null;
    resolution: string | null;
  }[],
): FlagRow[] {
  return rows.map((r) => ({
    id: String(r.id),
    recordId: String(r.record_id),
    recordCode: r.record_code,
    recordName: r.record_name,
    fieldId: r.field_id == null ? null : String(r.field_id),
    fieldLabel: r.field_label,
    label: r.label,
    comment: r.comment,
    raisedBy: r.raised_by_name,
    raisedAt: iso(r.raised_at)!,
    resolvedBy: r.resolved_by_name,
    resolvedAt: iso(r.resolved_at),
    resolution: r.resolution,
  }));
}

function flagQuery(db: Kysely<Database>) {
  return db
    .selectFrom('core.flags as fl')
    .innerJoin('core.records as r', 'r.id', 'fl.record_id')
    .innerJoin('core.users as ru', 'ru.id', 'fl.raised_by')
    .leftJoin('core.users as su', 'su.id', 'fl.resolved_by')
    .leftJoin('core.fields as f', 'f.id', 'fl.field_id')
    .select([
      'fl.id',
      'fl.record_id',
      'r.record_code',
      'r.name as record_name',
      'fl.field_id',
      'f.label as field_label',
      'fl.label',
      'fl.comment',
      'ru.full_name as raised_by_name',
      'fl.raised_at',
      'su.full_name as resolved_by_name',
      'fl.resolved_at',
      'fl.resolution',
    ]);
}

export async function listFlags(db: Kysely<Database>, recordId: string): Promise<FlagRow[]> {
  return flagRows(
    await flagQuery(db).where('fl.record_id', '=', recordId).orderBy('fl.id', 'desc').execute(),
  );
}
export async function openFlags(db: Kysely<Database>, limit = 50): Promise<FlagRow[]> {
  return flagRows(
    await flagQuery(db)
      .where('fl.resolved_at', 'is', null)
      .orderBy('fl.id', 'desc')
      .limit(limit)
      .execute(),
  );
}

export async function raiseFlag(
  db: Kysely<Database>,
  who: SessionRef,
  recordId: string,
  raw: unknown,
): Promise<string> {
  const f = flagSchema.parse(raw);
  await assertRecordField(db, recordId, f.fieldId ?? null);
  return db.transaction().execute(async (trx) => {
    const r = await trx
      .insertInto('core.flags')
      .values({
        record_id: recordId,
        field_id: f.fieldId ?? null,
        label: f.label,
        comment: f.comment ?? null,
        raised_by: who.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'flag.raise',
      entity: 'record',
      entityId: recordId,
      after: { label: f.label, comment: f.comment ?? null },
      meta: { flagId: String(r.id), fieldId: f.fieldId ?? null },
    });
    return String(r.id);
  });
}

export async function resolveFlag(
  db: Kysely<Database>,
  who: SessionRef,
  flagId: string,
  resolution: string | null,
) {
  const text = z.string().trim().max(1000).nullable().parse(resolution);
  await db.transaction().execute(async (trx) => {
    const fl = await trx
      .selectFrom('core.flags')
      .selectAll()
      .where('id', '=', flagId)
      .forUpdate()
      .executeTakeFirst();
    if (!fl) throw new HttpError(404, 'not_found', 'Flag not found.');
    if (fl.resolved_at) throw new HttpError(409, 'decided', 'This flag was already resolved.');
    await trx
      .updateTable('core.flags')
      .set({
        resolved_by: who.userId,
        resolved_at: sql`clock_timestamp()`,
        resolution: text || null,
      })
      .where('id', '=', flagId)
      .execute();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'flag.resolve',
      entity: 'record',
      entityId: String(fl.record_id),
      before: { open: true },
      after: { open: false, resolution: text || null },
      meta: { flagId, label: fl.label },
    });
  });
}

export async function recentNotes(db: Kysely<Database>, limit = 10) {
  const rows = await db
    .selectFrom('core.notes as n')
    .innerJoin('core.users as u', 'u.id', 'n.author_id')
    .innerJoin('core.records as r', 'r.id', 'n.record_id')
    .leftJoin('core.fields as f', 'f.id', 'n.field_id')
    .select([
      'n.id',
      'n.record_id',
      'r.record_code',
      'r.name',
      'f.label as field_label',
      'n.body',
      'u.full_name',
      'n.created_at',
    ])
    .orderBy('n.id', 'desc')
    .limit(limit)
    .execute();
  return rows.map((r) => ({
    id: String(r.id),
    recordId: String(r.record_id),
    recordCode: r.record_code,
    recordName: r.name,
    fieldLabel: r.field_label,
    body: r.body,
    authorName: r.full_name,
    createdAt: iso(r.created_at)!,
  }));
}

// ───────────── global activity (SPEC §7.4) ─────────────

const ACTION_TEXT: Record<string, string> = {
  login: 'logged in',
  logout: 'logged out',
  'logout.inactivity': 'was logged out (30 min inactive)',
  'logout.replaced': 'was logged out (logged in on another PC)',
  'logout.account_deleted': 'was logged out (account deleted)',
  'logout.expired': 'session expired',
  'backup.create': 'made a backup',
  'backup.restore': 'restored a backup',
  'export.word': 'exported a report to Word',
  'export.excel': 'exported data to Excel',
  'login.failed': 'failed to log in',
  'login.blocked': 'login refused (account locked)',
  'account.locked': 'account locked (5 wrong PINs)',
  'record.create': 'created',
  'record.update': 'saved',
  'lock.acquire': 'started editing',
  'lock.release': 'stopped editing',
  'note.add': 'added a note on',
  'flag.raise': 'raised a flag on',
  'flag.resolve': 'resolved a flag on',
  'provider.create': 'added provider',
  'provider.update': 'changed provider',
  'provider.flag': 'flagged provider',
  'service.create': 'created service',
  'service.update': 'changed service',
  'process.create': 'added a process',
  'process.update': 'changed a process',
  'group.create': 'added a group',
  'group.update': 'changed a group',
  'field.create': 'added a field',
  'field.update': 'changed a field',
  'field.archive': 'archived a field',
  'field.restore': 'restored a field',
  'field.archive_request': 'asked to archive a field',
  'field.archive_approve': 'approved archiving a field',
  'field.archive_reject': 'rejected archiving a field',
  'field.archive_rejected': 'archive request rejected',
  'field.archive_cancel': 'cancelled an archive request',
  'form.reorder': 'reordered a form',
  'process.reorder': 'reordered processes',
  'currency.add': 'added currency',
  'report.create': 'created report',
  'report.update': 'saved report',
  'report.archive': 'archived report',
  'period.create': 'added period',
  'period.delete': 'removed period',
  'account.create': 'account created',
  'account.update': 'account changed',
  'account.delete': 'account deleted',
  'account.unlock': 'account unlocked',
};

export const activityQuerySchema = z.object({
  userId: z.string().regex(/^\d+$/).optional(),
  entity: z.string().max(30).optional(),
  action: z.string().max(40).optional(),
  recordId: z.string().regex(/^\d+$/).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  before: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  includeLocks: z.enum(['0', '1']).optional(),
});

export async function listActivity(
  db: Kysely<Database>,
  raw: unknown,
): Promise<{ rows: ActivityRow[]; next: string | null }> {
  const q = activityQuerySchema.parse(raw);
  let query = db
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
      'u.deleted_at',
      'a.before',
      'a.after',
      'a.meta',
    ])
    .orderBy('a.id', 'desc')
    .limit(q.limit + 1);
  if (q.userId) query = query.where('a.user_id', '=', q.userId);
  if (q.entity) query = query.where('a.entity', '=', q.entity);
  if (q.action) query = query.where('a.action', 'like', `${q.action}%`);
  if (q.recordId)
    query = query.where('a.entity', '=', 'record').where('a.entity_id', '=', q.recordId);
  if (q.from)
    query = query.where(
      'a.at',
      '>=',
      sql<Date>`(${q.from}::date)::timestamp at time zone 'Africa/Addis_Ababa'`,
    );
  if (q.to)
    query = query.where(
      'a.at',
      '<',
      sql<Date>`((${q.to}::date + 1)::timestamp at time zone 'Africa/Addis_Ababa')`,
    );
  if (q.before) query = query.where('a.id', '<', q.before);
  if (q.includeLocks !== '1') query = query.where('a.action', 'not like', 'lock.%');
  const rows = await query.execute();
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);

  const recIds = [
    ...new Set(page.filter((r) => r.entity === 'record' && r.entity_id).map((r) => r.entity_id!)),
  ];
  const recs = recIds.length
    ? await db
        .selectFrom('core.records')
        .select(['id', 'record_code'])
        .where('id', 'in', recIds)
        .execute()
    : [];
  const codes = new Map(recs.map((r) => [String(r.id), r.record_code]));
  const lockRecIds = page
    .filter((r) => r.entity === 'lock' && r.entity_id?.startsWith('record:'))
    .map((r) => r.entity_id!.slice(7));
  if (lockRecIds.length) {
    for (const r of await db
      .selectFrom('core.records')
      .select(['id', 'record_code'])
      .where('id', 'in', lockRecIds)
      .execute())
      codes.set(String(r.id), r.record_code);
  }

  return {
    next: more ? String(page[page.length - 1]!.id) : null,
    rows: page.map((r) => {
      const verb = ACTION_TEXT[r.action] ?? r.action;
      let target = '';
      let link: string | null = null;
      const meta = (r.meta ?? {}) as Record<string, unknown>;
      const after = (r.after ?? {}) as Record<string, unknown>;
      if (r.entity === 'record' && r.entity_id) {
        target = codes.get(r.entity_id) ?? `record #${r.entity_id}`;
        link = `/records/${r.entity_id}`;
        if (r.action === 'record.update') {
          const n = Object.keys(after).length;
          target += ` (${n} change${n === 1 ? '' : 's'})`;
        }
      } else if (r.entity === 'lock' && r.entity_id) {
        const [kind, id] = r.entity_id.split(':');
        target = kind === 'record' ? (codes.get(id!) ?? `record #${id}`) : `a form`;
        link = kind === 'record' ? `/records/${id}` : `/services/${id}`;
      } else if (r.entity === 'provider') {
        target = String(after.name ?? meta.name ?? '');
        link = '/providers';
      } else if (r.entity === 'service') {
        target = String(after.name ?? '');
        link = r.entity_id ? `/services/${r.entity_id}` : null;
      } else if (r.entity === 'field' || r.entity === 'group') {
        target = String(after.label ?? '');
      } else if (r.entity === 'report') {
        target = String(after.name ?? '');
        link = r.entity_id ? `/reports/${r.entity_id}` : null;
      } else if (r.entity === 'currency') target = String(r.entity_id ?? '');
      else if (r.entity === 'user' && r.action.startsWith('account.'))
        target = String(after.fullName ?? after.username ?? '');
      return {
        id: String(r.id),
        at: iso(r.at)!,
        action: r.action,
        entity: r.entity,
        entityId: r.entity_id,
        userId: r.user_id == null ? null : String(r.user_id),
        userName: r.full_name
          ? `${r.full_name}${r.deleted_at ? ' (deleted)' : ''}`
          : r.action.startsWith('account.')
            ? 'Installer'
            : 'System',
        summary: `${verb}${target ? ` ${target}` : ''}`.trim(),
        link,
        before: r.before,
        after: r.after,
      };
    }),
  };
}
