import { describe, expect, it } from 'vitest';
import { journalEntrySchema } from '@journey/protocol';
import { assembleContext, summarizeEntry } from './context.js';

const entry = (n: number) =>
  journalEntrySchema.parse({
    action: { kind: 'pointer', id: `a${n}`, gesture: { type: 'move', point: { x: n, y: n } } },
    app: 'notepad.exe',
    risk: 'observe',
    decision: 'allow',
    result: 'executed',
  });

const window = (app: string) => ({ app, title: app, handle: app });

describe('summarizeEntry', () => {
  it('fits one line', () => {
    expect(summarizeEntry(entry(1))).toBe('pointer executed (observe, allow) in notepad.exe');
  });
});

describe('assembleContext', () => {
  it('puts the front window first and bounds the list', () => {
    const windows = Array.from({ length: 12 }, (_, i) => window(`app${i}.exe`));
    const front = windows[10];
    const context = assembleContext({
      instruction: 'do it',
      frontWindow: front,
      windows,
      history: [],
    });
    expect(context.windows).toHaveLength(8);
    expect(context.windows[0]).toEqual(front);
    expect(context.truncated).toBe(true);
  });

  it('keeps recent history and summarizes the older entries', () => {
    const history = Array.from({ length: 15 }, (_, i) => entry(i));
    const context = assembleContext({ instruction: 'do it', windows: [], history });
    expect(context.recent).toHaveLength(10);
    expect(context.historySummary.split('\n')).toHaveLength(5);
    expect(context.truncated).toBe(true);
  });

  it('trims to the character budget', () => {
    const history = Array.from({ length: 15 }, (_, i) => entry(i));
    const windows = Array.from({ length: 12 }, (_, i) => window(`a${i}.exe`));
    const context = assembleContext({ instruction: 'do it', windows, history, maxChars: 300 });
    expect(context.estimatedChars).toBeLessThanOrEqual(300);
    expect(context.truncated).toBe(true);
  });

  it('does not flag truncation when everything fits', () => {
    const context = assembleContext({
      instruction: 'do it',
      frontWindow: window('notepad.exe'),
      windows: [window('notepad.exe')],
      history: [entry(1)],
    });
    expect(context.truncated).toBe(false);
    expect(context.recent).toHaveLength(1);
    expect(context.historySummary).toBe('');
  });
});
