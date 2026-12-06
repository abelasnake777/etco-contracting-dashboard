import type { DbState } from '@etco/shared';

/** Live database connection status, shown by /api/health and the "waking up" screen. */
export class DbStatus {
  state: DbState = 'connecting';
  attempts = 0;
  message: string | undefined = 'Connecting to the shared database…';
  migrations: number | undefined;

  set(state: DbState, message?: string): void {
    this.state = state;
    this.message = message;
  }
}
