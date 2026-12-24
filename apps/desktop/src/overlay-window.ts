import { BrowserWindow } from 'electron';
import { OVERLAY_HEIGHT, OVERLAY_WIDTH, overlayBounds, type WorkArea } from './overlay-geometry.js';

export interface OverlayWindowInput {
  preload: string;
  renderer: string;
  protect: boolean;
  workArea: WorkArea;
}

/** Window flags and web preferences shared by the shipping overlay and its capture control. */
export function overlayWindowOptions(preload: string): Electron.BrowserWindowConstructorOptions {
  return {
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
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      // ESM preload scripts cannot run in a sandboxed renderer.
      sandbox: false,
    },
  };
}

/**
 * Creates the overlay window at the bottom-right of the primary work area.
 * `protect` keeps it out of screen capture for the shipping shell; the capture
 * exclusion check passes false for its unprotected positive control.
 */
export function createOverlayWindow(input: OverlayWindowInput): BrowserWindow {
  const window = new BrowserWindow(overlayWindowOptions(input.preload));
  window.setIgnoreMouseEvents(true, { forward: true });
  window.setContentProtection(input.protect);
  window.setAlwaysOnTop(true, 'screen-saver');
  const bounds = overlayBounds(input.workArea);
  window.setPosition(bounds.x, bounds.y);
  void window
    .loadFile(input.renderer, { query: { surface: 'overlay' } })
    .catch((error: unknown) => {
      console.error('Failed to load the overlay renderer.', error);
    });
  return window;
}
