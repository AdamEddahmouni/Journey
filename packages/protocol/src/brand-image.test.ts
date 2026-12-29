import { describe, expect, it } from 'vitest';
import {
  BRAND_LOGO_IMAGE_LIMITS,
  parseProject,
  safeParseProject,
  validateBrandLogoImage,
} from './index.js';

// Real 1x1 images encoded by @napi-rs/canvas: PNG, JPEG and WebP.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC';
const JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCUAdYf/9k=';
const WEBP_BASE64 =
  'UklGRhYCAABXRUJQVlA4WAoAAAAgAAAAAAAAAAAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggKAAAAJABAJ0BKgEAAQAFQHwloAJ0ugADmAD+6NcdeU+Jtv/maP0m+k3mAAA=';

const PNG_URL = `data:image/png;base64,${PNG_BASE64}`;
const JPEG_URL = `data:image/jpeg;base64,${JPEG_BASE64}`;
const WEBP_URL = `data:image/webp;base64,${WEBP_BASE64}`;

const projectWithLogo = (logo: Record<string, unknown>) => ({
  schemaVersion: 1,
  name: 'Product demonstration',
  target: { url: 'http://localhost:3000' },
  presentation: {
    width: 1920,
    height: 1080,
    fps: 30,
    theme: 'dark',
    motion: 'smooth',
    brand: { name: 'Atlas', logo },
  },
  steps: [{ id: 'step-001', action: 'wait', durationMs: 100 }],
});

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) chunk[4 + index] = type.charCodeAt(index);
  chunk.set(data, 8);
  return chunk;
}

function pngBytes(width: number, height: number, withImageData = true): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 2;
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    ...(withImageData ? [pngChunk('IDAT', Uint8Array.from([0]))] : []),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function pngDataUrl(width: number, height: number, withImageData = true): string {
  return `data:image/png;base64,${toBase64(pngBytes(width, height, withImageData))}`;
}

describe('brand logo image assets', () => {
  it('accepts PNG, JPEG and WebP data URLs and reports their dimensions', () => {
    for (const [url, mimeType, bytes] of [
      [PNG_URL, 'image/png', 99],
      [JPEG_URL, 'image/jpeg', 761],
      [WEBP_URL, 'image/webp', 542],
    ] as const) {
      const result = validateBrandLogoImage(url);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.image).toMatchObject({ mimeType, width: 1, height: 1 });
        expect(result.image.bytes).toHaveLength(bytes);
      }
    }
  });

  it('accepts image-only, text-only and combined logos in schema v1', () => {
    const imageOnly = parseProject(projectWithLogo({ image: PNG_URL, position: 'bottom-left' }));
    expect(imageOnly.presentation.brand?.logo).toEqual({
      image: PNG_URL,
      position: 'bottom-left',
    });

    const textOnly = parseProject(projectWithLogo({ text: 'Atlas', position: 'top-right' }));
    expect(textOnly.presentation.brand?.logo?.text).toBe('Atlas');

    const both = parseProject(projectWithLogo({ text: 'Atlas', image: WEBP_URL }));
    expect(both.presentation.brand?.logo).toMatchObject({ text: 'Atlas', image: WEBP_URL });
  });

  it('rejects empty logos, remote URLs, SVG and malformed data', () => {
    expect(safeParseProject(projectWithLogo({ position: 'top-right' })).success).toBe(false);
    expect(safeParseProject(projectWithLogo({ text: '   ' })).success).toBe(false);
    for (const image of [
      'https://example.test/logo.png',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:image/png;base64,AAAA',
      'data:image/png,not-base64',
      `data:image/jpeg;base64,${PNG_BASE64}`,
      'data:image/png;base64,abc',
    ]) {
      expect(safeParseProject(projectWithLogo({ image })).success, image).toBe(false);
    }
    const result = validateBrandLogoImage(`data:image/jpeg;base64,${PNG_BASE64}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('says image/jpeg');
  });

  it('rejects images over the byte, side or pixel limits', () => {
    const oversizedPayload = 'A'.repeat(Math.ceil((BRAND_LOGO_IMAGE_LIMITS.maxBytes + 1) / 3) * 4);
    const oversized = validateBrandLogoImage(`data:image/png;base64,${oversizedPayload}`);
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.error).toContain('512 KiB');

    const wide = validateBrandLogoImage(pngDataUrl(BRAND_LOGO_IMAGE_LIMITS.maxDimension + 1, 1));
    expect(wide.ok).toBe(false);
    if (!wide.ok) expect(wide.error).toContain('2048px');

    const dense = validateBrandLogoImage(pngDataUrl(2048, 1000));
    expect(dense.ok).toBe(false);
    if (!dense.ok) expect(dense.error).toContain('2,000,000 pixels');

    const accepted = validateBrandLogoImage(pngDataUrl(2048, 900));
    expect(accepted.ok).toBe(true);
  });

  it('rejects header-only files and truncated image data', () => {
    const headerOnlyPng = pngDataUrl(64, 32, false);
    expect(validateBrandLogoImage(headerOnlyPng).ok).toBe(false);
    expect(safeParseProject(projectWithLogo({ image: headerOnlyPng })).success).toBe(false);

    const headerOnlyJpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    expect(validateBrandLogoImage(`data:image/jpeg;base64,${toBase64(headerOnlyJpeg)}`).ok).toBe(
      false,
    );

    const webpBytes = Uint8Array.from(atob(WEBP_BASE64), (character) => character.charCodeAt(0));
    const headerOnlyWebp = webpBytes.slice(0, 30);
    new DataView(headerOnlyWebp.buffer).setUint32(4, headerOnlyWebp.length - 8, true);
    expect(validateBrandLogoImage(`data:image/webp;base64,${toBase64(headerOnlyWebp)}`).ok).toBe(
      false,
    );
  });

  it('rejects a corrupt JPEG tail and WebP with a bad signature, and allows JPEG tail bytes', () => {
    const brokenJpeg = `${JPEG_BASE64.slice(0, -4)}AAAA`;
    expect(validateBrandLogoImage(`data:image/jpeg;base64,${brokenJpeg}`).ok).toBe(false);
    const webpBytes = Uint8Array.from(atob(WEBP_BASE64), (character) => character.charCodeAt(0));
    let vp8 = -1;
    for (let index = 0; index < webpBytes.length - 3; index += 1) {
      if (
        webpBytes[index] === 0x56 &&
        webpBytes[index + 1] === 0x50 &&
        webpBytes[index + 2] === 0x38 &&
        webpBytes[index + 3] === 0x20
      ) {
        vp8 = index;
        break;
      }
    }
    expect(vp8).toBeGreaterThan(0);
    webpBytes[vp8 + 11] = 0;
    const badWebp = `data:image/webp;base64,${toBase64(webpBytes)}`;
    expect(validateBrandLogoImage(badWebp).ok).toBe(false);

    const jpegBytes = Uint8Array.from(atob(JPEG_BASE64), (character) => character.charCodeAt(0));
    const paddedJpeg = new Uint8Array(jpegBytes.length + 4);
    paddedJpeg.set(jpegBytes);
    expect(validateBrandLogoImage(`data:image/jpeg;base64,${toBase64(paddedJpeg)}`).ok).toBe(true);
  });
});
