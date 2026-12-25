#!/usr/bin/env node
/**
 * Live Windows qualification for the M3 shell path.
 *
 * Drives the built Journey Desktop shell through its real control window:
 * enables the record toggle, starts a session against a loopback
 * OpenAI-compatible stub, performs scripted actions on the real Windows
 * fixture through the Windows surface, then opens the embedded Studio window,
 * uses its "Open in Studio" action to project and load the recording, edits and
 * saves the desktop project, and re-exports the projected run from stored
 * frames.
 *
 * The stub supplies deterministic proposals; every action is executed, every
 * frame is captured from the real screen, and the Electron control and Studio
 * windows are the shipping windows. Output is staged and promoted to
 * artifacts/m3/shell-live/ (gitignored) only after every check passes.
 *
 * Requires the built apps, ffprobe on PATH, and a desktop free of real input
 * and other foreground apps. The run aborts before start if another app holds
 * the foreground.
 *
 * Usage: node scripts/qualify-m3-shell.mjs [--skip-build]
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

/* global document, window */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const finalOutRoot = join(root, 'artifacts', 'm3', 'shell-live');
const outRoot = join(root, 'artifacts', 'm3', 'shell-live-staging');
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
const EDITED_NAME = 'Edited desktop shell flow';
const EDITED_SCENE = 'Fixture shell';
const EDITED_HOLD_MS = 1234;
const EDITED_PRESET = 'Landscape 720p (16:9)';
const EDITED_WIDTH = 1280;
const EDITED_HEIGHT = 720;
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

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function ffprobe(path) {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration,format_name,size:stream=codec_name,width,height,r_frame_rate,pix_fmt',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8' },
  );
  if (result.error) throw new Error(`ffprobe is required on PATH: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffprobe failed for ${path}: ${result.stderr}`);
  return JSON.parse(result.stdout);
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
    // A stray real click must never land in a person's app. Only our Electron
    // window or the fixture may own the foreground; otherwise stop before the
    // session starts. Then make the fixture foreground so the first journal
    // entry records its app instead of a transient Desktop transition.
    const foreground = runUiHelper('foreground');
    const foregroundProcess = String(foreground.process ?? '').toLowerCase();
    assert(
      foregroundProcess === 'electron' || foregroundProcess === 'journey-fixture',
      `Another app holds the foreground before start: ${foreground.process || 'unknown'} (${foreground.title || 'no title'}). Keep the desktop free and retry.`,
    );
    if (foregroundProcess !== 'journey-fixture') {
      foregroundFixture();
      await sleep(400);
      const focused = runUiHelper('foreground');
      assert(
        String(focused.process ?? '').toLowerCase() === 'journey-fixture',
        `The fixture did not take the foreground before start: ${focused.process || 'unknown'} (${focused.title || 'no title'}).`,
      );
    }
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

    // The projected run exists as soon as the session is opened in Studio.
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
    const initialTimeline = readJson(join(projectedDir, 'timeline.json'));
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
    assert(
      projectedFrames.every((frame) => frame.stepId !== undefined && frame.phase !== undefined),
      'Projected frames did not keep their step identity.',
    );
    const fixtureAfterOpen = fixture.state();
    assert(
      fixtureAfterOpen.counter === 1,
      `Opening the project in Studio changed the fixture state: counter ${fixtureAfterOpen.counter}.`,
    );
    const studioWindows = parseWindows(electron.pid).map((window) => window.title);
    assert(
      studioWindows.some((title) => title.includes('Journey Studio')),
      `No OS window titled Journey Studio: ${studioWindows.join(', ')}`,
    );

    // Edit the desktop project in the embedded Studio window, then save it.
    const holdInput = studio.getByLabel('Hold ms for desktop step 2');
    const sceneInput = studio.getByLabel('Scene for desktop step 1');
    const widthInput = studio.getByLabel('Presentation width');
    const heightInput = studio.getByLabel('Presentation height');
    assert(
      (await studio
        .getByText('Saving also updates the source run that Export re-exports.')
        .count()) === 1,
      'The editor did not show the source-run link note.',
    );
    await nameInput.fill(EDITED_NAME);
    await holdInput.fill(String(EDITED_HOLD_MS));
    await sceneInput.fill(EDITED_SCENE);
    await studio.getByLabel('Presentation preset').selectOption(EDITED_PRESET);
    await waitForCondition(
      async () =>
        Number(await widthInput.inputValue()) === EDITED_WIDTH &&
        Number(await heightInput.inputValue()) === EDITED_HEIGHT,
      10_000,
      '720p presentation preset in the editor',
      200,
    );
    const editedNameValue = await nameInput.inputValue();
    const editedHoldValue = Number(await holdInput.inputValue());
    const editedSceneValue = await sceneInput.inputValue();
    const editedWidthValue = Number(await widthInput.inputValue());
    const editedHeightValue = Number(await heightInput.inputValue());
    assert(
      editedNameValue === EDITED_NAME &&
        editedHoldValue === EDITED_HOLD_MS &&
        editedSceneValue === EDITED_SCENE &&
        editedWidthValue === EDITED_WIDTH &&
        editedHeightValue === EDITED_HEIGHT,
      `Editor did not keep the typed edits: ${JSON.stringify({
        name: editedNameValue,
        holdMs: editedHoldValue,
        scene: editedSceneValue,
        width: editedWidthValue,
        height: editedHeightValue,
      })}`,
    );
    await studio.getByRole('button', { name: 'Save desktop project' }).click();
    await studio.getByRole('button', { name: 'Update saved project' }).waitFor({ timeout: 15_000 });
    const savedProjectFile = await waitForCondition(
      () => {
        const files = readdirSync(projectsDir).filter((name) => name.endsWith('.journey.json'));
        return files.length === 1 ? join(projectsDir, files[0]) : undefined;
      },
      10_000,
      'saved desktop project file',
      200,
    );
    const savedProjectId = savedProjectFile
      .split(/[\\/]/)
      .pop()
      .replace(/\.journey\.json$/, '');
    const savedStored = readJson(savedProjectFile);
    const savedProject = savedStored.project;
    assert(
      savedProject.schemaVersion === 2 && savedProject.kind === 'desktop',
      `Saved project schema was ${savedProject.schemaVersion}/${savedProject.kind}.`,
    );
    assert(
      savedStored.runId === projectedRunId,
      `Saved project did not keep its run link: ${JSON.stringify(savedStored.runId)}`,
    );
    assert(
      savedProject.name === editedNameValue,
      `Saved project name was ${JSON.stringify(savedProject.name)}.`,
    );
    assert(
      savedProject.presentation.width === editedWidthValue &&
        savedProject.presentation.height === editedHeightValue,
      `Saved presentation did not persist: ${JSON.stringify(savedProject.presentation)}`,
    );
    assert(
      savedProject.steps.length === 3 &&
        savedProject.steps[0].scene === editedSceneValue &&
        savedProject.steps[1].holdMs === editedHoldValue &&
        savedProject.steps[2].scene === FIXTURE_APP,
      `Saved project edits did not persist: ${JSON.stringify(
        savedProject.steps.map((step) => ({ scene: step.scene, holdMs: step.holdMs })),
      )}`,
    );
    assert(
      savedProject.source?.redaction?.redactedEntries === 1,
      'Saved project lost the redaction report.',
    );
    const runProjectAfterSave = readJson(join(projectedDir, 'demo.journey.json'));
    const runTimelineAfterSave = readJson(join(projectedDir, 'timeline.json'));
    const runFramesAfterSave = readJson(join(projectedDir, 'frames.json'));
    assert(
      JSON.stringify(runProjectAfterSave) === JSON.stringify(savedProject),
      'Saving did not write the edited project into the source run.',
    );
    const gapAfterStep2 = project.steps[2].atMs - (project.steps[1].atMs + project.steps[1].holdMs);
    const expectedStep3AtMs = savedProject.steps[1].atMs + EDITED_HOLD_MS + gapAfterStep2;
    const expectedEndedAtMs = expectedStep3AtMs + savedProject.steps[2].holdMs + 300;
    assert(
      savedProject.steps[2].atMs === expectedStep3AtMs,
      `Edited hold did not shift the next step: ${savedProject.steps[2].atMs} vs ${expectedStep3AtMs}.`,
    );
    assert(
      runTimelineAfterSave.endedAtMs === expectedEndedAtMs &&
        runTimelineAfterSave.endedAtMs > initialTimeline.endedAtMs,
      `Run timeline was not rebuilt: ended ${runTimelineAfterSave.endedAtMs}, expected ${expectedEndedAtMs}, before ${initialTimeline.endedAtMs}.`,
    );
    assert(
      runTimelineAfterSave.events.some((event) => event.tMs === expectedStep3AtMs),
      'Run timeline has no event at the shifted last step.',
    );
    const savedStepsById = new Map(savedProject.steps.map((step) => [step.id, step]));
    assert(
      runFramesAfterSave.length === projectedFrames.length,
      `Run frames changed count: ${runFramesAfterSave.length} vs ${projectedFrames.length}.`,
    );
    for (const frame of runFramesAfterSave) {
      const step = savedStepsById.get(frame.stepId);
      assert(
        step !== undefined && (frame.phase === 'before' || frame.phase === 'after'),
        `Run frame lost its step identity: ${JSON.stringify(frame)}`,
      );
      const expectedTMs = step.atMs + (frame.phase === 'after' ? step.holdMs : 0);
      assert(
        frame.tMs === expectedTMs,
        `Run frame ${frame.file} kept a stale time: ${frame.tMs} vs ${expectedTMs}.`,
      );
    }
    assert(
      JSON.stringify(runFramesAfterSave) !== JSON.stringify(projectedFrames),
      'Saving did not re-time the source run frames.',
    );
    const savedPanel = studio.locator('section[aria-labelledby="saved-heading"]');
    const listedInSavedPanel = await waitForCondition(
      async () => (await savedPanel.getByText(editedNameValue, { exact: true }).count()) > 0,
      10_000,
      'saved project in the Saved projects panel',
      200,
    );
    await studio.screenshot({ path: join(outRoot, 'studio-saved.png') });
    await savedPanel.scrollIntoViewIfNeeded();
    await studio.waitForTimeout(200);
    await studio.screenshot({ path: join(outRoot, 'studio-saved-list.png') });

    // Re-export the projected run from the embedded Studio's Recent runs panel.
    const exportButton = studio.getByRole('button', { name: `Export run ${projectedRunId}` });
    await exportButton.waitFor({ timeout: 15_000 });
    await exportButton.click();
    const exportedManifest = await waitForCondition(
      async () => {
        const current = readJson(join(projectedDir, 'run.json'));
        if (current.status === 'completed' || current.status === 'failed') return current;
        const alerts = await studio.locator('[role="alert"]').allInnerTexts();
        if (alerts.length > 0) {
          throw new Error(`Studio reported an export error: ${alerts.join(' | ')}`);
        }
        return undefined;
      },
      120_000,
      'embedded Studio export completion',
      300,
    );
    assert(
      exportedManifest.status === 'completed',
      `Export manifest status was ${exportedManifest.status}: ${String(exportedManifest.error ?? '')}`,
    );
    assert(
      typeof exportedManifest.video === 'string' && /^export-.*\.mp4$/.test(exportedManifest.video),
      `Unexpected exported video name: ${String(exportedManifest.video)}`,
    );
    const exportedVideo = join(projectedDir, ...exportedManifest.video.split('/'));
    assert(existsSync(exportedVideo), 'The exported video file is missing.');
    assert(
      exportedManifest.source === 'desktop' && exportedManifest.sessionId === session.id,
      'The exported manifest lost its desktop source identity.',
    );
    assert(
      exportedManifest.output?.width === EDITED_WIDTH &&
        exportedManifest.output?.height === EDITED_HEIGHT &&
        exportedManifest.output?.fps === 30 &&
        exportedManifest.output.frames > 0,
      `Unexpected export output: ${JSON.stringify(exportedManifest.output)}`,
    );
    const probe = ffprobe(exportedVideo);
    const videoStream = (probe.streams ?? [])[0];
    assert(
      videoStream?.codec_name === 'h264' &&
        videoStream.width === EDITED_WIDTH &&
        videoStream.height === EDITED_HEIGHT &&
        videoStream.r_frame_rate === '30/1',
      `Unexpected ffprobe video stream: ${JSON.stringify(videoStream)}`,
    );
    const exportedDurationSeconds = Number(probe.format?.duration);
    assert(
      Number.isFinite(exportedDurationSeconds) && exportedDurationSeconds > 0.2,
      `Unexpected exported duration: ${String(probe.format?.duration)}`,
    );
    assert(
      exportedManifest.durationMs !== null &&
        Math.abs(exportedManifest.durationMs / 1000 - exportedDurationSeconds) < 0.5,
      `Manifest duration ${String(exportedManifest.durationMs)} ms disagrees with ffprobe ${String(probe.format?.duration)} s.`,
    );
    const videoElement = studio.locator('video[aria-label="Demonstration video"]');
    await videoElement.waitFor({ timeout: 20_000 });
    const videoSrc = await videoElement.getAttribute('src');
    assert(
      typeof videoSrc === 'string' && videoSrc.includes(projectedRunId),
      `The embedded Studio video element does not point at the projected run: ${String(videoSrc)}`,
    );
    const exportMetaText = await studio
      .locator('section[aria-labelledby="video-heading"]')
      .innerText();
    await videoElement.scrollIntoViewIfNeeded();
    await studio.waitForTimeout(400);
    await studio.screenshot({ path: join(outRoot, 'studio-export.png') });
    const framesAfterExport = readdirSync(join(projectedDir, 'frames')).sort();
    assert(
      framesAfterExport.length === projectedFrames.length,
      'Re-export changed the stored frame set.',
    );
    const sessionAfterExport = readJson(join(projectedDir, 'session.json'));
    assert(
      sessionAfterExport.entries.filter((entry) => 'action' in entry).length === 3,
      'Re-export changed the stored session journal.',
    );
    const fixtureFinal = fixture.state();
    assert(
      fixtureFinal.counter === 1 && fixtureFinal.status === 'Counter: 1',
      `Studio re-export changed the fixture state: ${JSON.stringify(fixtureFinal)}.`,
    );

    const evidence = {
      generatedAt: new Date().toISOString(),
      evidenceKind:
        'live Windows desktop session started from the Electron control window with a loopback OpenAI-compatible scripted stub; real input, real capture, embedded Studio edit, save into the source run and re-export of the saved edits',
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
        projectName: project.name,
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
        fixtureUnchangedAfterOpen: fixtureAfterOpen.counter === 1,
        edit: {
          name: editedNameValue,
          step1Scene: editedSceneValue,
          step2HoldMs: editedHoldValue,
          presentationPreset: EDITED_PRESET,
          presentationWidth: editedWidthValue,
          presentationHeight: editedHeightValue,
        },
        save: {
          projectId: savedProjectId,
          savedAt: savedStored.savedAt,
          runId: savedStored.runId ?? null,
          persisted: {
            schemaVersion: savedProject.schemaVersion,
            kind: savedProject.kind,
            name: savedProject.name,
            presentation: savedProject.presentation,
            steps: savedProject.steps.map((step) => ({
              scene: step.scene ?? null,
              holdMs: step.holdMs ?? null,
              atMs: step.atMs,
            })),
            redaction: savedProject.source?.redaction ?? null,
          },
          updatedRun: {
            projectMatchesSaved:
              JSON.stringify(runProjectAfterSave) === JSON.stringify(savedProject),
            timelineEndedAtMsBefore: initialTimeline.endedAtMs,
            timelineEndedAtMsAfter: runTimelineAfterSave.endedAtMs,
            step3AtMsBefore: project.steps[2].atMs,
            step3AtMsAfter: savedProject.steps[2].atMs,
            framesRetimed: runFramesAfterSave.length,
          },
          listedInSavedPanel,
        },
        export: {
          runId: projectedRunId,
          video: exportedManifest.video,
          bytes: statSync(exportedVideo).size,
          sha256: sha256(exportedVideo),
          manifest: {
            status: exportedManifest.status,
            source: exportedManifest.source,
            sessionId: exportedManifest.sessionId,
            durationMs: exportedManifest.durationMs,
            output: exportedManifest.output,
          },
          ffprobe: probe,
          videoSectionText: exportMetaText,
          videoSrc,
          storedFrames: framesAfterExport.length,
          fixtureUnchanged: fixtureFinal.counter === 1,
        },
      },
      screenshots: [
        'control-window.png',
        'studio-sessions.png',
        'studio-editor.png',
        'studio-saved.png',
        'studio-saved-list.png',
        'studio-export.png',
      ],
    };
    writeFileSync(join(outRoot, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    writeFileSync(join(outRoot, 'electron.stdout.txt'), stdout);
    writeFileSync(join(outRoot, 'electron.stderr.txt'), stderr);
    rmSync(finalOutRoot, { recursive: true, force: true });
    renameSync(outRoot, finalOutRoot);
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    process.stdout.write(
      `\nPASS  M3 shell live recording, embedded Studio Open in Studio, edit, save into source run and re-export\nEvidence: ${finalOutRoot}\n`,
    );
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
