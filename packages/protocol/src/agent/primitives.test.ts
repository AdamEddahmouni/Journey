import { describe, expect, it } from 'vitest';
import { appIdentitySchema, elementQuerySchema, pointSchema } from './primitives.js';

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

describe('elementQuerySchema', () => {
  it('accepts a full semantic query', () => {
    const query = {
      app: 'notepad.exe',
      windowTitleMatch: 'Untitled',
      role: 'button',
      name: 'Save',
      automationId: 'saveButton',
    };
    expect(elementQuerySchema.parse(query)).toEqual(query);
  });

  it('requires an application and a name', () => {
    expect(elementQuerySchema.safeParse({ name: 'Save' }).success).toBe(false);
    expect(elementQuerySchema.safeParse({ app: 'notepad.exe' }).success).toBe(false);
  });

  it('never accepts an automation id as the sole identity', () => {
    expect(
      elementQuerySchema.safeParse({ app: 'notepad.exe', automationId: 'saveButton' }).success,
    ).toBe(false);
  });

  it('rejects a filesystem path as the application', () => {
    expect(
      elementQuerySchema.safeParse({ app: 'C:\\Windows\\notepad.exe', name: 'Save' }).success,
    ).toBe(false);
  });
});
