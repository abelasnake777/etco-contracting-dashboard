import { BACKGROUND_HEADER, type ApiError } from '@etco/shared';

export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Fired when the server says the session is gone (logout elsewhere, inactivity, deleted). */
export const UNAUTH_EVENT = 'etco:unauthenticated';

export async function api<T>(
  url: string,
  opts: {
    method?: string;
    body?: unknown;
    background?: boolean;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.background) headers[BACKGROUND_HEADER] = '1';
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiFailure(0, 'offline', 'Cannot reach the local server. Is Docker running?');
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const e = (data ?? {}) as Partial<ApiError>;
    const failure = new ApiFailure(
      res.status,
      e.error ?? 'error',
      e.message ?? `Request failed (${res.status})`,
      e.details,
    );
    if (res.status === 401 && !url.startsWith('/api/auth/login')) {
      window.dispatchEvent(
        new CustomEvent(UNAUTH_EVENT, { detail: { code: failure.code, message: failure.message } }),
      );
    }
    throw failure;
  }
  return data as T;
}
