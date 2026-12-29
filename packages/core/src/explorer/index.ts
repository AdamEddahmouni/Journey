/**
 * Explorer - bounded application discovery.
 *
 * Inspects a running web application through its DOM, accessible elements,
 * visible content and navigation structure, and returns a semantic map for
 * the Director. Discovery is inspection-first: it never submits forms or
 * clicks destructive controls.
 *
 * This entrypoint sets up the browser and guarded context, then delegates:
 * `traversal.ts` walks same-origin pages, `page-identity.ts` inspects a page
 * and resolves control identity, `observation.ts` models views and menus and
 * runs opt-in probing, and `budgets.ts` enforces the shared run budget.
 */

import { chromium } from 'playwright';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import { newJourneyContext, requestGuardFor } from '../browser.js';
import { parseRequestAllowlist } from '../safety/index.js';
import { DiscoveryBudget } from './budgets.js';
import { traverseApplication } from './traversal.js';
import { DEFAULT_EXPLORER_OPTIONS, type DiscoveryResult, type ExplorerOptions } from './types.js';

export * from './types.js';

// Control identity lives in `identity.ts`; re-exported for existing importers.
export { elementKey } from '../identity.js';

/**
 * Inspect an application starting from `url`, staying on the same origin and
 * within the configured page, depth and time bounds. Never interacts with the
 * page beyond reading it.
 */
export async function discover(
  url: string,
  options: ExplorerOptions = DEFAULT_EXPLORER_OPTIONS,
): Promise<DiscoveryResult> {
  const startUrl = new URL(url).toString();
  const origin = new URL(startUrl).origin;
  const budget = new DiscoveryBudget(options.timeoutMs);
  options.signal?.throwIfAborted();
  parseRequestAllowlist(options.allowRequests ?? []);
  const browser = await chromium.launch({ headless: options.headless });

  try {
    const context = await newJourneyContext(browser, {
      viewport: APPLICATION_VIEWPORT,
      storageState: options.storageState,
      // Discovery is read-only and same-origin by contract: a redirect must
      // not carry the crawl to another origin, and the opt-in side-effect
      // guard applies to discovery pages too.
      guard: {
        approvedOrigins: new Set([origin]),
        noSideEffects: options.noSideEffects,
        allowRequests: options.allowRequests,
      },
    });
    const guard = requestGuardFor(context);
    const page = await context.newPage();
    const { pages, diagnostics } = await traverseApplication({
      page,
      guard,
      startUrl,
      origin,
      options,
      budget,
    });
    return { startUrl, pages, diagnostics };
  } finally {
    await browser.close();
  }
}
