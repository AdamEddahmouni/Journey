import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { discover, planDeterministic } from '@journey/core';
import { describe, expect, it } from 'vitest';

const fixtureRoot = resolve('tests/fixtures');
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

async function startFixtureServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const file = normalize(join(fixtureRoot, pathname));
      if (!file.startsWith(fixtureRoot + sep) && file !== fixtureRoot) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      const data = await readFile(file);
      response
        .writeHead(200, {
          'content-type': contentTypes[extname(file)] ?? 'application/octet-stream',
        })
        .end(data);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No server address.');
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

describe('discovery and planning in a real browser', () => {
  it('maps the fixture site and produces an executable plan', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/landing/`, {
        maxPages: 10,
        maxDepth: 2,
        timeoutMs: 45_000,
        headless: true,
      });

      expect(discovery.pages.length).toBeGreaterThanOrEqual(2);
      const home = discovery.pages[0];
      expect(home?.title).toContain('Acme Analytics');
      expect(home?.headings).toContain('Features');

      const steps = planDeterministic(discovery);
      expect(steps[0]).toMatchObject({ action: 'navigate' });
      expect(steps.some((step) => step.action === 'scroll')).toBe(true);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  }, 120_000);
});
