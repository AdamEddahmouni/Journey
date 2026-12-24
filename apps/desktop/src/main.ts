import { join } from 'node:path';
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
  aiProviderFromEnv,
  createModelPlanner,
  createOpenAiCompatibleProvider,
} from '@journey/core';
import { ConfirmationQueue } from './confirm.js';
import { createOverlayWindow } from './overlay-window.js';
import type { StartResult } from './preload.js';
import {
  createShellSurface,
  runDesktopSession,
  type SessionStatus,
  type ShellSurface,
} from './session.js';

const TOGGLE_SHORTCUT = 'CommandOrControl+Shift+Space';

// A 16x16 Journey mark embedded as a PNG data URL, so the tray needs no asset file.
const TRAY_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAXElEQVR4nGNgwAN+FouJgjA+Ndg0mf8sFvuPA5sT0lyHRzMM11GiGbshBJxN2DtkaAZjvAagA5wGQKOKLAPAUUyxARR7gVqBSFk0UpyQqJKUifQO/syExTCC2RkASzrI3KRlt8gAAAAASUVORK5CYII=';

const confirmations = new ConfirmationQueue();

let overlay: BrowserWindow | null = null;
let control: BrowserWindow | null = null;
let tray: Tray | null = null;
let activeRun: AbortController | null = null;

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

function createControlWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 640,
    show: false,
    title: 'Journey Desktop',
    autoHideMenuBar: true,
    webPreferences: rendererPreferences(),
  });

  window.once('ready-to-show', () => {
    window.show();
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
      { label: 'Stop agent', click: () => stopAgent() },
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

  // The session registers a confirmation before it announces the wait, so the
  // card is already in the queue by the time this status arrives.
  if (status.state === 'waiting') {
    publishPending();
  }
}

function stopAgent(): void {
  const run = activeRun;
  activeRun = null;
  run?.abort();
  confirmations.denyAll();
  publishPending();
  overlay?.hide();
}

function registerIpcHandlers(): void {
  ipcMain.handle('agent:start', async (_event, instruction: unknown): Promise<StartResult> => {
    if (typeof instruction !== 'string' || instruction.trim().length === 0) {
      return { ok: false, error: 'The instruction must be a non-empty string.' };
    }
    if (instruction.length > 2000) {
      return { ok: false, error: 'The instruction must be at most 2000 characters.' };
    }
    if (activeRun !== null) {
      return { ok: false, error: 'An agent run is already in progress.' };
    }

    const ai = aiProviderFromEnv();
    if (ai === undefined) {
      const error =
        'AI is not configured. Set JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL.';
      publishStatus({ state: 'stopped', caption: error });
      return { ok: false, error };
    }

    const controller = new AbortController();
    activeRun = controller;
    let shellSurface: ShellSurface | undefined;

    try {
      publishStatus({ state: 'planning', caption: 'Starting the agent…' });

      shellSurface = await createShellSurface();
      const provider = createOpenAiCompatibleProvider({ id: 'desktop', ai });
      const planner = createModelPlanner(provider);

      await runDesktopSession(
        {
          surface: shellSurface.surface,
          planner,
          confirmations,
          onStatus: publishStatus,
        },
        instruction.trim(),
        { signal: controller.signal },
      );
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
  });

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

  ipcMain.on('agent:stop', () => {
    stopAgent();
  });
}

void app.whenReady().then(() => {
  registerIpcHandlers();

  const overlayWindow = createOverlayWindow({
    preload: preloadEntry(),
    renderer: rendererEntry(),
    protect: true,
    workArea: screen.getPrimaryDisplay().workArea,
  });
  overlay = overlayWindow;
  overlayWindow.on('closed', () => {
    overlay = null;
  });
  overlayWindow.once('ready-to-show', () => {
    overlayWindow.showInactive();
  });

  control = createControlWindow();
  tray = createTray();

  if (!globalShortcut.register(TOGGLE_SHORTCUT, toggleOverlay)) {
    console.warn(`Could not register ${TOGGLE_SHORTCUT}; the tray still toggles the overlay.`);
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
  activeRun?.abort();
  activeRun = null;
  globalShortcut.unregisterAll();
  tray?.destroy();
});
