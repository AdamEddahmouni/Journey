/**
 * Render the brand PNGs used by the GitHub repository, README and docs.
 *
 * Usage: node scripts/render-brand.mjs
 * Requires Playwright + Chromium (already a workspace dependency).
 * The SVG/HTML sources in brand/ are the originals; PNGs are generated
 * output and can always be re-rendered.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = resolve(root, '.github', 'assets');
mkdirSync(assets, { recursive: true });

const browser = await chromium.launch();
const open = async (width, height, path, scale = 1) => {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: scale,
  });
  await page.goto(pathToFileURL(path).href);
  await page.waitForTimeout(250);
  return page;
};

// GitHub social preview: exactly 1280x640.
const preview = await open(1280, 640, resolve(root, 'brand', 'social-preview.html'));
await preview.screenshot({ path: resolve(assets, 'social-preview.png') });
await preview.screenshot({ path: resolve(root, 'site', 'assets', 'share.png') });

// Square mark, 1024x1024 for avatars and docs.
const mark = await open(512, 512, resolve(root, 'brand', 'journey-mark.svg'), 2);
await mark.screenshot({ path: resolve(assets, 'mark.png') });

// Favicon: the mark at 32 CSS pixels, rendered 4x for crispness.
const favicon = await open(32, 32, resolve(root, 'brand', 'journey-mark.svg'), 4);
await favicon.screenshot({ path: resolve(assets, 'favicon-128.png') });

// README hero: 1280x420.
const hero = await open(1280, 420, resolve(root, 'brand', 'readme-hero.html'));
await hero.screenshot({ path: resolve(assets, 'readme-hero.png') });

// Documentation header: 1280x320.
const docs = await open(1280, 320, resolve(root, 'brand', 'docs-header.html'));
await docs.screenshot({ path: resolve(assets, 'docs-header.png') });

// Release artwork: 1600x900.
const release = await open(1600, 900, resolve(root, 'brand', 'release-artwork.html'));
await release.screenshot({ path: resolve(assets, 'release-artwork.png') });

await browser.close();
console.log(`Rendered brand assets into ${assets}`);
