import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { CurrencyRow, ProviderRow } from '@etco/shared';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { audit, diff } from '../audit.js';
import type { SessionRef } from '../locks.js';

const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

export const providerSchema = z.object({
  name: z.string().trim().min(1, 'Enter the company name.').max(150),
  contactPerson: opt(100),
  phone: opt(40),
  email: z
    .string()
    .trim()
    .max(120)
    .email('That email address does not look right.')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  notes: opt(1000),
});
export const providerPatchSchema = providerSchema.partial().extend({
  isBlacklisted: z.boolean().optional(),
  removedFromShortlist: z.boolean().optional(),
  archived: z.boolean().optional(),
});

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export async function listProviders(
  db: Kysely<Database>,
  opts: { includeArchived?: boolean } = {},
): Promise<ProviderRow[]> {
  let q = db
    .selectFrom('core.providers as p')
    .leftJoin('core.users as u', 'u.id', 'p.updated_by')
    .select([
      'p.id',
      'p.name',
      'p.contact_person',
      'p.phone',
      'p.email',
      'p.notes',
      'p.is_blacklisted',
      'p.removed_from_shortlist',
      'p.archived_at',
      'p.updated_at',
      'u.full_name',
    ])
    .orderBy(sql`lower(p.name)`);
  if (!opts.includeArchived) q = q.where('p.archived_at', 'is', null);
  const rows = await q.execute();
  return rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    contactPerson: r.contact_person,
    phone: r.phone,
    email: r.email,
    notes: r.notes,
    isBlacklisted: r.is_blacklisted,
    removedFromShortlist: r.removed_from_shortlist,
    archivedAt: iso(r.archived_at),
    updatedAt: iso(r.updated_at)!,
    updatedBy: r.full_name ?? null,
  }));
}

async function assertNameFree(db: Kysely<Database>, name: string, exceptId?: string) {
  let q = db
    .selectFrom('core.providers')
    .select(['id', 'name'])
    .where(sql`lower(trim(name))`, '=', name.trim().toLowerCase());
  if (exceptId) q = q.where('id', '<>', exceptId);
  const hit = await q.executeTakeFirst();
  if (hit)
    throw new HttpError(409, 'conflict', `"${hit.name}" is already in the provider register.`);
}

export async function createProvider(
  db: Kysely<Database>,
  who: SessionRef,
  raw: unknown,
): Promise<string> {
  const input = providerSchema.parse(raw);
  await assertNameFree(db, input.name);
  return db.transaction().execute(async (trx) => {
    const r = await trx
      .insertInto('core.providers')
      .values({
        name: input.name,
        contact_person: input.contactPerson ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        notes: input.notes ?? null,
        created_by: who.userId,
        updated_by: who.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'provider.create',
      entity: 'provider',
      entityId: String(r.id),
      after: input,
    });
    return String(r.id);
  });
}

export async function updateProvider(
  db: Kysely<Database>,
  who: SessionRef,
  id: string,
  raw: unknown,
) {
  const p = providerPatchSchema.parse(raw);
  if (p.name) await assertNameFree(db, p.name, id);
  await db.transaction().execute(async (trx) => {
    const cur = await trx
      .selectFrom('core.providers')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!cur) throw new HttpError(404, 'not_found', 'Provider not found.');
    const before = {
      name: cur.name,
      contactPerson: cur.contact_person,
      phone: cur.phone,
      email: cur.email,
      notes: cur.notes,
      isBlacklisted: cur.is_blacklisted,
      removedFromShortlist: cur.removed_from_shortlist,
      archived: !!cur.archived_at,
    };
    const after = {
      name: p.name ?? cur.name,
      contactPerson: p.contactPerson !== undefined ? p.contactPerson : cur.contact_person,
      phone: p.phone !== undefined ? p.phone : cur.phone,
      email: p.email !== undefined ? p.email : cur.email,
      notes: p.notes !== undefined ? p.notes : cur.notes,
      isBlacklisted: p.isBlacklisted ?? cur.is_blacklisted,
      removedFromShortlist: p.removedFromShortlist ?? cur.removed_from_shortlist,
      archived: p.archived ?? !!cur.archived_at,
    };
    const d = diff(before, after);
    if (!d) return;
    await trx
      .updateTable('core.providers')
      .set({
        name: after.name,
        contact_person: after.contactPerson,
        phone: after.phone,
        email: after.email,
        notes: after.notes,
        is_blacklisted: after.isBlacklisted,
        removed_from_shortlist: after.removedFromShortlist,
        archived_at: after.archived ? (cur.archived_at ?? sql`clock_timestamp()`) : null,
        updated_by: who.userId,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', id)
      .execute();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'provider.update',
      entity: 'provider',
      entityId: id,
      before: d.before,
      after: d.after,
    });
  });
}

export async function listCurrencies(db: Kysely<Database>): Promise<CurrencyRow[]> {
  const rows = await db
    .selectFrom('core.currencies')
    .select(['code', 'name'])
    .where('archived_at', 'is', null)
    .orderBy('sort')
    .orderBy('code')
    .execute();
  return rows.map((r) => ({ code: r.code.trim(), name: r.name }));
}

export const currencySchema = z.object({
  code: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, 'Use the 3-letter code, e.g. EUR.')),
  name: z.string().trim().min(1).max(60),
});

export async function addCurrency(db: Kysely<Database>, who: SessionRef, raw: unknown) {
  const c = currencySchema.parse(raw);
  await db.transaction().execute(async (trx) => {
    const exists = await trx
      .selectFrom('core.currencies')
      .select(['code', 'archived_at'])
      .where('code', '=', c.code)
      .executeTakeFirst();
    if (exists && !exists.archived_at)
      throw new HttpError(409, 'conflict', `${c.code} is already in the list.`);
    if (exists)
      await trx
        .updateTable('core.currencies')
        .set({ archived_at: null, name: c.name })
        .where('code', '=', c.code)
        .execute();
    else
      await trx
        .insertInto('core.currencies')
        .values({ code: c.code, name: c.name, sort: 100 })
        .execute();
    await audit(trx, {
      userId: who.userId,
      sessionId: who.sessionId,
      action: 'currency.add',
      entity: 'currency',
      entityId: c.code,
      after: c,
    });
  });
}
