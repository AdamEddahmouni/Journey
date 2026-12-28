/* global document, window, Node, HTMLElement, getComputedStyle */
/**
 * Real-browser Studio qualification (Next engineering phase, lane A1).
 *
 * Starts the built Studio API + UI on loopback, serves local fixtures, and
 * drives the actual interface with Playwright/Chromium: project navigation,
 * scene selection, timeline, presentation controls, preview cancel/success/
 * failure, recording, playback, batch create/progress/cancel/resume/failure/
 * download, malformed input, reload recovery, empty states, keyboard access,
 * accessibility checks and responsive screenshots at 320-1920 px.
 *
 * Evidence (gitignored): artifacts/velocity/studio-qualification/.
 * Usage: node scripts/qualify-studio.mjs [--out <dir>] [--no-trace]
 * Requires `pnpm build` first. Seeds a second run from a local capture-benchmark
 * artifact when present; otherwise materializes a minimal bundled source so
 * fresh clones pass without gitignored artifacts/. The harness uses headless
 * previews (`previewHeaded: false`) so CI and cloud VMs without a display pass.
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const outDir = resolve(root, option('--out', 'artifacts/velocity/studio-qualification'));
const keepTrace = !args.includes('--no-trace');
const screenshotsDir = join(outDir, 'screenshots');
const tracesDir = join(outDir, 'traces');
const workspace = join(outDir, 'workspace');
const runsDir = join(workspace, 'runs');
const projectsDir = join(workspace, 'projects');
const inputDir = join(workspace, 'inputs');
const reportPath = join(outDir, 'report.json');
const WIDTHS = [320, 375, 768, 1024, 1440, 1920];

const builtUi = join(root, 'apps', 'studio', 'dist', 'index.html');
const builtServer = join(root, 'apps', 'studio', 'dist-server', 'server', 'app.js');
if (!existsSync(builtUi) || !existsSync(builtServer)) {
  console.error('Studio is not built. Run "pnpm build" first.');
  process.exit(2);
}

for (const directory of [outDir, screenshotsDir, tracesDir]) {
  mkdirSync(directory, { recursive: true });
}
// Each qualification run starts from an empty Studio workspace so empty states,
// saved projects and batches are freshly exercised.
rmSync(workspace, { recursive: true, force: true });
for (const directory of [workspace, runsDir, projectsDir, inputDir]) {
  mkdirSync(directory, { recursive: true });
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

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
const fixtureRoot = join(root, 'tests', 'fixtures');

function fixtureHandler(request, response) {
  try {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    let target = normalize(join(fixtureRoot, pathname));
    if (!(target === fixtureRoot || target.startsWith(fixtureRoot + sep))) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      // PushState routes inside the SPA fixtures serve their shell.
      if (pathname.startsWith('/velocity-apps/js-spa/') && !extname(pathname)) {
        target = join(fixtureRoot, 'velocity-apps', 'js-spa', 'index.html');
      } else if (pathname.startsWith('/js-spa/') && !extname(pathname)) {
        target = join(fixtureRoot, 'js-spa', 'index.html');
      } else {
        response.writeHead(404).end('Not found');
        return;
      }
    }
    const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream';
    const body = readFileSync(target);
    response.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'content-length': body.length,
    });
    response.end(body);
  } catch (error) {
    response.writeHead(500).end(String(error?.message ?? error));
  }
}

const fixtureServer = createServer(fixtureHandler);
const fixturePort = await new Promise((resolveListen, rejectListen) => {
  fixtureServer.once('error', rejectListen);
  fixtureServer.listen(0, '127.0.0.1', () => resolveListen(fixtureServer.address().port));
});
const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;

const closeFixture = () =>
  new Promise((resolveClose) => {
    fixtureServer.close(() => resolveClose());
    fixtureServer.closeAllConnections?.();
  });

// Seed one captured run for batch and lab checks. Prefer a local capture-benchmark
// artifact when present; otherwise materialize a minimal bundled source so fresh
// clones and Cloud VMs do not depend on gitignored artifacts/.
let seededRunId = null;
const benchmarkSeededSource = join(
  root,
  'artifacts',
  'capture-benchmark',
  'runs',
  '2026-12-27T00-33-53-633-capture-cadence-benchmark',
);
const bundledSeededSource = join(workspace, '_qualification-seed-source');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

function qualificationPng(red, green, blue) {
  const width = 320;
  const height = 200;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      raw[offset] = red;
      raw[offset + 1] = green;
      raw[offset + 2] = blue;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function materializeBundledSeededSource(targetDir, project) {
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(join(targetDir, 'frames'), { recursive: true });
  const frame = qualificationPng(22, 33, 44);
  writeFileSync(join(targetDir, 'frames', '00001.png'), frame);
  writeFileSync(join(targetDir, 'demo.journey.json'), `${JSON.stringify(project, null, 2)}\n`);
  writeFileSync(
    join(targetDir, 'frames.json'),
    `${JSON.stringify([{ file: '00001.png', tMs: 0, presentedAtMs: 0 }], null, 2)}\n`,
  );
  writeFileSync(
    join(targetDir, 'timeline.json'),
    `${JSON.stringify(
      {
        viewport: { width: 1920, height: 1080 },
        endedAtMs: 4000,
        events: [
          {
            type: 'click',
            tMs: 1000,
            x: 960,
            y: 540,
            box: { x: 900, y: 510, width: 120, height: 60 },
            label: 'Watch overview',
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(targetDir, 'run.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: 'bundled-cadence-source',
        createdAt: '2026-12-27T12:00:00.000Z',
        status: 'captured',
        project: 'demo.journey.json',
        video: null,
        durationMs: null,
        frames: 1,
        viewport: { width: 1920, height: 1080 },
        captureDurationMs: 100,
        framesBytes: frame.length,
        browserEngine: 'chromium',
      },
      null,
      2,
    )}\n`,
  );
}

function resolveSeededSource(project) {
  if (existsSync(join(benchmarkSeededSource, 'run.json'))) return benchmarkSeededSource;
  if (!existsSync(join(bundledSeededSource, 'run.json'))) {
    materializeBundledSeededSource(bundledSeededSource, project);
    console.log('materialized bundled qualification seed (no capture-benchmark artifact)');
  }
  return bundledSeededSource;
}

function seedRealRecording(project) {
  const seededSource = resolveSeededSource(project);
  if (seededRunId || !existsSync(join(seededSource, 'run.json'))) return seededRunId;
  const id = 'seeded-landing-cadence';
  const target = join(runsDir, id);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  copyFileSync(join(seededSource, 'demo.journey.json'), join(target, 'demo.journey.json'));
  copyFileSync(join(seededSource, 'frames.json'), join(target, 'frames.json'));
  copyFileSync(join(seededSource, 'timeline.json'), join(target, 'timeline.json'));
  const manifest = JSON.parse(readFileSync(join(seededSource, 'run.json'), 'utf8'));
  manifest.id = id;
  manifest.status = 'captured';
  manifest.video = null;
  manifest.durationMs = null;
  writeFileSync(join(target, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  mkdirSync(join(target, 'frames'), { recursive: true });
  const frames = JSON.parse(readFileSync(join(seededSource, 'frames.json'), 'utf8'));
  for (const frame of frames) {
    const name = typeof frame === 'string' ? frame : (frame.file ?? frame.path);
    if (!name) continue;
    const sourceFile = join(seededSource, 'frames', name);
    if (existsSync(sourceFile)) copyFileSync(sourceFile, join(target, 'frames', name));
  }
  seededRunId = id;
  console.log(`seeded real recording ${id} (${frames.length} frames)`);
  return seededRunId;
}

const { createStudioServer } = await import(pathToFileURL(builtServer).href);
const app = await createStudioServer({
  port: 0,
  runsDir,
  projectsDir,
  uiDir: join(root, 'apps', 'studio', 'dist'),
  // Cloud agents and CI have no display; interactive Studio still previews headed.
  previewHeaded: false,
});
const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  acceptDownloads: true,
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(`console: ${message.text()}`);
});
if (keepTrace) {
  await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
}

const checks = [];
const artifacts = { screenshots: [], trace: null, report: reportPath };

async function step(id, category, fn) {
  const started = Date.now();
  try {
    const evidence = await fn();
    checks.push({
      id,
      category,
      status: 'pass',
      wallMs: Date.now() - started,
      ...(evidence === undefined ? {} : { evidence }),
    });
    console.log(`PASS ${id} (${Date.now() - started} ms)`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ id, category, status: 'fail', wallMs: Date.now() - started, detail: message });
    console.log(`FAIL ${id} — ${message}`);
    try {
      const name = `fail-${id.replace(/[^a-z0-9]+/gi, '-')}.png`;
      await page.screenshot({ path: join(screenshotsDir, name), fullPage: true });
      artifacts.screenshots.push(join(screenshotsDir, name).replaceAll('\\', '/'));
    } catch {
      // A failure screenshot is best-effort evidence only.
    }
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(read, { timeout = 15_000, interval = 100, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < end) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, interval));
  }
  throw new Error(
    `Timed out after ${timeout} ms waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`,
  );
}

async function shot(name) {
  const path = join(screenshotsDir, name);
  await page.screenshot({ path, fullPage: true });
  artifacts.screenshots.push(path.replaceAll('\\', '/'));
  return path;
}

const headingText = () => page.locator('#job-heading').innerText();
const waitJob = (prefix, status, timeout = 120_000) =>
  waitFor(
    async () => {
      // The heading is CSS-uppercased, so innerText returns upper-case text.
      const text = await headingText();
      const normalized = text.toLowerCase();
      if (!normalized.startsWith(prefix.toLowerCase())) return null;
      if (normalized.includes('· failed') && status.toLowerCase() !== 'failed') {
        const detail = await page
          .locator('section[aria-labelledby="job-heading"] [role="alert"]')
          .first()
          .textContent()
          .catch(() => null);
        throw new Error(
          `Job failed while waiting for "${prefix} · ${status}"${detail ? `: ${detail.trim()}` : ''}`,
        );
      }
      return normalized.includes(`· ${status.toLowerCase()}`) ? text : null;
    },
    { timeout, label: `job "${prefix} · ${status}"` },
  );

const api = (path, init) =>
  page.evaluate(
    async ({ path, init }) => {
      const response = await fetch(path, init);
      const text = await response.text();
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: response.status, body };
    },
    { path, init },
  );

async function postJson(path, body) {
  const session = await api('/api/session');
  const token = session.body?.token;
  const response = await api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-journey-token': token },
    body: JSON.stringify(body ?? {}),
  });
  return response;
}

function makeProject(origin, overrides = {}) {
  const url = `${origin}/velocity-apps/static-marketing/`;
  return {
    schemaVersion: 1,
    name: 'Studio qualification tour',
    target: { url },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      { id: 'step-001', action: 'navigate', url, scene: 'Opening' },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Watch overview' },
        scene: 'Opening',
      },
      {
        id: 'step-003',
        action: 'assert',
        target: { strategy: 'text', text: 'Overview tour started.' },
        scene: 'Outcome',
      },
      { id: 'step-004', action: 'wait', durationMs: 400, scene: 'Outcome' },
    ],
    ...overrides,
  };
}

async function importProject(project, filename = `import-${Date.now()}.journey.json`) {
  const file = join(inputDir, filename);
  writeFileSync(file, JSON.stringify(project, null, 2));
  await page.locator('input[type=file]').setInputFiles(file);
  await waitFor(async () => (await page.getByLabel('Project name').inputValue()) === project.name, {
    label: 'project import',
  });
}

async function writeRunCount() {
  const response = await api('/api/runs');
  return Array.isArray(response.body?.runs) ? response.body.runs.length : -1;
}

const validProject = makeProject(fixtureOrigin);

// --- accessibility, contrast, target size, responsive geometry probes ---------

async function auditPage(_width) {
  return page.evaluate(() => {
    const issues = {
      unnamed: [],
      contrast: [],
      targets: [],
      duplicates: [],
      headings: [],
      images: [],
    };
    const visible = (el) => {
      const details = el.closest('details');
      if (details && !details.open && el.tagName !== 'SUMMARY') return false;
      const style = getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const describe = (el) => {
      const classes =
        typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 4).join('.') : '';
      const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 48);
      return `${el.tagName.toLowerCase()}${classes ? `.${classes}` : ''}${text ? ` "${text}"` : ''}`;
    };
    const accessibleName = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim();
      const labelledby = el.getAttribute('aria-labelledby');
      if (labelledby) {
        const text = labelledby
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      if (el.labels && el.labels.length > 0) {
        const text = [...el.labels]
          .map((label) => label.textContent ?? '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      const text = (el.innerText || el.textContent || '').trim();
      if (text) return text;
      if (el.getAttribute('title')) return el.getAttribute('title');
      if (el.tagName === 'INPUT' && ['submit', 'button'].includes(el.type) && el.value)
        return el.value;
      return '';
    };

    // Accessible names and images.
    const controls = document.querySelectorAll('button, a[href], input, select, textarea, summary');
    for (const control of controls) {
      if (!visible(control)) continue;
      if (control.tagName === 'INPUT' && control.type === 'hidden') continue;
      if (!accessibleName(control)) issues.unnamed.push(describe(control));
    }
    for (const image of document.querySelectorAll('img')) {
      if (!visible(image)) continue;
      if (!image.hasAttribute('alt')) issues.images.push(describe(image));
    }

    // Duplicate ids.
    const ids = new Map();
    for (const el of document.querySelectorAll('[id]')) {
      ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
    }
    for (const [id, count] of ids) {
      if (count > 1) issues.duplicates.push(`#${id} x${count}`);
    }

    // Heading structure.
    const levels = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')]
      .filter(visible)
      .map((el) => Number(el.tagName[1]));
    issues.headings = levels;
    if (levels.filter((level) => level === 1).length !== 1) {
      issues.unnamed.push(`expected one visible h1, found ${levels.filter((l) => l === 1).length}`);
    }
    let previous = 0;
    for (const level of levels) {
      if (previous > 0 && level > previous + 1) {
        issues.unnamed.push(`heading level skipped: h${previous} to h${level}`);
      }
      previous = level;
    }

    // Target size (WCAG 2.2 2.5.8): at least 24x24 CSS px for pointer targets.
    for (const control of controls) {
      if (!visible(control)) continue;
      if (
        control.tagName === 'INPUT' &&
        ['checkbox', 'radio', 'file', 'hidden'].includes(control.type)
      ) {
        continue;
      }
      if (control.tagName === 'A' && getComputedStyle(control).display === 'inline') continue;
      const rect = control.getBoundingClientRect();
      if (rect.width < 24 - 0.5 || rect.height < 24 - 0.5) {
        issues.targets.push(
          `${describe(control)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
        );
      }
    }

    // Text contrast (WCAG 2.2 1.4.3). Chromium resolves Tailwind colors to
    // oklch(), so normalize every computed color through a 1x1 canvas.
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = 1;
    colorCanvas.height = 1;
    const colorContext = colorCanvas.getContext('2d', { willReadFrequently: true });
    const colorCache = new Map();
    const parseColor = (value) => {
      if (colorCache.has(value)) return colorCache.get(value);
      let result;
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (match) {
        const parts = match[1]
          .split(/[,\s/]+/)
          .filter(Boolean)
          .map(Number);
        result = { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts[3] ?? 1 };
      } else {
        colorContext.clearRect(0, 0, 1, 1);
        colorContext.fillStyle = value;
        colorContext.fillRect(0, 0, 1, 1);
        const data = colorContext.getImageData(0, 0, 1, 1).data;
        result = { r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
      }
      colorCache.set(value, result);
      return result;
    };
    const blend = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });
    const backgroundFor = (el) => {
      const layers = [];
      for (let node = el; node; node = node.parentElement) {
        const bg = parseColor(getComputedStyle(node).backgroundColor);
        if (bg.a > 0) layers.push(bg);
        if (bg.a >= 1) break;
      }
      let base = { r: 255, g: 255, b: 255, a: 1 };
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        base = blend(layers[index], base);
      }
      return base;
    };
    const luminance = ({ r, g, b }) => {
      const channel = (value) => {
        const normalized = value / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const seen = new Set();
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('svg')) continue;
      if (!visible(el)) continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const hasText = [...el.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0,
      );
      if (!hasText) continue;
      const style = getComputedStyle(el);
      if (style.webkitTextFillColor === 'rgba(0, 0, 0, 0)') continue;
      const rect = el.getBoundingClientRect();
      if (rect.right < 0 || rect.left > window.innerWidth) continue;
      const foreground = parseColor(style.color);
      const background = backgroundFor(el);
      const opaqueForeground = blend({ ...foreground, a: 1 }, background);
      const foregroundLayer = blend(foreground, background);
      const useColor =
        Math.abs(luminance(opaqueForeground) - luminance(background)) > 0.01 && foreground.a < 1
          ? foregroundLayer
          : opaqueForeground;
      const l1 = luminance(useColor);
      const l2 = luminance(background);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const required = large ? 3 : 4.5;
      if (ratio + 0.02 < required) {
        const key = `${describe(el)}|${ratio.toFixed(2)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        issues.contrast.push({
          element: describe(el),
          ratio: Number(ratio.toFixed(2)),
          required,
          size,
          color: style.color,
          background: `rgb(${Math.round(background.r)}, ${Math.round(background.g)}, ${Math.round(background.b)})`,
        });
      }
    }

    // Horizontal overflow.
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const clipped = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!visible(el)) continue;
      if (el.closest('svg')) continue;
      if (el.closest('.truncate')) continue;
      let scrollable = false;
      for (let node = el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) {
          scrollable = true;
          break;
        }
      }
      if (scrollable) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > window.innerWidth + 1 || rect.left < -1) {
        const description = describe(el);
        if (!clipped.includes(description) && clipped.length < 8) clipped.push(description);
      }
    }
    return {
      ...issues,
      overflow,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      clipped,
    };
  });
}

// --- phase 1: empty state and malformed input --------------------------------

await step('startup:initial-load', 'startup', async () => {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1 }).waitFor();
  assert(await page.getByText('No runs recorded yet').count(), 'runs empty state missing');
  assert(await page.getByText('No saved projects yet').count(), 'projects empty state missing');
  assert(await page.getByText('Record a run first').count(), 'batch empty state missing');
  await shot('empty-1440.png');
  await page.setViewportSize({ width: 375, height: 812 });
  await shot('empty-375.png');
  const narrow = await auditPage(375);
  await page.setViewportSize({ width: 320, height: 800 });
  const tiny = await auditPage(320);
  await shot('empty-320.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  assert(narrow.overflow <= 0, `empty state overflows at 375px by ${narrow.overflow}px`);
  assert(tiny.overflow <= 0, `empty state overflows at 320px by ${tiny.overflow}px`);
  return {
    emptyStates: ['runs', 'projects', 'batch'],
    overflow375: narrow.overflow,
    overflow320: tiny.overflow,
    clipped320: tiny.clipped,
  };
});

await step('malformed:import-json', 'input', async () => {
  const broken = join(inputDir, 'malformed.json');
  writeFileSync(broken, '{"schemaVersion": 1, "name": "Broken"');
  await page.locator('input[type=file]').setInputFiles(broken);
  const alert = page.locator('[role=alert]').first();
  await alert.waitFor({ timeout: 10_000 });
  const text = (await alert.innerText()).trim();
  assert(text.length > 0, 'empty error message for malformed JSON');
  assert((await page.getByLabel('Project name').count()) === 0, 'malformed JSON loaded a project');
  await shot('malformed-json-1440.png');
  return { error: text.slice(0, 160) };
});

await step('malformed:import-schema', 'input', async () => {
  const invalid = join(inputDir, 'invalid-schema.json');
  writeFileSync(invalid, JSON.stringify({ schemaVersion: 1, name: 'Missing steps' }));
  await page.locator('input[type=file]').setInputFiles(invalid);
  const alert = page.locator('[role=alert]').first();
  await alert.waitFor({ timeout: 10_000 });
  const text = (await alert.innerText()).trim();
  assert(text.length > 0, 'empty error message for invalid project schema');
  assert((await page.getByLabel('Project name').count()) === 0, 'invalid project loaded');
  return { error: text.slice(0, 160) };
});

// --- phase 2: project navigation, editing, timeline, save/reopen ------------

await step('project:import-and-edit', 'editor', async () => {
  await importProject(validProject);
  assert(
    (await page.locator('ol li[data-step]').count()) === 4,
    'expected four steps after import',
  );

  await page.getByRole('button', { name: 'Select scene Opening' }).click();
  await waitFor(
    async () =>
      (await page.getByRole('toolbar', { name: 'Selected steps' }).innerText()).includes(
        '2 selected',
      ),
    { label: 'scene selection' },
  );
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await waitFor(
    () =>
      page
        .getByRole('toolbar', { name: 'Selected steps' })
        .count()
        .then((count) => count === 0),
    { label: 'selection cleared' },
  );

  await page.getByRole('button', { name: /^Step 2:/ }).click();
  await waitFor(() => page.getByText(/Selected step 2:/).count(), { label: 'timeline selection' });
  const timelineMax = Number(await page.getByLabel('Timeline position').getAttribute('max'));
  // The range input steps by 16 ms, so scrub to a valid multiple of 16.
  const scrubTarget = Math.max(16, Math.min(512, Math.floor(timelineMax / 16) * 16));
  await page.getByLabel('Timeline position').fill(String(scrubTarget));
  await waitFor(
    async () => (await page.getByLabel('Timeline position').inputValue()) === String(scrubTarget),
    { label: 'timeline scrub' },
  );
  await page.getByRole('button', { name: 'Zoom timeline in' }).click();
  await waitFor(() => page.getByText('1.5×').count(), { label: 'timeline zoom' });
  await page.getByRole('button', { name: 'Zoom timeline out' }).click();

  await page.getByLabel('Presentation preset').selectOption({ label: 'Portrait 1080p (9:16)' });
  await waitFor(async () => (await page.getByLabel('Presentation width').inputValue()) === '1080', {
    label: 'portrait preset width',
  });
  await page.getByRole('button', { name: 'Undo' }).click();
  await waitFor(async () => (await page.getByLabel('Presentation width').inputValue()) === '1920', {
    label: 'undo portrait preset',
  });

  // Scene headers are CSS-uppercased, so match the accessible name loosely.
  await page
    .getByRole('button', { name: /^Opening$/i })
    .first()
    .click();
  await page.getByLabel('Rename scene Opening').fill('Introduction');
  await page.getByLabel('Rename scene Opening').press('Enter');
  await waitFor(() => page.getByRole('button', { name: /^Introduction$/i }).count(), {
    label: 'scene rename',
  });
  return { steps: 4, selectedSceneSteps: 2 };
});

await step('project:save-reload-reopen', 'navigation', async () => {
  await page.getByRole('button', { name: 'Save project' }).click();
  await waitFor(() => page.getByRole('button', { name: 'Update saved project' }).count(), {
    label: 'project save',
  });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(() => page.getByRole('button', { name: 'Open', exact: true }).count(), {
    label: 'saved project list after reload',
  });
  await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  await waitFor(
    async () =>
      (await page.getByLabel('Project name').inputValue()) === 'Studio qualification tour',
    { label: 'reopened saved project' },
  );
  assert((await page.locator('ol li[data-step]').count()) === 4, 'reopened project lost steps');
  return { savedProjects: 1 };
});

// --- phase 3: preview cancel, success, failure and isolation ----------------

await step('preview:cancel', 'preview', async () => {
  const before = await writeRunCount();
  await page.getByRole('button', { name: 'Preview run' }).click();
  await waitJob('Preview', 'running', 30_000);
  await page
    .locator('section[aria-labelledby="job-heading"]')
    .getByRole('button', { name: 'Cancel' })
    .click();
  await waitJob('Preview', 'cancelled', 60_000);
  const after = await writeRunCount();
  assert(before === after, `preview cancel changed run count ${before} -> ${after}`);
  return { runsBefore: before, runsAfter: after };
});

await step('preview:execute-and-isolate', 'preview', async () => {
  const before = await writeRunCount();
  await page.getByRole('button', { name: 'Preview run' }).click();
  await waitJob('Preview', 'running', 30_000);
  await shot('preview-running-1440.png');
  await waitJob('Preview', 'completed', 90_000);
  const after = await writeRunCount();
  assert(before === after, `preview created a canonical run ${before} -> ${after}`);
  assert(
    (await page.locator('video[aria-label="Demonstration video"]').count()) === 0,
    'preview showed final video',
  );
  return { runsBefore: before, runsAfter: after };
});

let recordedRunId = null;
seedRealRecording(validProject);
await step('record:through-ui-and-playback', 'record', async () => {
  await page.getByRole('button', { name: /^Record 1920×1080$/ }).click();
  await waitJob('Recording', 'running', 30_000);
  await shot('record-running-1440.png');
  await waitJob('Recording', 'completed', 150_000);
  const video = page.locator('video[aria-label="Demonstration video"]');
  await video.waitFor({ timeout: 20_000 });
  await waitFor(() => video.evaluate((el) => el.readyState >= 1 && el.videoWidth > 0), {
    timeout: 20_000,
    label: 'recorded video metadata',
  });
  const meta = await video.evaluate((el) => ({
    src: el.getAttribute('src'),
    videoWidth: el.videoWidth,
    videoHeight: el.videoHeight,
    duration: Number(el.duration.toFixed(2)),
    readyState: el.readyState,
  }));
  assert(meta.videoWidth > 0 && meta.duration > 0, 'recorded video has no playable metadata');
  assert((meta.src ?? '').startsWith('/api/runs/'), 'unexpected recorded video URL');
  recordedRunId = decodeURIComponent((meta.src ?? '').split('/api/runs/')[1]?.split('/')[0] ?? '');
  assert(recordedRunId.length > 0, 'could not read recorded run id');
  const range = await page.evaluate(async (src) => {
    const response = await fetch(src, { headers: { Range: 'bytes=0-1023' } });
    return { status: response.status, type: response.headers.get('content-type') };
  }, meta.src);
  assert(range.status === 206 || range.status === 200, `video file fetch returned ${range.status}`);
  await shot('recorded-1440.png');
  return { runId: recordedRunId, ...meta, range };
});

await step('playback:reload-and-play-run', 'navigation', async () => {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(() => page.getByRole('button', { name: `Play run ${recordedRunId}` }).count(), {
    label: 'recorded run after reload',
  });
  await page.getByRole('button', { name: `Play run ${recordedRunId}` }).click();
  const video = page.locator('video[aria-label="Demonstration video"]');
  await video.waitFor({ timeout: 15_000 });
  await waitFor(() => video.evaluate((el) => el.readyState >= 1 && el.videoWidth > 0), {
    timeout: 20_000,
    label: 'reloaded run video metadata',
  });
  const played = await video.evaluate(async (el) => {
    el.muted = true;
    await el.play();
    await new Promise((resolveWait) => setTimeout(resolveWait, 400));
    const time = el.currentTime;
    el.pause();
    return { time, paused: el.paused };
  });
  assert(played.time > 0, 'reloaded video did not play');
  return { runId: recordedRunId, currentTime: Number(played.time.toFixed(2)) };
});

// --- phase 3b: presentation lab (diagnostics, variants, preview, compare) ---

await step('lab:diagnostics-variants-preview-compare', 'intelligence', async () => {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(() => page.getByRole('button', { name: `Play run ${recordedRunId}` }).count(), {
    label: 'run for presentation lab',
  });
  await page.getByRole('button', { name: `Play run ${recordedRunId}` }).click();
  const lab = page.getByRole('region', { name: 'Presentation lab' });
  await lab.waitFor({ timeout: 15_000 });
  const variantSelect = lab.locator('#presentation-lab-variant');
  await waitFor(
    () =>
      variantSelect
        .locator('option')
        .count()
        .then((count) => count >= 7),
    {
      label: 'variant options',
    },
  );
  await waitFor(() => lab.locator('[data-evaluation="complete"]').count(), {
    label: 'complete diagnostics banner',
  });
  const completeBanner = (await lab.locator('[data-evaluation="complete"]').innerText()).replace(
    /\s+/g,
    ' ',
  );
  assert(/Fully evaluated/.test(completeBanner), `unexpected complete banner: ${completeBanner}`);
  await variantSelect.selectOption('portrait-social');
  await waitFor(() => lab.locator('dl[aria-label="Applied variant settings"]').count(), {
    label: 'variant applied settings',
  });
  const settings = (
    await lab.locator('dl[aria-label="Applied variant settings"]').innerText()
  ).replace(/\s+/g, ' ');
  assert(
    /1080×1920/.test(settings) && /balanced/.test(settings),
    `unexpected variant settings: ${settings}`,
  );
  const limitations = await lab.locator('ul[aria-label="Variant limitations"]').innerText();
  assert(
    /cursor-trail/.test(limitations) && /transition/.test(limitations),
    'variant limitations did not list unsupported controls',
  );
  await shot('lab-variant-1440.png');
  await lab.getByRole('button', { name: 'Preview variant' }).click();
  const variantVideo = lab.locator('video[aria-label="Variant render"]');
  await waitFor(() => variantVideo.count(), { timeout: 60_000, label: 'variant preview render' });
  const previewInfo = await variantVideo.evaluate(async (el) => {
    if (el.readyState < 1) {
      await new Promise((resolveWait) =>
        el.addEventListener('loadedmetadata', resolveWait, { once: true }),
      );
    }
    return { width: el.videoWidth, height: el.videoHeight, src: el.currentSrc };
  });
  assert(
    previewInfo.width === 1080 && previewInfo.height === 1920,
    `variant preview size ${previewInfo.width}x${previewInfo.height}`,
  );
  const previewText = (
    await lab.locator('[role="status"]').filter({ hasText: 'Preview ready' }).innerText()
  ).replace(/\s+/g, ' ');
  assert(/canonical export unchanged/.test(previewText), `preview status missing: ${previewText}`);
  await shot('lab-variant-preview-1440.png');
  await lab.getByRole('button', { name: 'Compare variants' }).click();
  await waitFor(
    () =>
      lab
        .locator('table tbody tr')
        .count()
        .then((count) => count === 6),
    {
      timeout: 30_000,
      label: 'variant comparison table',
    },
  );
  const rows = await lab.locator('table tbody tr').allInnerTexts();
  await shot('lab-compare-1440.png');

  // A run with a stored project and a playable video but no timeline/frames
  // must show a partial evaluation instead of a clean result.
  const partialId = 'partial-evidence';
  const recordedDir = join(runsDir, recordedRunId);
  const recordedManifest = JSON.parse(readFileSync(join(recordedDir, 'run.json'), 'utf8'));
  const projectName =
    typeof recordedManifest.project === 'string' && recordedManifest.project
      ? recordedManifest.project
      : 'demo.journey.json';
  const recordedProjectPath = join(recordedDir, projectName);
  assert(
    existsSync(recordedProjectPath),
    `recorded run project missing for the partial evidence run (${projectName})`,
  );
  const videoName = recordedManifest.video;
  assert(
    typeof videoName === 'string' && existsSync(join(recordedDir, videoName)),
    'recorded run has no video to reuse for the partial evidence run',
  );
  const partialDir = join(runsDir, partialId);
  rmSync(partialDir, { recursive: true, force: true });
  mkdirSync(partialDir, { recursive: true });
  copyFileSync(recordedProjectPath, join(partialDir, basename(projectName)));
  copyFileSync(join(recordedDir, videoName), join(partialDir, videoName));
  writeFileSync(
    join(partialDir, 'run.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: partialId,
        createdAt: new Date().toISOString(),
        status: 'completed',
        project: basename(projectName),
        video: videoName,
        durationMs: recordedManifest.durationMs ?? null,
        frames: recordedManifest.frames ?? 0,
        viewport: { width: 1920, height: 1080 },
        ...(recordedManifest.output === undefined ? {} : { output: recordedManifest.output }),
        browserEngine: 'chromium',
      },
      null,
      2,
    )}\n`,
  );
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(() => page.getByRole('button', { name: `Play run ${partialId}` }).count(), {
    label: 'partial evidence run listed',
  });
  await page.getByRole('button', { name: `Play run ${partialId}` }).click();
  const partialLab = page.getByRole('region', { name: 'Presentation lab' });
  await partialLab.locator('[data-evaluation="partial"]').waitFor({ timeout: 15_000 });
  const partialBanner = (
    await partialLab.locator('[data-evaluation="partial"]').innerText()
  ).replace(/\s+/g, ' ');
  assert(
    /Partially evaluated — not a clean result/.test(partialBanner),
    `partial banner unclear: ${partialBanner}`,
  );
  const skipped = await partialLab.locator('ul[aria-label="Checks not evaluated"] li').count();
  assert(skipped > 0, 'partial report did not list unevaluated checks');
  await shot('lab-partial-1440.png');

  // Export a canonical variant through the real UI and confirm the result.
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(() => page.getByRole('button', { name: `Play run ${recordedRunId}` }).count(), {
    label: 'recorded run for variant export',
  });
  await page.getByRole('button', { name: `Play run ${recordedRunId}` }).click();
  const exportLab = page.getByRole('region', { name: 'Presentation lab' });
  await exportLab.waitFor({ timeout: 15_000 });
  const exportSelect = exportLab.locator('#presentation-lab-variant');
  await waitFor(
    () =>
      exportSelect
        .locator('option')
        .count()
        .then((count) => count >= 7),
    { label: 'variant options for export' },
  );
  await exportSelect.selectOption('clean-technical');
  await exportLab.getByRole('button', { name: 'Export variant' }).click();
  await waitFor(
    () => exportLab.locator('[role="status"]').filter({ hasText: 'Export complete' }).count(),
    { timeout: 120_000, label: 'variant export completion' },
  );
  const exportText = (
    await exportLab.locator('[role="status"]').filter({ hasText: 'Export complete' }).innerText()
  ).replace(/\s+/g, ' ');
  assert(
    /1920×1080/.test(exportText) &&
      /30 fps/.test(exportText) &&
      /balanced quality/.test(exportText),
    `unexpected variant export status: ${exportText}`,
  );
  await shot('lab-variant-export-1440.png');
  return {
    completeBanner,
    portraitPreview: previewInfo,
    compareRows: rows.length,
    partialBanner,
    notEvaluated: skipped,
    exportStatus: exportText,
  };
});

// --- phase 4: batch success, persistence, download, playback ----------------

await step('batch:create-progress-playback-download', 'batch', async () => {
  const before = await api('/api/batches');
  const existing = new Set((before.body?.batches ?? []).map((batch) => batch.id));
  const include =
    seededRunId && recordedRunId
      ? page.getByLabel(`Include run ${seededRunId}`)
      : page.getByLabel(`Include run ${recordedRunId}`);
  await include.check();
  if (seededRunId && recordedRunId) {
    await page.getByLabel(`Include run ${recordedRunId}`).check();
  }
  await page.getByLabel('Batch quality').selectOption('draft');
  await page.getByRole('button', { name: /^Start batch \(/ }).click();
  const created = await waitFor(
    async () => {
      const response = await api('/api/batches');
      return (response.body?.batches ?? []).find(
        (batch) => !existing.has(batch.id) && batch.status !== 'failed',
      );
    },
    { timeout: 15_000, label: 'created batch' },
  );
  await shot('batch-running-1440.png');
  const settled = await waitFor(
    async () => {
      const response = await api('/api/batches');
      const batch = (response.body?.batches ?? []).find((entry) => entry.id === created.id);
      return batch && batch.status !== 'running' ? batch : null;
    },
    { timeout: 180_000, interval: 250, label: 'batch completion' },
  );
  assert(settled.status === 'completed', `batch finished with status ${settled.status}`);
  const outputs = (settled.manifest?.jobs ?? []).flatMap((job) => job.outputs ?? []);
  assert(outputs.length >= 2, 'batch completed with fewer than two outputs');
  assert(
    outputs.every((output) => output.status === 'completed'),
    'some batch outputs are not completed',
  );

  await waitFor(
    async () =>
      (await page
        .locator(`[aria-label="Batch ${created.id} progress"]`)
        .getAttribute('aria-valuenow')) === '100',
    { timeout: 15_000, label: 'batch progress bar at 100' },
  );

  const playButton = page
    .getByRole('button', { name: new RegExp(`^Play batch output ${created.id} `) })
    .first();
  await playButton.click();
  const player = page.locator('section[aria-labelledby="batch-heading"] video').first();
  await player.waitFor({ timeout: 15_000 });
  await waitFor(() => player.evaluate((el) => el.readyState >= 1 && el.videoWidth > 0), {
    timeout: 20_000,
    label: 'batch output video metadata',
  });
  const playback = await player.evaluate(async (el) => {
    el.muted = true;
    await el.play();
    await new Promise((resolveWait) => setTimeout(resolveWait, 400));
    const time = el.currentTime;
    el.pause();
    return { time, videoWidth: el.videoWidth, videoHeight: el.videoHeight };
  });
  assert(playback.time > 0, 'batch output video did not play');

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    page.locator(`section[aria-labelledby="batch-heading"] a[download]`).first().click(),
  ]);
  const suggested = download.suggestedFilename();
  assert(suggested.endsWith('.mp4'), `unexpected batch download name ${suggested}`);
  const downloaded = await download.path();
  assert(downloaded && statSync(downloaded).size > 0, 'batch download is empty');
  await shot('batch-completed-1440.png');

  // Reload must recover persisted batch state.
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByText(created.id).first().waitFor({ timeout: 15_000 });
  assert(
    (await page
      .locator(`[aria-label="Batch ${created.id} progress"]`)
      .getAttribute('aria-valuenow')) === '100',
    'persisted batch did not render at 100% after reload',
  );
  return {
    batchId: created.id,
    outputs: outputs.map((output) => ({
      name: output.name,
      format: output.format,
      status: output.status,
      elapsedMs: output.elapsedMs,
      bytes: output.bytes,
    })),
    playback: {
      currentTime: Number(playback.time.toFixed(2)),
      width: playback.videoWidth,
      height: playback.videoHeight,
    },
    download: { name: suggested, bytes: statSync(downloaded).size },
  };
});

await step('batch:cancel-then-resume', 'batch', async () => {
  const before = await api('/api/batches');
  const existing = new Set((before.body?.batches ?? []).map((batch) => batch.id));
  // Reload reset the selection; select only the short recorded run for cancel/resume.
  await page.getByLabel(`Include run ${recordedRunId}`).check();
  await page.getByLabel('Output format WEBM').check();
  await page.getByLabel('Batch quality').selectOption('balanced');
  await page.getByRole('button', { name: /^Start batch \(/ }).click();
  const created = await waitFor(
    async () => {
      const response = await api('/api/batches');
      return (response.body?.batches ?? []).find(
        (batch) => !existing.has(batch.id) && batch.status !== 'failed',
      );
    },
    { timeout: 15_000, label: 'created cancel batch' },
  );
  const cancelButton = page.getByRole('button', { name: `Cancel batch ${created.id}` });
  await cancelButton.waitFor({ timeout: 10_000 });
  await cancelButton.click();
  const afterCancel = await waitFor(
    async () => {
      const response = await api('/api/batches');
      const batch = (response.body?.batches ?? []).find((entry) => entry.id === created.id);
      return batch && batch.status !== 'running' ? batch : null;
    },
    { timeout: 30_000, label: 'batch cancel result' },
  );
  assert(
    ['cancelled', 'interrupted'].includes(afterCancel.status),
    `cancel produced batch status ${afterCancel.status}`,
  );
  const resumeButton = page.getByRole('button', { name: `Resume batch ${created.id}` });
  await resumeButton.waitFor({ timeout: 15_000 });
  await shot('batch-cancelled-1440.png');
  await resumeButton.click();
  const settled = await waitFor(
    async () => {
      const response = await api('/api/batches');
      const batch = (response.body?.batches ?? []).find((entry) => entry.id === created.id);
      return batch && batch.status !== 'running' ? batch : null;
    },
    { timeout: 180_000, interval: 250, label: 'resumed batch completion' },
  );
  assert(settled.status === 'completed', `resumed batch finished with status ${settled.status}`);
  const outputs = (settled.manifest?.jobs ?? []).flatMap((job) => job.outputs ?? []);
  assert(
    outputs.every((output) => output.status === 'completed'),
    'resumed outputs not completed',
  );
  return {
    batchId: created.id,
    afterCancel: afterCancel.status,
    resumed: settled.status,
    outputs: outputs.map((output) => ({
      name: output.name,
      status: output.status,
      resumed: output.resumed,
    })),
  };
});

await step('batch:failed-inspection-and-resume', 'batch', async () => {
  // Studio validates that a run exists before accepting a batch. A run folder
  // with a manifest but no stored frames/export inputs fails at export time.
  const brokenId = 'broken-batch-source';
  const brokenDir = join(runsDir, brokenId);
  mkdirSync(brokenDir, { recursive: true });
  writeFileSync(
    join(brokenDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: brokenId,
      createdAt: new Date().toISOString(),
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 0,
      viewport: { width: 1920, height: 1080 },
    }),
  );
  const created = await postJson('/api/batches', {
    jobs: [
      {
        runId: brokenId,
        outputs: [{ name: 'mp4-failed', format: 'mp4', quality: 'draft' }],
      },
    ],
  });
  assert(
    created.status === 202 || created.status === 200,
    `failed batch seed returned ${created.status}: ${JSON.stringify(created.body)}`,
  );
  const batchId = created.body.id;
  const failed = await waitFor(
    async () => {
      const response = await api('/api/batches');
      const batch = (response.body?.batches ?? []).find((entry) => entry.id === batchId);
      return batch && batch.status !== 'running' ? batch : null;
    },
    { timeout: 30_000, label: 'seeded batch failure' },
  );
  assert(failed.status === 'failed', `broken batch status is ${failed.status}`);
  const failedOutput = failed.manifest?.jobs?.[0]?.outputs?.[0];
  const failureKind = failedOutput?.failureKind ?? null;
  assert(failureKind, 'failed output has no failure kind');
  await page
    .locator('section[aria-labelledby="batch-heading"]')
    .getByRole('button', { name: 'Refresh' })
    .click();
  const card = page
    .locator('section[aria-labelledby="batch-heading"] li', { hasText: batchId })
    .first();
  await card.waitFor({ timeout: 15_000 });
  const text = await card.innerText();
  assert(text.includes('failed'), `failed batch card does not show failed: ${text}`);
  assert(text.includes(failureKind), `failed batch card does not show ${failureKind}: ${text}`);
  await card.scrollIntoViewIfNeeded();
  await shot('batch-failed-1440.png');
  const resume = page.getByRole('button', { name: `Resume batch ${batchId}` });
  await resume.click();
  const settled = await waitFor(
    async () => {
      const response = await api('/api/batches');
      const batch = (response.body?.batches ?? []).find((entry) => entry.id === batchId);
      return batch && batch.status !== 'running' ? batch : null;
    },
    { timeout: 30_000, label: 'resumed failed batch' },
  );
  assert(settled.status === 'failed', `resuming a broken run produced ${settled.status}`);
  rmSync(brokenDir, { recursive: true, force: true });
  return { batchId, failureKind, resumedStatus: settled.status };
});

// --- phase 5: preview failure (unreachable origin) and isolation ------------

await step('preview:failure-handling', 'preview', async () => {
  const beforePreview = await writeRunCount();
  const unreachable = makeProject('http://127.0.0.1:9', {
    name: 'Unreachable preview project',
    target: { url: 'http://127.0.0.1:9/' },
    steps: [
      { id: 'step-001', action: 'navigate', url: 'http://127.0.0.1:9/' },
      { id: 'step-002', action: 'wait', durationMs: 100 },
    ],
  });
  await importProject(unreachable, 'unreachable.journey.json');
  await page.getByRole('button', { name: 'Preview run' }).click();
  await waitJob('Preview', 'failed', 60_000);
  const alertText = await page
    .locator('section[aria-labelledby="job-heading"] [role=alert]')
    .first()
    .innerText();
  assert(alertText.trim().length > 0, 'preview failure has no error message');
  const after = await writeRunCount();
  assert(beforePreview === after, 'failed preview changed canonical run count');
  await shot('preview-failed-1440.png');
  return { error: alertText.trim().slice(0, 200), runsBefore: beforePreview, runsAfter: after };
});

await step('malformed:import-keeps-open-project', 'input', async () => {
  await page.locator('input[type=file]').setInputFiles(join(inputDir, 'malformed.json'));
  const alert = page.locator('[role=alert]').first();
  await alert.waitFor({ timeout: 10_000 });
  assert(
    (await page.getByLabel('Project name').inputValue()) === 'Unreachable preview project',
    'malformed import replaced the open project',
  );
  return { keptProject: true };
});

// Reopen the saved qualification project for the responsive and a11y sweep.
await step('responsive:widths-and-a11y', 'responsive', async () => {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await waitFor(() => page.getByRole('button', { name: 'Open', exact: true }).count(), {
    label: 'saved project for sweep',
  });
  await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  await waitFor(
    async () =>
      (await page.getByLabel('Project name').inputValue()) === 'Studio qualification tour',
    { label: 'saved project reopened for sweep' },
  );
  // Keep a run active so the responsive, accessibility, target-size and
  // keyboard sweeps also cover the presentation lab panel.
  if (recordedRunId) {
    await page.getByRole('button', { name: `Play run ${recordedRunId}` }).click();
    await page.getByRole('region', { name: 'Presentation lab' }).waitFor({ timeout: 15_000 });
    await waitFor(() => page.locator('[data-evaluation="complete"]').count(), {
      label: 'presentation lab diagnostics for sweep',
    });
  }
  const summary = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width <= 375 ? 800 : 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    const audit = await auditPage(width);
    await shot(`width-${width}.png`);
    summary.push({ width, audit });
  }
  const failures = [];
  for (const entry of summary) {
    if (entry.audit.overflow > 0)
      failures.push(`${entry.width}px horizontal overflow ${entry.audit.overflow}px`);
    if (entry.audit.clipped.length > 0)
      failures.push(`${entry.width}px clipped: ${entry.audit.clipped.join('; ')}`);
  }
  artifacts.responsive = summary;
  assert(failures.length === 0, failures.join(' | '));
  return summary.map((entry) => ({
    width: entry.width,
    documentWidth: entry.audit.documentWidth,
    overflow: entry.audit.overflow,
  }));
});

await step('a11y:names-images-headings', 'accessibility', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const audit = await auditPage(1440);
  const problems = [
    ...audit.unnamed.map((item) => `unnamed: ${item}`),
    ...audit.images.map((item) => `image alt: ${item}`),
    ...audit.duplicates.map((item) => `duplicate id: ${item}`),
  ];
  artifacts.audit1440 = audit;
  assert(problems.length === 0, problems.slice(0, 12).join(' | '));
  return { headings: audit.headings, unnamed: 0, duplicates: 0 };
});

await step('a11y:contrast', 'accessibility', async () => {
  const audit = artifacts.audit1440 ?? (await auditPage(1440));
  artifacts.contrast = audit.contrast;
  assert(
    audit.contrast.length === 0,
    audit.contrast
      .slice(0, 10)
      .map(
        (item) =>
          `${item.element} ${item.ratio}<${item.required} (${item.color} on ${item.background})`,
      )
      .join(' | '),
  );
  return { checked: 'visible text elements at 1440px', violations: 0 };
});

await step('a11y:target-size', 'accessibility', async () => {
  const results = {};
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
    const audit = await auditPage(width);
    results[width] = audit.targets;
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  artifacts.targets = results;
  const all = [...new Set([...(results[375] ?? []), ...(results[1440] ?? [])])];
  assert(all.length === 0, all.slice(0, 12).join(' | '));
  return { violations: 0 };
});

await step('keyboard:navigation-and-focus', 'accessibility', async () => {
  await page.evaluate(() => document.body.focus());
  await page.keyboard.press('Escape');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const stops = [];
  for (let index = 0; index < 28; index += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const focusVisible =
        (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) ||
        style.boxShadow !== 'none';
      return {
        tag: el.tagName.toLowerCase(),
        name: (
          el.getAttribute('aria-label') ??
          el.innerText ??
          el.getAttribute('placeholder') ??
          el.getAttribute('type') ??
          ''
        )
          .trim()
          .slice(0, 48),
        focusVisible,
        inViewport: rect.width > 0 && rect.height > 0,
      };
    });
    if (info) stops.push(info);
  }
  const unique = new Set(stops.map((stop) => `${stop.tag}:${stop.name}`));
  assert(unique.size >= 10, `keyboard reached only ${unique.size} distinct controls`);
  assert(
    stops.every((stop) => stop.focusVisible),
    `controls without visible focus: ${stops
      .filter((stop) => !stop.focusVisible)
      .map((stop) => `${stop.tag}:${stop.name}`)
      .slice(0, 6)
      .join(', ')}`,
  );
  return { stops: stops.length, distinct: unique.size, first: stops.slice(0, 6) };
});

// --- phase 6: error capture, trace and report --------------------------------

await step('runtime:no-page-errors', 'reliability', async () => {
  const unexpected = pageErrors.filter(
    (entry) => !/Failed to load resource|net::ERR_CONNECTION_REFUSED|status of 4\d\d/i.test(entry),
  );
  assert(unexpected.length === 0, unexpected.slice(0, 5).join(' | '));
  return { pageErrors: pageErrors.length, unexpected: 0 };
});

if (keepTrace) {
  const tracePath = join(tracesDir, 'studio-session.zip');
  await context.tracing.stop({ path: tracePath });
  artifacts.trace = tracePath.replaceAll('\\', '/');
}

await browser.close();
await app.close();
await closeFixture();

const passed = checks.filter((entry) => entry.status === 'pass').length;
const failed = checks.filter((entry) => entry.status === 'fail').length;
const report = {
  schemaVersion: 1,
  kind: 'studio-real-browser-qualification',
  generatedAt: new Date().toISOString(),
  commit: gitCommit(),
  environment: {
    platform: process.platform,
    node: process.version,
    browser: 'chromium (Playwright, headless)',
    viewports: WIDTHS,
    studioServer: 'apps/studio/dist-server/server/app.js',
    studioUi: 'apps/studio/dist',
  },
  summary: {
    checks: checks.length,
    passed,
    failed,
    otherChecksNotCovered: [
      'Headed Chromium visual inspection by a person (screenshots and trace are saved for review)',
      'Screen-reader announcement testing (native modal/dialog semantics, live regions)',
      'Keyboard check probes tab order and visible focus outlines only; it does not activate every control from the keyboard',
      'Variant comparison is a diagnostics table, not a side-by-side visual comparison or per-parameter customisation',
      'Network throttling or slow-device performance',
    ],
  },
  checks,
  artifacts: {
    screenshots: artifacts.screenshots,
    trace: artifacts.trace,
    report: reportPath.replaceAll('\\', '/'),
  },
  responsive: artifacts.responsive?.map((entry) => ({
    width: entry.width,
    overflow: entry.audit.overflow,
    clipped: entry.audit.clipped,
    headings: entry.audit.headings,
  })),
  accessibility: {
    contrastViolations: artifacts.contrast ?? [],
    targetSizeViolations: artifacts.targets ?? null,
  },
  seededRunId,
  recordedRunId,
};
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nStudio qualification: ${passed}/${checks.length} checks passed, ${failed} failed`);
console.log(`report: ${reportPath}`);
if (failed > 0) process.exit(1);
