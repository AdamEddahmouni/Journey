import { describe, expect, it } from 'vitest';
import { MAX_SUGGESTIONS_PER_SHARE, MAX_SUGGESTION_LENGTH, ShareRegistry } from './share.js';

/** A controllable clock so expiry is tested without waiting. */
function fakeClock(start = 0) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

function setup(start = 0) {
  const clock = fakeClock(start);
  return { clock, registry: new ShareRegistry({ now: clock.now }) };
}

describe('ShareRegistry', () => {
  it('creates a suggest-only ticket and verifies it', () => {
    const { registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 60_000 });
    expect(ticket).toMatchObject({
      sessionId: 'session-1',
      expiresAt: 60_000,
      permission: 'suggest',
    });
    expect(ticket.token).not.toBe('');
    expect(registry.verify(ticket.token)).toEqual(ticket);
    expect(registry.create({ sessionId: 'session-1', ttlMs: 1 }).token).not.toBe(ticket.token);
  });

  it('stops verifying a ticket once it expires', () => {
    const { clock, registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 1000 });
    clock.advance(999);
    expect(registry.verify(ticket.token)).toBeDefined();
    clock.advance(1); // exactly at expiresAt
    expect(registry.verify(ticket.token)).toBeUndefined();
  });

  it('revokes a ticket', () => {
    const { registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 1000 });
    expect(registry.revoke(ticket.token)).toBe(true);
    expect(registry.verify(ticket.token)).toBeUndefined();
    expect(registry.revoke(ticket.token)).toBe(false);
  });

  it('lists only live tickets', () => {
    const { clock, registry } = setup();
    const live = registry.create({ sessionId: 'a', ttlMs: 5000 });
    const revoked = registry.create({ sessionId: 'b', ttlMs: 5000 });
    registry.create({ sessionId: 'c', ttlMs: 1000 });
    registry.revoke(revoked.token);
    clock.advance(1000);
    expect(registry.list().map((ticket) => ticket.sessionId)).toEqual([live.sessionId]);
  });

  it('queues suggestions as plain data and returns them oldest first', () => {
    const { clock, registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 60_000 });
    const first = registry.submitSuggestion(ticket.token, 'open the settings page');
    clock.advance(10);
    const second = registry.submitSuggestion(ticket.token, 'click save');
    expect(first).toEqual({ sessionId: 'session-1', text: 'open the settings page', at: 0 });
    expect(second).toEqual({ sessionId: 'session-1', text: 'click save', at: 10 });
    expect(registry.suggestions(ticket.token)).toEqual([first, second]);
  });

  it('returns copies, so callers cannot mutate the queue', () => {
    const { registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 60_000 });
    registry.submitSuggestion(ticket.token, 'hello');
    const queue = registry.suggestions(ticket.token);
    expect(queue).not.toBe(registry.suggestions(ticket.token));
    const [suggestion] = queue;
    if (suggestion) suggestion.text = 'tampered';
    expect(registry.suggestions(ticket.token)[0]?.text).toBe('hello');
  });

  it('rejects an unknown token everywhere', () => {
    const { registry } = setup();
    expect(registry.verify('nope')).toBeUndefined();
    expect(registry.revoke('nope')).toBe(false);
    expect(registry.submitSuggestion('nope', 'hello')).toBeUndefined();
    expect(registry.suggestions('nope')).toEqual([]);
  });

  it('treats an expired share as invalid for suggestions', () => {
    const { clock, registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 100 });
    registry.submitSuggestion(ticket.token, 'before expiry');
    clock.advance(100);
    expect(registry.submitSuggestion(ticket.token, 'after expiry')).toBeUndefined();
    expect(registry.suggestions(ticket.token)).toEqual([]);
  });

  it('caps suggestion text', () => {
    const { registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 60_000 });
    const long = 'x'.repeat(MAX_SUGGESTION_LENGTH + 500);
    expect(registry.submitSuggestion(ticket.token, long)?.text).toHaveLength(MAX_SUGGESTION_LENGTH);
  });

  it('keeps at most the configured number of suggestions per share', () => {
    const { registry } = setup();
    const ticket = registry.create({ sessionId: 'session-1', ttlMs: 60_000 });
    for (let index = 0; index < MAX_SUGGESTIONS_PER_SHARE + 5; index++) {
      registry.submitSuggestion(ticket.token, `suggestion ${index}`);
    }
    const queue = registry.suggestions(ticket.token);
    expect(queue).toHaveLength(MAX_SUGGESTIONS_PER_SHARE);
    expect(queue[0]?.text).toBe('suggestion 5');
    expect(queue.at(-1)?.text).toBe(`suggestion ${MAX_SUGGESTIONS_PER_SHARE + 4}`);
  });
});
