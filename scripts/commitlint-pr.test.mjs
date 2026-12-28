import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

function lintTitle(title) {
  execFileSync('pnpm', ['exec', 'commitlint', '--config', 'commitlint-pr.config.mjs'], {
    input: `${title}\n`,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

describe('commitlint-pr.config.mjs', () => {
  it('accepts Release Please titles and Dependabot chore(deps) subjects', () => {
    expect(() => lintTitle('chore(main): release 0.3.1')).not.toThrow();
    expect(() => lintTitle('chore(deps): Bump eslint from 10.0.0 to 10.17.0')).not.toThrow();
    expect(() => lintTitle('chore(deps-dev): Bump vitest from 5.0.0 to 5.1.2')).not.toThrow();
  });

  it('ignores the GitHub squash "(#1234)" suffix for header length', () => {
    const atLimit = `feat(cli): ${'x'.repeat(89)}`;
    expect(atLimit.length).toBe(100);
    expect(() => lintTitle(atLimit)).not.toThrow();
    expect(() => lintTitle(`${atLimit} (#1888)`)).not.toThrow();
    const overLimit = `feat(cli): ${'x'.repeat(90)}`;
    expect(overLimit.length).toBe(101);
    expect(() => lintTitle(overLimit)).toThrow();
  });
});
