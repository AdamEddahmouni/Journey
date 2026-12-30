/**
 * The bundled Signal sample used by `journey demo`.
 *
 * The fixture lives inside the CLI package (apps/cli/demo/signal, shipped as
 * cli/demo/signal in the npm package) so `journey demo` works from a source
 * checkout and from an installed package with no extra download. The server
 * binds 127.0.0.1 on an ephemeral port unless the caller picks one, and the
 * caller always closes it when the recording ends, fails or the serve mode
 * stops.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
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

/** Loopback only: the sample is never exposed to the network. */
export const DEMO_HOST = '127.0.0.1';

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
 * Point the template at the temporary server. Only navigate steps and the
 * target are rewritten; every other step keeps its exact target and timing so
 * the recorded project is reusable once the server restarts on another port.
 */
export function buildDemoProject(template: JourneyProject, baseUrl: string): JourneyProject {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error(`The demo server URL is not valid: "${baseUrl}".`);
  }
  if (base.protocol !== 'http:') {
    throw new Error(`The demo server URL must use http, got "${baseUrl}".`);
  }
  const root = `${base.origin}${DEMO_PATH}`;
  const steps = template.steps.map((step) => {
    if (step.action !== 'navigate') return step;
    let pathname = DEMO_PATH;
    let suffix = '';
    try {
      const parsed = new URL(step.url);
      pathname = parsed.pathname;
      suffix = `${parsed.search}${parsed.hash}`;
    } catch {
      // A malformed template URL falls back to the mounted fixture root.
    }
    const relative = pathname.startsWith(DEMO_PATH)
      ? pathname.slice(DEMO_PATH.length)
      : pathname === '/signal'
        ? ''
        : DEMO_PATH.slice(1);
    return { ...step, url: `${root}${relative}${suffix}` };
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
  /** Port to bind on 127.0.0.1; omit or pass 0 for a collision-free ephemeral port. */
  port?: number | undefined;
}

/**
 * Best-effort browser launch. The URL is always printed, so a missing opener
 * is not an error.
 */
export function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? (['cmd', ['/c', 'start', '', url]] as const)
      : process.platform === 'darwin'
        ? (['open', [url]] as const)
        : (['xdg-open', [url]] as const);
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {
      // Opening is best effort; the printed URL is the fallback.
    });
    child.unref();
  } catch {
    // Opening a browser is best effort; the URL is printed anyway.
  }
}

/** Serve the bundled Signal page and its project file on loopback. */
export async function startDemoServer(options: DemoServerOptions = {}): Promise<DemoServer> {
  const fixtureDir = options.fixtureDir ?? DEMO_FIXTURE_DIR;
  const indexPath = join(fixtureDir, 'index.html');
  const projectPath = join(fixtureDir, 'demo.journey.json');
  if (!existsSync(indexPath) || !existsSync(projectPath)) {
    throw new Error(
      `The bundled Signal fixture is missing from ${fixtureDir}. Reinstall journey-demo or run from a complete source checkout.`,
    );
  }
  const port = options.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(
      `The demo server port must be an integer between 0 and 65535, got "${String(options.port)}".`,
    );
  }

  const page = readFileSync(indexPath);
  const project = readFileSync(projectPath);
  const routes: Record<string, { body: Buffer; contentType: string }> = {
    [DEMO_PATH]: { body: page, contentType: 'text/html; charset=utf-8' },
    [`${DEMO_PATH}index.html`]: { body: page, contentType: 'text/html; charset=utf-8' },
    [`${DEMO_PATH}demo.journey.json`]: {
      body: project,
      contentType: 'application/json; charset=utf-8',
    },
  };

  const handle = (request: IncomingMessage, response: ServerResponse): void => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
      response.end('Method not allowed');
      return;
    }
    let pathname: string;
    try {
      // Only the pathname is read; the host in the request is never trusted.
      pathname = new URL(request.url ?? '/', `http://${DEMO_HOST}`).pathname;
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Bad request');
      return;
    }
    if (pathname === '/' || pathname === '/signal') {
      response.writeHead(302, { location: DEMO_PATH, 'content-type': 'text/plain; charset=utf-8' });
      response.end('Found');
      return;
    }
    const route = Object.hasOwn(routes, pathname) ? routes[pathname] : undefined;
    if (!route) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }
    response.writeHead(200, {
      'content-type': route.contentType,
      'content-length': route.body.byteLength,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : route.body);
  };

  const server = createServer(handle);

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off('listening', onListening);
      rejectListen(
        new Error(
          error.code === 'EADDRINUSE'
            ? `Local port ${port} is already in use. Omit --port to choose a free port automatically.`
            : error.code === 'EACCES'
              ? `Local port ${port} is not allowed on this system. Omit --port to choose a free port automatically.`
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
    server.listen(port, DEMO_HOST);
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
      server.closeAllConnections();
    });
  };

  return { url: `http://${DEMO_HOST}:${address.port}${DEMO_PATH}`, port: address.port, close };
}
