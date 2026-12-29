import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const commitlintCli = require.resolve('@commitlint/cli/lib/cli.js');

function lintTitle(title) {
  execFileSync(
    process.execPath,
    [commitlintCli, '--config', join(repoRoot, 'commitlint-pr.config.mjs'), '--cwd', repoRoot],
    {
      input: `${title}\n`,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}

describe('commitlint-pr.config.mjs', () => {
  it('accepts Release Please titles and Dependabot chore(deps) subjects', () => {
    expect(() => lintTitle('chore(main): release 0.3.1')).not.toThrow();
    expect(() => lintTitle('chore(deps): Bump eslint from 10.0.0 to 10.17.0')).not.toThrow();
    expect(() => lintTitle('chore(deps-dev): Bump vitest from 5.0.0 to 5.1.2')).not.toThrow();
  });

  it('limits PR title length to reserve the squash merge suffix', () => {
    const atLimit = `feat(cli): ${'x'.repeat(81)}`;
    expect(atLimit.length).toBe(92);
    expect(() => lintTitle(atLimit)).not.toThrow();
    const overLimit = `feat(cli): ${'x'.repeat(82)}`;
    expect(overLimit.length).toBe(93);
    expect(() => lintTitle(overLimit)).toThrow();
  });
});
