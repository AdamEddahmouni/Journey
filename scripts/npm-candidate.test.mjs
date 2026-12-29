import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { candidateProblems, candidateRecord } from './npm-candidate.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'npm-candidate.mjs');
const COMMIT = 'a'.repeat(40);

const dirs = [];

function tempFile(name, content) {
  const dir = mkdtempSync(join(tmpdir(), 'journey-candidate-'));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('npm candidate digest and source record (A2)', () => {
  it('records the tarball digest, size, version and source commit', () => {
    const tarball = tempFile('journey-demo.tgz', 'candidate-bytes');
    const record = candidateRecord(tarball, { version: '0.4.0', commit: COMMIT });
    const sha256 = createHash('sha256').update('candidate-bytes').digest('hex');
    expect(record).toEqual({
      schemaVersion: 1,
      file: 'journey-demo.tgz',
      bytes: 15,
      sha256,
      version: '0.4.0',
      sourceCommit: COMMIT,
    });
    expect(candidateProblems(tarball, record, { version: '0.4.0', commit: COMMIT })).toEqual([]);
  });

  it('rejects changed bytes, changed size and mismatched expectations', () => {
    const tarball = tempFile('journey-demo.tgz', 'candidate-bytes');
    const record = candidateRecord(tarball, { version: '0.4.0', commit: COMMIT });
    writeFileSync(tarball, 'different-bytes-longer');
    const problems = candidateProblems(tarball, record, {
      version: '0.4.1',
      commit: 'b'.repeat(40),
    });
    expect(problems.some((problem) => problem.startsWith('sha256 mismatch:'))).toBe(true);
    expect(problems.some((problem) => problem.startsWith('size mismatch:'))).toBe(true);
    expect(problems.some((problem) => problem.startsWith('version mismatch:'))).toBe(true);
    expect(problems.some((problem) => problem.startsWith('source commit mismatch:'))).toBe(true);
  });

  it('rejects malformed or substituted records', () => {
    const tarball = tempFile('journey-demo.tgz', 'candidate-bytes');
    const record = candidateRecord(tarball, { version: '0.4.0', commit: COMMIT });
    expect(candidateProblems(tarball, { ...record, file: 'other.tgz' })).toContain(
      'record names other.tgz, artifact is journey-demo.tgz',
    );
    expect(candidateProblems(tarball, { ...record, schemaVersion: 2 })).toContain(
      'unsupported schemaVersion 2',
    );
    expect(candidateProblems(tarball, { ...record, sourceCommit: 'nope' })).toContain(
      'record sourceCommit is invalid',
    );
    expect(candidateProblems(tempFile('missing.tgz', 'x'), null)).toEqual([
      'candidate record is not an object',
    ]);
  });

  it('CLI records then verifies, and fails on a tampered artifact', () => {
    const tarball = tempFile('journey-demo.tgz', 'candidate-bytes');
    const recordPath = join(dirname(tarball), 'candidate.json');
    const record = spawnSync(
      process.execPath,
      [script, 'record', tarball, recordPath, '--version', '0.4.0', '--commit', COMMIT],
      { encoding: 'utf8' },
    );
    expect(record.status).toBe(0);
    expect(record.stdout).toContain('npm-candidate: recorded journey-demo.tgz');
    expect(JSON.parse(readFileSync(recordPath, 'utf8')).sha256).toHaveLength(64);

    const verify = spawnSync(
      process.execPath,
      [script, 'verify', tarball, recordPath, '--version', '0.4.0', '--commit', COMMIT],
      { encoding: 'utf8' },
    );
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain('npm-candidate: verified journey-demo.tgz');

    writeFileSync(tarball, 'tampered-bytes');
    const tampered = spawnSync(process.execPath, [script, 'verify', tarball, recordPath], {
      encoding: 'utf8',
    });
    expect(tampered.status).toBe(1);
    expect(tampered.stderr).toContain('sha256 mismatch');

    const usage = spawnSync(process.execPath, [script, 'publish', tarball], { encoding: 'utf8' });
    expect(usage.status).toBe(2);
  });
});
