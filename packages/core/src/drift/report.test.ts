import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compareRunToBaseline, createBaseline } from './baseline.js';
import { escapeHtml, renderDriftReportHtml, renderOverlayRgb, writeDriftReport } from './report.js';
import { loadRgbImage } from './run.js';
import {
  BASE_COLORS,
  CLICK_STEP,
  NAV_STEP,
  baseRunSpec,
  makeRun,
  paintRgb,
  type Paint,
} from './test-helpers.js';
import type { DriftMetadataInput } from './types.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-report-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const metadata: DriftMetadataInput = {
  appRevision: 'rev-1',
  fonts: ['DejaVu Sans'],
  engine: 'chromium 161',
  fixtureSeed: 'seed-42',
};

describe('HTML escaping and report rendering', () => {
  it('escapes every dynamic value in text and attributes', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('renders failure reasons, frames, masks and a rerun command with escaping', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    const hostileClick = {
      ...CLICK_STEP,
      target: { strategy: 'role', role: 'button', name: `<script>alert('x')</script>` },
    };
    const hostileSpec = baseRunSpec({ steps: [NAV_STEP, hostileClick] });
    const cosmetic: Paint = (x, y) =>
      y === 0 && x < 5 ? [250, 250, 250] : BASE_COLORS.clickSettled;
    const candidateSpec = baseRunSpec({ steps: [NAV_STEP, hostileClick] });
    candidateSpec.frames[2] = { ...candidateSpec.frames[2]!, paint: cosmetic };
    makeRun(baseRun, hostileSpec);
    makeRun(candidateRun, candidateSpec);
    await createBaseline(baseRun, {
      outDir: baselineDir,
      metadata,
      masks: [{ id: 'volatile', reason: '<b>live counter</b>', x: 0, y: 0, width: 2, height: 2 }],
    });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, {
      metadata,
      outcomes: [
        {
          stepId: 'step-002',
          status: 'failed',
          code: 'wrong-outcome',
          reason: `<img src=x onerror="alert('reason')">`,
        },
      ],
      rerunCommand: `journey drift compare "<run &>" --baseline "<base>"`,
    });
    const html = renderDriftReportHtml(comparison);

    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain("script-src 'none'");
    expect(html).not.toContain('<script>alert(');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('alert(&#39;reason&#39;)');
    expect(html).not.toContain('<b>live counter</b>');
    expect(html).toContain('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;');
    expect(html).toContain('[redacted]');
    expect(html).toContain(
      'journey drift compare &quot;&lt;run &amp;&gt;&quot; --baseline &quot;&lt;base&gt;&quot;',
    );
    expect(html).toContain('&lt;b&gt;live counter&lt;/b&gt;');
    expect(html).toContain('wrong-outcome');
    expect(html).toContain('drift.wrong-outcome');
    expect(html).toContain('data-drift-code="drift.wrong-outcome"');
    expect(html).toContain('Reviewed masks');
    expect(html).toContain('Missing baseline steps');
    expect(html).toContain('Added candidate steps');
    expect(html).toContain('environment');
    expect(html).not.toMatch(/src="https?:/);
  });

  it('renders missing frames as not available without failing', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, baseRunSpec());
    makeRun(
      candidateRun,
      baseRunSpec({
        steps: [NAV_STEP],
        events: [{ type: 'navigate', tMs: 0, url: 'http://app.test/' }],
        endedAtMs: 1_600,
        frames: [
          { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
          { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
        ],
      }),
    );
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    const outDir = join(root, 'report');
    const written = await writeDriftReport(comparison, {
      outDir,
      baselineDir,
      runDir: candidateRun,
    });
    expect(existsSync(written.reportPath)).toBe(true);
    expect(written.html).toContain('Not available');
    expect(written.html).toContain('step-002');
    expect(written.html).toContain('drift.target-loss');
    expect(written.assets['step-002']?.after).toBeUndefined();
    expect(written.assets['step-002']?.before).toBeDefined();
    expect(existsSync(join(outDir, written.assets['step-002']!.before!))).toBe(true);
  });
});

describe('overlay rendering and report files', () => {
  it('renders changed pixels red, masked pixels amber and everything else dimmed', () => {
    const before = paintRgb(2, 2, [0, 0, 0]);
    const after = paintRgb(2, 2, [0, 0, 0]);
    // (0,0) changed; (0,1) changed; (1,0) unchanged but masked; (1,1) unchanged.
    after.data[0] = 255;
    after.data[1] = 255;
    after.data[2] = 255;
    after.data[6] = 255;
    after.data[7] = 255;
    after.data[8] = 255;
    const overlay = renderOverlayRgb(before, after, [
      { id: 'm', reason: 'mask', x: 1, y: 0, width: 1, height: 1 },
    ]);
    const pixel = (x: number, y: number): number[] => {
      const offset = (y * 2 + x) * 3;
      return [overlay.data[offset]!, overlay.data[offset + 1]!, overlay.data[offset + 2]!];
    };
    expect(pixel(0, 0)).toEqual([255, 64, 64]);
    expect(pixel(0, 1)).toEqual([255, 64, 64]);
    expect(pixel(1, 1)).toEqual([18, 18, 18]);
    // Dimmed base (18) blended 55% with amber (245, 190, 60).
    expect(pixel(1, 0)).toEqual([143, 113, 41]);
    expect(() => renderOverlayRgb(before, paintRgb(3, 2, [0, 0, 0]))).toThrow(/dimensions/);
  });

  it('writes before, after and overlay assets plus a self-contained HTML report', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    const cosmetic: Paint = (x, y) =>
      y === 0 && x < 5 ? [250, 250, 250] : BASE_COLORS.clickSettled;
    makeRun(baseRun, baseRunSpec());
    const spec = baseRunSpec();
    spec.frames[2] = { ...spec.frames[2]!, paint: cosmetic };
    makeRun(candidateRun, spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.classification).toBe('cosmetic-difference');

    const outDir = join(root, 'report');
    const written = await writeDriftReport(comparison, {
      outDir,
      baselineDir,
      runDir: candidateRun,
    });
    const reportPath = join(outDir, 'report.html');
    expect(written.reportPath).toBe(reportPath);
    expect(readFileSync(reportPath, 'utf8')).toBe(written.html);
    const clickAssets = written.assets['step-002'];
    expect(clickAssets?.before).toMatch(/^assets\/002-step-002-before\.png$/);
    expect(clickAssets?.after).toMatch(/^assets\/002-step-002-after\.png$/);
    expect(clickAssets?.overlay).toMatch(/^assets\/002-step-002-overlay\.png$/);
    for (const relativePath of [clickAssets!.before!, clickAssets!.after!, clickAssets!.overlay!]) {
      expect(existsSync(join(outDir, relativePath))).toBe(true);
    }
    expect(written.html).toContain(`src="${clickAssets!.before!}"`);
    expect(written.html).toContain(`src="${clickAssets!.after!}"`);
    expect(written.html).toContain(`src="${clickAssets!.overlay!}"`);
    expect(written.html).not.toMatch(/src="https?:/);
    expect(written.html).not.toContain('<script');

    const overlayPath = join(outDir, clickAssets!.overlay!);
    const signature = readFileSync(overlayPath).subarray(0, 4);
    expect([...signature]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const overlay = await loadRgbImage(overlayPath);
    expect(overlay.width).toBe(64);
    expect(overlay.height).toBe(36);
    // The five changed pixels at the top-left are red in the overlay.
    expect(Array.from(overlay.data.slice(0, 3))).toEqual([255, 64, 64]);
    // An unchanged pixel is the dimmed grayscale baseline.
    const offset = (10 * 64 + 20) * 3;
    expect(Array.from(overlay.data.slice(offset, offset + 3))).toEqual([61, 61, 61]);
  });
});
