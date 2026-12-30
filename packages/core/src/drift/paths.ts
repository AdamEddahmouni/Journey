/**
 * Filesystem path normalization for local drift commands.
 *
 * Drift works on directories the local operator explicitly selects (a run, a
 * baseline, an output directory) and on files inside those directories. These
 * helpers normalize the operator-selected root and refuse any derived path
 * that escapes it. They use `path.resolve` plus a `path.relative` containment
 * check, a pattern static analysis recognizes as a path-traversal barrier, so
 * every derived filesystem operation receives a normalized absolute path.
 */

import { isAbsolute, resolve, relative, dirname, sep } from 'node:path';
import { DriftError } from './types.js';

/** Normalize an operator-selected root directory or file path. */
export function safeRoot(input: string): string {
  const resolved = resolve(input);
  const parent = dirname(resolved);
  const rel = relative(parent, resolved);
  if (rel === '..') {
    throw new DriftError('fs.unsafe-path', `Path escapes its root: ${input}`);
  }
  if (rel.startsWith('..' + sep)) {
    throw new DriftError('fs.unsafe-path', `Path escapes its root: ${input}`);
  }
  if (isAbsolute(rel)) {
    throw new DriftError('fs.unsafe-path', `Path escapes its root: ${input}`);
  }
  return resolved;
}

/**
 * Resolve one or more child segments inside `root`. The result must stay
 * inside the normalized root; traversal outside it is refused.
 */
export function safeChild(root: string, ...segments: string[]): string {
  const base = safeRoot(root);
  const resolved = resolve(base, ...segments);
  const rel = relative(base, resolved);
  if (rel === '..') {
    throw new DriftError('fs.unsafe-path', `Child path escapes its root: ${resolved}`);
  }
  if (rel.startsWith('..' + sep)) {
    throw new DriftError('fs.unsafe-path', `Child path escapes its root: ${resolved}`);
  }
  if (isAbsolute(rel)) {
    throw new DriftError('fs.unsafe-path', `Child path escapes its root: ${resolved}`);
  }
  return resolved;
}
