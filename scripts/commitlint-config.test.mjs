import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const commitlintCli = require.resolve('@commitlint/cli/lib/cli.js');

function lintMessage(message) {
  execFileSync(
    process.execPath,
    [commitlintCli, '--config', join(repoRoot, 'commitlint.config.mjs'), '--cwd', repoRoot],
    {
      input: `${message}\n`,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}

describe('commit-msg policy (B1/B2)', () => {
  it('accepts conventional messages with scopes, breaking markers, reverts and co-author trailers', () => {
    expect(() => lintMessage('feat(capture): keep the last frame on static pages')).not.toThrow();
    expect(() =>
      lintMessage(
        [
          'fix(protocol)!: rename the step timeout field',
          '',
          'The old field name is removed.',
          '',
          'BREAKING CHANGE: step timeout is now timeoutMs.',
          'Co-authored-by: Example Contributor <contributor@users.noreply.github.com>',
        ].join('\n'),
      ),
    ).not.toThrow();
    expect(() =>
      lintMessage('revert: feat(api): add batch export\n\nThis reverts commit 1234567.'),
    ).not.toThrow();
    expect(() => lintMessage('docs: explain the recording qualification command')).not.toThrow();
    expect(() =>
      lintMessage('perf(regeneration): batch independent scene recaptures'),
    ).not.toThrow();
  });

  it('rejects non-conventional subjects, capitalized subjects and trailing periods', () => {
    expect(() => lintMessage('update readme')).toThrow();
    expect(() => lintMessage('feat(api): Add batch export')).toThrow();
    expect(() => lintMessage('fix(cli): correct the output path.')).toThrow();
  });
});
