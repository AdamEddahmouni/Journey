import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SaveSessionOptions } from '@journey/core';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_SESSION_REMINDER,
  formatSessionInspection,
  parseAuthUrl,
  parseWithinHoursOption,
  registerAuthCommands,
  runAuthSave,
  runAuthStatus,
  type AuthPrompt,
  type AuthSaveDeps,
} from './auth.js';
import { CliUsageError, type CliOutcome, type CliRuntime } from './ci.js';

const COOKIE_NAME = 'auth_cookie_name_cli_xyz';
const COOKIE_VALUE = 'cli-secret-cookie-value';
const LOCAL_KEY = 'cli_local_secret_key';
const LOCAL_VALUE = 'cli-local-secret-value';

const directories: string[] = [];

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'journey-auth-cli-'));
  directories.push(directory);
  return directory;
}

function fakeRuntime(ci = false): {
  runtime: CliRuntime;
  infos: string[];
  reports: Array<{ command: string; outcome: CliOutcome }>;
} {
  const infos: string[] = [];
  const reports: Array<{ command: string; outcome: CliOutcome }> = [];
  const runtime: CliRuntime = {
    ci,
    interactive: !ci,
    info: (message) => infos.push(message),
    progress: (message) => infos.push(message),
    report: (command, outcome) => reports.push({ command, outcome }),
  };
  return { runtime, infos, reports };
}

function sessionFixture(): string {
  const nowSeconds = Math.floor(Date.now() / 1_000);
  const path = join(tempDir(), 'session.json');
  const cookie = (domain: string, expires: number): Record<string, unknown> => ({
    name: COOKIE_NAME,
    value: COOKIE_VALUE,
    domain,
    path: '/',
    expires,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  });
  writeFileSync(
    path,
    JSON.stringify({
      cookies: [
        cookie('.example.com', nowSeconds - 60),
        cookie('.example.com', nowSeconds + 3_600),
        cookie('app.example.com', -1),
      ],
      origins: [
        {
          origin: 'https://app.example.com',
          localStorage: [{ name: LOCAL_KEY, value: LOCAL_VALUE }],
        },
      ],
    }),
  );
  return path;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe('auth options', () => {
  it('parses and bounds --within-hours', () => {
    expect(parseWithinHoursOption(undefined)).toBe(24);
    expect(parseWithinHoursOption('0')).toBe(0);
    expect(parseWithinHoursOption('1.5')).toBe(1.5);
    expect(() => parseWithinHoursOption('')).toThrow(CliUsageError);
    expect(() => parseWithinHoursOption('-1')).toThrow(CliUsageError);
    expect(() => parseWithinHoursOption('abc')).toThrow(CliUsageError);
    expect(() => parseWithinHoursOption('10000')).toThrow(CliUsageError);
  });

  it('accepts only http(s) URLs for auth save', () => {
    expect(parseAuthUrl('https://app.example.com/login?next=/').origin).toBe(
      'https://app.example.com',
    );
    expect(() => parseAuthUrl('ftp://app.example.com')).toThrow(CliUsageError);
    expect(() => parseAuthUrl('not a url')).toThrow(CliUsageError);
  });
});

describe('auth status', () => {
  it('prints a human summary with expiry warnings and no secrets', () => {
    const { runtime, infos, reports } = fakeRuntime();
    const report = runAuthStatus(runtime, sessionFixture(), { withinHours: '1' });
    expect(report.status).toBe('expired');
    expect(report.cookies).toMatchObject({
      total: 3,
      expired: 1,
      expiringSoon: 1,
      session: 1,
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.command).toBe('auth status');
    expect(reports[0]?.outcome.ok).toBe(true);
    const output = infos.join('\n');
    expect(output).toContain('Status:      expired');
    expect(output).toContain('Cookies:     3 total, 1 expired, 1 expiring within 1h, 1 session');
    expect(output).toContain('Warning: 1 cookie(s) have expired');
    expect(output).toContain('https://app.example.com: 1 localStorage entry');
    expect(output).toContain('Privacy:');
    expect(formatSessionInspection(report)).toContain('Domains:');
    for (const secret of [COOKIE_NAME, COOKIE_VALUE, LOCAL_KEY, LOCAL_VALUE]) {
      expect(output).not.toContain(secret);
      expect(JSON.stringify(report)).not.toContain(secret);
    }
  });

  it('keeps expired sessions diagnostic (exit 0) and filters by domain', () => {
    const { runtime, reports } = fakeRuntime();
    const report = runAuthStatus(runtime, sessionFixture(), { domain: 'app.example.com' });
    expect(report.domain).toBe('app.example.com');
    // Two parent-domain cookies plus the exact-host session cookie apply.
    expect(report.cookies.total).toBe(3);
    expect(report.origins.entries).toEqual([
      { origin: 'https://app.example.com', localStorageEntries: 1 },
    ]);
    expect(reports[0]?.outcome.ok).toBe(true);
  });

  it('prints JSON with --json outside CI and keeps the CI envelope reporting', () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
    const { runtime, reports } = fakeRuntime();
    const report = runAuthStatus(runtime, sessionFixture(), { json: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(logged.join('\n'))).toEqual(report);
    expect(reports[0]?.outcome.ok).toBe(true);

    const ci = fakeRuntime(true);
    const ciReport = runAuthStatus(ci.runtime, sessionFixture(), { json: true });
    expect(ciReport.cookies.expired).toBe(1);
    expect(ci.reports[0]?.outcome.ok).toBe(true);
    expect(logged.join('\n')).not.toContain(COOKIE_VALUE);
  });

  it('turns missing or malformed files and bad options into usage errors', () => {
    const { runtime } = fakeRuntime();
    expect(() => runAuthStatus(runtime, join(tempDir(), 'missing.json'))).toThrow(CliUsageError);
    expect(() => runAuthStatus(runtime, sessionFixture(), { withinHours: '-1' })).toThrow(
      CliUsageError,
    );
    expect(() => runAuthStatus(runtime, sessionFixture(), { domain: '' })).toThrow(CliUsageError);
    const invalid = join(tempDir(), 'invalid.json');
    writeFileSync(
      invalid,
      JSON.stringify({ cookies: [{ domain: 'example.com', expires: 'x' }], origins: [] }),
    );
    expect(() => runAuthStatus(runtime, invalid)).toThrow(CliUsageError);
  });

  it('registers under the auth command group', async () => {
    const { runtime, reports } = fakeRuntime();
    const program = new Command();
    registerAuthCommands(program, runtime);
    const auth = program.commands.find((command) => command.name() === 'auth');
    expect(auth?.commands.map((command) => command.name())).toEqual(['save', 'status']);
    await program.parseAsync(['node', 'journey', 'auth', 'status', sessionFixture()]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.command).toBe('auth status');
    expect(reports[0]?.outcome.ok).toBe(true);
  });
});

describe('auth save', () => {
  it('refuses to run in CI and points to --storage-state', async () => {
    const saveSession = vi.fn();
    const createPrompt = vi.fn();
    const { runtime } = fakeRuntime(true);
    await expect(
      runAuthSave(
        runtime,
        'https://app.example.com/login',
        { out: 'session.json' },
        { saveSession, createPrompt },
      ),
    ).rejects.toThrow(/--storage-state/);
    expect(saveSession).not.toHaveBeenCalled();
    expect(createPrompt).not.toHaveBeenCalled();
  });

  it('validates the URL before opening a browser or reading stdin', async () => {
    const saveSession = vi.fn();
    const createPrompt = vi.fn();
    const { runtime } = fakeRuntime();
    await expect(
      runAuthSave(
        runtime,
        'ftp://app.example.com',
        { out: 'session.json' },
        { saveSession, createPrompt },
      ),
    ).rejects.toThrow(CliUsageError);
    await expect(
      runAuthSave(runtime, 'not a url', { out: 'session.json' }, { saveSession, createPrompt }),
    ).rejects.toThrow(CliUsageError);
    expect(saveSession).not.toHaveBeenCalled();
    expect(createPrompt).not.toHaveBeenCalled();
  });

  it('pauses for manual sign-in, resumes on Enter, and keeps secrets out of output', async () => {
    const calls: Array<{ url: string; path: string; options: SaveSessionOptions }> = [];
    const saveSession = async (url: string, path: string, options: SaveSessionOptions) => {
      calls.push({ url, path, options });
      options.onOpened?.('https://app.example.com/oauth/callback?code=oauth-secret-code');
      await options.waitForUser();
      return path;
    };
    const prompt: AuthPrompt = {
      question: vi.fn(async () => ''),
      close: vi.fn(),
    };
    const deps: AuthSaveDeps = {
      saveSession,
      createPrompt: () => prompt,
    };
    const { runtime, infos, reports } = fakeRuntime();
    const out = join(tempDir(), 'nested', 'session.json');
    const result = await runAuthSave(
      runtime,
      'https://app.example.com/login?next=/dashboard',
      { out },
      deps,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://app.example.com/login?next=/dashboard');
    expect(calls[0]?.path).toBe(resolve(out));
    expect(calls[0]?.options.headed).toBe(true);
    expect(prompt.question).toHaveBeenCalledTimes(1);
    expect(prompt.question).toHaveBeenCalledWith(
      'Press Enter after the application shows the signed-in state... ',
    );
    expect(prompt.close).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      out: resolve(out),
      url: 'https://app.example.com',
      credentialsStored: false,
    });
    expect(reports[0]?.command).toBe('auth save');
    expect(reports[0]?.outcome.ok).toBe(true);
    const output = infos.join('\n');
    expect(output).toContain('OAuth consent');
    expect(output).toContain('2FA');
    expect(output).toContain('Opened https://app.example.com');
    expect(output).toContain(AUTH_SESSION_REMINDER);
    expect(output).toContain('never commit');
    expect(output).not.toContain('oauth-secret-code');
    expect(output).not.toContain('/oauth/callback');
  });

  it('closes the prompt when sign-in fails', async () => {
    const prompt: AuthPrompt = {
      question: vi.fn(async () => ''),
      close: vi.fn(),
    };
    const { runtime } = fakeRuntime();
    const saveSession = async () => {
      throw new Error('browser closed');
    };
    await expect(
      runAuthSave(
        runtime,
        'https://app.example.com',
        { out: 'session.json' },
        { saveSession, createPrompt: () => prompt },
      ),
    ).rejects.toThrow('browser closed');
    expect(prompt.close).toHaveBeenCalledTimes(1);
  });
});
