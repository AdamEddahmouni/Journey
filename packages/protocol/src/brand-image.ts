/**
 * Brand logo image assets.
 *
 * A logo image is an embedded base64 data URL so a project stays portable
 * and local: the compositor never fetches a remote URL. Validation checks
 * the media type, base64 shape, byte budget, file signature, image headers
 * and dimensions before any renderer decodes the bytes. SVG is not accepted
 * because it can carry active content.
 */
import { z } from 'zod';

export const BRAND_LOGO_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type BrandLogoImageMimeType = (typeof BRAND_LOGO_IMAGE_MIME_TYPES)[number];

export const BRAND_LOGO_IMAGE_LIMITS = {
  /** Decoded bytes in one logo image. */
  maxBytes: 512 * 1024,
  /** Longest side in pixels. */
  maxDimension: 2_048,
  /** Total pixel count, which bounds decoded canvas memory. */
  maxPixels: 2_000_000,
} as const;

export interface BrandLogoImage {
  mimeType: BrandLogoImageMimeType;
  width: number;
  height: number;
  bytes: Uint8Array;
}

export type BrandLogoImageResult =
  { ok: true; image: BrandLogoImage } | { ok: false; error: string };

const DATA_URL_PATTERN = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64Value(character: string): number {
  return BASE64_ALPHABET.indexOf(character);
}

function decodeBase64(payload: string): Uint8Array {
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  const output = new Uint8Array((payload.length / 4) * 3 - padding);
  let written = 0;
  for (let index = 0; index < payload.length; index += 4) {
    const first = base64Value(payload[index]!);
    const second = base64Value(payload[index + 1]!);
    const third = payload[index + 2] === '=' ? 0 : base64Value(payload[index + 2]!);
    const fourth = payload[index + 3] === '=' ? 0 : base64Value(payload[index + 3]!);
    const bits = (first << 18) | (second << 12) | (third << 6) | fourth;
    if (written < output.length) output[written++] = (bits >> 16) & 0xff;
    if (written < output.length) output[written++] = (bits >> 8) & 0xff;
    if (written < output.length) output[written++] = bits & 0xff;
  }
  return output;
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function readUInt24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
}

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 33) return null;
  if (readUInt32BE(bytes, 8) !== 13) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  return { width: readUInt32BE(bytes, 16), height: readUInt32BE(bytes, 20) };
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return null;
  }
  let offset = 2;
  let size: { width: number; height: number } | null = null;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = readUInt16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (length < 7) return null;
      size = { height: readUInt16BE(bytes, offset + 3), width: readUInt16BE(bytes, offset + 5) };
      // Keep scanning only far enough to prove the headers are not malformed;
      // after SOS the entropy-coded data is opaque.
    }
    offset += length;
  }
  return size;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 20) return null;
  const riffSize = bytes[4]! | (bytes[5]! << 8) | (bytes[6]! << 16) | (bytes[7]! << 24);
  if (riffSize + 8 > bytes.length) return null;
  const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  const chunkSize = bytes[16]! | (bytes[17]! << 8) | (bytes[18]! << 16) | (bytes[19]! << 24);
  if (chunkSize < 5 || 20 + chunkSize > bytes.length) return null;
  if (fourcc === 'VP8X') {
    if (chunkSize < 10) return null;
    return { width: readUInt24LE(bytes, 24) + 1, height: readUInt24LE(bytes, 27) + 1 };
  }
  if (fourcc === 'VP8 ') {
    if (chunkSize < 10) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return {
      width: (bytes[26]! | (bytes[27]! << 8)) & 0x3fff,
      height: (bytes[28]! | (bytes[29]! << 8)) & 0x3fff,
    };
  }
  if (fourcc === 'VP8L') {
    if (chunkSize < 5 || bytes[20] !== 0x2f) return null;
    const bits = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function validateBytes(mimeType: BrandLogoImageMimeType, bytes: Uint8Array): BrandLogoImageResult {
  let detected: BrandLogoImageMimeType | null = null;
  let size: { width: number; height: number } | null = null;
  if (isPng(bytes)) {
    detected = 'image/png';
    size = pngSize(bytes);
  } else if (isJpeg(bytes)) {
    detected = 'image/jpeg';
    size = jpegSize(bytes);
  } else if (isWebp(bytes)) {
    detected = 'image/webp';
    size = webpSize(bytes);
  }
  if (!detected || !size) {
    return {
      ok: false,
      error: 'Logo image must be a complete PNG, JPEG or WebP file.',
    };
  }
  if (detected !== mimeType) {
    return {
      ok: false,
      error: `The logo data URL says ${mimeType}, but the file is ${detected}.`,
    };
  }
  const { width, height } = size;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    return { ok: false, error: 'Logo image has no usable width and height.' };
  }
  const { maxDimension, maxPixels } = BRAND_LOGO_IMAGE_LIMITS;
  if (width > maxDimension || height > maxDimension) {
    return {
      ok: false,
      error: `Logo image is ${width}x${height}px; each side must be at most ${maxDimension}px.`,
    };
  }
  if (width * height > maxPixels) {
    return {
      ok: false,
      error: `Logo image is ${width * height} pixels; use at most ${maxPixels.toLocaleString('en-US')} pixels.`,
    };
  }
  return { ok: true, image: { mimeType, width, height, bytes } };
}

/** Validate a logo image data URL and decode its bytes. */
export function validateBrandLogoImage(value: string): BrandLogoImageResult {
  const match = DATA_URL_PATTERN.exec(value);
  if (!match) {
    return {
      ok: false,
      error:
        'Logo image must be a base64 data URL in PNG, JPEG or WebP format (no remote URLs or SVG).',
    };
  }
  const mimeType = match[1] as BrandLogoImageMimeType;
  const payload = match[2]!;
  if (payload.length % 4 !== 0) {
    return { ok: false, error: 'Logo image base64 data is not complete.' };
  }
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  if (padding > 0 && payload.length < 4) {
    return { ok: false, error: 'Logo image base64 data is not complete.' };
  }
  const decodedLength = (payload.length / 4) * 3 - padding;
  const { maxBytes } = BRAND_LOGO_IMAGE_LIMITS;
  if (decodedLength <= 0) {
    return { ok: false, error: 'Logo image is empty.' };
  }
  if (decodedLength > maxBytes) {
    return {
      ok: false,
      error: `Logo image is larger than ${Math.round(maxBytes / 1024)} KiB.`,
    };
  }
  return validateBytes(mimeType, decodeBase64(payload));
}

/** Zod schema for an embedded logo image data URL. */
export const logoImageDataUrlSchema = z.string().superRefine((value, context) => {
  const result = validateBrandLogoImage(value);
  if (!result.ok) {
    context.addIssue({ code: 'custom', message: result.error, path: [] });
  }
});
