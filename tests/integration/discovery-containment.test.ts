import { createServer, type Server } from 'node:http';
import { discover } from '@journey/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Discovery must stay on its starting origin even when the application
 * redirects: the crawl is read-only and its result is fed to the planner, so
 * content from another origin must never enter the application map.
 */

let aServer: Server;
let bServer: Server;
let aOrigin: string;
let bOrigin: string;
let bHits = 0;

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No server address.');
  return address.port;
};

beforeAll(async () => {
  const a = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<h1>Start</h1>
         <a href="/redirect">Away</a>
         <a href="/safe">Safe</a>`,
      );
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: `${bOrigin}/secret` }).end();
    } else if (req.url === '/safe') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Safe page</h1>');
    } else {
      res.writeHead(404).end('Not found');
    }
  });
  const b = createServer((_req, res) => {
    bHits += 1;
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>OTHER ORIGIN SECRET</h1>');
  });
  aOrigin = `http://127.0.0.1:${await listen(a)}`;
  bOrigin = `http://127.0.0.1:${await listen(b)}`;
  aServer = a;
  bServer = b;
});

afterAll(async () => {
  await new Promise<void>((resolve) => aServer.close(() => resolve()));
  await new Promise<void>((resolve) => bServer.close(() => resolve()));
});

describe('discovery containment', () => {
  it('does not follow a redirect to another origin', async () => {
    const result = await discover(`${aOrigin}/start`, {
      maxPages: 10,
      maxDepth: 2,
      timeoutMs: 45_000,
      headless: true,
    });
    expect(bHits).toBe(0);
    expect(result.pages.every((page) => page.url.startsWith(aOrigin))).toBe(true);
    expect(result.pages.some((page) => page.url === `${aOrigin}/safe`)).toBe(true);
  }, 120_000);
});
