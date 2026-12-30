/**
 * Local HTML drift report.
 *
 * The report is self-contained on disk: inline CSS, no scripts, no remote
 * assets, and a restrictive Content-Security-Policy. Every dynamic string
 * (step ids, labels, reasons, paths) is escaped before it reaches the HTML.
 */

import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { DriftComparison, DriftMask, MaskRect, RgbImage, StepDifference } from './types.js';
import { DEFAULT_DRIFT_THRESHOLDS, DRIFT_CODES } from './types.js';
import { redactDiagnosticText } from '../replay/failure.js';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import {
  assertRealDirectory,
  assertRegularFile,
  ensureRealDirectory,
  framePath,
  loadRgbImage,
  readFrameBytes,
  safeAssetName,
  writeFileAtomic,
  type ImageLoader,
} from './run.js';

export interface StepReportAssets {
  before?: string | undefined;
  after?: string | undefined;
  overlay?: string | undefined;
}

export type ReportAssets = Record<string, StepReportAssets>;

export interface WriteDriftReportOptions {
  outDir: string;
  baselineDir: string;
  runDir: string;
  imageLoader?: ImageLoader | undefined;
  /** Set to false to skip rendering overlay images. */
  generateOverlay?: boolean | undefined;
}

export interface WriteDriftReportResult {
  reportPath: string;
  html: string;
  assets: ReportAssets;
}

/** Escape text for HTML text and attribute positions. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function percent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function maskRect(mask: DriftMask): string {
  const unit = mask.unit === 'ratio' ? 'ratio' : 'px';
  return `${mask.x},${mask.y} ${mask.width}x${mask.height} ${unit}`;
}

function renderMaskList(masks: readonly DriftMask[]): string {
  if (masks.length === 0) return '<p class="muted">No reviewed masks.</p>';
  const rows = masks
    .map(
      (mask) => `<tr>
        <td><code>${escapeHtml(mask.id)}</code></td>
        <td>${escapeHtml(mask.reason)}</td>
        <td><code>${escapeHtml(maskRect(mask))}</code></td>
      </tr>`,
    )
    .join('\n');
  return `<table>
    <thead><tr><th>Mask</th><th>Reason</th><th>Region</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderImage(label: string, source: string | undefined, alt: string): string {
  if (!source) {
    return `<figure class="missing"><figcaption>${escapeHtml(label)}</figcaption><p class="muted">Not available</p></figure>`;
  }
  // Asset paths are generated from safe step names, and still escaped.
  return `<figure><figcaption>${escapeHtml(label)}</figcaption><img src="${escapeHtml(source)}" alt="${escapeHtml(alt)}" loading="lazy" /></figure>`;
}

function renderReasons(difference: StepDifference): string {
  if (difference.reasons.length === 0) return '<p class="muted">No findings.</p>';
  const items = difference.reasons
    .map(
      (reason) => `<li><code>${escapeHtml(reason.code)}</code> ${escapeHtml(reason.message)}</li>`,
    )
    .join('\n');
  return `<ul class="reasons">${items}</ul>`;
}

function renderOutcome(difference: StepDifference): string {
  const outcome = difference.outcome;
  if (!outcome) return '';
  const parts = [`status <code>${escapeHtml(outcome.status)}</code>`];
  if (outcome.expected !== undefined) {
    parts.push(`expected <code>${escapeHtml(redactDiagnosticText(outcome.expected))}</code>`);
  }
  if (outcome.actual !== undefined) {
    parts.push(`actual <code>${escapeHtml(redactDiagnosticText(outcome.actual))}</code>`);
  }
  if (outcome.reason !== undefined) {
    parts.push(`reason ${escapeHtml(redactDiagnosticText(outcome.reason))}`);
  }
  return `<p class="outcome">Observed outcome: ${parts.join(' · ')}</p>`;
}

function renderOverallReasons(comparison: DriftComparison): string {
  const reasons = comparison.reasons ?? [];
  if (reasons.length === 0) return '';
  return `<section>
  <h2>Overall findings</h2>
  <ul class="reasons">${reasons
    .map(
      (reason) => `<li><code>${escapeHtml(reason.code)}</code> ${escapeHtml(reason.message)}</li>`,
    )
    .join('\n')}</ul>
</section>`;
}

function renderPixel(difference: StepDifference): string {
  const pixel = difference.pixel;
  if (!pixel) {
    return '<p class="muted">No pixel comparison was possible for this step.</p>';
  }
  const excluded = pixel.excludedRegions.length
    ? `<p>Excluded regions: ${pixel.excludedRegions
        .map(
          (region: MaskRect) =>
            `<code>${escapeHtml(region.id)}</code> (${escapeHtml(`${region.x},${region.y} ${region.width}x${region.height}`)})`,
        )
        .join(', ')} → ${percent(pixel.maskedAreaRatio)} masked</p>`
    : '';
  return `<dl class="metrics">
    <div><dt>Changed pixels</dt><dd>${pixel.changedPixelCount.toLocaleString('en-US')} / ${pixel.comparedPixels.toLocaleString('en-US')} (${percent(pixel.changedPixelRatio)})</dd></div>
    <div><dt>Mean channel difference</dt><dd>${percent(pixel.meanAbsDiff)}</dd></div>
    <div><dt>Frame</dt><dd>${pixel.width}x${pixel.height}</dd></div>
    <div><dt>Excluded pixels</dt><dd>${pixel.excludedPixels.toLocaleString('en-US')}</dd></div>
  </dl>${excluded}`;
}

function renderStepDetail(
  difference: StepDifference,
  assets: StepReportAssets | undefined,
): string {
  return `<article class="step" id="step-${escapeHtml(difference.stepId)}" data-drift-code="${escapeHtml(difference.code)}">
    <header>
      <h3>${escapeHtml(difference.stepId)} · ${escapeHtml(difference.label)}</h3>
      <p><span class="badge ${escapeHtml(difference.classification)}">${escapeHtml(difference.classification)}</span> <code>${escapeHtml(difference.code)}</code></p>
    </header>
    ${renderReasons(difference)}
    ${renderOutcome(difference)}
    <div class="frames">
      ${renderImage('Before (baseline)', assets?.before, `Baseline frame for ${difference.stepId}`)}
      ${renderImage('After (candidate)', assets?.after, `Candidate frame for ${difference.stepId}`)}
      ${renderImage('Overlay (changed pixels in red, masked in amber)', assets?.overlay, `Difference overlay for ${difference.stepId}`)}
    </div>
    ${renderPixel(difference)}
  </article>`;
}

/**
 * Render the complete report HTML. Pure: no file access, deterministic for
 * the same comparison and asset map.
 */
export function renderDriftReportHtml(
  comparison: DriftComparison,
  assets: ReportAssets = {},
): string {
  const envMismatches = comparison.environment.mismatches;
  const envSection =
    envMismatches.length === 0
      ? '<p class="muted">No environment mismatches recorded.</p>'
      : `<table>
      <thead><tr><th>Field</th><th>Baseline</th><th>Candidate</th><th>Message</th></tr></thead>
      <tbody>${envMismatches
        .map(
          (mismatch) => `<tr>
            <td><code>${escapeHtml(mismatch.field)}</code></td>
            <td><code>${escapeHtml(JSON.stringify(mismatch.baseline))}</code></td>
            <td><code>${escapeHtml(JSON.stringify(mismatch.candidate))}</code></td>
            <td>${escapeHtml(mismatch.message)}</td>
          </tr>`,
        )
        .join('\n')}</tbody>
      </table>`;

  const { alignment, summary } = comparison;
  const missingList = alignment.missingSteps.length
    ? `<ul>${alignment.missingSteps
        .map(
          (step) =>
            `<li><code>${escapeHtml(step.stepId)}</code> ${escapeHtml(step.label)} <code>${DRIFT_CODES.stepMissing}</code></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">None.</p>';
  const addedList = alignment.addedSteps.length
    ? `<ul>${alignment.addedSteps
        .map(
          (step) =>
            `<li><code>${escapeHtml(step.stepId)}</code> ${escapeHtml(step.label)} <code>${DRIFT_CODES.stepAdded}</code></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">None.</p>';
  const frameMissingList = alignment.frameMissingStepIds.length
    ? `<ul>${alignment.frameMissingStepIds
        .map(
          (id) =>
            `<li><code>${escapeHtml(id)}</code> <code>${DRIFT_CODES.frameMissing}</code></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">None.</p>';

  const stepRows = comparison.differences
    .map((difference) => {
      const changed = difference.pixel
        ? percent(difference.pixel.changedPixelRatio)
        : 'not compared';
      return `<tr data-step="${escapeHtml(difference.stepId)}" data-drift-code="${escapeHtml(difference.code)}">
        <td><a href="#step-${escapeHtml(difference.stepId)}"><code>${escapeHtml(difference.stepId)}</code></a></td>
        <td>${escapeHtml(difference.label)}</td>
        <td><span class="badge ${escapeHtml(difference.classification)}">${escapeHtml(difference.classification)}</span></td>
        <td><code>${escapeHtml(difference.code)}</code></td>
        <td>${escapeHtml(changed)}</td>
      </tr>`;
    })
    .join('\n');

  const failures = comparison.differences.filter(
    (difference) =>
      difference.classification !== 'pass' ||
      assets[difference.stepId] !== undefined ||
      (difference.candidateStepId !== null && difference.candidateStepId !== difference.stepId),
  );
  const detailSections = failures
    .map((difference) => renderStepDetail(difference, assets[difference.stepId]))
    .join('\n');

  const title = `Journey drift report · ${comparison.classification}`;
  const baseline = comparison.environment.baseline;
  const candidate = comparison.environment.candidate;
  const renamedRows = alignment.renamedStepIds.length
    ? `<ul>${alignment.renamedStepIds
        .map(
          (entry) =>
            `<li><code>${escapeHtml(entry.baselineStepId)}</code> → <code>${escapeHtml(entry.candidateStepId)}</code> <code>${DRIFT_CODES.stepRenamed}</code></li>`,
        )
        .join('')}</ul>`
    : '<p class="muted">None.</p>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'" />
<meta name="referrer" content="no-referrer" />
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: #0b0f14; color: #e6edf3; font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1180px; margin: 0 auto; }
h1, h2, h3 { line-height: 1.25; }
h1 { margin: 0 0 4px; font-size: 26px; }
h2 { margin: 32px 0 12px; font-size: 19px; border-bottom: 1px solid #26303a; padding-bottom: 6px; }
h3 { margin: 0; font-size: 16px; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
code { background: #161d26; padding: 1px 4px; border-radius: 3px; }
pre { background: #161d26; padding: 12px; overflow-x: auto; border-radius: 6px; }
a { color: #65d6e8; }
.muted { color: #9aa7b4; }
.banner { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; padding: 14px 16px; border-radius: 8px; background: #131a22; border: 1px solid #26303a; margin: 16px 0; }
.banner.pass { border-color: #2f7d4f; }
.banner.fail { border-color: #8a3b3b; }
.badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #26303a; color: #e6edf3; }
.badge.pass { background: #1f5c3a; }
.badge.cosmetic-difference { background: #6b5416; }
.badge.target-loss, .badge.wrong-outcome { background: #7d2c2c; }
.badge.environmental-mismatch { background: #4b3a78; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; }
th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #222c36; vertical-align: top; }
th { color: #9aa7b4; font-weight: 600; font-size: 13px; }
.step { margin: 18px 0; padding: 16px; border: 1px solid #26303a; border-radius: 8px; background: #10161d; }
.step header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.frames { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; margin: 12px 0; }
figure { margin: 0; }
figure img { width: 100%; height: auto; border: 1px solid #26303a; border-radius: 4px; display: block; }
figcaption { font-size: 12px; color: #9aa7b4; margin-bottom: 4px; }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px 16px; margin: 8px 0; }
.metrics div { background: #161d26; padding: 8px 10px; border-radius: 4px; }
.metrics dt { font-size: 12px; color: #9aa7b4; }
.metrics dd { margin: 2px 0 0; }
.reasons { margin: 8px 0; padding-left: 20px; }
footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #26303a; color: #9aa7b4; font-size: 12px; }
</style>
</head>
<body>
<main>
<header>
  <h1>Journey drift report</h1>
  <p class="muted">Baseline <code>${escapeHtml(comparison.baselineDigest.slice(0, 12))}</code> · generated ${escapeHtml(comparison.generatedAt)}</p>
  <div class="banner ${comparison.ok ? 'pass' : 'fail'}">
    <span class="badge ${escapeHtml(comparison.classification)}">${escapeHtml(comparison.classification)}</span>
    <code>${escapeHtml(comparison.code)}</code>
    <strong>${comparison.ok ? 'PASS' : 'FAIL'}</strong>
    <span class="muted">${escapeHtml(`${summary.passed} passed · ${summary.cosmetic} cosmetic · ${summary.targetLoss} target loss · ${summary.wrongOutcome} wrong outcome · ${summary.environmental} environmental · ${summary.missingSteps} missing · ${summary.addedSteps} added`)}</span>
  </div>
  <h2>Rerun</h2>
  <pre><code>${escapeHtml(comparison.rerunCommand)}</code></pre>
</header>

${renderOverallReasons(comparison)}

<section>
  <h2>Environment</h2>
  <p class="muted">Baseline: ${escapeHtml(`${baseline.viewport.width}x${baseline.viewport.height} fps ${baseline.fps ?? 'unknown'} engine ${baseline.engine ?? 'unrecorded'} fonts ${baseline.fonts === null ? 'unrecorded' : baseline.fonts.join(', ') || 'none'} seed ${baseline.fixtureSeed ?? 'unrecorded'}${baseline.appRevision ? ` revision ${baseline.appRevision}` : ''}`)}</p>
  <p class="muted">Candidate: ${escapeHtml(`${candidate.viewport.width}x${candidate.viewport.height} fps ${candidate.fps ?? 'unknown'} engine ${candidate.engine ?? 'unrecorded'} fonts ${candidate.fonts === null ? 'unrecorded' : candidate.fonts.join(', ') || 'none'} seed ${candidate.fixtureSeed ?? 'unrecorded'}${candidate.appRevision ? ` revision ${candidate.appRevision}` : ''}`)}</p>
  <p>Project digest ${comparison.projectChanged ? 'changed' : 'unchanged'}.</p>
  ${envSection}
</section>

<section>
  <h2>Alignment</h2>
  <p>Matched ${alignment.matchedStepIds.length} of ${comparison.differences.length + alignment.missingStepIds.length} baseline steps. Missing and added steps are reported separately from pixel differences.</p>
  <h3>Missing baseline steps</h3>
  ${missingList}
  <h3>Added candidate steps</h3>
  ${addedList}
  <h3>Renamed steps aligned by semantic identity</h3>
  ${renamedRows}
  <h3>Steps without a settled frame</h3>
  ${frameMissingList}
</section>

<section>
  <h2>Steps</h2>
  <table>
    <thead><tr><th>Step</th><th>Target / action</th><th>Classification</th><th>Code</th><th>Changed pixels</th></tr></thead>
    <tbody>${stepRows || '<tr><td colspan="5" class="muted">No steps compared.</td></tr>'}</tbody>
  </table>
  ${detailSections}
</section>

<section>
  <h2>Reviewed masks</h2>
  <p>Masked area of the frame: ${escapeHtml(percent(comparison.maskedAreaRatio))} (cap ${escapeHtml(percent(0.2))}). Thresholds: cosmetic ${escapeHtml(percent(comparison.thresholds?.cosmeticChangedPixels ?? DEFAULT_DRIFT_THRESHOLDS.cosmeticChangedPixels))}, wrong outcome ${escapeHtml(percent(comparison.thresholds?.wrongOutcomeChangedPixels ?? DEFAULT_DRIFT_THRESHOLDS.wrongOutcomeChangedPixels))}, channel ${escapeHtml(String(comparison.thresholds?.changedPixelThreshold ?? DEFAULT_DRIFT_THRESHOLDS.changedPixelThreshold))}.</p>
  ${renderMaskList(comparison.masks)}
</section>

<footer>
  Generated locally by Journey. This report loads no remote resources and runs no scripts.
</footer>
</main>
</body>
</html>
`;
}

function extensionOf(file: string): string {
  const extension = extname(file).toLowerCase();
  if (
    extension === '.jpeg' ||
    extension === '.jpg' ||
    extension === '.png' ||
    extension === '.webp'
  ) {
    return extension;
  }
  return '.png';
}

/** Render a difference overlay: dimmed baseline, changed pixels red, masks amber. */
export function renderOverlayRgb(
  before: RgbImage,
  after: RgbImage,
  masks: readonly MaskRect[] = [],
  changedThreshold: number = DEFAULT_DRIFT_THRESHOLDS.changedPixelThreshold,
): RgbImage {
  if (before.width !== after.width || before.height !== after.height) {
    throw new Error('Cannot overlay frames with different dimensions.');
  }
  const { width, height } = before;
  const out = new Uint8Array(width * height * 3);
  const masked = new Uint8Array(width * height);
  for (const mask of masks) {
    for (let row = mask.y; row < mask.y + mask.height; row += 1) {
      masked.fill(1, row * width + mask.x, row * width + mask.x + mask.width);
    }
  }
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 3;
    const lum = Math.round(
      0.299 * before.data[offset]! +
        0.587 * before.data[offset + 1]! +
        0.114 * before.data[offset + 2]!,
    );
    const base = Math.round(lum * 0.35 + 18);
    let red = base;
    let green = base;
    let blue = base;
    const changed =
      Math.abs(before.data[offset]! - after.data[offset]!) > changedThreshold ||
      Math.abs(before.data[offset + 1]! - after.data[offset + 1]!) > changedThreshold ||
      Math.abs(before.data[offset + 2]! - after.data[offset + 2]!) > changedThreshold;
    if (changed) {
      red = 255;
      green = 64;
      blue = 64;
    }
    if (masked[pixel] === 1) {
      red = Math.round(red * 0.45 + 245 * 0.55);
      green = Math.round(green * 0.45 + 190 * 0.55);
      blue = Math.round(blue * 0.45 + 60 * 0.55);
    }
    out[offset] = red;
    out[offset + 1] = green;
    out[offset + 2] = blue;
  }
  return { width, height, data: out };
}

function encodeOverlayPng(overlay: RgbImage, masks: readonly MaskRect[]): Buffer {
  const canvas = createCanvas(overlay.width, overlay.height);
  const context = canvas.getContext('2d');
  const rgba = new Uint8ClampedArray(overlay.width * overlay.height * 4);
  for (let pixel = 0; pixel < overlay.width * overlay.height; pixel += 1) {
    const source = pixel * 3;
    const target = pixel * 4;
    rgba[target] = overlay.data[source]!;
    rgba[target + 1] = overlay.data[source + 1]!;
    rgba[target + 2] = overlay.data[source + 2]!;
    rgba[target + 3] = 255;
  }
  context.putImageData(new ImageData(rgba, overlay.width, overlay.height), 0, 0);
  context.lineWidth = 2;
  context.strokeStyle = 'rgba(245, 190, 60, 0.95)';
  for (const mask of masks) {
    context.strokeRect(
      mask.x + 1,
      mask.y + 1,
      Math.max(0, mask.width - 2),
      Math.max(0, mask.height - 2),
    );
  }
  return canvas.toBuffer('image/png');
}

/**
 * Write the local report and its image assets under `outDir`. Missing frames
 * are left as "Not available" in the HTML rather than failing the report.
 */
export async function writeDriftReport(
  comparison: DriftComparison,
  options: WriteDriftReportOptions,
): Promise<WriteDriftReportResult> {
  const outDir = options.outDir;
  assertRealDirectory(options.baselineDir, 'report.unsafe-path', 'Baseline directory');
  ensureRealDirectory(outDir, 'report.unsafe-path');
  const assetsDir = join(outDir, 'assets');
  ensureRealDirectory(assetsDir, 'report.unsafe-path');
  const loader = options.imageLoader ?? loadRgbImage;
  const assets: ReportAssets = {};
  const overlayEnabled = options.generateOverlay !== false;
  const threshold = comparison.thresholds.changedPixelThreshold;

  for (const difference of comparison.differences) {
    const step = difference;
    const entry: StepReportAssets = {};
    const prefix = `${String(step.index + 1).padStart(3, '0')}-${safeAssetName(step.stepId)}`;
    const beforeFile = step.before.frameFile;
    const afterFile = step.after.frameFile;
    let beforeSource: string | null = null;
    if (beforeFile && /^frames\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(beforeFile)) {
      const candidatePath = join(options.baselineDir, beforeFile);
      if (existsSync(candidatePath)) {
        assertRegularFile(candidatePath, 'report.unsafe-path', 'Baseline frame');
        beforeSource = candidatePath;
      }
    }
    let afterSource: string | null = null;
    if (afterFile) {
      const candidatePath = framePath(join(options.runDir, 'frames'), afterFile);
      if (existsSync(candidatePath)) {
        assertRegularFile(candidatePath, 'report.unsafe-path', 'Candidate frame');
        afterSource = candidatePath;
      }
    }

    let beforeImage: RgbImage | null = null;
    let afterImage: RgbImage | null = null;
    if (beforeSource !== null) {
      const name = `${prefix}-before${extensionOf(beforeSource)}`;
      writeFileAtomic(join(assetsDir, name), readFrameBytes(beforeSource));
      entry.before = `assets/${name}`;
      beforeImage = await loader(beforeSource, { role: 'baseline', stepId: step.stepId });
    }
    if (afterSource !== null) {
      const name = `${prefix}-after${extensionOf(afterSource)}`;
      writeFileAtomic(join(assetsDir, name), readFrameBytes(afterSource));
      entry.after = `assets/${name}`;
      afterImage = await loader(afterSource, { role: 'candidate', stepId: step.stepId });
    }
    if (
      overlayEnabled &&
      beforeImage !== null &&
      afterImage !== null &&
      beforeImage.width === afterImage.width &&
      beforeImage.height === afterImage.height
    ) {
      const masks = step.pixel?.excludedRegions ?? [];
      const overlay = renderOverlayRgb(beforeImage, afterImage, masks, threshold);
      const name = `${prefix}-overlay.png`;
      writeFileAtomic(join(assetsDir, name), encodeOverlayPng(overlay, masks));
      entry.overlay = `assets/${name}`;
    }
    assets[step.stepId] = entry;
  }

  const html = renderDriftReportHtml(comparison, assets);
  const reportPath = join(outDir, 'report.html');
  writeFileAtomic(reportPath, html);
  return { reportPath, html, assets };
}
