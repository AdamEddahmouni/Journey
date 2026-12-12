import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const fixtureRoot = resolve('tests/fixtures');
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

/** Listen on an ephemeral loopback port and return it. */
export async function listenOnLoopback(server: Server): Promise<number> {
  await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No server address.');
  return address.port;
}

/**
 * Serve `tests/fixtures` on an ephemeral loopback port for integration and
 * e2e tests. Callers must close the returned server. `requests` records the
 * pathname of every request served, so containment tests can assert that a
 * forbidden route was never actually requested - absence from a discovery
 * result alone would not prove that.
 */
export async function startFixtureServer(): Promise<{
  server: Server;
  origin: string;
  requests: string[];
}> {
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(url.pathname);
      // Log the decoded path: it is what gets served, so an encoded request
      // for a forbidden route cannot hide behind its encoding.
      requests.push(pathname);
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
  const port = await listenOnLoopback(server);
  return { server, origin: `http://127.0.0.1:${port}`, requests };
}

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose) => server.close(() => resolveClose()));
}

/**
 * Serve a fixed route table on an ephemeral loopback port. New integration
 * tests share this instead of each growing its own `createServer` boilerplate.
 */
export async function startRouteServer(
  routes: Record<string, (request: IncomingMessage, response: ServerResponse) => void>,
): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const handler = routes[pathname];
    if (handler) {
      handler(request, response);
      return;
    }
    response.writeHead(404).end('Not found');
  });
  const port = await listenOnLoopback(server);
  return { server, origin: `http://127.0.0.1:${port}` };
}
