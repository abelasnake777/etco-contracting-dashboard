import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useOnline } from '../data';
import { fmtDateTime } from './ui';

/** "Who's online" (SPEC §7.1): name, where they are, what they edit, since when. */
export function WhosOnline({ myId }: { myId?: string }) {
  const { data: online = [] } = useOnline();
  const [open, setOpen] = useState(false);
  const others = online.filter((o) => o.userId !== myId);
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm hover:bg-surface-2"
        title="Who's online"
      >
        <span className="inline-block h-2 w-2 rounded-full bg-ok" />
        {online.length} online
      </button>
      {open && (
        <div
          className="absolute right-0 z-30 mt-1 w-80 rounded-xl border border-line bg-bg p-3 shadow-lg"
          onMouseLeave={() => setOpen(false)}
        >
          <OnlineList rows={online} myId={myId} />
          {!others.length && (
            <div className="mt-1 text-xs text-muted">Nobody else is online right now.</div>
          )}
        </div>
      )}
    </div>
  );
}

export function OnlineList({
  rows,
  myId,
}: {
  rows: ReturnType<typeof useOnline>['data'];
  myId?: string;
}) {
  return (
    <ul className="space-y-2">
      {(rows ?? []).map((o) => (
        <li key={o.userId} className="flex items-start gap-2 text-sm">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-contrast">
            {o.userName.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <div className="font-medium">
              {o.userName}
              {o.userId === myId && <span className="text-muted"> (you)</span>}
            </div>
            <div className="truncate text-xs text-muted">
              {o.editing ? (
                <span className="text-warn">✎ editing {o.editing}</span>
              ) : (
                <Link to={o.location} className="hover:underline">
                  on {o.locationLabel}
                </Link>
              )}
            </div>
            <div className="text-xs text-muted">online since {fmtDateTime(o.since)}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}
