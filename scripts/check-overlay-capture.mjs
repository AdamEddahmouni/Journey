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
 * Run from the repository root: pnpm check:overlay-capture
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const controlScript = join(here, 'lib', 'overlay-control.mjs');
const helperModule = join(root, 'packages', 'core', 'dist', 'desktop', 'windows.js');
const WDA_EXCLUDEFROMCAPTURE = 0x11;
const MIN_CONTROL_CHANGED_FRACTION = 0.1;
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const children = new Set();
let emergencyCleanup;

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
  const { stdout } = await runner.run('capture', file);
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
  return {
    method,
    bounds: parsed.bounds,
    frame: parsed.frame,
    image: decodePng(readFileSync(file)),
  };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('This check runs on Windows only.');
  }

  buildDesktop();
  if (!existsSync(helperModule)) {
    throw new Error('The Windows helper build output is missing.');
  }
  const { electronPath, version: electronVersion } = resolveElectron();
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
        const baseline = baselineFrames[method];
        const baselineNonMagenta = countNonMagenta(baseline, rect);
        if (baselineNonMagenta > 0) {
          throw new Error(
            `The backdrop-only ${method} frame has ${baselineNonMagenta} non-magenta pixels in the overlay rectangle. Another always-on-top window may cover the backdrop; close it and rerun.`,
          );
        }
        const protectedDiff = compareCaptures(baseline, protectedFrames[method], rect);
        const controlDiff = compareCaptures(baseline, controlFrames[method], rect);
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
        console.log(
          `${method}: shipping overlay changed ${protectedDiff.changed}/${protectedDiff.pixels} pixels; unprotected control changed ${controlDiff.changed}/${controlDiff.pixels} pixels`,
        );
      }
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
  console.log('PASS: the Electron overlay is excluded from both DDGrab and GDI captures.');
}

try {
  await main();
} catch (error) {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
