#!/usr/bin/env node
/**
 * Version and changelog automation.
 *
 *   node scripts/release.mjs check           every version source agrees
 *   node scripts/release.mjs set <version>   bump the lockstep version, keep an Unreleased section
 *   node scripts/release.mjs cut             turn Unreleased into the current version, dated today
 *
 * `set` refuses a dirty tree unless --dry-run is passed. Nothing here tags,
 * pushes or publishes; that stays a maintainer decision.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  coreVersion,
  exists,
  manifests,
  productVersion,
  read,
  readmeVersion,
  root,
  setCoreVersion,
  setReadmeVersion,
  versionSources,
} from './lib/repo.mjs';

const [command, argument] = process.argv.slice(2);
const dryRun = process.argv.includes('--dry-run');
const CHANGELOG = 'CHANGELOG.md';
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

function dirty() {
  try {
    return (
      execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() !== ''
    );
  } catch {
    return false;
  }
}

function check() {
  const sources = versionSources();
  const mismatched = sources.filter((entry) => entry.version !== sources[0].version);
  if (sources[0].version === null || mismatched.length > 0) {
    fail(
      `versions disagree: ${sources.map((entry) => `${entry.source}=${entry.version ?? 'missing'}`).join(', ')}`,
    );
  }
  const changelog = read(CHANGELOG);
  if (!changelog.includes(`## [${productVersion()}]`) && !changelog.includes('## [Unreleased]')) {
    fail(`CHANGELOG.md has no [Unreleased] or [${productVersion()}] section`);
  }
  console.log(`release: versions agree at ${productVersion()}.`);
}

function set(version) {
  if (!version || !SEMVER.test(version))
    fail('usage: node scripts/release.mjs set <version> (for example 0.3.0)');
  if (dirty() && !dryRun)
    fail('the working tree is dirty - commit first so the bump is one reviewable change');

  for (const path of manifests()) {
    const manifest = JSON.parse(read(path));
    manifest.version = version;
    if (!dryRun) writeFileSync(join(root, path), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`${path}: ${version}`);
  }
  if (exists('.release-please-manifest.json')) {
    const manifest = JSON.parse(read('.release-please-manifest.json'));
    manifest['.'] = version;
    if (!dryRun) {
      writeFileSync(
        join(root, '.release-please-manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    }
    console.log(`.release-please-manifest.json: ${version}`);
  }
  if (!dryRun) setCoreVersion(version);
  console.log(`packages/core/src/index.ts: CORE_VERSION ${coreVersion()} -> ${version}`);
  if (!dryRun) setReadmeVersion(version);
  console.log(`README.md: version badge -> ${version}`);

  const changelog = read(CHANGELOG);
  if (!changelog.includes('## [Unreleased]')) {
    const first = changelog.search(/^## \[/m);
    const insert = '## [Unreleased]\n\n';
    const next =
      first < 0
        ? `${changelog.trimEnd()}\n\n${insert}`
        : changelog.slice(0, first) + insert + changelog.slice(first);
    if (!dryRun) writeFileSync(join(root, CHANGELOG), next);
    console.log(`${CHANGELOG}: added the [Unreleased] section`);
  }
  console.log(
    dryRun
      ? 'release: dry run, nothing written.'
      : `release: set to ${version}. Run "pnpm verify".`,
  );
}

function cut() {
  const version = productVersion();
  const changelog = read(CHANGELOG);
  // The section only has to exist, not be the first bytes: the changelog opens
  // with its title and a short intro.
  if (!changelog.includes('## [Unreleased]')) fail('CHANGELOG.md has no "## [Unreleased]" section');
  if (changelog.includes(`## [${version}]`))
    fail(`CHANGELOG.md already has a [${version}] section`);

  const body = changelog
    .slice(changelog.indexOf('## [Unreleased]') + '## [Unreleased]'.length)
    .split(/^## \[/m)[0];
  const meaningful = body
    .split(/\r?\n/)
    .some((line) => line.trim() !== '' && !line.startsWith('### '));
  if (!meaningful) fail('[Unreleased] is empty - nothing to cut');

  const date = new Date().toISOString().slice(0, 10);
  const next = changelog.replace('## [Unreleased]', `## [Unreleased]\n\n## [${version}] - ${date}`);
  if (!dryRun) writeFileSync(join(root, CHANGELOG), next);
  console.log(`${CHANGELOG}: [Unreleased] -> [${version}] - ${date}${dryRun ? ' (dry run)' : ''}`);
  if (readmeVersion() !== version)
    console.log('note: the README badge disagrees - run "pnpm release:set <version>" first');
}

if (command === 'check') check();
else if (command === 'set') set(argument);
else if (command === 'cut') cut();
else fail('usage: node scripts/release.mjs <check|set <version>|cut> [--dry-run]');
