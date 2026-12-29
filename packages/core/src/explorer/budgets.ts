/**
 * Bounded-run accounting for the Explorer.
 *
 * One discovery budget owns the wall-clock deadline and the derived caps for
 * navigation, settling, element identity and probing. Traversal, identity and
 * observation code ask the budget instead of reading the clock directly, so
 * every phase obeys the same bound.
 */

import { DEFAULT_EXPLORER_OPTIONS, type DiscoveryDiagnostics } from './types.js';

const MIN_NAVIGATION_TIMEOUT_MS = 1_000;
const MAX_NAVIGATION_TIMEOUT_MS = 15_000;
const SETTLE_RESERVE_MS = 1_000;
const PROBE_RESERVE_MS = 1_000;

/** Wall-clock budget shared by every phase of one discovery run. */
export class DiscoveryBudget {
  private readonly timeoutMs: number;
  private readonly deadline: number;

  constructor(timeoutMs: number) {
    this.timeoutMs = timeoutMs;
    this.deadline = Date.now() + timeoutMs;
  }

  /** Milliseconds spent since the run started. */
  get elapsedMs(): number {
    return Date.now() - (this.deadline - this.timeoutMs);
  }

  remainingMs(): number {
    return this.deadline - Date.now();
  }

  expired(): boolean {
    return this.remainingMs() <= 0;
  }

  /** Page-load timeout, clamped so one slow page cannot consume the whole run. */
  navigationTimeoutMs(): number {
    return Math.max(
      MIN_NAVIGATION_TIMEOUT_MS,
      Math.min(MAX_NAVIGATION_TIMEOUT_MS, this.remainingMs()),
    );
  }

  /**
   * Time a page may keep changing. A one-second reserve stays available for
   * reading the page and its state model after it settles.
   */
  settleBudgetMs(settleMaxMs: number | undefined): number {
    const configured = settleMaxMs ?? DEFAULT_EXPLORER_OPTIONS.settleMaxMs ?? 0;
    return Math.min(configured, Math.max(0, this.remainingMs() - SETTLE_RESERVE_MS));
  }

  /** Probing stops with a one-second reserve for restoring and reporting. */
  canStartProbe(): boolean {
    return this.remainingMs() > PROBE_RESERVE_MS;
  }
}

/** Why the traversal loop stopped, matching the public diagnostics value. */
export function discoveryStopReason(input: {
  cancelled: boolean;
  pagesVisited: number;
  maxPages: number;
  queued: number;
  expired: boolean;
  depthLimitReached: boolean;
}): DiscoveryDiagnostics['stopReason'] {
  if (input.cancelled) return 'cancelled';
  if (input.pagesVisited >= input.maxPages && input.queued > 0) return 'page-limit';
  if (input.queued > 0 && input.expired) return 'timeout';
  if (input.depthLimitReached) return 'depth-limit';
  return 'queue-empty';
}
