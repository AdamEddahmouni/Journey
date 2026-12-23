import { EventEmitter } from 'node:events';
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
import { ConfirmationQueue } from './confirm.js';

const TOGGLE_SHORTCUT = 'CommandOrControl+Shift+Space';
const OVERLAY_WIDTH = 420;
const OVERLAY_HEIGHT = 360;
const WINDOW_MARGIN = 24;

// A 16x16 Journey mark embedded as a PNG data URL, so the tray needs no asset file.
const TRAY_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAXElEQVR4nGNgwAN+FouJgjA+Ndg0mf8sFvuPA5sT0lyHRzMM11GiGbshBJxN2DtkaAZjvAagA5wGQKOKLAPAUUyxARR7gVqBSFk0UpyQqJKUifQO/syExTCC2RkASzrI3KRlt8gAAAAASUVORK5CYII=';

const confirmations = new ConfirmationQueue();

// Main-process extension point: the agent runtime can subscribe to 'stop'.
const agentEvents = new EventEmitter();

let overlay: BrowserWindow | null = null;
let control: BrowserWindow | null = null;
let tray: Tray | null = null;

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

function loadRenderer(window: BrowserWindow, surface: 'overlay' | 'control'): void {
  void window.loadFile(rendererEntry(), { query: { surface } }).catch((error: unknown) => {
    console.error(`Failed to load the ${surface} renderer.`, error);
  });
}

function createOverlayWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    show: false,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    webPreferences: rendererPreferences(),
  });

  // Click-through by default; publishPending() flips this while a card is waiting.
  window.setIgnoreMouseEvents(true, { forward: true });
  // Keep the overlay out of screen recordings and screenshots.
  window.setContentProtection(true);
  window.setAlwaysOnTop(true, 'screen-saver');

  const { workArea } = screen.getPrimaryDisplay();
  window.setPosition(
    workArea.x + workArea.width - OVERLAY_WIDTH - WINDOW_MARGIN,
    workArea.y + workArea.height - OVERLAY_HEIGHT - WINDOW_MARGIN,
  );

  window.on('closed', () => {
    overlay = null;
  });

  loadRenderer(window, 'overlay');
  return window;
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

  loadRenderer(window, 'control');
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

function stopAgent(): void {
  confirmations.denyAll();
  publishPending();
  overlay?.hide();
  agentEvents.emit('stop');
}

function registerIpcHandlers(): void {
  ipcMain.on('agent:status', (_event, caption: unknown) => {
    if (typeof caption !== 'string') {
      return;
    }
    broadcast('agent:status', caption);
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

  const overlayWindow = createOverlayWindow();
  overlay = overlayWindow;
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
  globalShortcut.unregisterAll();
  tray?.destroy();
});
