import type { DiscoveryResult } from '@journey/core';
import { describe, expect, it } from 'vitest';
import {
  PLANNING_CACHE_NAME,
  loadSavedPlanning,
  planningUrlKey,
  saveSavedPlanning,
  type PlanningStorage,
} from './planning-store.js';
import { snapshotFromDiscovery } from './app-map.js';

const discovery: DiscoveryResult = {
  startUrl: 'http://localhost:3000/',
  pages: [
    {
      url: 'http://localhost:3000/',
      parentUrl: null,
      depth: 0,
      title: 'Home',
      headings: ['Welcome'],
      headingDetails: [{ text: 'Welcome', level: 1, top: 80 }],
      landmarks: [{ role: 'main', name: '' }],
      elements: [
        {
          role: 'textbox',
          name: 'Email',
          text: 'Email',
          sensitive: false,
          href: null,
          tag: 'input',
          inputType: 'email',
          disabled: false,
          inViewport: true,
          unique: true,
          targetable: true,
          nameTruncated: false,
          section: 'main',
          top: 200,
          state: {},
        },
        {
          role: 'button',
          name: 'Delete account',
          text: 'Delete account',
          sensitive: true,
          href: null,
          tag: 'button',
          inputType: null,
          disabled: false,
          inViewport: true,
          unique: true,
          targetable: true,
          nameTruncated: false,
          section: 'main',
          top: 260,
          state: {},
        },
      ],
      links: ['http://localhost:3000/docs'],
      views: [
        {
          id: 'view-1',
          name: 'Settings',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'Settings' },
          active: false,
          elements: ['textbox:Email'],
        },
      ],
      dynamic: true,
      settleMs: 120,
      viewport: { width: 1280, height: 720 },
    },
  ],
};

const snapshot = snapshotFromDiscovery(discovery);

class MemoryStorage implements PlanningStorage {
  values = new Map<string, string>();
  failWrites = false;

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.values.set(key, value);
  }
}

describe('planning store', () => {
  it('normalizes application URLs, including fragments', () => {
    expect(planningUrlKey(' http://localhost:3000 ')).toBe('http://localhost:3000/');
    expect(planningUrlKey('http://localhost:3000/#filters')).toBe('http://localhost:3000/');
    expect(planningUrlKey('')).toBe('');
  });

  it('saves and restores pages and exclusions for one URL', () => {
    const storage = new MemoryStorage();
    saveSavedPlanning(storage, 'http://localhost:3000', snapshot, [
      '{"strategy":"role","role":"textbox","name":"Email"}',
    ]);
    const saved = loadSavedPlanning(storage, 'http://localhost:3000/#ignored');
    expect(saved?.url).toBe('http://localhost:3000');
    expect(saved?.excluded).toEqual(['{"strategy":"role","role":"textbox","name":"Email"}']);
    expect(saved?.discovery.pages[0]?.elements.map((element) => element.name)).toEqual([
      'Email',
      'Delete account',
    ]);
    expect(saved?.discovery.pages[0]?.views[0]?.name).toBe('Settings');
    expect(loadSavedPlanning(storage, 'http://localhost:4000')).toBeNull();
  });

  it('stores only map fields and rejects damaged stored entries', () => {
    const storage = new MemoryStorage();
    saveSavedPlanning(storage, 'http://localhost:3000', snapshot, []);
    const stored = storage.getItem(PLANNING_CACHE_NAME) ?? '';
    expect(stored).not.toContain('headingDetails');
    expect(stored).not.toContain('landmarks');
    expect(stored).not.toContain('dynamic');

    const entry = (overrides: Record<string, unknown> = {}) => ({
      version: 1,
      entries: {
        'http://localhost:3000/': {
          url: 'http://localhost:3000/',
          excluded: [],
          savedAt: 1,
          discovery: snapshot,
          ...overrides,
        },
      },
    });

    // An element without fail-closed safety fields is rejected, not guessed.
    storage.setItem(
      PLANNING_CACHE_NAME,
      JSON.stringify(
        entry({
          discovery: {
            startUrl: 'http://localhost:3000/',
            pages: [
              {
                url: 'http://localhost:3000/',
                parentUrl: null,
                depth: 0,
                title: 'Home',
                headings: [],
                links: [],
                views: [],
                elements: [{ role: 'button', name: 'Save', tag: 'button' }],
              },
            ],
          },
        }),
      ),
    );
    expect(loadSavedPlanning(storage, 'http://localhost:3000')).toBeNull();

    storage.setItem(PLANNING_CACHE_NAME, '{not json');
    expect(loadSavedPlanning(storage, 'http://localhost:3000')).toBeNull();

    storage.setItem(PLANNING_CACHE_NAME, JSON.stringify({ version: 2, entries: {} }));
    expect(loadSavedPlanning(storage, 'http://localhost:3000')).toBeNull();

    storage.setItem(PLANNING_CACHE_NAME, JSON.stringify(entry({ excluded: ['bad', 42] })));
    expect(loadSavedPlanning(storage, 'http://localhost:3000')).toBeNull();
  });

  it('keeps the newest URL when more than eight saves share a timestamp', () => {
    const storage = new MemoryStorage();
    const originalNow = Date.now;
    Date.now = () => 1_000;
    try {
      for (let index = 0; index < 9; index += 1) {
        saveSavedPlanning(storage, `http://localhost:${3000 + index}/`, snapshot, []);
      }
    } finally {
      Date.now = originalNow;
    }
    expect(loadSavedPlanning(storage, 'http://localhost:3008/')).not.toBeNull();
    expect(loadSavedPlanning(storage, 'http://localhost:3000/')).toBeNull();
  });

  it('does not throw when storage writes fail', () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    expect(() => saveSavedPlanning(storage, 'http://localhost:3000', snapshot, [])).not.toThrow();
    expect(loadSavedPlanning(null, 'http://localhost:3000')).toBeNull();
  });
});
