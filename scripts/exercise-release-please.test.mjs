import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ALLOWED_GENERATED_FILES, isReleasePleaseBranch } from './prepare-release-please.mjs';
import { buildReleasePullRequests } from './lib/release-please-scm.mjs';

function runGit(cwd, args, options = {}) {
  return execFileSync('git', args, { cwd, ...options });
}

function initScenario(commitMessage) {
  const parent = mkdtempSync(join(tmpdir(), 'journey-rp-exercise-'));
  const repoRoot = join(parent, 'repo');
  const sourceRoot = process.cwd();
  execFileSync('git', ['clone', '--local', sourceRoot, repoRoot], { stdio: 'ignore' });
  runGit(repoRoot, ['config', 'user.email', 'exercise@example.com']);
  runGit(repoRoot, ['config', 'user.name', 'Release Exercise']);
  const bootstrap = JSON.parse(
    readFileSync(join(sourceRoot, 'release-please-config.json'), 'utf8'),
  )['bootstrap-sha'];
  runGit(repoRoot, ['checkout', '-B', 'main', bootstrap]);
  const syncPaths = [
    'package.json',
    '.release-please-manifest.json',
    'release-please-config.json',
    'CHANGELOG.md',
    'docs/release/conventional-history.md',
    'docs/releases.json',
    'docs/manifest.json',
    'README.md',
    'apps/cli/package.json',
    'apps/desktop/package.json',
    'apps/studio/package.json',
    'packages/core/package.json',
    'packages/protocol/package.json',
    'packages/core/src/index.ts',
  ];
  cpSync(join(sourceRoot, 'docs'), join(repoRoot, 'docs'), { recursive: true });
  cpSync(join(sourceRoot, '.github'), join(repoRoot, '.github'), { recursive: true });
  for (const rel of [
    'LICENSE',
    'NOTICE',
    'CONTRIBUTING.md',
    'GOVERNANCE.md',
    'SECURITY.md',
    'CODE_OF_CONDUCT.md',
    'SUPPORT.md',
    'AGENTS.md',
    'CLAUDE.md',
  ]) {
    writeFileSync(join(repoRoot, rel), readFileSync(join(sourceRoot, rel)));
  }
  for (const rel of syncPaths) {
    writeFileSync(join(repoRoot, rel), readFileSync(join(sourceRoot, rel)));
  }
  cpSync(join(sourceRoot, 'scripts'), join(repoRoot, 'scripts'), { recursive: true });
  try {
    symlinkSync(join(sourceRoot, 'node_modules'), join(repoRoot, 'node_modules'));
  } catch {
    // reuse node_modules from a parallel run
  }
  runGit(repoRoot, ['add', '-A']);
  runGit(repoRoot, ['commit', '-m', 'chore: align exercise clone with release state']);
  if (commitMessage) {
    runGit(repoRoot, ['commit', '--allow-empty', '-m', commitMessage]);
  }
  return repoRoot;
}

async function applyPullRequest(scm, pullRequest) {
  const changes = await scm.buildChangeSet(pullRequest.updates, 'main');
  for (const [path, diff] of changes) {
    const target = join(scm.cloneDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, diff.content ?? '', 'utf8');
  }
}

function lintReleaseTitle(title) {
  execFileSync('pnpm', ['exec', 'commitlint', '--config', 'commitlint-pr.config.mjs'], {
    input: `${title}\n`,
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function readJson(repoRoot, rel) {
  return JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'));
}

describe('release-please exercise (pinned 17.13.1)', () => {
  it.each([
    ['patch', 'fix(cli): correct help text', '0.3.1'],
    ['minor', 'feat(studio): add diagnostics panel', '0.4.0'],
  ])(
    'builds a %s candidate with expected metadata and adapter input',
    async (_label, commit, version) => {
      const repoRoot = initScenario(commit);
      const { scm, pullRequests } = await buildReleasePullRequests(repoRoot);
      expect(pullRequests).toHaveLength(1);
      const pullRequest = pullRequests[0];
      const title = pullRequest.title.toString();
      lintReleaseTitle(title);
      expect(isReleasePleaseBranch(pullRequest.headRefName)).toBe(true);
      expect(pullRequest.version.toString()).toBe(version);

      await applyPullRequest(scm, pullRequest);
      const changedPaths = new Set(pullRequest.updates.map((update) => update.path));
      for (const path of ALLOWED_GENERATED_FILES) {
        expect(changedPaths.has(path)).toBe(true);
      }
      expect(readJson(repoRoot, 'package.json').version).toBe(version);
      for (const pkg of [
        'apps/cli/package.json',
        'apps/desktop/package.json',
        'apps/studio/package.json',
        'packages/core/package.json',
        'packages/protocol/package.json',
      ]) {
        expect(readJson(repoRoot, pkg).version).toBe(version);
      }
      const coreSource = readFileSync(join(repoRoot, 'packages/core/src/index.ts'), 'utf8');
      expect(coreSource).toContain(`export const CORE_VERSION = '${version}'`);

      const history = readFileSync(join(repoRoot, 'docs/release/conventional-history.md'), 'utf8');
      const versionPattern = version.replaceAll('.', '\\.');
      expect(history).toMatch(new RegExp(`^## \\[${versionPattern}\\]`, 'm'));

      execFileSync('node', ['scripts/prepare-release-please.mjs', 'prepare'], {
        cwd: repoRoot,
        stdio: 'ignore',
      });
      execFileSync(
        'pnpm',
        [
          'exec',
          'prettier',
          '--write',
          'CHANGELOG.md',
          'docs/releases.json',
          'docs/manifest.json',
          `docs/release/v${version}.md`,
          'docs/release/conventional-history.md',
          'README.md',
          'packages/core/src/index.ts',
          '.release-please-manifest.json',
        ],
        { cwd: repoRoot, stdio: 'ignore' },
      );
      execFileSync('node', ['scripts/docs.mjs', 'sync'], { cwd: repoRoot, stdio: 'ignore' });
      execFileSync('node', ['scripts/docs.mjs', 'check'], { cwd: repoRoot, stdio: 'ignore' });

      const dirty = runGit(repoRoot, ['diff', '--name-only'], { encoding: 'utf8' }).trim();
      expect(dirty).not.toBe('');
      const staged = dirty.split('\n').filter(Boolean);
      runGit(repoRoot, ['add', ...staged]);
      expect(runGit(repoRoot, ['diff', '--name-only'], { encoding: 'utf8' }).trim()).toBe('');
    },
  );
});
