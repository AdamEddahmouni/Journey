/**
 * Local website qualification: layout at desktop and mobile widths, basic
 * accessibility invariants and local link resolution. Screenshots are saved
 * under artifacts/ for visual inspection (never committed).
 *
 * Usage: node scripts/check-site.mjs [origin] [outputDir]
 */
/* global document, window, getComputedStyle */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const origin = process.argv[2] ?? 'http://127.0.0.1:4319';
const outDir = process.argv[3] ?? 'artifacts/showcases';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const problems = [];
try {
  for (const [name, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    const page = await browser.newPage({ viewport });
    const started = Date.now();
    const response = await page.goto(origin, { waitUntil: 'load' });
    const loadMs = Date.now() - started;
    if (!response?.ok()) problems.push(`${name}: ${origin} answered ${response?.status()}`);
    await page.screenshot({ path: join(outDir, `site-${name}.png`), fullPage: true });

    const metrics = await page.evaluate(() => {
      const images = [...document.images].filter((image) => !image.hasAttribute('alt'));
      const nameless = [...document.querySelectorAll('a, button')].filter(
        (element) =>
          (element.textContent ?? '').trim() === '' && !element.getAttribute('aria-label'),
      );
      const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
      const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);
      const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((heading) =>
        Number(heading.tagName.slice(1)),
      );
      let headingJumps = 0;
      for (let index = 1; index < headings.length; index += 1) {
        if (headings[index] - headings[index - 1] > 1) headingJumps += 1;
      }
      const colors = [...document.querySelectorAll('p, li, a, h2, h3')].slice(0, 60).map((el) => {
        const style = getComputedStyle(el);
        return { color: style.color, background: style.backgroundColor, size: style.fontSize };
      });
      return {
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        imagesWithoutAlt: images.length,
        namelessControls: nameless.length,
        duplicateIds: [...new Set(duplicateIds)],
        headingJumps,
        h1Count: headings.filter((level) => level === 1).length,
        textSamples: colors.length,
      };
    });

    if (metrics.horizontalOverflow) problems.push(`${name}: horizontal overflow`);
    if (metrics.imagesWithoutAlt > 0)
      problems.push(`${name}: ${metrics.imagesWithoutAlt} image(s) without alt`);
    if (metrics.namelessControls > 0)
      problems.push(`${name}: ${metrics.namelessControls} control(s) without a name`);
    if (metrics.duplicateIds.length > 0)
      problems.push(`${name}: duplicate ids ${metrics.duplicateIds.join(', ')}`);
    if (metrics.headingJumps > 0)
      problems.push(`${name}: ${metrics.headingJumps} heading level jump(s)`);
    if (metrics.h1Count !== 1) problems.push(`${name}: ${metrics.h1Count} h1 element(s)`);

    // Local links must resolve; external links are not fetched here.
    const links = await page.evaluate(() =>
      [...document.querySelectorAll('a[href]')].map((anchor) => anchor.getAttribute('href')),
    );
    for (const href of links) {
      if (!href || href.startsWith('#') || /^https?:/i.test(href)) continue;
      const target = new URL(href, origin).toString();
      const answer = await page.request.get(target).catch(() => null);
      if (!answer || !answer.ok()) problems.push(`${name}: link "${href}" does not resolve`);
    }

    console.log(JSON.stringify({ viewport: name, loadMs, ...metrics, checkedLinks: links.length }));
    await page.close();
  }
} finally {
  await browser.close();
}

if (problems.length > 0) {
  console.error(`\nProblems:\n- ${problems.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('\nSite checks passed.');
}
