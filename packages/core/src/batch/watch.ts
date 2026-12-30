/**
 * Watch mode for batch configs: watch the config and every referenced project
 * file, debounce bursts of changes and run one change handler at a time.
 *
 * A change that arrives while the handler is running is remembered; when the
 * handler settles, one debounced rerun starts for everything accumulated in
 * the meantime. Further changes during that debounce reset the timer, so a
 * burst never starts more than one pending rerun.
 */

import { statSync, watch } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface DirectoryWatcher {
  close(): void;
}

export type WatchFactory = (
  directory: string,
  onChange: (filename: string | null) => void,
) => DirectoryWatcher;

export interface BatchWatchChange {
  /** True when the batch config file itself changed. */
  configChanged: boolean;
  /** Absolute paths of changed project files (known at event time). */
  projectPaths: string[];
  /** Absolute paths of changed extra application files or directories. */
  watchPaths: string[];
  /** Absolute paths of the relevant changed files, or the config path for unknown names. */
  paths: string[];
}

export interface BatchWatchOptions {
  configPath: string;
  /** Current project paths from the config; called at start and after config changes. */
  loadProjects: () => string[];
  /**
   * Optional extra application files or directories to watch (for example a
   * local app's source directory). Called with `loadProjects` at start and
   * after config changes. Directories are watched non-recursively.
   */
  loadWatchPaths?: () => string[];
  /** Called (never concurrently) for each debounced change. May be async. */
  onChange: (change: BatchWatchChange) => void | Promise<void>;
  /**
   * Optional first run, started after watchers are installed and serialized
   * before any change handler. Changes that arrive during this run are queued
   * and run once it settles, so an initial recording cannot miss edits.
   */
  initialRun?: () => void | Promise<void>;
  /** Debounce window in milliseconds; defaults to 300. */
  debounceMs?: number;
  /** Directory watcher factory; tests inject a fake. */
  watchFactory?: WatchFactory;
  /** Reported when loading projects, watching a directory or the handler fails. */
  onError?: (error: unknown) => void;
  /**
   * Upper bound on distinct pending paths kept before a cycle starts; extra
   * events still schedule a cycle but cannot grow the pending set without
   * limit. Defaults to 1000.
   */
  maxPendingPaths?: number;
}

export interface BatchWatcher {
  /** Stop watching, cancel the pending debounce timer and ignore later events. */
  close(): void;
  /** Directories watched right now, sorted. */
  watchedDirectories(): string[];
}

function samePath(left: string, right: string): boolean {
  if (left === right) return true;
  return process.platform === 'win32' && left.toLowerCase() === right.toLowerCase();
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function watchBatchFiles(options: BatchWatchOptions): BatchWatcher {
  const configPath = resolve(options.configPath);
  const debounceMs = options.debounceMs ?? 300;
  if (!Number.isInteger(debounceMs) || debounceMs < 0) {
    throw new Error(`Watch debounce must be a non-negative integer, got ${String(debounceMs)}.`);
  }
  const maxPendingPaths = options.maxPendingPaths ?? 1_000;
  if (!Number.isInteger(maxPendingPaths) || maxPendingPaths < 1) {
    throw new Error(
      `Watch maxPendingPaths must be a positive integer, got ${String(maxPendingPaths)}.`,
    );
  }
  const onError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // An error listener must never stop the watcher.
    }
  };
  const watchFactory: WatchFactory =
    options.watchFactory ??
    ((directory, listener) => {
      const watcher = watch(directory, { persistent: true }, (_event, filename) => {
        listener(filename === null ? null : String(filename));
      });
      watcher.on('error', (error) => onError(error));
      return {
        close: () => {
          watcher.close();
        },
      };
    });

  const watchers = new Map<string, DirectoryWatcher>();
  let projects: string[] = [];
  let watchPaths: string[] = [];
  let watchedDirectoryTargets = new Set<string>();
  let watchedFiles = new Set<string>();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let pendingConfig = false;
  let pendingOverflowReported = false;
  const pendingProjects = new Set<string>();
  const pendingWatchPaths = new Set<string>();
  const pendingPaths = new Set<string>();

  const addPending = (path: string, target?: Set<string>, required = false): void => {
    if (pendingPaths.has(path)) {
      target?.add(path);
      return;
    }
    if (!required && pendingPaths.size >= maxPendingPaths) {
      if (!pendingOverflowReported) {
        pendingOverflowReported = true;
        onError(
          new Error(
            `Watch pending change set reached ${maxPendingPaths} paths; coalescing further changes.`,
          ),
        );
      }
      return;
    }
    pendingPaths.add(path);
    target?.add(path);
  };

  const refreshTargets = (): void => {
    try {
      const nextProjects = options.loadProjects().map((project) => resolve(project));
      const nextWatchPaths = (options.loadWatchPaths?.() ?? []).map((watchPath) =>
        resolve(watchPath),
      );
      const directories = new Set<string>();
      const files = new Set<string>();
      for (const watchPath of nextWatchPaths) {
        if (isDirectory(watchPath)) directories.add(watchPath);
        else files.add(watchPath);
      }
      projects = nextProjects;
      watchPaths = nextWatchPaths;
      watchedDirectoryTargets = directories;
      watchedFiles = files;
    } catch (error) {
      // Keep the previous targets and watchers so a temporary invalid edit
      // does not stop watching; the next valid edit refreshes them.
      onError(error);
    }
  };

  const schedule = (): void => {
    if (closed || running !== undefined) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      start();
    }, debounceMs);
  };

  const handleEvent = (directory: string, filename: string | null): void => {
    if (closed) return;
    let relevant = false;
    if (filename === null) {
      // Some platforms do not report a file name; conservatively treat the
      // event as a change to the config and every known project.
      relevant = true;
      pendingConfig = true;
      addPending(configPath, undefined, true);
      for (const project of projects) {
        addPending(project, pendingProjects, true);
      }
      for (const watchPath of watchPaths) {
        addPending(watchPath, pendingWatchPaths, true);
      }
    } else {
      const changed = resolve(directory, filename);
      if (samePath(changed, configPath)) {
        pendingConfig = true;
        addPending(changed, undefined, true);
        relevant = true;
      }
      for (const project of projects) {
        if (samePath(project, changed)) {
          addPending(changed, pendingProjects, true);
          relevant = true;
        }
      }
      for (const watchPath of watchedFiles) {
        if (samePath(watchPath, changed)) {
          addPending(changed, pendingWatchPaths, true);
          relevant = true;
        }
      }
      // A watched application directory treats every direct entry event as
      // relevant; unrelated files in config/project directories stay ignored.
      for (const watchPath of watchedDirectoryTargets) {
        if (samePath(watchPath, directory)) {
          addPending(changed, pendingWatchPaths);
          relevant = true;
          break;
        }
      }
    }
    if (relevant) schedule();
  };

  const refreshWatchers = (): void => {
    const desired = new Set<string>([dirname(configPath)]);
    for (const project of projects) desired.add(dirname(project));
    for (const watchPath of watchedFiles) desired.add(dirname(watchPath));
    for (const watchPath of watchedDirectoryTargets) desired.add(watchPath);
    for (const [directory, watcher] of watchers) {
      if (desired.has(directory)) continue;
      watchers.delete(directory);
      try {
        watcher.close();
      } catch (error) {
        onError(error);
      }
    }
    for (const directory of [...desired].sort()) {
      if (watchers.has(directory)) continue;
      try {
        watchers.set(
          directory,
          watchFactory(directory, (filename) => handleEvent(directory, filename)),
        );
      } catch (error) {
        onError(error);
      }
    }
  };

  const runExclusive = (handler: () => void | Promise<void>): void => {
    running = Promise.resolve()
      .then(() => {
        if (!closed) return handler();
        return undefined;
      })
      .catch((error: unknown) => {
        onError(error);
      })
      .finally(() => {
        running = undefined;
        if (
          !closed &&
          (pendingConfig ||
            pendingProjects.size > 0 ||
            pendingWatchPaths.size > 0 ||
            pendingPaths.size > 0)
        ) {
          schedule();
        }
      });
  };

  const start = (): void => {
    if (closed || running !== undefined) return;
    if (
      !pendingConfig &&
      pendingProjects.size === 0 &&
      pendingWatchPaths.size === 0 &&
      pendingPaths.size === 0
    ) {
      return;
    }
    const change: BatchWatchChange = {
      configChanged: pendingConfig,
      projectPaths: [...pendingProjects].sort(),
      watchPaths: [...pendingWatchPaths].sort(),
      paths: [...pendingPaths].sort(),
    };
    pendingConfig = false;
    pendingOverflowReported = false;
    pendingProjects.clear();
    pendingWatchPaths.clear();
    pendingPaths.clear();
    if (change.configChanged) {
      refreshTargets();
      refreshWatchers();
    }
    runExclusive(() => options.onChange(change));
  };

  refreshTargets();
  refreshWatchers();
  if (options.initialRun !== undefined) runExclusive(options.initialRun);

  return {
    close(): void {
      if (closed) return;
      closed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pendingConfig = false;
      pendingProjects.clear();
      pendingWatchPaths.clear();
      pendingPaths.clear();
      for (const [directory, watcher] of watchers) {
        watchers.delete(directory);
        try {
          watcher.close();
        } catch (error) {
          onError(error);
        }
      }
    },
    watchedDirectories(): string[] {
      return [...watchers.keys()].sort();
    },
  };
}
