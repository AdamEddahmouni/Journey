import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import {
  jobBlocks,
  publishWorkflowPolicyProblems,
  unpinnedActionProblems,
  validateRelease,
} from './validate-release.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'validate-release.mjs');
const realWorkflow = readFileSync(join(repoRoot, '.github/workflows/publish-npm.yml'), 'utf8');

const roots = [];

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function fixture({
  version = '0.4.0',
  tag = 'v0.4.0',
  annotated = true,
  workflow = realWorkflow,
  changelogDate = '2026-12-29',
  registryDate = '2026-12-29',
  notes = true,
  testOnBranch = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'journey-validate-release-'));
  roots.push(root);
  const files = {
    'package.json': { name: 'journey', version, private: true, license: 'Apache-2.0' },
    'apps/cli/package.json': { name: '@journey/cli', version, private: true },
    'packages/core/package.json': { name: '@journey/core', version, private: true },
    '.release-please-manifest.json': { '.': version },
    'packages/core/src/index.ts': `export const CORE_VERSION = '${version}';\n`,
    'README.md': `# Journey\n\n[![Version](https://img.shields.io/badge/version-v${version}-65D6E8?labelColor=0B0F14)](docs/engineering/status.md)\n`,
    'CHANGELOG.md': `# Changelog\n\n## [Unreleased]\n\n## [${version}] - ${changelogDate}\n\n### Added\n\n- Thing.\n`,
    'docs/releases.json': {
      schemaVersion: 1,
      currentVersion: version,
      releases: [
        {
          version,
          date: registryDate,
          qualification: 'release candidate',
          tag: null,
          githubRelease: false,
          notes: `docs/release/v${version}.md`,
          evidence: null,
        },
      ],
    },
    '.github/workflows/publish-npm.yml': workflow,
  };
  if (notes) files[`docs/release/v${version}.md`] = `# Journey v${version}\n`;
  for (const [path, value] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  }
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'chore: fixture']);
  if (testOnBranch) {
    git(root, ['switch', '-q', '-c', 'feature/release']);
    writeFileSync(join(root, 'extra.txt'), 'unmerged\n');
    git(root, ['add', 'extra.txt']);
    git(root, ['commit', '-q', '-m', 'feat: unmerged change']);
  }
  if (tag) {
    if (annotated) git(root, ['tag', '-a', tag, '-m', `Journey ${version}`]);
    else git(root, ['tag', tag]);
  }
  if (testOnBranch) git(root, ['switch', '-q', 'main']);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('validate-release dry run and publish validation (A5)', () => {
  it('passes for a tagged, documented release candidate on main', () => {
    const root = fixture();
    const report = validateRelease({ root });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checks.some((check) => check.name === 'version sources agree' && check.ok)).toBe(
      true,
    );
    expect(report.checks.find((check) => check.name === 'annotated tag exists')).toMatchObject({
      ok: true,
    });
  });

  it('publish validation passes for a clean annotated tag on main', () => {
    const root = fixture();
    const report = validateRelease({ root, publish: true, mainRef: 'main' });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(
      report.checks.find((check) => check.name === 'tag commit is on main history' && check.ok),
    ).toBeTruthy();
  });

  it('fails dry-run and publish validation when the annotated tag is missing', () => {
    const root = fixture({ tag: null });
    const dryRun = validateRelease({ root });
    expect(dryRun.ok).toBe(false);
    expect(dryRun.problems).toContain('annotated tag exists: tag v0.4.0 not found');
    const report = validateRelease({ root, publish: true, mainRef: 'main' });
    expect(report.ok).toBe(false);
    expect(report.problems).toContain('annotated tag exists: tag v0.4.0 not found');
  });

  it('rejects a lightweight tag in publish validation', () => {
    const root = fixture({ annotated: false });
    const report = validateRelease({ root, publish: true, mainRef: 'main' });
    expect(report.ok).toBe(false);
    expect(report.problems).toContain(
      'annotated tag exists: tag v0.4.0 is lightweight; create an annotated tag',
    );
  });

  it('rejects a tag on an unmerged branch', () => {
    const root = fixture({ testOnBranch: true });
    const report = validateRelease({ root, publish: true, mainRef: 'main' });
    expect(report.ok).toBe(false);
    expect(
      report.problems.some((problem) => problem.startsWith('tag points at release commit:')),
    ).toBe(true);
    expect(
      report.problems.some((problem) => problem.startsWith('tag commit is on main history:')),
    ).toBe(true);
  });

  it('rejects a tag name that does not match the package version', () => {
    const root = fixture();
    const report = validateRelease({ root, tag: 'v0.4.1' });
    expect(report.ok).toBe(false);
    expect(report.problems).toContain('tag name matches version: v0.4.1 does not match v0.4.0');
  });

  it('rejects changelog, registry, notes and version-source drift', () => {
    const root = fixture({ registryDate: '2026-12-30', notes: false });
    writeFileSync(
      join(root, 'apps/cli/package.json'),
      `${JSON.stringify({ name: '@journey/cli', version: '0.4.1', private: true }, null, 2)}\n`,
    );
    const report = validateRelease({ root });
    expect(report.ok).toBe(false);
    expect(report.problems.some((problem) => problem.startsWith('version sources agree:'))).toBe(
      true,
    );
    expect(
      report.problems.some((problem) =>
        problem.startsWith('release registry date matches changelog:'),
      ),
    ).toBe(true);
    expect(report.problems.some((problem) => problem.startsWith('release notes exist:'))).toBe(
      true,
    );
    expect(report.problems.some((problem) => problem.startsWith('release evidence exists:'))).toBe(
      false,
    );
  });

  it('CLI exits 0 on a valid tag and 2 on bad usage', () => {
    const root = fixture();
    const valid = spawnSync(
      process.execPath,
      [script, '--tag', 'v0.4.0', '--publish', '--main-ref', 'main'],
      { cwd: root, encoding: 'utf8' },
    );
    expect(valid.status).toBe(0);
    expect(valid.stdout).toMatch(/release validation: \d+\/\d+ checks passed for v0\.4\.0/);

    const badUsage = spawnSync(process.execPath, [script, '--tag', 'not-a-tag'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(badUsage.status).toBe(2);
    expect(badUsage.stderr).toContain('--tag must look like vX.Y.Z');

    const json = spawnSync(
      process.execPath,
      [script, '--tag', 'v0.4.0', '--publish', '--main-ref', 'main', '--json'],
      { cwd: root, encoding: 'utf8' },
    );
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, version: '0.4.0', tag: 'v0.4.0' });
  });

  it('CLI exits 1 when publish validation finds a missing tag', () => {
    const root = fixture({ tag: null });
    const result = spawnSync(process.execPath, [script, '--publish', '--main-ref', 'main'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAIL  annotated tag exists');
    expect(result.stdout).toContain('nothing was tagged or published');
  });

  it('current checkout validation reports v0.3.0 as not publish-ready (no v0.3.0 tag)', () => {
    const report = validateRelease({ root: repoRoot, publish: true, mainRef: 'main' });
    // The repository has no v0.3.0 tag or main ref in the working clone; it must fail safely.
    expect(report.ok).toBe(false);
    expect(report.problems.some((problem) => problem.startsWith('annotated tag exists:'))).toBe(
      true,
    );
  });
});

describe('publish workflow policy (A5/B6)', () => {
  it('accepts the repository publish workflow', () => {
    expect(publishWorkflowPolicyProblems(realWorkflow)).toEqual([]);
  });

  it('rejects missing environment, confirm gate, tag gate, OIDC scope and stored tokens', () => {
    const withoutEnvironment = realWorkflow.replace('    environment: npm\n', '');
    expect(publishWorkflowPolicyProblems(withoutEnvironment)).toContain(
      'publish job must use the protected npm environment',
    );

    const withoutConfirm = realWorkflow.replace("inputs.confirm == 'publish' && ", '');
    expect(publishWorkflowPolicyProblems(withoutConfirm)).toContain(
      "publish job must require inputs.confirm == 'publish'",
    );

    const withoutTagGate = realWorkflow.replace(" && github.ref_type == 'tag'", '');
    expect(publishWorkflowPolicyProblems(withoutTagGate)).toContain(
      'publish job must require github.ref_type == tag',
    );

    const withToken = `${realWorkflow}\n# NPM_TOKEN\n`;
    expect(publishWorkflowPolicyProblems(withToken)).toContain(
      'publish workflow must not use stored npm tokens or secrets',
    );

    const withWritePermission = realWorkflow.replace(
      '      contents: read\n      id-token: write\n',
      '      contents: write\n      id-token: write\n',
    );
    expect(publishWorkflowPolicyProblems(withWritePermission)).toContain(
      'publish job grants contents: write; only id-token: write is allowed',
    );

    const withoutIdToken = realWorkflow.replace('      id-token: write\n', '');
    expect(publishWorkflowPolicyProblems(withoutIdToken)).toContain(
      'publish job must request id-token: write for npm trusted publishing',
    );
  });

  it('rejects unpinned actions and isolation leaks', () => {
    expect(unpinnedActionProblems('      - uses: actions/checkout@v4\n', 'x.yml')).toContain(
      'x.yml: action actions/checkout@v4 is not pinned to a 40-character commit SHA',
    );
    expect(
      unpinnedActionProblems(
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n',
        'x.yml',
      ),
    ).toEqual([]);
    expect(unpinnedActionProblems('      - uses: ./.github/actions/local\n', 'x.yml')).toEqual([]);

    const leakedIdToken = realWorkflow.replace(
      '    steps:\n      - uses: actions/checkout',
      '    permissions:\n      id-token: write\n    steps:\n      - uses: actions/checkout',
    );
    expect(publishWorkflowPolicyProblems(leakedIdToken)).toContain(
      'job pack must not request id-token: write',
    );
  });

  it('extracts job blocks by two-space job ids', () => {
    const jobs = jobBlocks(realWorkflow);
    expect([...jobs.keys()]).toEqual(['pack', 'qualify', 'publish', 'verify-registry']);
  });
});
