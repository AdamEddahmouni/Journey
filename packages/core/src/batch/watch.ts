/**
 * Watch support for batch recording.
 *
 * Filesystem watching is split in two layers:
 * - a small target watcher watches the parent directories of specific files
 *   (so deletion and atomic recreation keep working) and falls back to polling
 *   when the platform watcher is unavailable or a watched directory is
 *   missing;
 * - a scheduler debounces change bursts and runs an async callback without
 *   overlap, keeping at most one queued rerun with the latest changed paths.
 */

import { statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';

export const DEFAULT_WATCH_DEBOUNCE_MS = 300;
export const MIN_WATCH_DEBOUNCE_MS = 50;
export const MAX_WATCH_DEBOUNCE_MS = 10_000;
export const DEFAULT_WATCH_POLL_INTERVAL_MS = 1_000;

/** Parse and bound a `--debounce` value (integer milliseconds, 50-10000). */
export function parseWatchDebounceMs(
  value: string | number | undefined,
  fallback = DEFAULT_WATCH_DEBOUNCE_MS,
): number {
  if (value === undefined) return fallback;
  const text = typeof value === 'string' ? value.trim() : String(value);
  const parsed = typeof value === 'number' ? value : /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_WATCH_DEBOUNCE_MS ||
    parsed > MAX_WATCH_DEBOUNCE_MS
  ) {
    throw new Error(
      `Watch debounce must be an integer between ${MIN_WATCH_DEBOUNCE_MS} and ${MAX_WATCH_DEBOUNCE_MS} ms, got "${String(value)}".`,
    );
  }
  return parsed;
}

export interface TargetWatcherOptions {
  /** Polling interval used when fs.watch is unavailable or a directory is missing. */
  pollIntervalMs?: number | undefined;
  /** Called with the changed target path (never a directory or unrelated file). */
  onChange: (path: string | undefined) => void;
}

export interface TargetWatcherHandle {
  /** Replace the watched file set, adding and removing directory watchers as needed. */
  setTargets(paths: readonly string[]): void;
  /** Close every underlying watcher and timer. Safe to call more than once. */
  close(): void;
}

interface DirectoryEntry {
  dir: string;
  files: Set<string>;
  fsWatcher: FSWatcher | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  signatures: Map<string, string>;
}

function fileSignature(path: string): string {
  try {
    const stats = statSync(path);
    return `present:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
  } catch {
    return 'missing';
  }
}

/**
 * Watch specific files by watching their parent directories and filtering on
 * basenames. Watching the directory (not the file inode) means delete and
 * recreate, editor-safe atomic saves and missing files all recover without
 * re-registering.
 */
export function createTargetWatcher(
  initialTargets: readonly string[],
  options: TargetWatcherOptions,
): TargetWatcherHandle {
  const pollIntervalMs = Math.max(
    10,
    Math.floor(options.pollIntervalMs ?? DEFAULT_WATCH_POLL_INTERVAL_MS),
  );
  const entries = new Map<string, DirectoryEntry>();
  let closed = false;

  const emit = (path: string): void => {
    if (closed) return;
    try {
      options.onChange(path);
    } catch {
      // A listener must never break the watcher or leak an emitter error.
    }
  };

  const snapshot = (entry: DirectoryEntry, files: Iterable<string>): void => {
    for (const file of files) {
      entry.signatures.set(file, fileSignature(resolve(entry.dir, file)));
    }
  };

  const poll = (entry: DirectoryEntry): void => {
    if (closed) return;
    for (const file of entry.files) {
      const path = resolve(entry.dir, file);
      const next = fileSignature(path);
      const previous = entry.signatures.get(file);
      entry.signatures.set(file, next);
      if (previous !== undefined && previous !== next) emit(path);
    }
  };

  const startPolling = (entry: DirectoryEntry): void => {
    if (closed || entry.pollTimer !== null) return;
    entry.signatures.clear();
    snapshot(entry, entry.files);
    entry.pollTimer = setInterval(() => poll(entry), pollIntervalMs);
  };

  const stopEntry = (entry: DirectoryEntry): void => {
    if (entry.pollTimer !== null) {
      clearInterval(entry.pollTimer);
      entry.pollTimer = null;
    }
    if (entry.fsWatcher !== null) {
      try {
        entry.fsWatcher.close();
      } catch {
        // The watcher may already be closed after an error.
      }
      entry.fsWatcher = null;
    }
  };

  const startFsWatch = (entry: DirectoryEntry): void => {
    try {
      const watcher = watch(entry.dir, { persistent: true }, (_eventType, filename) => {
        if (closed || entry.fsWatcher !== watcher) return;
        if (filename === null || filename === undefined) {
          for (const file of entry.files) emit(resolve(entry.dir, file));
          return;
        }
        const name = filename.toString();
        if (entry.files.has(name)) emit(resolve(entry.dir, name));
      });
      watcher.on('error', () => {
        if (closed || entry.fsWatcher !== watcher) return;
        try {
          watcher.close();
        } catch {
          // Ignore a close error on an already failed watcher.
        }
        entry.fsWatcher = null;
        startPolling(entry);
      });
      entry.fsWatcher = watcher;
    } catch {
      // Missing directories and platforms without fs.watch fall back to polling.
      startPolling(entry);
    }
  };

  const setTargets = (paths: readonly string[]): void => {
    if (closed) return;
    const next = new Map<string, Set<string>>();
    for (const input of paths) {
      const absolute = resolve(input);
      const dir = dirname(absolute);
      let files = next.get(dir);
      if (files === undefined) {
        files = new Set<string>();
        next.set(dir, files);
      }
      files.add(basename(absolute));
    }

    for (const [dir, entry] of [...entries]) {
      const files = next.get(dir);
      if (files === undefined) {
        stopEntry(entry);
        entries.delete(dir);
        continue;
      }
      const added = [...files].filter((file) => !entry.files.has(file));
      entry.files = new Set(files);
      for (const file of [...entry.signatures.keys()]) {
        if (!entry.files.has(file)) entry.signatures.delete(file);
      }
      // A newly referenced file starts from its current state, so updating
      // the watch set never looks like a change itself.
      if (entry.pollTimer !== null && added.length > 0) snapshot(entry, added);
    }

    for (const [dir, files] of next) {
      if (entries.has(dir)) continue;
      const entry: DirectoryEntry = {
        dir,
        files: new Set(files),
        fsWatcher: null,
        pollTimer: null,
        signatures: new Map(),
      };
      entries.set(dir, entry);
      startFsWatch(entry);
    }
  };

  setTargets(initialTargets);

  return {
    setTargets,
    close() {
      if (closed) return;
      closed = true;
      for (const entry of entries.values()) stopEntry(entry);
      entries.clear();
    },
  };
}

export interface WatchRunContext {
  /** 1 for the initial run, then increments for each rerun. */
  runNumber: number;
  /** Target paths changed since the previous run; empty for the initial run. */
  changedPaths: readonly string[];
  /** Aborted only when the scheduler stops, never when a new change arrives. */
  signal: AbortSignal;
}

export interface WatchErrorContext {
  phase: 'run';
  runNumber: number;
}

export interface WatchSchedulerOptions {
  targets: readonly string[];
  debounceMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  ignoredPaths?: readonly string[] | undefined;
  signal?: AbortSignal | undefined;
  /** Run one batch; never called concurrently with itself. */
  run: (context: WatchRunContext) => void | Promise<void>;
  /** A failed run is reported here and watching continues. */
  onError?: ((error: Error, context: WatchErrorContext) => void) | undefined;
}

export interface WatchSchedulerHandle {
  /** Replace watched targets after a config reload. */
  updateTargets(targets: readonly string[]): void;
  /** Replace ignored files/directories after a config reload. */
  updateIgnoredPaths(paths: readonly string[]): void;
  /** Simulate/forward a change notification for a target path. */
  notify(path?: string): void;
  isRunning(): boolean;
  isClosed(): boolean;
  /** Resolves when no run, queued rerun or pending debounce timer remains. */
  whenIdle(): Promise<void>;
  /** Stop watching, abort any active run and wait for it to finish. */
  close(): Promise<void>;
}

function normalizeError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Create a debounced, non-overlapping watch scheduler. The initial run starts
 * immediately (runNumber 1); filesystem events and `notify` calls arm a
 * debounce timer, and a change that arrives during a run queues at most one
 * rerun using the latest changed paths.
 */
export function createWatchScheduler(options: WatchSchedulerOptions): WatchSchedulerHandle {
  const debounceMs = parseWatchDebounceMs(options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS);
  let ignoredPaths: string[] = (options.ignoredPaths ?? []).map((path) => resolve(path));
  const targets = new Set<string>(options.targets.map((path) => resolve(path)));
  const controller = new AbortController();
  const idleWaiters: Array<() => void> = [];

  let closed = false;
  let active: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingAny = false;
  let queued = false;
  let runCounter = 0;
  const pendingPaths = new Set<string>();

  const isIgnored = (path: string): boolean => {
    const absolute = resolve(path);
    for (const ignored of ignoredPaths) {
      if (absolute === ignored) return true;
      const prefix = ignored.endsWith(sep) ? ignored : `${ignored}${sep}`;
      if (absolute.startsWith(prefix)) return true;
    }
    return false;
  };

  const isIdle = (): boolean => active === null && timer === null && !pendingAny && !queued;

  const resolveIdle = (): void => {
    if (!isIdle()) return;
    for (const resolveWaiter of idleWaiters.splice(0)) resolveWaiter();
  };

  const watcher = createTargetWatcher([...targets], {
    pollIntervalMs: options.pollIntervalMs,
    onChange: (path) => {
      notify(path);
    },
  });

  function notify(path?: string): void {
    if (closed) return;
    if (path !== undefined) {
      const absolute = resolve(path);
      if (isIgnored(absolute)) return;
      if (targets.size > 0 && !targets.has(absolute)) return;
      pendingPaths.add(absolute);
    }
    pendingAny = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onDebounceElapsed();
    }, debounceMs);
  }

  function onDebounceElapsed(): void {
    if (closed) return;
    if (active !== null) {
      queued = true;
      return;
    }
    startRun();
  }

  function startRun(): void {
    if (closed) return;
    if (active !== null) {
      queued = true;
      return;
    }
    if (!pendingAny) return;
    const changedPaths = [...pendingPaths];
    pendingPaths.clear();
    pendingAny = false;
    queued = false;
    const runNumber = ++runCounter;
    const runPromise = Promise.resolve()
      .then(() =>
        options.run({
          runNumber,
          changedPaths,
          signal: controller.signal,
        }),
      )
      .catch((error: unknown) => {
        if (closed) return;
        try {
          options.onError?.(normalizeError(error), { phase: 'run', runNumber });
        } catch {
          // An error listener must never break the watch loop.
        }
      })
      .finally(() => {
        if (active === runPromise) active = null;
        if (closed) {
          resolveIdle();
          return;
        }
        // A debounce timer that fired during the run has already marked a
        // queued rerun; a still-pending timer will start it when it fires.
        if (queued && timer === null) {
          startRun();
          return;
        }
        resolveIdle();
      });
    active = runPromise;
  }

  function onAbort(): void {
    void close();
  }

  async function close(): Promise<void> {
    if (!closed) {
      closed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      watcher.close();
      options.signal?.removeEventListener('abort', onAbort);
      pendingAny = false;
      queued = false;
      pendingPaths.clear();
      controller.abort(new Error('Watch stopped.'));
      const running = active;
      if (running !== null) {
        await running.catch(() => {});
      }
      active = null;
      resolveIdle();
      return;
    }
    const running = active;
    if (running !== null) await running.catch(() => {});
    resolveIdle();
  }

  if (options.signal?.aborted) {
    closed = true;
    watcher.close();
  } else {
    options.signal?.addEventListener('abort', onAbort, { once: true });
    pendingAny = true;
    startRun();
  }

  return {
    updateTargets(nextTargets: readonly string[]): void {
      if (closed) return;
      targets.clear();
      for (const path of nextTargets) targets.add(resolve(path));
      watcher.setTargets([...targets]);
    },
    updateIgnoredPaths(nextIgnored: readonly string[]): void {
      ignoredPaths = nextIgnored.map((path) => resolve(path));
    },
    notify,
    isRunning: () => active !== null,
    isClosed: () => closed,
    whenIdle(): Promise<void> {
      if (isIdle()) return Promise.resolve();
      return new Promise<void>((resolveWaiter) => {
        idleWaiters.push(resolveWaiter);
      });
    },
    close,
  };
}
