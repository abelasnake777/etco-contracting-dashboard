import type { Kysely, Transaction } from 'kysely';
import type { Database } from './db.js';

export interface AuditInput {
  userId?: string | null;
  sessionId?: string | null;
  action: string;
  entity?: string;
  entityId?: string | number;
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
}

const SECRET_KEYS = new Set(['pin', 'pin_hash', 'pinHash', 'password', 'newPin', 'currentPin']);

/** Strips secrets so they can never land in the audit log. */
function scrub(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v ?? null;
  if (Array.isArray(v)) return v.map(scrub);
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !SECRET_KEYS.has(k))
      .map(([k, val]) => [k, scrub(val)]),
  );
}

/** Keeps only the keys whose value changed: field-level before → after. */
export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
      b[k] = before[k] ?? null;
      a[k] = after[k] ?? null;
    }
  }
  return Object.keys(a).length ? { before: b, after: a } : null;
}

/** Appends one audit row. Pass the surrounding transaction so it commits or rolls back with the change. */
export async function audit(db: Kysely<Database> | Transaction<Database>, e: AuditInput) {
  await db
    .insertInto('core.audit_log')
    .values({
      user_id: e.userId ?? null,
      session_id: e.sessionId ?? null,
      action: e.action,
      entity: e.entity ?? null,
      entity_id: e.entityId != null ? String(e.entityId) : null,
      before: e.before === undefined ? null : JSON.stringify(scrub(e.before)),
      after: e.after === undefined ? null : JSON.stringify(scrub(e.after)),
      meta: e.meta === undefined ? null : JSON.stringify(scrub(e.meta)),
    })
    .execute();
}
