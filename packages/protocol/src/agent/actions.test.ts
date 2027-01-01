import { describe, expect, it } from 'vitest';
import {
  agentActionSchema,
  desktopActionSchema,
  keysActionSchema,
  pointerActionSchema,
  waitForActionSchema,
  windowActionSchema,
} from './actions.js';

describe('pointerActionSchema', () => {
  it('defaults a click to the left button', () => {
    const parsed = pointerActionSchema.parse({
      kind: 'pointer',
      id: 'a1',
      gesture: { type: 'click', point: { x: 10, y: 20 } },
    });
    expect(parsed.gesture).toMatchObject({ type: 'click', button: 'left' });
  });

  it('requires both ends of a drag', () => {
    expect(
      pointerActionSchema.safeParse({
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'drag', from: { x: 0, y: 0 } },
      }).success,
    ).toBe(false);
  });

  it('bounds scroll deltas', () => {
    expect(
      pointerActionSchema.safeParse({
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'scroll', point: { x: 0, y: 0 }, deltaX: 0, deltaY: 20_000 },
      }).success,
    ).toBe(false);
  });
});

describe('keysActionSchema', () => {
  it('accepts a modifier chord', () => {
    expect(
      keysActionSchema.safeParse({
        kind: 'keys',
        id: 'k1',
        input: { type: 'chord', chord: 'Ctrl+Shift+S' },
      }).success,
    ).toBe(true);
  });

  it('accepts Meta and Cmd chords', () => {
    for (const chord of ['Meta+S', 'Cmd+Shift+S']) {
      expect(
        keysActionSchema.safeParse({
          kind: 'keys',
          id: 'k1',
          input: { type: 'chord', chord },
        }).success,
      ).toBe(true);
    }
  });

  it('rejects an unknown key name', () => {
    expect(
      keysActionSchema.safeParse({
        kind: 'keys',
        id: 'k1',
        input: { type: 'chord', chord: 'Ctrl+Hyper+S' },
      }).success,
    ).toBe(false);
  });

  it('rejects empty text', () => {
    expect(
      keysActionSchema.safeParse({ kind: 'keys', id: 'k1', input: { type: 'text', text: '' } })
        .success,
    ).toBe(false);
  });
});

describe('windowActionSchema', () => {
  it('accepts focusing an app with a title match', () => {
    expect(
      windowActionSchema.parse({
        kind: 'window',
        id: 'w1',
        operation: 'focus',
        app: 'notepad.exe',
        titleMatch: 'Untitled',
      }),
    ).toMatchObject({ operation: 'focus', app: 'notepad.exe' });
  });

  it('rejects an unknown operation', () => {
    expect(
      windowActionSchema.safeParse({ kind: 'window', id: 'w1', operation: 'maximize', app: 'x' })
        .success,
    ).toBe(false);
  });
});

describe('waitForActionSchema', () => {
  it('accepts a window condition', () => {
    expect(
      waitForActionSchema.safeParse({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 5000,
      }).success,
    ).toBe(true);
  });

  it('bounds the timeout', () => {
    expect(
      waitForActionSchema.safeParse({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 60_000,
      }).success,
    ).toBe(false);
  });

  it('rejects element fields the Windows helper does not check', () => {
    for (const extra of [{ windowTitleMatch: 'Untitled' }, { automationId: 'saveButton' }]) {
      expect(
        waitForActionSchema.safeParse({
          kind: 'waitFor',
          id: 'p1',
          condition: {
            type: 'element',
            app: 'notepad.exe',
            role: 'button',
            name: 'Save',
            ...extra,
          },
          timeoutMs: 5000,
        }).success,
      ).toBe(false);
    }
  });

  it('accepts an element condition with app, name and role', () => {
    expect(
      waitForActionSchema.safeParse({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'element', app: 'notepad.exe', name: 'Save', role: 'button' },
        timeoutMs: 5000,
      }).success,
    ).toBe(true);
  });

  it('requires a name for an element condition', () => {
    expect(
      waitForActionSchema.safeParse({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'element', app: 'notepad.exe', role: 'button' },
        timeoutMs: 5000,
      }).success,
    ).toBe(false);
  });
});

describe('desktopActionSchema', () => {
  it('accepts the four desktop actions', () => {
    for (const input of [
      { kind: 'pointer', id: 'a1', gesture: { type: 'move', point: { x: 1, y: 2 } } },
      { kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello' } },
      { kind: 'window', id: 'w1', operation: 'focus', app: 'notepad.exe' },
      {
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 1000,
      },
    ]) {
      expect(desktopActionSchema.safeParse(input).success).toBe(true);
    }
  });

  it('rejects live-only terminal actions and unknown kinds', () => {
    const terminalAction = {
      kind: 'terminal',
      id: 't1',
      operation: 'command',
      command: 'pnpm test',
    };
    expect(desktopActionSchema.safeParse(terminalAction).success).toBe(false);
    expect(agentActionSchema.safeParse(terminalAction).success).toBe(true);
    expect(desktopActionSchema.safeParse({ kind: 'shell', id: 'x' }).success).toBe(false);
  });
});

describe('agentActionSchema', () => {
  it('dispatches on kind', () => {
    const parsed = agentActionSchema.parse({
      kind: 'pointer',
      id: 'a1',
      gesture: { type: 'move', point: { x: 1, y: 2 } },
    });
    expect(parsed.kind).toBe('pointer');
  });

  it('accepts the terminal action kind', () => {
    const parsed = agentActionSchema.parse({
      kind: 'terminal',
      id: 't1',
      operation: 'command',
      command: 'pnpm test',
    });
    expect(parsed).toMatchObject({ kind: 'terminal', operation: 'command' });
  });

  it('rejects an unknown kind', () => {
    expect(agentActionSchema.safeParse({ kind: 'shell', id: 'x' }).success).toBe(false);
  });

  it('strips unknown fields', () => {
    const parsed = agentActionSchema.parse({
      kind: 'window',
      id: 'w1',
      operation: 'focus',
      app: 'notepad.exe',
      command: 'rm -rf /',
    });
    expect(parsed).not.toHaveProperty('command');
  });
});
