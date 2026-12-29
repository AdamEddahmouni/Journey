/**
 * The bundled Signal sample used by `journey demo`.
 *
 * The fixture lives inside the CLI package (apps/cli/demo/signal, shipped as
 * cli/demo/signal in the npm package) so `journey demo` works from a source
 * checkout and from an installed package with no extra download. The server
 * binds loopback on an ephemeral port unless the caller picks one, and the
 * caller always closes it when the recording ends or fails.
 */

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProject, type JourneyProject } from '@journey/protocol';

/** Resolves to apps/cli/demo/signal from both src/ and dist/. */
export const DEMO_FIXTURE_DIR = fileURLToPath(new URL('../demo/signal/', import.meta.url));

/** The fixture is intentionally tiny; keep it under this documented budget. */
export const DEMO_SIZE_BUDGET_BYTES = 20 * 1024;

export const DEMO_FIXTURE_FILES = ['index.html', 'demo.journey.json'] as const;

/** The path the fixture app is mounted at on the temporary server. */
export const DEMO_PATH = '/signal/';

export function fixtureSizeBytes(fixtureDir: string = DEMO_FIXTURE_DIR): number {
  return DEMO_FIXTURE_FILES.reduce(
    (total, name) => total + statSync(join(fixtureDir, name)).size,
    0,
  );
}

/** Load the bundled project template; fails clearly if the fixture is missing. */
export function loadDemoTemplate(fixtureDir: string = DEMO_FIXTURE_DIR): JourneyProject {
  const projectPath = join(fixtureDir, 'demo.journey.json');
  const indexPath = join(fixtureDir, 'index.html');
  if (!existsSync(projectPath) || !existsSync(indexPath)) {
    throw new Error(
      `The bundled Signal fixture is missing from ${fixtureDir}. Reinstall journey-demo or run from a complete source checkout.`,
    );
  }
  return parseProject(JSON.parse(readFileSync(projectPath, 'utf8')));
}

/**
 * Point the template at the temporary server. Only navigate steps are
 * rewritten; every other step keeps its exact target and timing.
 */
export function buildDemoProject(template: JourneyProject, baseUrl: string): JourneyProject {
  const base = new URL(baseUrl);
  if (base.protocol !== 'http:') {
    throw new Error(`The demo server URL must use http, got "${baseUrl}".`);
  }
  const root = `${base.origin}${DEMO_PATH}`;
  const steps = template.steps.map((step) => {
    if (step.action !== 'navigate') return step;
    let pathname = DEMO_PATH;
    try {
      pathname = new URL(step.url).pathname;
    } catch {
      // A malformed template URL falls back to the mounted fixture root.
    }
    const relative = pathname.startsWith(DEMO_PATH)
      ? pathname.slice(DEMO_PATH.length)
      : pathname === '/signal'
        ? ''
        : DEMO_PATH.slice(1);
    return { ...step, url: `${root}${relative}` };
  });
  return parseProject({
    ...template,
    target: { ...template.target, url: root },
    steps,
  });
}

export interface DemoServer {
  /** The application root, e.g. http://127.0.0.1:54321/signal/. */
  url: string;
  port: number;
  /** Idempotent: closes open connections and resolves when the server stops. */
  close: () => Promise<void>;
}

export interface DemoServerOptions {
  fixtureDir?: string | undefined;
  /** Port to bind; omit or pass 0 for a collision-free ephemeral port. */
  port?: number | undefined;
  host?: string | undefined;
}

/** Serve the bundled Signal page on loopback for the duration of a demo run. */
export async function startDemoServer(options: DemoServerOptions = {}): Promise<DemoServer> {
  const fixtureDir = options.fixtureDir ?? DEMO_FIXTURE_DIR;
  const indexPath = join(fixtureDir, 'index.html');
  if (!existsSync(indexPath)) {
    throw new Error(
      `The bundled Signal fixture is missing (${indexPath}). Reinstall journey-demo or run from a complete source checkout.`,
    );
  }
  const html = readFileSync(indexPath);
  const host = options.host ?? '127.0.0.1';

  const server = createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
      response.end('Method not allowed');
      return;
    }
    const pathname = new URL(request.url ?? '/', `http://${host}`).pathname;
    if (pathname === '/' || pathname === '/signal') {
      response.writeHead(302, { location: DEMO_PATH });
      response.end();
      return;
    }
    if (pathname === DEMO_PATH || pathname === `${DEMO_PATH}index.html`) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': html.byteLength,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : html);
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off('listening', onListening);
      rejectListen(
        new Error(
          error.code === 'EADDRINUSE'
            ? `Local port ${options.port ?? 0} is already in use. Omit --port to choose a free port automatically.`
            : `Could not start the local sample server: ${error.message}`,
        ),
      );
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port ?? 0, host);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('The local sample server did not report a listening port.');
  }

  let closed = false;
  const close = (): Promise<void> => {
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise<void>((resolveClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      server.close(() => resolveClose());
      // Keep-alive connections from the browser must not hold the process open.
      server.closeAllConnections?.();
    });
  };

  return { url: `http://${host}:${address.port}${DEMO_PATH}`, port: address.port, close };
}
