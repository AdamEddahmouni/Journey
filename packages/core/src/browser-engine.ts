/**
 * Browser engine selection (Journey Next Engine, ADR 0011).
 *
 * Chromium launched by Playwright is the qualified default and remains
 * the only engine for headed, session and presentation work. Blood
 * Browser is an opt-in, headless, CDP-attached engine for discovery,
 * planning, preview and (explicitly requested) recording. It runs as a
 * separate server (`blood-browser serve --cdp`, in WSL2 or Docker on
 * Windows) and Journey attaches with `chromium.connectOverCDP` - the
 * executable path is never swapped into a launcher.
 *
 * Selection is fail-closed. An explicit `blood` request refuses the
 * combinations Blood has not qualified for - headed use, stored
 * sessions, and the no-side-effects mutation guard whose decisions can
 * hold requests while upstream auto-releases them after ~500 ms - and
 * never silently falls back to Chromium. `auto` is conservative: it
 * picks Blood only for headless discovery/preview when the CDP
 * endpoint answers, and recording/presentation/session stay on
 * Chromium. The engine is a run-time choice; it is never written into
 * the project protocol.
 */

import { chromium, type Browser } from 'playwright';

export type BrowserEngineName = 'chromium' | 'blood';
export type BrowserEngineSelection = BrowserEngineName | 'auto';

export type BrowserOperation = 'discover' | 'plan' | 'preview' | 'record' | 'present' | 'session';

export interface BrowserEngineRequest {
  engine?: BrowserEngineSelection | undefined;
  /** CDP discovery URL of the Blood server; env JOURNEY_BLOOD_CDP_URL wins when unset. */
  bloodCdpUrl?: string | undefined;
  operation: BrowserOperation;
  headed?: boolean | undefined;
  /** Authorized session state file would be handed to an unaudited engine. */
  storageState?: string | undefined;
  /** The mutation guard holds requests while deciding; see the header. */
  noSideEffects?: boolean | undefined;
  allowRequests?: readonly string[] | undefined;
}

export interface ResolvedBrowserEngine {
  engine: BrowserEngineName;
  requested: BrowserEngineSelection;
  cdpUrl?: string | undefined;
  reason: string;
}

/** A refused or unreachable browser-engine choice. */
export class BrowserEngineError extends Error {
  override name = 'BrowserEngineError';
}

export interface EngineCapabilities {
  engine: BrowserEngineName;
  operations: BrowserOperation[];
  headed: boolean;
  /** Qualified capture recording on this engine (explicit-only does not count). */
  recording: boolean;
  storageState: boolean;
  noSideEffects: boolean;
  note: string;
}

/** The capability matrix `doctor --engines` and `auto` selection share. */
export const ENGINE_CAPABILITIES: readonly EngineCapabilities[] = [
  {
    engine: 'chromium',
    operations: ['discover', 'plan', 'preview', 'record', 'present', 'session'],
    headed: true,
    recording: true,
    storageState: true,
    noSideEffects: true,
    note: 'Qualified default on every surface.',
  },
  {
    engine: 'blood',
    operations: ['discover', 'plan', 'preview', 'record'],
    headed: false,
    recording: false,
    storageState: false,
    noSideEffects: false,
    note: 'Experimental, headless CDP only. Recording is explicit-only and its rendering is not yet visual-fidelity qualified against Chromium.',
  },
];

export function parseBrowserEngineSelection(
  value: string | undefined,
  source = '--engine',
): BrowserEngineSelection {
  if (value === undefined || value === 'chromium') return 'chromium';
  if (value === 'blood' || value === 'auto') return value;
  throw new BrowserEngineError(
    `Unknown browser engine "${value}" in ${source}. Use chromium, blood or auto.`,
  );
}

export function defaultBloodCdpUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222';
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Validate and normalize a Blood CDP discovery URL. The qualified Blood
 * endpoint has no authentication, so Journey talks to loopback only: a remote
 * host would hand an unaudited browser to another machine. Returns the origin
 * (the base for `/json/version`) without a trailing slash.
 */
export function normalizeBloodCdpUrl(value: string, source = 'Blood CDP URL'): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserEngineError(
      `Invalid ${source} "${value}": expected a loopback http(s) URL such as http://127.0.0.1:9222.`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BrowserEngineError(
      `Invalid ${source} "${value}": only http and https are supported.`,
    );
  }
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new BrowserEngineError(
      `${source} must be a loopback address (127.0.0.1, localhost or ::1): refusing "${value}". ` +
        'The Blood CDP endpoint has no authentication and must never be reached remotely.',
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new BrowserEngineError(`${source} must not contain credentials.`);
  }
  return url.origin;
}

/** Refuse explicit Blood combinations that are not qualified. */
export function assertBloodAllowed(request: BrowserEngineRequest): void {
  if (request.operation === 'present' || request.operation === 'session') {
    throw new BrowserEngineError(
      `Blood Browser cannot run ${request.operation}: that surface needs the headed, qualified Chromium browser.`,
    );
  }
  if (request.headed) {
    throw new BrowserEngineError(
      'Blood Browser is a headless CDP server and cannot run headed; drop --headed or use --engine chromium.',
    );
  }
  if (request.storageState) {
    throw new BrowserEngineError(
      'Blood Browser must not receive stored session state: it is unaudited and sessions are credentials. Use --engine chromium for authenticated applications.',
    );
  }
  if (request.noSideEffects || (request.allowRequests?.length ?? 0) > 0) {
    throw new BrowserEngineError(
      'Blood Browser is refused with --no-side-effects/--allow-request: the mutation guard holds requests while deciding, and upstream releases held requests after about 500 ms. Use --engine chromium for guarded runs.',
    );
  }
}

type AutoEligibility =
  { candidate: true; cdpUrl: string } | { candidate: false; resolved: ResolvedBrowserEngine };

/**
 * Decide whether `auto` may consider Blood for this request without any
 * network access. Ineligible operations (recording, presentation, session),
 * headed/authenticated/guarded runs and non-loopback URLs resolve to Chromium
 * here, so callers never contact the Blood endpoint for them.
 */
export function autoBloodEligibility(request: BrowserEngineRequest): AutoEligibility {
  const requested = request.engine ?? 'auto';
  // auto: conservative promotion - discovery/preview only, clean inputs only.
  if (
    request.operation === 'record' ||
    request.operation === 'present' ||
    request.operation === 'session'
  ) {
    return {
      candidate: false,
      resolved: {
        engine: 'chromium',
        requested,
        reason: `auto keeps ${request.operation} on Chromium until Blood recording is qualified`,
      },
    };
  }
  if (
    request.headed ||
    request.storageState ||
    request.noSideEffects ||
    (request.allowRequests?.length ?? 0) > 0
  ) {
    return {
      candidate: false,
      resolved: {
        engine: 'chromium',
        requested,
        reason: 'auto keeps headed, authenticated or mutation-guarded runs on Chromium',
      },
    };
  }
  try {
    const cdpUrl = normalizeBloodCdpUrl(request.bloodCdpUrl ?? defaultBloodCdpUrl());
    return { candidate: true, cdpUrl };
  } catch (error) {
    return {
      candidate: false,
      resolved: {
        engine: 'chromium',
        requested,
        reason: `auto keeps Chromium: ${error instanceof Error ? error.message : String(error)}`,
      },
    };
  }
}

function selectAutoBrowserEngine(
  request: BrowserEngineRequest,
  bloodReachable: boolean | null,
): ResolvedBrowserEngine {
  const requested = request.engine ?? 'auto';
  const eligibility = autoBloodEligibility(request);
  if (!eligibility.candidate) return eligibility.resolved;
  if (bloodReachable !== true) {
    return {
      engine: 'chromium',
      requested,
      reason: `Blood CDP endpoint ${eligibility.cdpUrl} is not reachable`,
    };
  }
  return {
    engine: 'blood',
    requested,
    cdpUrl: eligibility.cdpUrl,
    reason: 'auto: reachable Blood endpoint for a qualified operation',
  };
}

/**
 * Pure selection step. `bloodReachable` is consulted only for `auto`;
 * pass null when the caller has not probed (auto then stays on Chromium).
 */
export function selectBrowserEngine(
  request: BrowserEngineRequest,
  bloodReachable: boolean | null,
): ResolvedBrowserEngine {
  const requested = request.engine ?? 'chromium';
  if (requested === 'chromium') {
    return { engine: 'chromium', requested, reason: 'default qualified engine' };
  }
  if (requested === 'blood') {
    assertBloodAllowed(request);
    const cdpUrl = normalizeBloodCdpUrl(request.bloodCdpUrl ?? defaultBloodCdpUrl());
    return { engine: 'blood', requested, cdpUrl, reason: 'explicitly requested' };
  }
  return selectAutoBrowserEngine(request, bloodReachable);
}

export interface BloodProbeResult {
  reachable: boolean;
  cdpUrl: string;
  browserVersion?: string | undefined;
  userAgent?: string | undefined;
  error?: string | undefined;
}

/** Ask a Blood CDP endpoint for its version document; never throws. */
export async function probeBloodEngine(
  cdpUrl: string = defaultBloodCdpUrl(),
  timeoutMs = 1_500,
): Promise<BloodProbeResult> {
  let base: string;
  try {
    base = normalizeBloodCdpUrl(cdpUrl);
  } catch (error) {
    return {
      reachable: false,
      cdpUrl,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  try {
    const response = await fetch(`${base}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { reachable: false, cdpUrl, error: `HTTP ${response.status}` };
    const body = (await response.json()) as { Browser?: unknown; 'User-Agent'?: unknown };
    return {
      reachable: true,
      cdpUrl,
      browserVersion: typeof body.Browser === 'string' ? body.Browser : undefined,
      userAgent: typeof body['User-Agent'] === 'string' ? body['User-Agent'] : undefined,
    };
  } catch (error) {
    return {
      reachable: false,
      cdpUrl,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function resolveBrowserEngine(
  request: BrowserEngineRequest,
): Promise<ResolvedBrowserEngine> {
  const requested = request.engine ?? 'chromium';
  if (requested !== 'auto') return selectBrowserEngine(request, null);
  // Eligibility and loopback validation come first: an operation that can never
  // use Blood (or a non-loopback URL) must not open a socket to the endpoint.
  const eligibility = autoBloodEligibility(request);
  if (!eligibility.candidate) return eligibility.resolved;
  const probe = await probeBloodEngine(eligibility.cdpUrl);
  return selectAutoBrowserEngine(request, probe.reachable);
}

export interface LaunchedBrowser {
  browser: Browser;
  engine: ResolvedBrowserEngine;
}

/**
 * Launch (Chromium) or attach (Blood over CDP) for an engine decision that is
 * already resolved; performs no extra probe and no fallback.
 */
export async function launchResolvedBrowser(
  engine: ResolvedBrowserEngine,
  headless: boolean,
): Promise<Browser> {
  if (engine.engine === 'chromium') return chromium.launch({ headless });
  const cdpUrl = engine.cdpUrl ?? defaultBloodCdpUrl();
  try {
    return await chromium.connectOverCDP(cdpUrl);
  } catch (error) {
    throw new BrowserEngineError(
      `Could not connect to Blood Browser at ${cdpUrl}: ${error instanceof Error ? error.message : String(error)}. ` +
        'Start it on loopback first (in WSL2 or Docker on Windows): blood-browser serve --cdp --port=9222. ' +
        'Journey does not fall back when --engine blood was explicit; use --engine auto or chromium to continue without it.',
    );
  }
}

/**
 * Launch (Chromium) or attach (Blood over CDP) the selected engine.
 * An explicit Blood request that cannot connect is an error, never a
 * silent Chromium fallback; only `auto` falls back, by selecting
 * Chromium before this point.
 */
export async function launchJourneyBrowser(options: {
  headless: boolean;
  request: BrowserEngineRequest;
}): Promise<LaunchedBrowser> {
  const engine = await resolveBrowserEngine({
    ...options.request,
    headed: options.request.headed ?? !options.headless,
  });
  return { browser: await launchResolvedBrowser(engine, options.headless), engine };
}
