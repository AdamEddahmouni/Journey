import { describe, expect, it } from 'vitest';
import { agentProposalSchema as fromEntry } from '../index.js';
import { agentActionSchema } from './actions.js';
import {
  agentProposalSchema,
  parseAgentProposal,
  proposalPointerGestureSchema,
} from './proposals.js';

const pointer = (gesture: unknown) => ({ kind: 'pointer', id: 'a1', gesture });

describe('proposalPointerGestureSchema', () => {
  it('accepts a point-only gesture and defaults the button', () => {
    const parsed = proposalPointerGestureSchema.parse({ type: 'click', point: { x: 10, y: 20 } });
    expect(parsed).toMatchObject({ type: 'click', point: { x: 10, y: 20 }, button: 'left' });
  });

  it('accepts an element-only gesture', () => {
    const parsed = proposalPointerGestureSchema.parse({
      type: 'click',
      element: { app: 'notepad.exe', windowTitleMatch: 'Untitled', role: 'button', name: 'Save' },
    });
    expect(parsed).toMatchObject({ type: 'click', element: { name: 'Save', role: 'button' } });
    expect(parsed).not.toHaveProperty('point');
  });

  it('rejects a gesture that carries both a point and an element', () => {
    expect(
      proposalPointerGestureSchema.safeParse({
        type: 'click',
        point: { x: 0, y: 0 },
        element: { app: 'notepad.exe', name: 'Save' },
      }).success,
    ).toBe(false);
  });

  it('rejects a gesture that carries neither', () => {
    expect(proposalPointerGestureSchema.safeParse({ type: 'move' }).success).toBe(false);
  });

  it('accepts an element for scroll and keeps the deltas bounded', () => {
    const element = { app: 'notepad.exe', name: 'Editor' };
    expect(
      proposalPointerGestureSchema.safeParse({ type: 'scroll', element, deltaX: 0, deltaY: -300 })
        .success,
    ).toBe(true);
    expect(
      proposalPointerGestureSchema.safeParse({
        type: 'scroll',
        element,
        deltaX: 0,
        deltaY: -20_000,
      }).success,
    ).toBe(false);
  });

  it('keeps drag endpoints concrete points', () => {
    expect(
      proposalPointerGestureSchema.safeParse({
        type: 'drag',
        from: { x: 0, y: 0 },
        to: { x: 100, y: 100 },
      }).success,
    ).toBe(true);
    expect(
      proposalPointerGestureSchema.safeParse({
        type: 'drag',
        from: { app: 'explorer.exe', name: 'file.txt' },
        to: { x: 100, y: 100 },
      }).success,
    ).toBe(false);
  });

  it('survives a JSON round trip', () => {
    const parsed = proposalPointerGestureSchema.parse({
      type: 'click',
      element: { app: 'notepad.exe', name: 'Save' },
    });
    expect(proposalPointerGestureSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
});

describe('agentProposalSchema', () => {
  it('accepts the concrete action kinds unchanged', () => {
    const actions = [
      { kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello' } },
      { kind: 'window', id: 'w1', operation: 'focus', app: 'notepad.exe' },
      {
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'element', app: 'notepad.exe', name: 'Save' },
        timeoutMs: 5000,
      },
    ];
    for (const action of actions) {
      expect(agentProposalSchema.safeParse(action).success).toBe(true);
      expect(agentActionSchema.safeParse(action).success).toBe(true);
    }
  });

  it('accepts an element-targeted pointer proposal that is not yet an action', () => {
    const proposal = pointer({ type: 'click', element: { app: 'notepad.exe', name: 'Save' } });
    expect(agentProposalSchema.safeParse(proposal).success).toBe(true);
    expect(agentActionSchema.safeParse(proposal).success).toBe(false);
  });

  it('rejects an unknown kind and live-only terminal actions', () => {
    expect(agentProposalSchema.safeParse({ kind: 'shell', id: 'x' }).success).toBe(false);
    expect(
      agentProposalSchema.safeParse({
        kind: 'terminal',
        id: 't1',
        operation: 'command',
        command: 'ls',
      }).success,
    ).toBe(false);
  });

  it('strips unknown fields', () => {
    const parsed = agentProposalSchema.parse({
      kind: 'window',
      id: 'w1',
      operation: 'focus',
      app: 'notepad.exe',
      command: 'rm -rf /',
    });
    expect(parsed).not.toHaveProperty('command');
  });

  it('rejects malformed inputs', () => {
    const valid = pointer({ type: 'click', point: { x: 1, y: 2 } });
    const malformed: unknown[] = [
      null,
      undefined,
      42,
      'click',
      [],
      {},
      { kind: 'pointer' },
      { kind: 'pointer', id: '', gesture: { type: 'click', point: { x: 1, y: 2 } } },
      { kind: 'pointer', id: 'a1' },
      { kind: 'pointer', id: 'a1', gesture: { type: 'tap', point: { x: 1, y: 2 } } },
      { kind: 'pointer', id: 'a1', gesture: { type: 'click', point: { x: 1.5, y: 2 } } },
      {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 1, y: 2 }, button: 'primary' },
      },
    ];
    for (const input of malformed) {
      expect(agentProposalSchema.safeParse(input).success).toBe(false);
    }
    expect(agentProposalSchema.safeParse(valid).success).toBe(true);
  });

  it('rejects every single-field removal from a valid proposal', () => {
    const valid = pointer({ type: 'click', element: { app: 'notepad.exe', name: 'Save' } });
    for (const field of ['kind', 'id', 'gesture']) {
      const copy: Record<string, unknown> = { ...valid };
      delete copy[field];
      expect(agentProposalSchema.safeParse(copy).success).toBe(false);
    }
    for (const field of ['type', 'element']) {
      const gesture: Record<string, unknown> = { ...valid.gesture };
      delete gesture[field];
      expect(agentProposalSchema.safeParse({ ...valid, gesture }).success).toBe(false);
    }
    for (const field of ['app', 'name']) {
      const element: Record<string, unknown> = { ...valid.gesture.element };
      delete element[field];
      expect(
        agentProposalSchema.safeParse({ ...valid, gesture: { ...valid.gesture, element } }).success,
      ).toBe(false);
    }
  });

  it('round-trips a full proposal through parseAgentProposal', () => {
    const proposal = pointer({
      type: 'scroll',
      element: { app: 'notepad.exe', name: 'Editor' },
      deltaX: 0,
      deltaY: -120,
    });
    const parsed = parseAgentProposal(proposal);
    expect(agentProposalSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('is exported from the package entry point', () => {
    expect(fromEntry).toBe(agentProposalSchema);
  });
});
