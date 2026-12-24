import type { DesktopWindow } from '../surface.js';
import type { HelperOutput, HelperRunner } from '../windows.js';
import type { AxNode, AxSnapshot, AxSource } from './ax.js';

/** The helper command that dumps one window's UI Automation tree as JSON. */
export const UIA_COMMAND = 'uia-tree';
/** How deep below the window element the helper walks. */
export const UIA_MAX_DEPTH = 8;
/** How many nodes one tree may contain before the helper truncates it. */
export const UIA_MAX_NODES = 500;
/** Default time a snapshot waits for the helper before degrading to pixels. */
export const DEFAULT_UIA_TIMEOUT_MS = 2500;

export interface WindowsUiaSourceOptions {
  runner: HelperRunner;
  /** How long one snapshot may take; a hung tree resolves as unavailable. */
  timeoutMs?: number;
  /** Clock for the snapshot timestamp; injectable for tests. */
  now?: () => number;
}

/**
 * Reads a window's UI Automation tree through the embedded Windows helper.
 *
 * Every failure mode - a timeout, a helper error, malformed JSON, an empty
 * tree - resolves to `undefined`, so grounding can fall back to pixels. It
 * never throws into the agent loop and never waits past its timeout.
 */
export class WindowsUiaSource implements AxSource {
  private readonly runner: HelperRunner;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(options: WindowsUiaSourceOptions) {
    this.runner = options.runner;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_UIA_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  async axSnapshot(window: DesktopWindow): Promise<AxSnapshot | undefined> {
    const handle = window.handle;
    if (handle === undefined) return undefined;
    const output = await withTimeout(
      () => this.runner.run(UIA_COMMAND, handle, String(this.timeoutMs)),
      this.timeoutMs,
    );
    if (output === undefined) return undefined;
    const nodes = parseUiaTree(output.stdout);
    if (nodes === undefined) return undefined;
    return { window, nodes, capturedAt: this.now() };
  }
}

/**
 * Wait for a helper run, resolving `undefined` when it rejects or outlives the
 * timeout. The losing promise keeps a rejection handler, so a late failure
 * cannot surface as an unhandled rejection.
 */
async function withTimeout(
  run: () => Promise<HelperOutput>,
  timeoutMs: number,
): Promise<HelperOutput | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  const attempt = Promise.resolve()
    .then(run)
    .catch(() => undefined);
  try {
    return await Promise.race([attempt, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseBounds(value: unknown): AxNode['bounds'] | undefined {
  if (!isRecord(value)) return undefined;
  const { x, y, width, height } = value;
  if (!finiteNumber(x) || !finiteNumber(y) || !finiteNumber(width) || !finiteNumber(height)) {
    return undefined;
  }
  return { x, y, width, height };
}

function parseNode(value: unknown): AxNode | undefined {
  if (!isRecord(value)) return undefined;
  const { role, name, enabled, focused, offscreen } = value;
  if (typeof role !== 'string' || typeof name !== 'string') return undefined;
  if (typeof enabled !== 'boolean' || typeof focused !== 'boolean') return undefined;
  if (typeof offscreen !== 'boolean') return undefined;
  const bounds = parseBounds(value.bounds);
  if (bounds === undefined) return undefined;
  const rawChildren: unknown = value.children ?? [];
  if (!Array.isArray(rawChildren)) return undefined;
  const children: AxNode[] = [];
  for (const child of rawChildren) {
    const parsed = parseNode(child);
    if (parsed === undefined) return undefined;
    children.push(parsed);
  }
  const node: AxNode = { role, name, bounds, enabled, focused, offscreen, children };
  if (typeof value.value === 'string') node.value = value.value;
  if (typeof value.automationId === 'string' && value.automationId !== '') {
    node.automationId = value.automationId;
  }
  return node;
}

/**
 * Parse the helper's UIA JSON (`{ nodes: [...] }`) into contract nodes.
 * Anything malformed - bad JSON, a missing field, a wrong type - and an empty
 * tree are treated as an unavailable tree.
 */
export function parseUiaTree(stdout: string): AxNode[] | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(raw) || !Array.isArray(raw.nodes)) return undefined;
  const nodes: AxNode[] = [];
  for (const entry of raw.nodes) {
    const node = parseNode(entry);
    if (node === undefined) return undefined;
    nodes.push(node);
  }
  return nodes.length === 0 ? undefined : nodes;
}
