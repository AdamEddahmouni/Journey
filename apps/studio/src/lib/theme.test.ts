import { describe, expect, it } from 'vitest';
import {
  THEME_COLORS,
  THEME_STORAGE_KEY,
  parseThemePreference,
  readThemePreference,
  resolveTheme,
  systemPrefersDark,
  writeThemePreference,
} from './theme';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe('Studio appearance preference', () => {
  it('accepts only system, light or dark', () => {
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference('sepia')).toBe('system');
    expect(parseThemePreference(undefined)).toBe('system');
  });

  it('defaults to system when nothing is stored or storage is blocked', () => {
    expect(readThemePreference(null)).toBe('system');
    expect(readThemePreference(memoryStorage())).toBe('system');
    expect(readThemePreference(memoryStorage({ [THEME_STORAGE_KEY]: 'bogus' }))).toBe('system');
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    expect(readThemePreference(blocked)).toBe('system');
    expect(() => writeThemePreference(blocked, 'dark')).not.toThrow();
  });

  it('stores and reads the chosen preference under one key', () => {
    const storage = memoryStorage();
    writeThemePreference(storage, 'dark');
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(readThemePreference(storage)).toBe('dark');
    writeThemePreference(storage, 'light');
    expect(readThemePreference(storage)).toBe('light');
  });

  it('resolves system against the OS preference and keeps explicit choices fixed', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('reads the OS preference safely', () => {
    const dark = {
      matchMedia: (query: string) => ({ matches: query === '(prefers-color-scheme: dark)' }),
    } as unknown as Window;
    const light = { matchMedia: () => ({ matches: false }) } as unknown as Window;
    expect(systemPrefersDark(dark)).toBe(true);
    expect(systemPrefersDark(light)).toBe(false);
    expect(systemPrefersDark(undefined)).toBe(false);
  });

  it('defines a canvas color for the browser chrome in both themes', () => {
    expect(THEME_COLORS.light).toMatch(/^#[0-9a-f]{6}$/);
    expect(THEME_COLORS.dark).toMatch(/^#[0-9a-f]{6}$/);
  });
});
