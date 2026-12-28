/**
 * Screencast cadence diagnosis (Journey Next Engine, Phase 2).
 *
 * Records three synthetic scenarios - a static page, a slow smooth scroll
 * (2400 px over 2 s) and a fast smooth scroll (2400 px over 0.6 s) - through
 * the same Playwright screencast API Journey capture uses, and keeps each
 * frame's browser timestamp, arrival time, byte length and image hash. The
 * result explains whether an engine delivers fewer frames because of its
 * screencast cadence, fewer paints, or repeated images.
 *
 * Usage:
 *   node scripts/diagnose-screencast.mjs --engine chromium [--fps 30] [--out <file>]
 *   node scripts/diagnose-screencast.mjs --engine blood [--cdp http://127.0.0.1:9222]
 *     [--fps 30] [--fixture-url http://127.0.0.1:PORT] [--out <file>]
 *
 * Without --fixture-url the script serves its own loopback scroll pages. Run it
 * inside WSL2 Ubuntu for paired Chromium/Blood numbers; a Windows-driven Blood
 * run needs --fixture-url pointing at a server that serves the same
 * /scroll/static, /scroll/slow and /scroll/fast paths.
 */
/* global window, requestAnimationFrame */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { arch, cpus, platform as osPlatform, release, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const engine = argValue('--engine', '');
if (engine !== 'chromium' && engine !== 'blood') {
  console.error('Usage: node scripts/diagnose-screencast.mjs --engine chromium|blood');
  console.error('  [--cdp <url>] [--fps 30] [--fixture-url <url>] [--out <file>]');
  process.exit(2);
}
const cdpUrl = argValue(
  '--cdp',
  process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222',
).replace(/\/+$/, '');
const fpsSetting = Number(argValue('--fps', '30'));
if (!Number.isFinite(fpsSetting) || fpsSetting <= 0 || fpsSetting > 120) {
  console.error('--fps must be a number between 1 and 120.');
  process.exit(2);
}
const outFile = argValue(
  '--out',
  join(root, 'artifacts', 'engine-benchmark', `screencast-${engine}.json`),
);
const fixtureArg = argValue('--fixture-url', null);
const fixtureBaseArg = fixtureArg ? fixtureArg.replace(/\/+$/, '') : null;

const MB = 1024 * 1024;
const round1 = (value) => Math.round(value * 10) / 10;
const errorText = (error) => (error instanceof Error ? error.message : String(error));

function medianSorted(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentileSorted(sorted, fraction) {
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

function gapStats(gaps) {
  if (gaps.length === 0) return null;
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    medianMs: round1(medianSorted(sorted)),
    p95Ms: round1(percentileSorted(sorted, 0.95)),
    maxMs: round1(sorted[sorted.length - 1]),
  };
}

async function loadPlaywright() {
  const candidates = [
    new URL('../node_modules/playwright/index.mjs', import.meta.url),
    new URL(
      '../node_modules/.pnpm/playwright@1.66.1/node_modules/playwright/index.mjs',
      import.meta.url,
    ),
  ];
  for (const url of candidates) {
    try {
      return await import(url.href);
    } catch {
      // Try the next resolution path.
    }
  }
  console.error('Could not load playwright from the workspace node_modules. Run "pnpm install".');
  process.exit(2);
}

const { chromium } = await loadPlaywright();

let playwrightVersion = 'unknown';
try {
  playwrightVersion =
    JSON.parse(readFileSync(join(root, 'node_modules', 'playwright', 'package.json'), 'utf8'))
      .version ?? 'unknown';
} catch {
  // Version is informational only.
}

function hostInfo() {
  const cpuList = cpus();
  return {
    platform: osPlatform(),
    release: release(),
    arch: arch(),
    node: process.version,
    cpuModel: cpuList[0]?.model ?? 'unknown',
    cpuCount: cpuList.length,
    totalMemMB: Math.round(totalmem() / MB),
  };
}

const SCENARIOS = {
  static: { title: 'Static page', waitMs: 1500 },
  slow: { title: 'Slow scroll', distance: 2400, durationMs: 2000 },
  fast: { title: 'Fast scroll', distance: 2400, durationMs: 600 },
};

/** A tall, unambiguous page: 30 coloured rows of 120 px (3600 px total). */
function scrollPageHtml(title) {
  const rows = [];
  for (let i = 0; i < 30; i += 1) {
    const hue = (i * 37) % 360;
    rows.push(`<div class="row" style="background:hsl(${hue} 70% 88%)">Row ${i} - ${title}</div>`);
  }
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title>
<style>html{scroll-behavior:auto}body{margin:0;font-family:sans-serif}.row{height:120px;display:flex;align-items:center;padding-left:48px;font-size:44px;border-bottom:1px solid #bbb;box-sizing:border-box}</style>
</head>
<body>${rows.join('')}</body>
</html>`;
}

function startFixtureServer() {
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const match = /^\/scroll\/(static|slow|fast)\/?$/.exec(pathname);
    if (match) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(scrollPageHtml(SCENARIOS[match[1]].title));
      return;
    }
    response.writeHead(404).end('not found');
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveListen({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

let fixtureServer = null;
let fixtureBase = fixtureBaseArg;
if (!fixtureBase) {
  const started = await startFixtureServer();
  fixtureServer = started.server;
  fixtureBase = started.base;
}

const sha256Prefix = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

function analyzeFrames(config, frames, actionStartMs, actionEndMs) {
  const timestamps = frames.map((frame) => frame.timestamp).filter(Number.isFinite);
  const spanMs = timestamps.length >= 2 ? timestamps[timestamps.length - 1] - timestamps[0] : 0;
  const fps = spanMs > 0 ? (timestamps.length - 1) / (spanMs / 1000) : null;
  const gaps = [];
  for (let i = 1; i < timestamps.length; i += 1) gaps.push(timestamps[i] - timestamps[i - 1]);
  const buckets = { le20: 0, le35: 0, le50: 0, gt50: 0 };
  for (const gap of gaps) {
    if (gap <= 20) buckets.le20 += 1;
    else if (gap <= 35) buckets.le35 += 1;
    else if (gap <= 50) buckets.le50 += 1;
    else buckets.gt50 += 1;
  }
  let identicalConsecutive = 0;
  for (let i = 1; i < frames.length; i += 1) {
    if (frames[i].hash === frames[i - 1].hash) identicalConsecutive += 1;
  }
  const totalBytes = frames.reduce((total, frame) => total + frame.bytes, 0);
  const gapsSummary = gapStats(gaps);
  const expectedIntervalMs = 1000 / fpsSetting;
  const medianGap = gapsSummary?.medianMs ?? null;
  const effectiveFps = medianGap && medianGap > 0 ? round1(1000 / medianGap) : null;
  const duringAction = frames.filter(
    (frame) => frame.arrivalMs >= actionStartMs && frame.arrivalMs <= actionEndMs,
  ).length;
  const diagnosis =
    frames.length === 0
      ? 'No screencast frames were delivered.'
      : timestamps.length < 2
        ? `only ${frames.length} frame(s) were delivered (screencast sends frames on repaint, so an unchanged page adds none); ${duringAction} arrived during the action.`
        : `median frame gap ${medianGap} ms${effectiveFps !== null ? ` (~${effectiveFps} fps)` : ''} ` +
          `against a ${fpsSetting} fps setting (${round1(expectedIntervalMs)} ms interval); ` +
          `${identicalConsecutive} consecutive frame(s) repeated the previous image; ` +
          `${duringAction} frame(s) arrived during the action.`;
  return {
    title: config.title,
    frames: frames.length,
    spanMs: round1(spanMs),
    fps: fps === null ? null : round1(fps),
    gaps: gapsSummary,
    gapBuckets: buckets,
    uniqueImages: new Set(frames.map((frame) => frame.hash)).size,
    identicalConsecutive,
    framesDuringAction: frames.filter(
      (frame) => frame.arrivalMs >= actionStartMs && frame.arrivalMs <= actionEndMs,
    ).length,
    firstFrameBytes: frames[0]?.bytes ?? null,
    meanBytes: frames.length > 0 ? Math.round(totalBytes / frames.length) : null,
    diagnosis,
  };
}

async function runScenario(browser, name) {
  const config = SCENARIOS[name];
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    acceptDownloads: false,
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    await page.goto(`${fixtureBase}/scroll/${name}`, { waitUntil: 'load', timeout: 20_000 });
    // Let the first paint settle so the recording does not start on a blank frame.
    await page.waitForTimeout(400);
    const frames = [];
    await page.screencast.start({
      fps: fpsSetting,
      quality: 92,
      size: { width: 1920, height: 1080 },
      onFrame: (frame) => {
        frames.push({
          timestamp: frame.timestamp,
          arrivalMs: performance.now(),
          bytes: frame.data.length,
          hash: sha256Prefix(frame.data),
        });
      },
    });
    const actionStartMs = performance.now();
    if (config.waitMs !== undefined) {
      await page.waitForTimeout(config.waitMs);
    } else {
      await page.evaluate(
        ({ distance, durationMs }) =>
          new Promise((resolve) => {
            const started = performance.now();
            const step = (now) => {
              const t = Math.min(1, (now - started) / durationMs);
              window.scrollTo(0, Math.round(distance * t));
              if (t < 1) requestAnimationFrame(step);
              else resolve();
            };
            requestAnimationFrame(step);
          }),
        { distance: config.distance, durationMs: config.durationMs },
      );
    }
    const actionEndMs = performance.now();
    // Capture the settle after the action, as recording does.
    await page.waitForTimeout(400);
    await page.screencast.stop();
    return analyzeFrames(config, frames, actionStartMs, actionEndMs);
  } finally {
    await context.close().catch(() => {});
  }
}

const errors = [];
const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: hostInfo(),
  engine,
  cdpUrl: engine === 'blood' ? cdpUrl : null,
  fixtureBase,
  versions: { playwright: playwrightVersion, engine: null, blood: null },
  fpsSetting,
  scenarios: {},
  measurement: {
    boundary:
      'Frame timestamps are the browser presentation times reported by Playwright; gaps are differences between consecutive frames. Run both engines in the same OS to compare; WSL2 Ubuntu is the paired environment.',
    capture:
      'Playwright screencast API with fps=fpsSetting, quality=92, size=1920x1080, Journey context options.',
    scenarios:
      'static: 1.5 s idle; slow: 2400 px smooth scroll over 2 s; fast: 2400 px smooth scroll over 0.6 s. Each starts 400 ms after load and stops 400 ms after the action.',
    images:
      'Hashes are SHA-256 prefixes of the JPEG bytes; identicalConsecutive counts frames equal to the previous one.',
  },
  errors,
};

let browser = null;
try {
  if (engine === 'blood') {
    try {
      const response = await fetch(`${cdpUrl}/json/version`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (response.ok) {
        const body = await response.json();
        result.versions.blood = {
          browser: typeof body.Browser === 'string' ? body.Browser : null,
          userAgent: typeof body['User-Agent'] === 'string' ? body['User-Agent'] : null,
        };
      }
    } catch {
      // Version is informational; the connect below reports the real failure.
    }
  }
  browser =
    engine === 'blood'
      ? await chromium.connectOverCDP(cdpUrl)
      : await chromium.launch({ headless: true });
  result.versions.engine = browser.version();
  for (const name of Object.keys(SCENARIOS)) {
    try {
      const scenario = await runScenario(browser, name);
      result.scenarios[name] = scenario;
      console.log(`${name}: ${scenario.diagnosis}`);
    } catch (error) {
      errors.push(`${name}: ${errorText(error)}`);
      result.scenarios[name] = { error: errorText(error) };
      console.error(`${name} failed: ${errorText(error)}`);
    }
  }
} catch (error) {
  errors.push(errorText(error));
  console.error(`screencast diagnosis failed: ${errorText(error)}`);
} finally {
  await browser?.close().catch(() => {});
  fixtureServer?.close();
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Wrote ${outFile}`);
process.exit(errors.length > 0 ? 1 : 0);
