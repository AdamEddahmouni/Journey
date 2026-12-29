import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { versionSources } from './lib/repo.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const releaseScript = join(repoRoot, 'scripts', 'release.mjs');

const roots = [];

function fixture(version = '1.2.3') {
  const root = mkdtempSync(join(tmpdir(), 'journey-release-'));
  roots.push(root);
  const files = {
    'package.json': { name: 'journey', version, private: true, license: 'Apache-2.0' },
    'apps/cli/package.json': { name: '@journey/cli', version, private: true },
    'packages/core/package.json': { name: '@journey/core', version, private: true },
    '.release-please-manifest.json': { '.': version },
    'packages/core/src/index.ts': `export const CORE_VERSION = '${version}';\n`,
    'README.md': `# Journey\n\n[![Version](https://img.shields.io/badge/version-v${version}-65D6E8?labelColor=0B0F14)](docs/engineering/status.md)\n`,
    'CHANGELOG.md': [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      'Pending work.',
      '',
      `## [${version}] - 2026-01-01`,
      '',
      '### Added',
      '',
      '- Thing.',
      '',
    ].join('\n'),
  };
  for (const [path, value] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  }
  return root;
}

function release(args, cwd) {
  return spawnSync(process.execPath, [releaseScript, ...args], { cwd, encoding: 'utf8' });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('release version lockstep (A4)', () => {
  it('collects every manifest, release-please manifest, core version and README badge', () => {
    const root = fixture();
    const sources = versionSources(root);
    expect(sources.map((entry) => entry.source)).toEqual([
      'apps/cli/package.json',
      'package.json',
      'packages/core/package.json',
      '.release-please-manifest.json',
      'packages/core/src/index.ts',
      'README.md (version badge)',
    ]);
    expect(sources.every((entry) => entry.version === '1.2.3')).toBe(true);
  });

  it('passes release:check when every version source agrees', () => {
    const root = fixture();
    const result = release(['check'], root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('release: versions agree at 1.2.3.');
  });

  it('rejects a workspace package version mismatch', () => {
    const root = fixture();
    const path = join(root, 'packages/core/package.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.version = '1.2.4';
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = release(['check'], root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('versions disagree');
    expect(result.stderr).toContain('packages/core/package.json=1.2.4');
  });

  it('rejects a README badge mismatch', () => {
    const root = fixture();
    const path = join(root, 'README.md');
    writeFileSync(path, readFileSync(path, 'utf8').replace('version-v1.2.3', 'version-v1.2.2'));
    const result = release(['check'], root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('README.md (version badge)=1.2.2');
  });

  it('rejects a release-please manifest mismatch', () => {
    const root = fixture();
    writeFileSync(join(root, '.release-please-manifest.json'), '{".": "1.2.2"}\n');
    const result = release(['check'], root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.release-please-manifest.json=1.2.2');
  });
});

describe('release:set lockstep edits (B4)', () => {
  it('dry-run reports every source and writes nothing', () => {
    const root = fixture();
    const before = readFileSync(join(root, 'package.json'), 'utf8');
    const result = release(['set', '1.3.0', '--dry-run'], root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('package.json: 1.3.0');
    expect(result.stdout).toContain('.release-please-manifest.json: 1.3.0');
    expect(result.stdout).toContain('packages/core/src/index.ts: CORE_VERSION 1.2.3 -> 1.3.0');
    expect(result.stdout).toContain('README.md: version badge -> 1.3.0');
    expect(result.stdout).toContain('dry run, nothing written');
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(before);
  });

  it('updates every manifest, the core version, README badge and release-please manifest', () => {
    const root = fixture();
    const result = release(['set', '1.3.0'], root);
    expect(result.status).toBe(0);
    expect(versionSources(root).every((entry) => entry.version === '1.3.0')).toBe(true);
    expect(readFileSync(join(root, 'packages/core/src/index.ts'), 'utf8')).toContain(
      "CORE_VERSION = '1.3.0'",
    );
    // The curated changelog keeps its Unreleased section and prior releases.
    const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
    expect(changelog).toContain('## [Unreleased]');
    expect(changelog).toContain('## [1.2.3] - 2026-01-01');
    expect(release(['check'], root).status).toBe(0);
  });

  it('adds an Unreleased section when the changelog has none', () => {
    const root = fixture();
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [1.2.3] - 2026-01-01\n');
    const result = release(['set', '1.3.0'], root);
    expect(result.status).toBe(0);
    const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
    expect(changelog).toContain('## [Unreleased]');
    expect(changelog.indexOf('## [Unreleased]')).toBeLessThan(
      changelog.indexOf('## [1.2.3] - 2026-01-01'),
    );
  });
});
