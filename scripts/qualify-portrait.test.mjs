import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./qualify-portrait.mjs', import.meta.url));
const presets = {
  '9:16': { viewport: { width: 450, height: 800 }, presentation: { width: 1080, height: 1920 } },
  '1:1': { viewport: { width: 800, height: 800 }, presentation: { width: 1080, height: 1080 } },
  '4:5': { viewport: { width: 720, height: 900 }, presentation: { width: 1080, height: 1350 } },
};
function valid(id) {
  const preset = presets[id];
  return {
    status: 'recorded-exported',
    capture: { frames: 60, viewport: preset.viewport, timelineViewport: preset.viewport },
    export: {
      video: 'video.mp4',
      ffprobe: { ...preset.presentation, decodedFrames: 60, durationSeconds: 2 },
      decode: { ok: true, exitCode: 0, errors: [] },
    },
    media: { contactSheet: 'contact.jpg' },
    visualReview: null,
  };
}
function attach(formats) {
  const dir = mkdtempSync(join(tmpdir(), 'journey-portrait-review-'));
  try {
    const reportPath = join(dir, 'report.json');
    const reviewPath = join(dir, 'review.json');
    writeFileSync(
      reportPath,
      JSON.stringify({
        capture: { formats: presets },
        workloads: [{ id: 'example', workload: 'example', status: 'recorded-exported', formats }],
        summary: {},
        limits: [],
      }),
    );
    writeFileSync(
      reviewPath,
      JSON.stringify({
        reviewer: 'test reviewer',
        formats: Object.fromEntries(
          Object.keys(presets).map((id) => [id, { example: { verdict: 'Pass' } }]),
        ),
      }),
    );
    const result = spawnSync(
      process.execPath,
      [script, '--attach-review-only', '--out', dir, '--review', reviewPath],
      { encoding: 'utf8' },
    );
    return {
      status: result.status,
      stderr: result.stderr,
      report: JSON.parse(readFileSync(reportPath, 'utf8')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
describe('native format visual review attachment', () => {
  it('cannot promote invalid evidence or override an aggregate failure', () => {
    const square = valid('1:1');
    square.export.decode = { ok: false, exitCode: 1, errors: ['decode failed'] };
    const crop = { ...valid('4:5'), status: 'failed', visualReview: { verdict: 'Pass' } };
    const { status, report } = attach({ '9:16': valid('9:16'), '1:1': square, '4:5': crop });
    expect(status).toBe(1);
    expect(report.summary).toMatchObject({
      formatCases: 3,
      recordedExported: 1,
      failed: 2,
      visuallyReviewed: 1,
    });
    expect(report.workloads[0].status).toBe('failed');
    expect(report.workloads[0].formats['1:1'].visualReview).toBeNull();
    expect(report.workloads[0].formats['4:5'].visualReview).toBeNull();
    expect(report.summary.matrix.example['1:1']).toMatch(/^Unsupported/);
    expect(report.summary.matrix.example['4:5']).toMatch(/^Unsupported/);
  });
  it('counts all valid reviewed exports without treating them as failed', () => {
    const { status, report } = attach(
      Object.fromEntries(Object.keys(presets).map((id) => [id, valid(id)])),
    );
    expect(status).toBe(0);
    expect(report.summary).toMatchObject({
      formatCases: 3,
      recordedExported: 3,
      failed: 0,
      visuallyReviewed: 3,
    });
    expect(report.workloads[0].status).toBe('visually-reviewed');
  });
});
