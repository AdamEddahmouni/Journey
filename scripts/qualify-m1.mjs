#!/usr/bin/env node
/**
 * Live Windows qualifications for the desktop agent M1 milestone.
 *
 * Compiles and runs a disposable WinForms fixture, drives the built Journey
 * Desktop shell in scripted qualification mode, and records session journals,
 * event logs, UI Automation evidence and fixture state under
 * artifacts/agent-m1/. Five tasks cover typing, element clicks, scrolling,
 * double-click, drag and waitFor; the remaining cases cover confirmation
 * allow/deny, the busy error and every stop trigger.
 *
 * Usage: node scripts/qualify-m1.mjs [--skip-build] [--only SUBSTRING]
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'artifacts', 'agent-m1');
const sessionsDir = join(outRoot, 'sessions');
const fixtureExe = join(outRoot, 'fixture', 'journey-fixture.exe');
const fixtureSource = join(root, 'tests', 'fixtures', 'desktop', 'fixture.cs');
const uiHelper = join(root, 'scripts', 'lib', 'm1-ui.ps1');
const desktopDir = join(root, 'apps', 'desktop');

const FIXTURE_APP = 'journey-fixture.exe';
const FIXTURE_TITLE = 'Journey M1 Fixture';

const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');
const onlyIndex = args.indexOf('--only');
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;

function log(message) {
  process.stdout.write(`${message}\n`);
}

function sleep(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

function readEvents(dir) {
  const path = join(dir, 'events.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

async function waitForEvent(dir, predicate, label, timeoutMs = 25_000) {
  return waitForCondition(() => readEvents(dir).find(predicate), timeoutMs, label, 120);
}

function psAction(action, params = {}) {
  const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', uiHelper, '-Action', action];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      psArgs.push(`-${key}`, String(value));
    }
  }
  const result = spawnSync('powershell.exe', psArgs, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  const stdout = (result.stdout ?? '').replace(/^\uFEFF/, '').trim();
  if (result.status !== 0 && stdout.length === 0) {
    throw new Error(`m1-ui ${action} failed: ${result.stderr ?? 'no stderr'}`);
  }
  if (stdout.length === 0) {
    throw new Error(`m1-ui ${action} returned no JSON: ${result.stderr ?? ''}`);
  }
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(
      `m1-ui ${action} returned invalid JSON (${error.message}): ${stdout.slice(0, 500)}`,
      {
        cause: error,
      },
    );
  }
}

function windowsOf(pid) {
  return psAction('windows', { ProcessId: pid }).windows ?? [];
}

function buildFixture() {
  const candidates = [
    'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe',
  ];
  const csc = candidates.find((path) => existsSync(path));
  if (!csc) throw new Error('csc.exe was not found in the .NET Framework directories.');
  mkdirSync(dirname(fixtureExe), { recursive: true });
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

function buildDesktop() {
  const command = 'pnpm --filter @journey/core build && pnpm --filter @journey/desktop build';
  const result = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Desktop build failed with status ${result.status}`);
}

function electronBinary() {
  const requireFromDesktop = createRequire(join(desktopDir, 'package.json'));
  const binary = requireFromDesktop('electron');
  if (typeof binary !== 'string' || !existsSync(binary)) {
    throw new Error('The Electron binary is not installed for @journey/desktop.');
  }
  return binary;
}

async function startFixture(dir) {
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'fixture-state.json');
  const layoutPath = join(dir, 'fixture-layout.json');
  rmSync(statePath, { force: true });
  rmSync(layoutPath, { force: true });
  const child = spawn(fixtureExe, ['--state', statePath, '--layout', layoutPath], {
    cwd: root,
    stdio: 'ignore',
  });
  child.on('error', () => undefined);
  try {
    await waitForCondition(
      () => existsSync(layoutPath) && existsSync(statePath),
      8000,
      'fixture layout and state files',
    );
    const layout = readJson(layoutPath);
    let physical;
    await waitForCondition(
      () => {
        physical = windowsOf(child.pid).find((window) => window.title === FIXTURE_TITLE);
        return physical !== undefined;
      },
      8000,
      'fixture window',
      120,
    );
    await sleep(250);
    return {
      child,
      statePath,
      layoutPath,
      layout,
      physical,
      state: () => readJson(statePath),
      element: (role, name) => ({ app: FIXTURE_APP, role, name }),
    };
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function stopFixture(fixture) {
  try {
    fixture.child.kill();
  } catch {
    // Already stopped.
  }
  await sleep(250);
}

function physicalCenter(fixture, box) {
  const scaleX = fixture.physical.width / fixture.layout.window.width;
  const scaleY = fixture.physical.height / fixture.layout.window.height;
  return {
    x: Math.round(
      fixture.physical.x + (box.x - fixture.layout.window.x) * scaleX + (box.width * scaleX) / 2,
    ),
    y: Math.round(
      fixture.physical.y + (box.y - fixture.layout.window.y) * scaleY + (box.height * scaleY) / 2,
    ),
  };
}

const focusAction = {
  kind: 'window',
  id: 'focus',
  operation: 'focus',
  app: FIXTURE_APP,
  titleMatch: FIXTURE_TITLE,
};

function clickIncrement() {
  return {
    kind: 'pointer',
    id: 'increment',
    gesture: {
      type: 'click',
      element: { app: FIXTURE_APP, role: 'Button', name: 'Increment counter' },
    },
  };
}

function waitNever(id = 'wait-never') {
  return {
    kind: 'waitFor',
    id,
    condition: { type: 'element', app: FIXTURE_APP, name: 'Never appears', role: 'text' },
    timeoutMs: 15_000,
  };
}

async function runElectron(sessionDir, spec) {
  const scriptPath = join(sessionDir, 'script.json');
  writeFileSync(scriptPath, `${JSON.stringify(spec.script, null, 2)}\n`, 'utf8');
  const maxActions = spec.maxActions ?? 20;
  const child = spawn(
    electronBinary(),
    [
      desktopDir,
      '--qualify-script',
      scriptPath,
      '--qualify-out',
      sessionDir,
      '--qualify-max-actions',
      String(maxActions),
      '--qualify-instruction',
      spec.instruction ?? 'Complete the qualification task.',
    ],
    {
      cwd: root,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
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
  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal, at: Date.now() }));
    child.once('error', (error) =>
      resolveExit({ code: null, signal: null, error: String(error), at: Date.now() }),
    );
  });
  const context = {
    child,
    pid: child.pid,
    dir: sessionDir,
    scriptPath,
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
  try {
    const duringResult = spec.during ? await spec.during(context) : undefined;
    const exit = await withTimeout(
      exitPromise,
      spec.timeoutMs ?? 50_000,
      `qualification ${spec.name}`,
    );
    writeFileSync(join(sessionDir, 'electron.stdout.txt'), stdout, 'utf8');
    writeFileSync(join(sessionDir, 'electron.stderr.txt'), stderr, 'utf8');
    const sessionPath = join(sessionDir, 'session.json');
    const errorPath = join(sessionDir, 'error.json');
    return {
      exit,
      events: readEvents(sessionDir),
      session: existsSync(sessionPath) ? readJson(sessionPath) : undefined,
      error: existsSync(errorPath) ? readJson(errorPath) : undefined,
      stdout,
      stderr,
      duringResult,
    };
  } catch (error) {
    try {
      child.kill();
    } catch {
      // Already stopped.
    }
    await Promise.race([exitPromise, sleep(2000)]);
    writeFileSync(join(sessionDir, 'electron.stdout.txt'), stdout, 'utf8');
    writeFileSync(join(sessionDir, 'electron.stderr.txt'), stderr, 'utf8');
    throw error;
  }
}

async function electronWindow(pid, kind) {
  let found;
  await waitForCondition(
    () => {
      const candidates = windowsOf(pid).filter((window) =>
        window.title.includes('Journey Desktop'),
      );
      if (candidates.length === 0) return false;
      if (kind === 'overlay') {
        // The overlay is the shorter bottom-right window; the control window
        // is taller and placed at the top.
        candidates.sort((a, b) => a.height - b.height);
        found = candidates.find((window) => window.height <= 900) ?? candidates[0];
      } else {
        candidates.sort((a, b) => b.height - a.height);
        found = candidates.find((window) => window.height > 900) ?? candidates[0];
      }
      return found !== undefined;
    },
    12_000,
    `${kind} window`,
    150,
  );
  return found.hwnd;
}

async function waitForUiElement(hwnd, name, role, timeoutMs = 8000) {
  let lastElements;
  await waitForCondition(
    () => {
      const result = psAction('elements', { Hwnd: hwnd });
      lastElements = result.elements ?? [];
      return lastElements.some(
        (element) => element.name === name && (!role || element.role === role),
      );
    },
    timeoutMs,
    `UI element "${name}"`,
    200,
  );
  return lastElements;
}

async function invokeInWindow(pid, kind, name) {
  const hwnd = await electronWindow(pid, kind);
  await waitForUiElement(hwnd, name, 'Button');
  const result = psAction('invoke', { Hwnd: hwnd, Name: name });
  assert(result.invoked === true, `Could not invoke "${name}".`);
  return hwnd;
}

function actionEntries(session) {
  return (session?.entries ?? []).filter((entry) => 'action' in entry);
}

function assertCompletedSession(run, expectedEntries) {
  assert(run.error === undefined, `Qualification error: ${JSON.stringify(run.error)}`);
  assert(run.exit.code === 0, `Electron exited with ${run.exit.code}: ${run.stderr}`);
  assert(run.session !== undefined, 'session.json was not written.');
  assert(
    run.session.outcome === 'completed',
    `Session outcome was ${run.session.outcome}: ${run.session.outcomeDetail ?? ''}`,
  );
  const entries = actionEntries(run.session);
  assert(
    entries.length === expectedEntries,
    `Expected ${expectedEntries} action entries, got ${entries.length}.`,
  );
  assert(
    entries.every((entry) => entry.result === 'executed'),
    `Not all entries executed: ${entries.map((entry) => entry.result).join(', ')}`,
  );
  return entries;
}

function assertNoDuplicateStop(run) {
  const stops = run.events.filter((event) => event.event === 'stop');
  assert(stops.length === 1, `Expected one stop event, got ${stops.length}.`);
  return stops[0];
}

async function waitForActiveWait(dir) {
  return waitForEvent(
    dir,
    (event) =>
      event.event === 'status' &&
      event.state === 'acting' &&
      typeof event.caption === 'string' &&
      event.caption.includes('Running waitFor'),
    'waitFor to start',
  );
}

async function runFixtureCase(name, build) {
  const dir = join(sessionsDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const fixture = await startFixture(join(dir, 'fixture'));
  try {
    return await build({ dir, fixture });
  } finally {
    await stopFixture(fixture);
  }
}

const checks = [];
function addCheck(name, fn) {
  if (only !== undefined && !name.includes(only)) return;
  checks.push({ name, fn });
}

// --- Five scripted desktop tasks ------------------------------------------------

addCheck('task-1-type-and-apply', () =>
  runFixtureCase('task-1-type-and-apply', async ({ dir, fixture }) => {
    const run = await runElectron(dir, {
      name: 'task-1-type-and-apply',
      instruction: 'Type Ada into the name field and apply it.',
      maxActions: 12,
      script: [
        focusAction,
        {
          kind: 'pointer',
          id: 'click-name',
          gesture: { type: 'click', element: fixture.element('Edit', 'Name field') },
        },
        { kind: 'keys', id: 'type-name', input: { type: 'text', text: 'Ada' } },
        {
          kind: 'pointer',
          id: 'click-apply',
          gesture: { type: 'click', element: fixture.element('Button', 'Apply name') },
        },
        {
          kind: 'waitFor',
          id: 'wait-applied',
          condition: { type: 'element', app: FIXTURE_APP, name: 'Name applied: Ada', role: 'text' },
          timeoutMs: 3000,
        },
      ],
    });
    const entries = assertCompletedSession(run, 5);
    const state = fixture.state();
    assert(state.appliedName === 'Ada', `appliedName was ${JSON.stringify(state.appliedName)}.`);
    assert(state.status === 'Name applied: Ada', `status was ${JSON.stringify(state.status)}.`);
    assert(
      entries.filter((entry) => entry.grounding?.strategy === 'ax-exact').length >= 2,
      'Element clicks were not grounded with ax-exact evidence.',
    );
    const withAx = run.events.filter(
      (event) => event.event === 'proposal-request' && event.ax?.text?.includes('Name field'),
    );
    assert(withAx.length > 0, 'The UIA excerpt was not logged.');
    return { entries: entries.length, state, session: run.session.id };
  }),
);

addCheck('task-2-counter-clicks', () =>
  runFixtureCase('task-2-counter-clicks', async ({ dir, fixture }) => {
    const run = await runElectron(dir, {
      name: 'task-2-counter-clicks',
      instruction: 'Increment the counter twice.',
      maxActions: 12,
      script: [
        focusAction,
        clickIncrement(),
        clickIncrement(),
        {
          kind: 'waitFor',
          id: 'wait-counter',
          condition: { type: 'element', app: FIXTURE_APP, name: 'Counter: 2', role: 'text' },
          timeoutMs: 3000,
        },
      ],
    });
    const entries = assertCompletedSession(run, 4);
    const state = fixture.state();
    assert(state.counter === 2, `counter was ${state.counter}.`);
    assert(state.status === 'Counter: 2', `status was ${JSON.stringify(state.status)}.`);
    return { entries: entries.length, counter: state.counter };
  }),
);

addCheck('task-3-scroll-and-select', () =>
  runFixtureCase('task-3-scroll-and-select', async ({ dir, fixture }) => {
    const run = await runElectron(dir, {
      name: 'task-3-scroll-and-select',
      instruction: 'Scroll the items list and select Item 26.',
      maxActions: 12,
      script: [
        focusAction,
        {
          kind: 'pointer',
          id: 'scroll-list',
          gesture: {
            type: 'scroll',
            element: fixture.element('List', 'Items'),
            deltaX: 0,
            deltaY: -840,
          },
        },
        {
          kind: 'pointer',
          id: 'click-item',
          gesture: { type: 'click', element: fixture.element('ListItem', 'Item 26') },
        },
        {
          kind: 'waitFor',
          id: 'wait-selected',
          condition: { type: 'element', app: FIXTURE_APP, name: 'Selected: Item 26', role: 'text' },
          timeoutMs: 3000,
        },
      ],
    });
    const entries = assertCompletedSession(run, 4);
    const state = fixture.state();
    assert(
      state.selectedItem === 'Item 26',
      `selectedItem was ${JSON.stringify(state.selectedItem)}.`,
    );
    const scrollEntry = entries.find((entry) => entry.action.gesture?.type === 'scroll');
    assert(scrollEntry !== undefined, 'The scroll action was not journaled.');
    return { entries: entries.length, selectedItem: state.selectedItem };
  }),
);

addCheck('task-4-double-click', () =>
  runFixtureCase('task-4-double-click', async ({ dir, fixture }) => {
    const run = await runElectron(dir, {
      name: 'task-4-double-click',
      instruction: 'Double-click Item 05.',
      maxActions: 12,
      script: [
        focusAction,
        {
          kind: 'pointer',
          id: 'double-item',
          gesture: { type: 'doubleClick', element: fixture.element('ListItem', 'Item 05') },
        },
        {
          kind: 'waitFor',
          id: 'wait-double',
          condition: {
            type: 'element',
            app: FIXTURE_APP,
            name: 'Double-clicked: Item 05',
            role: 'text',
          },
          timeoutMs: 3000,
        },
      ],
    });
    const entries = assertCompletedSession(run, 3);
    const state = fixture.state();
    assert(
      state.doubleClickedItem === 'Item 05',
      `doubleClickedItem was ${JSON.stringify(state.doubleClickedItem)}.`,
    );
    const gestureEntry = entries.find((entry) => entry.action.gesture?.type === 'doubleClick');
    assert(gestureEntry !== undefined, 'The doubleClick action was not journaled.');
    return { entries: entries.length, doubleClickedItem: state.doubleClickedItem };
  }),
);

addCheck('task-5-drag-and-wait', () =>
  runFixtureCase('task-5-drag-and-wait', async ({ dir, fixture }) => {
    const from = physicalCenter(fixture, fixture.layout.dragSource);
    const to = physicalCenter(fixture, fixture.layout.dropTarget);
    const run = await runElectron(dir, {
      name: 'task-5-drag-and-wait',
      instruction: 'Drag the source tile onto the target, then run the delayed status.',
      maxActions: 12,
      script: [
        focusAction,
        {
          kind: 'pointer',
          id: 'drag-tile',
          gesture: { type: 'drag', from, to },
        },
        {
          kind: 'waitFor',
          id: 'wait-dropped',
          condition: { type: 'element', app: FIXTURE_APP, name: 'Dropped', role: 'text' },
          timeoutMs: 3000,
        },
        {
          kind: 'pointer',
          id: 'click-delayed',
          gesture: { type: 'click', element: fixture.element('Button', 'Run delayed status') },
        },
        {
          kind: 'waitFor',
          id: 'wait-finished',
          condition: { type: 'element', app: FIXTURE_APP, name: 'Finished', role: 'text' },
          timeoutMs: 5000,
        },
      ],
    });
    const entries = assertCompletedSession(run, 5);
    const state = fixture.state();
    assert(state.dropped === true, 'dropped was not true after the drag.');
    assert(state.finished === true, 'finished was not true after the wait.');
    assert(state.status === 'Finished', `status was ${JSON.stringify(state.status)}.`);
    const waitFinished = entries.find((entry) => entry.action.id === 'a5');
    assert(waitFinished?.result === 'executed', 'The waitFor entry did not execute.');
    return {
      entries: entries.length,
      dragFrom: from,
      dragTo: to,
      dropped: state.dropped,
      finished: state.finished,
    };
  }),
);

// --- Confirmation allow/deny and busy error -------------------------------------

const confirmDeleteScript = [
  focusAction,
  {
    kind: 'pointer',
    id: 'click-name',
    gesture: { type: 'click', element: { app: FIXTURE_APP, role: 'Edit', name: 'Name field' } },
  },
  { kind: 'keys', id: 'press-enter', input: { type: 'chord', chord: 'Enter' } },
];

addCheck('confirmation-allow-and-busy', () =>
  runFixtureCase('confirmation-allow-and-busy', async ({ dir, fixture }) => {
    let triggerAt = Date.now();
    const run = await runElectron(dir, {
      name: 'confirmation-allow-and-busy',
      instruction: 'Commit the delete confirmation.',
      maxActions: 10,
      script: confirmDeleteScript,
      during: async ({ pid }) => {
        await waitForEvent(
          dir,
          (event) =>
            event.event === 'pending' && Array.isArray(event.pending) && event.pending.length > 0,
          'pending confirmation',
        );
        const overlayHwnd = await electronWindow(pid, 'overlay');
        await waitForUiElement(overlayHwnd, 'Allow', 'Button');
        await waitForUiElement(overlayHwnd, 'Deny', 'Button');
        writeFileSync(
          join(dir, 'overlay-elements.json'),
          `${JSON.stringify(psAction('elements', { Hwnd: overlayHwnd }), null, 2)}\n`,
        );

        // A second start while the first run is active must return the busy error.
        const controlHwnd = await electronWindow(pid, 'control');
        await waitForUiElement(controlHwnd, 'Instruction', undefined);
        await waitForUiElement(controlHwnd, 'Start', 'Button');
        psAction('setvalue', { Hwnd: controlHwnd, Name: 'Instruction', Value: 'second run' });
        psAction('invoke', { Hwnd: controlHwnd, Name: 'Start' });
        await waitForEvent(
          dir,
          (event) => event.event === 'start-rejected' && event.reason === 'busy',
          'busy start rejection',
        );

        triggerAt = Date.now();
        psAction('invoke', { Hwnd: overlayHwnd, Name: 'Allow' });
      },
    });
    const entries = assertCompletedSession(run, 3);
    const state = fixture.state();
    assert(state.deleted === true, 'deleted was not true after Allow.');
    assert(state.status === 'Deleted', `status was ${JSON.stringify(state.status)}.`);
    const confirmEntry = entries.find((entry) => entry.action.input?.type === 'chord');
    assert(confirmEntry?.decision === 'confirm', 'The Enter action was not a confirmed action.');
    assert(confirmEntry?.result === 'executed', 'The confirmed Enter action did not execute.');
    assert(
      run.events.some((event) => event.event === 'start-rejected' && event.reason === 'busy'),
      'The busy start rejection was not logged.',
    );
    const pendingEvents = run.events.filter((event) => event.event === 'pending');
    assert(
      pendingEvents.length >= 2,
      'Pending confirmation was not logged to and from the overlay.',
    );
    const delayMs = Date.now() - triggerAt;
    return {
      entries: entries.length,
      deleted: state.deleted,
      busyLogged: true,
      allowToExitMs: delayMs,
    };
  }),
);

addCheck('confirmation-deny', () =>
  runFixtureCase('confirmation-deny', async ({ dir, fixture }) => {
    const run = await runElectron(dir, {
      name: 'confirmation-deny',
      instruction: 'Deny the delete confirmation.',
      maxActions: 10,
      script: confirmDeleteScript,
      during: async ({ pid }) => {
        await waitForEvent(
          dir,
          (event) =>
            event.event === 'pending' && Array.isArray(event.pending) && event.pending.length > 0,
          'pending confirmation',
        );
        const overlayHwnd = await electronWindow(pid, 'overlay');
        await waitForUiElement(overlayHwnd, 'Deny', 'Button');
        psAction('invoke', { Hwnd: overlayHwnd, Name: 'Deny' });
      },
    });
    assert(run.error === undefined, `Qualification error: ${JSON.stringify(run.error)}`);
    assert(run.exit.code === 0, `Electron exited with ${run.exit.code}: ${run.stderr}`);
    assert(run.session?.outcome === 'completed', `Session outcome was ${run.session?.outcome}.`);
    const state = fixture.state();
    assert(state.deleted === false, 'deleted was true after Deny.');
    const entries = actionEntries(run.session);
    assert(entries.length === 3, `Expected 3 action entries, got ${entries.length}.`);
    assert(
      entries[0].result === 'executed' && entries[1].result === 'executed',
      'The actions before the confirmation did not execute.',
    );
    const confirmEntry = entries.find((entry) => entry.action.input?.type === 'chord');
    assert(confirmEntry?.decision === 'confirm', 'The Enter action was not a confirmed action.');
    assert(confirmEntry?.result === 'refused', 'The denied Enter action was not refused.');
    const lastPending = run.events.filter((event) => event.event === 'pending').at(-1);
    assert(lastPending?.pending?.length === 0, 'The pending card was not cleared after Deny.');
    return { entries: entries.length, deleted: state.deleted };
  }),
);

// --- Stop triggers ---------------------------------------------------------------

function stopScript() {
  return [focusAction, waitNever(), clickIncrement()];
}

async function stopCase(name, trigger) {
  return runFixtureCase(name, async ({ dir, fixture }) => {
    let triggeredAt;
    const run = await runElectron(dir, {
      name,
      instruction: 'Wait for an element that never appears.',
      maxActions: 10,
      script: stopScript(),
      during: async ({ pid }) => {
        await waitForActiveWait(dir);
        await sleep(350);
        triggeredAt = Date.now();
        await trigger({ pid, dir, fixture });
      },
    });
    const stop = assertNoDuplicateStop(run);
    assert(
      run.error === undefined,
      `Qualification error during stop: ${JSON.stringify(run.error)}`,
    );
    assert(run.exit.code === 0, `Electron exited with ${run.exit.code}: ${run.stderr}`);
    assert(run.session !== undefined, 'session.json was not written after stop.');
    assert(run.session.outcome === 'stopped', `Session outcome was ${run.session.outcome}.`);
    const entries = actionEntries(run.session);
    assert(
      entries.length === 2,
      `Expected focus + cancelled waitFor, got ${entries.length} entries.`,
    );
    assert(entries[0].result === 'executed', 'Focus was not executed before the wait.');
    assert(entries[1].action.kind === 'waitFor', 'The second action was not waitFor.');
    assert(
      entries[1].result === 'cancelled',
      `waitFor result was ${entries[1].result}, expected cancelled.`,
    );
    const state = fixture.state();
    assert(state.counter === 0, 'The action after waitFor was dispatched after stop.');
    // Measure from the stop event itself to process exit; opening the tray menu
    // before the stop fires is harness setup, not stop latency.
    const stopAt = Date.parse(stop.at);
    const elapsed =
      Number.isFinite(stopAt) && run.exit.at !== undefined
        ? Math.max(0, run.exit.at - stopAt)
        : Date.now() - triggeredAt;
    assert(elapsed < 5000, `Stop took ${elapsed} ms.`);
    return {
      trigger: stop.trigger,
      outcome: run.session.outcome,
      outcomeDetail: run.session.outcomeDetail,
      entries: entries.map((entry) => `${entry.action.kind}:${entry.result}`),
      stopToExitMs: elapsed,
    };
  });
}

addCheck('stop-overlay', () =>
  stopCase('stop-overlay', async ({ pid }) => {
    await invokeInWindow(pid, 'overlay', 'Stop');
  }),
);

addCheck('stop-tray', () =>
  stopCase('stop-tray', async () => {
    const result = psAction('tray-stop');
    assert(result.stopped === true, 'The tray Stop agent menu item did not run.');
  }),
);

addCheck('stop-shortcut', () =>
  stopCase('stop-shortcut', async () => {
    psAction('keychord');
  }),
);

addCheck('stop-real-input', () =>
  stopCase('stop-real-input', async () => {
    // 'A' is injected keyboard input outside an agent action; the gate must
    // treat it as real input and stop the run.
    psAction('key', { Value: '65' });
  }),
);

addCheck('stop-double-escape', () =>
  stopCase('stop-double-escape', async () => {
    psAction('doubleescape');
  }),
);

addCheck('stop-double-escape-during-confirmation', () =>
  runFixtureCase('stop-double-escape-during-confirmation', async ({ dir, fixture }) => {
    const run = await runElectron(dir, {
      name: 'stop-double-escape-during-confirmation',
      instruction: 'Stop while a confirmation is pending.',
      maxActions: 10,
      script: confirmDeleteScript,
      during: async ({ pid }) => {
        await waitForEvent(
          dir,
          (event) =>
            event.event === 'pending' && Array.isArray(event.pending) && event.pending.length > 0,
          'pending confirmation',
        );
        const overlayHwnd = await electronWindow(pid, 'overlay');
        await waitForUiElement(overlayHwnd, 'Allow', 'Button');
        psAction('doubleescape');
      },
    });
    const stop = assertNoDuplicateStop(run);
    assert(
      run.error === undefined,
      `Qualification error during stop: ${JSON.stringify(run.error)}`,
    );
    assert(run.exit.code === 0, `Electron exited with ${run.exit.code}: ${run.stderr}`);
    assert(run.session?.outcome === 'stopped', `Session outcome was ${run.session?.outcome}.`);
    const state = fixture.state();
    assert(state.deleted === false, 'The delete action executed despite the stop.');
    const entries = actionEntries(run.session);
    assert(
      entries.every((entry) => entry.result !== 'executed' || entry.action.kind !== 'keys'),
      'The consequential action executed despite the stop.',
    );
    const lastPending = run.events.filter((event) => event.event === 'pending').at(-1);
    assert(lastPending?.pending?.length === 0, 'The pending card was not cleared after the stop.');
    return {
      trigger: stop.trigger,
      outcome: run.session.outcome,
      entries: entries.map((entry) => `${entry.action.kind}:${entry.result}`),
    };
  }),
);

// --- Run -------------------------------------------------------------------------

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('The M1 desktop qualification runs on Windows only.');
  }
  if (!skipBuild) {
    log('Building core and desktop…');
    buildDesktop();
  }
  log('Building disposable fixture…');
  buildFixture();
  rmSync(sessionsDir, { recursive: true, force: true });
  mkdirSync(sessionsDir, { recursive: true });

  const results = [];
  for (const check of checks) {
    const started = Date.now();
    try {
      const detail = await check.fn();
      results.push({ name: check.name, ok: true, detail, durationMs: Date.now() - started });
      log(`PASS  ${check.name}  ${JSON.stringify(detail)}`);
    } catch (error) {
      results.push({
        name: check.name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - started,
      });
      log(`FAIL  ${check.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const passed = results.filter((result) => result.ok).length;
  const failed = results.length - passed;
  const report = {
    generatedAt: new Date().toISOString(),
    host: process.platform,
    fixture: fixtureSource,
    checks: results,
    summary: { total: results.length, passed, failed },
  };
  mkdirSync(outRoot, { recursive: true });
  writeFileSync(join(outRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const lines = [
    '# Desktop agent M1 live qualification',
    '',
    `Generated: ${report.generatedAt}`,
    '',
    `Result: ${passed}/${results.length} checks passed${failed > 0 ? `, ${failed} failed` : ''}.`,
    '',
    '| Check | Result | Detail |',
    '| --- | --- | --- |',
    ...results.map((result) => {
      const detail = result.ok
        ? JSON.stringify(result.detail).replace(/\|/g, '\\|')
        : `ERROR: ${result.error}`.replace(/\|/g, '\\|');
      return `| ${result.name} | ${result.ok ? 'pass' : 'fail'} | ${detail} |`;
    }),
    '',
  ];
  writeFileSync(join(outRoot, 'report.md'), lines.join('\n'), 'utf8');
  log(`Summary: ${passed}/${results.length} checks passed. Report: artifacts/agent-m1/report.md`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(
    `qualify-m1: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exitCode = 1;
});
