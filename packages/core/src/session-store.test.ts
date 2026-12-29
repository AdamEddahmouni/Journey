import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  listSessions,
  metadataPathFor,
  pruneExpiredSessions,
  readSessionMetadata,
  registerSessionMetadata,
  removeSession,
} from './session-store.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-session-store-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeSession(path: string): void {
  writeFileSync(
    path,
    JSON.stringify({
      cookies: [
        {
          name: 'sid',
          value: 'super-secret-cookie-value',
          domain: '.app.example.test',
          path: '/',
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        },
      ],
      origins: [
        {
          origin: 'https://app.example.test',
          localStorage: [{ name: 'token', value: 'super-secret-local-token' }],
        },
      ],
    }),
  );
}

describe('session metadata store', () => {
  it('registers non-secret metadata next to a session file', () => {
    const dir = tempDir();
    const session = join(dir, 'session.json');
    writeSession(session);
    const now = new Date('2026-12-28T12:00:00.000Z');
    const metadata = registerSessionMetadata(session, {
      origin: 'https://app.example.test/path?token=ignored',
      now,
      ttlDays: 7,
    });
    expect(metadata).toMatchObject({
      schemaVersion: 1,
      kind: 'journey.session.metadata',
      name: 'session.json',
      file: 'session.json',
      origin: 'https://app.example.test',
      createdAt: '2026-12-28T12:00:00.000Z',
      expiresAt: '2027-01-04T12:00:00.000Z',
      cookieCount: 1,
      localStorageOrigins: 1,
    });
    const metaText = readFileSync(metadataPathFor(session), 'utf8');
    expect(metaText).not.toContain('super-secret-cookie-value');
    expect(metaText).not.toContain('super-secret-local-token');
    expect(metaText).not.toContain('ignored');
    expect(readSessionMetadata(session)).toEqual(metadata);
  });

  it('lists sessions, reports expiry and prunes expired ones only when asked', () => {
    const dir = tempDir();
    const oldSession = join(dir, 'old.json');
    const freshSession = join(dir, 'fresh.json');
    writeSession(oldSession);
    writeSession(freshSession);
    registerSessionMetadata(oldSession, {
      origin: 'https://old.example.test',
      now: new Date('2026-01-01T00:00:00.000Z'),
      ttlDays: 1,
    });
    registerSessionMetadata(freshSession, {
      origin: 'https://fresh.example.test',
      now: new Date('2026-12-28T00:00:00.000Z'),
      ttlDays: 30,
    });

    const now = new Date('2026-12-29T00:00:00.000Z');
    const entries = listSessions(dir, now);
    expect(entries.map((entry) => entry.metadata.name)).toEqual(['fresh.json', 'old.json']);
    expect(entries.find((entry) => entry.metadata.name === 'old.json')?.expired).toBe(true);
    expect(entries.find((entry) => entry.metadata.name === 'fresh.json')?.expired).toBe(false);
    expect(entries.find((entry) => entry.metadata.name === 'fresh.json')?.expiresInDays).toBe(29);

    const preview = pruneExpiredSessions(dir, { now });
    expect(preview.expired).toEqual([oldSession]);
    expect(preview.removed).toEqual([]);
    expect(existsSync(oldSession)).toBe(true);

    const pruned = pruneExpiredSessions(dir, { now, remove: true });
    expect(pruned.removed).toContain(oldSession);
    expect(existsSync(oldSession)).toBe(false);
    expect(existsSync(metadataPathFor(oldSession))).toBe(false);
    expect(existsSync(freshSession)).toBe(true);
    expect(listSessions(dir, now).map((entry) => entry.metadata.name)).toEqual(['fresh.json']);
  });

  it('lists legacy session files without a sidecar and removes sidecars with the session', () => {
    const dir = tempDir();
    const legacy = join(dir, 'legacy.json');
    writeSession(legacy);
    const entries = listSessions(dir, new Date('2026-12-29T00:00:00.000Z'));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ exists: true, expired: false });
    expect(entries[0]?.metadata.origin).toBeNull();
    expect(JSON.stringify(entries)).not.toContain('super-secret');

    registerSessionMetadata(legacy, { origin: 'https://app.example.test' });
    const removed = removeSession(legacy);
    expect(removed).toHaveLength(2);
    expect(existsSync(legacy)).toBe(false);
    expect(existsSync(metadataPathFor(legacy))).toBe(false);
    expect(removeSession(legacy)).toEqual([]);
  });

  it('rejects corrupt sidecars without failing the list', () => {
    const dir = tempDir();
    const session = join(dir, 'session.json');
    writeSession(session);
    writeFileSync(metadataPathFor(session), '{not json');
    expect(readSessionMetadata(session)).toBeNull();
    expect(listSessions(dir)).toHaveLength(1);
  });
});
