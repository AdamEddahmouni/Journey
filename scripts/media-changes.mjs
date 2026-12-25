/**
 * Decide whether changed repository paths need the media qualification job.
 *
 * Reads NUL-separated (git diff -z) or newline-separated changed paths from
 * stdin and prints "true" when at least one path affects capture, motion,
 * encoding or the qualification itself, otherwise "false".
 *
 * Usage: git diff --name-only -z --no-renames origin/main...HEAD | node scripts/media-changes.mjs
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const EXACT_PATHS = new Set([
  '.github/workflows/ci.yml',
  '.github/workflows/media-qualification.yml',
  '.github/workflows/reusable-media-qualification.yml',
  'apps/cli/src/commands.ts',
  'packages/core/src/actor/index.ts',
  'packages/core/src/agent/projection.test.ts',
  'packages/core/src/agent/projection.ts',
  'packages/core/src/agent/run-project.ts',
  'packages/core/src/desktop/recording.ts',
  'scripts/benchmark-capture.mjs',
  'scripts/benchmark-encoders.mjs',
  'scripts/media-changes.mjs',
  'scripts/run-e2e.mjs',
  'scripts/serve-fixtures.mjs',
  'tests/helpers/fixture-server.ts',
]);

const PATH_PREFIXES = [
  'packages/core/src/capture/',
  'packages/core/src/motion/',
  'packages/core/src/replay/',
  'packages/core/src/compose/',
  'tests/e2e/',
  'tests/fixtures/landing/',
];

export function isMediaPath(path) {
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '');
  return (
    EXACT_PATHS.has(normalized) || PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

export function needsMediaQualification(input) {
  return input
    .split(/\0|\r?\n/)
    .filter(Boolean)
    .some(isMediaPath);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = readFileSync(0, 'utf8');
  process.stdout.write(`${needsMediaQualification(input)}\n`);
}
