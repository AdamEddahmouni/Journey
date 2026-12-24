/**
 * Unprotected copy of the apps/desktop overlay, used as the positive control
 * for scripts/check-overlay-capture.mjs. It creates the same overlay window
 * through the built desktop shell's factory (same renderer, preload, flags and
 * placement), but with content protection off. Electron runs this file as its
 * main script.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, screen } from 'electron';
import { createOverlayWindow } from '../../apps/desktop/dist/overlay-window.js';

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(here, '..', '..', 'apps', 'desktop');

function createControlOverlay() {
  const window = createOverlayWindow({
    preload: join(desktopRoot, 'dist', 'preload.mjs'),
    renderer: join(desktopRoot, 'src', 'renderer', 'index.html'),
    protect: false,
    workArea: screen.getPrimaryDisplay().workArea,
  });
  window.once('ready-to-show', () => window.showInactive());
}

app.on('window-all-closed', () => app.quit());
void app
  .whenReady()
  .then(() => {
    createControlOverlay();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
