/**
 * PNG decoding and pixel comparison for scripts/check-overlay-capture.mjs.
 * The captures are non-interlaced 8-bit PNGs from FFmpeg and System.Drawing.
 */
import { inflateSync } from 'node:zlib';

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode a non-interlaced 8-bit PNG into RGBA pixels for comparison. */
export function decodePng(png) {
  if (png.length < 8 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('The capture is not a PNG file.');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  const idat = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    if (offset + 12 + length > png.length) throw new Error('The PNG file is truncated.');
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const channelsByColorType = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const channels = channelsByColorType[colorType];
  if (channels === undefined) throw new Error(`Unsupported PNG color type ${colorType}.`);
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth ${bitDepth}.`);
  if (interlace !== 0) throw new Error('Interlaced PNG captures are not supported.');
  if (width <= 0 || height <= 0) throw new Error('The PNG has no pixels.');
  if (idat.length === 0) throw new Error('The PNG has no image data.');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error('Unexpected PNG scanline layout.');
  const rgba = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const row = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const value = raw[rowStart + 1 + i];
      const left = i >= channels ? row[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      let decoded;
      switch (filter) {
        case 0:
          decoded = value;
          break;
        case 1:
          decoded = value + left;
          break;
        case 2:
          decoded = value + up;
          break;
        case 3:
          decoded = value + ((left + up) >> 1);
          break;
        case 4:
          decoded = value + paeth(left, up, upLeft);
          break;
        default:
          throw new Error(`Unsupported PNG filter ${filter}.`);
      }
      row[i] = decoded & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      if (colorType === 6) {
        const source = x * 4;
        rgba[target] = row[source];
        rgba[target + 1] = row[source + 1];
        rgba[target + 2] = row[source + 2];
        rgba[target + 3] = row[source + 3];
      } else if (colorType === 2) {
        const source = x * 3;
        rgba[target] = row[source];
        rgba[target + 1] = row[source + 1];
        rgba[target + 2] = row[source + 2];
        rgba[target + 3] = 255;
      } else if (colorType === 4) {
        const source = x * 2;
        rgba[target] = row[source];
        rgba[target + 1] = row[source];
        rgba[target + 2] = row[source];
        rgba[target + 3] = row[source + 1];
      } else {
        rgba[target] = row[x];
        rgba[target + 1] = row[x];
        rgba[target + 2] = row[x];
        rgba[target + 3] = 255;
      }
    }
    previous = row;
  }
  return { width, height, data: rgba };
}

function formatRect(rect) {
  return `${rect.x},${rect.y},${rect.width}x${rect.height}`;
}

/** Map a physical screen rectangle into a capture frame's pixel coordinates. */
export function overlayRegion(capture, rect) {
  const { bounds, frame, image } = capture;
  if (image.width !== frame.width || image.height !== frame.height) {
    throw new Error(
      `The ${capture.method} frame is ${image.width}x${image.height}, but the helper reported ${frame.width}x${frame.height}.`,
    );
  }
  if (bounds === undefined || bounds === null) {
    throw new Error(`The ${capture.method} capture reported no screen bounds.`);
  }
  const left = rect.x - bounds.x;
  const top = rect.y - bounds.y;
  const right = rect.x + rect.width - bounds.x;
  const bottom = rect.y + rect.height - bounds.y;
  if (left < 0 || top < 0 || right > bounds.width || bottom > bounds.height) {
    throw new Error(
      `The overlay rectangle ${formatRect(rect)} is outside the ${capture.method} capture bounds ${formatRect(bounds)}.`,
    );
  }
  const scaleX = frame.width / bounds.width;
  const scaleY = frame.height / bounds.height;
  const regionLeft = Math.max(0, Math.round(left * scaleX));
  const regionTop = Math.max(0, Math.round(top * scaleY));
  const regionRight = Math.min(image.width, Math.round(right * scaleX));
  const regionBottom = Math.min(image.height, Math.round(bottom * scaleY));
  return {
    left: regionLeft,
    top: regionTop,
    width: Math.max(1, regionRight - regionLeft),
    height: Math.max(1, regionBottom - regionTop),
  };
}

/** Count pixels in the overlay rectangle that are not the exact backdrop magenta. */
export function countNonMagenta(capture, rect) {
  const region = overlayRegion(capture, rect);
  const { image } = capture;
  let count = 0;
  for (let y = 0; y < region.height; y++) {
    for (let x = 0; x < region.width; x++) {
      const index = ((region.top + y) * image.width + (region.left + x)) * 4;
      if (
        image.data[index] !== 255 ||
        image.data[index + 1] !== 0 ||
        image.data[index + 2] !== 255
      ) {
        count += 1;
      }
    }
  }
  return count;
}

/** Count RGB differences inside the overlay rectangle between two captures. */
export function compareCaptures(baselineCapture, overlayCapture, rect) {
  const baseRegion = overlayRegion(baselineCapture, rect);
  const overRegion = overlayRegion(overlayCapture, rect);
  if (baseRegion.width !== overRegion.width || baseRegion.height !== overRegion.height) {
    throw new Error('The captures have different overlay region sizes.');
  }
  const base = baselineCapture.image;
  const over = overlayCapture.image;
  if (base.width !== over.width || base.height !== over.height) {
    throw new Error('The captures have different frame sizes.');
  }
  let changed = 0;
  for (let y = 0; y < baseRegion.height; y++) {
    for (let x = 0; x < baseRegion.width; x++) {
      const baseIndex = ((baseRegion.top + y) * base.width + (baseRegion.left + x)) * 4;
      const overIndex = ((overRegion.top + y) * over.width + (overRegion.left + x)) * 4;
      if (
        base.data[baseIndex] !== over.data[overIndex] ||
        base.data[baseIndex + 1] !== over.data[overIndex + 1] ||
        base.data[baseIndex + 2] !== over.data[overIndex + 2]
      ) {
        changed += 1;
      }
    }
  }
  return { pixels: baseRegion.width * baseRegion.height, changed };
}
