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
