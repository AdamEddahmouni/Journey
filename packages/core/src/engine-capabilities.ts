/**
 * Live engine capability probe (ADR 0011, Phase 4).
 *
 * `/json/version` only proves that a CDP endpoint answers. This probe checks
 * the capabilities Journey actually depends on, once per engine version, and
 * caches the result in a local directory:
 *
 * - navigation over the installed request guards (an allowed origin loads)
 * - role/name accessibility queries (`getByRole`)
 * - input dispatch (a click changes the DOM)
 * - route containment (a navigation to another origin is blocked and never
 *   reaches that origin's server)
 * - screencast frames (Playwright's `page.screencast` API, the one capture uses)
 * - storage state export (`context.storageState()`)
 *
 * The probe creates its own loopback fixture servers and an isolated browser
 * context; it never navigates to a user URL. Results are policy-free facts:
 * Journey's own selection rules (which operations each engine is allowed to
 * run) stay in `ENGINE_CAPABILITIES` in browser-engine.ts.
 *
 * The cache is local only, bounded by one file per engine version, keyed by
 * engine, version, user agent and CDP URL, and validated on read: a corrupt,
 * stale or mismatched entry is treated as a miss and replaced.
 *
 * Each check records a status, not only pass/fail: a confirmed unsupported
 * capability is different from a timeout, a disconnected page, a browser
 * initialization failure, a transient execution error or an unknown failure.
 * Retryable failures get one bounded retry. Only settled outcomes (supported
 * or confirmed unsupported) are persisted; an inconclusive probe is never
 * cached as a long-lived negative fact. Every failed check still fails closed
 * (`supported: false`), and an unsupported engine never becomes selectable
 * because of a retry.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import {
  defaultBloodCdpUrl,
  normalizeBloodCdpUrl,
  probeBloodEngine,
  type BrowserEngineName,
} from './browser-engine.js';
import { newJourneyContext } from './browser.js';

/** Bump when a check changes, so old cached results are not reused. */
export const CAPABILITY_PROBE_VERSION = 2;
/** Cached supported probe results are reused for this long. */
export const DEFAULT_CAPABILITY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
/** A confirmed unsupported result is rechecked sooner, in case the engine changed. */
export const UNSUPPORTED_CAPABILITY_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
/** One retry for transient, timeout, disconnected or unknown failures. */
export const PROBE_MAX_ATTEMPTS = 2;
const PROBE_RETRY_DELAY_MS = 100;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1_000;

/**
 * What one check observed. `passed` and `unsupported` are settled facts;
 * `skipped` means a prerequisite failed; the rest are environmental failures
 * that must not be cached as an unsupported capability.
 */
export type EngineProbeCheckStatus =
  | 'passed'
  | 'unsupported'
  | 'timeout'
  | 'initialization'
  | 'disconnected'
  | 'transient'
  | 'skipped'
  | 'unknown';

export const ENGINE_PROBE_CHECK_STATUSES: readonly EngineProbeCheckStatus[] = [
  'passed',
  'unsupported',
  'timeout',
  'initialization',
  'disconnected',
  'transient',
  'skipped',
  'unknown',
];

/** `supported` and `unsupported` are settled; `inconclusive` may not be cached. */
export type EngineProbeOutcome = 'supported' | 'unsupported' | 'inconclusive';

export interface EngineProbeCheck {
  name: string;
  ok: boolean;
  /** Why the check passed or failed; absent only in older vocabulary. */
  status?: EngineProbeCheckStatus | undefined;
  detail?: string | undefined;
  /** Attempts used (1 when the first attempt settled the check). */
  attempts?: number | undefined;
}

export interface EngineCapabilityReport {
  engine: BrowserEngineName;
  version: string | null;
  userAgent: string | null;
  cdpUrl: string | null;
  probeVersion: number;
  probedAt: string;
  /** `live` when the checks ran now, `cache` when a fresh result was reused. */
  source: 'live' | 'cache';
  checks: EngineProbeCheck[];
  /** True only when every probe check passed. */
  supported: boolean;
  /** Settled outcome; `inconclusive` means an environmental failure needs a rerun. */
  outcome?: EngineProbeOutcome | undefined;
  /** False when the result must not be persisted (an inconclusive probe). */
  cacheable?: boolean | undefined;
}

export interface ProbeEngineCapabilitiesOptions {
  engine: BrowserEngineName;
  /** Blood CDP endpoint (loopback only); ignored for Chromium. */
  cdpUrl?: string | undefined;
  /** Cache directory; defaults to `JOURNEY_CAPABILITY_CACHE_DIR` or the temp dir. */
  cacheDir?: string | undefined;
  /** Ignore a cached result and run the checks again. */
  refresh?: boolean | undefined;
  /** Bound for each individual probe step. */
  timeoutMs?: number | undefined;
  /** Attempts per retryable check (default 2: the first try plus one retry). */
  maxAttempts?: number | undefined;
  /** Delay between retryable attempts in milliseconds (default 100). */
  retryDelayMs?: number | undefined;
}

/** Whether a failed check status is environmental and safe to retry. */
export function isRetryableProbeStatus(status: EngineProbeCheckStatus): boolean {
  return (
    status === 'timeout' ||
    status === 'initialization' ||
    status === 'disconnected' ||
    status === 'transient' ||
    status === 'unknown'
  );
}

/** Classify a thrown probe error without treating transport faults as unsupported. */
export function classifyProbeError(error: unknown): EngineProbeCheckStatus {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (
    /timeout|timed out|timeouterror|no frame within|exceeded \d+ ?ms/.test(message) ||
    (error instanceof Error && error.name === 'TimeoutError')
  ) {
    return 'timeout';
  }
  if (
    /not attached to an active page|target (page, context or browser )?(has been )?closed|session closed|browser has been closed|disconnected|websocket.*closed|connection closed|cdpsession.*detached/.test(
      message,
    )
  ) {
    return 'disconnected';
  }
  if (
    /failed to launch|executable doesn't exist|browser.*(failed to start|crashed)|spawn .*enoent/.test(
      message,
    )
  ) {
    return 'initialization';
  }
  if (/not supported|unsupported|not implemented|unknown method/.test(message)) {
    return 'unsupported';
  }
  if (
    /protocol error|econnreset|econnrefused|socket hang up|execution context was destroyed|frame was detached|navigat(e|ion).*interrupted|net::err_/.test(
      message,
    )
  ) {
    return 'transient';
  }
  return 'unknown';
}

/** Outcome of a set of checks: only definitive negative facts are `unsupported`. */
export function summarizeProbeOutcome(checks: readonly EngineProbeCheck[]): EngineProbeOutcome {
  if (checks.length === 0) return 'inconclusive';
  if (checks.every((check) => check.ok)) return 'supported';
  const settledUnsupported = checks.every((check) => check.ok || check.status === 'unsupported');
  return settledUnsupported ? 'unsupported' : 'inconclusive';
}

/** Default local cache directory for capability probe results. */
export function defaultCapabilityCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.JOURNEY_CAPABILITY_CACHE_DIR ?? join(tmpdir(), 'journey-engine-capabilities');
}

/** Deterministic cache key for one engine build and endpoint. */
export function capabilityCacheKey(input: {
  engine: BrowserEngineName;
  version: string | null;
  userAgent: string | null;
  cdpUrl: string | null;
}): string {
  return createHash('sha256')
    .update(`journey-capabilities-v${CAPABILITY_PROBE_VERSION}\u0000`)
    .update(
      JSON.stringify([
        input.engine,
        input.version ?? '',
        input.userAgent ?? '',
        input.cdpUrl ?? '',
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProbeCheck(value: unknown): value is EngineProbeCheck {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.ok === 'boolean' &&
    (value.detail === undefined || typeof value.detail === 'string') &&
    (value.status === undefined ||
      (typeof value.status === 'string' && CHECK_STATUS_SET.has(value.status))) &&
    (value.attempts === undefined ||
      (typeof value.attempts === 'number' &&
        Number.isInteger(value.attempts) &&
        value.attempts >= 1))
  );
}

interface CachedCapabilityFile {
  schemaVersion: 1;
  cacheKey: string;
  report: EngineCapabilityReport;
}

const CHECK_STATUS_SET = new Set<string>(ENGINE_PROBE_CHECK_STATUSES);

function normalizeOutcome(report: EngineCapabilityReport): EngineProbeOutcome {
  if (
    report.outcome === 'supported' ||
    report.outcome === 'unsupported' ||
    report.outcome === 'inconclusive'
  ) {
    return report.outcome;
  }
  return summarizeProbeOutcome(report.checks);
}

function cacheTtlFor(outcome: EngineProbeOutcome): number {
  return outcome === 'unsupported'
    ? UNSUPPORTED_CAPABILITY_CACHE_TTL_MS
    : DEFAULT_CAPABILITY_CACHE_TTL_MS;
}

/** Read a fresh cached result for `key`; null on miss, stale or invalid data. */
export function readCapabilityCache(
  cacheDir: string,
  key: string,
  now = Date.now(),
): EngineCapabilityReport | null {
  if (!/^[a-f0-9]{32}$/.test(key)) return null;
  const path = join(cacheDir, `${key}.json`);
  try {
    if (!existsSync(path)) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(parsed) || parsed.schemaVersion !== 1 || parsed.cacheKey !== key) {
      rmSync(path, { force: true });
      return null;
    }
    const report = parsed.report;
    if (!isRecord(report)) {
      rmSync(path, { force: true });
      return null;
    }
    if (report.probeVersion !== CAPABILITY_PROBE_VERSION) {
      rmSync(path, { force: true });
      return null;
    }
    if (report.engine !== 'chromium' && report.engine !== 'blood') return null;
    if (typeof report.probedAt !== 'string') return null;
    const probedAtMs = Date.parse(report.probedAt);
    if (!Number.isFinite(probedAtMs)) return null;
    if (probedAtMs > now + MAX_FUTURE_SKEW_MS) return null;
    if (!Array.isArray(report.checks) || !report.checks.every(isProbeCheck)) return null;
    if (typeof report.supported !== 'boolean') return null;
    if (report.version !== null && typeof report.version !== 'string') return null;
    if (report.userAgent !== null && typeof report.userAgent !== 'string') return null;
    if (report.cdpUrl !== null && typeof report.cdpUrl !== 'string') return null;
    // Only settled results may be stored; a cached entry without a settled
    // outcome is invalid, and an inconclusive report must never be trusted.
    const outcome = report.outcome;
    if (outcome !== 'supported' && outcome !== 'unsupported') return null;
    if (report.supported !== (outcome === 'supported')) return null;
    const ageMs = now - probedAtMs;
    if (ageMs >= cacheTtlFor(outcome)) {
      rmSync(path, { force: true });
      return null;
    }
    return {
      ...(report as unknown as EngineCapabilityReport),
      source: 'cache',
    };
  } catch {
    try {
      rmSync(path, { force: true });
    } catch {
      // Best effort.
    }
    return null;
  }
}

/** Write a probe result to the local cache; best effort. */
export function writeCapabilityCache(
  cacheDir: string,
  key: string,
  report: EngineCapabilityReport,
): void {
  try {
    const outcome = normalizeOutcome(report);
    // A temporary environmental failure is not a fact about the engine. Do
    // not persist it, so the next run probes live and can recover.
    if (outcome === 'inconclusive') return;
    if (report.supported !== (outcome === 'supported')) return;
    mkdirSync(cacheDir, { recursive: true });
    const entry: CachedCapabilityFile = {
      schemaVersion: 1,
      cacheKey: key,
      report: { ...report, outcome, cacheable: true, source: 'live' },
    };
    const path = join(cacheDir, `${key}.json`);
    const temporary = join(cacheDir, `tmp-${process.pid}-${Date.now()}-${key.slice(0, 8)}.json`);
    writeFileSync(temporary, `${JSON.stringify(entry)}\n`);
    renameSync(temporary, path);
  } catch {
    // Best effort: a read-only cache directory only means the next probe is live.
  }
}

const PROBE_PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Journey capability probe</title></head>
  <body>
    <h1>Capability probe</h1>
    <button type="button" id="probe" onclick="document.getElementById('out').textContent='clicked'">Probe action</button>
    <div id="out">ready</div>
    <div style="width:64px;height:64px;background:#c33">paint</div>
  </body>
</html>`;

interface ProbeServer {
  origin: string;
  requests: () => number;
  close: () => Promise<void>;
}

async function startProbeServer(html: string): Promise<ProbeServer> {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests: () => requests,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      }),
  };
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** What a check function returns; the runner supplies status and attempts. */
export interface ProbeCheckOutcome {
  ok: boolean;
  status?: EngineProbeCheckStatus | undefined;
  detail?: string | undefined;
}

export interface ProbeRetryOptions {
  maxAttempts?: number | undefined;
  retryDelayMs?: number | undefined;
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolveWait) => setTimeout(resolveWait, ms));

/**
 * Run one check with a bounded retry for environmental failures. A settled
 * pass, a confirmed unsupported result and a skipped dependency are never
 * retried; timeouts, disconnects, initialization and transient errors are.
 */
export async function runCapabilityCheckWithRetry(
  name: string,
  fn: () => Promise<ProbeCheckOutcome>,
  options: ProbeRetryOptions = {},
): Promise<EngineProbeCheck> {
  const maxAttempts = Math.max(1, Math.trunc(options.maxAttempts ?? PROBE_MAX_ATTEMPTS));
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? PROBE_RETRY_DELAY_MS);
  let attempts = 0;
  let check: EngineProbeCheck = { name, ok: false, status: 'unknown' };
  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      const result = await fn();
      const status: EngineProbeCheckStatus =
        result.status ?? (result.ok ? 'passed' : 'unsupported');
      check = {
        name,
        ok: result.ok,
        status,
        ...(result.detail === undefined ? {} : { detail: result.detail }),
        attempts,
      };
      if (result.ok || !isRetryableProbeStatus(status)) break;
    } catch (error) {
      const status = classifyProbeError(error);
      check = {
        name,
        ok: false,
        status,
        detail: errorText(error).slice(0, 200),
        attempts,
      };
      if (!isRetryableProbeStatus(status)) break;
    }
    if (attempts < maxAttempts && retryDelayMs > 0) await wait(retryDelayMs);
  }
  return check;
}

async function runCapabilityChecks(
  browser: Browser,
  timeoutMs: number,
  retry: ProbeRetryOptions = {},
): Promise<EngineProbeCheck[]> {
  const allowedServer = await startProbeServer(PROBE_PAGE);
  const disallowedServer = await startProbeServer('<!doctype html><title>Blocked</title>');
  const allowedUrl = `${allowedServer.origin}/`;
  const disallowedUrl = `${disallowedServer.origin}/`;
  const checks: EngineProbeCheck[] = [];
  const run = async (name: string, fn: () => Promise<ProbeCheckOutcome>) => {
    checks.push(await runCapabilityCheckWithRetry(name, fn, retry));
  };
  const skipped = (reason: string): ProbeCheckOutcome => ({
    ok: false,
    status: 'skipped',
    detail: `skipped: ${reason}`,
  });

  let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const blocked: string[] = [];
    context = await newJourneyContext(browser, {
      viewport: { width: 640, height: 400 },
      guard: {
        approvedOrigins: new Set([allowedServer.origin]),
        onBlocked: (url) => blocked.push(url),
      },
    });
    const page = await context.newPage();
    let navigated = false;

    await run('navigation', async () => {
      await page.goto(allowedUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      const title = await page.title();
      navigated = title === 'Journey capability probe';
      return { ok: navigated, detail: `title "${title}"` };
    });

    await run('accessibility-role', async () => {
      if (!navigated) return skipped('navigation failed');
      const buttons = await page.getByRole('button', { name: 'Probe action' }).count();
      const headings = await page.getByRole('heading', { name: 'Capability probe' }).count();
      return {
        ok: buttons === 1 && headings === 1,
        detail: `buttons ${buttons}, headings ${headings}`,
      };
    });

    let clicked = false;
    await run('interaction', async () => {
      if (!navigated) return skipped('navigation failed');
      await page.getByRole('button', { name: 'Probe action' }).click({ timeout: timeoutMs });
      const text = await page.locator('#out').textContent({ timeout: timeoutMs });
      clicked = text === 'clicked';
      return { ok: clicked, detail: `field text "${text ?? ''}"` };
    });

    await run('route-containment', async () => {
      if (!navigated) return skipped('navigation failed');
      // Use a dedicated page: a rejected main-frame navigation can leave the
      // original page in a state where Chromium refuses a later screencast.
      const guardPage = await context!.newPage();
      try {
        await guardPage.goto(allowedUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        const beforeBlocked = blocked.length;
        const beforeRequests = disallowedServer.requests();
        let rejected = false;
        try {
          await guardPage.goto(disallowedUrl, {
            waitUntil: 'domcontentloaded',
            timeout: Math.min(timeoutMs, 5_000),
          });
        } catch {
          rejected = true;
        }
        const blockedNow = blocked.length - beforeBlocked;
        const reachedDisallowed = disallowedServer.requests() - beforeRequests;
        return {
          ok: rejected && blockedNow > 0 && reachedDisallowed === 0,
          detail: `rejected ${rejected}, guard callbacks ${blockedNow}, disallowed requests ${reachedDisallowed}`,
        };
      } finally {
        await guardPage.close().catch(() => {});
      }
    });

    await run('screencast', async () => {
      if (!navigated) return skipped('navigation failed');
      // Playwright's screencast API is the exact surface Journey capture uses;
      // raw CDP sessions behave differently across engines and Playwright versions.
      let frameBytes = 0;
      let frameTime: number | null = null;
      let resolveFrame: (() => void) | null = null;
      const frameArrived = new Promise<boolean>((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise(false), Math.min(timeoutMs, 3_000));
        resolveFrame = () => {
          clearTimeout(timer);
          resolvePromise(true);
        };
      });
      await page.screencast.start({
        fps: 10,
        quality: 40,
        size: { width: 640, height: 400 },
        onFrame: (frame) => {
          if (frameBytes === 0) {
            frameBytes = frame.data.length;
            frameTime = frame.timestamp;
            resolveFrame?.();
          }
        },
      });
      try {
        // Force a paint so an engine that only streams on damage sends a frame.
        await page
          .evaluate(() => {
            document.body.style.backgroundColor = '#fafafa';
          })
          .catch(() => {});
        const arrived = await frameArrived;
        return arrived && frameBytes > 0
          ? {
              ok: true,
              status: 'passed',
              detail: `frame ${frameBytes} bytes${frameTime === null ? '' : `, timestamp ${Math.round(frameTime)}`}`,
            }
          : {
              ok: false,
              status: 'timeout',
              detail: `no frame within ${Math.min(timeoutMs, 3_000)} ms`,
            };
      } finally {
        await page.screencast.stop().catch(() => {});
      }
    });

    await run('storage-state', async () => {
      if (!clicked) return skipped('interaction failed');
      const state = await context!.storageState();
      const ok = Array.isArray(state.cookies) && Array.isArray(state.origins);
      return { ok, detail: `cookies ${state.cookies.length}, origins ${state.origins.length}` };
    });
  } catch (error) {
    checks.push({
      name: 'context',
      ok: false,
      status: classifyProbeError(error),
      detail: errorText(error).slice(0, 200),
      attempts: 1,
    });
  } finally {
    if (context) await context.close().catch(() => {});
    await allowedServer.close();
    await disallowedServer.close();
  }
  return checks;
}

/**
 * Probe one engine's capabilities. Blood must answer on a loopback CDP
 * endpoint; Chromium is launched headless by Playwright. Results are cached
 * per engine version unless `refresh` is true.
 */
export async function probeEngineCapabilities(
  options: ProbeEngineCapabilitiesOptions,
): Promise<EngineCapabilityReport> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const retry: ProbeRetryOptions = {
    maxAttempts: options.maxAttempts ?? PROBE_MAX_ATTEMPTS,
    retryDelayMs: options.retryDelayMs ?? PROBE_RETRY_DELAY_MS,
  };
  const cacheDir = options.cacheDir ?? defaultCapabilityCacheDir();
  const engine = options.engine;
  let browser: Browser | null = null;
  let version: string | null;
  let userAgent: string | null = null;
  let cdpUrl: string | null = null;
  try {
    let key: string;
    if (engine === 'blood') {
      cdpUrl = normalizeBloodCdpUrl(options.cdpUrl ?? defaultBloodCdpUrl());
      const probe = await probeBloodEngine(cdpUrl);
      if (!probe.reachable) {
        throw new Error(
          `Blood Browser at ${cdpUrl} is not reachable${probe.error ? `: ${probe.error}` : ''}.`,
        );
      }
      version = probe.browserVersion ?? null;
      userAgent = probe.userAgent ?? null;
      key = capabilityCacheKey({ engine, version, userAgent, cdpUrl });
      if (options.refresh !== true) {
        const cached = readCapabilityCache(cacheDir, key);
        if (cached) return cached;
      }
      browser = await chromium.connectOverCDP(cdpUrl);
      if (version === null) version = browser.version();
    } else {
      browser = await chromium.launch({ headless: true });
      version = browser.version();
      key = capabilityCacheKey({ engine, version, userAgent, cdpUrl });
      if (options.refresh !== true) {
        const cached = readCapabilityCache(cacheDir, key);
        if (cached) return cached;
      }
    }
    const checks = await runCapabilityChecks(browser, timeoutMs, retry);
    const outcome = summarizeProbeOutcome(checks);
    const report: EngineCapabilityReport = {
      engine,
      version,
      userAgent,
      cdpUrl,
      probeVersion: CAPABILITY_PROBE_VERSION,
      probedAt: new Date().toISOString(),
      source: 'live',
      checks,
      supported: outcome === 'supported',
      outcome,
      // An environmental failure is diagnostic only: probe again next time.
      cacheable: outcome !== 'inconclusive',
    };
    if (report.cacheable) writeCapabilityCache(cacheDir, key, report);
    return report;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

export interface EngineRunProbe {
  report?: EngineCapabilityReport | undefined;
  error?: string | undefined;
}

/**
 * Capability probe for a selected engine at run time (ADR 0011). Reads the
 * per-version cache first. A probe failure is returned as `error`, never
 * thrown, so diagnostics cannot fail a run; the result travels in run.json
 * (`browserEngineProbe`) and in record/preview results.
 */
export async function probeEngineForRun(engine: {
  engine: BrowserEngineName;
  cdpUrl?: string | undefined;
}): Promise<EngineRunProbe> {
  try {
    const report = await probeEngineCapabilities(
      engine.engine === 'blood'
        ? { engine: 'blood', cdpUrl: engine.cdpUrl }
        : { engine: 'chromium' },
    );
    return { report };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
