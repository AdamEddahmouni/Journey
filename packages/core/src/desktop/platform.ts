import type { AgentSession } from '@journey/protocol';
import type { AxSource } from './perception/ax.js';
import { WindowsUiaSource } from './perception/windows-uia.js';
import type { DesktopSurface } from './surface.js';
import { createPowerShellRunner, WindowsDesktop, type PersistentHelperRunner } from './windows.js';

/** The platform names the agent session protocol accepts. */
export type AgentPlatform = AgentSession['platform'];

/** Human-facing names, so an error names the platform the way people do. */
const PLATFORM_LABELS: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

/**
 * A platform this build has no desktop adapter for. macOS and Linux are in the
 * protocol but not implemented yet; anything else is not even in the protocol.
 */
export class UnsupportedPlatformError extends Error {
  readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    const label = PLATFORM_LABELS[platform] ?? platform;
    super(`The desktop agent is not implemented on ${label} yet; only Windows is supported.`);
    this.name = 'UnsupportedPlatformError';
    this.platform = platform;
  }
}

/** Map a Node platform to the protocol's platform name. */
export function agentPlatform(platform: NodeJS.Platform = process.platform): AgentPlatform {
  switch (platform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'macos';
    case 'linux':
      return 'linux';
    default:
      throw new UnsupportedPlatformError(platform);
  }
}

/**
 * The desktop surface plus the accessibility source that share one helper
 * runner, and the handle that disposes that runner. The loop needs both so an
 * element target can be grounded against the live tree; constructing them from
 * one runner keeps helper startup and teardown in one place.
 */
export interface DesktopRuntime {
  surface: DesktopSurface;
  /** UI Automation source for the same desktop, when the platform has one. */
  ax?: AxSource;
  dispose(): void;
}

/**
 * Choose the desktop runtime for a platform. Windows is the only implemented
 * adapter; macOS and Linux report their platform instead of spawning the
 * Windows helper, which would fail with a confusing powershell error.
 */
export async function createDesktopRuntime(
  platform: NodeJS.Platform = process.platform,
): Promise<DesktopRuntime> {
  if (platform === 'win32') {
    const runner = await createPowerShellRunner();
    return {
      surface: new WindowsDesktop({ runner }),
      ax: new WindowsUiaSource({ runner }),
      dispose: () => runner.dispose(),
    };
  }
  throw new UnsupportedPlatformError(platform);
}

/**
 * Choose the desktop adapter for a platform. Kept for callers that only need
 * the surface. Prefer `createDesktopRuntime` when the loop also needs
 * accessibility grounding.
 *
 * `onRunner` receives the helper runner when one is created, so a long-lived
 * caller (the CLI) can dispose it; the surface itself stays the only return
 * value.
 */
export async function createDesktopSurface(
  platform: NodeJS.Platform = process.platform,
  onRunner?: (runner: PersistentHelperRunner) => void,
): Promise<DesktopSurface> {
  if (platform === 'win32') {
    const runner = await createPowerShellRunner();
    onRunner?.(runner);
    return new WindowsDesktop({ runner });
  }
  throw new UnsupportedPlatformError(platform);
}
