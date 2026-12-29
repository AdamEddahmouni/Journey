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
  const historyFor = (version, section, date = '2026-12-28') =>
    `# Changelog\n\n## [${version}](https://example.com/compare/v0.3.0...v${version}) (${date})\n\n### ${section}\n`;

  it('records a draft, preserves unreleased work and classifies the notes', () => {
    const history = historyFor('0.4.0', 'Features');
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

  it('handles synthetic feat, fix, docs-only and breaking histories under the 0.x policy', () => {
    const config = JSON.parse(readFileSync(join(repoRoot, 'release-please-config.json'), 'utf8'));
    const root = config.packages['.'];
    expect(root['bump-minor-pre-major']).toBe(true);
    expect(root['bump-patch-for-minor-pre-major']).toBe(false);
    expect(root['draft-pull-request']).toBe(true);
    expect(root['include-v-in-tag']).toBe(true);
    expect(root['include-component-in-tag']).toBe(false);
    expect(config['bootstrap-sha']).toMatch(/^[a-f0-9]{40}$/);
    const sections = Object.fromEntries(
      root['changelog-sections'].map((entry) => [entry.type, entry]),
    );
    expect(sections.feat.hidden).toBeUndefined();
    expect(sections.fix.hidden).toBeUndefined();
    expect(sections.perf.hidden).toBeUndefined();
    expect(sections.docs.hidden).toBeUndefined();
    expect(sections.ci.hidden).toBe(true);
    expect(sections.test.hidden).toBe(true);

    // feat -> minor candidate, fix -> patch candidate, breaking -> minor pre-1.0 candidate.
    const feat = prepareCandidate(
      '0.4.0',
      historyFor('0.4.0', 'Features'),
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect(feat.registry.currentVersion).toBe('0.4.0');
    const fix = prepareCandidate(
      '0.3.1',
      historyFor('0.3.1', 'Bug Fixes'),
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect(fix.registry.currentVersion).toBe('0.3.1');
    const breaking = prepareCandidate(
      '0.4.0',
      [
        historyFor('0.4.0', 'Features'),
        '### ⚠ BREAKING CHANGES\n\n- The legacy plan flag is removed.',
        '',
      ].join('\n'),
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect(breaking.registry.currentVersion).toBe('0.4.0');
    expect(breaking.notes).toContain('docs-status:snapshot');

    // Release Please 17.13.1 treats the visible docs section as a patch bump.
    const docs = prepareCandidate(
      '0.3.1',
      historyFor('0.3.1', 'Documentation'),
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect(docs.registry.currentVersion).toBe('0.3.1');
    expect(docs.changelog).toContain('## [0.3.1] - 2026-12-28');

    // A same-version candidate from a docs-only history is still refused.
    const docsHistory = `# Changelog\n\n## [Unreleased]\n\n### Documentation\n\n- explain the export flag\n`;
    expect(() =>
      prepareCandidate('0.3.0', docsHistory, baselineChangelog, baselineRegistry, baselineManifest),
    ).toThrow('Candidate must advance the current release');
  });

  it('rejects invalid headings, dates, non-advancing and prerelease versions', () => {
    const history = historyFor('0.4.0', 'Features');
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

  it('snapshots every generated manifest, registry, changelog and notes edit (B4)', () => {
    const history = historyFor('0.4.0', 'Features');
    const result = prepareCandidate(
      '0.4.0',
      history,
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect({
      registry: result.registry,
      manifest: result.manifest,
      notesPath: result.notesPath,
      changelog: result.changelog,
      notes: result.notes,
    }).toMatchSnapshot();
  });

  it('is deterministic and refuses a second preparation of the same release (B5)', () => {
    const history = historyFor('0.4.0', 'Features');
    const first = prepareCandidate(
      '0.4.0',
      history,
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    const second = prepareCandidate(
      '0.4.0',
      history,
      baselineChangelog,
      baselineRegistry,
      baselineManifest,
    );
    expect(second).toEqual(first);
    // Re-running against the already-prepared registry refuses to prepare twice.
    expect(() =>
      prepareCandidate('0.4.0', history, first.changelog, first.registry, baselineManifest),
    ).toThrow('Candidate must advance the current release');
    expect(() =>
      prepareCandidate(
        '0.4.0',
        history,
        baselineChangelog,
        {
          currentVersion: '0.3.0',
          releases: [{ version: '0.4.0' }, ...baselineRegistry.releases],
        },
        baselineManifest,
      ),
    ).toThrow('Release already recorded');
    expect(() =>
      prepareCandidate('0.4.0', history, baselineChangelog, baselineRegistry, {
        documents: [{ path: 'docs/release/v0.4.0.md', section: 'releases', status: 'snapshot' }],
      }),
    ).toThrow('Release notes already classified');
  });
});
