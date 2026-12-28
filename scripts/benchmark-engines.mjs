/**
 * Browser-engine benchmark pack (Journey Next Engine, Phase 2).
 *
 * Measures one engine per invocation with a stated host and measurement
 * boundary: browser startup, real Journey discovery over synthetic scale
 * pages, parallel discovery and a repeated open/close loop for leak checks.
 * Run the script with the same operating-system environment for both engines
 * to compare them - inside WSL2 Ubuntu (Linux Node 26 with Playwright's Linux
 * Chromium, Blood in the same distro) for paired numbers. Chromium launched
 * from Windows and Blood in WSL2 live on different hosts and are not directly
 * comparable.
 *
 * Usage:
 *   node scripts/benchmark-engines.mjs --engine chromium [--runs 10] [--ops-runs 2]
 *   node scripts/benchmark-engines.mjs --engine blood [--cdp http://127.0.0.1:9222]
 *     [--pages 1,10,50,100] [--parallel 1,2,4] [--leak-cycles 50]
 *     [--modes startup,discovery,parallel,leak] [--blood-browser-bin <path>]
 *     [--fixture-url http://127.0.0.1:PORT] [--out <file>]
 *
 * Requires a prior `pnpm build` for the discovery and parallel modes (they call
 * the built @journey/core discover()). Without --fixture-url the script serves
 * its own loopback fixture pages; --fixture-url points at an external server
 * that serves the same /landing/ and /scale/<count>/page-<i> paths (the path
 * Blood inside WSL2 needs when the driver runs on Windows).
 *
 * Exit code 0 means every requested mode completed; mode failures are recorded
 * in the JSON `errors` array and make the script exit 1. Performance numbers
 * never fail the script.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { arch, cpus, platform as osPlatform, release, totalmem } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { treeTotals, listProcesses, startProcessTreeSampler } from './lib/process-tree.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const failUsage = (message) => {
  console.error(message);
  console.error(
    'Usage: node scripts/benchmark-engines.mjs --engine chromium|blood [--cdp <url>] [--runs n] [--ops-runs n]',
  );
  console.error(
    '  [--pages 1,10,50,100] [--parallel 1,2,4] [--leak-cycles n] [--modes startup,discovery,parallel,leak]',
  );
  console.error('  [--blood-browser-bin <path>] [--fixture-url <url>] [--out <file>]');
  process.exit(2);
};

const engine = argValue('--engine', '');
if (engine !== 'chromium' && engine !== 'blood') failUsage(`Unknown --engine "${engine}".`);

function positiveInt(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) failUsage(`${name} must be a positive integer.`);
  return parsed;
}

function positiveList(value, name) {
  const parsed = String(value)
    .split(',')
    .map((entry) => Number(entry.trim()));
  if (parsed.length === 0 || parsed.some((entry) => !Number.isInteger(entry) || entry < 1)) {
    failUsage(`${name} must be a comma-separated list of positive integers.`);
  }
  return parsed;
}

const cdpUrl = argValue(
  '--cdp',
  process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222',
).replace(/\/+$/, '');
const runs = positiveInt(argValue('--runs', '10'), '--runs');
const opsRuns = positiveInt(argValue('--ops-runs', '2'), '--ops-runs');
const pagesList = positiveList(argValue('--pages', '1,10,50,100'), '--pages');
const parallelList = positiveList(argValue('--parallel', '1,2,4'), '--parallel');
const leakCycles = positiveInt(argValue('--leak-cycles', '50'), '--leak-cycles');
const modes = String(argValue('--modes', 'startup,discovery,parallel,leak'))
  .split(',')
  .map((mode) => mode.trim())
  .filter(Boolean);
const allowedModes = new Set(['startup', 'startup-single', 'discovery', 'parallel', 'leak']);
for (const mode of modes) {
  if (!allowedModes.has(mode)) failUsage(`Unknown mode "${mode}".`);
}
const bloodBrowserBin = argValue('--blood-browser-bin', null);
const outFile = argValue('--out', join(root, 'artifacts', 'engine-benchmark', `${engine}.json`));
const fixtureArg = argValue('--fixture-url', null);
const fixtureBaseArg = fixtureArg ? fixtureArg.replace(/\/+$/, '') : null;

const MB = 1024 * 1024;
const round1 = (value) => Math.round(value * 10) / 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errorText = (error) => (error instanceof Error ? error.message : String(error));

function medianSorted(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Nearest-rank percentile on an ascending array. */
function percentileSorted(sorted, fraction) {
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

function stats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    n: sorted.length,
    medianMs: round1(medianSorted(sorted)),
    p95Ms: round1(percentileSorted(sorted, 0.95)),
    minMs: round1(sorted[0]),
    maxMs: round1(sorted[sorted.length - 1]),
    meanMs: round1(sum / sorted.length),
  };
}

function bytesStats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    n: sorted.length,
    medianBytes: Math.round(medianSorted(sorted)),
    p95Bytes: Math.round(percentileSorted(sorted, 0.95)),
    minBytes: sorted[0],
    maxBytes: sorted[sorted.length - 1],
    meanBytes: Math.round(sum / sorted.length),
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

const coreExplorerPath = join(root, 'packages', 'core', 'dist', 'explorer', 'index.js');
let core = null;
if (modes.includes('discovery') || modes.includes('parallel')) {
  if (!existsSync(coreExplorerPath)) {
    console.error(`Missing ${coreExplorerPath}. Run "pnpm build" before the engine benchmark.`);
    process.exit(2);
  }
  core = await import(pathToFileURL(coreExplorerPath).href);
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

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const fixtureRoot = join(root, 'tests', 'fixtures');

/** Deterministic same-origin page set: page-0 links to every other page. */
function scalePageHtml(count, index) {
  const links = [];
  if (index === 0) {
    for (let i = 1; i < count; i += 1) {
      links.push(`<a href="/scale/${count}/page-${i}">Page ${i}</a>`);
    }
  } else {
    links.push(`<a href="/scale/${count}/page-0">Page 0</a>`);
  }
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Scale page ${index} of ${count}</title></head>
<body>
<header><h1>Scale page ${index} of ${count}</h1><nav>${links.join(' ')}</nav></header>
<main>
<section><h2>Overview ${index}</h2><p>Deterministic discovery workload page ${index}.</p><button type="button">Primary action ${index}</button><button type="button">Secondary action ${index}</button></section>
<section><h2>Details ${index}</h2><p>Row ${index} with stable text.</p></section>
</main>
</body>
</html>`;
}

function startFixtureServer() {
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const scale = /^\/scale\/(\d+)\/page-(\d+)\/?$/.exec(pathname);
    if (scale) {
      const count = Number(scale[1]);
      const index = Number(scale[2]);
      if (count >= 1 && count <= 1_000 && index >= 0 && index < count) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(scalePageHtml(count, index));
        return;
      }
      response.writeHead(404).end('not found');
      return;
    }
    // Static fixture files (landing, docs, pricing, forms), never outside the
    // fixture directory.
    const relative = normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const asIndex = join(fixtureRoot, relative, 'index.html');
    const direct = join(fixtureRoot, relative);
    const target = existsSync(asIndex) && statSync(asIndex).isFile() ? asIndex : direct;
    if (existsSync(target) && statSync(target).isFile()) {
      response.writeHead(200, {
        'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      });
      response.end(readFileSync(target));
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
if (!fixtureBase && !modes.includes('startup-single')) {
  const started = await startFixtureServer();
  fixtureServer = started.server;
  fixtureBase = started.base;
}

const versions = { playwright: playwrightVersion, engine: null, blood: null };
function recordEngineVersion(version) {
  if (typeof version === 'string' && versions.engine === null) versions.engine = version;
}

async function probeBloodVersion(url) {
  try {
    const response = await fetch(`${url}/json/version`, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok) return null;
    const body = await response.json();
    return {
      browser: typeof body.Browser === 'string' ? body.Browser : null,
      userAgent: typeof body['User-Agent'] === 'string' ? body['User-Agent'] : null,
    };
  } catch {
    return null;
  }
}

// Internal single-sample mode used by measureChromiumColdLaunch(): one fresh
// Node process, one Chromium launch, one JSON line on stdout.
if (modes.includes('startup-single')) {
  try {
    const started = performance.now();
    const browser = await chromium.launch({ headless: true });
    const launchMs = performance.now() - started;
    const version = browser.version();
    const closeStarted = performance.now();
    await browser.close();
    const closeMs = performance.now() - closeStarted;
    console.log(JSON.stringify({ launchMs: round1(launchMs), closeMs: round1(closeMs), version }));
  } finally {
    fixtureServer?.close();
  }
  process.exit(0);
}

function spawnCollect(command, commandArgs) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let spawnError = null;
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, error: spawnError });
    });
  });
}

/**
 * Chromium cold launch: every sample launches Chromium from a fresh Node
 * process (this script in the internal `startup-single` mode), so Playwright
 * and the browser start without anything warmed up in-process.
 */
async function measureChromiumColdLaunch() {
  const launchMs = [];
  const closeMs = [];
  const script = fileURLToPath(import.meta.url);
  for (let i = 0; i < runs; i += 1) {
    const outcome = await spawnCollect(process.execPath, [
      script,
      '--engine',
      'chromium',
      '--modes',
      'startup-single',
      '--runs',
      '1',
    ]);
    if (outcome.error || outcome.code !== 0) {
      const detail = outcome.error
        ? errorText(outcome.error)
        : outcome.stderr.trim() || `exit ${outcome.code}`;
      throw new Error(`cold launch child failed: ${detail.slice(-300)}`);
    }
    const line = outcome.stdout
      .split(/\r?\n/)
      .filter((entry) => entry.trim().startsWith('{'))
      .pop();
    if (!line) throw new Error('cold launch child printed no JSON result');
    const parsed = JSON.parse(line);
    if (typeof parsed.launchMs !== 'number' || typeof parsed.closeMs !== 'number') {
      throw new Error('cold launch child returned malformed JSON');
    }
    launchMs.push(parsed.launchMs);
    closeMs.push(parsed.closeMs);
  }
  return { launch: stats(launchMs), close: stats(closeMs) };
}

async function measureStartup() {
  if (engine === 'chromium') {
    const cold = await measureChromiumColdLaunch();
    const warm = await chromium.launch({ headless: true });
    recordEngineVersion(warm.version());
    await warm.close();
    const launchMs = [];
    const closeMs = [];
    const peaks = [];
    for (let i = 0; i < runs; i += 1) {
      const sampler = startProcessTreeSampler(process.pid, { intervalMs: 100, immediate: false });
      const launchStarted = performance.now();
      const browser = await chromium.launch({ headless: true });
      launchMs.push(performance.now() - launchStarted);
      recordEngineVersion(browser.version());
      // One snapshot while the browser is alive: Windows CIM queries take
      // seconds, so a periodic sampler alone would miss a short launch.
      await sampler.sampleNow();
      const closeStarted = performance.now();
      await browser.close();
      closeMs.push(performance.now() - closeStarted);
      const tree = await sampler.stop();
      peaks.push(tree.peakBytes);
    }
    const sortedPeaks = [...peaks].sort((a, b) => a - b);
    return {
      mode: 'chromium-launch',
      warmUp: true,
      coldLaunch: cold.launch,
      coldClose: cold.close,
      warmLaunch: stats(launchMs),
      // `launch` stays the warm-launch stats for existing consumers.
      launch: stats(launchMs),
      close: stats(closeMs),
      peakTreeBytes: bytesStats(peaks),
      peakTreeMB: {
        median: round1(medianSorted(sortedPeaks) / MB),
        max: round1(sortedPeaks[sortedPeaks.length - 1] / MB),
      },
    };
  }

  const warm = await chromium.connectOverCDP(cdpUrl);
  recordEngineVersion(warm.version());
  await warm.close();
  const attachMs = [];
  const closeMs = [];
  const peaks = [];
  for (let i = 0; i < runs; i += 1) {
    const sampler = startProcessTreeSampler(process.pid, { intervalMs: 100, immediate: false });
    const attachStarted = performance.now();
    const browser = await chromium.connectOverCDP(cdpUrl);
    attachMs.push(performance.now() - attachStarted);
    recordEngineVersion(browser.version());
    await sampler.sampleNow();
    const closeStarted = performance.now();
    await browser.close();
    closeMs.push(performance.now() - closeStarted);
    const tree = await sampler.stop();
    peaks.push(tree.peakBytes);
  }

  let coldStart = null;
  let coldStartNote =
    'Pass --blood-browser-bin <path> on a host where Blood runs locally (Linux) to measure the server cold start.';
  if (bloodBrowserBin) {
    try {
      coldStart = [];
      for (let i = 0; i < runs; i += 1) {
        const port = await freeLoopbackPort();
        const base = `http://127.0.0.1:${port}`;
        const started = performance.now();
        const child = spawn(bloodBrowserBin, ['serve', '--cdp', `--port=${port}`], {
          stdio: 'ignore',
          windowsHide: true,
        });
        let spawnError = null;
        child.once('error', (error) => {
          spawnError = error;
        });
        let ready = false;
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          if (spawnError || child.exitCode !== null) break;
          try {
            const response = await fetch(`${base}/json/version`, {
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
        if (!ready) {
          if (child.exitCode === null) child.kill('SIGKILL');
          throw new Error(
            spawnError
              ? `Could not start ${bloodBrowserBin}: ${errorText(spawnError)}`
              : `Blood server did not answer on ${base} within 15 s.`,
          );
        }
        const serverReadyMs = performance.now() - started;
        const attachStarted = performance.now();
        const browser = await chromium.connectOverCDP(base);
        const attach = performance.now() - attachStarted;
        recordEngineVersion(browser.version());
        await browser.close().catch(() => {});
        if (child.exitCode === null) {
          child.kill('SIGTERM');
          if (!(await waitForExit(child, 3_000))) {
            child.kill('SIGKILL');
            await waitForExit(child, 2_000);
          }
        }
        coldStart.push({
          serverReadyMs: round1(serverReadyMs),
          attachMs: round1(attach),
          totalMs: round1(serverReadyMs + attach),
        });
      }
      coldStartNote = `Spawned ${bloodBrowserBin} serve --cdp on a free loopback port; serverReady is /json/version readiness.`;
    } catch (error) {
      coldStart = null;
      coldStartNote = `Cold start failed: ${errorText(error)}`;
    }
  }

  const coldStartStats = coldStart
    ? {
        total: stats(coldStart.map((entry) => entry.totalMs)),
        serverReady: stats(coldStart.map((entry) => entry.serverReadyMs)),
        attach: stats(coldStart.map((entry) => entry.attachMs)),
      }
    : null;
  const sortedPeaks = [...peaks].sort((a, b) => a - b);
  return {
    mode: 'blood-attach',
    cdpUrl,
    warmUp: true,
    attach: stats(attachMs),
    close: stats(closeMs),
    peakTreeBytes: bytesStats(peaks),
    peakTreeMB: {
      median: round1(medianSorted(sortedPeaks) / MB),
      max: round1(sortedPeaks[sortedPeaks.length - 1] / MB),
    },
    coldStart,
    coldStartStats,
    coldStartNote,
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

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveExit(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', () => finish(true));
  });
}

function discoveryOptions(maxPages) {
  return {
    ...core.DEFAULT_EXPLORER_OPTIONS,
    maxPages,
    maxDepth: 1,
    timeoutMs: 120_000,
    headless: true,
    browserEngine: engine,
    ...(engine === 'blood' ? { bloodCdpUrl: cdpUrl } : {}),
    settleMaxMs: 50,
  };
}

async function runDiscoveryOnce(maxPages) {
  const sampler = startProcessTreeSampler(process.pid, { intervalMs: 100 });
  const started = performance.now();
  try {
    const result = await core.discover(
      `${fixtureBase}/scale/${maxPages}/page-0`,
      discoveryOptions(maxPages),
    );
    const wallMs = Math.round(performance.now() - started);
    const tree = await sampler.stop();
    return {
      maxPages,
      wallMs,
      pagesVisited: result.diagnostics?.pagesVisited ?? result.pages.length,
      stopReason: result.diagnostics?.stopReason ?? null,
      selectedEngine: result.engine?.engine ?? null,
      engineReason: result.engine?.reason ?? null,
      peakTreeBytes: tree.peakBytes,
      peakTreeMB: round1(tree.peakBytes / MB),
      samples: tree.samples,
    };
  } catch (error) {
    await sampler.stop();
    throw error;
  }
}

async function measureDiscovery() {
  const results = [];
  for (const count of pagesList) {
    const iterationResults = [];
    for (let i = 0; i < opsRuns; i += 1) {
      iterationResults.push(await runDiscoveryOnce(count));
    }
    const wallValues = iterationResults.map((entry) => entry.wallMs);
    const peakValues = iterationResults.map((entry) => entry.peakTreeBytes);
    const sortedPeaks = [...peakValues].sort((a, b) => a - b);
    results.push({
      pages: count,
      runs: iterationResults,
      wall: stats(wallValues),
      peakTreeBytes: bytesStats(peakValues),
      peakTreeMB: { median: round1(medianSorted(sortedPeaks) / MB) },
      pagesVisited: iterationResults.map((entry) => entry.pagesVisited),
      stopReasons: iterationResults.map((entry) => entry.stopReason),
      selectedEngines: iterationResults.map((entry) => entry.selectedEngine),
      engineReasons: iterationResults.map((entry) => entry.engineReason),
    });
  }
  return results;
}

async function runParallelOnce(count) {
  const sampler = startProcessTreeSampler(process.pid, { intervalMs: 100 });
  const started = performance.now();
  try {
    const outcomes = await Promise.allSettled(
      Array.from({ length: count }, () =>
        core.discover(`${fixtureBase}/scale/10/page-0`, discoveryOptions(10)),
      ),
    );
    const wallMs = Math.round(performance.now() - started);
    const tree = await sampler.stop();
    const failures = outcomes
      .filter((outcome) => outcome.status === 'rejected')
      .slice(0, 3)
      .map((outcome) => errorText(outcome.reason));
    return {
      parallel: count,
      wallMs,
      pagesVisited: outcomes.reduce(
        (total, outcome) =>
          total +
          (outcome.status === 'fulfilled'
            ? (outcome.value.diagnostics?.pagesVisited ?? outcome.value.pages.length)
            : 0),
        0,
      ),
      failed: outcomes.filter((outcome) => outcome.status === 'rejected').length,
      ...(failures.length > 0 ? { failures } : {}),
      peakTreeBytes: tree.peakBytes,
      peakTreeMB: round1(tree.peakBytes / MB),
      samples: tree.samples,
    };
  } catch (error) {
    await sampler.stop();
    throw error;
  }
}

async function measureParallel() {
  const results = [];
  for (const count of parallelList) results.push(await runParallelOnce(count));
  return results;
}

async function measureLeak(cycles) {
  const samplesAt = new Set([1, cycles]);
  for (let cycle = 10; cycle < cycles; cycle += 10) samplesAt.add(cycle);
  const samples = [];
  let completed = 0;
  let failures = 0;
  let consecutiveFailures = 0;
  let lastError = null;

  const takeSample = async (cycle) => {
    const table = await listProcesses({ commandLine: process.platform === 'linux' });
    const totals = treeTotals(process.pid, table);
    const sample = {
      cycle,
      treeMB: round1(totals.bytes / MB),
      treeCpuMs: Math.round(totals.cpuMs),
    };
    if (process.platform === 'linux') {
      const bloodProcesses = table.filter(
        (row) => /blood-browser/.test(row.commandLine) && /\bserve\b/.test(row.commandLine),
      );
      sample.bloodServerMB = round1(
        bloodProcesses.reduce((total, row) => total + row.bytes, 0) / MB,
      );
      sample.bloodServerProcesses = bloodProcesses.length;
    }
    return sample;
  };

  for (let cycle = 1; cycle <= cycles; cycle += 1) {
    try {
      const browser =
        engine === 'blood'
          ? await chromium.connectOverCDP(cdpUrl)
          : await chromium.launch({ headless: true });
      try {
        recordEngineVersion(browser.version());
        const context = await browser.newContext({
          viewport: { width: 1920, height: 1080 },
          acceptDownloads: false,
          serviceWorkers: 'block',
        });
        try {
          const page = await context.newPage();
          await page.goto(`${fixtureBase}/landing/`, { waitUntil: 'load', timeout: 20_000 });
        } finally {
          await context.close().catch(() => {});
        }
      } finally {
        await browser.close().catch(() => {});
      }
      completed += 1;
      consecutiveFailures = 0;
    } catch (error) {
      failures += 1;
      consecutiveFailures += 1;
      lastError = errorText(error);
      if (consecutiveFailures >= 5) break;
    }
    if (samplesAt.has(cycle)) samples.push(await takeSample(cycle));
  }

  const slope = (values) => {
    if (values.length < 2) return null;
    const first = values[0];
    const last = values[values.length - 1];
    const steps = (last.cycle - first.cycle) / 10;
    if (steps <= 0) return null;
    return round1((last.mb - first.mb) / steps);
  };
  const treeSeries = samples.map((sample) => ({ cycle: sample.cycle, mb: sample.treeMB }));
  const bloodSeries = samples
    .filter((sample) => typeof sample.bloodServerMB === 'number')
    .map((sample) => ({ cycle: sample.cycle, mb: sample.bloodServerMB }));
  const firstTree = treeSeries[0] ?? null;
  const lastTree = treeSeries[treeSeries.length - 1] ?? null;
  const bloodServer =
    process.platform === 'linux' && bloodSeries.length > 0
      ? {
          firstMB: bloodSeries[0].mb,
          lastMB: bloodSeries[bloodSeries.length - 1].mb,
          slopeMBPer10Cycles: slope(bloodSeries),
        }
      : null;

  return {
    cyclesRequested: cycles,
    completed,
    failures,
    ...(lastError && failures > 0 ? { lastError } : {}),
    stoppedEarly: completed + failures < cycles ? 'five consecutive failures' : null,
    samples,
    tree: {
      firstMB: firstTree?.mb ?? null,
      lastMB: lastTree?.mb ?? null,
      slopeMBPer10Cycles: slope(treeSeries),
    },
    bloodServer,
    ...(bloodServer === null
      ? {
          bloodServerNote:
            process.platform === 'linux'
              ? 'No blood-browser serve process was found while sampling.'
              : 'Blood server memory is only sampled when this script runs on Linux with Blood in the same namespace.',
        }
      : {}),
  };
}

const errors = [];
const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: hostInfo(),
  engine,
  cdpUrl: engine === 'blood' ? cdpUrl : null,
  fixtureBase,
  versions,
  measurement: {
    hostBoundary:
      'Compare engines only within the same operating-system environment. Paired numbers come from running this script inside WSL2 Ubuntu for both engines; Chromium on Windows versus Blood in WSL2 are different hosts.',
    processTree:
      'Sampler covers this Node process and its local descendants. Windows snapshots use asynchronous PowerShell CIM queries (seconds per snapshot on the reference machine); Linux reads /proc. Working sets count shared pages once per process.',
    cpu: 'Cumulative CPU time summed over live tree processes at each snapshot; processes that exit between snapshots are not counted.',
    bloodServer:
      'The Blood server is an external process. Its memory is sampled separately in the leak mode on Linux (command line containing blood-browser and serve); elsewhere it is reported as null.',
    startup:
      'Chromium cold launch times a single launch in a fresh Node process per sample; warm launch times repeated launches in this process after one warm-up. Times exclude sampling; memory is one snapshot taken while the browser is open. Blood attach times connectOverCDP to the running server; cold start spawns the binary on a free loopback port and measures readiness plus attach (--runs samples).',
    discovery:
      'Real @journey/core discover() from packages/core/dist on synthetic same-origin scale pages: maxPages=N, maxDepth=1, 120 s timeout, 50 ms settle, headless.',
    parallel:
      'Concurrent discover() calls in this process on the 10-page scale fixture; wall time and process-tree memory cover the whole batch.',
    leak: 'Repeated browser launch/attach, new context, landing page load and close; memory is sampled at cycle 1, every 10th cycle and the last cycle.',
  },
  modes: {},
  errors,
};

try {
  if (engine === 'blood') versions.blood = await probeBloodVersion(cdpUrl);

  if (modes.includes('startup')) {
    try {
      const startup = await measureStartup();
      result.modes.startup = startup;
      if (startup.mode === 'chromium-launch') {
        console.log(
          `startup chromium cold launch: median ${startup.coldLaunch.medianMs} ms (p95 ${startup.coldLaunch.p95Ms}, min ${startup.coldLaunch.minMs}, max ${startup.coldLaunch.maxMs}, n ${startup.coldLaunch.n})`,
        );
        console.log(
          `startup chromium warm launch: median ${startup.launch.medianMs} ms (p95 ${startup.launch.p95Ms}, min ${startup.launch.minMs}, max ${startup.launch.maxMs}, n ${startup.launch.n}), close median ${startup.close.medianMs} ms, peak tree ${startup.peakTreeMB.median} MB`,
        );
      } else {
        console.log(
          `startup blood attach: median ${startup.attach.medianMs} ms (p95 ${startup.attach.p95Ms}, min ${startup.attach.minMs}, max ${startup.attach.maxMs}, n ${startup.attach.n}), close median ${startup.close.medianMs} ms, peak node tree ${startup.peakTreeMB.median} MB`,
        );
        if (startup.coldStartStats) {
          const cold = startup.coldStartStats.total;
          console.log(
            `startup blood cold: total median ${cold.medianMs} ms (p95 ${cold.p95Ms}, min ${cold.minMs}, max ${cold.maxMs}, n ${cold.n}; server ready + attach)`,
          );
        }
      }
    } catch (error) {
      errors.push(`startup: ${errorText(error)}`);
      result.modes.startup = null;
      console.error(`startup failed: ${errorText(error)}`);
    }
  }

  if (modes.includes('discovery')) {
    try {
      const discovery = await measureDiscovery();
      result.modes.discovery = discovery;
      for (const entry of discovery) {
        console.log(
          `discovery ${entry.pages} page(s): median ${entry.wall?.medianMs} ms, pages visited ${entry.pagesVisited.join('/')}, stop ${entry.stopReasons.join('/')}, peak tree ${entry.peakTreeMB.median} MB`,
        );
      }
    } catch (error) {
      errors.push(`discovery: ${errorText(error)}`);
      result.modes.discovery = null;
      console.error(`discovery failed: ${errorText(error)}`);
    }
  }

  if (modes.includes('parallel')) {
    try {
      const parallel = await measureParallel();
      result.modes.parallel = parallel;
      for (const entry of parallel) {
        console.log(
          `parallel ${entry.parallel}: wall ${entry.wallMs} ms, pages visited ${entry.pagesVisited}, failed ${entry.failed}, peak tree ${entry.peakTreeMB} MB`,
        );
      }
    } catch (error) {
      errors.push(`parallel: ${errorText(error)}`);
      result.modes.parallel = null;
      console.error(`parallel failed: ${errorText(error)}`);
    }
  }

  if (modes.includes('leak')) {
    try {
      const leak = await measureLeak(leakCycles);
      result.modes.leak = leak;
      console.log(
        `leak: ${leak.completed}/${leak.cyclesRequested} cycles, failures ${leak.failures}, tree ${leak.tree.firstMB} -> ${leak.tree.lastMB} MB (slope ${leak.tree.slopeMBPer10Cycles} MB/10 cycles)${leak.bloodServer ? `, blood server ${leak.bloodServer.firstMB} -> ${leak.bloodServer.lastMB} MB` : ''}`,
      );
    } catch (error) {
      errors.push(`leak: ${errorText(error)}`);
      result.modes.leak = null;
      console.error(`leak failed: ${errorText(error)}`);
    }
  }
} finally {
  fixtureServer?.close();
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Wrote ${outFile}`);
process.exit(errors.length > 0 ? 1 : 0);
