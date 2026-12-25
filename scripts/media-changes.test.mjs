import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isMediaPath, needsMediaQualification } from './media-changes.mjs';

const script = fileURLToPath(new URL('./media-changes.mjs', import.meta.url));

describe('media-changes', () => {
  it.each([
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
    'packages/core/src/capture/compositor.ts',
    'packages/core/src/motion/timeline.ts',
    'packages/core/src/replay/index.ts',
    'packages/core/src/compose/export.ts',
    'tests/e2e/record.test.ts',
    'tests/fixtures/landing/index.html',
  ])('matches %s', (path) => {
    expect(isMediaPath(path)).toBe(true);
  });

  it.each([
    'README.md',
    'docs/engineering/tooling.md',
    'packages/core/src/explorer/index.ts',
    'packages/core/src/director/plan.ts',
    'packages/core/src/safety/policy.ts',
    'apps/studio/src/main.tsx',
    'scripts/check-site.mjs',
    'packages/core/src/capture-notes.md',
    'tests/fixtures/other/index.html',
    'tests/e2e-extra/record.test.ts',
  ])('ignores %s', (path) => {
    expect(isMediaPath(path)).toBe(false);
  });

  it('handles NUL-separated and newline-separated changed paths', () => {
    expect(needsMediaQualification('README.md\0docs/a.md\0')).toBe(false);
    expect(needsMediaQualification('README.md\0packages/core/src/motion/timeline.ts\0')).toBe(true);
    expect(needsMediaQualification('README.md\r\ndocs/a.md\r\n')).toBe(false);
    expect(needsMediaQualification('README.md\npackages/core/src/replay/index.ts\n')).toBe(true);
    expect(needsMediaQualification('')).toBe(false);
  });

  it('normalizes Windows separators and leading ./', () => {
    expect(isMediaPath('.\\packages\\core\\src\\capture\\compositor.ts')).toBe(true);
    expect(isMediaPath('./scripts/run-e2e.mjs')).toBe(true);
  });

  it('prints true or false from stdin when run as a command', () => {
    expect(
      execFileSync(process.execPath, [script], { input: 'README.md\0' }).toString().trim(),
    ).toBe('false');
    expect(
      execFileSync(process.execPath, [script], {
        input: 'README.md\0packages/core/src/capture/compositor.ts\0',
      })
        .toString()
        .trim(),
    ).toBe('true');
  });
});
