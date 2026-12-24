import { describe, expect, it } from 'vitest';
import { appIdentitySchema, pointSchema } from './primitives.js';

describe('pointSchema', () => {
  it('accepts negative coordinates for a monitor left of the primary', () => {
    expect(pointSchema.parse({ x: -1920, y: 120 })).toEqual({ x: -1920, y: 120 });
  });

  it('rejects fractional and out-of-range coordinates', () => {
    expect(pointSchema.safeParse({ x: 1.5, y: 0 }).success).toBe(false);
    expect(pointSchema.safeParse({ x: 40_000, y: 0 }).success).toBe(false);
  });
});

describe('appIdentitySchema', () => {
  it('accepts an executable or bundle identity', () => {
    expect(appIdentitySchema.parse('notepad.exe')).toBe('notepad.exe');
  });

  it('rejects a filesystem path', () => {
    expect(appIdentitySchema.safeParse('C:\\Windows\\notepad.exe').success).toBe(false);
  });
});
