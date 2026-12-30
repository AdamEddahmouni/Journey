import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDemoProject,
  DEMO_FIXTURE_DIR,
  DEMO_HOST,
  DEMO_PATH,
  DEMO_SIZE_BUDGET_BYTES,
  fixtureSizeBytes,
  loadDemoTemplate,
  startDemoServer,
} from './demo.js';
import { createProgram } from './index.js';

const repository = fileURLToPath(new URL('../../..', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

async function run(args: string[]): Promise<void> {
  await createProgram().parseAsync(['node', 'journey', ...args]);
}

describe('bundled Signal demo fixture', () => {
  it('stays under its documented size budget', () => {
    expect(DEMO_FIXTURE_DIR.endsWith('/signal/')).toBe(true);
    const bytes = fixtureSizeBytes();
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(DEMO_SIZE_BUDGET_BYTES);
  });

  it('stays in sync with the site and Studio copies', () => {
    for (const name of ['index.html', 'demo.journey.json']) {
      const bundled = readFileSync(join(DEMO_FIXTURE_DIR, name), 'utf8');
      expect(bundled, `site/signal/${name}`).toBe(
        readFileSync(join(repository, 'site', 'signal', name), 'utf8'),
      );
      expect(bundled, `apps/studio/assets/signal/${name}`).toBe(
        readFileSync(join(repository, 'apps', 'studio', 'assets', 'signal', name), 'utf8'),
      );
    }
  });
});

describe('bundled Signal demo template', () => {
  it('points navigation steps and the target at the temporary server', () => {
    const template = loadDemoTemplate();
    const project = buildDemoProject(template, 'http://127.0.0.1:45123/signal/');
    expect(project.target.url).toBe('http://127.0.0.1:45123/signal/');
    for (const step of project.steps) {
      if (step.action === 'navigate') {
        expect(step.url.startsWith('http://127.0.0.1:45123/signal/')).toBe(true);
      }
    }
    expect(project.steps.filter((step) => step.action !== 'navigate')).toEqual(
      template.steps.filter((step) => step.action !== 'navigate'),
    );
  });

  it('maps nested fixture paths and rejects non-http or malformed server URLs', () => {
    const template = loadDemoTemplate();
    const nested = {
      ...template,
      steps: [
        { id: 'step-001', action: 'navigate' as const, url: 'http://example.test/signal/deep?x=1' },
      ],
    };
    expect(buildDemoProject(nested, 'http://127.0.0.1:45123/signal/').steps[0]).toMatchObject({
      url: 'http://127.0.0.1:45123/signal/deep?x=1',
    });
    expect(() => buildDemoProject(template, 'https://127.0.0.1:45123/signal/')).toThrow(
      /must use http/,
    );
    expect(() => buildDemoProject(template, 'not a url')).toThrow(/not valid/);
  });
});

describe('bundled Signal demo server', () => {
  it('serves the page and project file on loopback and closes cleanly', async () => {
    const server = await startDemoServer();
    const base = `http://${DEMO_HOST}:${server.port}`;
    try {
      expect(server.url).toBe(`${base}${DEMO_PATH}`);
      expect(server.port).toBeGreaterThan(0);

      const page = await fetch(server.url, { headers: { connection: 'close' } });
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toMatch(/text\/html/);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await page.text()).toContain('Signal');

      const alias = await fetch(`${base}/signal/index.html`, {
        headers: { connection: 'close' },
      });
      expect(alias.status).toBe(200);

      const project = await fetch(`${base}/signal/demo.journey.json`, {
        headers: { connection: 'close' },
      });
      expect(project.status).toBe(200);
      expect(project.headers.get('content-type')).toMatch(/application\/json/);
      expect((await project.json()) as { name: string }).toMatchObject({ name: 'Signal audience' });

      for (const redirectPath of ['/', '/signal']) {
        const redirect = await fetch(`${base}${redirectPath}`, {
          redirect: 'manual',
          headers: { connection: 'close' },
        });
        expect(redirect.status).toBe(302);
        expect(redirect.headers.get('location')).toBe(DEMO_PATH);
      }

      const head = await fetch(server.url, { method: 'HEAD', headers: { connection: 'close' } });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');

      const post = await fetch(server.url, { method: 'POST', headers: { connection: 'close' } });
      expect(post.status).toBe(405);
      expect(post.headers.get('allow')).toBe('GET, HEAD');

      for (const missingPath of ['/nope', '/package.json', '/signal/../package.json']) {
        const missing = await fetch(`${base}${missingPath}`, {
          headers: { connection: 'close' },
        });
        expect(missing.status, missingPath).toBe(404);
      }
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
    await new Promise<void>((resolve) => blocker.listen(0, DEMO_HOST, resolve));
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

  it('rejects a port outside 0-65535', async () => {
    await expect(startDemoServer({ port: 70000 })).rejects.toThrow(/between 0 and 65535/);
    await expect(startDemoServer({ port: -1 })).rejects.toThrow(/between 0 and 65535/);
    await expect(startDemoServer({ port: 1.5 })).rejects.toThrow(/between 0 and 65535/);
  });

  it('fails clearly when the fixture is missing', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'journey-demo-empty-'));
    dirs.push(empty);
    await expect(startDemoServer({ fixtureDir: empty })).rejects.toThrow(
      /bundled Signal fixture is missing/,
    );
  });
});

describe('journey demo command wiring', () => {
  it('rejects invalid port values before starting a server', async () => {
    await expect(run(['demo', '--port', 'abc'])).rejects.toThrow(/--port must be an integer/);
    await expect(run(['demo', '--serve', '--port', '70000'])).rejects.toThrow(
      /--port must be an integer/,
    );
    await expect(run(['demo', '--port', '1.5'])).rejects.toThrow(/--port must be an integer/);
  });

  it('refuses --ci only for the long-running serve mode', async () => {
    await expect(run(['demo', '--serve', '--ci'])).rejects.toThrow(
      /"journey demo --serve" is a long-running server; --ci does not apply to it/,
    );
  });

  it('documents the recording options and the serve mode in help and CLI reference', () => {
    const program = createProgram();
    const demo = program.commands.find((command) => command.name() === 'demo');
    expect(demo).toBeDefined();
    const help = demo?.helpInformation() ?? '';
    for (const option of [
      '--out <dir>',
      '--pace <pace>',
      '--theme <theme>',
      '--headed',
      '--no-export',
      '--port <port>',
      '--serve',
      '--no-open',
    ]) {
      expect(help, option).toContain(option);
    }
    expect(program.commands.map((command) => command.name())).toContain('demo');

    const reference = readFileSync(join(repository, 'docs/usage/cli-reference.md'), 'utf8');
    expect(reference).toContain('## `demo`');
    expect(reference).toContain('journey demo [options]');
    expect(reference).toContain('--serve');
  });
});
