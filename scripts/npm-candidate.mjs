#!/usr/bin/env node
/**
 * Record and verify the single npm candidate tarball that moves through the
 * release pipeline. The digest and source revision travel with the artifact,
 * so every downstream job tests or publishes the exact bytes built once.
 *
 *   node scripts/npm-candidate.mjs record <tarball> <out.json> [--version <v>] [--commit <sha>]
 *   node scripts/npm-candidate.mjs verify <tarball> <record.json> [--version <v>] [--commit <sha>]
 *
 * Defaults read the version from package.json and the commit from `git rev-parse HEAD`.
 * Nothing here publishes or uploads anything.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const COMMIT = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export function candidateRecord(tarballPath, options = {}) {
  const bytes = readFileSync(tarballPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const version = options.version ?? JSON.parse(readFileSync('package.json', 'utf8')).version;
  const sourceCommit =
    options.commit ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!SEMVER.test(version ?? '')) throw new Error(`invalid version: ${version}`);
  if (!COMMIT.test(sourceCommit ?? '')) {
    throw new Error(`invalid source commit (expected 40 lowercase hex chars): ${sourceCommit}`);
  }
  return {
    schemaVersion: 1,
    file: basename(tarballPath),
    bytes: statSync(tarballPath).size,
    sha256,
    version,
    sourceCommit,
  };
}

export function candidateProblems(tarballPath, record, options = {}) {
  const problems = [];
  if (!record || typeof record !== 'object') return ['candidate record is not an object'];
  if (record.schemaVersion !== 1)
    problems.push(`unsupported schemaVersion ${record.schemaVersion}`);
  if (record.file !== basename(tarballPath)) {
    problems.push(`record names ${String(record.file)}, artifact is ${basename(tarballPath)}`);
  }
  if (!SHA256.test(record.sha256 ?? ''))
    problems.push('record sha256 is not 64 lowercase hex chars');
  if (!Number.isInteger(record.bytes) || record.bytes <= 0)
    problems.push('record bytes is invalid');
  if (!SEMVER.test(record.version ?? '')) problems.push('record version is invalid');
  if (!COMMIT.test(record.sourceCommit ?? '')) problems.push('record sourceCommit is invalid');
  let bytes;
  try {
    bytes = readFileSync(tarballPath);
  } catch (error) {
    return [...problems, `cannot read artifact: ${error.message}`];
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== record.sha256) {
    problems.push(`sha256 mismatch: artifact ${sha256}, record ${record.sha256}`);
  }
  if (bytes.length !== record.bytes) {
    problems.push(`size mismatch: artifact ${bytes.length} bytes, record ${record.bytes}`);
  }
  if (options.version !== undefined && record.version !== options.version) {
    problems.push(`version mismatch: record ${record.version}, expected ${options.version}`);
  }
  if (
    options.commit !== undefined &&
    record.sourceCommit.toLowerCase() !== options.commit.toLowerCase()
  ) {
    problems.push(
      `source commit mismatch: record ${record.sourceCommit}, expected ${options.commit}`,
    );
  }
  return problems;
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--version' || arg === '--commit') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      options[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    positional.push(arg);
  }
  return { positional, options };
}

export function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(`npm-candidate: ${error.message}`);
    return 2;
  }
  const [command, tarball, recordPath] = parsed.positional;
  if (!['record', 'verify'].includes(command) || !tarball || !recordPath) {
    console.error(
      'usage: node scripts/npm-candidate.mjs <record|verify> <tarball> <record.json> [--version <v>] [--commit <sha>]',
    );
    return 2;
  }
  try {
    if (command === 'record') {
      const record = candidateRecord(tarball, parsed.options);
      writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
      console.log(
        `npm-candidate: recorded ${record.file} sha256=${record.sha256} version=${record.version} commit=${record.sourceCommit}`,
      );
      return 0;
    }
    const record = JSON.parse(readFileSync(recordPath, 'utf8'));
    const problems = candidateProblems(tarball, record, parsed.options);
    if (problems.length === 0) {
      console.log(
        `npm-candidate: verified ${basename(tarball)} sha256=${record.sha256} version=${record.version} commit=${record.sourceCommit}`,
      );
      return 0;
    }
    console.error(`npm-candidate: ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    return 1;
  } catch (error) {
    console.error(`npm-candidate: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
