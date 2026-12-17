import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newJourneyContext } from '@journey/core';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, listenOnLoopback } from '../helpers/fixture-server.js';

/**
 * Behavioral evidence for the context every automated Journey path shares:
 * service workers are blocked, downloads never reach disk, contexts do not
 * share storage, a session file is the only way storage enters one, and
 * closing a context releases it.
 */

let server: Server;
let origin: string;
let browser: Browser;
let directory: string;

const viewport = { width: 800, height: 600 };

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'journey-context-'));
  server = createServer((request, response) => {
    const send = (body: string, type = 'text/html'): void => {
      response.writeHead(200, { 'content-type': type }).end(body);
    };
    switch (request.url) {
      case '/sw':
        send(
          '<!doctype html><body><script>navigator.serviceWorker.register("/sw.js").then(() => { document.body.dataset.state = "registered"; }, (error) => { document.body.dataset.state = "blocked"; document.body.dataset.error = error.name; });</script></body>',
        );
        break;
      case '/sw.js':
        send(
          'self.addEventListener("install", () => self.skipWaiting()); self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim())); self.addEventListener("fetch", (event) => { if (new URL(event.request.url).pathname === "/ping") event.respondWith(new Response("from-sw")); });',
          'text/javascript',
        );
        break;
      case '/ping':
        send('from-server', 'text/plain');
        break;
      case '/download':
        send('<a id="file" download="probe.txt" href="data:text/plain,hello">file</a>');
        break;
      case '/write':
        send(
          '<!doctype html><body><script>document.cookie = "probe=1; path=/"; localStorage.setItem("probe", "1");</script></body>',
        );
        break;
      case '/read':
        send('<!doctype html><body>read</body>');
        break;
      default:
        response.writeHead(404).end();
    }
  });
  origin = `http://127.0.0.1:${await listenOnLoopback(server)}`;
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser.close();
  await closeServer(server);
  rmSync(directory, { recursive: true, force: true });
});

describe('shared browser context', () => {
  it('keeps service workers from installing or intercepting requests', async () => {
    const context = await newJourneyContext(browser, { viewport });
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/sw`);
      await page.waitForFunction(() => document.body.dataset.state !== undefined);
      // `register()` still resolves - Playwright blocks the worker itself -
      // but no registration survives, nothing controls the page, and a fetch
      // the worker would answer reaches the server instead.
      expect(await page.locator('body').getAttribute('data-state')).toBe('registered');
      await page.waitForTimeout(500);
      expect(
        await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
      ).toBe(0);
      expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
      expect(await page.evaluate(() => fetch('/ping').then((response) => response.text()))).toBe(
        'from-server',
      );
    } finally {
      await context.close();
    }
  });

  it('never stores a download on disk', async () => {
    const context = await newJourneyContext(browser, { viewport });
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/download`);
      const download = page.waitForEvent('download');
      await page.click('#file');
      // Playwright still reports the download, but with downloads disabled
      // there is no path: nothing was written.
      await expect((await download).path()).rejects.toThrow(/acceptDownloads/);
    } finally {
      await context.close();
    }
  });

  it('does not share cookies or local storage between contexts', async () => {
    const first = await newJourneyContext(browser, { viewport });
    const second = await newJourneyContext(browser, { viewport });
    try {
      const writer = await first.newPage();
      await writer.goto(`${origin}/write`);
      expect(await writer.evaluate(() => document.cookie)).toContain('probe=1');
      expect(await writer.evaluate(() => localStorage.getItem('probe'))).toBe('1');

      // The second context exists at the same time and sees none of it.
      const reader = await second.newPage();
      await reader.goto(`${origin}/read`);
      expect(await reader.evaluate(() => document.cookie)).not.toContain('probe=1');
      expect(await reader.evaluate(() => localStorage.getItem('probe'))).toBeNull();
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('injects storage only when an explicit session file is passed', async () => {
    const sessionFile = join(directory, 'session.json');
    writeFileSync(
      sessionFile,
      JSON.stringify({
        cookies: [
          {
            name: 'authorized',
            value: 'yes',
            domain: '127.0.0.1',
            path: '/',
            expires: -1,
            httpOnly: false,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [],
      }),
    );

    const withSession = await newJourneyContext(browser, { viewport, storageState: sessionFile });
    const withoutSession = await newJourneyContext(browser, { viewport });
    try {
      const authorized = await withSession.newPage();
      await authorized.goto(`${origin}/read`);
      expect(await authorized.evaluate(() => document.cookie)).toContain('authorized=yes');

      const anonymous = await withoutSession.newPage();
      await anonymous.goto(`${origin}/read`);
      expect(await anonymous.evaluate(() => document.cookie)).not.toContain('authorized=yes');
    } finally {
      await withSession.close();
      await withoutSession.close();
    }
  });

  it('releases a context on close', async () => {
    const context = await newJourneyContext(browser, { viewport });
    expect(browser.contexts()).toContain(context);
    await context.close();
    expect(browser.contexts()).not.toContain(context);
  });
});
