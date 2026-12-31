import { describe, expect, it } from 'vitest';
import { clipRetentionRule } from '../../shared/clip-retention.js';
import {
  CLIP_RETENTION_STORAGE_KEY,
  DEFAULT_CLIP_RETENTION,
  parseClipRetention,
  readClipRetention,
  writeClipRetention,
  type ClipRetentionStorage,
} from './clip-retention.js';

function memoryStorage(initial?: Record<string, string>): ClipRetentionStorage & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial ?? {}));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

const base = { mode: 'off', keep: 3, days: 7 } as const;

describe('clip retention preference', () => {
  it('accepts bounded settings and disables invalid input', () => {
    expect(parseClipRetention(base)).toEqual(base);
    expect(parseClipRetention({ ...base, mode: 'newest', keep: 1 })).toEqual({
      ...base,
      mode: 'newest',
      keep: 1,
    });
    expect(parseClipRetention({ ...base, mode: 'newest', keep: 100 })).toEqual({
      ...base,
      mode: 'newest',
      keep: 100,
    });
    expect(parseClipRetention({ ...base, mode: 'days', days: 365 })).toEqual({
      ...base,
      mode: 'days',
      days: 365,
    });
    expect(parseClipRetention({ ...base, keep: 0 })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ ...base, keep: 101 })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ ...base, keep: 2.5 })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ ...base, days: 0 })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ ...base, days: 366 })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ ...base, days: '7' })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ ...base, mode: 'other' })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention({ mode: 'newest', keep: 5 })).toEqual(DEFAULT_CLIP_RETENTION);
    expect(parseClipRetention(null)).toEqual(DEFAULT_CLIP_RETENTION);
  });

  it('derives the active server rule and remembers both numbers', () => {
    expect(clipRetentionRule({ mode: 'off', keep: 1, days: 30 })).toBeNull();
    expect(clipRetentionRule({ mode: 'newest', keep: 1, days: 30 })).toEqual({
      mode: 'newest',
      keep: 1,
    });
    expect(clipRetentionRule({ mode: 'days', keep: 1, days: 30 })).toEqual({
      mode: 'days',
      days: 30,
    });
  });

  it('reads and writes the setting and falls back safely on bad storage', () => {
    const storage = memoryStorage();
    expect(readClipRetention(storage)).toEqual(DEFAULT_CLIP_RETENTION);
    writeClipRetention(storage, { mode: 'newest', keep: 5, days: 7 });
    expect(storage.values.get(CLIP_RETENTION_STORAGE_KEY)).toBe(
      '{"mode":"newest","keep":5,"days":7}',
    );
    expect(readClipRetention(storage)).toEqual({ mode: 'newest', keep: 5, days: 7 });

    expect(readClipRetention(memoryStorage({ [CLIP_RETENTION_STORAGE_KEY]: '{not json' }))).toEqual(
      DEFAULT_CLIP_RETENTION,
    );
    expect(
      readClipRetention(
        memoryStorage({ [CLIP_RETENTION_STORAGE_KEY]: '{"mode":"days","keep":3,"days":0}' }),
      ),
    ).toEqual(DEFAULT_CLIP_RETENTION);
    expect(readClipRetention(null)).toEqual(DEFAULT_CLIP_RETENTION);

    const blocked: ClipRetentionStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readClipRetention(blocked)).toEqual(DEFAULT_CLIP_RETENTION);
    expect(() => writeClipRetention(blocked, { mode: 'days', keep: 3, days: 7 })).not.toThrow();
  });
});
