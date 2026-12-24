import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AxNode, AxSnapshot, AxSource } from './ax.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Error(`${path}: expected a string`);
  return value;
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${path}: expected a boolean`);
  return value;
}

function expectNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${path}: expected a finite number`);
  }
  return value;
}

function parseBounds(value: unknown, path: string): AxNode['bounds'] {
  if (!isRecord(value)) throw new Error(`${path}: expected an object`);
  return {
    x: expectNumber(value.x, `${path}.x`),
    y: expectNumber(value.y, `${path}.y`),
    width: expectNumber(value.width, `${path}.width`),
    height: expectNumber(value.height, `${path}.height`),
  };
}

/** Strict structural parse of one node: every contract field is checked, unknown ones rejected. */
function parseNode(value: unknown, path: string): AxNode {
  if (!isRecord(value)) throw new Error(`${path}: expected an object`);
  const allowed = new Set([
    'role',
    'name',
    'value',
    'bounds',
    'enabled',
    'focused',
    'offscreen',
    'automationId',
    'children',
  ]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${path}: unexpected key "${key}"`);
  }
  if (!Array.isArray(value.children)) throw new Error(`${path}.children: expected an array`);
  const children = value.children.map((child, index) =>
    parseNode(child, `${path}.children[${index}]`),
  );
  return {
    role: expectString(value.role, `${path}.role`),
    name: expectString(value.name, `${path}.name`),
    ...(value.value === undefined ? {} : { value: expectString(value.value, `${path}.value`) }),
    bounds: parseBounds(value.bounds, `${path}.bounds`),
    enabled: expectBoolean(value.enabled, `${path}.enabled`),
    focused: expectBoolean(value.focused, `${path}.focused`),
    offscreen: expectBoolean(value.offscreen, `${path}.offscreen`),
    ...(value.automationId === undefined
      ? {}
      : { automationId: expectString(value.automationId, `${path}.automationId`) }),
    children,
  };
}

function parseSnapshot(value: unknown): AxSnapshot {
  if (!isRecord(value)) throw new Error('snapshot: expected an object');
  if (!isRecord(value.window)) throw new Error('window: expected an object');
  if (!Array.isArray(value.nodes)) throw new Error('nodes: expected an array');
  const bounds =
    value.window.bounds === undefined
      ? undefined
      : parseBounds(value.window.bounds, 'window.bounds');
  return {
    window: {
      app: expectString(value.window.app, 'window.app'),
      title: expectString(value.window.title, 'window.title'),
      ...(value.window.handle === undefined
        ? {}
        : { handle: expectString(value.window.handle, 'window.handle') }),
      ...(bounds === undefined ? {} : { bounds }),
    },
    nodes: value.nodes.map((node, index) => parseNode(node, `nodes[${index}]`)),
    capturedAt: expectNumber(value.capturedAt, 'capturedAt'),
  };
}

function flatten(nodes: AxNode[]): AxNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

function readNotepadFixture(): AxSnapshot {
  const raw: unknown = JSON.parse(readFileSync(resolve('tests/fixtures/uia/notepad.json'), 'utf8'));
  return parseSnapshot(raw);
}

describe('AX perception contract', () => {
  it('serves a timestamped tree and degrades to undefined when unavailable', async () => {
    const snapshot: AxSnapshot = {
      window: { app: 'notepad.exe', title: 'Untitled - Notepad' },
      capturedAt: 100,
      nodes: [
        {
          role: 'Edit',
          name: 'Text Editor',
          bounds: { x: 0, y: 0, width: 10, height: 10 },
          enabled: true,
          focused: true,
          offscreen: false,
          children: [],
        },
      ],
    };
    const available: AxSource = { axSnapshot: async () => snapshot };
    expect(await available.axSnapshot(snapshot.window)).toBe(snapshot);

    const unavailable: AxSource = { axSnapshot: async () => undefined };
    expect(await unavailable.axSnapshot(snapshot.window)).toBeUndefined();
  });
});

describe('UIA Notepad fixture', () => {
  it('parses and validates against the AX contract', () => {
    const fixture = readNotepadFixture();
    expect(fixture.window).toMatchObject({
      app: 'notepad.exe',
      title: 'Untitled - Notepad',
      handle: '132744',
    });
    expect(fixture.capturedAt).toBeGreaterThan(0);
    expect(fixture.nodes).toHaveLength(1);
    expect(fixture.nodes[0]?.role).toBe('Window');
  });

  it('describes menus, a focused edit box, buttons and an offscreen item', () => {
    const nodes = flatten(readNotepadFixture().nodes);
    const roles = new Set(nodes.map((node) => node.role));
    expect(roles).toEqual(
      new Set(['Window', 'TitleBar', 'Button', 'MenuBar', 'MenuItem', 'Edit', 'StatusBar', 'Text']),
    );

    const focused = nodes.filter((node) => node.focused);
    expect(focused).toHaveLength(1);
    expect(focused[0]).toMatchObject({
      role: 'Edit',
      name: 'Text Editor',
      value: 'Hello from Journey.',
      automationId: '15',
    });

    expect(nodes.filter((node) => node.role === 'Button').map((node) => node.name)).toEqual([
      'Minimize',
      'Maximize',
      'Close',
    ]);
    expect(nodes.filter((node) => node.role === 'MenuItem').map((node) => node.name)).toEqual([
      'File',
      'Save',
      'Edit',
      'Format',
      'View',
      'Help',
    ]);
    expect(nodes.find((node) => node.automationId === 'FileSave')).toMatchObject({
      role: 'MenuItem',
      name: 'Save',
      offscreen: true,
    });
  });
});
