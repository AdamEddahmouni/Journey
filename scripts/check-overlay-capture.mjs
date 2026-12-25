#!/usr/bin/env node
/**
 * Repeatable Windows check for overlay capture exclusion in both shipping
 * capture paths.
 *
 * It builds and starts the real apps/desktop overlay, covers its rectangle
 * with a solid magenta backdrop, and captures that rectangle with the Windows
 * helper's FFmpeg ddagrab path and its GDI fallback (forced with a PATH shim
 * that hides ddagrab). An unprotected copy of the same overlay is the positive
 * control, and a backdrop-only frame is the baseline.
 *
 * The script also detects the physical display layout and records the
 * two-display mixed-DPI cell: when two displays at different scales with a
 * negative-origin display are present it checks the full virtual-desktop
 * bounds, frame size, physical marker coordinates and pointer mapping on both
 * displays. Without that hardware the cell is recorded as unqualified with
 * the reason instead of being simulated.
 *
 * Run from the repository root: pnpm check:overlay-capture
 * Options: --report <file>, --detect-only, --no-build, --help
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { release as osRelease, tmpdir, version as osVersion } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareCaptures, countNonMagenta, decodePng } from './lib/overlay-image.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const desktopDir = join(root, 'apps', 'desktop');
const windowScript = join(here, 'lib', 'overlay-check.ps1');
const backdropScript = join(here, 'lib', 'overlay-backdrop.ps1');
const markerScript = join(here, 'lib', 'overlay-marker.ps1');
const controlScript = join(here, 'lib', 'overlay-control.mjs');
const helperModule = join(root, 'packages', 'core', 'dist', 'desktop', 'windows.js');
const defaultReportPath = join(root, 'artifacts', 'qualification', 'overlay-capture-report.json');
const WDA_EXCLUDEFROMCAPTURE = 0x11;
const MIN_CONTROL_CHANGED_FRACTION = 0.1;
const MARKER_TOLERANCE = 16;
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const HELP = `Usage: node scripts/check-overlay-capture.mjs [options]

Checks overlay capture exclusion with FFmpeg ddagrab and the GDI fallback,
virtual-desktop bounds and frame size, and known physical markers on every
display. On hardware without two displays at different scales and a negative
virtual-desktop origin, the dual-display mixed-DPI cell is recorded as
unqualified with the reason.

Options:
  --report <file>  Write the JSON report here (default: artifacts/qualification/overlay-capture-report.json)
  --detect-only    Record the physical display layout and matrix statuses; do not launch the overlay
  --no-build       Reuse the existing desktop and core builds
  --help           Show this help
`;

const children = new Set();
let emergencyCleanup;
let activeReport;
let activeReportPath = defaultReportPath;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    emergencyCleanup?.();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}

function startChild(command, args, options) {
  const child = spawn(command, args, {
    ...options,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout = (stdout + chunk).slice(-8000);
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
  });
  child.on('error', (error) => {
    stderr = `${stderr}\n${error.message}`.slice(-8000);
  });
  const entry = { child, output: () => ({ stdout, stderr }) };
  children.add(entry);
  child.once('exit', () => children.delete(entry));
  return entry;
}

function killTree(entry) {
  const { child } = entry;
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  }
}

async function waitForExit(entry, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (entry.child.exitCode !== null || entry.child.signalCode !== null) return true;
    await sleep(100);
  }
  return entry.child.exitCode !== null || entry.child.signalCode !== null;
}

async function stopChild(entry, timeoutMs) {
  killTree(entry);
  if (!(await waitForExit(entry, timeoutMs))) {
    throw new Error(`Process ${String(entry.child.pid)} did not exit after taskkill.`);
  }
}

function buildDesktop() {
  console.log('Building @journey/desktop and its workspace dependencies...');
  const result = spawnSync('pnpm --filter "@journey/desktop..." build', {
    cwd: root,
    shell: true,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('The desktop build failed.');
}

function resolveElectron() {
  const requireFromDesktop = createRequire(join(desktopDir, 'package.json'));
  let electronPath;
  try {
    electronPath = requireFromDesktop('electron');
  } catch {
    throw new Error('Electron is not installed. Run pnpm install first.');
  }
  if (typeof electronPath !== 'string' || !existsSync(electronPath)) {
    throw new Error('The Electron executable was not found. Run pnpm install first.');
  }
  const packagePath = requireFromDesktop.resolve('electron/package.json');
  const version = JSON.parse(readFileSync(packagePath, 'utf8')).version;
  return { electronPath, version };
}

function invokeWindowScript(args) {
  const result = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', windowScript, ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Window inspection failed: ${(result.stderr || '').trim()}`);
  }
  const text = (result.stdout || '').replace(/^\uFEFF/, '').trim();
  if (text === '') throw new Error('Window inspection returned no output.');
  return JSON.parse(text);
}

function listWindows(pid) {
  const result = invokeWindowScript(['-Action', 'windows', '-ProcessId', String(pid)]);
  return Array.isArray(result.windows) ? result.windows : [];
}

function insideRect(element, rect) {
  const values = [element.x, element.y, element.width, element.height];
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
  return (
    element.width > 0 &&
    element.height > 0 &&
    element.x >= rect.x &&
    element.y >= rect.y &&
    element.x + element.width <= rect.x + rect.width &&
    element.y + element.height <= rect.y + rect.height
  );
}

function pointInRect(point, rect) {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  );
}

function formatRect(rect) {
  return `${rect.x},${rect.y},${rect.width}x${rect.height}`;
}

function sameRect(a, b) {
  return (
    a !== undefined &&
    a !== null &&
    b !== undefined &&
    b !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

function parseCli(argv) {
  const options = { reportPath: defaultReportPath, detectOnly: false, noBuild: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--detect-only') options.detectOnly = true;
    else if (arg === '--no-build') options.noBuild = true;
    else if (arg === '--report') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('--report needs a file path.');
      }
      options.reportPath = resolve(root, value);
      index += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function readLayout() {
  const raw = invokeWindowScript(['-Action', 'displays']);
  const displays = (Array.isArray(raw.displays) ? raw.displays : [])
    .map((display) => ({
      deviceName: String(display.deviceName),
      primary: display.primary === true,
      x: Number(display.x),
      y: Number(display.y),
      width: Number(display.width),
      height: Number(display.height),
      dpiX: Number(display.dpiX),
      dpiY: Number(display.dpiY),
      scalePercent: Number(display.scalePercent),
    }))
    .filter(
      (display) =>
        [display.x, display.y, display.width, display.height, display.scalePercent].every((value) =>
          Number.isFinite(value),
        ) &&
        display.width > 0 &&
        display.height > 0,
    )
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (displays.length === 0) throw new Error('No physical display was detected.');
  if (!displays.some((display) => display.primary)) displays[0].primary = true;
  const minX = Math.min(...displays.map((display) => display.x));
  const minY = Math.min(...displays.map((display) => display.y));
  const maxX = Math.max(...displays.map((display) => display.x + display.width));
  const maxY = Math.max(...displays.map((display) => display.y + display.height));
  const virtualBounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  const scales = [...new Set(displays.map((display) => display.scalePercent))].sort(
    (a, b) => a - b,
  );
  const negativeOrigin = displays.some((display) => display.x < 0 || display.y < 0);
  const reasons = [];
  if (displays.length < 2) {
    reasons.push(`only ${displays.length} physical display detected; two displays are required`);
  } else {
    if (scales.length < 2) reasons.push('all detected displays use the same scale factor');
    if (!negativeOrigin) {
      reasons.push(
        'no display is left of or above the primary display (virtual desktop origin is not negative)',
      );
    }
  }
  return {
    displays,
    virtualBounds,
    scales,
    negativeOrigin,
    dualDisplayMixedDpi: reasons.length === 0,
    dualDisplayReasons: reasons,
  };
}

function createReport(layout, electronVersion) {
  const dualUnqualified = !layout.dualDisplayMixedDpi;
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    kind: 'journey.overlay-capture-matrix',
    environment: {
      platform: process.platform,
      os: `${osVersion()} (${osRelease()})`,
      electron: electronVersion ?? null,
      node: process.version,
    },
    layout,
    liveCheck: { status: 'not-run', checks: {}, pointer: null, error: null },
    matrix: {
      'windows-single-display': { status: 'not-run' },
      'windows-dual-display-mixed-dpi': dualUnqualified
        ? { status: 'unqualified', reason: layout.dualDisplayReasons.join('; ') }
        : { status: 'not-run' },
      'windows-graphics-capture': {
        status: 'unqualified',
        reason:
          'WGC helper is not built; ddagrab (DXGI Desktop Duplication) and GDI stay the shipping paths until a concrete failure needs WGC.',
      },
      'overlay-follows-active-monitor': {
        status: 'unqualified',
        reason:
          'The overlay stays on the primary work area; following the active window monitor is not implemented or qualified.',
      },
    },
  };
}

function writeActiveReport() {
  if (activeReport === undefined) return;
  mkdirSync(dirname(activeReportPath), { recursive: true });
  writeFileSync(activeReportPath, `${JSON.stringify(activeReport, null, 2)}\n`);
}

function finishMatrixStatus(report, status) {
  report.matrix['windows-single-display'] = { status };
  if (report.layout.dualDisplayMixedDpi) {
    report.matrix['windows-dual-display-mixed-dpi'] = { status };
  }
}

function summarizeCapture(frame) {
  return {
    method: frame.method,
    durationMs: frame.durationMs,
    bytes: frame.bytes,
    bounds: frame.bounds,
    frame: frame.frame,
    image: { width: frame.image.width, height: frame.image.height },
  };
}

function validateGeometry(frame, layout, label) {
  if (!sameRect(frame.bounds, layout.virtualBounds)) {
    throw new Error(
      `The ${label} capture reported bounds ${formatRect(frame.bounds)}; the detected virtual desktop is ${formatRect(layout.virtualBounds)}.`,
    );
  }
  if (frame.image.width !== frame.frame.width || frame.image.height !== frame.frame.height) {
    throw new Error(
      `The ${label} image is ${frame.image.width}x${frame.image.height}, but the helper reported ${frame.frame.width}x${frame.frame.height}.`,
    );
  }
  if (frame.bounds.width !== frame.frame.width || frame.bounds.height !== frame.frame.height) {
    throw new Error(
      `The ${label} frame ${frame.frame.width}x${frame.frame.height} does not match the virtual-desktop bounds ${frame.bounds.width}x${frame.bounds.height}.`,
    );
  }
}

function samplePixel(image, point) {
  const x = Math.max(0, Math.min(image.width - 1, Math.floor(point.x)));
  const y = Math.max(0, Math.min(image.height - 1, Math.floor(point.y)));
  const index = (y * image.width + x) * 4;
  return { r: image.data[index], g: image.data[index + 1], b: image.data[index + 2] };
}

function framePointFor(capture, point) {
  const scaleX = capture.frame.width / capture.bounds.width;
  const scaleY = capture.frame.height / capture.bounds.height;
  return {
    x: Math.round((point.x - capture.bounds.x) * scaleX),
    y: Math.round((point.y - capture.bounds.y) * scaleY),
  };
}

function chooseMarkerSpecs(layout, overlayRect) {
  const palette = [
    { r: 0, g: 255, b: 255 },
    { r: 255, g: 255, b: 0 },
    { r: 255, g: 128, b: 0 },
    { r: 0, g: 255, b: 0 },
  ];
  return layout.displays.map((display, index) => {
    const size = Math.max(
      16,
      Math.min(48, Math.floor(Math.min(display.width, display.height) / 6)),
    );
    const margin = Math.max(
      8,
      Math.min(64, Math.floor(Math.min(display.width, display.height) / 4)),
    );
    const candidates = [
      { x: display.x + margin, y: display.y + margin },
      { x: display.x + display.width - margin - size, y: display.y + margin },
      { x: display.x + margin, y: display.y + display.height - margin - size },
      {
        x: display.x + display.width - margin - size,
        y: display.y + display.height - margin - size,
      },
    ];
    const overlapsOverlay = (point) =>
      point.x < overlayRect.x + overlayRect.width &&
      point.x + size > overlayRect.x &&
      point.y < overlayRect.y + overlayRect.height &&
      point.y + size > overlayRect.y;
    const point = candidates.find((candidate) => !overlapsOverlay(candidate)) ?? candidates[0];
    return {
      display: display.deviceName,
      screenX: point.x,
      screenY: point.y,
      size,
      center: { x: point.x + Math.floor(size / 2), y: point.y + Math.floor(size / 2) },
      ...palette[index % palette.length],
    };
  });
}

async function waitForOverlay(entry, expectedAffinity, label, timeoutMs = 30_000) {
  const pid = entry.child.pid;
  if (pid === undefined)
    throw new Error(`Could not start ${label}.\n${entry.output().stderr.trim()}`);
  const deadline = Date.now() + timeoutMs;
  let detail = 'no window found';
  while (Date.now() < deadline) {
    if (entry.child.exitCode !== null) {
      throw new Error(
        `${label} exited before its overlay appeared.\n${entry.output().stderr.trim()}`,
      );
    }
    const windows = listWindows(pid);
    const layered = windows.filter((window) => window.layered === true);
    if (layered.length === 0) {
      detail =
        windows.length === 0
          ? 'no visible window yet'
          : windows
              .map(
                (window) =>
                  `hwnd=${window.hwnd} layered=${window.layered} affinity=0x${Number(window.affinity).toString(16)}`,
              )
              .join(', ');
    } else {
      for (const candidate of layered) {
        const elements = Array.isArray(candidate.elements) ? candidate.elements : [];
        const names = elements
          .map((element) => element.name)
          .filter((name) => typeof name === 'string' && name !== '');
        const idle = elements.find((element) => element.name === 'Idle');
        const stop = elements.find((element) => element.name === 'Stop');
        if (idle !== undefined && stop !== undefined) {
          if (candidate.affinity !== expectedAffinity) {
            throw new Error(
              `${label} overlay has display affinity 0x${Number(candidate.affinity).toString(16)}; expected 0x${expectedAffinity.toString(16)}.`,
            );
          }
          if (insideRect(idle, candidate) && insideRect(stop, candidate)) {
            return { window: candidate, elements };
          }
          detail = `window ${candidate.hwnd} rendered Idle and Stop outside its rectangle`;
          continue;
        }
        const uiaError = elements.find((element) => typeof element.error === 'string')?.error;
        detail = uiaError
          ? `window ${candidate.hwnd} UI Automation error: ${uiaError}`
          : `window ${candidate.hwnd} rendered ${JSON.stringify(names.slice(0, 8))}`;
      }
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for the ${label} overlay: ${detail}.`);
}

async function waitForOutput(entry, marker, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (entry.output().stdout.includes(marker)) return;
    if (entry.child.exitCode !== null) {
      throw new Error(`${label} exited before it was ready.\n${entry.output().stderr.trim()}`);
    }
    await sleep(100);
  }
  throw new Error(`${label} did not report ready.`);
}

async function captureFrame(runner, method, file) {
  const startedAt = performance.now();
  const { stdout } = await runner.run('capture', file);
  const durationMs = Math.round(performance.now() - startedAt);
  const parsed = JSON.parse(stdout.trim() || '{}');
  if (parsed.method !== method) {
    const detail =
      method === 'ddagrab'
        ? 'FFmpeg with ddagrab must be on PATH and able to capture the desktop.'
        : 'The GDI PATH shim did not hide ddagrab.';
    throw new Error(
      `Expected a ${method} capture but the helper used ${String(parsed.method)}. ${detail}`,
    );
  }
  if (parsed.captured !== file) {
    throw new Error(`The helper reported ${String(parsed.captured)} instead of ${file}.`);
  }
  if (!existsSync(file)) throw new Error(`The ${method} capture file was not written.`);
  if (parsed.frame === undefined || parsed.frame === null) {
    throw new Error('The capture helper did not report the frame size.');
  }
  if (parsed.bounds === undefined || parsed.bounds === null) {
    throw new Error('The capture helper did not report the screen bounds.');
  }
  return {
    method,
    bounds: parsed.bounds,
    frame: parsed.frame,
    image: decodePng(readFileSync(file)),
    durationMs,
    bytes: statSync(file).size,
  };
}

async function main(options) {
  if (process.platform !== 'win32') {
    throw new Error('This check runs on Windows only.');
  }

  const layout = readLayout();
  activeReport = createReport(layout, null);
  const layoutSummary = layout.displays
    .map(
      (display) =>
        `${display.deviceName} ${formatRect(display)} at ${display.scalePercent}%${display.primary ? ' (primary)' : ''}`,
    )
    .join(', ');
  console.log(`Displays: ${layoutSummary}; virtual desktop ${formatRect(layout.virtualBounds)}`);
  if (layout.dualDisplayMixedDpi) {
    console.log('Dual-display mixed-DPI layout detected: the matrix changes are live.');
  } else {
    console.log(
      `Dual-display mixed-DPI cell: UNQUALIFIED (${layout.dualDisplayReasons.join('; ')}).`,
    );
  }
  if (options.detectOnly) {
    writeActiveReport();
    console.log(`Report: ${activeReportPath}`);
    return;
  }

  if (!options.noBuild) buildDesktop();
  if (!existsSync(helperModule)) {
    throw new Error('The Windows helper build output is missing.');
  }
  const { electronPath, version: electronVersion } = resolveElectron();
  activeReport.environment.electron = electronVersion;
  const { createPowerShellRunner } = await import(pathToFileURL(helperModule).href);

  const workDir = mkdtempSync(join(tmpdir(), 'journey-overlay-check-'));
  const shimDir = join(workDir, 'gdi-shim');
  mkdirSync(shimDir);
  writeFileSync(join(shimDir, 'ffmpeg.cmd'), '@echo off\r\necho Filters:\r\nexit /b 0\r\n');

  const runners = {};
  let cursorToRestore;
  let gdiShimmed = false;

  function restoreCursor() {
    if (cursorToRestore === undefined) return;
    const position = cursorToRestore;
    cursorToRestore = undefined;
    try {
      invokeWindowScript(['-Action', 'moveto', '-X', String(position.x), '-Y', String(position.y)]);
    } catch {
      // The pointer restore is best effort; the captures are already done.
    }
  }

  emergencyCleanup = () => {
    for (const entry of [...children]) killTree(entry);
    restoreCursor();
    for (const runner of Object.values(runners)) runner.dispose();
    rmSync(workDir, { recursive: true, force: true });
    emergencyCleanup = undefined;
  };

  async function capture(method, file) {
    if (runners[method] === undefined) {
      runners[method] = await createPowerShellRunner();
    }
    const runner = runners[method];
    const needsShim = method === 'gdi' && !gdiShimmed;
    const originalPath = process.env.PATH;
    if (needsShim) process.env.PATH = `${shimDir}${delimiter}${originalPath ?? ''}`;
    try {
      const frame = await captureFrame(runner, method, file);
      if (needsShim) gdiShimmed = true;
      return frame;
    } finally {
      if (needsShim) {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;
      }
    }
  }

  async function captureBoth(prefix) {
    const frames = {};
    for (const method of ['ddagrab', 'gdi']) {
      frames[method] = await capture(method, join(workDir, `${prefix}-${method}.png`));
    }
    return frames;
  }

  async function cleanup() {
    let firstError;
    for (const entry of [...children]) {
      try {
        await stopChild(entry, 5000);
      } catch (error) {
        firstError ??= error;
      }
    }
    restoreCursor();
    for (const runner of Object.values(runners)) runner.dispose();
    rmSync(workDir, { recursive: true, force: true });
    emergencyCleanup = undefined;
    return firstError;
  }

  console.log(`${osVersion()} (${osRelease()}), Electron ${electronVersion}`);
  let cleanupError;
  try {
    try {
      const desktop = startChild(electronPath, ['.'], { cwd: desktopDir });
      const { window: overlay, elements } = await waitForOverlay(
        desktop,
        WDA_EXCLUDEFROMCAPTURE,
        'desktop shell',
      );
      const rect = {
        x: overlay.x,
        y: overlay.y,
        width: overlay.width,
        height: overlay.height,
      };
      const rendered = elements
        .filter((element) => element.name === 'Idle' || element.name === 'Stop')
        .map((element) => `"${element.name}"`);
      console.log(
        `Shipping overlay: hwnd ${overlay.hwnd}, rect ${formatRect(rect)}, affinity 0x${Number(overlay.affinity).toString(16)}, UI Automation rendered ${rendered.join(' and ')} inside its rectangle`,
      );
      const monitoredDisplay = layout.displays.find((display) => insideRect(rect, display));
      if (monitoredDisplay === undefined) {
        throw new Error(
          `The shipping overlay at ${formatRect(rect)} is outside every detected display; cannot attribute the affinity check to a monitor.`,
        );
      }
      const checks = {};
      for (const method of ['ddagrab', 'gdi']) {
        checks[method] = {
          overlayAffinity: {
            pass: true,
            expected: `0x${WDA_EXCLUDEFROMCAPTURE.toString(16)}`,
            actual: `0x${Number(overlay.affinity).toString(16)}`,
            monitoredDisplay: monitoredDisplay.deviceName,
            displayBounds: {
              x: monitoredDisplay.x,
              y: monitoredDisplay.y,
              width: monitoredDisplay.width,
              height: monitoredDisplay.height,
            },
          },
          geometry: null,
          overlayExclusion: null,
          markerCheck: null,
          capture: {},
        };
      }
      activeReport.liveCheck.checks = checks;

      // Keep a stationary pointer out of the capture area so it cannot color
      // the backdrop-only frame.
      const cursor = invokeWindowScript(['-Action', 'cursor']);
      if (cursor.found === true && pointInRect(cursor, rect)) {
        const target = {
          x: rect.x > 80 ? rect.x - 60 : rect.x + rect.width + 60,
          y: rect.y + 10,
        };
        const moved = invokeWindowScript([
          '-Action',
          'moveto',
          '-X',
          String(target.x),
          '-Y',
          String(target.y),
        ]);
        if (moved.moved === true) cursorToRestore = { x: cursor.x, y: cursor.y };
      }

      const backdrop = startChild(
        'powershell',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          backdropScript,
          '-X',
          String(rect.x),
          '-Y',
          String(rect.y),
          '-Width',
          String(rect.width),
          '-Height',
          String(rect.height),
          '-BelowHwnd',
          String(overlay.hwnd),
        ],
        { cwd: root },
      );
      await waitForOutput(backdrop, 'ready', 15_000, 'The magenta backdrop');
      await sleep(600);
      const backdropWindows = listWindows(backdrop.child.pid);
      const backdropWindow =
        backdropWindows.find((window) => window.title === 'Journey overlay capture backdrop') ??
        backdropWindows[0];
      if (backdropWindow === undefined)
        throw new Error('The magenta backdrop window was not found.');
      const order = invokeWindowScript([
        '-Action',
        'above',
        '-Hwnd',
        String(overlay.hwnd),
        '-OtherHwnd',
        String(backdropWindow.hwnd),
      ]);
      if (order.above !== true) {
        throw new Error(
          `The shipping overlay is not above the backdrop (z-order ${String(order.upperRank)} vs ${String(order.lowerRank)}); the capture would be a false pass.`,
        );
      }
      console.log(`Backdrop: hwnd ${backdropWindow.hwnd}, behind the shipping overlay`);

      const protectedFrames = await captureBoth('protected');
      await stopChild(desktop, 5000);
      await sleep(600);
      const baselineFrames = await captureBoth('baseline');

      const control = startChild(electronPath, [controlScript], { cwd: root });
      const { window: controlWindow } = await waitForOverlay(control, 0, 'unprotected control');
      if (
        controlWindow.x !== rect.x ||
        controlWindow.y !== rect.y ||
        controlWindow.width !== rect.width ||
        controlWindow.height !== rect.height
      ) {
        throw new Error(
          `The unprotected control sits at ${formatRect(controlWindow)}; expected ${formatRect(rect)}.`,
        );
      }
      await sleep(600);
      const controlFrames = await captureBoth('control');

      for (const method of ['ddagrab', 'gdi']) {
        const protectedFrame = protectedFrames[method];
        const baseline = baselineFrames[method];
        const controlFrame = controlFrames[method];
        validateGeometry(protectedFrame, layout, `${method} protected`);
        validateGeometry(baseline, layout, `${method} baseline`);
        validateGeometry(controlFrame, layout, `${method} control`);
        const baselineNonMagenta = countNonMagenta(baseline, rect);
        if (baselineNonMagenta > 0) {
          throw new Error(
            `The backdrop-only ${method} frame has ${baselineNonMagenta} non-magenta pixels in the overlay rectangle. Another always-on-top window may cover the backdrop; close it and rerun.`,
          );
        }
        const protectedDiff = compareCaptures(baseline, protectedFrame, rect);
        const controlDiff = compareCaptures(baseline, controlFrame, rect);
        const minimum = Math.ceil(controlDiff.pixels * MIN_CONTROL_CHANGED_FRACTION);
        if (protectedDiff.changed !== 0) {
          throw new Error(
            `The shipping overlay appears in the ${method} capture: ${protectedDiff.changed} of ${protectedDiff.pixels} pixels changed.`,
          );
        }
        if (controlDiff.changed < minimum) {
          throw new Error(
            `The unprotected control is missing from the ${method} capture: only ${controlDiff.changed} of ${controlDiff.pixels} pixels changed.`,
          );
        }
        checks[method].overlayExclusion = {
          pass: true,
          baselineNonMagenta,
          protectedChanged: protectedDiff.changed,
          protectedPixels: protectedDiff.pixels,
          controlChanged: controlDiff.changed,
          controlPixels: controlDiff.pixels,
          minimumControlChanged: minimum,
        };
        checks[method].geometry = {
          pass: true,
          expectedVirtualBounds: layout.virtualBounds,
          bounds: protectedFrame.bounds,
          frame: protectedFrame.frame,
          image: { width: protectedFrame.image.width, height: protectedFrame.image.height },
        };
        checks[method].capture.protected = summarizeCapture(protectedFrame);
        checks[method].capture.baseline = summarizeCapture(baseline);
        checks[method].capture.control = summarizeCapture(controlFrame);
        console.log(
          `${method}: shipping overlay changed ${protectedDiff.changed}/${protectedDiff.pixels} pixels; unprotected control changed ${controlDiff.changed}/${controlDiff.pixels} pixels; bounds ${formatRect(protectedFrame.bounds)}, frame ${protectedFrame.frame.width}x${protectedFrame.frame.height}, ${protectedFrame.durationMs} ms, ${protectedFrame.bytes} bytes`,
        );
      }

      // Markers on every detected display verify physical pixel geometry. They
      // are separate from the overlay rectangle and only start after the
      // backdrop and unprotected control have been closed.
      await stopChild(control, 5000);
      await stopChild(backdrop, 5000);
      await sleep(300);
      const markerSpecs = chooseMarkerSpecs(layout, rect);
      for (const [index, spec] of markerSpecs.entries()) {
        const marker = startChild(
          'powershell',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            markerScript,
            '-X',
            String(spec.screenX),
            '-Y',
            String(spec.screenY),
            '-Size',
            String(spec.size),
            '-R',
            String(spec.r),
            '-G',
            String(spec.g),
            '-B',
            String(spec.b),
            '-Label',
            `Journey capture marker ${index}`,
          ],
          { cwd: root },
        );
        await waitForOutput(marker, 'ready', 15_000, `Capture marker ${index}`);
      }
      await sleep(600);
      const markerFrames = await captureBoth('markers');
      for (const method of ['ddagrab', 'gdi']) {
        const frame = markerFrames[method];
        validateGeometry(frame, layout, `${method} markers`);
        const items = markerSpecs.map((spec) => {
          const framePoint = framePointFor(frame, spec.center);
          const observed = samplePixel(frame.image, framePoint);
          const expected = { r: spec.r, g: spec.g, b: spec.b };
          const matched =
            Math.abs(observed.r - expected.r) <= MARKER_TOLERANCE &&
            Math.abs(observed.g - expected.g) <= MARKER_TOLERANCE &&
            Math.abs(observed.b - expected.b) <= MARKER_TOLERANCE;
          if (!matched) {
            throw new Error(
              `The ${method} capture marker on ${spec.display} at screen ${spec.center.x},${spec.center.y} mapped to frame ${framePoint.x},${framePoint.y} shows rgb(${observed.r},${observed.g},${observed.b}); expected rgb(${expected.r},${expected.g},${expected.b}).`,
            );
          }
          return {
            display: spec.display,
            screenPoint: spec.center,
            framePoint,
            expected,
            observed,
            matched,
          };
        });
        checks[method].markerCheck = { pass: true, items };
        checks[method].capture.markers = summarizeCapture(frame);
        console.log(
          `${method}: ${items.length} physical marker(s) matched; ${frame.durationMs} ms, ${frame.bytes} bytes`,
        );
      }

      // Pointer point mapping: move to a known physical point on the last
      // display and read the physical coordinates back from Windows.
      const pointerTarget = markerSpecs[markerSpecs.length - 1].center;
      const cursorBefore = invokeWindowScript(['-Action', 'cursor']);
      const moved = invokeWindowScript([
        '-Action',
        'moveto',
        '-X',
        String(pointerTarget.x),
        '-Y',
        String(pointerTarget.y),
      ]);
      const readback = invokeWindowScript(['-Action', 'cursor']);
      const pointerMatched =
        moved.moved === true &&
        readback.found === true &&
        Math.abs(Number(readback.x) - pointerTarget.x) <= 1 &&
        Math.abs(Number(readback.y) - pointerTarget.y) <= 1;
      if (!pointerMatched) {
        throw new Error(
          `Pointer mapping failed: moved=${String(moved.moved)}, readback=${JSON.stringify(readback)}, expected ${pointerTarget.x},${pointerTarget.y}.`,
        );
      }
      if (cursorToRestore === undefined && cursorBefore.found === true) {
        cursorToRestore = { x: Number(cursorBefore.x), y: Number(cursorBefore.y) };
      }
      activeReport.liveCheck.pointer = {
        status: 'passed',
        target: pointerTarget,
        readback: { x: Number(readback.x), y: Number(readback.y) },
        framePoints: {
          ddagrab: framePointFor(markerFrames.ddagrab, pointerTarget),
          gdi: framePointFor(markerFrames.gdi, pointerTarget),
        },
      };
      console.log(
        `Pointer mapping: target ${pointerTarget.x},${pointerTarget.y}, readback ${readback.x},${readback.y}; frame points ddagrab ${formatPoint(activeReport.liveCheck.pointer.framePoints.ddagrab)} gdi ${formatPoint(activeReport.liveCheck.pointer.framePoints.gdi)}`,
      );
    } finally {
      try {
        cleanupError = await cleanup();
      } catch (error) {
        cleanupError = error;
      }
    }
  } catch (error) {
    if (cleanupError !== undefined) {
      const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      console.error(`Cleanup warning: ${message}`);
    }
    throw error;
  }
  if (cleanupError !== undefined) {
    throw cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError));
  }
  activeReport.liveCheck.status = 'passed';
  finishMatrixStatus(activeReport, 'passed');
  writeActiveReport();
  console.log(`Report: ${activeReportPath}`);
  console.log(
    'PASS: the Electron overlay is excluded from both DDGrab and GDI captures; geometry, markers and pointer mapping match.',
  );
}

function formatPoint(point) {
  return `${point.x},${point.y}`;
}

try {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    console.log(HELP.trimEnd());
  } else {
    activeReportPath = options.reportPath;
    await main(options);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (activeReport !== undefined) {
    activeReport.liveCheck.status = 'failed';
    activeReport.liveCheck.error = message;
    finishMatrixStatus(activeReport, 'failed');
    try {
      writeActiveReport();
    } catch {
      // The original failure is more useful than a secondary report error.
    }
  }
  console.error(`FAIL: ${message}`);
  process.exitCode = 1;
}
