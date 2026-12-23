import { describe, expect, it } from 'vitest';
import { FakeDesktop } from './fake.js';
import type { AxNode, AxSnapshot } from './perception/ax.js';
import { frameGeometryOf } from './surface.js';

const window = { app: 'notepad.exe', title: 'Untitled - Notepad', handle: '42' };

function node(role: string, name: string, focused = false): AxNode {
  return {
    role,
    name,
    bounds: { x: 0, y: 0, width: 100, height: 20 },
    enabled: true,
    focused,
    offscreen: false,
    children: [],
  };
}

/** A tree whose focus sits on one named control, captured at a given time. */
function snapshot(capturedAt: number, focusedName: string): AxSnapshot {
  return {
    window,
    capturedAt,
    nodes: [
      {
        ...node('Window', 'Untitled - Notepad'),
        children: [
          node('Edit', 'Text Editor', focusedName === 'Text Editor'),
          node('Button', 'Save', focusedName === 'Save'),
        ],
      },
    ],
  };
}

function focusedNames(tree: AxSnapshot | undefined): string[] {
  const walk = (nodes: AxNode[]): string[] =>
    nodes.flatMap((child) => [...(child.focused ? [child.name] : []), ...walk(child.children)]);
  return tree === undefined ? [] : walk(tree.nodes);
}

describe('FakeDesktop AX provider', () => {
  it('returns undefined when no AX data is supplied', async () => {
    const desktop = new FakeDesktop([window]);
    await expect(desktop.axSnapshot(window)).resolves.toBeUndefined();
  });

  it('serves a tree keyed by window handle before the app identity', async () => {
    const tree = snapshot(10, 'Text Editor');
    const byApp = snapshot(5, 'Save');
    const desktop = new FakeDesktop([window], {
      axTrees: { '42': tree, 'notepad.exe': byApp },
    });
    expect(await desktop.axSnapshot(window)).toBe(tree);
  });

  it('falls back to app identity when the window has no handle', async () => {
    const bare = { app: 'notepad.exe', title: 'Untitled - Notepad' };
    const tree = { ...snapshot(10, 'Text Editor'), window: bare };
    const desktop = new FakeDesktop([bare], { axTrees: { 'notepad.exe': tree } });
    expect(await desktop.axSnapshot(bare)).toBe(tree);
  });

  it('scripts a stale snapshot before the fresh one and repeats the last', async () => {
    const stale = snapshot(10, 'Text Editor');
    const fresh = snapshot(20, 'Save');
    const desktop = new FakeDesktop([window], { axTrees: { '42': [stale, fresh] } });

    const first = await desktop.axSnapshot(window);
    expect(first?.capturedAt).toBe(10);
    expect(focusedNames(first)).toEqual(['Text Editor']);

    const second = await desktop.axSnapshot(window);
    expect(second?.capturedAt).toBe(20);
    expect(focusedNames(second)).toEqual(['Save']);

    expect(await desktop.axSnapshot(window)).toBe(fresh);
  });

  it('reflects a changed focus after setAxTree', async () => {
    const desktop = new FakeDesktop([window], { axTrees: { '42': snapshot(10, 'Text Editor') } });
    expect(focusedNames(await desktop.axSnapshot(window))).toEqual(['Text Editor']);

    desktop.setAxTree('42', snapshot(20, 'Save'));
    expect(focusedNames(await desktop.axSnapshot(window))).toEqual(['Save']);
  });

  it('returns undefined when the provider reports an unavailable tree', async () => {
    const desktop = new FakeDesktop([window], { axTrees: { '42': () => undefined } });
    await expect(desktop.axSnapshot(window)).resolves.toBeUndefined();
  });

  it('removes a tree when setAxTree is given undefined', async () => {
    const desktop = new FakeDesktop([window], { axTrees: { '42': snapshot(10, 'Text Editor') } });
    desktop.setAxTree('42', undefined);
    await expect(desktop.axSnapshot(window)).resolves.toBeUndefined();
  });

  it('leaves window behavior unchanged when AX data is supplied', async () => {
    const desktop = new FakeDesktop([window], { axTrees: { '42': snapshot(10, 'Text Editor') } });
    expect(await desktop.frontWindow()).toEqual(window);
    expect(await desktop.listWindows()).toEqual([window]);
    expect(
      await desktop.perform({ kind: 'window', id: 'a1', operation: 'focus', app: 'notepad.exe' }),
    ).toEqual({ ok: true });
    expect(desktop.performed).toHaveLength(1);
  });

  it('reports the configured frame geometry with the frame', async () => {
    const geometry = frameGeometryOf(
      { x: -100, y: 50, width: 200, height: 100 },
      { width: 100, height: 50 },
    );
    const desktop = new FakeDesktop([window], { frameGeometry: geometry });
    const captured = await desktop.captureFrame();
    expect(captured.geometry).toEqual(geometry);
    expect(captured.png).toEqual(await desktop.capture());
  });

  it('defaults to a one-pixel frame at the origin', async () => {
    const desktop = new FakeDesktop([window]);
    expect((await desktop.captureFrame()).geometry).toEqual({
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      frame: { width: 1, height: 1 },
      scale: 1,
    });
  });
});
