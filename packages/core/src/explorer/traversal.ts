/**
 * Same-origin traversal for the Explorer.
 *
 * Walks the bounded page queue, loads each page through the guarded browser
 * context, settles and inspects it, models its views, optionally probes safe
 * controls, and collects links for later depths. The entrypoint owns browser
 * setup; this module owns the crawl loop and its bounded accounting.
 */

import type { Page } from 'playwright';
import type { RequestGuardHandle } from '../actor/containment.js';
import { isPotentiallyDestructive, isPotentiallyDestructiveUrl } from '../safety/index.js';
import { stripFragment } from '../url.js';
import { discoveryStopReason, type DiscoveryBudget } from './budgets.js';
import { extractPage, settlePage } from './page-identity.js';
import { extractStateModel, probeViews } from './observation.js';
import type { DiscoveredPage, DiscoveryDiagnostics, ExplorerOptions } from './types.js';

interface TraversalInput {
  page: Page;
  guard: RequestGuardHandle | undefined;
  startUrl: string;
  origin: string;
  options: ExplorerOptions;
  budget: DiscoveryBudget;
}

interface TraversalOutcome {
  pages: DiscoveredPage[];
  diagnostics: DiscoveryDiagnostics;
}

/** Run the bounded crawl until the queue, page limit, time or signal stops it. */
export async function traverseApplication(input: TraversalInput): Promise<TraversalOutcome> {
  const { page, guard, startUrl, origin, options, budget } = input;
  const queue: Array<{ url: string; depth: number; parent: string | null }> = [
    { url: startUrl, depth: 0, parent: null },
  ];
  const seen = new Set<string>();
  const queued = new Set<string>([startUrl]);
  const pages: DiscoveredPage[] = [];
  let depthLimitReached = false;
  let pagesSkipped = 0;
  let linksDiscovered = 0;
  let linksQueued = 0;
  let linksFiltered = 0;
  let inaccessibleViews = 0;
  let inaccessibleHidden = 0;
  let probes: DiscoveryDiagnostics['probes'] | undefined;
  const unsupported = new Set<string>();

  while (queue.length > 0 && pages.length < options.maxPages && !budget.expired()) {
    options.signal?.throwIfAborted();
    const next = queue.shift();
    if (!next || seen.has(next.url)) continue;
    seen.add(next.url);

    try {
      const response = await page.goto(next.url, {
        waitUntil: 'domcontentloaded',
        timeout: budget.navigationTimeoutMs(),
      });
      guard?.throwIfBlocked();
      if (response && !response.ok()) {
        pagesSkipped += 1;
        continue;
      }
      await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
      guard?.throwIfBlocked();

      const { dynamic, settleMs } = await settlePage(
        page,
        budget.settleBudgetMs(options.settleMaxMs),
      );
      guard?.throwIfBlocked();

      const resolvedUrl = stripFragment(page.url());
      // A redirect may have normalised the URL: do not crawl the same
      // resolved page twice under two spellings.
      seen.add(resolvedUrl);
      if (pages.some((candidate) => candidate.url === resolvedUrl)) {
        pagesSkipped += 1;
        continue;
      }
      const info = await extractPage(page, budget);
      guard?.throwIfBlocked();
      const state = await extractStateModel(page, resolvedUrl, info.elements);
      guard?.throwIfBlocked();

      for (const view of state.views) {
        if (view.active || view.control) continue;
        inaccessibleViews += 1;
        unsupported.add(`view "${view.name}" is inactive and no control was found`);
      }
      for (const element of info.elements) {
        if (!element.hidden || element.view || element.requires) continue;
        inaccessibleHidden += 1;
        unsupported.add(`"${element.role} ${element.name}" is hidden with no known prerequisite`);
      }
      for (const transition of state.transitions) {
        const control = info.elements.find(
          (element) =>
            element.role === transition.control.role && element.name === transition.control.name,
        );
        if (control && !control.targetable) {
          unsupported.add(
            `control "${transition.control.name}" (${transition.control.role}) cannot be resolved as a target`,
          );
        }
      }

      // A link is only followed when every available signal says it is safe:
      // its full in-page label, its URL, and the resolved element identity.
      // A truncated accessible name cannot be proven safe, so it is skipped.
      const unsafeHrefs = new Set(
        info.elements
          .filter((element) => element.href && (element.sensitive || element.nameTruncated))
          .map((element) => element.href as string),
      );
      linksDiscovered += info.links.length;
      const links = info.links
        .filter(
          (link) =>
            !isPotentiallyDestructive(link.name) &&
            !isPotentiallyDestructiveUrl(link.href) &&
            !unsafeHrefs.has(link.href),
        )
        .map((link) => stripFragment(link.href))
        .filter((link) => new URL(link).origin === origin && !seen.has(link));
      linksFiltered += info.links.length - links.length;

      if (options.maxProbesPerPage && options.maxProbesPerPage > 0) {
        const probing = await probeViews(
          page,
          resolvedUrl,
          state.transitions,
          options.maxProbesPerPage,
          budget,
          options.signal,
          info.elements,
        );
        guard?.throwIfBlocked();
        // Probing returns quietly when cancelled; the run as a whole must
        // still reject instead of handing back a partial map.
        options.signal?.throwIfAborted();
        probes ??= { attempted: 0, observed: 0, restored: 0, failedRestore: 0 };
        probes.attempted += probing.attempted;
        probes.observed += probing.observed;
        probes.restored += probing.restored;
        probes.failedRestore += probing.failedRestore;
        // Navigation revealed only by safe interaction joins the normal
        // same-origin queue. Links pass the same label and URL filters.
        const discovered = [
          ...probing.revealedLinks.map((link) => ({
            href: stripFragment(link.href),
            name: link.name,
          })),
          ...(probing.revealedRoute
            ? [{ href: stripFragment(probing.revealedRoute), name: '' }]
            : []),
        ];
        for (const extra of discovered) {
          if (new URL(extra.href).origin !== origin) continue;
          if (isPotentiallyDestructive(extra.name) || isPotentiallyDestructiveUrl(extra.href))
            continue;
          if (seen.has(extra.href) || links.includes(extra.href)) continue;
          links.push(extra.href);
        }
      }

      pages.push({
        url: resolvedUrl,
        parentUrl: next.parent,
        depth: next.depth,
        title: info.title,
        headings: info.headings,
        headingDetails: info.headingDetails,
        landmarks: info.landmarks,
        elements: info.elements,
        links: [...new Set(links)],
        sections: state.sections,
        views: state.views,
        transitions: state.transitions,
        featureGroups: state.featureGroups,
        dynamic,
        settleMs,
        viewport: info.viewport,
      });

      if (next.depth < options.maxDepth) {
        for (const link of links) {
          queued.add(link);
          queue.push({ url: link, depth: next.depth + 1, parent: resolvedUrl });
          linksQueued += 1;
        }
      } else if (links.some((link) => !queued.has(link))) {
        // At the depth bound, an unqueued same-origin link is a page that a
        // larger --max-depth would have reached.
        depthLimitReached = true;
      }
    } catch {
      // A guard block or cancellation is not a page failure: it must
      // propagate instead of returning a partial map that planning would
      // happily use.
      guard?.throwIfBlocked();
      options.signal?.throwIfAborted();
      pagesSkipped += 1;
    }
  }

  const stopReason = discoveryStopReason({
    cancelled: Boolean(options.signal?.aborted),
    pagesVisited: pages.length,
    maxPages: options.maxPages,
    queued: queue.length,
    expired: budget.expired(),
    depthLimitReached,
  });
  return {
    pages,
    diagnostics: {
      elapsedMs: budget.elapsedMs,
      pagesVisited: pages.length,
      pagesSkipped,
      linksDiscovered,
      linksQueued,
      linksFiltered,
      stopReason,
      limits: {
        maxPages: options.maxPages,
        maxDepth: options.maxDepth,
        timeoutMs: options.timeoutMs,
      },
      ...(probes ? { probes } : {}),
      inaccessible: {
        viewsWithoutControl: inaccessibleViews,
        hiddenElementsWithoutPrerequisite: inaccessibleHidden,
      },
      unsupportedInteractions: [...unsupported].slice(0, 40),
    },
  };
}
