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
  const pendingProjects = new Set<string>();
  const pendingWatchPaths = new Set<string>();
  const pendingPaths = new Set<string>();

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
      pendingPaths.add(configPath);
      for (const project of projects) {
        pendingProjects.add(project);
        pendingPaths.add(project);
      }
      for (const watchPath of watchPaths) {
        pendingWatchPaths.add(watchPath);
        pendingPaths.add(watchPath);
      }
    } else {
      const changed = resolve(directory, filename);
      if (samePath(changed, configPath)) {
        pendingConfig = true;
        pendingPaths.add(changed);
        relevant = true;
      }
      for (const project of projects) {
        if (samePath(project, changed)) {
          pendingProjects.add(project);
          pendingPaths.add(changed);
          relevant = true;
        }
      }
      for (const watchPath of watchedFiles) {
        if (samePath(watchPath, changed)) {
          pendingWatchPaths.add(watchPath);
          pendingPaths.add(watchPath);
          relevant = true;
        }
      }
      // A watched application directory treats every direct entry event as
      // relevant; unrelated files in config/project directories stay ignored.
      for (const watchPath of watchedDirectoryTargets) {
        if (samePath(watchPath, directory)) {
          pendingWatchPaths.add(changed);
          pendingPaths.add(changed);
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
