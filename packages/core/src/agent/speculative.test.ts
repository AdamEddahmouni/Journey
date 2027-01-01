import { describe, expect, it } from 'vitest';
import { decideSpeculative } from './speculative.js';

const move = { kind: 'pointer', id: 'a1', gesture: { type: 'move', point: { x: 1, y: 1 } } };
const enter = { kind: 'keys', id: 'k1', input: { type: 'chord', chord: 'Enter' } };

describe('decideSpeculative', () => {
  it('dispatches a reversible action early', () => {
    expect(decideSpeculative(move, { app: 'notepad.exe' })).toMatchObject({ dispatch: true });
  });

  it('never dispatches a consequential action early', () => {
    const decision = decideSpeculative(enter, { app: 'notepad.exe' });
    expect(decision.dispatch).toBe(false);
    expect(decision.policy?.decision).toBe('confirm');
  });

  it('never dispatches when unattended', () => {
    const decision = decideSpeculative(enter, { app: 'notepad.exe', unattended: true });
    expect(decision.dispatch).toBe(false);
    expect(decision.policy?.decision).toBe('deny');
  });

  it('rejects an invalid proposal', () => {
    expect(decideSpeculative({ kind: 'shell' })).toMatchObject({
      dispatch: false,
      error: expect.stringMatching(/not a valid action/),
    });
  });

  it('rejects a live terminal action in the desktop speculative path', () => {
    expect(
      decideSpeculative({ kind: 'terminal', id: 't1', operation: 'type', text: 'ls' }),
    ).toMatchObject({
      dispatch: false,
      error: expect.stringMatching(/not a valid action/),
    });
  });
});
