import { readFileSync } from 'node:fs';

function readBmp(path) {
  const buf = readFileSync(path);
  const offset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const height = Math.abs(buf.readInt32LE(22));
  const bpp = buf.readUInt16LE(28);
  const rowSize = Math.ceil((width * bpp) / 32) * 4;
  return { buf, offset, width, height, bpp, rowSize };
}

const [a, b] = process.argv.slice(2).map(readBmp);
const bytesPerPixel = a.bpp / 8;
const tile = 32;
let changed = 0;
let total = 0;
for (let ty = 0; ty < Math.floor(a.height / tile); ty++) {
  for (let tx = 0; tx < Math.floor(a.width / tile); tx++) {
    total++;
    let same = true;
    for (let y = 0; y < tile && same; y++) {
      const rowOffset = a.offset + (ty * tile + y) * a.rowSize + tx * tile * bytesPerPixel;
      const sliceA = a.buf.subarray(rowOffset, rowOffset + tile * bytesPerPixel);
      const sliceB = b.buf.subarray(rowOffset, rowOffset + tile * bytesPerPixel);
      if (!sliceA.equals(sliceB)) same = false;
    }
    if (!same) changed++;
  }
}
const changedBytes = changed * tile * tile * bytesPerPixel;
console.log(
  JSON.stringify({
    width: a.width,
    height: a.height,
    bpp: a.bpp,
    tiles: total,
    changed,
    changedPercent: +((changed / total) * 100).toFixed(2),
    changedBytes,
    fullFrameBytes: a.width * a.height * bytesPerPixel,
    ratio: +((changedBytes / (a.width * a.height * bytesPerPixel)) * 100).toFixed(2),
  }),
);
