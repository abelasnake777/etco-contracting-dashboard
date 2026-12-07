import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ArchiveRequestRow,
  CurrencyRow,
  LockInfo,
  PresenceRow,
  ProviderRow,
  ServiceSummary,
} from '@etco/shared';
import { api, ApiFailure } from './api';

/** Shared data, refreshed every few seconds so all four PCs see each other's changes (Decision 26). */
export const LIVE_MS = 7000;

export function useServices() {
  return useQuery({
    queryKey: ['services'],
    queryFn: () =>
      api<{ services: ServiceSummary[] }>('/api/services', { background: true }).then(
        (r) => r.services,
      ),
    refetchInterval: LIVE_MS,
  });
}
export function useProviders(all = false) {
  return useQuery({
    queryKey: ['providers', all],
    queryFn: () =>
      api<{ providers: ProviderRow[] }>(`/api/providers${all ? '?all=1' : ''}`, {
        background: true,
      }).then((r) => r.providers),
    refetchInterval: LIVE_MS,
  });
}
export function useCurrencies() {
  return useQuery({
    queryKey: ['currencies'],
    queryFn: () =>
      api<{ currencies: CurrencyRow[] }>('/api/currencies', { background: true }).then(
        (r) => r.currencies,
      ),
    staleTime: 60_000,
  });
}
export interface ReferenceRow {
  reference: string;
  kind: string;
  recordCode: string;
  recordName: string;
}
/** Reference numbers already in the system, for reference pickers. */
export function useReferences(enabled = true) {
  return useQuery({
    queryKey: ['references'],
    queryFn: () =>
      api<{ references: ReferenceRow[] }>('/api/references', { background: true }).then(
        (r) => r.references,
      ),
    enabled,
    staleTime: 30_000,
  });
}
export function useArchiveRequests() {
  return useQuery({
    queryKey: ['archive-requests'],
    queryFn: () =>
      api<{ requests: ArchiveRequestRow[] }>('/api/archive-requests', { background: true }).then(
        (r) => r.requests,
      ),
    refetchInterval: LIVE_MS,
  });
}

/**
 * Edit lock for a record or a service form (A-4). `editing` = we hold it.
 * While held, a heartbeat every 15 s keeps it; the server frees it 60 s after the last one.
 */
export function useEditLock(resource: string) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const holder = useQuery({
    queryKey: ['lock', resource],
    queryFn: () =>
      api<{ lock: LockInfo | null }>(`/api/locks?resource=${encodeURIComponent(resource)}`, {
        background: true,
      }).then((r) => r.lock),
    refetchInterval: 5000,
  });
  const editingRef = useRef(editing);
  editingRef.current = editing;

  useEffect(() => {
    if (!editing) return;
    const t = setInterval(async () => {
      try {
        const r = await api<{ held: string[] }>('/api/locks/heartbeat', {
          method: 'POST',
          background: true,
        });
        if (!r.held.includes(resource)) {
          setEditing(false);
          setError(
            'Your edit lock was lost (the connection dropped for too long). Click Edit again; unsaved changes may need re-entering.',
          );
        }
      } catch {
        /* network blip: next beat retries */
      }
    }, 15_000);
    return () => clearInterval(t);
  }, [editing, resource]);

  // Release on unmount / page close.
  useEffect(() => {
    const release = () => {
      if (editingRef.current) navigator.sendBeacon?.('/api/locks/release-beacon', resource);
    };
    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('pagehide', release);
      if (editingRef.current)
        void api('/api/locks/release', { method: 'POST', body: { resource } }).catch(() => {});
    };
  }, [resource]);

  async function start(): Promise<boolean> {
    setError(null);
    try {
      await api('/api/locks', { method: 'POST', body: { resource } });
      setEditing(true);
      void qc.invalidateQueries({ queryKey: ['lock', resource] });
      return true;
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : 'Could not start editing.');
      void holder.refetch();
      return false;
    }
  }
  async function stop() {
    setEditing(false);
    await api('/api/locks/release', { method: 'POST', body: { resource } }).catch(() => {});
    void qc.invalidateQueries({ queryKey: ['lock', resource] });
  }
  const other = holder.data && !holder.data.mine ? holder.data : null;
  return { editing, start, stop, error, setError, other };
}

export const errMsg = (e: unknown) =>
  e instanceof ApiFailure ? e.message : e instanceof Error ? e.message : 'Something went wrong.';

/**
 * Presence (SPEC §7.1): every 5 s tell the server where this PC is, and get back who's online.
 * Sent as a background call so it never counts as activity for the 30-minute logout.
 */
export function usePresence(location: string) {
  const qc = useQueryClient();
  const locRef = useRef(location);
  locRef.current = location;
  useEffect(() => {
    let stop = false;
    const beat = async () => {
      try {
        const r = await api<{ online: PresenceRow[] }>('/api/presence', {
          method: 'POST',
          background: true,
          body: { location: locRef.current },
        });
        if (!stop) qc.setQueryData(['presence'], r.online);
      } catch {
        /* next beat retries */
      }
    };
    const t = setInterval(beat, 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [qc]);
  // Send the new location right away when the page changes.
  useEffect(() => {
    void api<{ online: PresenceRow[] }>('/api/presence', {
      method: 'POST',
      background: true,
      body: { location },
    })
      .then((r) => qc.setQueryData(['presence'], r.online))
      .catch(() => {});
  }, [location, qc]);
}
export function useOnline() {
  return useQuery<PresenceRow[]>({
    queryKey: ['presence'],
    queryFn: () =>
      api<{ online: PresenceRow[] }>('/api/presence', { background: true }).then((r) => r.online),
    staleTime: 4000,
  });
}
