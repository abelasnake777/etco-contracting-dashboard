import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { ActivityRow } from '@etco/shared';
import { api } from '../api';
import { LIVE_MS } from '../data';
import { useMembers } from '../components/report';
import { Button, fmtDateTime } from '../components/ui';

const KINDS: [string, string][] = [
  ['', 'Everything'],
  ['record', 'Records, notes and flags'],
  ['provider', 'Providers'],
  ['field', 'Form fields'],
  ['service', 'Services'],
  ['report', 'Reports'],
  ['session', 'Logins and logouts'],
  ['user', 'Accounts'],
];

const show = (v: unknown) =>
  v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

/** Global Activity page (SPEC §7.4): every member action, filterable, newest first. */
export function ActivityPage() {
  const { data: members = [] } = useMembers();
  const [userId, setUserId] = useState('');
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [locks, setLocks] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const params = (before?: string) => {
    const q = new URLSearchParams({ limit: '100' });
    if (userId) q.set('userId', userId);
    if (kind === 'session') q.set('action', 'log');
    else if (kind) q.set('entity', kind);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    if (locks) q.set('includeLocks', '1');
    if (before) q.set('before', before);
    return q.toString();
  };
  const feed = useInfiniteQuery({
    queryKey: ['activity', userId, kind, from, to, locks],
    queryFn: ({ pageParam }) =>
      api<{ rows: ActivityRow[]; next: string | null }>(`/api/activity?${params(pageParam)}`, {
        background: true,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: LIVE_MS,
  });
  const rows = feed.data?.pages.flatMap((p) => p.rows) ?? [];
  const sel = 'rounded-lg border border-line bg-bg px-3 py-2 text-sm';

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-primary-strong">Activity</h1>
        <p className="text-sm text-muted">
          Every action by every member, with the exact time (Addis Ababa). The log can't be edited
          or deleted.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className={sel} value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">All members</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.fullName}
              {m.deleted ? ' (deleted)' : ''}
            </option>
          ))}
        </select>
        <select className={sel} value={kind} onChange={(e) => setKind(e.target.value)}>
          {KINDS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <input type="date" className={sel} value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="text-muted">to</span>
        <input type="date" className={sel} value={to} onChange={(e) => setTo(e.target.value)} />
        <label className="ml-2 flex items-center gap-1.5 text-sm text-muted">
          <input type="checkbox" checked={locks} onChange={(e) => setLocks(e.target.checked)} />{' '}
          Show edit start/stop
        </label>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="w-52 px-4 py-2">When</th>
              <th className="w-44 px-4 py-2">Who</th>
              <th className="px-4 py-2">What</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const after = (r.after ?? {}) as Record<string, unknown>;
              const before = (r.before ?? {}) as Record<string, unknown>;
              const keys = Object.keys(after).filter((k) => r.action.endsWith('.update'));
              return (
                <tr key={r.id} className="border-t border-line align-top">
                  <td className="px-4 py-2 text-xs text-muted">{fmtDateTime(r.at)}</td>
                  <td className="px-4 py-2">{r.userName}</td>
                  <td className="px-4 py-2">
                    {r.link ? (
                      <Link to={r.link} className="hover:underline">
                        {r.summary}
                      </Link>
                    ) : (
                      r.summary
                    )}
                    {keys.length > 0 && (
                      <button
                        className="ml-2 text-xs text-primary hover:underline"
                        onClick={() => setOpen(open === r.id ? null : r.id)}
                      >
                        {open === r.id ? 'hide' : 'details'}
                      </button>
                    )}
                    {open === r.id && (
                      <ul className="mt-1 space-y-0.5 text-xs">
                        {keys.map((k) => (
                          <li key={k}>
                            <span className="text-muted">{k}:</span>{' '}
                            <s className="text-danger/80">{show(before[k])}</s> →{' '}
                            <span className="text-ok">{show(after[k])}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && !feed.isLoading && (
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center text-muted">
                  Nothing matches these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {feed.hasNextPage && (
        <Button
          variant="secondary"
          onClick={() => void feed.fetchNextPage()}
          disabled={feed.isFetchingNextPage}
        >
          {feed.isFetchingNextPage ? 'Loading…' : 'Load older'}
        </Button>
      )}
    </div>
  );
}
