const { app, desktopCapturer } = require('electron');
const fs = require('node:fs');

app.whenReady().then(async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1920, height: 1080 },
  });
  fs.writeFileSync('capture-desktopcapturer.png', sources[0].thumbnail.toPNG());
  app.quit();
});
