const { app, BrowserWindow, screen } = require('electron');

const startedAt = Date.now();

function createOverlay() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    x: 0,
    y: 0,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setContentProtection(process.env.PROTECT !== '0');
  if (process.env.SELF_CAPTURE) {
    win.once('ready-to-show', async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const image = await win.webContents.capturePage();
      require('node:fs').writeFileSync('overlay-self.png', image.toPNG());
      console.log('self-capture written');
    });
  }
  win.once('ready-to-show', () => console.log('startup-ms', Date.now() - startedAt));
  win.loadFile('overlay.html');
}

app.whenReady().then(createOverlay);
app.on('window-all-closed', () => app.quit());
