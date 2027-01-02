import { accessSync, chmodSync, constants } from 'node:fs';
import { join } from 'node:path';

/**
 * node-pty 1.1.0 publishes its macOS prebuilt `spawn-helper` without the
 * execute bit, so `posix_spawn` fails on a fresh install (node-pty#850).
 * These helpers find the candidate files and add the bit when it is missing.
 * Best effort: missing files and failed `chmod` calls are ignored so the
 * normal spawn failure stays in place.
 */
export function macSpawnHelperPaths(root: string, arch: string): string[] {
  return [
    join(root, 'prebuilds', `darwin-${arch}`, 'spawn-helper'),
    join(root, 'build', 'Release', 'spawn-helper'),
  ];
}

/** Add the execute bit to each existing helper file that lacks it. */
export function ensureSpawnHelpersExecutable(helpers: readonly string[]): void {
  for (const helper of helpers) {
    try {
      accessSync(helper);
    } catch {
      continue;
    }
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      try {
        chmodSync(helper, 0o755);
      } catch {
        // Leave the normal spawn failure in place.
      }
    }
  }
}
