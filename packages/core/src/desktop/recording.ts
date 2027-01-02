import { mkdirSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ActionResult,
  AgentSession,
  DesktopAction,
  GroundingEvidence,
} from '@journey/protocol';
import { MIN_FREE_DISK_BYTES } from '../capture/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';
import type { DesktopWindow, DesktopSurface, FrameGeometry } from './surface.js';
import { desktopActionTimelineEvents } from './timeline-map.js';

export const DEFAULT_MAX_RECORDING_BYTES = 512 * 1024 * 1024;

export interface DesktopRecorderOptions {
  /** Runs directory; one new run directory is created inside it. */
  outputDir: string;
  /** Optional session id for the directory name and metadata. */
  sessionId?: string | undefined;
  /** Hard byte budget for stored frames. Defaults to 512 MiB. */
  maxBytes?: number | undefined;
  /** Stop before free disk space falls below this floor. */
  minFreeBytes?: number | undefined;
  /** Optional explicit run directory (must not exist). */
  runDir?: string | undefined;
}

export interface DesktopRecordedFrame {
  file: string;
  tMs: number;
  width: number;
  height: number;
  stepId?: string;
  phase?: 'before' | 'after';
}

interface RecordedAction {
  id: string;
  kind: DesktopAction['kind'];
  startedAtMs: number;
  endedAtMs?: number;
  result?: ActionResult;
}

const DEFAULT_MIN_FREE = MIN_FREE_DISK_BYTES;

function timestampId(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function createRunDir(parent: string, baseId: string): string {
  mkdirSync(parent, { recursive: true });
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const directory = join(parent, attempt === 1 ? baseId : `${baseId}-${attempt}`);
    try {
      mkdirSync(directory);
      return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Could not create a unique recording directory for "${baseId}".`);
}

function freeDiskBytes(path: string): number | null {
  try {
    const stats = statfsSync(path);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

function sameGeometry(a: FrameGeometry, b: FrameGeometry): boolean {
  return (
    a.frame.width === b.frame.width &&
    a.frame.height === b.frame.height &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height
  );
}

/**
 * Opt-in desktop session recorder (ADR 0009, M3-02). It stores captured screen
 * frames plus a timeline sidecar and a redacted session copy in one run
 * directory. Recording is never implicit: the caller asks for it, and the
 * byte budget and free-disk floor bound what it can write. The overlay is
 * excluded from capture by the platform adapter, not by this class.
 */
export class DesktopRecorder {
  readonly outputDir: string;
  readonly maxBytes: number;
  readonly minFreeBytes: number;
  runDir: string | null = null;
  readonly frames: DesktopRecordedFrame[] = [];
  geometry: FrameGeometry | null = null;
  private readonly surface: DesktopSurface;
  private readonly requestedSessionId: string | undefined;
  private readonly explicitRunDir: string | undefined;
  private readonly actions: Array<RecordedAction & { action: DesktopAction; app?: string }> = [];
  private readonly events: TimelineEvent[] = [];
  private startedAt: Date | null = null;
  private bytesWritten = 0;
  private captureError: Error | null = null;
  private stopped = false;
  private cursor: { x: number; y: number } | undefined;

  constructor(surface: DesktopSurface, options: DesktopRecorderOptions) {
    this.surface = surface;
    this.outputDir = options.outputDir;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_RECORDING_BYTES;
    this.minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE;
    this.requestedSessionId = options.sessionId;
    this.explicitRunDir = options.runDir;
  }

  /** The first recording failure, if any. */
  error(): Error | null {
    return this.captureError;
  }

  /** Total PNG bytes stored for this session. */
  bytes(): number {
    return this.bytesWritten;
  }

  private fail(message: string): void {
    if (this.captureError === null) this.captureError = new Error(message);
  }

  async start(now: Date): Promise<void> {
    try {
      this.startedAt = now;
      const baseId = `${timestampId(now)}-desktop-recording`;
      this.runDir = this.explicitRunDir ?? createRunDir(this.outputDir, baseId);
      mkdirSync(join(this.runDir, 'frames'), { recursive: true });
      if (this.surface.captureFrame === undefined) {
        this.fail('The desktop surface cannot capture frames with geometry.');
      }
    } catch (error) {
      this.fail(
        `Could not start desktop recording: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private relativeMs(now: Date): number {
    if (this.startedAt === null) return 0;
    return Math.max(0, Math.round(now.getTime() - this.startedAt.getTime()));
  }

  private async capture(now: Date, stepId: string, phase: 'before' | 'after'): Promise<void> {
    if (this.captureError !== null || this.runDir === null) return;
    if (this.surface.captureFrame === undefined) {
      this.fail('The desktop surface cannot capture frames with geometry.');
      return;
    }
    try {
      const captured = await this.surface.captureFrame();
      if (this.geometry === null) {
        this.geometry = captured.geometry;
      } else if (!sameGeometry(this.geometry, captured.geometry)) {
        this.fail('Capture geometry changed during the recording; recording stopped.');
        return;
      }
      const free = freeDiskBytes(this.runDir);
      if (free !== null && free < this.minFreeBytes) {
        this.fail(
          `Recording stopped storing frames: only ${Math.round(free / (1024 * 1024))} MB free on disk.`,
        );
        return;
      }
      if (this.bytesWritten + captured.png.length > this.maxBytes) {
        this.fail(
          `Recording stopped storing frames: byte budget of ${this.maxBytes} bytes would be exceeded.`,
        );
        return;
      }
      const index = this.frames.length + 1;
      const file = `${String(index).padStart(5, '0')}.png`;
      writeFileSync(join(this.runDir, 'frames', file), captured.png);
      this.bytesWritten += captured.png.length;
      this.frames.push({
        file,
        tMs: this.relativeMs(now),
        width: captured.geometry.frame.width,
        height: captured.geometry.frame.height,
        stepId,
        phase,
      });
    } catch (error) {
      this.fail(
        `Could not capture a recording frame: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async beforeAction(input: {
    action: DesktopAction;
    front?: DesktopWindow | undefined;
    grounding?: GroundingEvidence | undefined;
    now: Date;
  }): Promise<void> {
    if (this.captureError !== null && this.runDir === null) return;
    const atMs = this.relativeMs(input.now);
    await this.capture(input.now, input.action.id, 'before');
    const record: RecordedAction & { action: DesktopAction; app?: string } = {
      id: input.action.id,
      kind: input.action.kind,
      startedAtMs: atMs,
      action: input.action,
      ...(input.front?.app === undefined ? {} : { app: input.front.app }),
    };
    this.actions.push(record);
    if (this.geometry !== null) {
      const events = desktopActionTimelineEvents({
        action: input.action,
        atMs,
        durationMs: 800,
        geometry: this.geometry,
        cursor: this.cursor,
      });
      this.events.push(...events);
      const last = events[events.length - 1];
      if (last !== undefined && 'x' in last) this.cursor = { x: last.x, y: last.y };
    }
  }

  async afterAction(input: {
    action: DesktopAction;
    front?: DesktopWindow | undefined;
    grounding?: GroundingEvidence | undefined;
    now: Date;
    result: { ok: boolean; detail?: string };
  }): Promise<void> {
    const atMs = this.relativeMs(input.now);
    const record = [...this.actions]
      .reverse()
      .find((candidate) => candidate.id === input.action.id);
    if (record !== undefined) {
      record.endedAtMs = atMs;
      record.result = input.result.ok ? 'executed' : 'failed';
    }
    await this.capture(input.now, input.action.id, 'after');
  }

  private timeline(endedAtMs: number): Timeline {
    const width = this.geometry?.frame.width ?? 1;
    const height = this.geometry?.frame.height ?? 1;
    return { viewport: { width, height }, endedAtMs, events: [...this.events] };
  }

  async stop(session?: AgentSession): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.runDir === null) return;
    try {
      const endedAtMs = Math.max(
        0,
        ...this.frames.map((frame) => frame.tMs),
        ...this.actions.map((action) => action.endedAtMs ?? action.startedAtMs),
      );
      writeFileSync(join(this.runDir, 'frames.json'), `${JSON.stringify(this.frames, null, 2)}\n`);
      writeFileSync(
        join(this.runDir, 'timeline.json'),
        `${JSON.stringify(this.timeline(endedAtMs), null, 2)}\n`,
      );
      if (session !== undefined) {
        writeFileSync(join(this.runDir, 'session.json'), `${JSON.stringify(session, null, 2)}\n`);
      }
      const width = this.geometry?.frame.width ?? 1;
      const height = this.geometry?.frame.height ?? 1;
      writeFileSync(
        join(this.runDir, 'recording.json'),
        `${JSON.stringify(
          {
            schemaVersion: 1,
            kind: 'agent.recording',
            sessionId: session?.id ?? this.requestedSessionId ?? null,
            createdAt: (this.startedAt ?? new Date()).toISOString(),
            endedAtMs,
            geometry: this.geometry,
            viewport: { width, height },
            frames: this.frames.length,
            framesBytes: this.bytesWritten,
            maxBytes: this.maxBytes,
            actions: this.actions.map((action) => ({
              id: action.id,
              kind: action.kind,
              startedAtMs: action.startedAtMs,
              ...(action.endedAtMs === undefined ? {} : { endedAtMs: action.endedAtMs }),
              ...(action.result === undefined ? {} : { result: action.result }),
              ...(action.app === undefined ? {} : { app: action.app }),
            })),
            ...(this.captureError === null ? {} : { error: this.captureError.message }),
          },
          null,
          2,
        )}\n`,
      );
    } catch (error) {
      this.fail(
        `Could not write the recording: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
