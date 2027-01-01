import type { Page } from 'playwright';

/** Scripted behavior for the fake Playwright page shared by adapter tests. */
export interface FakePageOverrides {
  text?: string | null;
  waitForError?: Error;
  gotoError?: Error;
  count?: number;
  locatorError?: Error;
  closed?: boolean;
  closeDuringWaitFor?: boolean;
  onGoto?: () => void;
}

/**
 * In-memory Playwright page for adapter tests. It implements only the calls the
 * Actor uses for navigate, wait and assert steps so tests never need Chromium.
 */
export function fakeBrowserPage(
  overrides: FakePageOverrides = {},
  startUrl = 'http://localhost:3000/',
): {
  page: Page;
  gotos: string[];
  url: () => string;
} {
  let currentUrl = startUrl;
  let closed = overrides.closed === true;
  const gotos: string[] = [];
  const locator = {
    count: async () => overrides.count ?? 1,
    evaluateAll: async () => [],
    waitFor: async () => {
      if (overrides.closeDuringWaitFor) {
        closed = true;
        throw new Error('Target page closed');
      }
      if (overrides.waitForError) throw overrides.waitForError;
    },
    textContent: async () => (overrides.text === undefined ? 'Ready' : overrides.text),
  };
  const page = {
    goto: async (url: string) => {
      if (overrides.gotoError) throw overrides.gotoError;
      gotos.push(url);
      currentUrl = url;
      overrides.onGoto?.();
      return null;
    },
    url: () => currentUrl,
    isClosed: () => closed,
    waitForTimeout: async () => {},
    getByRole: () => {
      if (overrides.locatorError) throw overrides.locatorError;
      return locator;
    },
  } as unknown as Page;
  return { page, gotos, url: () => currentUrl };
}
