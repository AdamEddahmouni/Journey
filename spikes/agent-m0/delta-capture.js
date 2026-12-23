const { app, desktopCapturer } = require('electron');

const W = 1440;
const H = 900;

function grab() {
  const t0 = performance.now();
  return desktopCapturer
    .getSources({ types: ['screen'], thumbnailSize: { width: W, height: H } })
    .then((sources) => ({ image: sources[0].thumbnail, ms: performance.now() - t0 }));
}

function diffTiles(a, b, width, height, tile = 32) {
  let changed = 0;
  let total = 0;
  for (let ty = 0; ty < Math.floor(height / tile); ty++) {
    for (let tx = 0; tx < Math.floor(width / tile); tx++) {
      total++;
      let same = true;
      for (let y = 0; y < tile && same; y++) {
        const row = ((ty * tile + y) * width + tx * tile) * 4;
        if (a.compare(b, row, row, tile * 4) !== 0) same = false;
      }
      if (!same) changed++;
    }
  }
  return { total, changed };
}

app.whenReady().then(async () => {
  const a = await grab();
  await new Promise((resolve) => setTimeout(resolve, 800));
  const b = await grab();
  const size = a.image.getSize();
  const { total, changed } = diffTiles(
    a.image.toBitmap(),
    b.image.toBitmap(),
    size.width,
    size.height,
  );
  console.log(
    JSON.stringify({
      size,
      captureMs: [Math.round(a.ms), Math.round(b.ms)],
      tiles: total,
      changed,
      changedPercent: +((changed / total) * 100).toFixed(2),
      fullFrameBytes: size.width * size.height * 4,
    }),
  );
  app.quit();
});
