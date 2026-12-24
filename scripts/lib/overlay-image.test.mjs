import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { compareCaptures, countNonMagenta, decodePng, overlayRegion } from './overlay-image.mjs';

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  // The decoder does not validate CRCs, so zero placeholders keep the test short.
  return Buffer.concat([length, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
}

function makePng({ width, height, colorType, scanlines }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(scanlines))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function captureFromPixels(width, height, colors) {
  const data = Buffer.alloc(width * height * 4);
  colors.forEach(([red, green, blue], index) => {
    data[index * 4] = red;
    data[index * 4 + 1] = green;
    data[index * 4 + 2] = blue;
    data[index * 4 + 3] = 255;
  });
  return {
    method: 'gdi',
    bounds: { x: 0, y: 0, width, height },
    frame: { width, height },
    image: { width, height, data },
  };
}

describe('decodePng', () => {
  it('decodes RGB and RGBA scanlines with PNG filters', () => {
    const rgb = makePng({
      width: 2,
      height: 1,
      colorType: 2,
      scanlines: [Buffer.from([0, 255, 0, 255, 0, 0, 0])],
    });
    expect([...decodePng(rgb).data]).toEqual([255, 0, 255, 255, 0, 0, 0, 255]);

    // Sub filter: the second pixel stores its difference from the first.
    const rgba = makePng({
      width: 2,
      height: 1,
      colorType: 6,
      scanlines: [Buffer.from([1, 10, 20, 30, 255, 5, 5, 5, 0])],
    });
    expect([...decodePng(rgba).data]).toEqual([10, 20, 30, 255, 15, 25, 35, 255]);
  });
});

describe('overlay region comparison', () => {
  it('maps a physical rectangle into a downscaled capture frame', () => {
    const capture = captureFromPixels(
      4,
      3,
      Array.from({ length: 12 }, () => [0, 0, 0]),
    );
    capture.bounds = { x: -1920, y: 0, width: 8, height: 6 };
    expect(overlayRegion(capture, { x: -1918, y: 2, width: 4, height: 2 })).toEqual({
      left: 1,
      top: 1,
      width: 2,
      height: 1,
    });
  });

  it('counts non-magenta pixels and differences inside the rectangle', () => {
    const magenta = [255, 0, 255];
    const dark = [10, 20, 30];
    const baseline = captureFromPixels(
      4,
      2,
      Array.from({ length: 8 }, () => magenta),
    );
    const overlay = captureFromPixels(4, 2, [
      magenta,
      magenta,
      dark,
      magenta,
      magenta,
      magenta,
      magenta,
      magenta,
    ]);
    const rect = { x: 1, y: 0, width: 2, height: 2 };

    expect(countNonMagenta(baseline, rect)).toBe(0);
    expect(countNonMagenta(overlay, rect)).toBe(1);
    expect(compareCaptures(baseline, overlay, rect)).toEqual({ pixels: 4, changed: 1 });
    expect(compareCaptures(baseline, baseline, rect)).toEqual({ pixels: 4, changed: 0 });
  });
});
