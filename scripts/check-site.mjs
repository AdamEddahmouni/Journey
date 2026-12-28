/**
 * Local website qualification: layout at desktop and mobile widths, basic
 * accessibility invariants and local link resolution. Screenshots are saved
 * under artifacts/ for visual inspection (never committed).
 *
 * Usage: node scripts/check-site.mjs [origin] [outputDir]
 */
/* global document, window, getComputedStyle */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { chromium } from 'playwright';

const siteDir = join(process.cwd(), 'site');
const types = {
  '.css': 'text/css',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
};
let origin = process.argv[2];
let server = null;
if (!origin) {
  server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidate = normalize(join(siteDir, relative));
    if (
      !candidate.startsWith(`${siteDir}${sep}`) ||
      !existsSync(candidate) ||
      !statSync(candidate).isFile()
    ) {
      response.writeHead(404);
      response.end('Not found');
      return;
    }
    response.writeHead(200, {
      'content-type': types[extname(candidate).toLowerCase()] ?? 'application/octet-stream',
    });
    response.end(readFileSync(candidate));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${address.port}`;
  console.log(`Serving ${siteDir} at ${origin}`);
}
const outDir = process.argv[3] ?? 'artifacts/showcases';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const problems = [];
try {
  for (const [name, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
    // 720x450 is the reflow a 200% zoom produces on a 1440x900 window;
    // 320 is WCAG's minimum reflow width.
    ['zoom', { width: 720, height: 450 }],
    ['narrow', { width: 320, height: 568 }],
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

      // --- Metadata -----------------------------------------------------
      const content = (selector) =>
        document.querySelector(selector)?.getAttribute('content') ?? null;
      const metadata = {
        lang: document.documentElement.lang,
        title: document.title,
        description: content('meta[name="description"]'),
        viewport: content('meta[name="viewport"]'),
        ogType: content('meta[property="og:type"]'),
        ogUrl: content('meta[property="og:url"]'),
        ogImage: content('meta[property="og:image"]'),
        twitterCard: content('meta[name="twitter:card"]'),
        canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null,
      };

      // --- Colour contrast (approximate: solid backgrounds only) ---------
      const parse = (color) => {
        const match = color.match(/rgba?\(([^)]+)\)/);
        if (!match) return null;
        const [r, g, b, a = 1] = match[1].split(',').map(Number);
        return { r, g, b, a };
      };
      const luminance = ({ r, g, b }) => {
        const channel = (value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const ratio = (first, second) => {
        const a = luminance(first);
        const b = luminance(second);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      // Translucent layers are composited over what is behind them instead of
      // being treated as opaque, so a 3%-white overlay is not read as white.
      const backgroundOf = (element) => {
        const layers = [];
        let node = element;
        while (node) {
          const color = parse(getComputedStyle(node).backgroundColor);
          if (color && color.a > 0) layers.push(color);
          if (color && color.a === 1) break;
          node = node.parentElement;
        }
        let result = { r: 255, g: 255, b: 255 };
        for (const layer of layers.reverse()) {
          result = {
            r: layer.r * layer.a + result.r * (1 - layer.a),
            g: layer.g * layer.a + result.g * (1 - layer.a),
            b: layer.b * layer.a + result.b * (1 - layer.a),
          };
        }
        return result;
      };
      const contrastFailures = [];
      const seenText = new Set();
      for (const element of document.querySelectorAll(
        'p, li, a, h1, h2, h3, h4, span, code, figcaption, td, th, label',
      )) {
        const text = (element.textContent ?? '').trim().slice(0, 40);
        if (!text || element.children.length > 0 || seenText.has(text)) continue;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const foreground = parse(style.color);
        if (!foreground || foreground.a === 0) continue;
        const size = Number.parseFloat(style.fontSize);
        const bold = Number(style.fontWeight) >= 700;
        const large = size >= 24 || (size >= 18.66 && bold);
        const contrast = ratio(foreground, backgroundOf(element));
        if (contrast < (large ? 3 : 4.5)) {
          seenText.add(text);
          contrastFailures.push({
            text,
            ratio: Math.round(contrast * 100) / 100,
            color: style.color,
            size,
          });
        }
      }

      // --- Tap targets (WCAG 2.2 minimum is 24x24) -----------------------
      const smallTargets = [
        ...document.querySelectorAll('a, button, input, select, [role="button"]'),
      ]
        .filter((element) => {
          const style = getComputedStyle(element);
          return style.display !== 'none' && style.visibility !== 'hidden';
        })
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            text: (element.textContent || element.getAttribute('aria-label') || '')
              .trim()
              .slice(0, 30),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        })
        .filter((target) => target.height > 0 && (target.height < 24 || target.width < 24));

      // --- Media that cannot reserve its space (layout shift) -------------
      const mediaWithoutDimensions = [...document.querySelectorAll('img, video')]
        .filter(
          (element) =>
            !element.hasAttribute('width') &&
            !element.hasAttribute('height') &&
            getComputedStyle(element).aspectRatio === 'auto',
        )
        .map((element) => `${element.tagName} ${element.getAttribute('src') ?? ''}`);

      return {
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        imagesWithoutAlt: images.length,
        namelessControls: nameless.length,
        duplicateIds: [...new Set(duplicateIds)],
        headingJumps,
        h1Count: headings.filter((level) => level === 1).length,
        textSamples: colors.length,
        metadata,
        contrastFailures,
        smallTargets,
        mediaWithoutDimensions,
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
    if (!metrics.metadata.lang) problems.push(`${name}: html lang is missing`);
    if (!metrics.metadata.viewport) problems.push(`${name}: viewport meta is missing`);
    if (!metrics.metadata.title) problems.push(`${name}: title is missing`);
    if (!metrics.metadata.description) problems.push(`${name}: meta description is missing`);
    if (metrics.metadata.ogImage && !/^https?:/i.test(metrics.metadata.ogImage)) {
      problems.push(`${name}: og:image is not an absolute URL`);
    }
    if (metrics.contrastFailures.length > 0) {
      problems.push(
        `${name}: ${metrics.contrastFailures.length} contrast failure(s): ${metrics.contrastFailures
          .slice(0, 8)
          .map((failure) => `"${failure.text}" ${failure.ratio}:1`)
          .join(', ')}`,
      );
    }
    if (metrics.smallTargets.length > 0) {
      problems.push(
        `${name}: ${metrics.smallTargets.length} tap target(s) below 24px: ${metrics.smallTargets
          .slice(0, 8)
          .map((target) => `"${target.text}" ${target.width}x${target.height}`)
          .join(', ')}`,
      );
    }
    if (metrics.mediaWithoutDimensions.length > 0) {
      problems.push(
        `${name}: media without reserved dimensions: ${metrics.mediaWithoutDimensions.join(', ')}`,
      );
    }

    // Local links must resolve; external links are not fetched here.
    const links = await page.evaluate(() =>
      [...document.querySelectorAll('a[href]')].map((anchor) => anchor.getAttribute('href')),
    );
    for (const href of links) {
      if (!href || href.startsWith('#') || /^https?:/i.test(href)) continue;
      const target = new URL(href, page.url()).toString();
      const answer = await page.request.get(target).catch(() => null);
      if (!answer || !answer.ok()) problems.push(`${name}: link "${href}" does not resolve`);
    }

    console.log(JSON.stringify({ viewport: name, loadMs, ...metrics, checkedLinks: links.length }));

    // Follow the visitor's route so project Pages prefixes and redirects are preserved.
    await page.locator('a[href="collection.html"]').click();
    await page.locator('.gallery video[controls]').waitFor();
    const gallery = await page.evaluate(async () => {
      const posters = [...document.querySelectorAll('.gallery figure img')];
      const film = document.querySelector('.gallery video');
      const cover = document.createElement('img');
      cover.src = film.poster;
      const errors = [];
      if (posters.length !== 4) errors.push('expected four posters');
      for (const image of [...posters, cover]) {
        image.loading = 'eager';
        await image.decode().catch(() => errors.push('cannot decode ' + image.src));
        if (image === cover) continue;
        if (!image.alt.trim()) errors.push('missing description for ' + image.src);
        if (image.closest('figure').querySelector('a')?.href !== image.src) {
          errors.push('incorrect full-size link for ' + image.src);
        }
      }
      if (document.querySelector('.gallery a[download]')?.href !== film.src) {
        errors.push('film download differs from player source');
      }
      if (document.documentElement.scrollWidth > window.innerWidth)
        errors.push('horizontal overflow');
      return errors;
    });
    for (const error of gallery) problems.push(`${name}: collection: ${error}`);
    await page.screenshot({ path: join(outDir, `collection-${name}.png`), fullPage: true });
    if (name === 'desktop') {
      await page.locator('.gallery video').evaluate((film) => {
        film.muted = true;
        film.play().catch((error) => {
          film.dataset.playbackError = error.message;
        });
      });
      await page
        .waitForFunction(
          () => {
            const film = document.querySelector('.gallery video');
            if (film.dataset.playbackError) throw new Error(film.dataset.playbackError);
            return film.videoWidth > 0 && film.currentTime > 0;
          },
          null,
          { timeout: 10_000 },
        )
        .catch((error) => problems.push(`collection film did not play: ${error.message}`));
    }
    await page.getByRole('link', { name: /Back to Journey/ }).click();
    await page.locator('.shot video').waitFor();
    await page.close();
  }

  // Interaction checks that need one page rather than a viewport.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(origin, { waitUntil: 'load' });

  // Keyboard: every stop must be named and show a focus indicator.
  const focusStops = [];
  for (let index = 0; index < 10; index += 1) {
    await page.keyboard.press('Tab');
    focusStops.push(
      await page.evaluate(() => {
        const element = document.activeElement;
        const style = getComputedStyle(element);
        return {
          tag: element.tagName,
          name: (element.textContent || element.getAttribute('aria-label') || '')
            .trim()
            .slice(0, 40),
          outline: `${style.outlineStyle} ${style.outlineWidth}`,
        };
      }),
    );
  }
  const unnamedStops = focusStops.filter((stop) => !stop.name);
  const unfocusedStops = focusStops.filter(
    (stop) => stop.outline.startsWith('none') || stop.outline.endsWith('0px'),
  );
  if (unnamedStops.length > 0) {
    problems.push(`keyboard: ${unnamedStops.length} focus stop(s) without a name`);
  }
  if (unfocusedStops.length > 0) {
    problems.push(
      `keyboard: no visible focus outline on ${unfocusedStops.map((stop) => stop.tag).join(', ')}`,
    );
  }
  console.log(JSON.stringify({ keyboard: focusStops.map((stop) => `${stop.tag}:${stop.name}`) }));

  // Accessible names for the navigation landmarks and the demo video.
  const names = await page.evaluate(() => ({
    navs: [...document.querySelectorAll('nav')].map((nav) => nav.getAttribute('aria-label')),
    video: document.querySelector('.shot video')?.getAttribute('aria-label') ?? null,
  }));
  if (names.navs.some((name) => !name)) problems.push('a navigation landmark has no name');
  if (!names.video) problems.push('the demo video has no accessible name');

  // WCAG 2.2.2: the looping video must be pausable. Wait for autoplay to start
  // before pressing the control: pressing while the video is still loading can
  // read the paused state before the asynchronous play() promise settles.
  const playingBefore = await page
    .waitForFunction(
      () => {
        const video = document.querySelector('.shot video');
        return video !== null && !video.paused;
      },
      null,
      { timeout: 10_000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!playingBefore) problems.push('the demo video did not start playing');
  const toggle = page.locator('.video-toggle');
  const pausedBefore = await page.evaluate(() => document.querySelector('.shot video')?.paused);
  // Keyboard activation: also proves the control is operable without a mouse.
  await toggle.focus();
  await page.keyboard.press('Enter');
  const pausedAfter = await page.evaluate(() => document.querySelector('.shot video')?.paused);
  if (pausedBefore === pausedAfter) problems.push('the demo video pause control changed nothing');
  if ((await toggle.textContent())?.trim() !== (pausedAfter ? 'Play demo' : 'Pause demo')) {
    problems.push('the demo video control label does not match playback');
  }

  // Reduced motion replaces the video (and its control) with the poster.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await page.evaluate(() => ({
    video: getComputedStyle(document.querySelector('.shot video')).display,
    toggle: getComputedStyle(document.querySelector('.video-toggle')).display,
  }));
  if (reduced.video !== 'none') problems.push('reduced motion still shows the demo video');
  if (reduced.toggle !== 'none') problems.push('reduced motion still shows the video control');

  // Compare each displayed action to the downloadable project, then run those
  // actions on the bundled dashboard. Keep the check independent of the engine.
  const project = JSON.parse(readFileSync(join(siteDir, 'signal/demo.journey.json'), 'utf8'));
  const clicks = project.steps.filter((step) => step.action === 'click');
  const buttons = page.locator('.ranges button');
  if ((await buttons.count()) !== clicks.length) problems.push('sample click count differs');
  for (const [index, step] of clicks.entries()) {
    await buttons.nth(index).press('Enter');
    const shown = JSON.parse(await page.locator('.inspect code').innerText());
    if (JSON.stringify(shown) !== JSON.stringify(step)) {
      problems.push(`incorrect walkthrough step ${step.id}`);
    }
    await page.locator('#result').evaluate((image) => image.decode());
  }
  await page.goto(new URL('signal/index.html', page.url()).href);
  for (const step of clicks) {
    const before = await page.locator('output').innerText();
    const button = page.getByRole('button', { name: step.target.name, exact: true });
    await button.click();
    if (
      (await button.getAttribute('aria-pressed')) !== 'true' ||
      (await page.locator('output').innerText()) === before
    ) {
      problems.push(`sample did not update on ${step.id}`);
    }
  }

  await page.close();
} finally {
  await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
}

if (problems.length > 0) {
  console.error(`\nProblems:\n- ${problems.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('\nSite checks passed.');
}
