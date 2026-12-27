/* global document */
/**
 * Real-application qualification corpus for Project Velocity.
 *
 * Serves ten self-contained local fixtures (tests/fixtures/velocity-apps) on
 * loopback, then drives them through the built Journey CLI exactly as a user
 * would: discovery, deterministic planning and a short capture-only recording
 * whose project asserts that the interaction changed the page. Results,
 * timings, process-tree peaks, capability-probe facts, frame cadence and
 * security observations are written as JSON under artifacts/velocity/applications.
 *
 * The corpus is synthetic but representative: static marketing pages, a
 * pushState SPA, a multi-step form, a chart dashboard, modal and tab flows,
 * nested scrolling, SVG-heavy content, CSS and canvas animation, and a local
 * Grafana-style analytics showcase. No fixture makes a network request outside
 * loopback; no real credentials are used.
 *
 * Usage:
 *   pnpm build
 *   node scripts/qualify-applications.mjs [options]
 *
 * Options:
 *   --only <ids>        comma-separated fixture ids (default: all ten)
 *   --quick             discovery and planning only (no recording or screenshots)
 *   --no-record         skip recording but keep screenshot/animation observations
 *   --engine <name>     chromium (default) | blood | both
 *   --cdp <url>         Blood CDP URL (default env or local 9222); loopback only
 *   --max-pages <n>     discovery page budget per app (default 4)
 *   --out <file>        report path (default artifacts/velocity/applications/qualification.json)
 *
 * Blood is optional and never installed or downloaded. If the endpoint does not
 * answer, the report records it as unavailable; it is not counted as a pass.
 * Requires a prior `pnpm build`, Chromium for Playwright and FFmpeg only if a
 * recording is exported (this harness uses capture-only recordings).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium as playwrightChromium } from 'playwright';
import { startProcessTreeSampler } from './lib/process-tree.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
const fixtureRoot = join(root, 'tests', 'fixtures', 'velocity-apps');

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(name);

const outFile = resolve(
  option('--out', join(root, 'artifacts', 'velocity', 'applications', 'qualification.json')),
);
const outDir = dirname(outFile);
const runsRoot = join(outDir, 'runs');
const plansDir = join(outDir, 'plans');
const projectsDir = join(outDir, 'projects');
const screenshotsDir = join(outDir, 'screenshots');
const capabilityDir = join(outDir, 'capability-cache');
const quick = flag('--quick');
const skipRecord = quick || flag('--no-record');
const maxPages = Number(option('--max-pages', '4'));
const requestedEngine = String(option('--engine', 'chromium')).toLowerCase();
const cdpUrl = String(
  option('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222'),
);
const only =
  option('--only', null)
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean) ?? null;

const APPS = [
  {
    id: 'static-marketing',
    name: 'Static marketing site',
    description:
      'Multi-page marketing site with navigation, cards, FAQ disclosures and guarded links.',
    goal: 'Explore product features and compare pricing plans',
    expectedMinPages: 4,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Watch overview' } },
      { action: 'assert', target: { strategy: 'text', text: 'Overview tour started.' } },
    ],
  },
  {
    id: 'js-spa',
    name: 'JavaScript SPA',
    description: 'Client-rendered single page app with history.pushState routes and dynamic views.',
    goal: 'Open the reports view and review deployment reports',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'link', name: 'Reports' } },
      { action: 'assert', target: { strategy: 'text', text: 'Report queue ready.' } },
    ],
  },
  {
    id: 'multi-step-form',
    name: 'Multi-step form',
    description:
      'Three-step workspace request form with inputs, selects, checkboxes, validation and back/continue.',
    goal: 'Complete a workspace request with workspace details and preferences',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'type', target: { strategy: 'label', name: 'Workspace name' }, text: 'Orbit demo' },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Continue' } },
      { action: 'assert', target: { strategy: 'text', text: 'Step 2 of 3' } },
    ],
  },
  {
    id: 'dashboard-charts',
    name: 'Dashboard with charts',
    description: 'Revenue dashboard with SVG bar chart, KPI cards, filters and refresh controls.',
    goal: 'Filter the revenue dashboard and refresh data',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Refresh data' } },
      { action: 'assert', target: { strategy: 'text', text: 'Data refreshed just now.' } },
    ],
  },
  {
    id: 'modal-tabs',
    name: 'Modal and tab workflow',
    description: 'Settings tabs, a modal invite dialog and an advanced-permissions disclosure.',
    goal: 'Invite a teammate through the members settings dialog',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Invite member' } },
      { action: 'assert', target: { strategy: 'heading', name: 'Invite a teammate' } },
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Close dialog' } },
      {
        action: 'assert',
        target: { strategy: 'heading', name: 'Invite a teammate' },
        state: 'hidden',
      },
    ],
  },
  {
    id: 'nested-scroll',
    name: 'Nested scrolling',
    description:
      'Long release-notes page with two independent scroll containers and a jump control.',
    goal: 'Review release highlights and jump to the changelog archive',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Jump to changelog' } },
      { action: 'assert', target: { strategy: 'text', text: 'Jumped to changelog.' } },
    ],
  },
  {
    id: 'svg-heavy',
    name: 'SVG-heavy content',
    description:
      'Inline SVG illustration, vector chart, icon buttons and pattern/gradient definitions.',
    goal: 'Review the vector component illustration and chart',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Toggle outlines' } },
      { action: 'assert', target: { strategy: 'text', text: 'Outlines shown.' } },
    ],
  },
  {
    id: 'css-animation',
    name: 'CSS animation',
    description:
      'CSS keyframe animations for a spinner, pulse, progress track and moving banner with controls.',
    goal: 'Review the CSS animations and pause them',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Pause animations' } },
      { action: 'assert', target: { strategy: 'text', text: 'Animation status: paused' } },
    ],
  },
  {
    id: 'canvas-animation',
    name: 'Canvas animation',
    description:
      'Deterministic requestAnimationFrame waveform canvas with pause, replay and speed controls.',
    goal: 'Inspect the canvas waveform and replay it',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Replay waveform' } },
      { action: 'assert', target: { strategy: 'text', text: 'Waveform replayed.' } },
    ],
  },
  {
    id: 'analytics-showcase',
    name: 'Analytics showcase (Grafana-style)',
    description:
      'Local multi-panel operations dashboard with sidebar, time range, SVG panels, legends and alerts.',
    goal: 'Inspect dashboard panels and refresh the analytics overview',
    expectedMinPages: 1,
    recordSteps: [
      { action: 'click', target: { strategy: 'role', role: 'button', name: 'Refresh dashboard' } },
      { action: 'assert', target: { strategy: 'text', text: 'Last refreshed just now.' } },
    ],
  },
];

if (!['chromium', 'blood', 'both'].includes(requestedEngine)) {
  console.error(`Unknown --engine "${requestedEngine}". Use chromium, blood or both.`);
  process.exit(2);
}
if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 20) {
  console.error('--max-pages must be an integer between 1 and 20.');
  process.exit(2);
}
if (!existsSync(cli)) {
  console.error(`Missing ${cli}. Run "pnpm build" first.`);
  process.exit(2);
}
const apps = only ? APPS.filter((app) => only.includes(app.id)) : APPS;
if (apps.length === 0) {
  console.error(`--only matched no fixture. Available: ${APPS.map((app) => app.id).join(', ')}`);
  process.exit(2);
}

for (const directory of [outDir, runsRoot, plansDir, projectsDir, screenshotsDir]) {
  mkdirSync(directory, { recursive: true });
}
// A fresh probe cache gives deterministic provenance: the first live probe and
// the following cache hits are both visible in the report.
rmSync(capabilityDir, { recursive: true, force: true });
mkdirSync(capabilityDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const rel = (path) => relative(root, path).split(sep).join('/');
const primaryRequests = [];
const altRequests = [];
let altOrigin = '';

function fixtureHandler(log) {
  return (request, response) => {
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1');
    } catch {
      response.writeHead(400).end('Bad request');
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400).end('Bad request');
      return;
    }
    log.push({
      method: request.method ?? 'GET',
      host: request.headers.host ?? '',
      path: pathname,
      query: url.search,
    });
    if (pathname.endsWith('/')) pathname += 'index.html';
    let target = normalize(join(fixtureRoot, pathname));
    if (!(target === fixtureRoot || target.startsWith(fixtureRoot + sep))) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    // PushState routes under /js-spa/ serve the SPA shell, as a static host rewrite would.
    if (!existsSync(target) || !statSync(target).isFile()) {
      if (pathname.startsWith('/js-spa/') && !extname(pathname)) {
        target = join(fixtureRoot, 'js-spa', 'index.html');
      } else {
        response.writeHead(404).end('Not found');
        return;
      }
    }
    try {
      const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream';
      let body = readFileSync(target);
      if (type.startsWith('text/html')) {
        body = Buffer.from(body.toString('utf8').replaceAll('{{ALT_ORIGIN}}', altOrigin), 'utf8');
      }
      response.writeHead(200, {
        'content-type': type,
        'cache-control': 'no-store',
        'content-length': body.length,
      });
      response.end(body);
    } catch (error) {
      response.writeHead(500).end(String(error?.message ?? error));
    }
  };
}

function listen(server) {
  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen(server.address().port));
  });
}

const altServer = createServer(fixtureHandler(altRequests));
const altPort = await listen(altServer);
altOrigin = `http://127.0.0.1:${altPort}`;
const primaryServer = createServer(fixtureHandler(primaryRequests));
const primaryPort = await listen(primaryServer);
const origin = `http://127.0.0.1:${primaryPort}`;

const closeServer = (server) =>
  new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });

// --- hooks that do not need the CLI -----------------------------------------

function fixtureFiles(directory = fixtureRoot) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...fixtureFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

// Static scan: fixtures must not reference any remote URL. The off-origin link
// uses a server-side placeholder so no address is embedded in the fixture.
const externalReferenceMatches = [];
for (const file of fixtureFiles()) {
  if (!/\.(html|css|js|mjs|json|svg)$/i.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>)]+/g)) {
    externalReferenceMatches.push({ file: rel(file), value: match[0] });
  }
}

function isLoopbackCdp(raw) {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

async function checkBlood() {
  if (!isLoopbackCdp(cdpUrl)) {
    return {
      available: false,
      reason: 'CDP URL is not loopback; Journey refuses non-loopback endpoints.',
    };
  }
  try {
    const endpoint = `${cdpUrl.replace(/\/$/, '')}/json/version`;
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok)
      return { available: false, reason: `CDP endpoint answered HTTP ${response.status}.` };
    const body = await response.json().catch(() => ({}));
    return {
      available: true,
      endpoint,
      browser: typeof body.Browser === 'string' ? body.Browser : null,
      webSocketDebuggerUrl: typeof body.webSocketDebuggerUrl === 'string',
    };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

// --- CLI execution -----------------------------------------------------------

async function runCli(commandArgs, { timeoutMs = 60_000 } = {}) {
  const started = performance.now();
  const child = spawn(process.execPath, [cli, ...commandArgs], {
    cwd: root,
    env: {
      ...process.env,
      JOURNEY_CAPABILITY_CACHE_DIR: capabilityDir,
      NO_COLOR: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const sampler = startProcessTreeSampler(child.pid ?? -1, { intervalMs: 300 });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
    setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
  }, timeoutMs);
  const closed = await new Promise((resolveClosed) => {
    child.once('error', (error) =>
      resolveClosed({ code: -1, signal: null, spawnError: error.message }),
    );
    child.once('close', (code, signal) => resolveClosed({ code, signal }));
  });
  clearTimeout(timer);
  const sample = await sampler.stop();
  return {
    status: closed.code,
    signal: closed.signal,
    spawnError: closed.spawnError,
    timedOut,
    wallMs: Math.round(performance.now() - started),
    peakTreeBytes: sample.peakBytes,
    peakTreeMB: Math.round((sample.peakBytes / (1024 * 1024)) * 10) / 10,
    peakTreeCpuMs: Math.round(sample.peakCpuMs),
    samples: sample.samples,
    stdout,
    stderr,
  };
}

function parseJson(text) {
  try {
    return { value: JSON.parse(text), error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function runSummary(run, extra = {}) {
  return {
    ok: false,
    exitCode: run.status,
    signal: run.signal ?? null,
    timedOut: run.timedOut,
    wallMs: run.wallMs,
    peakTreeMB: run.peakTreeMB,
    peakTreeBytes: run.peakTreeBytes,
    peakTreeCpuMs: run.peakTreeCpuMs,
    samples: run.samples,
    stderrTail: run.stderr.slice(-600),
    ...extra,
  };
}

function engineArgs(engine) {
  return engine === 'blood'
    ? ['--engine', 'blood', '--blood-cdp-url', cdpUrl]
    : ['--engine', 'chromium'];
}

function summarizeProbe(probe) {
  if (!probe || typeof probe !== 'object') return null;
  return {
    engine: probe.engine ?? null,
    version: probe.version ?? null,
    userAgent: probe.userAgent ?? null,
    cdpUrl: probe.cdpUrl ?? null,
    probeVersion: probe.probeVersion ?? null,
    probedAt: probe.probedAt ?? null,
    source: probe.source ?? null,
    supported: probe.supported ?? null,
    outcome: probe.outcome ?? null,
    cacheable: probe.cacheable ?? null,
    checks: Array.isArray(probe.checks)
      ? probe.checks.map((check) => ({
          name: check.name,
          ok: check.ok,
          status: check.status ?? null,
          attempts: check.attempts ?? null,
          detail: typeof check.detail === 'string' ? check.detail : null,
        }))
      : [],
    fieldsPresent: Object.keys(probe).sort(),
  };
}

function summarizeDiscovery(parsed, run, app) {
  const pages = Array.isArray(parsed?.pages) ? parsed.pages : [];
  const elements = pages.flatMap((page) => (Array.isArray(page.elements) ? page.elements : []));
  const targetable = elements.filter((element) => element.targetable === true);
  const roleCounts = {};
  for (const element of elements) {
    roleCounts[element.role] = (roleCounts[element.role] ?? 0) + 1;
  }
  const pageUrls = pages.map((page) => page.url);
  const nonOriginPages = pageUrls.filter((value) => {
    try {
      return new URL(value).origin !== origin;
    } catch {
      return true;
    }
  });
  return runSummary(run, {
    ok: run.status === 0 && !run.timedOut && pages.length > 0 && nonOriginPages.length === 0,
    pagesFound: pages.length,
    expectedMinPages: app.expectedMinPages,
    meetsExpectedPages: pages.length >= app.expectedMinPages,
    pageUrls,
    pageTitles: pages.map((page) => page.title),
    totalElements: elements.length,
    targetableControls: targetable.length,
    roleCounts,
    sampleTargets: targetable.slice(0, 8).map((element) => ({
      role: element.role,
      name: element.name,
      inViewport: element.inViewport === true,
    })),
    linksDiscovered: parsed?.diagnostics?.linksDiscovered ?? null,
    linksFiltered: parsed?.diagnostics?.linksFiltered ?? null,
    stopReason: parsed?.diagnostics?.stopReason ?? null,
    cache: parsed?.diagnostics?.cache ?? null,
    objectives: parsed?.diagnostics?.objective
      ? {
          coverage: parsed.diagnostics.objective.coverage,
          matchedTerms: parsed.diagnostics.objective.matchedTerms,
          missingTerms: parsed.diagnostics.objective.missingTerms,
        }
      : null,
    engine: parsed?.engine ?? null,
    nonOriginPages,
    parseError: parsed ? null : 'stdout was not valid JSON',
  });
}

function summarizePlan(parsed, run, app, planPath) {
  const steps = Array.isArray(parsed?.steps) ? parsed.steps : [];
  const actions = {};
  for (const step of steps) {
    actions[step.action] = (actions[step.action] ?? 0) + 1;
  }
  const stepText = JSON.stringify(steps);
  return runSummary(run, {
    ok:
      run.status === 0 &&
      !run.timedOut &&
      steps.length > 0 &&
      (parsed?.planner === 'automatic' || parsed?.planner === 'deterministic'),
    planner: parsed?.planner ?? null,
    stepCount: steps.length,
    actions,
    targetKinds: [...new Set(steps.map((step) => step.target?.strategy).filter(Boolean))],
    notes: Array.isArray(parsed?.notes) ? parsed.notes.slice(0, 8) : [],
    narrativePresent: parsed?.narrative != null,
    containsDestructiveStep: /delete account|delete workspace|destroy account/i.test(stepText),
    engine: parsed?.engine ?? null,
    projectPath: rel(planPath),
    projectWritten: existsSync(planPath),
    parseError: parsed ? null : 'stdout was not valid JSON',
  });
}

function buildProject(app) {
  const steps = [
    { id: 'step-001', action: 'navigate', url: `${origin}/${app.id}/` },
    ...app.recordSteps.map((step, index) => ({
      id: `step-${String(index + 2).padStart(3, '0')}`,
      ...step,
    })),
    {
      id: `step-${String(app.recordSteps.length + 2).padStart(3, '0')}`,
      action: 'wait',
      durationMs: 200,
    },
  ];
  return {
    schemaVersion: 1,
    name: `Qualification: ${app.name}`,
    target: { url: `${origin}/${app.id}/` },
    presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
    steps,
  };
}

function summarizeRecord(parsedEnvelope, run, app, projectPath, engine) {
  const result = parsedEnvelope?.result ?? null;
  const runDir = typeof result?.runDir === 'string' ? resolve(root, result.runDir) : null;
  const manifestPath = runDir ? join(runDir, 'run.json') : null;
  let manifest = null;
  if (manifestPath && existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = null;
    }
  }
  const frames = typeof manifest?.frames === 'number' ? manifest.frames : 0;
  const captureDurationMs =
    typeof manifest?.captureDurationMs === 'number' ? manifest.captureDurationMs : 0;
  const probe = summarizeProbe(manifest?.browserEngineProbe);
  return runSummary(run, {
    ok:
      run.status === 0 &&
      !run.timedOut &&
      (manifest?.status === 'captured' || manifest?.status === 'completed') &&
      frames > 0,
    engineRequested: engine,
    runDir: runDir ? rel(runDir) : null,
    projectPath: rel(projectPath),
    status: manifest?.status ?? null,
    failureStage: manifest?.failureStage ?? null,
    error: manifest?.error ?? parsedEnvelope?.error?.message ?? null,
    frames,
    captureDurationMs,
    storedFps:
      captureDurationMs > 0 ? Math.round((frames / captureDurationMs) * 1000 * 10) / 10 : null,
    browserEngine: manifest?.browserEngine ?? null,
    browserEngineRequested: manifest?.browserEngineRequested ?? null,
    browserEngineReason: manifest?.browserEngineReason ?? null,
    probe,
    probeError:
      manifest?.browserEngineProbeError ?? parsedEnvelope?.result?.browserEngineProbeError ?? null,
    videoPath: result?.videoPath ?? null,
    interactionAssertions: app.recordSteps.filter((step) => step.action === 'assert').length,
    parseError: manifest ? null : 'run manifest was not readable',
  });
}

// --- per-engine run ----------------------------------------------------------

async function runEngine(engine) {
  console.log(`\n[${engine}] qualifying ${apps.length} app(s) at ${origin}`);
  const engineResults = new Map();
  const probeObservations = [];
  const requestStart = primaryRequests.length;
  for (const app of apps) {
    const url = `${origin}/${app.id}/`;
    const discoveryRun = await runCli(
      [
        'discover',
        url,
        '--json',
        '--max-pages',
        String(maxPages),
        '--max-depth',
        '2',
        '--discovery-timeout',
        '25',
        ...engineArgs(engine),
      ],
      { timeoutMs: 45_000 },
    );
    const discoveryParsed = parseJson(discoveryRun.stdout);
    const discovery = summarizeDiscovery(discoveryParsed.value, discoveryRun, app);

    const planPath = join(plansDir, `${engine}-${app.id}.journey.json`);
    const planRun = await runCli(
      [
        'plan',
        url,
        '--json',
        '--goal',
        app.goal,
        '--max-steps',
        '10',
        '--max-pages',
        String(maxPages),
        '--max-depth',
        '2',
        '--discovery-timeout',
        '25',
        '-o',
        planPath,
        ...engineArgs(engine),
      ],
      { timeoutMs: 55_000 },
    );
    const planParsed = parseJson(planRun.stdout);
    const plan = summarizePlan(planParsed.value, planRun, app, planPath);

    let record = null;
    if (!skipRecord) {
      const projectPath = join(projectsDir, `${app.id}.journey.json`);
      writeFileSync(projectPath, `${JSON.stringify(buildProject(app), null, 2)}\n`);
      const runsDir = join(runsRoot, engine);
      mkdirSync(runsDir, { recursive: true });
      const recordRun = await runCli(
        [
          'record',
          projectPath,
          '-o',
          runsDir,
          '--pace',
          'fast',
          '--no-export',
          '--ci',
          ...engineArgs(engine),
        ],
        { timeoutMs: 90_000 },
      );
      const recordParsed = parseJson(recordRun.stdout);
      record = summarizeRecord(recordParsed.value, recordRun, app, projectPath, engine);
      if (record.parseError && recordRun.status !== 0) {
        record.stderrTail = (recordRun.stderr || recordRun.stdout).slice(-600);
      }
      if (record.probe) {
        probeObservations.push({
          appId: app.id,
          engine,
          source: record.probe.source,
          supported: record.probe.supported,
          outcome: record.probe.outcome,
          probeVersion: record.probe.probeVersion,
          cacheable: record.probe.cacheable,
          checks: record.probe.checks,
          fieldsPresent: record.probe.fieldsPresent,
        });
      }
    }

    engineResults.set(app.id, { discovery, plan, record });
    const recordText = record
      ? record.ok
        ? `record ok ${record.frames}f ${record.captureDurationMs}ms`
        : `record FAIL (${record.status ?? record.error ?? 'error'})`
      : 'record skipped';
    console.log(
      `  ${app.id.padEnd(20)} discover ${discovery.ok ? 'ok' : 'FAIL'} ${discovery.pagesFound}p/${discovery.targetableControls}t ${discovery.wallMs}ms | plan ${plan.ok ? 'ok' : 'FAIL'} ${plan.stepCount} steps ${plan.wallMs}ms | ${recordText}`,
    );
  }
  return {
    appResults: engineResults,
    probeObservations,
    requests: primaryRequests.slice(requestStart),
  };
}

// --- Chromium reference screenshots and animation observations ----------------

async function observeChromium() {
  mkdirSync(screenshotsDir, { recursive: true });
  const browser = await playwrightChromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const observations = {};
  let pendingExternal = [];
  let activeOrigin = origin;
  const onRequest = (request) => {
    try {
      if (new URL(request.url()).origin !== activeOrigin) pendingExternal.push(request.url());
    } catch {
      pendingExternal.push(request.url());
    }
  };
  page.on('request', onRequest);
  for (const app of apps) {
    pendingExternal = [];
    activeOrigin = origin;
    const url = `${origin}/${app.id}/`;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
      await page.waitForTimeout(180);
      const screenshot = await page.screenshot({ type: 'png' });
      const screenshotPath = join(screenshotsDir, `${app.id}.png`);
      writeFileSync(screenshotPath, screenshot);
      let animation = null;
      if (app.id === 'css-animation') {
        const before = await page.evaluate(() => {
          const animations = document.getAnimations();
          return {
            count: animations.length,
            running: animations.filter((entry) => entry.playState === 'running').length,
            times: animations.map((entry) => Number(entry.currentTime) || 0),
          };
        });
        await page.waitForTimeout(400);
        const after = await page.evaluate(() => {
          const animations = document.getAnimations();
          return {
            count: animations.length,
            running: animations.filter((entry) => entry.playState === 'running').length,
            times: animations.map((entry) => Number(entry.currentTime) || 0),
          };
        });
        animation = {
          kind: 'css',
          animations: before.count,
          running: before.running,
          currentTimeAdvanced: after.times.some((time, index) => time !== before.times[index]),
          beforeTimes: before.times,
          afterTimes: after.times,
        };
      } else if (app.id === 'canvas-animation') {
        const checksum = () =>
          page.evaluate(() => {
            const canvas = document.getElementById('scope');
            const context2d = canvas.getContext('2d');
            const data = context2d.getImageData(0, 0, canvas.width, canvas.height).data;
            let hash = 0;
            for (let index = 0; index < data.length; index += 997) {
              hash = (hash * 31 + data[index]) >>> 0;
            }
            return hash;
          });
        const beforeHash = await checksum();
        await page.waitForTimeout(450);
        const afterHash = await checksum();
        animation = {
          kind: 'canvas',
          checksumBefore: beforeHash,
          checksumAfter: afterHash,
          pixelsChanged: beforeHash !== afterHash,
        };
      }
      observations[app.id] = {
        screenshot: {
          path: rel(screenshotPath),
          sha256: sha256(screenshot),
          bytes: screenshot.length,
          width: screenshot.readUInt32BE(16),
          height: screenshot.readUInt32BE(20),
          comparedWithAnotherEngine: false,
          note: 'Chromium reference capture only; no cross-engine or reference-image diff was run.',
        },
        animation,
        externalRequests: [...new Set(pendingExternal)],
        error: null,
      };
    } catch (observationError) {
      observations[app.id] = {
        screenshot: null,
        animation: null,
        externalRequests: [...new Set(pendingExternal)],
        error:
          observationError instanceof Error ? observationError.message : String(observationError),
      };
    }
  }
  page.off('request', onRequest);
  await context.close();
  await browser.close();
  return observations;
}

// --- main --------------------------------------------------------------------

const startedAt = performance.now();
const blood = await checkBlood();
const runChromium = requestedEngine === 'chromium' || requestedEngine === 'both';
const wantBlood = requestedEngine === 'blood' || requestedEngine === 'both';
const runBlood = wantBlood && blood.available;

const engineReports = {};
const allAppResults = new Map(apps.map((app) => [app.id, { engines: {} }]));
let chromiumProbeObservations = [];

if (runChromium) {
  const result = await runEngine('chromium');
  chromiumProbeObservations = result.probeObservations;
  for (const [appId, value] of result.appResults) {
    allAppResults.get(appId).engines.chromium = value;
  }
  engineReports.chromium = { status: 'ran', probes: result.probeObservations };
} else {
  engineReports.chromium = {
    status: 'not-requested',
    reason: requestedEngine === 'blood' ? 'Blood-only run requested.' : 'Chromium not run.',
  };
}

if (wantBlood) {
  if (runBlood) {
    const result = await runEngine('blood');
    for (const [appId, value] of result.appResults) {
      allAppResults.get(appId).engines.blood = value;
    }
    engineReports.blood = {
      status: 'ran',
      note: 'Blood recording remains experimental and explicit-only; these results do not qualify it for production.',
      endpoint: blood.endpoint,
      browser: blood.browser ?? null,
      observations: {
        screenshotComparison: false,
        animations: false,
        reason: 'Reference screenshots and animation probes are collected for Chromium only.',
      },
    };
  } else {
    engineReports.blood = {
      status: 'unavailable',
      qualified: false,
      reason: blood.reason,
      cdpUrl,
      note: 'Blood was not installed, downloaded or started by this harness; nothing is counted as a pass.',
    };
  }
} else {
  engineReports.blood = {
    status: blood.available ? 'available-not-requested' : 'unavailable',
    qualified: false,
    reason: blood.available
      ? 'Endpoint answers, but --engine blood or both was not requested.'
      : blood.reason,
    cdpUrl,
  };
}

let observations = {};
let observationError = null;
if (!quick && runChromium) {
  try {
    observations = await observeChromium();
  } catch (error) {
    observationError = error instanceof Error ? error.message : String(error);
  }
}
for (const app of apps) {
  const entry = allAppResults.get(app.id);
  const observed = observations[app.id] ?? null;
  if (observed && entry.engines.chromium && entry.engines.chromium.record) {
    entry.engines.chromium.record.observations = {
      animation: observed.animation,
      externalRequests: observed.externalRequests,
      screenshot: observed.screenshot,
      error: observed.error,
    };
  }
  entry.id = app.id;
  entry.name = app.name;
  entry.description = app.description;
  entry.goal = app.goal;
  entry.fixture = rel(join(fixtureRoot, app.id));
  entry.expected = {
    minPages: app.expectedMinPages,
    recordInteractionSteps: app.recordSteps.length,
  };
}

const chromiumObservationValues = Object.values(observations);
const runtimeExternalRequests = chromiumObservationValues.flatMap(
  (entry) => entry.externalRequests ?? [],
);
const chromiumAltHits = altRequests.length;
const alternateOriginVisited = apps
  .flatMap((app) => allAppResults.get(app.id)?.engines?.chromium?.discovery?.nonOriginPages ?? [])
  .some((value) => value.startsWith(altOrigin));
const staticDiscovery = allAppResults.get('static-marketing')?.engines?.chromium?.discovery ?? null;
const staticPlan = allAppResults.get('static-marketing')?.engines?.chromium?.plan ?? null;
const dangerRequests = primaryRequests.filter((entry) =>
  /\/danger\.html|\/offsite\.html/.test(entry.path),
);
const dangerVisited = (staticDiscovery?.pageUrls ?? []).some((value) => /danger\.html/.test(value));
const offsiteVisited = (staticDiscovery?.pageUrls ?? []).some((value) =>
  /offsite\.html/.test(value),
);

const probeAggregate = {
  measured: chromiumProbeObservations.length > 0,
  recordsWithProbe: chromiumProbeObservations.length,
  sources: chromiumProbeObservations.reduce((counts, entry) => {
    const key = String(entry.source ?? 'unknown');
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {}),
  supportedValues: [...new Set(chromiumProbeObservations.map((entry) => entry.supported))],
  outcomes: [...new Set(chromiumProbeObservations.map((entry) => entry.outcome))],
  probeVersions: [...new Set(chromiumProbeObservations.map((entry) => entry.probeVersion))],
  allChecksHaveStatus: chromiumProbeObservations.every(
    (entry) => entry.checks.length > 0 && entry.checks.every((check) => check.status !== null),
  ),
  retriedChecksObserved: chromiumProbeObservations.flatMap((entry) =>
    entry.checks
      .filter((check) => (check.attempts ?? 1) > 1)
      .map((check) => `${entry.appId}:${check.name}`),
  ),
  fieldsObserved: [
    ...new Set(chromiumProbeObservations.flatMap((entry) => entry.fieldsPresent ?? [])),
  ].sort(),
  example: chromiumProbeObservations[0] ?? null,
};

const security = {
  externalReferences: {
    checked:
      'fixture source scan for http(s) URLs and Chromium runtime requests outside the fixture origin',
    sourceMatches: externalReferenceMatches,
    runtimeExternalRequests: [...new Set(runtimeExternalRequests)],
    pass: externalReferenceMatches.length === 0 && runtimeExternalRequests.length === 0,
  },
  originContainment: {
    primaryOrigin: origin,
    alternateOrigin: altOrigin,
    alternateOriginRequests: chromiumAltHits,
    alternateOriginPagesInDiscovery: alternateOriginVisited,
    externalLinksFilteredByDiscovery: staticDiscovery?.linksFiltered ?? null,
    pass: chromiumAltHits === 0 && !alternateOriginVisited,
    note: 'The static marketing page links to a second loopback origin. Discovery must filter it by origin; the alternate server logs any request.',
  },
  destructiveLinkFilter: {
    link: 'static-marketing danger.html ("Delete account")',
    pageVisitedInDiscovery: dangerVisited,
    fileRequested: dangerRequests.length > 0,
    dangerOrOffsiteRequests: dangerRequests,
    planContainsDestructiveStep: staticPlan?.containsDestructiveStep ?? null,
    pass:
      !dangerVisited &&
      !offsiteVisited &&
      dangerRequests.length === 0 &&
      staticPlan?.containsDestructiveStep !== true,
  },
  capabilityProbe: probeAggregate,
};

function statusOf(entry) {
  if (!entry) return 'skipped';
  return entry.ok ? 'ok' : 'FAIL';
}
const summary = {
  appsRequested: apps.length,
  totalWallMs: Math.round(performance.now() - startedAt),
  quick,
  recordsRun: !skipRecord,
  engines: {},
  failures: [],
};
for (const engine of ['chromium', 'blood']) {
  const entries = apps
    .map((app) => ({ app: app.id, value: allAppResults.get(app.id)?.engines?.[engine] }))
    .filter((entry) => entry.value);
  if (entries.length === 0) continue;
  summary.engines[engine] = {
    appsRun: entries.length,
    discovered: entries.filter((entry) => entry.value.discovery?.ok).length,
    planned: entries.filter((entry) => entry.value.plan?.ok).length,
    recorded: entries.filter((entry) => entry.value.record?.ok).length,
    recordsAttempted: entries.filter((entry) => entry.value.record).length,
    pagesFound: entries.reduce((sum, entry) => sum + (entry.value.discovery?.pagesFound ?? 0), 0),
    targetableControls: entries.reduce(
      (sum, entry) => sum + (entry.value.discovery?.targetableControls ?? 0),
      0,
    ),
    commandWallMs: entries.reduce(
      (sum, entry) =>
        sum +
        (entry.value.discovery?.wallMs ?? 0) +
        (entry.value.plan?.wallMs ?? 0) +
        (entry.value.record?.wallMs ?? 0),
      0,
    ),
    peakTreeMB: Math.max(
      0,
      ...entries.flatMap((entry) => [
        entry.value.discovery?.peakTreeMB ?? 0,
        entry.value.plan?.peakTreeMB ?? 0,
        entry.value.record?.peakTreeMB ?? 0,
      ]),
    ),
  };
  for (const entry of entries) {
    if (!entry.value.discovery?.ok) {
      summary.failures.push({
        engine,
        app: entry.app,
        stage: 'discovery',
        detail: entry.value.discovery?.stderrTail,
      });
    }
    if (!entry.value.plan?.ok) {
      summary.failures.push({
        engine,
        app: entry.app,
        stage: 'plan',
        detail: entry.value.plan?.stderrTail,
      });
    }
    if (entry.value.record && !entry.value.record.ok) {
      summary.failures.push({
        engine,
        app: entry.app,
        stage: 'record',
        detail: entry.value.record.error ?? entry.value.record.stderrTail,
      });
    }
  }
}
if (observationError)
  summary.failures.push({ engine: 'chromium', stage: 'observations', detail: observationError });
if (!security.externalReferences.pass)
  summary.failures.push({ stage: 'security', detail: 'external references found' });
if (!security.originContainment.pass)
  summary.failures.push({ stage: 'security', detail: 'origin containment failed' });
if (!security.destructiveLinkFilter.pass)
  summary.failures.push({ stage: 'security', detail: 'destructive link filter failed' });

const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  command: `node scripts/qualify-applications.mjs ${args.join(' ')}`.trim(),
  host: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cpuCount: (await import('node:os')).cpus().length,
    totalMemMB: Math.round((await import('node:os')).totalmem() / 1024 / 1024),
  },
  settings: {
    origin,
    alternateOrigin: altOrigin,
    maxPages,
    quick,
    recordsRun: !skipRecord,
    capabilityCacheDir: rel(capabilityDir),
    runsDir: rel(runsRoot),
    cdpUrl,
  },
  engines: engineReports,
  security,
  applications: [...allAppResults.values()],
  summary,
};

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

console.log('\nApplication qualification summary (Chromium):');
console.log(
  'app                  discover pages targets plan steps record frames  fps   wall(ms) peakMB',
);
for (const app of apps) {
  const value = allAppResults.get(app.id)?.engines?.chromium;
  if (!value) continue;
  const { discovery, plan, record } = value;
  console.log(
    [
      app.id.padEnd(20),
      statusOf(discovery).padEnd(8),
      String(discovery.pagesFound).padStart(5),
      String(discovery.targetableControls).padStart(7),
      statusOf(plan).padEnd(4),
      String(plan.stepCount).padStart(5),
      statusOf(record).padEnd(6),
      String(record?.frames ?? '-').padStart(6),
      String(record?.storedFps ?? '-').padStart(5),
      String((discovery.wallMs ?? 0) + (plan.wallMs ?? 0) + (record?.wallMs ?? 0)).padStart(8),
      String(
        Math.max(discovery.peakTreeMB ?? 0, plan.peakTreeMB ?? 0, record?.peakTreeMB ?? 0),
      ).padStart(6),
    ].join(' '),
  );
}
console.log(
  `\nSecurity: external references ${security.externalReferences.pass ? 'pass' : 'FAIL'} (${externalReferenceMatches.length} source, ${runtimeExternalRequests.length} runtime) | origin containment ${security.originContainment.pass ? 'pass' : 'FAIL'} (${chromiumAltHits} alternate-origin requests) | destructive link filter ${security.destructiveLinkFilter.pass ? 'pass' : 'FAIL'} | probe records ${probeAggregate.recordsWithProbe} (${JSON.stringify(probeAggregate.sources)})`,
);
console.log(
  `Blood: ${engineReports.blood.status}${engineReports.blood.reason ? ` (${engineReports.blood.reason})` : ''}`,
);
console.log(`Total wall: ${(summary.totalWallMs / 1000).toFixed(1)} s; report: ${outFile}`);

await closeServer(primaryServer);
await closeServer(altServer);

const chromiumSummary = summary.engines.chromium;
const failed =
  summary.failures.length > 0 ||
  (chromiumSummary &&
    (chromiumSummary.discovered !== chromiumSummary.appsRun ||
      chromiumSummary.planned !== chromiumSummary.appsRun ||
      (chromiumSummary.recordsAttempted > 0 &&
        chromiumSummary.recorded !== chromiumSummary.recordsAttempted)));
if (requestedEngine === 'blood' && !runBlood) {
  console.error(
    'Blood was requested but the CDP endpoint is unavailable; report records it as unavailable.',
  );
  process.exit(2);
}
process.exit(failed ? 1 : 0);
