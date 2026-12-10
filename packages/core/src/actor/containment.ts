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
 * and WebSockets are left alone; the boundaries are documented in SECURITY.md.
 * Journey deliberately does not work around Chromium's Local Network Access
 * check: intercepted documents have no address space, so cross-origin requests
 * to loopback or private hosts may be refused by the browser itself.
 *
 * Known limitations:
 * - A 307/308 redirect to a non-GET request is refused: the trampoline cannot
 *   preserve a request body, and silently changing the method would be worse.
 * - Multiple Set-Cookie headers on one redirect are forwarded joined by a
 *   newline; Playwright splits them again when fulfilling.
 */
import type { BrowserContext, Page, Route } from 'playwright';

export interface NavigationGuardOptions {
  approvedOrigins: ReadonlySet<string>;
  /** Called with the URL that was refused, for progress reporting. */
  onBlocked?: ((url: string) => void) | undefined;
}

/** Redirect statuses a browser follows automatically. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Statuses that require the original method and body to be replayed. */
const METHOD_PRESERVING_STATUSES = new Set([307, 308]);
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

  let target: URL;
  try {
    target = new URL(location, url);
  } catch {
    options.onBlocked?.(location);
    await blockRedirect(route, 'The redirect target is not a valid URL.');
    return;
  }

  if (!options.approvedOrigins.has(target.origin)) {
    options.onBlocked?.(target.href);
    await blockRedirect(route, 'The redirect leaves this demonstration\u2019s approved origins.');
    return;
  }

  // A 307/308 asks the client to repeat the exact method and body. The
  // trampoline is a plain GET navigation, so anything else is refused rather
  // than silently converted into a different request.
  if (METHOD_PRESERVING_STATUSES.has(response.status()) && request.method() !== 'GET') {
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
  if (withoutFragment(target.href) === withoutFragment(url.href)) {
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
    previous !== undefined && withoutFragment(previous.expectedUrl) === withoutFragment(url.href);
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

function withoutFragment(href: string): string {
  const parsed = new URL(href);
  parsed.hash = '';
  return parsed.href;
}
