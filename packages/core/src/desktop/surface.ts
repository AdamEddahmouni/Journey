import type { AgentAction } from '@journey/protocol';

/** A top-level window the agent can see. */
export interface DesktopWindow {
  app: string;
  title: string;
  /** Opaque platform handle (an HWND on Windows), used to focus or close it. */
  handle?: string;
  /** Window bounds in physical pixels, when the platform can report them. */
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface PerformResult {
  ok: boolean;
  detail?: string;
}

/** Runs an OS helper command. Injectable so adapters are testable without the OS. */
export interface CommandRunner {
  run(command: string, ...args: string[]): Promise<{ stdout: string; stderr: string }>;
}

/**
 * Everything the agent can do to a desktop, real or fake. The per-OS adapters
 * live behind this interface; the loop and the policy never touch an OS API.
 */
export interface DesktopSurface {
  frontWindow(): Promise<DesktopWindow | undefined>;
  listWindows(): Promise<DesktopWindow[]>;
  perform(action: AgentAction): Promise<PerformResult>;
  /** One frame of the screen as PNG, downscaled by the adapter's budget. */
  capture(): Promise<Buffer>;
}
