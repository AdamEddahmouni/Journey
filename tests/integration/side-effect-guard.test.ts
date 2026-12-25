import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_EXPLORER_OPTIONS,
  discover,
  previewProject,
  recordProject,
  SideEffectBlockedError,
  type RunManifest,
} from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeServer, listenOnLoopback, startRouteServer } from '../helpers/fixture-server.js';

const presentation: JourneyProject['presentation'] = {
  width: 1_280,
  height: 720,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

let server: Server;
let externalServer: Server;
let origin: string;
let externalOrigin: string;
let writes = 0;
let allowedWrites = 0;
let beacons = 0;
let bootWrites = 0;
let redirects = 0;
let externalHits = 0;
let pageHtml = '';
const dirs: string[] = [];

beforeAll(async () => {
  ({ server: externalServer, origin: externalOrigin } = await startRouteServer({
    '/': (_request, response) => {
      externalHits += 1;
      response.writeHead(200, { 'content-type': 'text/html' }).end('<h1>External</h1>');
    },
  }));
  pageHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Side-effect probe</title></head>
<body>
  <button id="save">Save</button>
  <button id="beacon">Ping</button>
  <button id="allowed">Allowlisted save</button>
  <button id="put">Update one</button>
  <button id="patch">Update two</button>
  <button id="delete">Update three</button>
  <button id="redirect307">Redirect 307</button>
  <button id="redirect308">Redirect 308</button>
  <a href="${externalOrigin}/">External</a>
  <p id="result">idle</p>
  <script>
    document.getElementById('save').addEventListener('click', async () => {
      try {
        const response = await fetch('/api/save?token=secret-query-token', {
          method: 'POST',
          headers: { authorization: 'Bearer secret-header' },
          body: 'secret-body',
        });
        document.getElementById('result').textContent = response.ok ? 'saved' : 'refused';
      } catch {
        document.getElementById('result').textContent = 'blocked';
      }
    });
    document.getElementById('beacon').addEventListener('click', () => {
      navigator.sendBeacon('/api/beacon?token=beacon-secret', 'beacon-body');
    });
    document.getElementById('allowed').addEventListener('click', async () => {
      try {
        const response = await fetch('/api/allowed?token=allowed-secret', {
          method: 'POST',
          body: 'allowed-body',
        });
        document.getElementById('result').textContent = response.ok ? 'allowed' : 'refused';
      } catch {
        document.getElementById('result').textContent = 'blocked';
      }
    });
    for (const [id, method] of [['put', 'PUT'], ['patch', 'PATCH'], ['delete', 'DELETE']]) {
      document.getElementById(id).addEventListener('click', () => {
        fetch('/api/save', { method, body: 'method-body' }).catch(() => {});
      });
    }
    document.getElementById('redirect307').addEventListener('click', () => {
      fetch('/api/redir', { method: 'POST', body: 'redirect-body' }).catch(() => {});
    });
    document.getElementById('redirect308').addEventListener('click', () => {
      fetch('/api/redir308', { method: 'POST', body: 'redirect-body' }).catch(() => {});
    });
  </script>
</body></html>`;
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (
      request.method === 'POST' &&
      (url.pathname === '/api/redir' || url.pathname === '/api/redir308')
    ) {
      redirects += 1;
      response
        .writeHead(url.pathname === '/api/redir308' ? 308 : 307, { location: '/api/save' })
        .end();
      return;
    }
    if (
      request.method === 'POST' &&
      (url.pathname === '/api/redir-cross' || url.pathname === '/api/redir-cross308')
    ) {
      redirects += 1;
      response
        .writeHead(url.pathname === '/api/redir-cross308' ? 308 : 307, {
          location: `${externalOrigin}/target`,
        })
        .end();
      return;
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method ?? '')) {
      if (url.pathname === '/api/allowed' && request.method === 'POST') allowedWrites += 1;
      else if (url.pathname === '/api/beacon') beacons += 1;
      else if (url.pathname === '/api/boot') bootWrites += 1;
      else writes += 1;
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (url.pathname === '/boot') {
      response.writeHead(200, { 'content-type': 'text/html' })
        .end(`<!doctype html><title>Boot</title><h1>Boot</h1>
          <script>fetch('/api/boot?token=boot-secret', { method: 'POST', body: 'boot' });</script>`);
      return;
    }
    if (url.pathname === '/form') {
      response
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><form method="POST" action="/api/allowed"><button type="submit">Save form</button></form>',
        );
      return;
    }
    if (url.pathname === '/delayed') {
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
        <button id="go">Run delayed</button>
        <script>document.getElementById('go').onclick = () => {
          setTimeout(() => fetch('/api/save', { method: 'POST', body: 'later' }).catch(() => {}), 300);
        };</script>`);
      return;
    }
    if (url.pathname === '/form-cross' || url.pathname === '/form-cross308') {
      const action = url.pathname === '/form-cross308' ? '/api/redir-cross308' : '/api/redir-cross';
      response
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          `<!doctype html><form method="POST" action="${action}"><button type="submit">Save cross form</button></form>`,
        );
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(pageHtml);
  });
  origin = `http://127.0.0.1:${await listenOnLoopback(server)}`;
});

afterAll(async () => {
  await closeServer(server);
  await closeServer(externalServer);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  writes = 0;
  allowedWrites = 0;
  beacons = 0;
  bootWrites = 0;
  redirects = 0;
  externalHits = 0;
});

function project(steps: JourneyStep[]): JourneyProject {
  return {
    schemaVersion: 1,
    name: 'Side-effect guard probe',
    target: { url: `${origin}/` },
    presentation,
    steps,
  };
}

function clickProject(button: string): JourneyProject {
  return project([
    { id: 'step-1', action: 'navigate', url: `${origin}/` },
    {
      id: 'step-2',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: button },
    },
    { id: 'step-3', action: 'wait', durationMs: 400 },
  ]);
}

describe('no-side-effects mode (#64)', () => {
  it('stays off by default and lets an ordinary interaction write', async () => {
    await previewProject(clickProject('Save'), { headed: false });
    expect(writes).toBe(1);
  }, 120_000);

  it('blocks a POST, fails closed, and keeps query, body and headers out of the error', async () => {
    let caught: unknown;
    try {
      await previewProject(clickProject('Save'), { headed: false, noSideEffects: true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SideEffectBlockedError);
    expect(writes).toBe(0);
    const error = caught as SideEffectBlockedError;
    expect(error.blockedRequests).toEqual([{ method: 'POST', origin, path: '/api/save' }]);
    expect(error.message).toContain(`POST ${origin}/api/save`);
    expect(error.message).not.toContain('secret-query-token');
    expect(error.message).not.toContain('secret-header');
    expect(error.message).not.toContain('secret-body');
  }, 120_000);

  it('blocks a sendBeacon request and leaves the server state unchanged', async () => {
    await expect(
      previewProject(clickProject('Ping'), { headed: false, noSideEffects: true }),
    ).rejects.toBeInstanceOf(SideEffectBlockedError);
    expect(beacons).toBe(0);
  }, 120_000);

  it('allows an explicitly allowlisted method and path wildcard and reports it', async () => {
    const result = await previewProject(clickProject('Allowlisted save'), {
      headed: false,
      noSideEffects: true,
      allowRequests: [`POST ${origin}/api/allow*`],
    });
    expect(allowedWrites).toBe(1);
    expect(result.guard).toMatchObject({
      policy: 'no-side-effects',
      outcome: 'passed',
      blockedRequests: [],
      allowlistedRequests: [{ method: 'POST', origin, path: '/api/allowed' }],
    });
  }, 120_000);

  it('blocks PUT, PATCH and DELETE requests with no server write', async () => {
    for (const [button, method] of [
      ['Update one', 'PUT'],
      ['Update two', 'PATCH'],
      ['Update three', 'DELETE'],
    ] as const) {
      let caught: unknown;
      try {
        await previewProject(clickProject(button), { headed: false, noSideEffects: true });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SideEffectBlockedError);
      expect((caught as SideEffectBlockedError).blockedRequests).toEqual([
        { method, origin, path: '/api/save' },
      ]);
      expect(writes).toBe(0);
    }
  }, 120_000);

  it('fails closed when an allowlisted POST redirects 307 or 308 to an unallowlisted target', async () => {
    for (const [button, path] of [
      ['Redirect 307', '/api/redir'],
      ['Redirect 308', '/api/redir308'],
    ] as const) {
      writes = 0;
      redirects = 0;
      let caught: unknown;
      try {
        await previewProject(clickProject(button), {
          headed: false,
          noSideEffects: true,
          allowRequests: [`POST ${origin}${path}`],
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SideEffectBlockedError);
      expect((caught as SideEffectBlockedError).blockedRequests).toEqual([
        { method: 'POST', origin, path: '/api/save' },
      ]);
      expect(redirects).toBe(1);
      expect(writes).toBe(0);
    }
  }, 120_000);

  it('fails closed when an allowlisted main-frame form POST redirects 307 or 308 to another origin', async () => {
    for (const [pagePath, apiPath] of [
      ['/form-cross', '/api/redir-cross'],
      ['/form-cross308', '/api/redir-cross308'],
    ] as const) {
      writes = 0;
      redirects = 0;
      externalHits = 0;
      let caught: unknown;
      try {
        await previewProject(
          project([
            { id: 'step-1', action: 'navigate', url: `${origin}${pagePath}` },
            {
              id: 'step-2',
              action: 'click',
              target: { strategy: 'role', role: 'button', name: 'Save cross form' },
            },
            { id: 'step-3', action: 'wait', durationMs: 300 },
          ]),
          {
            headed: false,
            noSideEffects: true,
            allowRequests: [`POST ${origin}${apiPath}`],
          },
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SideEffectBlockedError);
      expect((caught as SideEffectBlockedError).blockedRequests).toEqual([
        { method: 'POST', origin: externalOrigin, path: '/target' },
      ]);
      expect(redirects).toBe(1);
      expect(externalHits).toBe(0);
    }
  }, 120_000);

  it('allows an allowlisted main-frame form POST', async () => {
    const result = await previewProject(
      project([
        { id: 'step-1', action: 'navigate', url: `${origin}/form` },
        {
          id: 'step-2',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Save form' },
        },
        { id: 'step-3', action: 'wait', durationMs: 300 },
      ]),
      {
        headed: false,
        noSideEffects: true,
        allowRequests: [`POST ${origin}/api/allowed`],
      },
    );
    expect(allowedWrites).toBe(1);
    expect(result.guard).toMatchObject({
      policy: 'no-side-effects',
      outcome: 'passed',
      blockedRequests: [],
      allowlistedRequests: [{ method: 'POST', origin, path: '/api/allowed' }],
    });
  }, 120_000);

  it('keeps the navigation guard active while the side-effect guard is on', async () => {
    await expect(
      previewProject(
        project([
          { id: 'step-1', action: 'navigate', url: `${origin}/` },
          {
            id: 'step-2',
            action: 'click',
            target: { strategy: 'role', role: 'link', name: 'External' },
          },
        ]),
        { headed: false, noSideEffects: true },
      ),
    ).resolves.toBeTruthy();
    expect(externalHits).toBe(0);
  }, 120_000);

  it('fails a recording closed and writes a redacted guard report in the manifest', async () => {
    const out = mkdtempSync(join(tmpdir(), 'journey-side-effects-'));
    dirs.push(out);
    await expect(
      recordProject(clickProject('Save'), {
        outputDir: out,
        headed: false,
        skipExport: true,
        noSideEffects: true,
      }),
    ).rejects.toBeInstanceOf(SideEffectBlockedError);
    expect(writes).toBe(0);
    const runDir = join(out, readdirSync(out)[0] ?? '');
    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as RunManifest;
    expect(manifest.status).toBe('failed');
    expect(manifest.failureStage).toBe('guard');
    expect(manifest.guard).toMatchObject({
      policy: 'no-side-effects',
      outcome: 'blocked',
      blockedRequests: [{ method: 'POST', origin, path: '/api/save' }],
      allowlistedRequests: [],
    });
    expect(JSON.stringify(manifest)).not.toContain('secret-query-token');
    expect(JSON.stringify(manifest)).not.toContain('secret-header');
    expect(JSON.stringify(manifest)).not.toContain('secret-body');
  }, 120_000);

  it('writes a passed guard report with allowlisted requests on a recorded run', async () => {
    const out = mkdtempSync(join(tmpdir(), 'journey-side-effects-'));
    dirs.push(out);
    const run = await recordProject(clickProject('Allowlisted save'), {
      outputDir: out,
      headed: false,
      skipExport: true,
      noSideEffects: true,
      allowRequests: [`POST ${origin}/api/allowed`],
    });
    expect(allowedWrites).toBe(1);
    expect(run.guard).toMatchObject({
      policy: 'no-side-effects',
      outcome: 'passed',
      blockedRequests: [],
      allowlistedRequests: [{ method: 'POST', origin, path: '/api/allowed' }],
    });
    const manifest = JSON.parse(readFileSync(join(run.runDir, 'run.json'), 'utf8')) as RunManifest;
    expect(manifest.status).toBe('captured');
    expect(manifest.guard).toEqual(run.guard);
  }, 120_000);

  it('stops a presentation fail-closed on a blocked request', async () => {
    const { presentProject } = await import('@journey/core');
    await expect(
      presentProject(clickProject('Save'), {
        headed: false,
        noSideEffects: true,
        requestAdvance: async () => 'advance',
      }),
    ).rejects.toBeInstanceOf(SideEffectBlockedError);
    expect(writes).toBe(0);
  }, 120_000);

  it('does not hide a blocked request when a presentation stops while paused', async () => {
    const { presentProject } = await import('@journey/core');
    await expect(
      presentProject(
        project([
          { id: 'step-1', action: 'navigate', url: `${origin}/delayed` },
          {
            id: 'step-2',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Run delayed' },
          },
          { id: 'step-3', action: 'wait', durationMs: 100 },
        ]),
        {
          headed: false,
          noSideEffects: true,
          requestAdvance: async (info) => {
            if (info.index === 3) {
              await new Promise((resolve) => setTimeout(resolve, 900));
              return 'stop';
            }
            return 'advance';
          },
        },
      ),
    ).rejects.toBeInstanceOf(SideEffectBlockedError);
    expect(writes).toBe(0);
  }, 120_000);

  it('applies the guard to discovery pages and stops the crawl', async () => {
    await expect(
      discover(`${origin}/boot`, {
        ...DEFAULT_EXPLORER_OPTIONS,
        timeoutMs: 8_000,
        noSideEffects: true,
      }),
    ).rejects.toBeInstanceOf(SideEffectBlockedError);
    expect(bootWrites).toBe(0);
  }, 120_000);
});
