#!/usr/bin/env node
/**
 * Live Windows qualification for the M3 shell path.
 *
 * Drives the built Journey Desktop shell through its real control window:
 * enables the record toggle, starts a session against a loopback
 * OpenAI-compatible stub, performs scripted actions on the real Windows
 * fixture through the Windows surface, then opens the embedded Studio window
 * and uses its "Open in Studio" action to project and load the recording.
 *
 * The stub supplies deterministic proposals; every action is executed, every
 * frame is captured from the real screen, and the Electron control and Studio
 * windows are the shipping windows. Output: artifacts/m3/shell-live/
 * (gitignored).
 *
 * Usage: node scripts/qualify-m3-shell.mjs [--skip-build]
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

/* global document, window */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'artifacts', 'm3', 'shell-live');
const runsDir = join(outRoot, 'runs');
const projectsDir = join(outRoot, 'projects');
const fixtureDir = join(outRoot, 'fixture');
const fixtureExe = join(fixtureDir, 'journey-fixture.exe');
const fixtureSource = join(root, 'tests', 'fixtures', 'desktop', 'fixture.cs');
const desktopDir = join(root, 'apps', 'desktop');
const uiHelper = join(root, 'scripts', 'lib', 'm1-ui.ps1');

const FIXTURE_APP = 'journey-fixture.exe';
const FIXTURE_TITLE = 'Journey M1 Fixture';
const INSTRUCTION = 'Increment the fixture counter once.';
const skipBuild = process.argv.includes('--skip-build');

function sleep(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function waitForCondition(predicate, timeoutMs, label, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function buildTargets() {
  const command =
    'pnpm --filter @journey/core build && pnpm --filter @journey/studio build && pnpm --filter @journey/desktop build';
  const result = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Shell build failed with status ${result.status}`);
}

function buildFixture() {
  const candidates = [
    'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe',
  ];
  const csc = candidates.find((path) => existsSync(path));
  if (!csc) throw new Error('csc.exe was not found in the .NET Framework directories.');
  mkdirSync(fixtureDir, { recursive: true });
  const result = spawnSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      `/out:${fixtureExe}`,
      '/r:System.Windows.Forms.dll',
      '/r:System.Drawing.dll',
      fixtureSource,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`Fixture compile failed:\n${result.stdout}\n${result.stderr}`);
  }
}

function electronBinary() {
  const requireFromDesktop = createRequire(join(desktopDir, 'package.json'));
  const binary = requireFromDesktop('electron');
  if (typeof binary !== 'string' || !existsSync(binary)) {
    throw new Error('The Electron binary is not installed for @journey/desktop.');
  }
  return binary;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function startFixture() {
  mkdirSync(fixtureDir, { recursive: true });
  const statePath = join(fixtureDir, 'fixture-state.json');
  const layoutPath = join(fixtureDir, 'fixture-layout.json');
  rmSync(statePath, { force: true });
  rmSync(layoutPath, { force: true });
  const child = spawn(fixtureExe, ['--state', statePath, '--layout', layoutPath], {
    cwd: root,
    stdio: 'ignore',
  });
  child.on('error', () => undefined);
  return { child, statePath, layoutPath, state: () => readJson(statePath) };
}

function runUiHelper(action, extraArgs = []) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      uiHelper,
      '-Action',
      action,
      ...extraArgs,
    ],
    { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout) {
    throw new Error(`m1-ui ${action} failed: ${result.stderr ?? 'no stderr'}`);
  }
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
}

function parseWindows(pid) {
  try {
    return runUiHelper('windows', ['-ProcessId', String(pid)]).windows ?? [];
  } catch {
    return [];
  }
}

/**
 * Another app may hold the Windows foreground lock; a real click on the
 * fixture's taskbar button releases it so the agent's focus action is allowed.
 */
function foregroundFixture() {
  const payload = runUiHelper('tray-elements');
  const button = (payload.elements ?? []).find(
    (element) =>
      element.role === 'Button' &&
      typeof element.name === 'string' &&
      element.name.startsWith(FIXTURE_APP),
  );
  if (button === undefined) {
    throw new Error('The fixture taskbar button was not found.');
  }
  runUiHelper('click', [
    '-X',
    String(Math.round(button.x + button.width / 2)),
    '-Y',
    String(Math.round(button.y + button.height / 2)),
  ]);
}

const proposals = [
  {
    action: {
      kind: 'window',
      id: 'w1',
      operation: 'focus',
      app: FIXTURE_APP,
      titleMatch: FIXTURE_TITLE,
    },
  },
  {
    action: {
      kind: 'pointer',
      id: 'c1',
      gesture: {
        type: 'click',
        element: { app: FIXTURE_APP, role: 'Button', name: 'Increment counter' },
      },
    },
  },
  {
    action: {
      kind: 'waitFor',
      id: 'p1',
      condition: { type: 'element', app: FIXTURE_APP, name: 'Counter: 1', role: 'text' },
      timeoutMs: 5000,
    },
  },
  { done: true, summary: 'Incremented the fixture counter once.' },
];

async function startModelStub() {
  const requests = [];
  const server = createHttpServer((request, response) => {
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'Not found.' }));
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = {};
      }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const lastUser = messages.filter((message) => message.role === 'user').at(-1);
      const parts = Array.isArray(lastUser?.content) ? lastUser.content : [];
      const index = requests.length;
      requests.push({
        index,
        model: parsed.model ?? null,
        messages: messages.length,
        hasImage: parts.some((part) => part.type === 'image_url'),
        reply: index < proposals.length ? Object.keys(proposals[index])[0] : 'none',
      });
      const reply = proposals[Math.min(index, proposals.length - 1)];
      const content = JSON.stringify(reply);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content } }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
      );
    });
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { server, requests, baseUrl: `http://127.0.0.1:${port}/v1` };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('The M3 shell qualification runs on Windows only.');
  }
  if (!skipBuild) buildTargets();
  rmSync(outRoot, { recursive: true, force: true });
  buildFixture();
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(projectsDir, { recursive: true });

  let fixture;
  let stub;
  let electron;
  let browser;
  let exitPromise;
  let stdout = '';
  let stderr = '';

  try {
    fixture = startFixture();
    stub = await startModelStub();
    const debugPort = await freePort();
    await waitForCondition(
      () => existsSync(fixture.statePath) && existsSync(fixture.layoutPath),
      10_000,
      'fixture state and layout files',
    );
    await waitForCondition(
      () => parseWindows(fixture.child.pid).some((window) => window.title === FIXTURE_TITLE),
      10_000,
      'fixture window',
    );
    foregroundFixture();
    await sleep(400);
    const fixtureBefore = fixture.state();
    assert(fixtureBefore.counter === 0, `Fixture counter started at ${fixtureBefore.counter}.`);

    electron = spawn(electronBinary(), [desktopDir, `--remote-debugging-port=${debugPort}`], {
      cwd: root,
      env: {
        ...process.env,
        JOURNEY_AI_BASE_URL: stub.baseUrl,
        JOURNEY_AI_API_KEY: 'local-scripted-stub',
        JOURNEY_AI_MODEL: 'scripted-stub',
        JOURNEY_RUNS_DIR: runsDir,
        JOURNEY_PROJECTS_DIR: projectsDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    electron.stdout.setEncoding('utf8');
    electron.stderr.setEncoding('utf8');
    electron.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    electron.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    let electronExit;
    exitPromise = new Promise((resolveExit) => {
      electron.once('exit', (code, signal) => {
        electronExit = { code, signal, at: Date.now() };
        resolveExit(electronExit);
      });
      electron.once('error', (error) => {
        electronExit = { code: null, signal: null, error: String(error), at: Date.now() };
        resolveExit(electronExit);
      });
    });

    await waitForCondition(
      async () => {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        return response.ok;
      },
      25_000,
      'Electron debugging endpoint',
      250,
    );
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    const pages = () => browser.contexts().flatMap((context) => context.pages());

    const control = await waitForCondition(
      () => pages().find((page) => page.url().includes('surface=control')),
      20_000,
      'control window page',
      200,
    );
    await control.waitForSelector('#record', { state: 'attached', timeout: 15_000 });
    await control.waitForFunction(() => Boolean(window.journey), null, { timeout: 15_000 });
    const initial = await control.evaluate(() => ({
      status: document.querySelector('#status')?.textContent ?? null,
      record: document.querySelector('#record')?.checked ?? null,
    }));
    assert(initial.status === 'Idle', `Control window status started at "${initial.status}".`);
    assert(initial.record === false, 'The record toggle was not off by default.');

    await control.check('#record');
    await control.fill('#instruction', INSTRUCTION);
    await control.click('#start-form button[type="submit"]');

    await control.waitForFunction(
      () => {
        const element = document.querySelector('#status');
        if (!element || element.dataset.state !== 'stopped') return false;
        const text = element.textContent ?? '';
        return text.length > 0 && text !== 'Idle';
      },
      null,
      { timeout: 90_000 },
    );
    const finalStatus = await control.evaluate(() => ({
      text: document.querySelector('#status')?.textContent ?? null,
      state: document.querySelector('#status')?.dataset.state ?? null,
    }));
    assert(
      finalStatus.text === 'Session complete.',
      `Session did not complete: ${JSON.stringify(finalStatus)}`,
    );
    await control.screenshot({ path: join(outRoot, 'control-window.png') });

    const rawRunDir = await waitForCondition(
      () => {
        for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const directory = join(runsDir, entry.name);
          if (
            existsSync(join(directory, 'session.json')) &&
            existsSync(join(directory, 'recording.json'))
          ) {
            return directory;
          }
        }
        return undefined;
      },
      15_000,
      'recorded session run directory',
      200,
    );
    const rawRunId = rawRunDir.split(/[\\/]/).pop();
    const session = readJson(join(rawRunDir, 'session.json'));
    const recording = readJson(join(rawRunDir, 'recording.json'));
    const frames = readJson(join(rawRunDir, 'frames.json'));
    const timeline = readJson(join(rawRunDir, 'timeline.json'));
    const frameFiles = readdirSync(join(rawRunDir, 'frames')).sort();
    const entries = session.entries.filter((entry) => 'action' in entry);
    const fixtureAfter = fixture.state();

    assert(session.outcome === 'completed', `Session outcome was ${session.outcome}.`);
    assert(entries.length === 3, `Expected 3 journaled actions, got ${entries.length}.`);
    assert(
      entries.map((entry) => entry.action.kind).join(',') === 'window,pointer,waitFor',
      `Unexpected action kinds: ${entries.map((entry) => entry.action.kind).join(',')}`,
    );
    assert(
      entries.every((entry) => entry.result === 'executed'),
      `Not every action executed: ${entries.map((entry) => entry.result).join(', ')}`,
    );
    assert(recording.frames === frames.length, 'Recording frame count and frames.json differ.');
    assert(frameFiles.length === frames.length, 'Frame files do not match frames.json.');
    assert(recording.frames >= 6, `Expected at least 6 recorded frames, got ${recording.frames}.`);
    assert(recording.error === undefined, `Recording error: ${String(recording.error ?? 'none')}`);
    assert(timeline.events.length > 0, 'The recorded timeline has no events.');
    assert(
      fixtureAfter.counter === 1 && fixtureAfter.status === 'Counter: 1',
      `Fixture state after the run was ${JSON.stringify(fixtureAfter)}.`,
    );
    assert(
      stub.requests.length === 4,
      `Expected 4 model stub requests, got ${stub.requests.length}.`,
    );
    assert(
      stub.requests.every((request) => request.hasImage),
      'A proposal request did not include a screen frame.',
    );

    // Open the embedded Studio window from the control window.
    const electronWindows = parseWindows(electron.pid).map((window) => window.title);
    await control.click('#studio');
    const studio = await waitForCondition(
      () => pages().find((page) => /^http:\/\/127\.0\.0\.1:\d+/.test(page.url())),
      25_000,
      'embedded Studio window',
      200,
    );
    await studio.getByRole('heading', { name: 'Agent sessions' }).waitFor({ timeout: 20_000 });
    const rawRowText = await studio.locator('li', { hasText: INSTRUCTION }).first().innerText();
    assert(
      rawRowText.includes('raw recording'),
      `Session row did not mark the recording raw: ${rawRowText}`,
    );
    assert(
      rawRowText.includes(`${recording.frames} frame(s)`),
      `Session row did not show ${recording.frames} frame(s): ${rawRowText}`,
    );
    await studio.screenshot({ path: join(outRoot, 'studio-sessions.png') });

    const beforeProjectDirs = new Set(readdirSync(runsDir));
    await studio.getByRole('button', { name: `Open session ${rawRunId} in Studio` }).click();
    await studio
      .getByRole('heading', { name: 'Desktop session project (schema v2)' })
      .waitFor({ timeout: 30_000 });
    const nameInput = studio.getByLabel('Desktop project name');
    await waitForCondition(
      async () => (await nameInput.inputValue()) === INSTRUCTION,
      10_000,
      'desktop project name in the editor',
      200,
    );
    const redactionText = await studio.getByTestId('redaction-report').innerText();
    // The journal redacts the matched window title in the focus action's
    // titleMatch, so the report counts that one entry and names it.
    assert(
      redactionText.includes('1 of 3 journal entries redacted (3 executed)') &&
        redactionText.includes('ids: a1'),
      `Unexpected redaction report: ${redactionText}`,
    );
    assert(
      (await studio.getByRole('img', { name: 'Desktop recording timeline blocks' }).count()) === 1,
      'The desktop recording timeline blocks were not rendered.',
    );
    const stepScenes = [];
    for (let index = 1; index <= 3; index += 1) {
      stepScenes.push(await studio.getByLabel(`Scene for desktop step ${index}`).inputValue());
    }
    assert(
      stepScenes.every((scene) => scene === FIXTURE_APP),
      `Unexpected step scenes: ${stepScenes.join(', ')}`,
    );
    await studio.screenshot({ path: join(outRoot, 'studio-editor.png') });

    const projectedRunId = await waitForCondition(
      () => readdirSync(runsDir).find((id) => !beforeProjectDirs.has(id)),
      15_000,
      'projected run directory',
      200,
    );
    const projectedDir = join(runsDir, projectedRunId);
    const project = readJson(join(projectedDir, 'demo.journey.json'));
    const manifest = readJson(join(projectedDir, 'run.json'));
    const projectedFrames = readJson(join(projectedDir, 'frames.json'));
    const projectedFrameFiles = readdirSync(join(projectedDir, 'frames')).sort();
    assert(
      project.schemaVersion === 2 && project.kind === 'desktop',
      `Unexpected project document: schema ${project.schemaVersion}, kind ${project.kind}.`,
    );
    assert(project.name === INSTRUCTION, `Project name was ${JSON.stringify(project.name)}.`);
    assert(project.steps.length === 3, `Expected 3 steps, got ${project.steps.length}.`);
    assert(
      project.steps.map((step) => step.desktop.kind).join(',') === 'window,pointer,waitFor',
      `Unexpected step kinds: ${project.steps.map((step) => step.desktop.kind).join(',')}`,
    );
    assert(
      project.steps.every((step) => step.scene === FIXTURE_APP),
      'A projected step lost its application identity.',
    );
    assert(
      project.source?.redaction?.totalEntries === 3 &&
        project.source.redaction.executedEntries === 3 &&
        project.source.redaction.redactedEntries === 1 &&
        project.source.redaction.redactedActionIds.join(',') === 'a1',
      `Unexpected projected redaction report: ${JSON.stringify(project.source?.redaction)}`,
    );
    assert(
      manifest.source === 'desktop' && manifest.status === 'captured',
      `Unexpected run manifest: source ${manifest.source}, status ${manifest.status}.`,
    );
    assert(
      manifest.frames === projectedFrames.length && projectedFrameFiles.length === manifest.frames,
      'Projected frames do not match the run manifest.',
    );
    assert(
      existsSync(join(projectedDir, 'timeline.json')) &&
        existsSync(join(projectedDir, 'session.json')) &&
        existsSync(join(projectedDir, 'recording.json')),
      'A projected run artifact is missing.',
    );
    const fixtureFinal = fixture.state();
    assert(
      fixtureFinal.counter === 1,
      `Studio changed the fixture state: counter ${fixtureFinal.counter}.`,
    );
    const studioWindows = parseWindows(electron.pid).map((window) => window.title);
    assert(
      studioWindows.some((title) => title.includes('Journey Studio')),
      `No OS window titled Journey Studio: ${studioWindows.join(', ')}`,
    );

    const evidence = {
      generatedAt: new Date().toISOString(),
      evidenceKind:
        'live Windows desktop session started from the Electron control window with a loopback OpenAI-compatible scripted stub; real input, real capture, embedded Studio window',
      environment: {
        platform: process.platform,
        electron: electronBinary(),
        fixture: fixtureSource,
      },
      modelStub: {
        baseUrl: stub.baseUrl,
        requests: stub.requests,
      },
      shell: {
        controlStatus: finalStatus,
        recordToggle: true,
        windowsBeforeStudio: electronWindows,
        windowsWithStudio: studioWindows,
      },
      recording: {
        runId: rawRunId,
        outcome: session.outcome,
        actions: entries.map((entry) => ({
          kind: entry.action.kind,
          decision: entry.decision,
          result: entry.result,
          grounding: entry.grounding?.strategy ?? null,
        })),
        frames: recording.frames,
        frameFiles: frameFiles.length,
        timelineEvents: timeline.events.length,
        geometry: recording.geometry,
        fixtureState: fixtureAfter,
      },
      studio: {
        urlOrigin: new URL(studio.url()).origin,
        sessionsRow: rawRowText,
        editorHeading: 'Desktop session project (schema v2)',
        projectName: await nameInput.inputValue(),
        redactionReport: redactionText,
        stepScenes,
        projectedRunId,
        projected: {
          schemaVersion: project.schemaVersion,
          kind: project.kind,
          steps: project.steps.map((step) => ({
            kind: step.desktop.kind,
            scene: step.scene ?? null,
            description: step.description ?? null,
          })),
          frames: manifest.frames,
          presentation: project.presentation,
          redaction: project.source?.redaction ?? null,
        },
        fixtureUnchanged: fixtureFinal.counter === 1,
      },
      screenshots: ['control-window.png', 'studio-sessions.png', 'studio-editor.png'],
    };
    writeFileSync(join(outRoot, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    writeFileSync(join(outRoot, 'electron.stdout.txt'), stdout);
    writeFileSync(join(outRoot, 'electron.stderr.txt'), stderr);
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    process.stdout.write('\nPASS  M3 shell live recording and embedded Studio Open in Studio\n');
  } finally {
    try {
      fixture?.child.kill();
    } catch {
      // Already stopped.
    }
    try {
      await browser?.close();
    } catch {
      // Disconnect is best effort; the process kill below is the fallback.
    }
    if (electron !== undefined && electron.exitCode === null) {
      await Promise.race([exitPromise ?? sleep(1000), sleep(3000)]);
      if (electron.exitCode === null) {
        spawnSync('taskkill', ['/PID', String(electron.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
    stub?.server.close();
    await sleep(300);
  }
}

main().catch((error) => {
  console.error(
    `qualify-m3-shell: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exitCode = 1;
});
