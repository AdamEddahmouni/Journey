/** Adapt genuine Release Please output to Journey's curated release registry. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const stable = /^\d+\.\d+\.\d+$/;

export function prepareCandidate(version, history, changelog, registry, manifest) {
  if (!stable.test(version) || !stable.test(registry.currentVersion)) {
    throw new Error('Only stable versions are prepared by Release Please');
  }
  const [a, b] = [version, registry.currentVersion].map((v) => v.split('.').map(Number));
  const firstDifference = a.findIndex((n, i) => n !== b[i]);
  if (firstDifference < 0 || a[firstDifference] < b[firstDifference]) {
    throw new Error('Candidate must advance the current release');
  }
  if (registry.releases.some((release) => release.version === version)) {
    throw new Error('Release already recorded');
  }
  const versionPattern = version.replaceAll('.', '\\.');
  const heading = new RegExp(
    `^## \\[${versionPattern}\\]\\([^\\n]*\\) \\((\\d{4}-\\d{2}-\\d{2})\\)$`,
    'm',
  );
  const date = heading.exec(history)?.[1];
  if (
    !date ||
    Number.isNaN(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  ) {
    throw new Error('No valid Release Please changelog heading for ' + version);
  }
  if (!changelog.includes('## [Unreleased]') || changelog.includes(`## [${version}]`)) {
    throw new Error('Curated changelog is not ready for a new release');
  }
  const previous = changelog.indexOf(`## [${registry.currentVersion}] - `);
  if (previous === -1) throw new Error('Previous curated release heading is missing');
  const notesPath = `docs/release/v${version}.md`;
  if (manifest.documents.some((entry) => entry.path === notesPath)) {
    throw new Error('Release notes already classified');
  }
  const notes = `# Journey v${version} - release candidate

<!-- docs-status:snapshot -->

> **Release preparation snapshot.** Review the release scope, compatibility, migration notes,
> and qualification evidence before marking this candidate ready. See
> [repository status](../engineering/status.md) for the verified publication state.

## Changes

[Release Please commit history](conventional-history.md) contains the generated commit-based
summary for this candidate. Curate the user-visible changes and known limitations here before
release approval; automated notes are not proof of supported behavior.

## Qualification

The [release procedure](../engineering/release-and-maintenance.md) must be completed on the
exact candidate commit. Nothing in this generated draft authorizes tagging or npm publication.
`;
  const section = `## [${version}] - ${date}

### Changed

- Drafted from accepted Conventional Commits by Release Please. See the
  [candidate release notes](${notesPath}) and
  [commit history](docs/release/conventional-history.md) for review.

`;
  return {
    notesPath,
    notes,
    changelog: changelog.slice(0, previous) + section + changelog.slice(previous),
    registry: {
      ...registry,
      currentVersion: version,
      releases: [
        {
          version,
          date,
          qualification: 'release candidate',
          tag: null,
          githubRelease: false,
          notes: notesPath,
          evidence: null,
        },
        ...registry.releases,
      ],
    },
    manifest: {
      ...manifest,
      documents: [
        ...manifest.documents,
        { path: notesPath, section: 'releases', status: 'snapshot' },
      ],
    },
  };
}

function run() {
  const root = process.cwd();
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const json = (file) => JSON.parse(read(file));
  const write = (file, content) => writeFileSync(join(root, file), content);
  const version = json('package.json').version;
  const registry = json('docs/releases.json');
  if (json('.release-please-manifest.json')['.'] !== version || !stable.test(version)) {
    throw new Error('Release Please manifest and stable workspace version disagree');
  }

  if (process.argv[2] === 'check-base') {
    const entry = registry.releases.find((release) => release.version === version);
    if (
      registry.currentVersion !== version ||
      entry?.tag !== `v${version}` ||
      !entry.npmRelease ||
      !/^[a-f0-9]{40}$/.test(entry.npmRelease.sourceCommit)
    ) {
      throw new Error(
        'Finish the existing release and record its verified tag and npm publication first',
      );
    }
    console.log(entry.npmRelease.sourceCommit);
    return;
  }
  if (process.argv[2] !== 'prepare') throw new Error('Use check-base or prepare');
  const result = prepareCandidate(
    version,
    read('docs/release/conventional-history.md'),
    read('CHANGELOG.md'),
    registry,
    json('docs/manifest.json'),
  );
  write('CHANGELOG.md', result.changelog);
  write('docs/releases.json', JSON.stringify(result.registry, null, 2) + '\n');
  write('docs/manifest.json', JSON.stringify(result.manifest, null, 2) + '\n');
  write(result.notesPath, result.notes);
  console.log('Prepared draft release record and notes for ' + version);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
