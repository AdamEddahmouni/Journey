/** User's Studio appearance choice. `system` follows the operating system. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** The concrete theme applied to the document. */
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'journey.studio.theme';

/** Canvas colors written to <meta name="theme-color"> for the browser chrome. */
export const THEME_COLORS: Record<ResolvedTheme, string> = {
  light: '#f6f7f9',
  dark: '#0a0a0a',
};

export function parseThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

export function browserThemeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readThemePreference(storage: Storage | null): ThemePreference {
  try {
    return parseThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function writeThemePreference(storage: Storage | null, preference: ThemePreference): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Storage can be full or blocked; the choice still applies for this session.
  }
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === 'system') return systemDark ? 'dark' : 'light';
  return preference;
}

/** True when the operating system currently asks for a dark appearance. */
export function systemPrefersDark(
  view: Window | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  try {
    return view?.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  } catch {
    return false;
  }
}

/** Apply the resolved theme to <html>, before React renders or after a change. */
export function applyTheme(theme: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
}
