import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('etco-theme', t);
  window.dispatchEvent(new CustomEvent('etco:theme', { detail: t }));
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(
    () => (document.documentElement.dataset.theme as Theme) || 'light',
  );
  useEffect(() => {
    const on = (e: Event) => setTheme((e as CustomEvent<Theme>).detail);
    window.addEventListener('etco:theme', on);
    return () => window.removeEventListener('etco:theme', on);
  }, []);
  return [theme, useCallback((t: Theme) => applyTheme(t), [])];
}
