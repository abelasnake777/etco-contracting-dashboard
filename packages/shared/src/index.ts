export const APP_NAME = 'ETCO Logistics Contracting Dashboard';
export const APP_TIME_ZONE = 'Africa/Addis_Ababa';

/** Database connection state reported by the local backend. */
export type DbState = 'connecting' | 'ready' | 'error';

export interface HealthResponse {
  app: 'ok';
  version: string;
  db: {
    state: DbState;
    /** Connection attempts since the backend started (for the "waking up" screen). */
    attempts: number;
    /** Human-readable reason when state is not "ready". Never contains credentials. */
    message?: string;
    /** Database server time (ISO) when ready: the clock every timestamp uses. */
    serverTime?: string;
    /** Number of applied migrations. */
    migrations?: number;
  };
}

/** Lowercase-letters-only username, 3–30 chars (SPEC §2). */
export const USERNAME_PATTERN = /^[a-z]{3,30}$/;
/** Exactly four digits (SPEC §2). */
export const PIN_PATTERN = /^\d{4}$/;

export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(value);
}
export function isValidPin(value: string): boolean {
  return PIN_PATTERN.test(value);
}

// ───────────── Phase 1: accounts & sessions ─────────────

/** SPEC §2 */
export const AUTH_RULES = {
  maxFailedAttempts: 5,
  lockoutMinutes: 5,
  inactivityMinutes: 30,
} as const;

/** Header the web app sends on background polling, so polling never counts as activity. */
export const BACKGROUND_HEADER = 'x-etco-background';

export interface PublicUser {
  id: string;
  username: string;
  fullName: string;
  theme: 'light' | 'dark';
}

export interface MeResponse {
  user: PublicUser;
  session: { id: string; loginAt: string; lastSeenAt: string };
  inactivityMinutes: number;
}

export interface ApiError {
  error: string;
  message: string;
  /** Extra data, e.g. { attemptsLeft } or { lockedSeconds }. */
  details?: Record<string, unknown>;
}

export interface InstallerUserRow {
  id: string;
  username: string;
  fullName: string;
  status: 'active' | 'locked' | 'deleted';
  lockedUntil: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  deletedAt: string | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  userId: string | null;
  userName: string | null;
  before: unknown;
  after: unknown;
  meta: unknown;
}

export * from './forms.js';
export * from './logic.js';
export * from './reports.js';
export * from './ethiopian.js';
