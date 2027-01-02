/**
 * `journey auth` - first-class sign-in flow and session diagnostics.
 *
 * `auth save` opens a dedicated browser for the user to complete OAuth,
 * manual 2FA or admin approval, then writes the browser session state locally.
 * `auth status` reports cookie expiry and origin counts without ever printing
 * cookie names, values or localStorage keys/values. Credentials and session
 * state are never written into a Journey project file.
 */
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import {
  DEFAULT_EXPIRY_WARNING_HOURS,
  MAX_EXPIRY_WARNING_HOURS,
  inspectSessionState,
  saveAuthorizedSession,
  type SaveSessionOptions,
  type SessionStateInspection,
} from '@journey/core';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';
import { printableLine } from './cli-helpers.js';

interface AuthStatusOptions {
  withinHours?: string | undefined;
  domain?: string | undefined;
  json?: boolean | undefined;
}

interface AuthSaveOptions {
  out: string;
}

/** Reminder printed after saving and included in docs. */
export const AUTH_SESSION_REMINDER =
  'This file grants access like a password. Keep it local and never commit it. Credentials and session state stay out of Journey project files. Delete this file or sign out of the application to revoke access.';

/** Prompt abstraction so the save flow can be tested without a TTY. */
export interface AuthPrompt {
  question(query: string): Promise<string>;
  close(): void;
}

/** Injectable dependencies for tests; defaults use the real browser and stdin. */
export interface AuthSaveDeps {
  saveSession?: (url: string, path: string, options: SaveSessionOptions) => Promise<string>;
  createPrompt?: () => AuthPrompt;
}

export interface AuthSaveResult {
  out: string;
  /** Origin only: paths and query strings may carry OAuth codes or tokens. */
  url: string;
  credentialsStored: false;
}

/** Parse `--within-hours` into a bounded number of hours. */
export function parseWithinHoursOption(value: string | undefined): number {
  if (value === undefined) return DEFAULT_EXPIRY_WARNING_HOURS;
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError(
      `--within-hours must be a number between 0 and ${MAX_EXPIRY_WARNING_HOURS}.`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_EXPIRY_WARNING_HOURS) {
    throw new CliUsageError(
      `--within-hours must be between 0 and ${MAX_EXPIRY_WARNING_HOURS}, got "${value}".`,
    );
  }
  return parsed;
}

/** Validate an http(s) application URL for `auth save`. */
export function parseAuthUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new CliUsageError(`Invalid URL "${value}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CliUsageError(`Auth URLs must be http(s), got "${parsed.protocol}".`);
  }
  return parsed;
}

/** Origin-only display text, safe against query-string OAuth codes in logs. */
function safeOrigin(value: string): string {
  try {
    const parsed = new URL(value);
    return parsed.origin;
  } catch {
    return '(application)';
  }
}

/** Human-readable session summary; never includes secrets or cookie names. */
export function formatSessionInspection(report: SessionStateInspection): string[] {
  const statusLabel = report.status === 'expiring-soon' ? 'expiring soon' : report.status;
  const lines = [
    `Session:     ${printableLine(report.path)}`,
    `Status:      ${statusLabel}`,
    `Inspected:   ${report.inspectedAt}`,
  ];
  if (report.domain !== null) {
    lines.push(`Scope:       cookies and origins for host ${printableLine(report.domain)}`);
  }
  lines.push(
    `Cookies:     ${report.cookies.total} total, ${report.cookies.expired} expired, ${report.cookies.expiringSoon} expiring within ${report.withinHours}h, ${report.cookies.session} session (no fixed expiry)`,
    `Earliest:    ${report.cookies.earliestExpiry ?? 'none (no fixed-expiry cookies)'}`,
    `Origins:     ${report.origins.total} origin(s), ${report.origins.localStorageEntries} localStorage entr${report.origins.localStorageEntries === 1 ? 'y' : 'ies'}`,
  );
  if (report.domains.length === 0) {
    lines.push('Domains:     none');
  } else {
    lines.push('Domains:');
    for (const domain of report.domains) {
      lines.push(
        `  ${printableLine(domain.domain)}: ${domain.cookies} cookie(s), ${domain.expired} expired, ${domain.expiringSoon} expiring soon, ${domain.session} session; earliest ${domain.earliestExpiry ?? 'none'}`,
      );
    }
  }
  if (report.origins.entries.length > 0) {
    lines.push('Origins:');
    for (const entry of report.origins.entries) {
      lines.push(
        `  ${printableLine(entry.origin)}: ${entry.localStorageEntries} localStorage entr${entry.localStorageEntries === 1 ? 'y' : 'ies'}`,
      );
    }
  }
  if (report.cookies.expired > 0) {
    lines.push(
      `Warning: ${report.cookies.expired} cookie(s) have expired; the application may require signing in again.`,
    );
  }
  if (report.cookies.expiringSoon > 0) {
    lines.push(
      `Warning: ${report.cookies.expiringSoon} cookie(s) expire within ${report.withinHours}h.`,
    );
  }
  lines.push(
    'Privacy: cookie names, values and localStorage data are never shown or stored in project files.',
  );
  return lines;
}

/**
 * Run `journey auth status`. Any inspect/file error is a validation error (exit
 * 2). Expired cookies are a warning, not a failure: status stays diagnostic and
 * reports `ok: true` so CI can inspect the envelope while remaining exit 0.
 */
export function runAuthStatus(
  runtime: CliRuntime,
  session: string,
  options: AuthStatusOptions = {},
): SessionStateInspection {
  const withinHours = parseWithinHoursOption(options.withinHours);
  const path = resolve(session);
  let report: SessionStateInspection;
  try {
    report = inspectSessionState(path, {
      withinHours,
      ...(options.domain === undefined ? {} : { domain: options.domain }),
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  if (options.json === true && !runtime.ci) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const line of formatSessionInspection(report)) runtime.info(line);
  }
  runtime.report('auth status', { ok: true, result: report });
  return report;
}

/**
 * Run `journey auth save`: open a dedicated browser, pause for manual sign-in
 * (including OAuth consent and 2FA/admin approval), then save the session state
 * owner-only on POSIX. Refuses in CI because a human must complete sign-in.
 */
export async function runAuthSave(
  runtime: CliRuntime,
  url: string,
  options: AuthSaveOptions,
  deps: AuthSaveDeps = {},
): Promise<AuthSaveResult> {
  if (runtime.ci) {
    throw new CliUsageError(
      '"journey auth save" needs a human sign-in; in CI, reuse a saved session with --storage-state <file>.',
    );
  }
  const target = parseAuthUrl(url);
  const out = resolve(options.out);
  const saveSession = deps.saveSession ?? saveAuthorizedSession;
  const prompt = (
    deps.createPrompt ?? (() => createInterface({ input: process.stdin, output: process.stdout }))
  )();
  try {
    runtime.info(
      'A browser window will open. Complete sign-in, any OAuth consent, and any 2FA or admin approval in that window.',
    );
    runtime.info(
      'Journey never reads credentials from your browser; it saves only this dedicated browser session locally.',
    );
    const saved = await saveSession(url, out, {
      headed: true,
      onOpened: (opened) => runtime.info(`Opened ${safeOrigin(opened)}`),
      waitForUser: async () => {
        await prompt.question('Press Enter after the application shows the signed-in state... ');
      },
    });
    runtime.info(`\nSession saved to ${saved}`);
    runtime.info(AUTH_SESSION_REMINDER);
    const result: AuthSaveResult = {
      out: saved,
      url: target.origin,
      credentialsStored: false,
    };
    runtime.report('auth save', { ok: true, result });
    return result;
  } finally {
    prompt.close();
  }
}

/** Register the `journey auth` command group. */
export function registerAuthCommands(program: Command, runtime: CliRuntime): void {
  const auth = program
    .command('auth')
    .description(
      'Sign in interactively and inspect authorized session expiry (session state stays local, never in a project)',
    );

  auth
    .command('save <url>')
    .description('Open a browser, complete sign-in/OAuth/2FA, and save session state locally')
    .option('-o, --out <file>', 'session file', 'artifacts/sessions/session.json')
    .action(async (url: string, options: AuthSaveOptions) => {
      await runAuthSave(runtime, url, options);
    });

  auth
    .command('status <session>')
    .description('Report cookie expiry and origin counts without printing session secrets')
    .option(
      '--within-hours <hours>',
      `warn when cookies expire within this many hours (default ${DEFAULT_EXPIRY_WARNING_HOURS})`,
    )
    .option('--domain <host>', 'limit results to cookies/origins for this host or subdomains')
    .option('--json', 'print the inspection report as JSON')
    .action((session: string, options: AuthStatusOptions) => {
      runAuthStatus(runtime, session, options);
    });
}
