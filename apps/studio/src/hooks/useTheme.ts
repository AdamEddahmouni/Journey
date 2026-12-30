import { useCallback, useEffect, useState } from 'react';
import {
  applyTheme,
  browserThemeStorage,
  readThemePreference,
  resolveTheme,
  systemPrefersDark,
  writeThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from '@/lib/theme';

/**
 * Reads the stored appearance choice, applies it to the document and follows
 * operating-system appearance changes while `system` is selected. The boot
 * script in index.html applies the same choice before first paint; this hook
 * only keeps later changes in sync.
 */
export function useTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  choose: (next: ThemePreference) => void;
} {
  const [preference, setPreference] = useState<ThemePreference>(() =>
    readThemePreference(browserThemeStorage()),
  );
  const [resolved, setResolved] = useState<ResolvedTheme>(() => {
    const applied =
      typeof document === 'undefined' ? undefined : document.documentElement.dataset.theme;
    if (applied === 'light' || applied === 'dark') return applied;
    return resolveTheme(readThemePreference(browserThemeStorage()), systemPrefersDark());
  });

  useEffect(() => {
    const sync = () => {
      const next = resolveTheme(preference, systemPrefersDark());
      setResolved(next);
      applyTheme(next);
    };
    sync();
    if (preference !== 'system' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [preference]);

  const choose = useCallback((next: ThemePreference) => {
    writeThemePreference(browserThemeStorage(), next);
    setPreference(next);
  }, []);

  return { preference, resolved, choose };
}
