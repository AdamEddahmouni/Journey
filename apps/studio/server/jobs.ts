import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { redactDiagnosticText } from '@journey/core';
import type { JobEvent, JobKind, JobResult, JobStatus, JobSummary } from '../shared/types.js';

export interface Job {
  id: string;
  kind: JobKind;
  status: JobStatus;
  startedAt: string;
  finishedAt: string | null;
  events: JobEvent[];
  emitter: EventEmitter;
  controller: AbortController;
  progress: number;
  message: string | null;
  result: JobResult | null;
  error: string | null;
}

/** In-memory registry for plan, preview, record and export jobs. */
export class JobManager {
  private readonly jobs = new Map<string, Job>();
  /** The promise of each running job, so shutdown can wait for cleanup. */
  private readonly running = new Map<string, Promise<unknown>>();
  /** Once true, a job tracked late is aborted instead of starting. */
  private shuttingDown = false;

  /** Bound per-job event history: a long session must not grow forever. */
  static readonly MAX_EVENTS = 500;
  /** Finished jobs are kept only for the recent history the UI can show. */
  static readonly MAX_FINISHED_JOBS = 20;

  create(kind: JobKind): Job {
    const job: Job = {
      id: randomUUID(),
      kind,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      events: [],
      emitter: new EventEmitter(),
      controller: new AbortController(),
      progress: 0,
      message: null,
      result: null,
      error: null,
    };
    job.emitter.setMaxListeners(50);
    this.jobs.set(job.id, job);
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  emit(job: Job, event: JobEvent): void {
    if (typeof event.progress === 'number') job.progress = event.progress;
    if (event.message) job.message = event.message;
    job.events.push(event);
    if (job.events.length > JobManager.MAX_EVENTS) {
      job.events.splice(0, job.events.length - JobManager.MAX_EVENTS);
    }
    job.emitter.emit('event', event);
  }

  complete(job: Job, result: JobResult): void {
    job.result = result;
    job.status = 'completed';
    job.finishedAt = new Date().toISOString();
    job.progress = 1;
    this.emit(job, { type: 'done', status: 'completed', result });
    this.prune();
  }

  fail(job: Job, error: unknown): void {
    const cancelled = job.controller.signal.aborted;
    job.error = redactDiagnosticText(error instanceof Error ? error.message : String(error)).slice(
      0,
      2_000,
    );
    job.status = cancelled ? 'cancelled' : 'failed';
    job.finishedAt = new Date().toISOString();
    this.emit(job, { type: 'done', status: job.status, error: job.error });
    this.prune();
  }

  /** Drop the oldest finished jobs beyond the retained history. */
  private prune(): void {
    const finished = [...this.jobs.values()]
      .filter((job) => job.status !== 'running')
      .sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''));
    for (const job of finished.slice(
      0,
      Math.max(0, finished.length - JobManager.MAX_FINISHED_JOBS),
    )) {
      this.jobs.delete(job.id);
    }
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status !== 'running') return false;
    job.controller.abort();
    return true;
  }

  /**
   * Keep a job's promise so shutdown can wait for its cleanup. The promise is
   * settled by the job itself (complete/fail), never rejected to the caller.
   * A job tracked while shutdown is already running is aborted at once and
   * still awaited, so nothing escapes the drain.
   */
  track(job: Job, promise: Promise<unknown>): void {
    if (this.shuttingDown) job.controller.abort();
    this.running.set(
      job.id,
      promise.catch(() => {}).finally(() => this.running.delete(job.id)),
    );
  }

  /** Jobs that are still running, for shutdown and diagnostics. */
  runningJobs(): Job[] {
    return [...this.jobs.values()].filter((job) => job.status === 'running');
  }

  /**
   * Graceful shutdown: abort every running job and wait for its own cleanup
   * (browser close, partial-file removal) before the server exits. A job that
   * ignores the signal cannot hang the process forever: the wait is bounded,
   * and the caller is told whether everything drained.
   */
  async shutdown(timeoutMs = 15_000): Promise<boolean> {
    this.shuttingDown = true;
    for (const job of this.runningJobs()) job.controller.abort();
    if (this.running.size === 0) return true;
    const settled = Promise.allSettled([...this.running.values()]);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([settled, timeout]);
    if (timer) clearTimeout(timer);
    return this.running.size === 0;
  }

  summary(job: Job): JobSummary {
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      progress: job.progress,
      message: job.message,
      result: job.result,
      error: job.error,
    };
  }

  list(): JobSummary[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((job) => this.summary(job));
  }
}
