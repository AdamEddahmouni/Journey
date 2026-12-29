#!/usr/bin/env node
/**
 * Validate an approved release tag and manual publish path without doing any
 * release action. It creates no tag, pushes nothing and publishes nothing.
 *
 *   node scripts/validate-release.mjs [--tag vX.Y.Z] [--commit <sha>]
 *                                     [--main-ref <ref>] [--publish] [--json]
 *
 * Checks version lockstep, the dated changelog and release-registry entries,
 * the annotated tag and its ancestry on main, and the publish workflow policy
 * (protected npm environment, explicit confirm=publish input, tag gate and
 * scoped OIDC permission). Exit code 0 means every check passed; 1 lists the
 * release blockers; 2 is a usage error.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { productVersion, read, root as repoRoot, versionSources } from './lib/repo.mjs';

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const COMMIT = /^[a-f0-9]{40}$/i;

/** Jobs in a workflow file, keyed by their two-space-indented job id. */
export function jobBlocks(text) {
  const lines = text.split(/\r?\n/);
  const blocks = new Map();
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsStart < 0) return blocks;
  let current = null;
  for (let index = jobsStart + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\S/.test(line)) break;
    const job = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (job) {
      current = job[1];
      blocks.set(current, []);
    }
    if (current) blocks.get(current).push(line);
  }
  return new Map([...blocks].map(([name, list]) => [name, list.join('\n')]));
}

/** Every external action reference must be pinned to a full commit SHA. */
export function unpinnedActionProblems(text, label = 'workflow') {
  const problems = [];
  for (const match of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
    const reference = match[1];
    if (reference.startsWith('./')) continue;
    if (reference.startsWith('docker://')) {
      problems.push(`${label}: docker action ${reference} is not allowed`);
      continue;
    }
    if (!/@[0-9a-f]{40}$/.test(reference)) {
      problems.push(`${label}: action ${reference} is not pinned to a 40-character commit SHA`);
    }
  }
  return problems;
}

function permissionLines(block) {
  const found = [];
  const lines = block.split(/\r?\n/);
  let inPermissions = false;
  for (const line of lines) {
    if (/^\s+permissions:\s*(\{\})?\s*$/.test(line)) {
      inPermissions = true;
      continue;
    }
    if (!inPermissions) continue;
    if (/^\S/.test(line) || /^ {2}\S/.test(line) || !/^\s{6,}\S/.test(line)) {
      inPermissions = false;
      continue;
    }
    const entry = /^\s+([a-z-]+):\s*(read|write|none)\s*$/.exec(line);
    if (entry) found.push({ scope: entry[1], level: entry[2] });
  }
  return found;
}

/**
 * Policy for publish-npm.yml: publishing is gated by the protected npm
 * environment and an explicit maintainer `confirm=publish` input on a version
 * tag, with OIDC scoped to the publish job and no stored npm token.
 */
export function publishWorkflowPolicyProblems(text) {
  const problems = [];
  const jobs = jobBlocks(text);
  const publish = jobs.get('publish');
  if (!publish) return ['publish-npm.yml: publish job is missing'];
  if (!/^\s+environment:\s*npm\s*$/m.test(publish)) {
    problems.push('publish job must use the protected npm environment');
  }
  const condition = /^\s+if:\s*(.+)$/m.exec(publish)?.[1] ?? '';
  if (!/inputs\.confirm\s*==\s*'publish'/.test(condition)) {
    problems.push("publish job must require inputs.confirm == 'publish'");
  }
  if (!/github\.ref_type\s*==\s*'tag'/.test(condition)) {
    problems.push('publish job must require github.ref_type == tag');
  }
  const permissions = permissionLines(publish);
  if (!permissions.some((entry) => entry.scope === 'id-token' && entry.level === 'write')) {
    problems.push('publish job must request id-token: write for npm trusted publishing');
  }
  if (!permissions.some((entry) => entry.scope === 'contents' && entry.level === 'read')) {
    problems.push('publish job must limit contents permission to read');
  }
  for (const entry of permissions) {
    if (entry.level === 'write' && entry.scope !== 'id-token') {
      problems.push(`publish job grants ${entry.scope}: write; only id-token: write is allowed`);
    }
  }
  if (/secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN/.test(text)) {
    problems.push('publish workflow must not use stored npm tokens or secrets');
  }
  if (!/^\s+confirm:/m.test(text)) {
    problems.push('publish workflow must declare the confirm input');
  }
  if (!/npm-candidate\.mjs verify/.test(publish)) {
    problems.push('publish job must verify the recorded candidate digest before publishing');
  }
  for (const [name, block] of jobs) {
    if (name === 'publish') continue;
    if (/id-token:\s*write/.test(block)) {
      problems.push(`job ${name} must not request id-token: write`);
    }
    if (/^\s+environment:\s*npm\s*$/m.test(block)) {
      problems.push(`job ${name} must not use the npm environment`);
    }
  }
  for (const problem of unpinnedActionProblems(text, 'publish-npm.yml')) problems.push(problem);
  return problems;
}

function git(root, args) {
  try {
    return {
      ok: true,
      stdout: execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    };
  } catch (error) {
    return { ok: false, stdout: '', stderr: `${error.stderr ?? ''}${error.message ?? error}` };
  }
}

function resolveMainRef(root, requested) {
  const candidates = requested ? [requested] : ['origin/main', 'main'];
  for (const ref of candidates) {
    const result = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (result.ok && result.stdout) return { ref, commit: result.stdout };
  }
  return null;
}

function tagInfo(root, tag) {
  const type = git(root, ['cat-file', '-t', `refs/tags/${tag}`]);
  if (!type.ok) return { exists: false, annotated: false, commit: null };
  const peeled = git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  return {
    exists: true,
    annotated: type.stdout === 'tag',
    commit: peeled.ok ? peeled.stdout : null,
  };
}

/**
 * Validate one candidate release in `options.root` (defaults to the current
 * checkout). Returns `{ ok, version, tag, checks, problems }` without side
 * effects. Set `publish: true` to add the tag, ancestry and clean-tree checks
 * the manual publish dispatch requires.
 */
export function validateRelease(options = {}) {
  const root = options.root ?? repoRoot;
  const checks = [];
  const problems = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail });
    if (!ok) problems.push(`${name}: ${detail}`);
  };

  const version = productVersion(root);
  check('package version', SEMVER.test(version ?? ''), version ?? 'missing');
  const expectedTag = `v${version}`;
  const tag = options.tag ?? expectedTag;
  check(
    'tag name matches version',
    tag === expectedTag,
    tag === expectedTag ? tag : `${tag} does not match ${expectedTag}`,
  );

  let sources = [];
  try {
    sources = versionSources(root);
  } catch (error) {
    check('version sources', false, error.message);
  }
  if (sources.length > 0) {
    const mismatched = sources.filter((entry) => entry.version !== version);
    check(
      'version sources agree',
      mismatched.length === 0,
      mismatched.length === 0
        ? `${sources.length} sources at ${version}`
        : mismatched.map((entry) => `${entry.source}=${entry.version}`).join(', '),
    );
  }

  const changelogPath = join(root, 'CHANGELOG.md');
  const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';
  const escapedVersion = (version ?? '').replaceAll('.', '\\.');
  const heading = new RegExp(`^## \\[${escapedVersion}\\] - (\\d{4}-\\d{2}-\\d{2})$`, 'm').exec(
    changelog,
  );
  const date = heading?.[1] ?? null;
  check(
    'changelog dated section',
    date !== null,
    date ? `[${version}] - ${date}` : `missing "## [${version}] - YYYY-MM-DD"`,
  );

  let registry = null;
  try {
    registry = JSON.parse(read('docs/releases.json', root));
  } catch (error) {
    check('release registry', false, error.message);
  }
  if (registry) {
    check(
      'release registry currentVersion',
      registry.currentVersion === version,
      `registry ${registry.currentVersion ?? 'missing'}, package ${version}`,
    );
    const entry = Array.isArray(registry.releases)
      ? registry.releases.find((release) => release.version === version)
      : null;
    check(
      'release registry entry',
      Boolean(entry),
      entry ? `found ${version}` : `no entry for ${version}`,
    );
    if (entry) {
      check(
        'release registry date matches changelog',
        date !== null && entry.date === date,
        `registry ${entry.date ?? 'missing'}, changelog ${date ?? 'missing'}`,
      );
      const notes = entry.notes;
      check(
        'release notes exist',
        typeof notes === 'string' &&
          notes.startsWith('docs/release/') &&
          existsSync(join(root, notes)),
        notes ?? 'missing',
      );
      if (entry.evidence !== null && entry.evidence !== undefined) {
        check(
          'release evidence exists',
          typeof entry.evidence === 'string' && existsSync(join(root, entry.evidence)),
          entry.evidence,
        );
      }
      if (options.publish) {
        check(
          'release registry tag state',
          entry.tag === null || entry.tag === expectedTag,
          entry.tag === null
            ? 'null until the post-release record is committed'
            : String(entry.tag),
        );
      }
    }
  }

  const workflowPath = join(root, '.github/workflows/publish-npm.yml');
  const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : '';
  const policy = workflow
    ? publishWorkflowPolicyProblems(workflow)
    : ['.github/workflows/publish-npm.yml is missing'];
  check(
    'publish workflow policy',
    policy.length === 0,
    policy.length === 0
      ? 'protected environment, confirm gate, tag gate and OIDC scope'
      : policy.join('; '),
  );

  const info = tagInfo(root, tag);
  check(
    'annotated tag exists',
    info.exists && info.annotated,
    !info.exists
      ? `tag ${tag} not found`
      : info.annotated
        ? `${tag} -> ${info.commit}`
        : `tag ${tag} is lightweight; create an annotated tag`,
  );
  if (info.exists && info.annotated && info.commit) {
    if (options.publish || options.commit) {
      const expectedCommit = (
        options.commit ?? git(root, ['rev-parse', 'HEAD']).stdout
      ).toLowerCase();
      check(
        'tag points at release commit',
        expectedCommit !== '' && info.commit.toLowerCase() === expectedCommit,
        `tag ${info.commit}, expected ${expectedCommit || 'missing'}`,
      );
    }
    if (options.publish) {
      const main = resolveMainRef(root, options.mainRef);
      check(
        'main ref resolvable',
        main !== null,
        main
          ? `${main.ref} -> ${main.commit}`
          : 'no origin/main or main ref (fetch it or pass --main-ref)',
      );
      if (main) {
        const ancestor = git(root, ['merge-base', '--is-ancestor', info.commit, main.commit]);
        check(
          'tag commit is on main history',
          ancestor.ok,
          ancestor.ok
            ? `${info.commit} is an ancestor of ${main.ref}`
            : `${info.commit} is not an ancestor of ${main.ref}`,
        );
      }
      const status = git(root, ['status', '--porcelain']);
      check(
        'working tree is clean',
        status.ok && status.stdout === '',
        status.ok && status.stdout === ''
          ? 'clean'
          : status.stdout || status.stderr || 'git status failed',
      );
    }
  }

  return {
    ok: problems.length === 0,
    version,
    tag,
    publish: Boolean(options.publish),
    checks,
    problems,
  };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--publish') {
      options.publish = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--tag' || arg === '--commit' || arg === '--main-ref') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      if (arg === '--tag' && !TAG.test(value)) {
        throw new Error(`--tag must look like vX.Y.Z (got ${value})`);
      }
      if (arg === '--commit' && !COMMIT.test(value)) {
        throw new Error('--commit must be a 40-character commit id');
      }
      options[arg === '--main-ref' ? 'mainRef' : arg.slice(2)] = value;
      index += 1;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`validate-release: ${error.message}`);
    return 2;
  }
  if (options.help) {
    console.log(
      'usage: node scripts/validate-release.mjs [--tag vX.Y.Z] [--commit <sha>] [--main-ref <ref>] [--publish] [--json]',
    );
    return 0;
  }
  const report = validateRelease(options);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const check of report.checks) {
      console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}: ${check.detail}`);
    }
    const passed = report.checks.filter((check) => check.ok).length;
    console.log(
      report.ok
        ? `release validation: ${passed}/${report.checks.length} checks passed for ${report.tag}`
        : `release validation: ${report.problems.length} blocker(s) for ${report.tag}; nothing was tagged or published`,
    );
  }
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
