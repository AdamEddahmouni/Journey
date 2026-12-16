import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeStorageState } from './storage-state.js';

const directories: string[] = [];

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'journey-state-'));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const state = { cookies: [], origins: [] };

describe('storage state files', () => {
  it('writes valid JSON and leaves no temporary file behind', () => {
    const directory = tempDir();
    const path = join(directory, 'session.json');
    writeStorageState(path, state);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(state);
    expect(readdirSync(directory)).toEqual(['session.json']);
  });

  it('creates missing parent directories', () => {
    const path = join(tempDir(), 'nested', 'sessions', 'session.json');
    writeStorageState(path, state);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(state);
  });

  it('replaces an existing file without leaving the old content', () => {
    const directory = tempDir();
    const path = join(directory, 'session.json');
    writeFileSync(path, '{"old":true}');
    writeStorageState(path, state);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(state);
    expect(readdirSync(directory)).toEqual(['session.json']);
  });

  // Executed under WSL2 in this closeout; Windows has no POSIX mode.
  const posix = process.platform === 'win32' ? it.skip : it;
  posix('creates the file owner-only on POSIX', () => {
    const path = join(tempDir(), 'session.json');
    writeStorageState(path, state);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
