/**
 * Push-to-talk state machine: decides only when an utterance starts, ends or
 * is abandoned. The microphone that produces audio and the transcription or
 * speech service that consumes it live elsewhere - this file is pure, owns no
 * clock and takes every timestamp from the caller so it can be driven by real
 * key events in the app and by synthetic ones in tests.
 */

export type PushToTalkState = 'idle' | 'listening' | 'processing';

export interface PushToTalkEvents {
  /** A hold began at `at`, the timestamp given to `press`. */
  onStart?(at: number): void;
  /** A hold ended; `audioMs` is the held duration, capped at `maxHoldMs`. */
  onStop?(audioMs: number): void;
  /** The hold was abandoned (for example Escape) before it ended. */
  onCancel?(): void;
  /** The state changed, emitted after the specific event for that transition. */
  onChange?(state: PushToTalkState): void;
}

export interface PushToTalkOptions {
  events?: PushToTalkEvents;
  /** Longest hold reported to `onStop`. Default 60_000. */
  maxHoldMs?: number;
}

const DEFAULT_MAX_HOLD_MS = 60_000;

export class PushToTalk {
  private readonly events: PushToTalkEvents;
  private readonly maxHoldMs: number;
  private current: PushToTalkState = 'idle';
  private startedAt = 0;
  private lastNow = 0;

  constructor(options: PushToTalkOptions = {}) {
    this.events = options.events ?? {};
    this.maxHoldMs = options.maxHoldMs ?? DEFAULT_MAX_HOLD_MS;
  }

  get state(): PushToTalkState {
    return this.current;
  }

  /**
   * Held duration at the last observed timestamp, capped at `maxHoldMs`.
   * Zero in every state but `listening`, so a stale hold never leaks out.
   */
  get heldMs(): number {
    if (this.current !== 'listening') return 0;
    return Math.min(Math.max(this.lastNow - this.startedAt, 0), this.maxHoldMs);
  }

  /** The key went down: idle -> listening. Ignored while already holding. */
  press(now: number): void {
    if (this.current !== 'idle') return;
    this.startedAt = now;
    this.lastNow = now;
    this.current = 'listening';
    this.events.onStart?.(now);
    this.events.onChange?.(this.current);
  }

  /** The key came up: listening -> processing. Ignored in any other state. */
  release(now: number): void {
    if (this.current !== 'listening') return;
    this.lastNow = now;
    const audioMs = Math.min(Math.max(now - this.startedAt, 0), this.maxHoldMs);
    this.current = 'processing';
    this.events.onStop?.(audioMs);
    this.events.onChange?.(this.current);
  }

  /** Abandon the hold (Escape): listening -> idle, without an `onStop`. */
  cancel(): void {
    if (this.current !== 'listening') return;
    this.current = 'idle';
    this.events.onCancel?.();
    this.events.onChange?.(this.current);
  }

  /** The transcription or speech round trip is done: processing -> idle. */
  finish(): void {
    if (this.current !== 'processing') return;
    this.current = 'idle';
    this.events.onChange?.(this.current);
  }
}
