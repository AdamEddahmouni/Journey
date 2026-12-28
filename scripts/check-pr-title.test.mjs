import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizePullRequestTitle, validatePullRequestTitle } from './check-pr-title.mjs';

function commitlintValid(subject) {
  const dir = mkdtempSync(join(tmpdir(), 'journey-commitlint-'));
  const file = join(dir, 'commit-msg');
  writeFileSync(file, `${subject}\n`, 'utf8');
  try {
    execFileSync('pnpm', ['exec', 'commitlint', '--edit', file], {
      cwd: new URL('..', import.meta.url).pathname,
      stdio: 'pipe',
    });
    return true;
  } catch {
    return false;
  }
}

const samples = [
  'docs: add governance progression and osps assessment',
  'ci: enforce Conventional Commits on pull request titles',
  'fix(capture): keep the final frame when the page is static',
  'feat!: drop legacy export flag',
  'chore(deps): bump eslint',
  'docs: account for squash suffix (#184)',
  'bad title without type',
  'feat: ',
  'feat: Ends With Period.',
  'wonderful: unknown type',
];

describe('validatePullRequestTitle matches commitlint', () => {
  for (const title of samples) {
    it(`agrees on ${JSON.stringify(title)}`, () => {
      const normalized = normalizePullRequestTitle(title);
      const ours = validatePullRequestTitle(title).ok;
      const theirs = commitlintValid(normalized);
      expect(ours).toBe(theirs);
    });
  }
});

describe('normalizePullRequestTitle', () => {
  it('strips GitHub PR suffix before length checks', () => {
    const base = 'docs: short subject';
    const withSuffix = `${base} (#184)`;
    expect(validatePullRequestTitle(withSuffix).ok).toBe(true);
    expect(normalizePullRequestTitle(withSuffix)).toBe(base);
  });
});
