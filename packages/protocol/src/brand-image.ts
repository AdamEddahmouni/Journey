/**
 * Brand logo image assets.
 *
 * A logo image is an embedded base64 data URL so a project stays portable
 * and local: the compositor never fetches a remote URL. Validation checks
 * the media type, base64 shape, byte budget, file signature, image headers,
 * complete container structure and dimensions before any renderer decodes the
 * bytes. SVG is not accepted because it can carry active content.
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

function readUInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function readUInt24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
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

/** Detect a supported logo format from its file signature, or null. */
export function detectBrandLogoImageMimeType(bytes: Uint8Array): BrandLogoImageMimeType | null {
  if (isPng(bytes)) return 'image/png';
  if (isJpeg(bytes)) return 'image/jpeg';
  if (isWebp(bytes)) return 'image/webp';
  return null;
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 33) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawHeader = false;
  let sawImageData = false;
  let sawEnd = false;
  while (offset + 12 <= bytes.length) {
    const length = readUInt32BE(bytes, offset);
    const type = readFourCC(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;
    if (!sawHeader) {
      if (type !== 'IHDR' || length !== 13) return null;
      width = readUInt32BE(bytes, dataStart);
      height = readUInt32BE(bytes, dataStart + 4);
      if (width === 0 || height === 0) return null;
      sawHeader = true;
    } else if (type === 'IHDR') {
      return null;
    } else if (type === 'IDAT') {
      if (length > 0) sawImageData = true;
    } else if (type === 'IEND') {
      if (length !== 0) return null;
      sawEnd = true;
      offset = dataEnd + 4;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawHeader || !sawImageData || !sawEnd || offset !== bytes.length) return null;
  return { width, height };
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4) return null;
  let offset = 2;
  let size: { width: number; height: number } | null = null;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xd8) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = readUInt16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (length < 7) return null;
      size = { height: readUInt16BE(bytes, offset + 3), width: readUInt16BE(bytes, offset + 5) };
    }
    const segmentEnd = offset + length;
    if (marker === 0xda) {
      // A scan needs a frame header and at least one entropy-coded byte before
      // EOI. Progressive JPEGs may have several scans; scanning to EOI is safe
      // because 0xFF bytes inside entropy data are stuffed or restart markers.
      if (!size || segmentEnd >= bytes.length) return null;
      let endOfImage = -1;
      for (let index = segmentEnd; index + 1 < bytes.length; index += 1) {
        if (bytes[index] === 0xff && bytes[index + 1] === 0xd9) {
          endOfImage = index;
          break;
        }
      }
      if (endOfImage === -1 || endOfImage === segmentEnd) return null;
      return size;
    }
    offset = segmentEnd;
  }
  return null;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 20) return null;
  const riffSize = readUInt32LE(bytes, 4);
  if (riffSize < 4 || riffSize + 8 > bytes.length) return null;
  let offset = 12;
  let canvas: { width: number; height: number } | null = null;
  let image: { width: number; height: number } | null = null;
  while (offset + 8 <= bytes.length) {
    const fourcc = readFourCC(bytes, offset);
    const chunkSize = readUInt32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    const paddedEnd = dataEnd + (chunkSize % 2);
    if (dataEnd > bytes.length || paddedEnd > bytes.length) return null;
    if (fourcc === 'VP8X') {
      if (chunkSize < 10) return null;
      canvas = {
        width: readUInt24LE(bytes, dataStart + 4) + 1,
        height: readUInt24LE(bytes, dataStart + 7) + 1,
      };
    } else if (fourcc === 'VP8 ') {
      if (chunkSize < 10) return null;
      if (
        bytes[dataStart + 3] !== 0x9d ||
        bytes[dataStart + 4] !== 0x01 ||
        bytes[dataStart + 5] !== 0x2a
      ) {
        return null;
      }
      image = {
        width: (bytes[dataStart + 6]! | (bytes[dataStart + 7]! << 8)) & 0x3fff,
        height: (bytes[dataStart + 8]! | (bytes[dataStart + 9]! << 8)) & 0x3fff,
      };
    } else if (fourcc === 'VP8L') {
      if (chunkSize < 5 || bytes[dataStart] !== 0x2f) return null;
      const bits = readUInt32LE(bytes, dataStart + 1);
      image = { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    offset = paddedEnd;
  }
  if (!image) return null;
  return canvas ?? image;
}

function validateBytes(mimeType: BrandLogoImageMimeType, bytes: Uint8Array): BrandLogoImageResult {
  const detected = detectBrandLogoImageMimeType(bytes);
  const size =
    detected === 'image/png'
      ? pngSize(bytes)
      : detected === 'image/jpeg'
        ? jpegSize(bytes)
        : detected === 'image/webp'
          ? webpSize(bytes)
          : null;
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
