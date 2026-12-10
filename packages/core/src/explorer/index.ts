/**
 * Explorer - bounded application discovery.
 *
 * Inspects a running web application through its DOM, accessible elements,
 * visible content and navigation structure, and returns a semantic map for
 * the Director. Discovery is inspection-first: it never submits forms or
 * clicks destructive controls.
 */

import { chromium, type Page } from 'playwright';
import { installNavigationGuard } from '../actor/containment.js';
import { isPotentiallyDestructive } from '../safety/index.js';
import { stripFragment } from '../url.js';

export interface ExplorerOptions {
  /** Maximum number of same-origin pages to visit. */
  maxPages: number;
  /** Maximum navigation depth from the start URL. */
  maxDepth: number;
  /** Overall discovery budget. */
  timeoutMs: number;
  /** Run the browser invisibly. */
  headless: boolean;
}

export const DEFAULT_EXPLORER_OPTIONS: ExplorerOptions = {
  maxPages: 10,
  maxDepth: 2,
  timeoutMs: 60_000,
  headless: true,
};

export interface DiscoveredElement {
  role: string;
  name: string;
  /** True when the element looks sensitive or destructive. */
  sensitive: boolean;
  /** Absolute href for links, otherwise null. */
  href: string | null;
}

export interface DiscoveredPage {
  url: string;
  title: string;
  headings: string[];
  elements: DiscoveredElement[];
  links: string[];
}

export interface DiscoveryResult {
  startUrl: string;
  pages: DiscoveredPage[];
}

interface RawPageInfo {
  title: string;
  headings: string[];
  elements: Array<{ role: string; name: string; href: string | null }>;
  links: Array<{ href: string; name: string }>;
}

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
  const deadline = Date.now() + options.timeoutMs;
  const browser = await chromium.launch({ headless: options.headless });

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // Discovery is read-only and same-origin by contract: a redirect must not
    // carry the crawl to another origin.
    await installNavigationGuard(context, { approvedOrigins: new Set([origin]) });
    const page = await context.newPage();
    const seen = new Set<string>();
    const queue: Array<{ url: string; depth: number }> = [{ url: startUrl, depth: 0 }];
    const pages: DiscoveredPage[] = [];

    while (queue.length > 0 && pages.length < options.maxPages && Date.now() < deadline) {
      const next = queue.shift();
      if (!next || seen.has(next.url)) continue;
      seen.add(next.url);

      try {
        const response = await page.goto(next.url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(1_000, Math.min(15_000, deadline - Date.now())),
        });
        if (response && !response.ok()) continue;
        await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});

        const resolvedUrl = stripFragment(page.url());
        seen.add(resolvedUrl);
        const info = await extractPage(page);
        // Never follow links whose label marks them as consequential: a
        // read-only crawl must not trigger a purchase or deletion through a
        // badly designed GET endpoint.
        const links = info.links
          .filter((link) => !isPotentiallyDestructive(link.name))
          .map((link) => stripFragment(link.href))
          .filter((link) => new URL(link).origin === origin && !seen.has(link));

        pages.push({
          url: resolvedUrl,
          title: info.title,
          headings: info.headings,
          // Sensitivity is decided on the full label; the stored name is
          // shortened only for display and prompts.
          elements: info.elements.map((element) => ({
            ...element,
            name: element.name.slice(0, 120),
            sensitive: isPotentiallyDestructive(element.name),
          })),
          links: [...new Set(links)],
        });

        if (next.depth < options.maxDepth) {
          for (const link of links) {
            queue.push({ url: link, depth: next.depth + 1 });
          }
        }
      } catch {
        // Unreachable or timed-out page: skip it and keep the discovery bounded.
      }
    }

    return { startUrl, pages };
  } finally {
    await browser.close();
  }
}

async function extractPage(page: Page): Promise<RawPageInfo> {
  return page.evaluate(() => {
    const label = (el: Element): string =>
      [el.getAttribute('aria-label'), el.textContent, (el as HTMLInputElement).placeholder]
        .map((part) => (part ?? '').replace(/\s+/g, ' ').trim())
        .find((part) => part.length > 0) ?? '(unlabeled)';

    const roleOf = (el: Element): string => {
      const explicit = el.getAttribute('role');
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === 'a') return 'link';
      if (tag === 'button') return 'button';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input') {
        const type = (el as HTMLInputElement).type;
        return type === 'submit' || type === 'button' ? 'button' : 'textbox';
      }
      return tag;
    };

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter((text) => text.length > 0)
      .slice(0, 40);

    const elements = Array.from(
      document.querySelectorAll(
        'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="tab"]',
      ),
    )
      .slice(0, 100)
      .map((el) => ({
        role: roleOf(el),
        name: label(el),
        href: el instanceof HTMLAnchorElement ? el.href : null,
      }));

    const links = Array.from(document.querySelectorAll('a[href]'))
      .map((anchor) => ({ href: (anchor as HTMLAnchorElement).href, name: label(anchor) }))
      .filter((link) => link.href.startsWith('http'));

    return { title: document.title, headings, elements, links };
  });
}
