import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HelperOutput, HelperRunner } from '../windows.js';
import type { AxNode } from './ax.js';
import { DEFAULT_UIA_TIMEOUT_MS, WindowsUiaSource, parseUiaTree } from './windows-uia.js';

interface UiaFixture {
  window: { app: string; title: string; handle?: string };
  capturedAt: number;
  nodes: AxNode[];
}

class FakeRunner implements HelperRunner {
  calls: string[][] = [];
  respond: (command: string, args: string[]) => Promise<HelperOutput> = async () => ({
    stdout: '',
    stderr: '',
  });

  async run(command: string, ...args: string[]): Promise<HelperOutput> {
    this.calls.push([command, ...args]);
    return this.respond(command, args);
  }
}

function notepadFixture(): UiaFixture {
  return JSON.parse(readFileSync(resolve('tests/fixtures/uia/notepad.json'), 'utf8')) as UiaFixture;
}

function flatten(nodes: AxNode[]): AxNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

function treeRunner(nodes: AxNode[]): FakeRunner {
  const runner = new FakeRunner();
  runner.respond = async () => ({ stdout: JSON.stringify({ nodes }), stderr: '' });
  return runner;
}

describe('WindowsUiaSource', () => {
  it('parses the captured UIA fixture into a snapshot for the requested window', async () => {
    const fixture = notepadFixture();
    const runner = treeRunner(fixture.nodes);
    const source = new WindowsUiaSource({ runner, now: () => 1798000000123 });

    const snapshot = await source.axSnapshot(fixture.window);

    expect(snapshot).toBeDefined();
    expect(snapshot?.window).toBe(fixture.window);
    expect(snapshot?.capturedAt).toBe(1798000000123);
    expect(snapshot?.nodes).toEqual(fixture.nodes);
    expect(runner.calls).toEqual([['uia-tree', '132744', String(DEFAULT_UIA_TIMEOUT_MS)]]);
  });

  it('maps focus, offscreen, bounds, value and automationId fields', () => {
    const nodes = parseUiaTree(JSON.stringify({ nodes: notepadFixture().nodes }));
    expect(nodes).toBeDefined();
    const all = flatten(nodes ?? []);

    const edit = all.find((node) => node.role === 'Edit');
    expect(edit).toMatchObject({
      name: 'Text Editor',
      value: 'Hello from Journey.',
      bounds: { x: 120, y: 136, width: 920, height: 560 },
      enabled: true,
      focused: true,
      offscreen: false,
      automationId: '15',
    });

    const save = all.find((node) => node.automationId === 'FileSave');
    expect(save).toMatchObject({ role: 'MenuItem', name: 'Save', offscreen: true });
    expect(save?.focused).toBe(false);

    expect(all.find((node) => node.role === 'TitleBar')).not.toHaveProperty('automationId');
    expect(all.find((node) => node.role === 'StatusBar')).not.toHaveProperty('value');
  });

  it('returns undefined for malformed JSON', async () => {
    const runner = new FakeRunner();
    runner.respond = async () => ({ stdout: 'not json', stderr: '' });
    await expect(
      new WindowsUiaSource({ runner }).axSnapshot(notepadFixture().window),
    ).resolves.toBeUndefined();
  });

  it('returns undefined for JSON that does not match the tree shape', () => {
    expect(parseUiaTree(JSON.stringify({ nodes: [{ role: 'Edit' }] }))).toBeUndefined();
    expect(
      parseUiaTree(
        JSON.stringify({
          nodes: [
            {
              role: 'Edit',
              name: 'Text Editor',
              bounds: { x: 0, y: 0, width: 'wide', height: 20 },
              enabled: true,
              focused: false,
              offscreen: false,
              children: [],
            },
          ],
        }),
      ),
    ).toBeUndefined();
    expect(parseUiaTree(JSON.stringify({ tree: [] }))).toBeUndefined();
  });

  it('returns undefined when the helper fails', async () => {
    const runner = new FakeRunner();
    runner.respond = async () => {
      throw new Error('helper crashed');
    };
    await expect(
      new WindowsUiaSource({ runner }).axSnapshot(notepadFixture().window),
    ).resolves.toBeUndefined();
  });

  it('returns undefined instead of blocking past the timeout', async () => {
    const runner = new FakeRunner();
    runner.respond = () => new Promise<HelperOutput>(() => {});
    const source = new WindowsUiaSource({ runner, timeoutMs: 10 });

    await expect(source.axSnapshot(notepadFixture().window)).resolves.toBeUndefined();
    expect(runner.calls).toEqual([['uia-tree', '132744', '10']]);
  });

  it('returns undefined for an empty tree', async () => {
    const runner = treeRunner([]);
    await expect(
      new WindowsUiaSource({ runner }).axSnapshot(notepadFixture().window),
    ).resolves.toBeUndefined();
  });

  it('returns undefined without running the helper when the window has no handle', async () => {
    const runner = new FakeRunner();
    const source = new WindowsUiaSource({ runner });
    await expect(
      source.axSnapshot({ app: 'notepad.exe', title: 'Untitled - Notepad' }),
    ).resolves.toBeUndefined();
    expect(runner.calls).toHaveLength(0);
  });
});
