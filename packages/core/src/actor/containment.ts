/**
 * Navigation and request guards - keeps a demonstration inside its approved
 * origins and, when opted in, prevents state-changing application requests.
 *
 * Playwright routing intercepts the first request of a navigation, but
 * Chromium follows redirects inside the network stack, so the routing handler
 * never sees the redirected hop (verified against Playwright 1.65: a
 * same-origin URL redirecting elsewhere reached the other origin despite a
 * route that aborted every unapproved navigation request). The guard therefore
 * answers approved navigations itself with `route.fetch({ maxRedirects: 0 })`
 * and inspects the Location header before the browser can request the next
 * hop. An approved redirect is served as a tiny same-origin trampoline page,
 * so the next hop is an ordinary navigation request that the guard inspects
 * again - the browser never follows a redirect on its own.
 *
 * Only main-frame navigations are restricted. Subresources, embedded frames
 * and WebSockets are left alone; the boundaries are documented in SECURITY.md.
 * Journey deliberately does not work around Chromium's Local Network Access
 * check: intercepted documents have no address space, so cross-origin requests
 * to loopback or private hosts may be refused by the browser itself.
 *
 * The opt-in no-side-effects guard runs in the SAME route handler, before the
 * navigation guard, so no two handlers compete for a request. It aborts a
 * state-changing request to an approved origin, records a redacted summary
 * (method, origin and path only - never query, body or headers) and aborts the
 * handle's signal so the run stops fail-closed. It is a request heuristic, not
 * a sandbox: GET side effects, WebSockets and traffic outside Chromium are
 * outside it.
 *
 * Allowlisted mutations are fetched with `route.fetch({ maxRedirects: 0 })`
 * so Chromium cannot follow a redirect internally: a 307/308 redirect of a
 * non-GET request is blocked fail-closed and recorded as the redirected target.
 *
 * Known limitations:
 * - A 307/308 redirect to a non-GET request is refused fail-closed, for normal
 *   navigations and allowlisted mutations alike; the trampoline cannot preserve
 *   a request body, and silently changing the method would be worse.
 * - Multiple Set-Cookie headers on one redirect are forwarded joined by a
 *   newline; Playwright splits them again when fulfilling.
 * - The mutation guard does not inspect request bodies, headers, WebSockets,
 *   GET side effects or traffic outside the approved application origins.
 */
import type { BrowserContext, Page, Request, Route } from 'playwright';
import {
  parseRequestAllowlist,
  SideEffectBlockedError,
  type BlockedMutation,
  type RequestSummary,
  type SideEffectGuardReport,
} from '../safety/index.js';
import { stripFragment } from '../url.js';

export interface NavigationGuardOptions {
  approvedOrigins: ReadonlySet<string>;
  /** Called with the URL that was refused, for progress reporting. */
  onBlocked?: ((url: string) => void) | undefined;
}

export interface RequestGuardOptions extends NavigationGuardOptions {
  /** Opt-in: block non-safe requests to approved origins and stop fail-closed. */
  noSideEffects?: boolean | undefined;
  /** Explicit `METHOD origin/path` entries, with `*` wildcards in the path. */
  allowRequests?: readonly string[] | undefined;
}

export interface RequestGuardHandle {
  /** True when the no-side-effects guard is active. */
  readonly enabled: boolean;
  /** Every blocked mutation, in the order the guard saw it. */
  readonly blockedRequests: readonly BlockedMutation[];
  /** Every request explicitly allowed by the allowlist, in order. */
  readonly allowlistedRequests: readonly RequestSummary[];
  /** Aborted when the first unallowlisted state-changing request is blocked. */
  readonly signal: AbortSignal;
  /** The manifest report, or undefined when the guard is off. */
  report(): SideEffectGuardReport | undefined;
  /** A fresh error for the blocked mutations, or undefined when none occurred. */
  error(): SideEffectBlockedError | undefined;
  /** Throw the guard error when a mutation was blocked. */
  throwIfBlocked(): void;
}

/** Redirect statuses a browser follows automatically. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Statuses that require the original method and body to be replayed. */
const METHOD_PRESERVING_STATUSES = new Set([307, 308]);
/** Upper bound for one chain of same-origin redirects, so loops terminate. */
const MAX_REDIRECT_HOPS = 10;
/** Methods that do not change server state by HTTP semantics. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

interface ChainState {
  /** URL the trampoline asked for; the next request should be for this URL. */
  expectedUrl: string;
  hops: number;
}

/**
 * Install the navigation guard and, when `noSideEffects` is true, the mutation
 * guard in one Playwright route handler. All requests pass through this one
 * chain; a blocked mutation is aborted before the navigation guard sees it.
 */
export async function installRequestGuards(
  context: BrowserContext,
  options: RequestGuardOptions,
): Promise<RequestGuardHandle> {
  const allowedRequests = parseRequestAllowlist(options.allowRequests ?? []);
  const enabled = options.noSideEffects === true;
  const chains = new WeakMap<Page, ChainState>();
  const controller = new AbortController();
  const blockedRequests: BlockedMutation[] = [];
  const allowlistedRequests: RequestSummary[] = [];
  const recordBlockedMutation = (summary: BlockedMutation): void => {
    blockedRequests.push(summary);
    controller.abort();
  };

  const handle: RequestGuardHandle = {
    enabled,
    blockedRequests,
    allowlistedRequests,
    signal: controller.signal,
    report() {
      if (!enabled) return undefined;
      return {
        policy: 'no-side-effects',
        outcome: blockedRequests.length > 0 ? 'blocked' : 'passed',
        blockedRequests: [...blockedRequests],
        allowlistedRequests: [...allowlistedRequests],
      };
    },
    error() {
      return blockedRequests.length > 0 ? new SideEffectBlockedError(blockedRequests) : undefined;
    },
    throwIfBlocked() {
      if (blockedRequests.length > 0) throw new SideEffectBlockedError(blockedRequests);
    },
  };

  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      let url: URL | undefined;
      try {
        url = new URL(request.url());
      } catch {
        url = undefined;
      }

      if (enabled && url !== undefined && options.approvedOrigins.has(url.origin)) {
        const method = request.method().toUpperCase();
        const resourceType: string = request.resourceType();
        const mutationCandidate = !SAFE_METHODS.has(method) || resourceType === 'ping';
        if (mutationCandidate) {
          const summary: BlockedMutation = {
            method,
            origin: url.origin,
            path: url.pathname,
          };
          const allowed = allowedRequests.some(
            (entry) =>
              entry.method === method &&
              entry.origin === url.origin &&
              entry.pathRegex.test(url.pathname),
          );
          if (allowed) {
            allowlistedRequests.push(summary);
            const isMainFrameNavigation =
              request.isNavigationRequest() && request.frame().parentFrame() === null;
            if (!isMainFrameNavigation) {
              await handleAllowlistedMutation(route, request, url, recordBlockedMutation);
              return;
            }
            // Main-frame navigations keep the navigation guard's redirect
            // inspection; a non-GET 307/308 there is recorded fail-closed too.
          } else {
            recordBlockedMutation(summary);
            await route.abort('blockedbyclient').catch(() => {});
            return;
          }
        }
      }

      await handleRoute(route, options, chains, enabled ? recordBlockedMutation : undefined);
    } catch {
      // The context may close while a request is in flight; nothing to do then.
      await route.abort('blockedbyclient').catch(() => {});
    }
  });

  return handle;
}

/**
 * Navigation-only entry point kept for callers and tests that do not use the
 * no-side-effects option. It uses the same single route chain as the full
 * guard so the two never register competing handlers.
 */
export async function installNavigationGuard(
  context: BrowserContext,
  options: NavigationGuardOptions,
): Promise<void> {
  await installRequestGuards(context, options);
}

/**
 * Fetch one allowlisted state-changing request without letting Chromium follow
 * redirects internally. A method-preserving 307/308 redirect is refused
 * fail-closed: the redirected target is recorded as a blocked mutation and the
 * guard signal aborts the run before any write reaches that target. Other
 * responses (including 301/302/303, which become GET) are returned to the page.
 */
async function handleAllowlistedMutation(
  route: Route,
  request: Request,
  url: URL,
  recordBlockedMutation: (summary: BlockedMutation) => void,
): Promise<void> {
  let response;
  try {
    response = await route.fetch({ maxRedirects: 0 });
  } catch {
    await route.abort('blockedbyclient').catch(() => {});
    return;
  }
  if (METHOD_PRESERVING_STATUSES.has(response.status())) {
    const location = response.headers()['location'];
    let target: URL | undefined;
    try {
      target = location === undefined ? undefined : new URL(location, url);
    } catch {
      target = undefined;
    }
    recordBlockedMutation({
      method: request.method().toUpperCase(),
      origin: target?.origin ?? url.origin,
      path: target?.pathname ?? url.pathname,
    });
    await route.abort('blockedbyclient').catch(() => {});
    return;
  }
  await route.fulfill({ response }).catch(() => {});
}

async function handleRoute(
  route: Route,
  options: NavigationGuardOptions,
  chains: WeakMap<Page, ChainState>,
  onBlockedMutation?: ((summary: BlockedMutation) => void) | undefined,
): Promise<void> {
  const request = route.request();
  if (!request.isNavigationRequest() || request.frame().parentFrame() !== null) {
    await route.continue();
    return;
  }

  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    await route.abort('blockedbyclient');
    return;
  }

  if (!options.approvedOrigins.has(url.origin)) {
    options.onBlocked?.(url.href);
    await route.abort('blockedbyclient');
    return;
  }

  let response;
  try {
    response = await route.fetch({ maxRedirects: 0 });
  } catch {
    await route.abort('blockedbyclient');
    return;
  }

  const location = response.headers()['location'];
  if (!location || !REDIRECT_STATUSES.has(response.status())) {
    chains.delete(request.frame().page());
    await route.fulfill({ response });
    return;
  }

  // A 307/308 asks the client to repeat the exact method and body. Record the
  // blocked target before any other refusal, so cross-origin and invalid
  // method-preserving redirects fail closed through the mutation guard too.
  const methodPreservingNonGet =
    METHOD_PRESERVING_STATUSES.has(response.status()) && request.method() !== 'GET';
  let target: URL;
  try {
    target = new URL(location, url);
  } catch {
    if (methodPreservingNonGet) {
      onBlockedMutation?.({
        method: request.method().toUpperCase(),
        origin: url.origin,
        path: url.pathname,
      });
    }
    options.onBlocked?.(location);
    await blockRedirect(route, 'The redirect target is not a valid URL.');
    return;
  }

  if (methodPreservingNonGet) {
    onBlockedMutation?.({
      method: request.method().toUpperCase(),
      origin: target.origin,
      path: target.pathname,
    });
  }

  if (!options.approvedOrigins.has(target.origin)) {
    options.onBlocked?.(target.href);
    await blockRedirect(route, 'The redirect leaves this demonstration\u2019s approved origins.');
    return;
  }

  // The trampoline is a plain GET navigation, so a method-preserving redirect
  // of a non-GET request is refused rather than converting it into a different
  // request.
  if (methodPreservingNonGet) {
    options.onBlocked?.(target.href);
    await blockRedirect(
      route,
      `Journey cannot preserve a ${request.method()} request across this redirect (HTTP ${response.status()}).`,
    );
    return;
  }

  // A redirect that only adds a fragment can never make progress: fragments
  // are not sent to the server, so the same URL is requested again. A real
  // browser loops here too; refuse it instead of leaving a trampoline page.
  if (stripFragment(target.href) === stripFragment(url.href)) {
    options.onBlocked?.(target.href);
    await blockRedirect(route, 'The redirect points back to the same URL.');
    return;
  }

  // Refuse a chain that never ends, and a trampoline that redirects to itself.
  // Chromium strips fragments from request URLs, so the comparison ignores them
  // too - otherwise a redirect that only adds a fragment would reset the count.
  const page = request.frame().page();
  const previous = chains.get(page);
  const continues =
    previous !== undefined && stripFragment(previous.expectedUrl) === stripFragment(url.href);
  const hops = continues ? previous.hops + 1 : 1;
  if (hops > MAX_REDIRECT_HOPS) {
    options.onBlocked?.(target.href);
    await blockRedirect(route, 'The redirect chain does not end.');
    return;
  }
  chains.set(page, { expectedUrl: target.href, hops });

  // Forward cookies set on the redirect itself: the trampoline response is
  // served from the same origin, so the browser stores them as it would have.
  const setCookies = response
    .headersArray()
    .filter((header) => header.name.toLowerCase() === 'set-cookie')
    .map((header) => header.value);
  // JSON.stringify alone would let a Location containing "</script>" close
  // the script element; escaping "<" keeps the URL inert inside the document.
  const targetHref = JSON.stringify(target.href).replace(/</g, '\\u003c');

  await route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    headers: setCookies.length > 0 ? { 'set-cookie': setCookies.join('\n') } : {},
    body: `<!doctype html><meta charset="utf-8"><title>Redirecting</title><script>location.replace(${targetHref})</script>`,
  });
}

async function blockRedirect(route: Route, reason: string): Promise<void> {
  await route.fulfill({
    status: 403,
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><meta charset="utf-8"><title>Blocked by Journey</title><h1>Redirect blocked</h1><p>${reason}</p>`,
  });
}
