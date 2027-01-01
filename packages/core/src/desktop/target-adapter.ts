/**
 * Desktop family behind the universal `TargetAdapter` contract (ADR 0011).
 *
 * This wrapper delegates live desktop contract calls to an existing
 * `DesktopSurface` (the per-OS adapters or a fake surface in tests). It adds
 * no second desktop engine and changes neither the desktop action set nor the
 * desktop agent loop. The policy engine classifies every action before the
 * loop or the orchestration runner dispatches it; the adapter only executes a
 * validated action from the closed desktop set and reports the result.
 */

import { desktopActionSchema, type DesktopAction } from '@journey/protocol';
import { assembleAxExcerpt, type AxExcerpt } from '../agent/context.js';
import {
  unsupportedTargetOperation,
  type TargetAdapter,
  type TargetAdapterOperation,
  type TargetCallOptions,
  type TargetCapabilities,
  type TargetCaptureResult,
  type TargetDiscoveryResult,
  type TargetIdentity,
  type TargetObservationResult,
  type TargetPlatform,
  type TargetResult,
  type TargetVerificationResult,
} from '../target/index.js';
import type { AxSource } from './perception/ax.js';
import type { DesktopSurface, DesktopWindow, FrameGeometry } from './surface.js';

/** One validated desktop action for the `interact` contract operation. */
export type DesktopTargetAction = DesktopAction;

/** One bounded literal desktop wait condition for `synchronize`. */
export type DesktopSynchronizeCondition = Extract<DesktopAction, { kind: 'waitFor' }>;

/**
 * Desktop target binding. The desktop is already running; the adapter attaches
 * to it. `windowId` pins keyboard input to one window discovered through
 * `discover`; absent attaches to the whole desktop.
 */
export interface DesktopTargetBinding {
  /** Opaque window identity returned by `discover`. */
  windowId?: string;
}

/** Bounded, untrusted window summary returned by `observe`. */
export interface DesktopObservationWindow {
  id: string;
  app: string;
  title: string;
}

/** Bounded desktop state returned by `observe`; text is untrusted data. */
export interface DesktopObservation {
  frontWindow?: { app: string; title: string };
  windows: DesktopObservationWindow[];
  ax?: { text: string; stats: AxExcerpt['stats'] };
}

/** One bounded screen frame returned by `capture`. */
export interface DesktopCapture {
  png: Buffer;
  geometry?: FrameGeometry;
  bytes: number;
}

/**
 * Contract operations the desktop family supports. `verifyState` and `reset`
 * fail closed with a typed `unsupported` result because the closed desktop
 * action set has no assertion and the desktop declares no reset state.
 */
export const DESKTOP_ADAPTER_OPERATIONS = [
  'capabilities',
  'discover',
  'launchOrAttach',
  'observe',
  'interact',
  'capture',
  'synchronize',
  'cleanup',
] as const satisfies readonly TargetAdapterOperation[];

export interface DesktopTargetAdapterOptions {
  /** Desktop surface to drive. The adapter does not own or dispose it. */
  surface: DesktopSurface;
  /** Accessibility source for the bounded `observe` excerpt, when available. */
  ax?: AxSource;
  /**
   * Host platform override for capability checks and tests. Defaults to
   * `process.platform`. An unsupported platform reports only capabilities and
   * cleanup; live operations fail closed as unsupported.
   */
  platform?: NodeJS.Platform | TargetPlatform;
  /** Maximum capture bytes returned by `capture`. Default 5 MB. */
  captureBytes?: number;
  /** Maximum identities returned by `discover`. Default 50. */
  discoveryTargets?: number;
}

const MAX_DETAIL_CHARS = 400;
const DEFAULT_CAPTURE_BYTES = 5 * 1024 * 1024;
const DEFAULT_DISCOVERY_TARGETS = 50;
const WINDOW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/;

function targetPlatformFor(platform: NodeJS.Platform | TargetPlatform): TargetPlatform | undefined {
  switch (platform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'macos';
    case 'linux':
      return 'linux';
    case 'windows':
    case 'macos':
    case 'fake':
      return platform;
    default:
      return undefined;
  }
}

function boundedDetail(value: string | undefined, fallback: string): string {
  const text = value?.trim() ?? '';
  if (text.length === 0) return fallback;
  return text.length <= MAX_DETAIL_CHARS ? text : `${text.slice(0, MAX_DETAIL_CHARS - 1)}…`;
}

/** Remove control characters and bound untrusted window text. */
function boundedText(value: string, max: number): string {
  const clean = value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

/** Application identity without directory components: identity never carries a path. */
function boundedAppName(app: string): string {
  const base =
    app
      .split(/[\\/]/)
      .filter((part) => part.length > 0)
      .pop() ?? '';
  return boundedText(base, 120);
}

function hashIdentity(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function identityBaseId(window: DesktopWindow): string {
  return `window-${hashIdentity(`${window.handle ?? ''}\u0000${window.app}\u0000${window.title}`)}`;
}

function validBounds(
  bounds: DesktopWindow['bounds'],
): { x: number; y: number; width: number; height: number } | undefined {
  if (bounds === undefined) return undefined;
  const { x, y, width, height } = bounds;
  if (
    ![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    return undefined;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  };
}

interface ListedWindows {
  windows: DesktopWindow[];
  targets: TargetIdentity[];
  byId: Map<string, DesktopWindow>;
}

/**
 * Desktop adapter behind `TargetAdapter`. It attaches to an existing desktop
 * surface, lists windows through `discover`, reads bounded state through
 * `observe`, captures bounded frames through `capture`, performs closed
 * desktop actions through `interact` and `synchronize`, and clears its state
 * through `cleanup`. It never starts an OS helper, never disposes the caller's
 * surface and never decides policy. `verifyState` and `reset` fail closed with
 * a typed `unsupported` result. On an unsupported host platform only
 * `capabilities` and `cleanup` are reported and live calls fail closed.
 */
export class DesktopTargetAdapter implements TargetAdapter<
  DesktopTargetAction,
  DesktopTargetBinding,
  DesktopSynchronizeCondition,
  unknown,
  DesktopObservation,
  DesktopCapture
> {
  private readonly surface: DesktopSurface;
  private readonly ax: AxSource | undefined;
  private readonly platform: TargetPlatform | undefined;
  private readonly captureBytes: number;
  private readonly discoveryTargets: number;
  private attached = false;
  private cleanedUp = false;
  private attaching = false;
  private boundWindow: DesktopWindow | undefined;

  constructor(options: DesktopTargetAdapterOptions) {
    this.surface = options.surface;
    this.ax = options.ax;
    this.platform = targetPlatformFor(options.platform ?? process.platform);
    this.captureBytes = options.captureBytes ?? DEFAULT_CAPTURE_BYTES;
    this.discoveryTargets = options.discoveryTargets ?? DEFAULT_DISCOVERY_TARGETS;
  }

  /** True while the adapter is attached to the desktop and not cleaned up. */
  get attachedTarget(): boolean {
    return this.attached;
  }

  capabilities(): TargetCapabilities {
    return {
      family: 'desktop',
      platform: this.platform ?? 'unsupported',
      operations:
        this.platform === undefined
          ? (['capabilities', 'cleanup'] as const)
          : [...DESKTOP_ADAPTER_OPERATIONS],
      limits: {
        captureBytes: this.captureBytes,
        discoveryTargets: this.discoveryTargets,
      },
    };
  }

  async discover(options: TargetCallOptions = {}): Promise<TargetDiscoveryResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('discover');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    try {
      const listed = await this.listIdentities();
      if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
      return { ok: true, targets: listed.targets };
    } catch {
      return { ok: false, detail: 'The desktop windows could not be listed.' };
    }
  }

  async launchOrAttach(
    target: DesktopTargetBinding,
    options: TargetCallOptions = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('launchOrAttach');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp) return { ok: false, detail: 'The desktop target was cleaned up.' };
    if (this.attached || this.attaching) {
      return { ok: false, detail: 'The desktop target is already attached.' };
    }
    if (typeof target !== 'object' || target === null || Array.isArray(target)) {
      return { ok: false, detail: 'The desktop target binding is invalid.' };
    }
    const windowId = (target as { windowId?: unknown }).windowId;
    if (
      windowId !== undefined &&
      (typeof windowId !== 'string' || !WINDOW_ID_PATTERN.test(windowId))
    ) {
      return { ok: false, detail: 'The desktop target binding is invalid.' };
    }
    this.attaching = true;
    let boundWindow: DesktopWindow | undefined;
    try {
      if (windowId !== undefined) {
        const listed = await this.listIdentities();
        boundWindow = listed.byId.get(windowId);
        if (boundWindow === undefined) {
          return { ok: false, detail: 'The desktop window is not available.' };
        }
      }
    } catch {
      return { ok: false, detail: 'The desktop could not be found.' };
    } finally {
      this.attaching = false;
    }
    if (this.cleanedUp) return { ok: false, detail: 'The desktop target was cleaned up.' };
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    this.attached = true;
    this.boundWindow = boundWindow;
    return { ok: true };
  }

  async observe(
    options: TargetCallOptions = {},
  ): Promise<TargetObservationResult<DesktopObservation>> {
    if (this.platform === undefined) return unsupportedTargetOperation('observe');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached || this.cleanedUp) {
      return { ok: false, detail: 'The desktop target is not attached.' };
    }
    try {
      const listed = await this.listIdentities();
      const front = await this.surface.frontWindow();
      let ax: DesktopObservation['ax'];
      if (this.ax !== undefined && front !== undefined) {
        try {
          const excerpt = assembleAxExcerpt(await this.ax.axSnapshot(front));
          if (excerpt !== undefined) ax = { text: excerpt.text, stats: excerpt.stats };
        } catch {
          ax = undefined;
        }
      }
      if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
      return {
        ok: true,
        observation: {
          ...(front === undefined
            ? {}
            : {
                frontWindow: {
                  app: boundedAppName(front.app),
                  title: boundedText(front.title, 160),
                },
              }),
          windows: listed.windows.flatMap((window, index) => {
            const identity = listed.targets[index];
            if (identity === undefined) return [];
            return [
              {
                id: identity.id,
                app: boundedAppName(window.app),
                title: boundedText(window.title, 160),
              },
            ];
          }),
          ...(ax === undefined ? {} : { ax }),
        },
      };
    } catch {
      return { ok: false, detail: 'The desktop state could not be read.' };
    }
  }

  async interact(
    action: DesktopTargetAction,
    options: TargetCallOptions = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('interact');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached || this.cleanedUp) {
      return { ok: false, detail: 'The desktop target is not attached.' };
    }
    const parsed = desktopActionSchema.safeParse(action);
    if (!parsed.success) return { ok: false, detail: 'The desktop action is invalid.' };
    return this.perform(parsed.data, options, 'The desktop action failed.');
  }

  async capture(options: TargetCallOptions = {}): Promise<TargetCaptureResult<DesktopCapture>> {
    if (this.platform === undefined) return unsupportedTargetOperation('capture');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached || this.cleanedUp) {
      return { ok: false, detail: 'The desktop target is not attached.' };
    }
    try {
      let png: Buffer;
      let geometry: FrameGeometry | undefined;
      if (this.surface.captureFrame !== undefined) {
        const frame = await this.surface.captureFrame();
        png = frame.png;
        geometry = frame.geometry;
      } else {
        png = await this.surface.capture();
      }
      if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
      if (png.length > this.captureBytes) {
        return { ok: false, detail: 'The desktop capture exceeds the byte budget.' };
      }
      return {
        ok: true,
        capture: {
          png,
          ...(geometry === undefined ? {} : { geometry }),
          bytes: png.length,
        },
      };
    } catch {
      return { ok: false, detail: 'The desktop capture failed.' };
    }
  }

  async synchronize(
    condition: DesktopSynchronizeCondition,
    options: TargetCallOptions = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('synchronize');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached || this.cleanedUp) {
      return { ok: false, detail: 'The desktop target is not attached.' };
    }
    const parsed = desktopActionSchema.safeParse(condition);
    if (!parsed.success || parsed.data.kind !== 'waitFor') {
      return { ok: false, detail: 'The desktop wait condition is invalid.' };
    }
    return this.perform(parsed.data, options, 'The desktop wait failed.');
  }

  async verifyState(): Promise<TargetVerificationResult> {
    return unsupportedTargetOperation('verifyState');
  }

  async reset(): Promise<TargetResult> {
    return unsupportedTargetOperation('reset');
  }

  async cleanup(): Promise<void> {
    this.cleanedUp = true;
    this.attached = false;
    this.boundWindow = undefined;
  }

  /** Perform one validated desktop action on the surface with bounded errors. */
  private async perform(
    action: DesktopAction,
    options: TargetCallOptions,
    fallback: string,
  ): Promise<TargetResult> {
    try {
      const result = await this.surface.perform(action, {
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(this.boundWindow === undefined ? {} : { targetWindow: this.boundWindow }),
      });
      if (!result.ok) {
        return { ok: false, detail: boundedDetail(result.detail, fallback) };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        detail: boundedDetail(error instanceof Error ? error.message : undefined, fallback),
      };
    }
  }

  /** List bounded window identities and the window behind each identity. */
  private async listIdentities(): Promise<ListedWindows> {
    const windows = (await this.surface.listWindows()).slice(0, this.discoveryTargets);
    const targets: TargetIdentity[] = [];
    const byId = new Map<string, DesktopWindow>();
    windows.forEach((window, index) => {
      const base = identityBaseId(window);
      const id = byId.has(base) ? `${base}-${index + 1}` : base;
      byId.set(id, window);
      const bounds = validBounds(window.bounds);
      const metadata: Record<string, string | number | boolean> = {
        app: boundedAppName(window.app),
      };
      if (bounds !== undefined) {
        metadata.x = bounds.x;
        metadata.y = bounds.y;
        metadata.width = bounds.width;
        metadata.height = bounds.height;
      }
      const title = boundedText(window.title, 200);
      targets.push({
        id,
        family: 'desktop',
        ...(title.length === 0 ? {} : { label: title }),
        metadata,
      });
    });
    return { windows, targets, byId };
  }
}
