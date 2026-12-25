import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import {
  DoubleEscapeDetector,
  SyntheticInputGate,
  parseInputMonitorLine,
  startInputMonitor,
  type InputMonitorEvent,
} from './input-monitor.js';

describe('parseInputMonitorLine', () => {
  it('parses keyboard and mouse events', () => {
    expect(
      parseInputMonitorLine('{"type":"input","source":"keyboard","key":"Escape","injected":false}'),
    ).toEqual({ type: 'input', source: 'keyboard', key: 'Escape', injected: false });
    expect(
      parseInputMonitorLine('{"type":"input","source":"mouse","action":"down","injected":true}'),
    ).toEqual({ type: 'input', source: 'mouse', action: 'down', injected: true });
  });

  it('ignores ready, error and malformed lines', () => {
    expect(parseInputMonitorLine('{"type":"ready"}')).toBeUndefined();
    expect(parseInputMonitorLine('not json')).toBeUndefined();
    expect(parseInputMonitorLine('{"type":"input","source":"mouse"}')).toBeUndefined();
  });
});

describe('SyntheticInputGate', () => {
  const key = (injected: boolean) =>
    ({ source: 'keyboard', key: 'Escape', vk: 0x1b, injected }) as const;
  const mouse = (action: string, injected: boolean) =>
    ({ source: 'mouse', action, injected }) as const;

  it('suppresses helper input while acting but lets real input stop the action', () => {
    const gate = new SyntheticInputGate({ trailingMs: 300 });
    expect(gate.isSuppressed(key(false), 1_000)).toBe(false);
    gate.enter();
    expect(gate.isSuppressed(key(true), 1_000)).toBe(true);
    expect(gate.isSuppressed(mouse('move', false), 1_000)).toBe(true);
    expect(gate.isSuppressed(mouse('move', true), 1_000)).toBe(true);
    expect(gate.isSuppressed(mouse('down', true), 1_000)).toBe(true);
    expect(gate.isSuppressed(key(false), 1_000)).toBe(false);
    expect(gate.isSuppressed(mouse('down', false), 1_000)).toBe(false);
    expect(gate.isSuppressed(mouse('wheel', false), 1_000)).toBe(false);
    gate.leave(1_000);
    expect(gate.isSuppressed(key(true), 1_100)).toBe(true);
    expect(gate.isSuppressed(key(true), 1_300)).toBe(true);
    expect(gate.isSuppressed(key(true), 1_301)).toBe(false);
    expect(gate.isSuppressed(key(false), 1_050)).toBe(false);
  });

  it('lets real Escape presses through while active so double Escape can stop', () => {
    const gate = new SyntheticInputGate({ trailingMs: 300 });
    const detector = new DoubleEscapeDetector(800);
    gate.enter();
    expect(gate.isSuppressed(key(false), 1_000)).toBe(false);
    expect(detector.press(1_000)).toBe(false);
    expect(gate.isSuppressed(key(false), 1_100)).toBe(false);
    expect(detector.press(1_100)).toBe(true);
  });

  it('stays suppressed while nested actions overlap', () => {
    const gate = new SyntheticInputGate({ trailingMs: 100 });
    gate.enter();
    gate.enter();
    gate.leave(500);
    expect(gate.isSuppressed(key(true), 600)).toBe(true);
    gate.leave(600);
    expect(gate.isSuppressed(key(true), 650)).toBe(true);
    expect(gate.isSuppressed(key(true), 701)).toBe(false);
  });
});

describe('DoubleEscapeDetector', () => {
  it('fires only on two presses inside the window', () => {
    const detector = new DoubleEscapeDetector(800);
    expect(detector.press(1_000)).toBe(false);
    expect(detector.press(1_800)).toBe(true);
    expect(detector.press(2_000)).toBe(false);
    expect(detector.press(2_900)).toBe(false);
  });
});

describe('startInputMonitor', () => {
  it('does nothing on other platforms', async () => {
    const monitor = await startInputMonitor(() => undefined, { platform: 'linux' });
    expect(() => monitor.stop()).not.toThrow();
  });

  it('streams parsed events and cleans up on stop', async () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    stderr.resume = () => undefined;
    let killed = 0;
    const child = Object.assign(new EventEmitter(), {
      stdout: Object.assign(stdout, { setEncoding: () => undefined }),
      stderr,
      kill: () => {
        killed += 1;
        return true;
      },
    }) as unknown as ChildProcess;
    const events: InputMonitorEvent[] = [];
    let ready = 0;
    const monitor = await startInputMonitor((event) => events.push(event), {
      platform: 'win32',
      spawn: () => child,
      onReady: () => {
        ready += 1;
      },
    });

    stdout.emit('data', '{"type":"ready"}\n{"type":"input","source":"keyboard",');
    stdout.emit('data', '"key":"Escape","injected":false}\n');
    expect(ready).toBe(1);
    expect(events).toEqual([{ type: 'input', source: 'keyboard', key: 'Escape', injected: false }]);
    monitor.stop();
    expect(killed).toBe(1);
    monitor.stop();
    expect(killed).toBe(1);
  });
});
