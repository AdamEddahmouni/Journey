/** Adapt genuine Release Please output to Journey's curated release registry. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const stable = /^\d+\.\d+\.\d+$/;

export const RELEASE_PLEASE_BRANCH_PATTERN =
  /^release-please--branches--main(--components--[a-z0-9._-]+)?$/;

export const ADAPT_COMMIT_SUBJECT = /^docs\(release\): prepare Journey /;

export function adaptCommitMessage(version) {
  return `docs(release): prepare Journey ${version} candidate`;
}

export const ALLOWED_GENERATED_FILES = new Set([
  '.release-please-manifest.json',
  'package.json',
  'apps/cli/package.json',
  'apps/desktop/package.json',
  'apps/studio/package.json',
  'packages/core/package.json',
  'packages/protocol/package.json',
  'packages/sdk/package.json',
  'packages/core/src/index.ts',
  'docs/release/conventional-history.md',
]);

const PENDING_LABEL = 'autorelease: pending';
const TAGGED_LABEL = 'autorelease: tagged';

export function isReleasePleaseBranch(branch) {
  return RELEASE_PLEASE_BRANCH_PATTERN.test(branch);
}

export function isAdaptCommitSubject(subject, version) {
  if (version) {
    return subject === adaptCommitMessage(version);
  }
  return ADAPT_COMMIT_SUBJECT.test(subject);
}

const OPEN_PR_SEARCH_LIMIT = 100;

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function repository() {
  const fromEnv = process.env.GITHUB_REPOSITORY;
  if (fromEnv) return fromEnv;
  const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
    encoding: 'utf8',
  }).trim();
  const match = /github\.com[:/]([^/]+)\/([^/.]+)/.exec(url);
  if (!match) throw new Error('Unable to determine GitHub repository for gh');
  return `${match[1]}/${match[2]}`;
}

function listMergedPendingReleasePleasePrs() {
  const repo = repository();
  const raw = gh([
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'merged',
    '--label',
    PENDING_LABEL,
    '--limit',
    '100',
    '--json',
    'number,headRefName',
  ]);
  return JSON.parse(raw).filter((pr) => isReleasePleaseBranch(pr.headRefName));
}

function listOpenReleasePleasePrs() {
  const repo = repository();
  const raw = gh([
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--base',
    'main',
    '--limit',
    String(OPEN_PR_SEARCH_LIMIT),
    '--json',
    'number,headRefName,isCrossRepository',
  ]);
  const candidates = JSON.parse(raw).filter(
    (pr) => !pr.isCrossRepository && isReleasePleaseBranch(pr.headRefName),
  );
  if (candidates.length >= OPEN_PR_SEARCH_LIMIT) {
    throw new Error(
      `Found ${OPEN_PR_SEARCH_LIMIT} or more open pull requests on main; narrow the search or paginate before adapting Release Please PRs.`,
    );
  }
  return candidates;
}

function readPackageVersionAtRef(ref) {
  const repo = repository();
  const encoded = encodeURIComponent(ref);
  const content = gh([
    'api',
    `repos/${repo}/contents/package.json?ref=${encoded}`,
    '--jq',
    '.content',
  ]);
  const json = JSON.parse(Buffer.from(content.replace(/\s/g, ''), 'base64').toString('utf8'));
  if (!stable.test(json.version)) {
    throw new Error(`Release Please branch ${ref} has non-stable version ${json.version}`);
  }
  return json.version;
}

function prHasAdaptCommit(prNumber, version) {
  const repo = repository();
  const raw = gh(['api', `repos/${repo}/pulls/${prNumber}/commits?per_page=100`]);
  const commits = JSON.parse(raw);
  const expected = adaptCommitMessage(version);
  return commits.some((entry) => String(entry.commit?.message ?? '').split('\n')[0] === expected);
}

function ensureAutoreleaseTaggedLabel() {
  const repo = repository();
  try {
    gh([
      'api',
      '-X',
      'POST',
      `repos/${repo}/labels`,
      '-f',
      `name=${TAGGED_LABEL}`,
      '-f',
      'color=0E8A16',
      '-f',
      'description=Release Please PR merged without GitHub release (skip-github-release)',
    ]);
    console.log(`Created label ${TAGGED_LABEL}`);
  } catch (error) {
    const message = `${error.stderr ?? ''}${error.stdout ?? ''}${error.message ?? error}`;
    if (!/already_exists|label already exists|422/.test(message)) {
      throw error;
    }
  }
}

function viewReleasePleasePr(number) {
  const repo = repository();
  const pr = JSON.parse(
    gh([
      'pr',
      'view',
      String(number),
      '--repo',
      repo,
      '--json',
      'number,headRefName,isCrossRepository',
    ]),
  );
  if (pr.isCrossRepository) {
    throw new Error(`Refusing cross-repository Release Please pull request #${number}`);
  }
  if (!isReleasePleaseBranch(pr.headRefName)) {
    throw new Error(`Refusing non–Release Please pull request #${number} (${pr.headRefName})`);
  }
  return pr;
}

export function reconcileMergedReleasePleaseLabels() {
  const repo = repository();
  ensureAutoreleaseTaggedLabel();
  const merged = listMergedPendingReleasePleasePrs();
  for (const pr of merged) {
    gh([
      'pr',
      'edit',
      String(pr.number),
      '--repo',
      repo,
      '--remove-label',
      PENDING_LABEL,
      '--add-label',
      TAGGED_LABEL,
    ]);
    console.log(
      `Relabeled merged release PR #${pr.number} (${pr.headRefName}) from ${PENDING_LABEL} to ${TAGGED_LABEL}`,
    );
  }
  if (merged.length === 0) {
    console.log('No merged release Please PRs with stale pending autorelease label.');
  }
}

export function resolveAdaptTarget(releasePrJson) {
  let number = releasePrJson?.number;
  const open = listOpenReleasePleasePrs();
  if (number == null) {
    if (open.length > 1) {
      throw new Error(
        `Multiple open Release Please pull requests need adaptation: ${open.map((pr) => `#${pr.number}`).join(', ')}`,
      );
    }
    if (open.length === 1) number = open[0].number;
  }
  if (number == null) {
    return { adapt: false, prNumber: null, alreadyAdapted: false };
  }
  const pr = viewReleasePleasePr(number);
  const version = readPackageVersionAtRef(pr.headRefName);
  if (prHasAdaptCommit(number, version)) {
    return { adapt: false, prNumber: number, alreadyAdapted: true };
  }
  return { adapt: true, prNumber: number, alreadyAdapted: false };
}

export function assertOpenReleasePleasePrsAdapted() {
  const open = listOpenReleasePleasePrs();
  const unadapted = open.filter((pr) => {
    const version = readPackageVersionAtRef(pr.headRefName);
    return !prHasAdaptCommit(pr.number, version);
  });
  if (unadapted.length === 0) return;
  const detail = unadapted.map((pr) => `#${pr.number} (${pr.headRefName})`).join(', ');
  throw new Error(
    `Open Release Please pull request(s) are still unadapted: ${detail}. Re-run the Release Please workflow after fixing the adapt step.`,
  );
}

export function assertNoBlockedMergedPending() {
  const merged = listMergedPendingReleasePleasePrs();
  if (merged.length === 0) return;
  const detail = merged.map((pr) => `#${pr.number} (${pr.headRefName})`).join(', ');
  throw new Error(
    `Merged release Please PR(s) still labeled ${PENDING_LABEL}: ${detail}. Run reconcile-labels or relabel manually.`,
  );
}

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
  const command = process.argv[2];
  if (command === 'reconcile-labels') {
    reconcileMergedReleasePleaseLabels();
    return;
  }
  if (command === 'resolve-adapt') {
    const releasePrJson = process.env.RELEASE_PR ? JSON.parse(process.env.RELEASE_PR) : null;
    const target = resolveAdaptTarget(releasePrJson);
    console.log(`adapt=${target.adapt}`);
    console.log(`pr_number=${target.prNumber ?? ''}`);
    console.log(`already_adapted=${target.alreadyAdapted}`);
    return;
  }
  if (command === 'assert-open-adapted') {
    assertOpenReleasePleasePrsAdapted();
    return;
  }
  if (command === 'assert-no-blocked') {
    assertNoBlockedMergedPending();
    return;
  }
  if (command !== 'prepare')
    throw new Error('Use check-base, prepare, reconcile-labels, or resolve-adapt');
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
