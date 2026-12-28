/**
 * Browser-engine capability probe (Journey Next Engine, Phase 0/2).
 *
 * Drives one fixture app through the exact Playwright surface Journey's
 * Explorer, Actor, guards and capture depend on, against either a locally
 * launched Chromium or a Blood Browser reached over CDP, and records a
 * JSON verdict. The two runs are meant to be compared: discovery
 * equivalence, the request-guard hold behaviour, and screencast cadence
 * are the gating questions for promoting Blood beyond discovery.
 *
 * Usage:
 *   node scripts/engine-probe.mjs --engine chromium [--out <file>]
 *   node scripts/engine-probe.mjs --engine blood [--cdp http://127.0.0.1:9222] [--out <file>]
 *
 * Blood mode expects a running `blood-browser serve --cdp` (WSL2 or
 * Docker on Windows; nothing native). The listener must stay on
 * loopback. Fixtures are synthetic and local only - never point the
 * probe at an authenticated or non-disposable application.
 *
 * Exit code 0 means the probe itself ran to completion; capability
 * failures are reported as `pass: false` entries, not process errors,
 * so a Chromium/Blood pair can be diffed mechanically.
 */
/* global document, window */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const engine = argValue('--engine', 'chromium');
if (engine !== 'chromium' && engine !== 'blood') {
  console.error(`Unknown --engine "${engine}". Use chromium or blood.`);
  process.exit(2);
}
const cdpUrl = argValue('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222');
const outFile = argValue('--out', join(root, 'artifacts', 'engine-probe', `${engine}.json`));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const fixtureRoot = join(root, 'tests', 'fixtures');

/** Server-side observation log: what actually reached the fixture server. */
const serverHits = [];

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  serverHits.push({ method: req.method ?? 'GET', path: url.pathname });
  // The guard-hold test posts here; the probe must learn whether the
  // request arrived despite the route handler's late abort().
  if (url.pathname === '/__probe/slow-post') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ reachedServer: true }));
    });
    return;
  }
  const relative = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(fixtureRoot, relative, 'index.html');
  const direct = join(fixtureRoot, relative);
  const target = existsSync(filePath) && statSync(filePath).isFile() ? filePath : direct;
  if (!existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' });
  res.end(readFileSync(target));
});

// Blood runs in WSL2/Docker while this probe runs on the Windows host:
// WSL2 forwards Windows->Linux loopback but not reliably the reverse, so
// --host-ip names the host address Blood should browse to (the WSL
// nameserver entry) and the fixture server binds every interface.
const hostIp = argValue('--host-ip', '127.0.0.1');
await new Promise((resolveListen) => server.listen(0, '0.0.0.0', resolveListen));
const { port } = server.address();
const origin = `http://${hostIp}:${port}`;

const results = [];
function record(id, pass, detail = {}) {
  results.push({ id, pass, ...detail });
  console.log(`${pass ? 'pass' : 'FAIL'}  ${id}${detail.note ? ` - ${detail.note}` : ''}`);
}
const timed = async (fn) => {
  const started = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - started) };
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

let browser;
try {
  // --- connect / launch ---------------------------------------------------
  const connect = await timed(() =>
    engine === 'blood' ? chromium.connectOverCDP(cdpUrl) : chromium.launch({ headless: true }),
  );
  browser = connect.value;
  record('connect', true, { ms: connect.ms, version: browser.version() });

  // Journey's shared context options (browser.ts): the probe uses the same
  // set so an engine that rejects them fails here, not in production.
  const context = await timed(() =>
    browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: false,
      serviceWorkers: 'block',
    }),
  );
  record('journey-context-options', true, { ms: context.ms });
  const page = await context.value.newPage();

  // --- navigate the landing fixture ----------------------------------------
  const nav = await timed(() =>
    page.goto(`${origin}/landing/`, { waitUntil: 'load', timeout: 20_000 }),
  );
  const responseStatus = nav.value?.status() ?? null;
  record('goto-landing', responseStatus === 200, { ms: nav.ms, status: responseStatus });

  const dom = await timed(() =>
    page.evaluate(() => ({
      title: document.title,
      headings: [...document.querySelectorAll('h1,h2')]
        .map((el) => el.textContent?.trim())
        .filter(Boolean)
        .slice(0, 8),
      links: [...document.querySelectorAll('a[href]')]
        .map((el) => el.getAttribute('href'))
        .filter(Boolean).length,
      buttons: [...document.querySelectorAll('button')].length,
    })),
  );
  record('dom-evaluate', dom.value.title.length > 0 && dom.value.links > 0, {
    ms: dom.ms,
    ...dom.value,
  });

  // --- Explorer's identity source: locator ariaSnapshot ---------------------
  const aria = await timed(() =>
    page
      .locator('body')
      .ariaSnapshot({ timeout: 5_000 })
      .catch((e) => {
        throw new Error(`ariaSnapshot failed: ${e.message}`);
      }),
  );
  const ariaLines = String(aria.value)
    .split('\n')
    .filter((line) => line.trim().length > 0).length;
  record('aria-snapshot', ariaLines > 5, { ms: aria.ms, lines: ariaLines });

  // --- Actor primitives on the forms fixture --------------------------------
  await page.goto(`${origin}/forms/`, { waitUntil: 'load', timeout: 20_000 });
  const typed = await timed(async () => {
    const input = page.locator('input').first();
    await input.fill('probe-value');
    return input.inputValue();
  });
  record('actor-fill', typed.value === 'probe-value', { ms: typed.ms });

  // --- Request-guard hold: the 500 ms question ------------------------------
  // Journey's containment handler decides asynchronously (it may inspect the
  // request before aborting). Upstream Blood releases held requests after
  // ~500 ms; if that happens here, the POST reaches the server despite the
  // late abort() and guarded Blood runs can never be trusted.
  const hitsBefore = serverHits.filter((hit) => hit.path === '/__probe/slow-post').length;
  await context.value.route('**/*', async (route) => {
    if (route.request().url().includes('/__probe/slow-post')) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 900));
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    await route.continue().catch(() => {});
  });
  const holdFetch = await timed(() =>
    page.evaluate(async () => {
      try {
        const res = await fetch('/__probe/slow-post', { method: 'POST', body: 'x=1' });
        return { outcome: `status ${res.status}` };
      } catch (error) {
        return { outcome: `rejected: ${error.message}` };
      }
    }),
  );
  const hitsAfter = serverHits.filter((hit) => hit.path === '/__probe/slow-post').length;
  const heldReleased = hitsAfter > hitsBefore;
  record('guard-hold-900ms', !heldReleased, {
    ms: holdFetch.ms,
    reachedServer: heldReleased,
    note: heldReleased
      ? 'request reached the server although the handler aborted at 900 ms (upstream auto-release)'
      : 'late abort held; request never reached the server',
  });
  await context.value.unrouteAll({ behavior: 'wait' }).catch(() => {});

  // --- Navigation hold: Journey's redirect-inspection shape ------------------
  // The navigation guard holds every main-frame request while it fetches and
  // inspects redirects, then fulfills or aborts. A slow origin can hold that
  // decision far past 500 ms; if the engine auto-releases the navigation,
  // redirect inspection is bypassed and the run lands on an uninspected page.
  await context.value.route('**/*', async (route) => {
    if (route.request().isNavigationRequest() && route.request().url().includes('/landing/')) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_200));
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    await route.continue().catch(() => {});
  });
  let navHeld = false;
  let navNote;
  try {
    await page.goto(`${origin}/landing/`, { waitUntil: 'commit', timeout: 20_000 });
    navNote = 'navigation completed although the handler aborted at 1200 ms (auto-released)';
  } catch {
    navHeld = true;
    navNote = 'navigation stayed held until the late abort';
  }
  record('navigation-hold-1200ms', navHeld, { note: navNote });
  await context.value.unrouteAll({ behavior: 'wait' }).catch(() => {});

  // --- Screenshot -----------------------------------------------------------
  await page.goto(`${origin}/landing/`, { waitUntil: 'load', timeout: 20_000 });
  const shot = await timed(() => page.screenshot({ type: 'png' }));
  record('screenshot', shot.value.length > 1_000, {
    ms: shot.ms,
    bytes: shot.value.length,
    sha256: sha256(shot.value),
  });

  // --- Screencast: the ADR 0002 gate -----------------------------------------
  const frames = [];
  let screencastError = null;
  try {
    await page.screencast.start({
      fps: 30,
      quality: 92,
      size: { width: 1440, height: 900 },
      onFrame: (frame) => {
        frames.push({
          timestamp: frame.timestamp,
          bytes: frame.data.length,
          width: frame.viewportWidth,
          height: frame.viewportHeight,
        });
      },
    });
    // Animate: scroll so damage-driven delivery has something to send.
    await page.evaluate(async () => {
      for (let y = 0; y <= 1200; y += 150) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 120));
      }
    });
    await page.waitForTimeout(800);
    await page.screencast.stop();
  } catch (error) {
    screencastError = error instanceof Error ? error.message : String(error);
  }
  const timestamps = frames.map((f) => f.timestamp).filter((t) => Number.isFinite(t));
  const monotonic = timestamps.every((t, i) => i === 0 || t >= timestamps[i - 1]);
  record('screencast-start', screencastError === null && frames.length > 0, {
    frames: frames.length,
    withTimestamps: timestamps.length,
    monotonic,
    firstFrame: frames[0] ?? null,
    note: screencastError ?? undefined,
  });

  // --- Storage state round-trip ----------------------------------------------
  let storage = null;
  let storageError = null;
  try {
    storage = await context.value.storageState();
  } catch (error) {
    storageError = error instanceof Error ? error.message : String(error);
  }
  record('storage-state', storage !== null, {
    note: storageError ?? undefined,
    cookies: storage?.cookies?.length,
  });

  await context.value.close().catch(() => {});
} catch (error) {
  record('probe-fatal', false, { note: error instanceof Error ? error.message : String(error) });
} finally {
  await browser?.close().catch(() => {});
  server.close();
}

const verdict = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  engine,
  cdpUrl: engine === 'blood' ? cdpUrl : null,
  playwright: '1.66.1',
  results,
  pass: results.every((r) => r.pass),
  serverHits: serverHits.length,
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(verdict, null, 2)}\n`);
console.log(
  `\n${verdict.pass ? 'PASS' : 'FAIL'}  ${engine} probe (${results.filter((r) => r.pass).length}/${results.length}) -> ${outFile}`,
);
process.exit(0);
