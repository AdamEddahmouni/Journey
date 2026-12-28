import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  ALLOWED_GENERATED_FILES,
  adaptCommitMessage,
  isAdaptCommitSubject,
  isReleasePleaseBranch,
  prepareCandidate,
} from './prepare-release-please.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = JSON.parse(
  readFileSync(join(repoRoot, 'tests/fixtures/release-please-17.13.1.json'), 'utf8'),
);

const baselineChangelog =
  '# Changelog\n\n## [Unreleased]\n\nExperimental work.\n\n## [0.3.0] - 2026-12-18\n';
const baselineRegistry = {
  currentVersion: fixture.baseline.registryCurrentVersion,
  releases: [{ version: '0.3.0' }],
};
const baselineManifest = { documents: [] };

describe('Release Please branch helpers', () => {
  it('recognizes official branch names and adapt commits for a version', () => {
    expect(isReleasePleaseBranch('release-please--branches--main')).toBe(true);
    expect(isReleasePleaseBranch('release-please--branches--main--components--journey')).toBe(true);
    expect(isReleasePleaseBranch('promotion/blood-next-engine')).toBe(false);
    expect(isAdaptCommitSubject(adaptCommitMessage('0.4.0'), '0.4.0')).toBe(true);
    expect(isAdaptCommitSubject('ci(release): integrate Release Please', '0.4.0')).toBe(false);
  });
});

describe('Release Please v17.13.1 recorded output', () => {
  it.each(fixture.scenarios)(
    'adapter accepts the $id fixture metadata and history heading',
    (scenario) => {
      expect(isReleasePleaseBranch(scenario.branch)).toBe(true);
      for (const path of scenario.changedPaths) {
        expect(ALLOWED_GENERATED_FILES.has(path)).toBe(true);
      }
      const history = readFileSync(join(repoRoot, scenario.historyFile), 'utf8');
      const result = prepareCandidate(
        scenario.version,
        history,
        baselineChangelog,
        { ...baselineRegistry },
        { ...baselineManifest, documents: [] },
      );
      expect(result.registry.currentVersion).toBe(scenario.version);
      expect(result.changelog).toContain(`## [${scenario.version}]`);
    },
  );
});

describe('Release Please release preparation', () => {
  it('records a draft, preserves unreleased work and classifies the notes', () => {
    const history =
      '# Changelog\n\n## [0.4.0](https://example.com/compare/v0.3.0...v0.4.0) (2026-12-28)\n\n### Features\n';
    const result = prepareCandidate(
      '0.4.0',
      history,
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect(result.registry.currentVersion).toBe('0.4.0');
    expect(result.registry.releases[0]).toMatchObject({
      date: '2026-12-28',
      qualification: 'release candidate',
      tag: null,
      githubRelease: false,
      evidence: null,
    });
    expect(result.registry.releases[1]).toEqual(baselineRegistry.releases[0]);
    expect(result.changelog).toContain('## [Unreleased]\n\nExperimental work.');
    expect(result.changelog).toContain('## [0.4.0] - 2026-12-28');
    expect(result.notes).toContain('docs-status:snapshot');
    expect(result.manifest.documents[0]).toEqual({
      path: 'docs/release/v0.4.0.md',
      section: 'releases',
      status: 'snapshot',
    });
  });

  it('rejects invalid headings, dates, non-advancing and prerelease versions', () => {
    const history =
      '# Changelog\n\n## [0.4.0](https://example.com/compare/v0.3.0...v0.4.0) (2026-12-28)\n\n### Features\n';
    expect(() =>
      prepareCandidate('0.4.0', 'missing', baselineChangelog, baselineRegistry, baselineManifest),
    ).toThrow();
    expect(() =>
      prepareCandidate(
        '0.4.0',
        history.replace('2026-12-28', '2026-02-31'),
        baselineChangelog,
        baselineRegistry,
        baselineManifest,
      ),
    ).toThrow();
    expect(() =>
      prepareCandidate('0.3.0', history, baselineChangelog, baselineRegistry, baselineManifest),
    ).toThrow();
    expect(() =>
      prepareCandidate(
        '0.4.0-rc.1',
        history,
        baselineChangelog,
        baselineRegistry,
        baselineManifest,
      ),
    ).toThrow();
  });
});
