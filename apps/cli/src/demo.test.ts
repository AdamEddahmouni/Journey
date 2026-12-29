import { createServer } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { parseProject } from '@journey/protocol';
import { createProgram } from './index.js';
import {
  buildDemoProject,
  DEMO_FIXTURE_DIR,
  DEMO_PATH,
  fixtureSizeBytes,
  loadDemoTemplate,
  startDemoServer,
  DEMO_SIZE_BUDGET_BYTES,
} from './demo.js';

const repository = fileURLToPath(new URL('../../..', import.meta.url));

async function run(args: string[]): Promise<void> {
  await createProgram().parseAsync(['node', 'journey', ...args]);
}

describe('bundled Signal demo fixture', () => {
  it('stays under its documented size budget', () => {
    expect(
      DEMO_FIXTURE_DIR.endsWith(join('apps', 'cli', 'demo', 'signal') + '/') ||
        DEMO_FIXTURE_DIR.endsWith('/signal/'),
    ).toBe(true);
    const bytes = fixtureSizeBytes();
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(DEMO_SIZE_BUDGET_BYTES);
  });

  it('stays in sync with the published site copy', () => {
    const bundled = readFileSync(join(DEMO_FIXTURE_DIR, 'index.html'), 'utf8');
    const site = readFileSync(join(repository, 'site/signal/index.html'), 'utf8');
    expect(bundled).toBe(site);

    const template = loadDemoTemplate();
    const published = parseProject(
      JSON.parse(readFileSync(join(repository, 'site/signal/demo.journey.json'), 'utf8')),
    );
    expect(template.steps.map((step) => step.id)).toEqual(published.steps.map((step) => step.id));
    expect(template.steps.map((step) => step.action)).toEqual(
      published.steps.map((step) => step.action),
    );
  });

  it('points every navigation step at the temporary server', () => {
    const template = loadDemoTemplate();
    const project = buildDemoProject(template, 'http://127.0.0.1:45123/signal/');
    expect(project.target.url).toBe('http://127.0.0.1:45123/signal/');
    for (const step of project.steps) {
      if (step.action === 'navigate') {
        expect(step.url.startsWith('http://127.0.0.1:45123/signal/')).toBe(true);
      }
    }
    // Non-navigation steps keep their exact identity and timing.
    const originalNonNav = template.steps.filter((step) => step.action !== 'navigate');
    const builtNonNav = project.steps.filter((step) => step.action !== 'navigate');
    expect(builtNonNav).toEqual(originalNonNav);
  });

  it('serves the page on loopback and closes cleanly', async () => {
    const server = await startDemoServer();
    try {
      expect(server.url).toBe(`http://127.0.0.1:${server.port}${DEMO_PATH}`);
      const response = await fetch(server.url, { headers: { connection: 'close' } });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('Signal');
      expect(response.headers.get('content-type')).toMatch(/text\/html/);

      const redirect = await fetch(`http://127.0.0.1:${server.port}/signal`, {
        redirect: 'manual',
        headers: { connection: 'close' },
      });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get('location')).toBe(DEMO_PATH);

      const missing = await fetch(`http://127.0.0.1:${server.port}/nope`, {
        headers: { connection: 'close' },
      });
      expect(missing.status).toBe(404);

      const post = await fetch(server.url, {
        method: 'POST',
        headers: { connection: 'close' },
      });
      expect(post.status).toBe(405);
    } finally {
      await server.close();
      // Closing twice is safe.
      await server.close();
    }
    await expect(fetch(server.url)).rejects.toThrow();
  });

  it('picks a different free port for a second server', async () => {
    const first = await startDemoServer();
    const second = await startDemoServer();
    try {
      expect(second.port).not.toBe(first.port);
      expect((await fetch(second.url, { headers: { connection: 'close' } })).status).toBe(200);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('explains a port collision and tells the user to omit --port', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      await expect(startDemoServer({ port })).rejects.toThrow(
        /already in use.*Omit --port to choose a free port automatically/,
      );
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('fails clearly when the fixture is missing', async () => {
    await expect(
      startDemoServer({ fixtureDir: join(repository, 'does-not-exist') }),
    ).rejects.toThrow(/bundled Signal fixture is missing/);
  });
});

describe('journey demo command wiring', () => {
  it('rejects invalid pace, theme and port values before starting a server', async () => {
    await expect(run(['demo', '--pace', 'warp'])).rejects.toThrow(/Unknown pace/);
    await expect(run(['demo', '--theme', 'neon'])).rejects.toThrow(/Unknown theme/);
    await expect(run(['demo', '--port', 'abc'])).rejects.toThrow(/--port must be an integer/);
    await expect(run(['demo', '--port', '70000'])).rejects.toThrow(/between 1 and 65535/);
  });

  it('stops the temporary server when recording fails preflight', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // A path that exists as a file cannot receive a run directory: the
      // preflight fails before any browser starts and the server must close.
      await expect(
        run(['demo', '--out', join(repository, 'package.json'), '--no-export']),
      ).rejects.toThrow(/Preflight failed before recording/);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('documents the demo command in the CLI reference', () => {
    const reference = readFileSync(join(repository, 'docs/usage/cli-reference.md'), 'utf8');
    expect(reference).toContain('## `demo`');
    expect(reference).toContain('journey demo [options]');
    expect(existsSync(join(DEMO_FIXTURE_DIR, 'demo.journey.json'))).toBe(true);
  });
});
