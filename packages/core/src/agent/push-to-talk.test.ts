import { describe, expect, it } from 'vitest';
import { PushToTalk, type PushToTalkEvents, type PushToTalkState } from './push-to-talk.js';

type LoggedEvent =
  | { type: 'start'; at: number }
  | { type: 'stop'; audioMs: number }
  | { type: 'cancel' }
  | { type: 'change'; state: PushToTalkState };

function record(): { events: PushToTalkEvents; log: LoggedEvent[] } {
  const log: LoggedEvent[] = [];
  return {
    log,
    events: {
      onStart: (at) => log.push({ type: 'start', at }),
      onStop: (audioMs) => log.push({ type: 'stop', audioMs }),
      onCancel: () => log.push({ type: 'cancel' }),
      onChange: (state) => log.push({ type: 'change', state }),
    },
  };
}

describe('PushToTalk', () => {
  it('starts listening on press and reports the timestamp', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(1_000);

    expect(ptt.state).toBe('listening');
    expect(log).toEqual([
      { type: 'start', at: 1_000 },
      { type: 'change', state: 'listening' },
    ]);
  });

  it('stops with the held duration on release', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(1_000);
    ptt.release(1_350);

    expect(ptt.state).toBe('processing');
    expect(log).toEqual([
      { type: 'start', at: 1_000 },
      { type: 'change', state: 'listening' },
      { type: 'stop', audioMs: 350 },
      { type: 'change', state: 'processing' },
    ]);
  });

  it('ignores a double press', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(1_000);
    ptt.press(1_200);

    expect(ptt.state).toBe('listening');
    expect(log).toEqual([
      { type: 'start', at: 1_000 },
      { type: 'change', state: 'listening' },
    ]);

    ptt.release(1_500);
    expect(log.at(-2)).toEqual({ type: 'stop', audioMs: 500 });
  });

  it('ignores a press while processing', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(0);
    ptt.release(100);
    ptt.press(200);

    expect(ptt.state).toBe('processing');
    expect(log.filter((event) => event.type === 'start')).toHaveLength(1);
  });

  it('ignores a release without a press', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.release(1_000);

    expect(ptt.state).toBe('idle');
    expect(log).toEqual([]);
  });

  it('ignores a release while processing', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(0);
    ptt.release(100);
    ptt.release(200);

    expect(ptt.state).toBe('processing');
    expect(log.filter((event) => event.type === 'stop')).toHaveLength(1);
  });

  it('cancels a hold without emitting onStop', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(500);
    ptt.cancel();

    expect(ptt.state).toBe('idle');
    expect(log).toEqual([
      { type: 'start', at: 500 },
      { type: 'change', state: 'listening' },
      { type: 'cancel' },
      { type: 'change', state: 'idle' },
    ]);
    expect(log.some((event) => event.type === 'stop')).toBe(false);
  });

  it('ignores cancel outside listening', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.cancel();

    ptt.press(0);
    ptt.release(100);
    ptt.cancel();

    expect(ptt.state).toBe('processing');
    expect(log.some((event) => event.type === 'cancel')).toBe(false);
  });

  it('finishes processing back to idle', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events });

    ptt.press(0);
    ptt.release(100);
    ptt.finish();

    expect(ptt.state).toBe('idle');
    expect(log.at(-1)).toEqual({ type: 'change', state: 'idle' });

    ptt.finish();
    expect(log.filter((event) => event.type === 'change' && event.state === 'idle')).toHaveLength(
      1,
    );
  });

  it('caps the reported hold at maxHoldMs', () => {
    const { events, log } = record();
    const ptt = new PushToTalk({ events, maxHoldMs: 5_000 });

    ptt.press(0);
    ptt.release(8_000);

    expect(log).toContainEqual({ type: 'stop', audioMs: 5_000 });
  });

  it('reports heldMs only while listening', () => {
    const { events } = record();
    const ptt = new PushToTalk({ events });

    expect(ptt.heldMs).toBe(0);

    ptt.press(1_000);
    expect(ptt.heldMs).toBe(0);

    ptt.release(1_500);
    expect(ptt.heldMs).toBe(0);

    ptt.finish();
    expect(ptt.heldMs).toBe(0);
  });
});
