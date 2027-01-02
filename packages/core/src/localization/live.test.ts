import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newJourneyContext } from '../browser.js';
import { checkChromium } from '../doctor.js';
import { runLocaleMatrix } from './index.js';

function chromiumRuns(): boolean {
  const chromiumInfo = checkChromium();
  if (!chromiumInfo.ok) return false;
  const probe = spawnSync(chromiumInfo.detail, ['--version'], { stdio: 'ignore' });
  return probe.status === 0;
}

const hasChromium = chromiumRuns();

let server: Server;
let origin: string;
let directory: string;

beforeAll(async () => {
  if (!hasChromium) return;
  directory = mkdtempSync(join(tmpdir(), 'journey-localization-live-'));
  server = createServer((_request, response) => {
    response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><html><body><h1>Localized demo</h1><p>Ready</p></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The fixture server did not expose a port.');
  }
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (directory) rmSync(directory, { recursive: true, force: true });
});

describe.skipIf(!hasChromium)('localized recording with real Chromium', () => {
  it('uses the requested browser locale and writes localized caption sidecars', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await newJourneyContext(browser, {
        viewport: { width: 800, height: 600 },
        locale: 'fr-FR',
      });
      try {
        const page = await context.newPage();
        expect(await page.evaluate(() => navigator.language)).toBe('fr-FR');
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
    }

    const project = {
      schemaVersion: 1,
      name: 'Locale live fixture',
      target: { url: origin },
      presentation: {
        width: 1280,
        height: 720,
        fps: 28,
        theme: 'dark',
        motion: 'smooth',
        elements: [
          {
            id: 'cap-intro',
            kind: 'caption',
            text: 'Hello',
            fromMs: 0,
            durationMs: 1_500,
          },
        ],
      },
      steps: [
        { id: 's1', action: 'navigate', url: origin },
        { id: 's2', action: 'wait', durationMs: 400 },
      ],
    };
    const summary = await runLocaleMatrix({
      project,
      locales: ['en', 'fr-FR'],
      translations: { 'fr-FR': { 'cap-intro': 'Bonjour' } },
      outputDir: join(directory, 'locales'),
      skipExport: true,
    });
    expect(summary.locales.map((entry) => entry.status)).toEqual(['completed', 'completed']);
    for (const entry of summary.locales) {
      expect(entry.runDir).not.toBeNull();
      expect(existsSync(join(entry.runDir!, 'frames.json'))).toBe(true);
      expect(existsSync(entry.captions.srt!)).toBe(true);
      expect(existsSync(entry.captions.vtt!)).toBe(true);
    }
    const french = summary.locales[1]!;
    const stored = JSON.parse(readFileSync(join(french.runDir!, 'demo.journey.json'), 'utf8')) as {
      presentation: { elements: Array<{ id: string; text: string }> };
    };
    expect(stored.presentation.elements.find((element) => element.id === 'cap-intro')?.text).toBe(
      'Bonjour',
    );
    expect(readFileSync(french.captions.srt!, 'utf8')).toContain('Bonjour');
  });
});
