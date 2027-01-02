import type { DesktopAction } from '@journey/protocol';
import type { AxSnapshot, AxSource } from './perception/ax.js';
import {
  frameGeometryOf,
  type ScreenFrame,
  type DesktopSurface,
  type DesktopWindow,
  type FrameGeometry,
  type PerformOptions,
  type PerformResult,
} from './surface.js';

/** A 1x1 transparent PNG, enough for tests that only need a frame. */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** The frame is one pixel, so the default geometry is one pixel at the origin. */
const DEFAULT_FRAME_GEOMETRY = frameGeometryOf(
  { x: 0, y: 0, width: 1, height: 1 },
  { width: 1, height: 1 },
);

/**
 * One scripted accessibility tree: a single snapshot, a sequence served one
 * per call (the last repeats), or a live provider. A sequence scripts a stale
 * snapshot followed by a fresh one; a provider returning undefined simulates a
 * tree that is unavailable.
 */
export type FakeAxTree = AxSnapshot | AxSnapshot[] | (() => AxSnapshot | undefined);

export interface FakeDesktopOptions {
  /**
   * Accessibility trees keyed by window handle, or by app identity when the
   * window has no handle. A handle key is tried before the app key.
   */
  axTrees?: Record<string, FakeAxTree>;
  /** Geometry reported by captureFrame; defaults to a 1x1 frame at the origin. */
  frameGeometry?: FrameGeometry;
}

/** An in-memory desktop with deterministic windows and a full action log. */
export class FakeDesktop implements DesktopSurface, AxSource {
  windows: DesktopWindow[];
  frontIndex = 0;
  performed: DesktopAction[] = [];
  axTrees: Record<string, FakeAxTree>;
  /** What captureFrame reports; tests set a realistic screen to exercise mapping. */
  frameGeometry: FrameGeometry;
  private axCursors = new Map<string, number>();

  constructor(
    windows: DesktopWindow[] = [{ app: 'notepad.exe', title: 'Untitled - Notepad' }],
    options: FakeDesktopOptions = {},
  ) {
    this.windows = [...windows];
    this.axTrees = { ...options.axTrees };
    this.frameGeometry = options.frameGeometry ?? DEFAULT_FRAME_GEOMETRY;
  }

  async frontWindow(): Promise<DesktopWindow | undefined> {
    return this.windows[this.frontIndex];
  }

  async listWindows(): Promise<DesktopWindow[]> {
    return [...this.windows];
  }

  async perform(action: DesktopAction, options: PerformOptions = {}): Promise<PerformResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch' };
    this.performed.push(action);
    if (action.kind === 'window') {
      if (action.operation === 'launch') {
        this.windows.push({ app: action.app, title: action.app });
      }
      const index = this.windows.findIndex((window) => window.app === action.app);
      if (action.operation === 'focus') {
        if (index === -1) return { ok: false, detail: 'no such window' };
        this.frontIndex = index;
      }
      if (action.operation === 'close') {
        if (index === -1) return { ok: false, detail: 'no such window' };
        this.windows.splice(index, 1);
        this.frontIndex = 0;
      }
    }
    return { ok: true };
  }

  async capture(): Promise<Buffer> {
    return TINY_PNG;
  }

  async captureFrame(): Promise<ScreenFrame> {
    return { png: TINY_PNG, geometry: this.frameGeometry };
  }

  /** Replace or remove one window's scripted tree; its sequence starts over. */
  setAxTree(key: string, tree: FakeAxTree | undefined): void {
    if (tree === undefined) {
      delete this.axTrees[key];
    } else {
      this.axTrees[key] = tree;
    }
    this.axCursors.delete(key);
  }

  private scriptedTree(window: DesktopWindow): { key: string; tree: FakeAxTree } | undefined {
    const keys = window.handle === undefined ? [window.app] : [window.handle, window.app];
    for (const key of keys) {
      const tree = this.axTrees[key];
      if (tree !== undefined) return { key, tree };
    }
    return undefined;
  }

  async axSnapshot(window: DesktopWindow): Promise<AxSnapshot | undefined> {
    const scripted = this.scriptedTree(window);
    if (scripted === undefined) return undefined;
    const { key, tree } = scripted;
    if (typeof tree === 'function') return tree();
    if (!Array.isArray(tree)) return tree;
    if (tree.length === 0) return undefined;
    const index = Math.min(this.axCursors.get(key) ?? 0, tree.length - 1);
    this.axCursors.set(key, index + 1);
    return tree[index];
  }
}
