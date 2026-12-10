import { createServer, type Server } from 'node:http';
import { installNavigationGuard, previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { chromium, type Browser, type BrowserContext } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Regression suite for origin containment (J010-S3).
 *
 * Two controlled origins with request counters prove that prohibited
 * navigations never reach the second origin - an assertion that only fails
 * after the request arrived would not be proof of preventive enforcement.
 * The chained-redirect case is the important one: Playwright does not route
 * the follow-up hop of a redirect chain, so the guard must never hand the
 * browser a redirect it has not inspected.
 */

let aServer: Server;
let bServer: Server;
let aOrigin: string;
let bOrigin: string;
let bHits = 0;
let browser: Browser;

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No server address.');
  return address.port;
};

beforeAll(async () => {
  const a = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: `${bOrigin}/goal` }).end();
    } else if (req.url === '/redirect-same') {
      res.writeHead(302, { location: `${aOrigin}/landed` }).end();
    } else if (req.url === '/redirect-chain') {
      res.writeHead(302, { location: `${aOrigin}/redirect-chain-next` }).end();
    } else if (req.url === '/redirect-chain-next') {
      res.writeHead(302, { location: `${bOrigin}/goal` }).end();
    } else if (req.url === '/redirect-loop') {
      res.writeHead(302, { location: `${aOrigin}/redirect-loop` }).end();
    } else if (req.url === '/redirect-fragment-loop') {
      res.writeHead(302, { location: `${aOrigin}/redirect-fragment-loop#again` }).end();
    } else if (req.url === '/cookie-redirect') {
      res
        .writeHead(302, [
          ['set-cookie', 'first=one; Path=/'],
          ['set-cookie', 'second=two; Path=/'],
          ['location', `${aOrigin}/landed`],
        ])
        .end();
    } else if (req.url === '/post-page') {
      res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<form id="form" method="post" action="${aOrigin}/post-307">
                 <button id="submit307">307</button></form>
               <form id="form302" method="post" action="${aOrigin}/post-302">
                 <button id="submit302">302</button></form>`);
    } else if (req.url === '/post-307') {
      res.writeHead(307, { location: `${aOrigin}/landed` }).end();
    } else if (req.url === '/post-302') {
      res.writeHead(302, { location: `${aOrigin}/landed` }).end();
    } else if (req.url === '/first') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>FIRST PAGE</h1>');
    } else if (req.url === '/landed') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>LANDED SAME ORIGIN</h1>');
    } else if (req.url === '/embedded') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>EMBEDDED SAME ORIGIN</h1>');
    } else if (req.url === '/assets') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<link rel="stylesheet" href="/style.css">
         <script src="/x.js"></script>
         <h1 id="styled">Assets page</h1>`,
      );
    } else if (req.url === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css' }).end('#styled { color: rgb(255, 0, 0); }');
    } else if (req.url === '/x.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.__loaded = 1;');
    } else if (req.url === '/frame') {
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<iframe src="/embedded"></iframe><h1>Frame host</h1>`);
    } else if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<h1>A page</h1>
         <a id="link" href="${bOrigin}/goal">external</a>
         <button id="popup" onclick="window.open('${bOrigin}/goal')">popup</button>
         <button id="script" onclick="location.href='${bOrigin}/goal'">script</button>
         <form id="form" action="${bOrigin}/goal"><button id="submit">submit</button></form>`,
      );
    } else if (req.url === '/meta') {
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<meta http-equiv="refresh" content="0;url=${bOrigin}/goal"><h1>Meta</h1>`);
    } else {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>A page</h1>');
    }
  });
  const b = createServer((_req, res) => {
    bHits += 1;
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>UNAUTHORIZED ORIGIN</h1>');
  });
  aOrigin = `http://127.0.0.1:${await listen(a)}`;
  bOrigin = `http://127.0.0.1:${await listen(b)}`;
  aServer = a;
  bServer = b;
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser.close();
  await new Promise<void>((resolve) => aServer.close(() => resolve()));
  await new Promise<void>((resolve) => bServer.close(() => resolve()));
});

beforeEach(() => {
  bHits = 0;
});

const guardedContext = async (): Promise<BrowserContext> => {
  const context = await browser.newContext();
  await installNavigationGuard(context, { approvedOrigins: new Set([aOrigin]) });
  return context;
};

describe('navigation guard', () => {
  it('blocks a cross-origin redirect before the request is sent', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/redirect`, { timeout: 5_000 }).catch(() => {});
      expect(await page.textContent('h1')).toBe('Redirect blocked');
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('blocks a chained redirect that leaves the origin on a later hop', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/redirect-chain`, { timeout: 5_000 }).catch(() => {});
      expect(await page.textContent('h1')).toBe('Redirect blocked');
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('terminates a redirect loop instead of following it forever', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/redirect-loop`, { timeout: 10_000 }).catch(() => {});
      expect(await page.textContent('h1')).toBe('Redirect blocked');
    } finally {
      await context.close();
    }
  });

  it('terminates a redirect loop whose Location only adds a fragment', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/redirect-fragment-loop`, { timeout: 10_000 }).catch(() => {});
      expect(await page.textContent('h1')).toBe('Redirect blocked');
    } finally {
      await context.close();
    }
  }, 30_000);

  it('blocks click-triggered navigation', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/page`);
      await page.click('#link', { timeout: 3_000 }).catch(() => {});
      expect(page.url()).not.toContain(bOrigin);
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('blocks form-triggered navigation', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/page`);
      await page.click('#submit', { timeout: 3_000 }).catch(() => {});
      expect(page.url()).not.toContain(bOrigin);
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('blocks script-triggered navigation', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/page`);
      await page.click('#script', { timeout: 3_000 }).catch(() => {});
      expect(page.url()).not.toContain(bOrigin);
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('blocks meta-refresh navigation', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/meta`, { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(500);
      expect(page.url()).not.toContain(bOrigin);
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('blocks popup navigation', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/page`);
      const popup = context.waitForEvent('page', { timeout: 5_000 });
      await page.click('#popup', { timeout: 3_000 });
      // The popup must actually have been opened, or the test would pass
      // even without any guard (e.g. if a popup blocker suppressed it).
      expect(await popup).toBeDefined();
      await page.waitForTimeout(300);
      expect(bHits).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('allows a same-origin redirect and keeps the final URL', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/redirect-same`);
      expect(page.url()).toBe(`${aOrigin}/landed`);
      expect(await page.textContent('h1')).toBe('LANDED SAME ORIGIN');
    } finally {
      await context.close();
    }
  });

  it('keeps one history entry for an approved redirect', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/first`);
      await page.goto(`${aOrigin}/redirect-same`);
      expect(page.url()).toBe(`${aOrigin}/landed`);
      await page.goBack();
      // One back step returns to the page before the redirect, not to a
      // trampoline document in between.
      expect(page.url()).toBe(`${aOrigin}/first`);
    } finally {
      await context.close();
    }
  });

  it('forwards cookies set on an approved redirect', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/cookie-redirect`);
      expect(page.url()).toBe(`${aOrigin}/landed`);
      const cookies = await page.evaluate(() => document.cookie);
      expect(cookies).toContain('first=one');
      expect(cookies).toContain('second=two');
    } finally {
      await context.close();
    }
  });

  it('refuses a 307 redirect of a POST instead of changing its method', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/post-page`);
      await page.click('#submit307');
      expect(await page.textContent('h1')).toBe('Redirect blocked');
      expect(await page.textContent('p')).toMatch(/cannot preserve a POST request/);
    } finally {
      await context.close();
    }
  });

  it('follows a 302 redirect of a POST as a GET', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/post-page`);
      await page.click('#submit302');
      await page.waitForURL(`${aOrigin}/landed`);
      expect(page.url()).toBe(`${aOrigin}/landed`);
      expect(await page.textContent('h1')).toBe('LANDED SAME ORIGIN');
    } finally {
      await context.close();
    }
  });

  it('keeps same-origin subresources working after a guarded navigation', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/assets`);
      await page.waitForFunction(() => (window as unknown as { __loaded?: number }).__loaded === 1);
      expect(
        await page.evaluate(() => getComputedStyle(document.querySelector('#styled')!).color),
      ).toBe('rgb(255, 0, 0)');
    } finally {
      await context.close();
    }
  });

  it('does not interfere with embedded frames', async () => {
    const context = await guardedContext();
    try {
      const page = await context.newPage();
      await page.goto(`${aOrigin}/frame`);
      expect(await page.frames()[1]?.textContent('h1')).toBe('EMBEDDED SAME ORIGIN');
    } finally {
      await context.close();
    }
  });
});

describe('preview wiring', () => {
  it('stops a project at a cross-origin redirect', async () => {
    const project: JourneyProject = {
      schemaVersion: 1,
      name: 'redirect containment',
      target: { url: `${aOrigin}/` },
      presentation: {
        width: 1920,
        height: 1080,
        fps: 30,
        theme: 'dark',
        motion: 'smooth',
      },
      steps: [
        { id: 'step-001', action: 'navigate', url: `${aOrigin}/redirect` },
        {
          id: 'step-002',
          action: 'assert',
          target: { strategy: 'heading', name: 'Redirect blocked' },
        },
      ],
    };
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
    expect(bHits).toBe(0);
  }, 60_000);
});
