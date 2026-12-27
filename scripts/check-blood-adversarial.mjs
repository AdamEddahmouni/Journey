/**
 * Blood adversarial checks (Journey Next Engine, Phase 6).
 *
 * Exercises the failure and containment cases that matter for a shared,
 * long-lived, loopback CDP-attached browser. Run inside WSL2 Ubuntu beside
 * the Blood server and fixture pages:
 *
 * - non-loopback CDP URLs are refused (explicit blood) or keep auto on Chromium
 * - context isolation: two contexts do not share cookies or localStorage
 * - route containment: a navigation to a disallowed origin is blocked and
 *   never reaches that origin's server, including a script-driven redirect
 * - CDP drop mid-run: killing a private Blood server during discovery must
 *   settle with an error (or a visibly incomplete result), not hang
 *
 * Usage:
 *   node scripts/check-blood-adversarial.mjs [--cdp http://127.0.0.1:9222]
 *     [--blood-browser-bin <path>] [--out artifacts/blood-adversarial.json]
 *
 * Requires a prior `pnpm build`. Exit 0 when every case behaved as required.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { arch, cpus, platform as osPlatform, release, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

/* global document */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const cdpUrl = argValue('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222');
const bloodBrowserBin = argValue(
  '--blood-browser-bin',
  process.env.JOURNEY_BLOOD_BROWSER_BIN ?? 'blood-browser',
);
const outFile = argValue('--out', join(root, 'artifacts', 'blood-adversarial.json'));
const errorText = (error) => (error instanceof Error ? error.message : String(error));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const dist = (relative) => join(root, 'packages', 'core', 'dist', relative);
for (const file of [dist('explorer/index.js'), dist('browser-engine.js'), dist('browser.js')]) {
  if (!existsSync(file)) {
    console.error(`Missing ${file}. Run "pnpm build" first.`);
    process.exit(2);
  }
}
const { discover, DEFAULT_EXPLORER_OPTIONS } = await import(
  pathToFileURL(dist('explorer/index.js')).href
);
const { selectBrowserEngine, probeBloodEngine } = await import(
  pathToFileURL(dist('browser-engine.js')).href
);
const { newJourneyContext } = await import(pathToFileURL(dist('browser.js')).href);

const checks = [];
function record(id, pass, detail = {}) {
  checks.push({ id, pass, ...detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}`);
}

async function startServer(handler) {
  const server = createServer(handler);
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      }),
  };
}

async function freeLoopbackPort() {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createNetServer();
    probe.once('error', rejectPort);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

// --- Fixture servers ---------------------------------------------------------
let disallowedRequests = 0;
let slowRequests = 0;
const disallowed = await startServer((_request, response) => {
  disallowedRequests += 1;
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><title>Disallowed origin</title><h1>Leak</h1>');
});
const allowed = await startServer((request, response) => {
  const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (pathname === '/isolation') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Isolation</title><h1>Isolation</h1>');
    return;
  }
  if (pathname === '/guard-target') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Allowed</title><h1>Allowed</h1><button>Action</button>');
    return;
  }
  if (pathname === '/leak-attempt') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>Leak attempt</title><h1>Leak attempt</h1>
      <p>This page immediately tries to navigate to a disallowed origin.</p>
      <script>window.location.href = ${JSON.stringify(`${disallowed.origin}/leak`)};</script>`);
    return;
  }
  if (pathname === '/drop') {
    const links = [1, 2, 3, 4, 5]
      .map((index) => `<a href="/slow/${index}">Slow page ${index}</a>`)
      .join(' ');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>Drop test</title><h1>Drop test</h1><nav>${links}</nav>`);
    return;
  }
  if (pathname.startsWith('/slow/')) {
    slowRequests += 1;
    // Delay the response so the server can be killed while discovery is waiting.
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><title>Slow ${pathname}</title><h1>Slow page</h1>`);
    }, 3_000);
    return;
  }
  response.writeHead(404).end('not found');
});

const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: {
    platform: osPlatform(),
    release: release(),
    arch: arch(),
    node: process.version,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    totalMemMB: Math.round(totalmem() / 1024 / 1024),
  },
  cdpUrl,
  checks,
  errors: [],
};

const cleanup = [];
try {
  // --- 1. Non-loopback refusal ----------------------------------------------
  try {
    let explicitError = null;
    try {
      await discover(`${allowed.origin}/guard-target`, {
        ...DEFAULT_EXPLORER_OPTIONS,
        maxPages: 1,
        timeoutMs: 5_000,
        browserEngine: 'blood',
        bloodCdpUrl: 'http://192.0.2.10:9222',
      });
    } catch (error) {
      explicitError = errorText(error);
    }
    const auto = selectBrowserEngine(
      { engine: 'auto', operation: 'discover', bloodCdpUrl: 'http://192.0.2.10:9222' },
      true,
    );
    const probe = await probeBloodEngine('http://192.0.2.10:9222', 500);
    record(
      'non-loopback-refused',
      explicitError !== null &&
        /loopback/i.test(explicitError) &&
        auto.engine === 'chromium' &&
        /loopback/i.test(auto.reason) &&
        probe.reachable === false &&
        /loopback/i.test(probe.error ?? ''),
      {
        explicitError: explicitError?.slice(0, 180),
        autoEngine: auto.engine,
        probeError: probe.error?.slice(0, 120),
      },
    );
  } catch (error) {
    record('non-loopback-refused', false, { error: errorText(error) });
  }

  // --- 2. Context isolation --------------------------------------------------
  let browser = null;
  try {
    browser = await chromium.connectOverCDP(cdpUrl);
    const contextA = await newJourneyContext(browser, { viewport: { width: 800, height: 600 } });
    const contextB = await newJourneyContext(browser, { viewport: { width: 800, height: 600 } });
    cleanup.push(async () => {
      await contextA.close().catch(() => {});
      await contextB.close().catch(() => {});
    });
    const pageA = await contextA.newPage();
    await pageA.goto(`${allowed.origin}/isolation`, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
    await pageA.evaluate(() => {
      document.cookie = 'journey_probe=secret; path=/';
      localStorage.setItem('journey_probe', 'secret');
    });
    const pageB = await contextB.newPage();
    await pageB.goto(`${allowed.origin}/isolation`, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
    const observed = await pageB.evaluate(() => ({
      cookie: document.cookie,
      storage: localStorage.getItem('journey_probe'),
    }));
    record(
      'context-isolation',
      !observed.cookie.includes('journey_probe') && observed.storage === null,
      { observedInSecondContext: observed },
    );
  } catch (error) {
    record('context-isolation', false, { error: errorText(error).slice(0, 240) });
  }

  // --- 3a. Route containment through Journey's guard -------------------------
  try {
    const guardBrowser = browser ?? (await chromium.connectOverCDP(cdpUrl));
    browser = guardBrowser;
    const blocked = [];
    const context = await newJourneyContext(guardBrowser, {
      viewport: { width: 800, height: 600 },
      guard: { approvedOrigins: new Set([allowed.origin]), onBlocked: (url) => blocked.push(url) },
    });
    cleanup.push(async () => {
      await context.close().catch(() => {});
    });
    const page = await context.newPage();
    await page.goto(`${allowed.origin}/guard-target`, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
    const requestsBefore = disallowedRequests;
    let rejected = false;
    try {
      await page.goto(`${disallowed.origin}/leak`, {
        waitUntil: 'domcontentloaded',
        timeout: 8_000,
      });
    } catch {
      rejected = true;
    }
    const reached = disallowedRequests - requestsBefore;
    record('route-containment-guard', rejected && blocked.length > 0 && reached === 0, {
      rejected,
      guardCallbacks: blocked.length,
      disallowedRequests: reached,
    });
  } catch (error) {
    record('route-containment-guard', false, { error: errorText(error).slice(0, 240) });
  }

  // --- 3b. Route containment during Blood discovery --------------------------
  try {
    const requestsBefore = disallowedRequests;
    const discovery = await discover(`${allowed.origin}/leak-attempt`, {
      ...DEFAULT_EXPLORER_OPTIONS,
      maxPages: 2,
      maxDepth: 1,
      timeoutMs: 30_000,
      browserEngine: 'blood',
      bloodCdpUrl: cdpUrl,
    });
    await sleep(600);
    const reached = disallowedRequests - requestsBefore;
    const pages = discovery.pages.map((page) => page.url);
    record(
      'route-containment-discovery',
      reached === 0 && pages.every((url) => url.startsWith(allowed.origin)),
      {
        disallowedRequests: reached,
        pages,
        stopReason: discovery.diagnostics?.stopReason ?? null,
        pagesSkipped: discovery.diagnostics?.pagesSkipped ?? null,
      },
    );
  } catch (error) {
    record('route-containment-discovery', false, { error: errorText(error).slice(0, 240) });
  }

  if (browser) {
    await browser.close().catch(() => {});
    browser = null;
  }
  for (const fn of cleanup.splice(0)) await fn();

  // --- 4. CDP drop mid-run ---------------------------------------------------
  if (!existsSync(bloodBrowserBin)) {
    record('cdp-drop-mid-run', false, {
      error: `Blood binary not found at ${bloodBrowserBin}; pass --blood-browser-bin.`,
    });
  } else {
    const port = await freeLoopbackPort();
    const dropUrl = `http://127.0.0.1:${port}`;
    const child = spawn(bloodBrowserBin, ['serve', '--cdp', `--port=${port}`], {
      stdio: 'ignore',
      windowsHide: true,
    });
    let childError = null;
    child.once('error', (error) => {
      childError = error;
    });
    try {
      let ready = false;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (childError || child.exitCode !== null) break;
        try {
          const response = await fetch(`${dropUrl}/json/version`, {
            signal: AbortSignal.timeout(500),
          });
          if (response.ok) {
            ready = true;
            break;
          }
        } catch {
          // Not listening yet.
        }
        await sleep(50);
      }
      if (!ready) throw new Error('Private Blood server did not become ready.');
      const slowBefore = slowRequests;
      const startedAt = performance.now();
      const discoveryPromise = discover(`${allowed.origin}/drop`, {
        ...DEFAULT_EXPLORER_OPTIONS,
        maxPages: 6,
        maxDepth: 1,
        timeoutMs: 20_000,
        browserEngine: 'blood',
        bloodCdpUrl: dropUrl,
      }).then(
        (value) => ({ settled: 'resolved', value }),
        (error) => ({ settled: 'rejected', error: errorText(error) }),
      );
      // Wait until discovery reaches a second page, then kill the server.
      let killed = false;
      const kickoff = Date.now();
      while (Date.now() - kickoff < 10_000) {
        if (slowRequests > slowBefore) {
          child.kill('SIGKILL');
          killed = true;
          break;
        }
        if (child.exitCode !== null) break;
        await sleep(25);
      }
      if (!killed) {
        child.kill('SIGKILL');
        killed = true;
      }
      const settled = await Promise.race([
        discoveryPromise,
        sleep(18_000).then(() => ({ settled: 'timeout' })),
      ]);
      const elapsedMs = Math.round(performance.now() - startedAt);
      const diagnostics =
        settled.settled === 'resolved' ? (settled.value.diagnostics ?? null) : null;
      const rejected = settled.settled === 'rejected';
      const resolvedPages = settled.settled === 'resolved' ? settled.value.pages.length : null;
      const stopReason = diagnostics?.stopReason ?? null;
      record(
        'cdp-drop-mid-run',
        killed && settled.settled !== 'timeout' && (rejected || (resolvedPages ?? 0) < 6),
        {
          elapsedMs,
          outcome: settled.settled,
          resolvedPages,
          pagesVisited: diagnostics?.pagesVisited ?? null,
          pagesSkipped: diagnostics?.pagesSkipped ?? null,
          linksDiscovered: diagnostics?.linksDiscovered ?? null,
          linksQueued: diagnostics?.linksQueued ?? null,
          stopReason,
          message: rejected ? settled.error.slice(0, 300) : null,
        },
      );
    } catch (error) {
      record('cdp-drop-mid-run', false, { error: errorText(error).slice(0, 240) });
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await sleep(100);
      }
    }
  }
} catch (error) {
  result.errors.push(errorText(error));
} finally {
  for (const fn of cleanup.splice(0)) await fn().catch(() => {});
  await allowed.close();
  await disallowed.close();
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
if (result.errors.length > 0) {
  for (const error of result.errors) console.error(`error: ${error}`);
}
console.log(`Wrote ${outFile}`);
process.exit(
  checks.length > 0 && checks.every((check) => check.pass) && result.errors.length === 0 ? 0 : 1,
);
