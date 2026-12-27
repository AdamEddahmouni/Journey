/**
 * Bounded scheduling for Studio draft previews.
 *
 * Rapid editing can ask for many previews of the same run. Letting every
 * request start an encoder would oversubscribe the machine and leave stale
 * work competing with the edit the user is looking at. This scheduler keeps
 * at most one preview active, queues at most `maxPending` other previews, and
 * supersedes older requests for the same run (both queued and active): a
 * newer preview aborts the obsolete job so its renderer cleans partial output,
 * then starts as soon as the slot is free.
 *
 * Final exports and recording jobs are not scheduled here and keep their
 * existing behaviour.
 */

export interface PreviewRequest {
  /** Job id, for diagnostics and tests. */
  id: string;
  /** Run id: newer previews with the same key supersede older ones. */
  key: string;
  signal: AbortSignal;
  /** Abort the underlying job/export so its cleanup runs. */
  abort: () => void;
}

interface PendingPreview {
  request: PreviewRequest;
  start: () => Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  removeAbortListener: () => void;
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export class PreviewScheduler {
  private active: PendingPreview | null = null;
  private readonly pending: PendingPreview[] = [];
  private readonly maxPending: number;

  constructor(maxPending = 8) {
    if (!Number.isInteger(maxPending) || maxPending < 1) {
      throw new Error('Preview queue size must be a positive integer.');
    }
    this.maxPending = maxPending;
  }

  /** Id of the preview currently rendering, or null. */
  get activeId(): string | null {
    return this.active?.request.id ?? null;
  }

  /** Number of previews waiting for the single active slot. */
  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * Queue one preview. Resolves when `start` completes; rejects with an
   * AbortError when the request is cancelled or superseded before it runs.
   * `start` is never called more than once.
   */
  schedule(request: PreviewRequest, start: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      if (request.signal.aborted) {
        reject(abortError('Preview cancelled before it started.'));
        return;
      }

      // Same-run previews are snapshots of one editing session: only the
      // newest request matters. Abort queued requests and the active job.
      for (const entry of [...this.pending]) {
        if (entry.request.key === request.key) {
          this.cancelEntry(entry, abortError('Preview superseded by a newer request.'));
        }
      }
      if (this.active?.request.key === request.key) {
        this.active.request.abort();
      }

      const entry: PendingPreview = {
        request,
        start,
        resolve,
        reject,
        removeAbortListener: () => {},
      };
      const onAbort = (): void => {
        const index = this.pending.indexOf(entry);
        if (index < 0) return;
        this.pending.splice(index, 1);
        entry.removeAbortListener();
        reject(abortError('Preview cancelled before it started.'));
      };
      request.signal.addEventListener('abort', onAbort, { once: true });
      entry.removeAbortListener = () => request.signal.removeEventListener('abort', onAbort);

      this.pending.push(entry);
      // Keep the queue bounded across different runs: drop the oldest waiter,
      // always preserving the request that was just submitted.
      while (this.pending.length > this.maxPending) {
        const oldest = this.pending.find((candidate) => candidate !== entry) ?? this.pending[0]!;
        this.cancelEntry(oldest, abortError('Preview dropped because the preview queue is full.'));
      }
      this.pump();
    });
  }

  private cancelEntry(entry: PendingPreview, error: Error): void {
    const index = this.pending.indexOf(entry);
    if (index < 0) return;
    this.pending.splice(index, 1);
    entry.removeAbortListener();
    // Mark the associated job as cancelled before rejecting its task.
    entry.request.abort();
    entry.reject(error);
  }

  private pump(): void {
    if (this.active || this.pending.length === 0) return;
    const next = this.pending.shift()!;
    next.removeAbortListener();
    if (next.request.signal.aborted) {
      next.reject(abortError('Preview cancelled before it started.'));
      this.pump();
      return;
    }
    this.active = next;
    void (async () => {
      try {
        await next.start();
        next.resolve();
      } catch (error) {
        next.reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        if (this.active === next) this.active = null;
        this.pump();
      }
    })();
  }
}
