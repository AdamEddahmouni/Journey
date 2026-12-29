import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from 'electron';
import {
  aiProviderConfigProblem,
  aiProviderFromEnv,
  createModelPlanner,
  createOpenAiCompatibleProvider,
  DesktopRecorder,
  InputArbiter,
  type AgentPlanner,
  type DesktopSurface,
  type ModelProvider,
} from '@journey/core';
import type { AgentSession } from '@journey/protocol';
import { startStudioServer, type StudioServerHandle } from '@journey/studio/server';
import { ConfirmationQueue } from './confirm.js';
import {
  DoubleEscapeDetector,
  SyntheticInputGate,
  startInputMonitor,
  type InputMonitor,
  type InputMonitorEvent,
} from './input-monitor.js';
import { createOverlayWindow } from './overlay-window.js';
import type { StartResult } from './preload.js';
import {
  createShellSurface,
  runDesktopSession,
  type SessionStatus,
  type ShellSurface,
} from './session.js';

const TOGGLE_SHORTCUT = 'CommandOrControl+Shift+Space';
const STOP_SHORTCUT = 'CommandOrControl+Alt+Shift+S';
const RUNS_DIR = process.env.JOURNEY_RUNS_DIR ?? join(process.cwd(), 'artifacts', 'runs');
const PROJECTS_DIR =
  process.env.JOURNEY_PROJECTS_DIR ?? join(process.cwd(), 'artifacts', 'projects');

type StopTrigger =
  'overlay' | 'control' | 'ipc' | 'tray' | 'shortcut' | 'real-input' | 'double-escape' | 'shutdown';

// A 16x16 Journey mark embedded as a PNG data URL, so the tray needs no asset file.
const TRAY_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAXElEQVR4nGNgwAN+FouJgjA+Ndg0mf8sFvuPA5sT0lyHRzMM11GiGbshBJxN2DtkaAZjvAagA5wGQKOKLAPAUUyxARR7gVqBSFk0UpyQqJKUifQO/syExTCC2RkASzrI3KRlt8gAAAAASUVORK5CYII=';

const confirmations = new ConfirmationQueue();
const syntheticGate = new SyntheticInputGate();
const doubleEscape = new DoubleEscapeDetector();

let overlay: BrowserWindow | null = null;
let control: BrowserWindow | null = null;
let tray: Tray | null = null;
let activeRun: AbortController | null = null;
let inputMonitor: InputMonitor | null = null;
let stopShortcutRegistered = false;
let lastPendingLog = '';
let studioServer: StudioServerHandle | null = null;
let studioWindow: BrowserWindow | null = null;
let studioOpening: Promise<void> | null = null;

interface QualificationOptions {
  script: string;
  out: string;
  maxActions: number;
  instruction: string;
}

interface QualificationLog {
  dir: string;
  eventsPath: string;
  script: string;
  instruction: string;
  maxActions: number;
}

let qualification: QualificationLog | null = null;

function argValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  return value === undefined || value.startsWith('--') ? undefined : value;
}

function qualificationOptionsFromArgs(argv: string[]): QualificationOptions | undefined {
  const script = argValue(argv, '--qualify-script');
  if (script === undefined) return undefined;
  const out = argValue(argv, '--qualify-out') ?? join('artifacts', 'agent-m1', 'qualification');
  const rawMax = argValue(argv, '--qualify-max-actions');
  const parsedMax = rawMax === undefined ? 20 : Number(rawMax);
  if (!Number.isInteger(parsedMax) || parsedMax < 1) {
    throw new Error(`--qualify-max-actions must be an integer >= 1, got "${rawMax ?? ''}".`);
  }
  return {
    script,
    out,
    maxActions: parsedMax,
    instruction: argValue(argv, '--qualify-instruction') ?? 'Complete the qualification task.',
  };
}

function logEvent(event: Record<string, unknown>): void {
  if (qualification === null) return;
  try {
    appendFileSync(
      qualification.eventsPath,
      `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`,
      'utf8',
    );
  } catch {
    // The qualification log is evidence, never a reason to fail the run.
  }
}

function rendererEntry(): string {
  return join(app.getAppPath(), 'src', 'renderer', 'index.html');
}

function preloadEntry(): string {
  return join(app.getAppPath(), 'dist', 'preload.mjs');
}

function rendererPreferences(): Electron.WebPreferences {
  return {
    preload: preloadEntry(),
    contextIsolation: true,
    nodeIntegration: false,
    // ESM preload scripts cannot run in a sandboxed renderer.
    sandbox: false,
  };
}

function loadControlRenderer(window: BrowserWindow): void {
  void window
    .loadFile(rendererEntry(), { query: { surface: 'control' } })
    .catch((error: unknown) => {
      console.error('Failed to load the control renderer.', error);
    });
}

function createControlWindow(
  showWindow = true,
  position?: { x: number; y: number },
): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 640,
    show: false,
    title: 'Journey Desktop',
    autoHideMenuBar: true,
    ...(position ?? {}),
    webPreferences: rendererPreferences(),
  });

  window.once('ready-to-show', () => {
    if (showWindow) window.show();
  });
  window.on('closed', () => {
    control = null;
  });

  loadControlRenderer(window);
  return window;
}

function createTray(): Tray {
  const instance = new Tray(nativeImage.createFromDataURL(TRAY_ICON));
  instance.setToolTip('Journey Desktop');
  instance.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show overlay', click: () => showOverlay() },
      { label: 'Hide overlay', click: () => overlay?.hide() },
      { type: 'separator' },
      { label: 'Open Studio', click: () => openStudio() },
      { label: 'Stop agent', click: () => stopAgent('tray') },
      { type: 'separator' },
      { label: 'Quit Journey Desktop', click: () => app.quit() },
    ]),
  );
  instance.on('click', () => {
    toggleOverlay();
  });
  return instance;
}

function showOverlay(): void {
  overlay?.showInactive();
}

/**
 * Open Studio inside the shell. The loopback server starts on first use with
 * an ephemeral port and its per-process session token; closing the Studio
 * window keeps the server for a quick reopen, and quit stops it with the app.
 */
function openStudio(): void {
  if (studioWindow !== null && !studioWindow.isDestroyed()) {
    studioWindow.show();
    studioWindow.focus();
    return;
  }
  if (studioOpening !== null) return;
  studioOpening = (async () => {
    if (studioServer === null) {
      studioServer = await startStudioServer({
        port: 0,
        host: '127.0.0.1',
        openBrowser: false,
        runsDir: RUNS_DIR,
        projectsDir: PROJECTS_DIR,
      });
      logEvent({ event: 'studio-server', url: studioServer.url });
    }
    const window = new BrowserWindow({
      width: 1440,
      height: 920,
      show: false,
      title: 'Journey Studio',
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    studioWindow = window;
    window.on('closed', () => {
      if (studioWindow === window) studioWindow = null;
    });
    window.once('ready-to-show', () => window.show());
    await window.loadURL(studioServer.url);
    logEvent({ event: 'studio-open', url: studioServer.url });
  })()
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('Could not open Studio.', error);
      logEvent({ event: 'studio-error', message });
    })
    .finally(() => {
      studioOpening = null;
    });
}

function toggleOverlay(): void {
  if (overlay === null) {
    return;
  }

  if (overlay.isVisible()) {
    overlay.hide();
  } else {
    overlay.showInactive();
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  }
}

function publishPending(): void {
  const pending = confirmations.pending();
  broadcast('agent:confirm', pending);
  const pendingJson = JSON.stringify(pending);
  if (pendingJson !== lastPendingLog) {
    lastPendingLog = pendingJson;
    logEvent({ event: 'pending', pending });
  }

  if (overlay === null || overlay.isDestroyed()) {
    return;
  }

  if (pending.length > 0) {
    // A confirmation card needs clicks, so the overlay stops being click-through.
    overlay.setIgnoreMouseEvents(false);
    overlay.showInactive();
  } else {
    overlay.setIgnoreMouseEvents(true, { forward: true });
  }
}

function publishStatus(status: SessionStatus): void {
  broadcast('agent:status', status);
  logEvent({ event: 'status', state: status.state, caption: status.caption });

  // The session registers a confirmation before it announces the wait, so the
  // card is already in the queue by the time this status arrives.
  if (status.state === 'waiting') {
    publishPending();
  }
}

function stopAgent(trigger: StopTrigger): void {
  const active = activeRun !== null;
  const pending = confirmations.pending().length;
  if (!active && pending === 0) {
    // Idle stop still dismisses the overlay, but is not a run stop event.
    overlay?.hide();
    return;
  }

  logEvent({ event: 'stop', trigger, active, pending });
  const run = activeRun;
  activeRun = null;
  run?.abort();
  confirmations.denyAll();
  publishPending();
  overlay?.hide();
}

function isModifierKey(vk: number): boolean {
  return (
    vk === 0x10 ||
    vk === 0x11 ||
    vk === 0x12 ||
    vk === 0x5b ||
    vk === 0x5c ||
    (vk >= 0xa0 && vk <= 0xa5)
  );
}

function handleInput(event: InputMonitorEvent): void {
  // Suppress only input from our own helper: injected events, plus synthetic
  // mouse moves while an action is active. Real keys, Escape and mouse buttons
  // pass through so they can stop an active pointer or keys action.
  if (syntheticGate.isSuppressed(event)) return;
  // The live qualification harness uses injected mouse input to open the tray
  // context menu. Ignore that injected mouse only in qualification mode so
  // the tray menu item itself is exercised; physical input and keyboard
  // (including the real-input stop check) still take over.
  if (qualification !== null && event.source === 'mouse' && event.injected) {
    logEvent({ event: 'input', ...event, action: 'qualification-mouse-ignored' });
    return;
  }
  if (activeRun === null) return;

  if (event.source === 'keyboard') {
    if (event.key === 'Escape') {
      if (doubleEscape.press()) {
        logEvent({ event: 'input', ...event, action: 'double-escape' });
        stopAgent('double-escape');
      } else {
        logEvent({ event: 'input', ...event, action: 'escape-single' });
      }
      return;
    }
    if (event.vk !== undefined && isModifierKey(event.vk)) return;
    if (event.ctrl === true && event.alt === true && event.shift === true && event.vk === 0x53) {
      // The shell's global shortcut; the monitor handles it too so synthetic
      // input and a failed registration cannot leave the shortcut dead.
      logEvent({ event: 'input', ...event, action: 'stop-shortcut' });
      stopAgent('shortcut');
      return;
    }
  }

  // A click on the overlay's confirmation card is answering the prompt, not
  // taking over the desktop. Double Escape still stops from this state.
  if (confirmations.pending().length > 0) {
    logEvent({ event: 'input', ...event, action: 'confirmation-answer' });
    return;
  }

  logEvent({ event: 'input', ...event, action: 'real-input' });
  stopAgent('real-input');
}

function wrapSurface(shell: ShellSurface): DesktopSurface {
  const base = shell.surface;
  const captureFrame = base.captureFrame;
  return {
    frontWindow: () => base.frontWindow(),
    listWindows: () => base.listWindows(),
    capture: () => base.capture(),
    ...(captureFrame === undefined ? {} : { captureFrame: () => captureFrame.call(base) }),
    perform: async (action, options) => {
      // Suppress only the helper's own input events while it acts. Real keys,
      // Escape and mouse buttons pass through and stop the run; double Escape
      // also stops an active pointer or keys action. Waiting actions never hold
      // the gate, so a person or a synthetic probe can still stop a long wait.
      const injects = action.kind === 'pointer' || action.kind === 'keys';
      if (injects) syntheticGate.enter();
      try {
        return await base.perform(action, options);
      } finally {
        if (injects) syntheticGate.leave();
      }
    },
  };
}

async function runManagedSession(input: {
  shell: ShellSurface;
  planner: AgentPlanner;
  instruction: string;
  signal: AbortSignal;
  arbiter: InputArbiter;
  maxActions?: number;
  vision?: ModelProvider;
  model: { provider: string; name: string };
  recorder?: DesktopRecorder | undefined;
}): Promise<AgentSession> {
  return runDesktopSession(
    {
      surface: wrapSurface(input.shell),
      planner: input.planner,
      confirmations,
      onStatus: publishStatus,
      ...(input.shell.ax === undefined ? {} : { ax: input.shell.ax }),
      ...(input.vision === undefined ? {} : { vision: input.vision }),
      ...(input.recorder === undefined ? {} : { recorder: input.recorder }),
      model: input.model,
    },
    input.instruction,
    {
      arbiter: input.arbiter,
      signal: input.signal,
      ...(input.maxActions === undefined ? {} : { maxActions: input.maxActions }),
    },
  );
}

function registerIpcHandlers(): void {
  ipcMain.on('studio:open', () => openStudio());

  ipcMain.handle(
    'agent:start',
    async (_event, instruction: unknown, rawOptions: unknown): Promise<StartResult> => {
      if (typeof instruction !== 'string' || instruction.trim().length === 0) {
        return { ok: false, error: 'The instruction must be a non-empty string.' };
      }
      if (instruction.length > 2000) {
        return { ok: false, error: 'The instruction must be at most 2000 characters.' };
      }
      let record = false;
      if (rawOptions !== undefined && rawOptions !== null) {
        if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
          return { ok: false, error: 'Start options must be an object.' };
        }
        const candidate = (rawOptions as { record?: unknown }).record;
        if (candidate !== undefined && typeof candidate !== 'boolean') {
          return { ok: false, error: 'The record option must be a boolean.' };
        }
        record = candidate === true;
      }
      if (activeRun !== null) {
        logEvent({ event: 'start-rejected', reason: 'busy' });
        return { ok: false, error: 'An agent run is already in progress.' };
      }

      const ai = aiProviderFromEnv();
      if (ai === undefined) {
        const problem = aiProviderConfigProblem();
        const error = problem
          ? `AI is not configured: ${problem}`
          : 'AI is not configured. Select a provider with JOURNEY_AI_PROVIDER or set JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL.';
        publishStatus({ state: 'stopped', caption: error });
        return { ok: false, error };
      }

      const controller = new AbortController();
      const arbiter = new InputArbiter();
      activeRun = controller;
      doubleEscape.reset();
      let shellSurface: ShellSurface | undefined;
      let recorder: DesktopRecorder | undefined;

      try {
        publishStatus({ state: 'planning', caption: 'Starting the agent…' });

        shellSurface = await createShellSurface();
        const surface = shellSurface.surface;
        const provider = createOpenAiCompatibleProvider({
          id: 'desktop',
          ai,
          // Native cloud adapters translate image parts; the provider spec controls vision.
          capabilities: { vision: true },
        });
        const planner = createModelPlanner(provider, { capture: () => surface.capture() });
        if (record) {
          recorder = new DesktopRecorder(surface, { outputDir: RUNS_DIR });
          logEvent({ event: 'recording-start', outputDir: RUNS_DIR });
        }

        const session = await runManagedSession({
          shell: shellSurface,
          planner,
          instruction: instruction.trim(),
          signal: controller.signal,
          arbiter,
          vision: provider,
          model: { provider: 'desktop', name: ai.model },
          ...(recorder === undefined ? {} : { recorder }),
        });
        const recordingError = recorder?.error();
        if (recordingError !== null && recordingError !== undefined) {
          const message = `Recording failed: ${recordingError.message}`;
          logEvent({ event: 'recording-error', message });
          publishStatus({ state: 'stopped', caption: message });
          return { ok: false, error: message };
        }
        if (recorder?.runDir !== null && recorder?.runDir !== undefined) {
          logEvent({
            event: 'recording-saved',
            runDir: recorder.runDir,
            sessionId: session.id,
            frames: recorder.frames.length,
            bytes: recorder.bytes(),
          });
        }
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // An aborted session already published its final stopped status.
        if (!controller.signal.aborted) {
          publishStatus({ state: 'stopped', caption: message });
        }
        return { ok: false, error: message };
      } finally {
        shellSurface?.dispose();
        if (activeRun === controller) {
          activeRun = null;
        }
      }
    },
  );

  ipcMain.handle('agent:confirm:request', async (_event, action: unknown, reasons: unknown) => {
    const reasonList: unknown[] = Array.isArray(reasons) ? reasons : [];
    const answer = confirmations.ask(
      action,
      reasonList.filter((reason): reason is string => typeof reason === 'string'),
    );

    publishPending();
    const allowed = await answer;
    publishPending();
    return allowed;
  });

  ipcMain.on('agent:confirm:respond', (_event, id: unknown, allowed: unknown) => {
    if (typeof id !== 'string' || typeof allowed !== 'boolean') {
      return;
    }

    if (confirmations.resolve(id, allowed)) {
      publishPending();
    }
  });

  ipcMain.on('agent:stop', (event) => {
    const trigger: StopTrigger =
      overlay !== null && !overlay.isDestroyed() && event.sender === overlay.webContents
        ? 'overlay'
        : control !== null && !control.isDestroyed() && event.sender === control.webContents
          ? 'control'
          : 'ipc';
    stopAgent(trigger);
  });
}

function setupQualificationLog(options: QualificationOptions): QualificationLog {
  const dir = resolve(options.out);
  mkdirSync(dir, { recursive: true });
  const log: QualificationLog = {
    dir,
    eventsPath: join(dir, 'events.jsonl'),
    script: resolve(options.script),
    instruction: options.instruction,
    maxActions: options.maxActions,
  };
  writeFileSync(log.eventsPath, '', 'utf8');
  qualification = log;
  lastPendingLog = '';
  logEvent({
    event: 'qualification-start',
    script: log.script,
    maxActions: log.maxActions,
    instruction: log.instruction,
  });
  return log;
}

async function runQualification(
  options: QualificationOptions,
  overlayReady: Promise<void>,
  monitorReady: Promise<void>,
): Promise<void> {
  const log = qualification ?? setupQualificationLog(options);
  const controller = new AbortController();
  let shellSurface: ShellSurface | undefined;

  try {
    const raw: unknown = JSON.parse(readFileSync(log.script, 'utf8'));
    if (!Array.isArray(raw)) {
      throw new Error('The qualification script must be a JSON array of proposed actions.');
    }
    const queue = [...raw];
    const planner: AgentPlanner = {
      propose: async (input, proposeOptions) => {
        logEvent({
          event: 'proposal-request',
          frontWindow: input.frontWindow ?? null,
          windowCount: input.windows.length,
          historyLength: input.history.length,
          repair: input.repair ?? null,
          ax: input.ax ?? null,
          aborted: Boolean(proposeOptions?.signal?.aborted),
        });
        return queue.shift();
      },
    };

    await overlayReady;
    await Promise.race([
      monitorReady,
      new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 1_500)),
    ]);

    const arbiter = new InputArbiter();
    activeRun = controller;
    doubleEscape.reset();

    shellSurface = await createShellSurface();
    logEvent({ event: 'session-start', instruction: log.instruction });
    const session = await runManagedSession({
      shell: shellSurface,
      planner,
      instruction: log.instruction,
      signal: controller.signal,
      arbiter,
      maxActions: log.maxActions,
      model: { provider: 'script', name: 'scripted' },
    });
    writeFileSync(join(log.dir, 'session.json'), `${JSON.stringify(session, null, 2)}\n`, 'utf8');
    logEvent({
      event: 'session-complete',
      outcome: session.outcome,
      outcomeDetail: session.outcomeDetail ?? null,
      entries: session.entries.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Qualification failed.', error);
    logEvent({ event: 'qualification-error', message });
    try {
      writeFileSync(
        join(log.dir, 'error.json'),
        `${JSON.stringify({ error: message }, null, 2)}\n`,
      );
    } catch {
      // Best-effort error artifact.
    }
  } finally {
    shellSurface?.dispose();
    if (activeRun === controller) activeRun = null;
    // Let the final status and event lines flush before the process exits.
    setTimeout(() => app.quit(), 250);
  }
}

void app.whenReady().then(async () => {
  let qualificationOptions: QualificationOptions | undefined;
  try {
    qualificationOptions = qualificationOptionsFromArgs(process.argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    app.quit();
    return;
  }
  if (qualificationOptions !== undefined) {
    // Expose the renderer DOM to UI Automation so the live qualification
    // harness can answer the real overlay confirmation cards and Stop button.
    app.setAccessibilitySupportEnabled(true);
    setupQualificationLog(qualificationOptions);
  }

  registerIpcHandlers();

  const overlayWindow = createOverlayWindow({
    preload: preloadEntry(),
    renderer: rendererEntry(),
    protect: true,
    workArea: screen.getPrimaryDisplay().workArea,
  });
  overlay = overlayWindow;
  let resolveOverlayReady!: () => void;
  const overlayReady = new Promise<void>((resolveReady) => {
    resolveOverlayReady = resolveReady;
  });
  overlayWindow.on('closed', () => {
    overlay = null;
  });
  overlayWindow.once('ready-to-show', () => {
    overlayWindow.showInactive();
    resolveOverlayReady();
  });

  // Place the control window beside the fixture during qualification so the
  // busy-start check can use its real Start form without covering the fixture.
  control =
    qualificationOptions === undefined
      ? createControlWindow()
      : createControlWindow(true, { x: 960, y: 0 });
  tray = createTray();

  if (!globalShortcut.register(TOGGLE_SHORTCUT, toggleOverlay)) {
    console.warn(`Could not register ${TOGGLE_SHORTCUT}; the tray still toggles the overlay.`);
  }
  stopShortcutRegistered = globalShortcut.register(STOP_SHORTCUT, () => stopAgent('shortcut'));
  if (!stopShortcutRegistered) {
    console.warn(
      `Could not register ${STOP_SHORTCUT}; the input monitor and overlay stop still work.`,
    );
    logEvent({ event: 'shortcut-registration-failed', shortcut: STOP_SHORTCUT });
  } else {
    logEvent({ event: 'shortcut-registered', shortcut: STOP_SHORTCUT });
  }

  let resolveMonitorReady!: () => void;
  const monitorReady = new Promise<void>((resolveReady) => {
    resolveMonitorReady = resolveReady;
  });
  startInputMonitor(handleInput, {
    onReady: () => {
      logEvent({ event: 'input-monitor-ready' });
      resolveMonitorReady();
    },
  })
    .then((monitor) => {
      inputMonitor = monitor;
    })
    .catch((error: unknown) => {
      console.warn('Could not start the input monitor.', error);
      logEvent({
        event: 'input-monitor-error',
        message: error instanceof Error ? error.message : String(error),
      });
      resolveMonitorReady();
    });

  if (qualificationOptions !== undefined) {
    void runQualification(qualificationOptions, overlayReady, monitorReady);
  }
});

app.on('activate', () => {
  if (control === null) {
    control = createControlWindow();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  if (activeRun !== null || confirmations.pending().length > 0) {
    stopAgent('shutdown');
  }
  activeRun = null;
  inputMonitor?.stop();
  inputMonitor = null;
  globalShortcut.unregisterAll();
  tray?.destroy();
  if (studioWindow !== null && !studioWindow.isDestroyed()) {
    studioWindow.destroy();
  }
  studioWindow = null;
  const server = studioServer;
  studioServer = null;
  if (server !== null) {
    void server.close().catch(() => {});
  }
});
