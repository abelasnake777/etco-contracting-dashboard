import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';
import { useTheme } from '../useTheme';
import { api } from '../api';
import { Alert } from './ui';
import { ArchiveRequestsBanner } from './ArchiveRequestsBanner';
import { WhosOnline } from './WhosOnline';
import { LogoTile } from './Logo';
import { useVersion } from '../pages/SettingsPage';
import { usePresence } from '../data';

const NAV: { to: string; label: string; ready: boolean }[] = [
  { to: '/', label: 'Dashboard', ready: true },
  { to: '/records', label: 'Records', ready: true },
  { to: '/services', label: 'Services & Forms', ready: true },
  { to: '/providers', label: 'Providers', ready: true },
  { to: '/reports', label: 'Reports', ready: true },
  { to: '/activity', label: 'Activity', ready: true },
  { to: '/settings', label: 'Settings', ready: true },
];

export function Shell() {
  const { me, logout, minutesLeft } = useAuth();
  const [theme, setTheme] = useTheme();
  const loc = useLocation();
  usePresence(loc.pathname.replace(/[^a-zA-Z0-9/_-]/g, '') || '/');

  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    api('/api/account', { method: 'PATCH', body: { theme: next } }).catch(() => {});
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-line bg-surface px-6 py-2.5">
        <div className="flex items-center gap-8">
          <NavLink to="/" className="flex items-center gap-3">
            <LogoTile size="sm" />
            <span className="leading-tight">
              <span className="block font-semibold text-primary-strong">ETCO Contracting</span>
              <span className="block text-[11px] text-muted">WFP Ethiopia · Logistics</span>
            </span>
          </NavLink>
          <nav className="flex gap-1">
            {NAV.map((n) =>
              n.ready ? (
                <NavLink
                  key={n.to}
                  to={n.to}
                  end={n.to === '/'}
                  className={({ isActive }) =>
                    `rounded-lg px-3 py-1.5 text-sm ${isActive ? 'bg-primary text-primary-contrast' : 'hover:bg-surface-2'}`
                  }
                >
                  {n.label}
                </NavLink>
              ) : (
                <span
                  key={n.to}
                  title="Coming in a later phase"
                  className="cursor-not-allowed rounded-lg px-3 py-1.5 text-sm text-muted/60"
                >
                  {n.label}
                </span>
              ),
            )}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <WhosOnline myId={me?.user.id} />
          <button
            onClick={toggleTheme}
            className="rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2"
            title="Switch theme"
            aria-label="Switch theme"
          >
            {theme === 'light' ? '🌙' : '☀️'}
          </button>
          <NavLink
            to="/account"
            className={({ isActive }) =>
              `flex items-center gap-2 rounded-lg px-2 py-1 text-sm ${isActive ? 'bg-surface-2' : 'hover:bg-surface-2'}`
            }
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-contrast">
              {me?.user.fullName.charAt(0).toUpperCase()}
            </span>
            <span>{me?.user.fullName}</span>
          </NavLink>
          <button
            onClick={() => void logout()}
            className="rounded-lg px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-ink"
          >
            Log out
          </button>
        </div>
      </header>
      {minutesLeft !== null && (
        <div className="px-6 pt-3">
          <Alert tone="warn">
            You'll be logged out in about {minutesLeft || 'less than 1'} minute(s) because of
            inactivity. Move the mouse or press a key to stay logged in.
          </Alert>
        </div>
      )}
      <ArchiveRequestsBanner />
      <UpdateBanner />
      <main className="flex-1 overflow-auto p-6">
        <Outlet />
      </main>
    </div>
  );
}

/** "New version vX.Y available" (Decision 40). Dismissed per version on this PC. */
function UpdateBanner() {
  const { data } = useVersion();
  const key = `etco.update.dismissed.${data?.latest ?? ''}`;
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1');
  if (!data?.updateAvailable || hidden || localStorage.getItem(key) === '1') return null;
  return (
    <div className="no-print border-b border-line bg-surface px-6 py-2 text-sm">
      New version <b>{data.latest}</b> is available (this PC has {data.version}). Update in the app
      folder with <code className="rounded bg-surface-2 px-1.5 py-0.5">{data.updateCommand}</code>.{' '}
      <NavLink to="/settings" className="text-primary hover:underline">
        Details
      </NavLink>
      <button
        className="ml-3 text-muted hover:underline"
        onClick={() => {
          localStorage.setItem(key, '1');
          setHidden(true);
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
