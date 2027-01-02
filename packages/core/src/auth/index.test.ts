import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveAuthorizedSession } from '../session.js';
import {
  inspectSessionState,
  MAX_SESSION_COOKIES,
  MAX_SESSION_ORIGINS,
  MAX_EXPIRY_WARNING_HOURS,
  SessionInspectionError,
} from './index.js';

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const NOW_SECONDS = NOW / 1_000;
const COOKIE_NAME = 'auth_cookie_name_xyz';
const COOKIE_VALUE = 'secret-cookie-value-123';
const LOCAL_KEY = 'local_secret_key_xyz';
const LOCAL_VALUE = 'secret-local-value-456';

const directories: string[] = [];
const servers: Server[] = [];

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'journey-auth-'));
  directories.push(directory);
  return directory;
}

function writeState(name: string, state: unknown): string {
  const path = join(tempDir(), name);
  writeFileSync(path, JSON.stringify(state));
  return path;
}

function cookie(domain: string, expires: number): Record<string, unknown> {
  return {
    name: COOKIE_NAME,
    value: COOKIE_VALUE,
    domain,
    path: '/',
    expires,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  };
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('inspectSessionState', () => {
  it('reports counts, domains, origins and earliest expiry without secrets', () => {
    const path = writeState('session.json', {
      cookies: [
        cookie('.example.com', NOW_SECONDS - 60),
        cookie('.example.com', NOW_SECONDS + 3_600),
        cookie('app.example.com', NOW_SECONDS + 48 * 3_600),
        cookie('app.example.com', -1),
        cookie('other.test', NOW_SECONDS + 100 * 3_600),
      ],
      origins: [
        {
          origin: 'https://app.example.com',
          localStorage: [{ name: LOCAL_KEY, value: LOCAL_VALUE }],
        },
        { origin: 'https://other.test', localStorage: [] },
      ],
    });
    const report = inspectSessionState(path, { now: NOW });
    expect(report.path).toBe(path);
    expect(report.inspectedAt).toBe(new Date(NOW).toISOString());
    expect(report.withinHours).toBe(24);
    expect(report.domain).toBeNull();
    expect(report.status).toBe('expired');
    expect(report.cookies).toEqual({
      total: 5,
      expired: 1,
      expiringSoon: 1,
      session: 1,
      earliestExpiry: new Date((NOW_SECONDS - 60) * 1_000).toISOString(),
    });
    expect(report.domains.map((domain) => domain.domain)).toEqual([
      '.example.com',
      'app.example.com',
      'other.test',
    ]);
    const example = report.domains.find((domain) => domain.domain === '.example.com');
    expect(example).toEqual({
      domain: '.example.com',
      cookies: 2,
      expired: 1,
      expiringSoon: 1,
      session: 0,
      earliestExpiry: new Date((NOW_SECONDS - 60) * 1_000).toISOString(),
    });
    const app = report.domains.find((domain) => domain.domain === 'app.example.com');
    expect(app?.session).toBe(1);
    expect(app?.earliestExpiry).toBe(new Date((NOW_SECONDS + 48 * 3_600) * 1_000).toISOString());
    expect(report.origins).toEqual({
      total: 2,
      localStorageEntries: 1,
      entries: [
        { origin: 'https://app.example.com', localStorageEntries: 1 },
        { origin: 'https://other.test', localStorageEntries: 0 },
      ],
    });
    expect(report.secretsIncluded).toBe(false);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(COOKIE_NAME);
    expect(serialized).not.toContain(COOKIE_VALUE);
    expect(serialized).not.toContain(LOCAL_KEY);
    expect(serialized).not.toContain(LOCAL_VALUE);
  });

  it('uses the expiry warning window and treats -1 as a session cookie', () => {
    const path = writeState('two-hours.json', {
      cookies: [cookie('app.example.com', NOW_SECONDS + 2 * 3_600)],
      origins: [],
    });
    const narrow = inspectSessionState(path, { now: NOW, withinHours: 1 });
    expect(narrow.cookies.expiringSoon).toBe(0);
    expect(narrow.status).toBe('fresh');
    const wide = inspectSessionState(path, { now: new Date(NOW), withinHours: 2 });
    expect(wide.cookies.expiringSoon).toBe(1);
    expect(wide.status).toBe('expiring-soon');

    const sessionOnly = inspectSessionState(
      writeState('session-only.json', {
        cookies: [cookie('app.example.com', -1)],
        origins: [],
      }),
      { now: NOW },
    );
    expect(sessionOnly.status).toBe('fresh');
    expect(sessionOnly.cookies).toEqual({
      total: 1,
      expired: 0,
      expiringSoon: 0,
      session: 1,
      earliestExpiry: null,
    });
  });

  it('treats exact expiry as expired and future timestamps outside the window as fresh', () => {
    const expiredAtNow = writeState('exact.json', {
      cookies: [cookie('example.com', NOW_SECONDS)],
      origins: [],
    });
    const expired = inspectSessionState(expiredAtNow, { now: NOW, withinHours: 0 });
    expect(expired.cookies.expired).toBe(1);
    expect(expired.cookies.expiringSoon).toBe(0);
    expect(expired.cookies.earliestExpiry).toBe(new Date(NOW).toISOString());
    const fresh = inspectSessionState(
      writeState('far.json', {
        cookies: [cookie('example.com', NOW_SECONDS + 3_600)],
        origins: [],
      }),
      { now: NOW, withinHours: 0 },
    );
    expect(fresh.status).toBe('fresh');
    expect(fresh.cookies.expiringSoon).toBe(0);
  });

  it('filters cookies and origins by host or parent domain', () => {
    const path = writeState('scoped.json', {
      cookies: [
        cookie('.example.com', NOW_SECONDS - 10),
        cookie('app.example.com', NOW_SECONDS + 3_600),
        cookie('other.test', NOW_SECONDS + 3_600),
      ],
      origins: [
        { origin: 'https://example.com', localStorage: [] },
        { origin: 'https://app.example.com', localStorage: [{ name: 'k', value: 'v' }] },
        { origin: 'https://other.test', localStorage: [] },
      ],
    });
    const app = inspectSessionState(path, { now: NOW, domain: 'APP.Example.com' });
    expect(app.domain).toBe('app.example.com');
    // Both the parent-domain cookie and the exact host cookie apply to the host.
    expect(app.cookies.total).toBe(2);
    expect(app.domains.map((domain) => domain.domain)).toEqual(['.example.com', 'app.example.com']);
    expect(app.origins.entries).toEqual([
      { origin: 'https://app.example.com', localStorageEntries: 1 },
    ]);

    const parent = inspectSessionState(path, { now: NOW, domain: '.example.com' });
    expect(parent.domain).toBe('example.com');
    // A cookie scoped only to app.example.com is not sent to example.com.
    expect(parent.cookies.total).toBe(1);
    expect(parent.origins.entries.map((entry) => entry.origin)).toEqual([
      'https://app.example.com',
      'https://example.com',
    ]);

    const none = inspectSessionState(path, { now: NOW, domain: 'missing.test' });
    expect(none.cookies.total).toBe(0);
    expect(none.origins.total).toBe(0);
    expect(none.status).toBe('empty');
  });

  it('reports an empty storage state without cookies or origins', () => {
    const report = inspectSessionState(writeState('empty.json', { cookies: [], origins: [] }), {
      now: NOW,
    });
    expect(report.status).toBe('empty');
    expect(report.cookies).toEqual({
      total: 0,
      expired: 0,
      expiringSoon: 0,
      session: 0,
      earliestExpiry: null,
    });
    expect(report.domains).toEqual([]);
    expect(report.origins).toEqual({ total: 0, localStorageEntries: 0, entries: [] });
  });

  it('rejects invalid options without reading secrets into the message', () => {
    const path = writeState('valid.json', { cookies: [], origins: [] });
    for (const withinHours of [-1, Number.NaN, MAX_EXPIRY_WARNING_HOURS + 1]) {
      expect(() => inspectSessionState(path, { withinHours })).toThrow(SessionInspectionError);
    }
    for (const domain of ['', '   ', '.', 'bad domain', 'bad\u0000host']) {
      expect(() => inspectSessionState(path, { domain })).toThrow(/Domain filter/);
    }
    expect(() => inspectSessionState(path, { now: Number.NaN })).toThrow(/clock/);
    expect(() => inspectSessionState(path, { now: new Date(Number.NaN) })).toThrow(/clock/);
  });

  it('rejects malformed files and entries without echoing contents', () => {
    const directory = tempDir();
    expect(() => inspectSessionState(join(directory, 'missing.json'))).toThrow(/does not exist/);
    const invalidJson = join(directory, 'bad.json');
    writeFileSync(invalidJson, `{ "cookies": "${COOKIE_VALUE}"`);
    expect(() => inspectSessionState(invalidJson)).toThrow(/not valid JSON/);

    const notState = join(directory, 'unrelated.json');
    writeFileSync(notState, JSON.stringify({ token: COOKIE_VALUE }));
    expect(() => inspectSessionState(notState)).toThrow(/not a Playwright storage state/);
    try {
      inspectSessionState(notState);
    } catch (error) {
      expect(String(error)).not.toContain(COOKIE_VALUE);
    }

    const invalidCookies: unknown[] = [
      [{ domain: 'example.com', expires: 'later', value: COOKIE_VALUE }],
      [{ domain: 'example.com', expires: 1e30, value: COOKIE_VALUE }],
      [{ domain: 'bad domain', expires: -1, value: COOKIE_VALUE }],
      [COOKIE_VALUE],
    ];
    for (const [index, cookies] of invalidCookies.entries()) {
      const path = writeState(`invalid-cookie-${index}.json`, { cookies, origins: [] });
      try {
        inspectSessionState(path);
        throw new Error('expected malformed cookie error');
      } catch (error) {
        expect(String(error)).toMatch(/invalid cookie entry/);
        expect(String(error)).not.toContain(COOKIE_VALUE);
      }
    }

    const invalidOrigins: unknown[] = [
      [{ origin: 'not a url', localStorage: [], secret: COOKIE_VALUE }],
      [{ origin: 'ftp://example.com', localStorage: [] }],
      [{ origin: 'https://example.com', localStorage: 'secret' }],
      [{ origin: 'https://example.com', localStorage: [COOKIE_VALUE] }],
      [COOKIE_VALUE],
    ];
    for (const [index, origins] of invalidOrigins.entries()) {
      const path = writeState(`invalid-origin-${index}.json`, { cookies: [], origins });
      try {
        inspectSessionState(path);
        throw new Error('expected malformed origin error');
      } catch (error) {
        expect(String(error)).toMatch(/invalid origin entry/);
        expect(String(error)).not.toContain(COOKIE_VALUE);
      }
    }

    // Minimal entries stay under the 1 MiB storage-state file cap so the
    // entry-count bound is what rejects them.
    const tooManyCookies = writeState('too-many-cookies.json', {
      cookies: Array.from({ length: MAX_SESSION_COOKIES + 1 }, () => ({
        domain: 'example.com',
        expires: -1,
      })),
      origins: [],
    });
    expect(() => inspectSessionState(tooManyCookies)).toThrow(/too many cookies/);
    const tooManyOrigins = writeState('too-many-origins.json', {
      cookies: [],
      origins: Array.from({ length: MAX_SESSION_ORIGINS + 1 }, () => ({
        origin: 'https://example.com',
        localStorage: [],
      })),
    });
    expect(() => inspectSessionState(tooManyOrigins)).toThrow(/too many origins/);
  });
});

describe('saveAuthorizedSession', () => {
  it('saves session state after a local redirect-based sign-in completes', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/start') {
        response.writeHead(302, {
          location: '/dashboard',
          'set-cookie': 'journey_auth=ok; Path=/; HttpOnly',
        });
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<main><h1>Signed in</h1></main>');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no server address');
    const origin = `http://127.0.0.1:${address.port}`;

    const opened: string[] = [];
    let resumed = false;
    const path = join(tempDir(), 'nested', 'session.json');
    const saved = await saveAuthorizedSession(`${origin}/start`, path, {
      headed: false,
      onOpened: (url) => opened.push(url),
      waitForUser: async () => {
        resumed = true;
      },
    });
    expect(saved).toBe(path);
    expect(resumed).toBe(true);
    expect(opened[0]).toContain('/dashboard');

    const report = inspectSessionState(path);
    expect(report.cookies.total).toBeGreaterThan(0);
    expect(report.cookies.session).toBeGreaterThan(0);
    expect(report.cookies.expired).toBe(0);
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  }, 60_000);
});
