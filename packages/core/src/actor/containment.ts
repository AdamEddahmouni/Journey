/**
 * Navigation containment - keeps a demonstration inside its approved origins.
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
 * and WebSockets are left alone so ordinary applications keep working; the
 * boundaries are documented in SECURITY.md.
 *
 * Known limitations:
 * - A 307/308 redirect that must preserve a POST body loses that body when the
 *   trampoline re-navigates with GET (302/303 semantics are preserved).
 * - Multiple Set-Cookie headers on one redirect are forwarded joined by a
 *   newline, which Chromium accepts today.
 * - Responses fetched through the local-network workaround below are
 *   buffered, so a streaming response from a cross-origin local host would
 *   not be delivered incrementally.
 */
import type { BrowserContext, Page, Request, Route } from 'playwright';

export interface NavigationGuardOptions {
  approvedOrigins: ReadonlySet<string>;
  /** Called with the URL that was refused, for progress reporting. */
  onBlocked?: ((url: string) => void) | undefined;
}

/** Redirect statuses a browser follows automatically. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Upper bound for one chain of same-origin redirects, so loops terminate. */
const MAX_REDIRECT_HOPS = 10;

interface ChainState {
  /** URL the trampoline asked for; the next request should be for this URL. */
  expectedUrl: string;
  hops: number;
}

export async function installNavigationGuard(
  context: BrowserContext,
  options: NavigationGuardOptions,
): Promise<void> {
  const chains = new WeakMap<Page, ChainState>();

  await context.route('**/*', async (route) => {
    try {
      await handleRoute(route, options, chains);
    } catch {
      // The context may close while a request is in flight; nothing to do then.
      await route.abort('blockedbyclient').catch(() => {});
    }
  });
}

async function handleRoute(
  route: Route,
  options: NavigationGuardOptions,
  chains: WeakMap<Page, ChainState>,
): Promise<void> {
  const request = route.request();
  if (!request.isNavigationRequest() || request.frame().parentFrame() !== null) {
    await continueOrWorkAroundLocalNetwork(route, options);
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

  let target: URL;
  try {
    target = new URL(location, url);
  } catch {
    options.onBlocked?.(location);
    await blockRedirect(route);
    return;
  }

  if (!options.approvedOrigins.has(target.origin)) {
    options.onBlocked?.(target.href);
    await blockRedirect(route);
    return;
  }

  // A redirect that only adds a fragment can never make progress: fragments
  // are not sent to the server, so the same URL is requested again. A real
  // browser loops here too; refuse it instead of leaving a trampoline page.
  if (withoutFragment(target.href) === withoutFragment(url.href)) {
    options.onBlocked?.(target.href);
    await blockRedirect(route);
    return;
  }

  // Refuse a chain that never ends, and a trampoline that redirects to itself.
  // Chromium strips fragments from request URLs, so the comparison ignores them
  // too - otherwise a redirect that only adds a fragment would reset the count.
  const page = request.frame().page();
  const previous = chains.get(page);
  const continues =
    previous !== undefined && withoutFragment(previous.expectedUrl) === withoutFragment(url.href);
  const hops = continues ? previous.hops + 1 : 1;
  if (hops > MAX_REDIRECT_HOPS) {
    options.onBlocked?.(target.href);
    await blockRedirect(route);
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

/**
 * Chromium's Local Network Access check compares the address space of the
 * initiator with the target. A document delivered by `route.fulfill` has no
 * remote address, so Chromium treats it as non-local and refuses its
 * cross-origin requests to loopback and private hosts. Fetching those requests
 * ourselves keeps local development setups (an application on one port calling
 * an API on another) working.
 *
 * This deliberately performs the request from Node, where the browser's check
 * does not apply, so it is scoped as narrowly as possible: only when the
 * initiating document is one of the approved origins, only for loopback and
 * RFC 1918 targets (never link-local, which includes cloud metadata services),
 * and only when the request is cross-origin. Everything else is continued
 * untouched so large and streaming responses keep their native behavior.
 */
async function continueOrWorkAroundLocalNetwork(
  route: Route,
  options: NavigationGuardOptions,
): Promise<void> {
  if (!needsLocalNetworkWorkaround(route.request(), options.approvedOrigins)) {
    await route.continue();
    return;
  }
  try {
    await route.fulfill({ response: await route.fetch() });
  } catch {
    await route.abort('blockedbyclient');
  }
}

function needsLocalNetworkWorkaround(
  request: Request,
  approvedOrigins: ReadonlySet<string>,
): boolean {
  let target: URL;
  let initiator: URL;
  try {
    target = new URL(request.url());
    const frame = request.frame();
    initiator = new URL(
      request.isNavigationRequest() ? (frame.parentFrame()?.url() ?? frame.url()) : frame.url(),
    );
  } catch {
    return false;
  }
  if (!approvedOrigins.has(initiator.origin)) return false;
  if (target.origin === initiator.origin) return false;
  return isLocalNetworkHost(target.hostname);
}

/**
 * Loopback and RFC 1918 hosts, which Local Network Access guards. Link-local
 * (169.254.0.0/16, fe80::/10) and CGNAT (100.64.0.0/10) are deliberately not
 * included: the workaround above must not become a path to metadata services.
 */
function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.includes(':')) {
    return host === '::1' || /^(fc|fd)/.test(host);
  }
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

async function blockRedirect(route: Route): Promise<void> {
  await route.fulfill({
    status: 403,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><meta charset="utf-8"><title>Blocked by Journey</title><h1>Redirect blocked</h1><p>Journey stopped a redirect to an origin outside this demonstration\u2019s approved scope.</p>',
  });
}

function withoutFragment(href: string): string {
  const parsed = new URL(href);
  parsed.hash = '';
  return parsed.href;
}
