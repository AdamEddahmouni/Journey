/**
 * Render the brand PNGs used by the GitHub repository and README.
 *
 * Usage: node scripts/render-brand.mjs
 * Requires Playwright + Chromium (already a workspace dependency).
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = resolve(root, '.github', 'assets');
mkdirSync(assets, { recursive: true });

const browser = await chromium.launch();

// GitHub social preview: exactly 1280x640.
const preview = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await preview.goto(pathToFileURL(resolve(root, 'brand', 'social-preview.html')).href);
await preview.waitForTimeout(300);
await preview.screenshot({ path: resolve(assets, 'social-preview.png') });

// Square mark, 1024x1024 for avatars and docs.
const mark = await browser.newPage({
  viewport: { width: 512, height: 512 },
  deviceScaleFactor: 2,
});
await mark.goto(pathToFileURL(resolve(root, 'brand', 'journey-mark.svg')).href);
await mark.screenshot({ path: resolve(assets, 'mark.png') });

await browser.close();
console.log(`Rendered brand assets into ${assets}`);
