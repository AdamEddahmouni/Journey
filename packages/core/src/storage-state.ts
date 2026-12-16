/**
 * Authorized session files on disk.
 *
 * A Playwright storage state holds cookies and localStorage for an application
 * the user is authorized to demonstrate: it grants access like a password.
 * This module owns how it is validated, created and replaced, separate from
 * the browser sign-in that produces it, so the file handling can be tested
 * without a browser.
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** A session file is small JSON; a larger file is not a storage state. */
export const MAX_STORAGE_STATE_BYTES = 1024 * 1024;

/**
 * Validate a storage-state file before Playwright reads it, so a wrong path or
 * an unrelated JSON file fails with a clear message instead of a browser error.
 * Returns the path unchanged for `browser.newContext({ storageState })`.
 */
export function validateStorageState(path: string): string {
  let stats;
  try {
    stats = statSync(path);
  } catch {
    throw new Error(`Session file "${path}" does not exist.`);
  }
  if (!stats.isFile()) throw new Error(`Session path "${path}" is not a file.`);
  if (stats.size > MAX_STORAGE_STATE_BYTES) {
    throw new Error(`Session file "${path}" is too large to be a storage state.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`Session file "${path}" is not valid JSON.`);
  }
  const shape = parsed as { cookies?: unknown; origins?: unknown } | null;
  if (!shape || !Array.isArray(shape.cookies) || !Array.isArray(shape.origins)) {
    // Never echo the contents: they may include a token.
    throw new Error(
      `Session file "${path}" is not a Playwright storage state (expected cookies and origins arrays).`,
    );
  }
  return path;
}

/**
 * Write a storage state atomically, with owner-only creation where the
 * platform has POSIX permissions.
 *
 * The content goes to a uniquely named temporary file in the target directory
 * (`wx`, so an existing file is never followed), is chmodded to 0600 on POSIX
 * (the mode option is filtered by the umask), and is then renamed over the
 * destination. A reader therefore sees either the old file or the complete new
 * one, and a failed write leaves no partial session behind.
 *
 * Windows has no per-file POSIX mode: the file inherits the ACL of its
 * directory, which is user-scoped for the default profile path but may be
 * broader in a shared directory. Choose the directory accordingly.
 */
export function writeStorageState(path: string, state: unknown): void {
  const directory = dirname(path);
  // Owner-only when the directory is created; an existing directory keeps its
  // own ACL, which the caller chose.
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    if (process.platform !== 'win32') chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
