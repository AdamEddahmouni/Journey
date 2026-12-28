/**
 * Heavy-page compatibility check (Journey Next Engine, Phase 6).
 *
 * Loads tests/fixtures/heavy (animating 2D canvas, WebGL canvas, a <video>
 * fed by canvas.captureStream(), a CSS-animated element and a scrollable DOM
 * list) on Playwright Chromium and on a CDP-attached Blood Browser, and
 * reports what each engine can do there:
 *
 * - page capabilities: canvas 2D pixels, WebGL context/version, video
 *   captureStream playback state, animation frame count, DOM rows
 * - live screencast: frames, distinct images and median gap over 2.5 s while
 *   the page animates (Playwright's page.screencast API, the one capture uses)
 * - discovery: built @journey/core discover() over the same page
 *
 * Audio and video playback are unsupported upstream by Blood; this fixture
 * uses only canvas.captureStream() as a video source, no media files.
 *
 * Usage:
 *   node scripts/check-heavy-pages.mjs [--cdp http://127.0.0.1:9222]
 *     [--out artifacts/engine-heavy.json]
 *
 * Requires a prior `pnpm build`. Run in WSL2 Ubuntu for paired numbers.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { arch, cpus, platform as osPlatform, release, totalmem } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

/* global document, window */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const cdpUrl = argValue('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222');
const outFile = argValue('--out', join(root, 'artifacts', 'engine-heavy.json'));
const fixtureRoot = join(root, 'tests', 'fixtures');
const explorerPath = join(root, 'packages', 'core', 'dist', 'explorer', 'index.js');
if (!existsSync(explorerPath)) {
  console.error('Missing packages/core/dist. Run "pnpm build" first.');
  process.exit(2);
}
const { discover, DEFAULT_EXPLORER_OPTIONS } = await import(pathToFileURL(explorerPath).href);

const round1 = (value) => Math.round(value * 10) / 10;
const errorText = (error) => (error instanceof Error ? error.message : String(error));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function startFixtureServer() {
  const server = createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      let relative = normalize(pathname).replace(/^([/\\]|\.\.[/\\])+/, '');
      let target = join(fixtureRoot, relative);
      if (pathname.endsWith('/')) target = join(target, 'index.html');
      if (!target.startsWith(fixtureRoot) || !existsSync(target) || !statSync(target).isFile()) {
        response.writeHead(404).end('not found');
        return;
      }
      response.writeHead(200, {
        'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      });
      response.end(readFileSync(target));
    } catch {
      response.writeHead(400).end('bad request');
    }
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveListen({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function medianGap(timestamps) {
  if (timestamps.length < 2) return null;
  const gaps = [];
  for (let index = 1; index < timestamps.length; index += 1) {
    gaps.push(timestamps[index] - timestamps[index - 1]);
  }
  gaps.sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  return round1(gaps.length % 2 === 1 ? gaps[middle] : (gaps[middle - 1] + gaps[middle]) / 2);
}

async function samplePage(browser, base, engine) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    acceptDownloads: false,
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    const loadStarted = performance.now();
    await page.goto(`${base}/heavy/`, { waitUntil: 'load', timeout: 30_000 });
    const loadMs = round1(performance.now() - loadStarted);
    await page.waitForTimeout(1_500);

    const dom = await page.evaluate(() => {
      const canvas2d = document.getElementById('canvas2d');
      let canvas2dPixels = false;
      try {
        const ctx = canvas2d.getContext('2d');
        const pixel = ctx.getImageData(320, 180, 1, 1).data;
        canvas2dPixels = pixel[3] > 0;
      } catch {
        // Keep false when the 2D context is unavailable.
      }
      const video = document.getElementById('video');
      const heavy = window.__heavy ?? {};
      return {
        status: document.getElementById('status')?.textContent ?? null,
        canvas2dPixels,
        webgl: heavy.webgl ?? null,
        webglStatus: document.getElementById('webgl-status')?.textContent ?? null,
        video: {
          ...(heavy.video ?? {}),
          readyState: video?.readyState ?? null,
          videoWidth: video?.videoWidth ?? null,
          videoHeight: video?.videoHeight ?? null,
          paused: video?.paused ?? null,
        },
        videoStatus: document.getElementById('video-status')?.textContent ?? null,
        animationFrames: heavy.frames ?? null,
        rows: document.querySelectorAll('#rows > div').length,
        elements: document.querySelectorAll('*').length,
      };
    });

    // Record 2.5 s with Playwright's screencast API (the surface capture uses)
    // while the canvas keeps animating.
    const timestamps = [];
    const hashes = new Set();
    let bytes = 0;
    const screencast = { frames: 0, distinctImages: 0, medianGapMs: null, avgFrameBytes: 0 };
    try {
      await page.screencast.start({
        fps: 30,
        quality: 70,
        size: { width: 1280, height: 720 },
        onFrame: (frame) => {
          timestamps.push(performance.now());
          bytes += frame.data.length;
          hashes.add(createHash('sha256').update(frame.data).digest('hex'));
        },
      });
      await page.waitForTimeout(2_500);
      await page.screencast.stop().catch(() => {});
      const gaps = timestamps.slice(1).map((value, index) => value - timestamps[index]);
      screencast.frames = timestamps.length;
      screencast.distinctImages = hashes.size;
      screencast.medianGapMs = medianGap(timestamps);
      screencast.avgFrameBytes = timestamps.length > 0 ? Math.round(bytes / timestamps.length) : 0;
      screencast.maxGapMs = gaps.length > 0 ? round1(Math.max(...gaps)) : null;
    } catch (error) {
      screencast.error = errorText(error).slice(0, 200);
    }
    return { engine, loadMs, dom, screencast };
  } finally {
    await context.close().catch(() => {});
  }
}

async function discoverHeavy(engine) {
  const started = performance.now();
  try {
    const result = await discover(`${base}/heavy/`, {
      ...DEFAULT_EXPLORER_OPTIONS,
      maxPages: 1,
      maxDepth: 0,
      timeoutMs: 90_000,
      headless: true,
      browserEngine: engine,
      ...(engine === 'blood' ? { bloodCdpUrl: cdpUrl } : {}),
    });
    const page = result.pages[0];
    return {
      ok: true,
      ms: round1(performance.now() - started),
      selectedEngine: result.engine?.engine ?? null,
      engineReason: result.engine?.reason ?? null,
      pages: result.pages.length,
      stopReason: result.diagnostics?.stopReason ?? null,
      pagesSkipped: result.diagnostics?.pagesSkipped ?? null,
      title: page?.title ?? null,
      headings: page?.headings ?? [],
      elements: page?.elements?.length ?? 0,
      dynamic: page?.dynamic ?? null,
      unsupportedInteractions: result.diagnostics?.unsupportedInteractions?.slice(0, 6) ?? [],
    };
  } catch (error) {
    return {
      ok: false,
      ms: round1(performance.now() - started),
      error: errorText(error).slice(0, 400),
    };
  }
}

const started = await startFixtureServer();
const base = started.origin;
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
  fixture:
    'tests/fixtures/heavy (2D canvas animation, WebGL, video via captureStream, CSS animation, 120 DOM rows)',
  engines: {},
  errors: [],
};

try {
  // --- Chromium --------------------------------------------------------------
  let chromiumBrowser = null;
  try {
    chromiumBrowser = await chromium.launch({ headless: true });
    result.engines.chromium = {
      version: chromiumBrowser.version(),
      page: await samplePage(chromiumBrowser, base, 'chromium'),
      discovery: await discoverHeavy('chromium'),
    };
  } catch (error) {
    result.errors.push(`chromium: ${errorText(error)}`);
  } finally {
    if (chromiumBrowser) await chromiumBrowser.close().catch(() => {});
  }

  // --- Blood -----------------------------------------------------------------
  let bloodBrowser = null;
  try {
    bloodBrowser = await chromium.connectOverCDP(cdpUrl);
    result.engines.blood = {
      version: bloodBrowser.version(),
      cdpUrl,
      page: await samplePage(bloodBrowser, base, 'blood'),
      discovery: await discoverHeavy('blood'),
    };
  } catch (error) {
    result.errors.push(`blood: ${errorText(error)}`);
  } finally {
    if (bloodBrowser) await bloodBrowser.close().catch(() => {});
  }
} finally {
  started.server.close();
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

for (const engine of ['chromium', 'blood']) {
  const entry = result.engines[engine];
  if (!entry) continue;
  const dom = entry.page.dom;
  console.log(
    `${engine} ${entry.version}: 2D canvas ${dom.canvas2dPixels ? 'ok' : 'FAIL'}, WebGL ${dom.webgl?.available ? dom.webgl.version : 'unavailable'}, video readyState ${dom.video.readyState} ${dom.video.videoWidth ?? 0}x${dom.video.videoHeight ?? 0} playing=${dom.video.playing}`,
  );
  console.log(
    `  rAF frames ${dom.animationFrames}, DOM rows ${dom.rows}; screencast ${entry.page.screencast.frames} frames, ${entry.page.screencast.distinctImages} distinct, median gap ${entry.page.screencast.medianGapMs} ms`,
  );
  console.log(
    `  discovery: ${entry.discovery.ok ? `${entry.discovery.pages} page(s), ${entry.discovery.elements} elements, ${entry.discovery.ms} ms` : `FAILED ${entry.discovery.error}`}`,
  );
}
if (result.errors.length > 0) {
  for (const error of result.errors) console.error(`error: ${error}`);
  process.exit(1);
}
console.log(`Wrote ${outFile}`);
