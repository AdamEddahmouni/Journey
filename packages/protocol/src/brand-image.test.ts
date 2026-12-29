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

function pngHeader(width: number, height: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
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

    const wide = validateBrandLogoImage(pngHeader(BRAND_LOGO_IMAGE_LIMITS.maxDimension + 1, 1));
    expect(wide.ok).toBe(false);
    if (!wide.ok) expect(wide.error).toContain('2048px');

    const dense = validateBrandLogoImage(pngHeader(2048, 1000));
    expect(dense.ok).toBe(false);
    if (!dense.ok) expect(dense.error).toContain('2,000,000 pixels');

    const accepted = validateBrandLogoImage(pngHeader(2048, 900));
    expect(accepted.ok).toBe(true);
  });

  it('rejects a corrupt JPEG tail and WebP with a bad signature', () => {
    const brokenJpeg = `${JPEG_BASE64.slice(0, -4)}AAAA`;
    expect(validateBrandLogoImage(`data:image/jpeg;base64,${brokenJpeg}`).ok).toBe(false);
    const webpBytes = Uint8Array.from(atob(WEBP_BASE64), (character) => character.charCodeAt(0));
    webpBytes[12] = 0x58;
    const badWebp = `data:image/webp;base64,${btoa(String.fromCharCode(...webpBytes))}`;
    expect(validateBrandLogoImage(badWebp).ok).toBe(false);
  });
});
