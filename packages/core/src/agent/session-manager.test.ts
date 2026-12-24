import { describe, expect, it } from 'vitest';
import { journaledAction, type JournalEntry } from '@journey/protocol';
import { SessionManager } from './session-manager.js';

/** A controllable clock so ordering is tested deterministically. */
function fakeClock(start = 0) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
    set: (value: number) => {
      time = value;
    },
  };
}

function setup(start = 0) {
  const clock = fakeClock(start);
  return { clock, manager: new SessionManager({ now: clock.now }) };
}

const entry = (id: string): JournalEntry => ({
  action: { kind: 'keys', id, input: { type: 'text', text: 'hello' } },
  risk: 'reversible',
  decision: 'allow',
  result: 'executed',
});

describe('SessionManager', () => {
  it('adds lanes and rejects duplicate ids', () => {
    const { manager } = setup(100);
    expect(manager.add({ id: 'lane-1', label: 'First' })).toEqual({
      id: 'lane-1',
      label: 'First',
      createdAt: 100,
    });
    expect(() => manager.add({ id: 'lane-1', label: 'Again' })).toThrow(/already exists/);
  });

  it('lists lanes sorted by creation time', () => {
    const { clock, manager } = setup(10);
    manager.add({ id: 'late', label: 'Late' });
    clock.set(5);
    manager.add({ id: 'early', label: 'Early' });
    expect(manager.list().map((lane) => lane.id)).toEqual(['early', 'late']);
  });

  it('rejects an unknown lane', () => {
    const { manager } = setup();
    expect(() => manager.recordEntry('ghost', entry('a1'))).toThrow(/Unknown session lane/);
    expect(manager.get('ghost')).toBeUndefined();
    expect(manager.entries('ghost')).toEqual([]);
  });

  it('keeps two lanes\u2019 journals separate', () => {
    const { manager } = setup();
    manager.add({ id: 'a', label: 'A' });
    manager.add({ id: 'b', label: 'B' });
    manager.recordEntry('a', entry('a1'));
    manager.recordEntry('b', entry('b1'));
    manager.recordEntry('b', entry('b2'));
    expect(manager.entries('a').map((item) => journaledAction(item)?.id)).toEqual(['a1']);
    expect(manager.entries('b').map((item) => journaledAction(item)?.id)).toEqual(['b1', 'b2']);
  });

  it('returns copies of the journal', () => {
    const { manager } = setup();
    manager.add({ id: 'a', label: 'A' });
    manager.recordEntry('a', entry('a1'));
    const journal = manager.entries('a');
    expect(journal).not.toBe(manager.entries('a'));
    journal.push(entry('a2'));
    expect(manager.entries('a').map((item) => journaledAction(item)?.id)).toEqual(['a1']);
  });

  it('removes a lane with its journal', () => {
    const { manager } = setup();
    manager.add({ id: 'a', label: 'A' });
    manager.recordEntry('a', entry('a1'));
    expect(manager.remove('a')).toBe(true);
    expect(manager.get('a')).toBeUndefined();
    expect(manager.entries('a')).toEqual([]);
    expect(() => manager.recordEntry('a', entry('a2'))).toThrow(/Unknown session lane/);
    expect(manager.remove('a')).toBe(false);
  });
});
