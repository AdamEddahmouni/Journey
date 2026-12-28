import { describe, expect, it } from 'vitest';

import {
  isAdaptCommitSubject,
  isReleasePleaseBranch,
  prepareCandidate,
} from './prepare-release-please.mjs';

const history =
  '# Changelog\n\n## [0.4.0](https://example.com/compare/v0.3.0...v0.4.0) (2026-12-28)\n\n### Features\n';
const changelog =
  '# Changelog\n\n## [Unreleased]\n\nExperimental work.\n\n## [0.3.0] - 2026-12-18\n';
const registry = { currentVersion: '0.3.0', releases: [{ version: '0.3.0' }] };
const manifest = { documents: [] };

describe('Release Please branch helpers', () => {
  it('recognizes official branch names and adapt commits', () => {
    expect(isReleasePleaseBranch('release-please--branches--main')).toBe(true);
    expect(isReleasePleaseBranch('release-please--branches--main--components--journey')).toBe(true);
    expect(isReleasePleaseBranch('promotion/blood-next-engine')).toBe(false);
    expect(isAdaptCommitSubject('docs(release): prepare Journey 0.4.0 candidate')).toBe(true);
    expect(isAdaptCommitSubject('ci(release): integrate Release Please')).toBe(false);
  });
});

describe('Release Please release preparation', () => {
  it('records a draft, preserves unreleased work and classifies the notes', () => {
    const result = prepareCandidate('0.4.0', history, changelog, registry, manifest);
    expect(result.registry.currentVersion).toBe('0.4.0');
    expect(result.registry.releases[0]).toMatchObject({
      date: '2026-12-28',
      qualification: 'release candidate',
      tag: null,
      githubRelease: false,
      evidence: null,
    });
    expect(result.registry.releases[1]).toEqual(registry.releases[0]);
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
    expect(() => prepareCandidate('0.4.0', 'missing', changelog, registry, manifest)).toThrow();
    expect(() =>
      prepareCandidate(
        '0.4.0',
        history.replace('2026-12-28', '2026-02-31'),
        changelog,
        registry,
        manifest,
      ),
    ).toThrow();
    expect(() => prepareCandidate('0.3.0', history, changelog, registry, manifest)).toThrow();
    expect(() => prepareCandidate('0.4.0-rc.1', history, changelog, registry, manifest)).toThrow();
  });
});
