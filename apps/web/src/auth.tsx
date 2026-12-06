import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTH_RULES, type MeResponse } from '@etco/shared';
import { api, ApiFailure, UNAUTH_EVENT } from './api';
import { applyTheme } from './useTheme';

interface AuthCtx {
  me: MeResponse | null;
  loading: boolean;
  /** Why the user was sent back to the login page (inactivity, deleted…). */
  notice: string | null;
  login: (username: string, pin: string) => Promise<void>;
  logout: (notice?: string) => Promise<void>;
  refresh: () => Promise<unknown>;
  /** Minutes until auto-logout, shown as a warning near the end. */
  minutesLeft: number | null;
}

const Ctx = createContext<AuthCtx | null>(null);
export const useAuth = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
};

const INACTIVITY_MS = AUTH_RULES.inactivityMinutes * 60_000;
const ACTIVITY_PING_MS = 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [minutesLeft, setMinutesLeft] = useState<number | null>(null);

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<MeResponse>('/api/auth/me', { background: true });
      } catch (e) {
        if (e instanceof ApiFailure && e.status === 401) return null;
        throw e;
      }
    },
    refetchInterval: 60_000,
    retry: false,
  });
  const me = meQuery.data ?? null;

  useEffect(() => {
    if (me) applyTheme(me.user.theme);
  }, [me?.user.theme]); // eslint-disable-line react-hooks/exhaustive-deps

  const clear = useCallback(
    (msg?: string) => {
      if (msg) setNotice(msg);
      qc.setQueryData(['me'], null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' && q.queryKey[0] !== 'health' });
    },
    [qc],
  );

  const login = useCallback(
    async (username: string, pin: string) => {
      await api('/api/auth/login', { method: 'POST', body: { username, pin } });
      setNotice(null);
      await qc.invalidateQueries({ queryKey: ['me'] });
      await meQuery.refetch();
    },
    [qc, meQuery],
  );

  const logout = useCallback(
    async (msg?: string) => {
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } finally {
        clear(msg);
      }
    },
    [clear],
  );

  // Server says the session ended (inactivity / deleted / logged out elsewhere).
  // Only show a notice if someone *was* logged in; a fresh visit just shows the login page.
  const meRef = useRef(me);
  meRef.current = me;
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ code: string; message: string }>).detail;
      if (!meRef.current) return;
      clear(
        d.code === 'inactivity' || d.code === 'replaced'
          ? d.message
          : 'Your session has ended. Please log in again.',
      );
    };
    window.addEventListener(UNAUTH_EVENT, on);
    return () => window.removeEventListener(UNAUTH_EVENT, on);
  }, [clear]);

  // Inactivity tracking: real interaction (not polling) keeps the session alive.
  const lastActivity = useRef(Date.now());
  const lastPing = useRef(Date.now());
  useEffect(() => {
    if (!me) return;
    lastActivity.current = Date.now();
    const onActivity = () => {
      lastActivity.current = Date.now();
      if (Date.now() - lastPing.current > ACTIVITY_PING_MS) {
        lastPing.current = Date.now();
        api('/api/auth/activity', { method: 'POST' }).catch(() => {});
      }
    };
    const events = ['mousedown', 'mousemove', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    const timer = window.setInterval(() => {
      const idle = Date.now() - lastActivity.current;
      const left = Math.ceil((INACTIVITY_MS - idle) / 60_000);
      setMinutesLeft(left <= 2 ? Math.max(left, 0) : null);
      if (idle >= INACTIVITY_MS) {
        void logout(
          `You were logged out after ${AUTH_RULES.inactivityMinutes} minutes of inactivity.`,
        );
      }
    }, 15_000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, onActivity));
      window.clearInterval(timer);
      setMinutesLeft(null);
    };
  }, [me?.session.id, logout]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Ctx.Provider
      value={{
        me,
        loading: meQuery.isLoading,
        notice,
        login,
        logout,
        refresh: () => meQuery.refetch(),
        minutesLeft,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
