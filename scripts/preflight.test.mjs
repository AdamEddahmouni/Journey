import { describe, expect, it } from 'vitest';
import { evaluatePreflight, nodeVersionSupported } from './preflight.mjs';

const goodProbe = () => ({
  platform: { os: 'linux', arch: 'x64', release: 'test', memoryGiB: 8 },
  nodeVersion: 'v24.22.1',
  pnpmVersion: '11.9.0',
  tools: { ffmpeg: true, ffprobe: true },
  toolVersions: { ffmpeg: 'ffmpeg version test', ffprobe: 'ffprobe version test' },
  chromium: { available: true, detail: 'Chromium 161 starts (test path).' },
  canvas: { loaded: true, fontFamilies: 12, sampleTextWidth: 123.4, detail: '' },
});

describe('nodeVersionSupported', () => {
  it.each([
    ['v22.13.0', true],
    ['v22.12.9', false],
    ['v24.0.0', true],
    ['v26.1.0', true],
    ['v23.1.0', false],
    ['v25.0.0', false],
    ['v20.11.0', false],
    ['not-a-version', false],
  ])('%s -> %s', (version, expected) => {
    expect(nodeVersionSupported(version)).toBe(expected);
  });
});

describe('evaluatePreflight', () => {
  it('passes when every tool and font check is ready', () => {
    const report = evaluatePreflight(goodProbe());
    expect(report.ok).toBe(true);
    expect(report.checks.map((check) => check.name)).toEqual([
      'platform',
      'node',
      'pnpm',
      'ffmpeg',
      'ffprobe',
      'chromium',
      'fonts',
    ]);
    expect(report.checks.every((check) => check.status === 'pass')).toBe(true);
    expect(report.checks[0].detail).toContain('linux x64');
    expect(report.checks[0].detail).toContain('8 GiB RAM');
    expect(report.checks.find((check) => check.name === 'ffmpeg').detail).toContain(
      'ffmpeg version test',
    );
  });

  it('fails with a hint when a tool is missing', () => {
    const probe = goodProbe();
    probe.tools.ffmpeg = false;
    const report = evaluatePreflight(probe);
    expect(report.ok).toBe(false);
    const ffmpeg = report.checks.find((check) => check.name === 'ffmpeg');
    expect(ffmpeg).toMatchObject({ status: 'fail' });
    expect(ffmpeg.hint).toContain('FFmpeg');
  });

  it('fails for an unsupported Node or missing/old pnpm', () => {
    const oldNode = evaluatePreflight({ ...goodProbe(), nodeVersion: 'v20.1.0' });
    expect(oldNode.ok).toBe(false);
    expect(oldNode.checks.find((check) => check.name === 'node').hint).toContain('Node 22.13');
    const noPnpm = evaluatePreflight({ ...goodProbe(), pnpmVersion: null });
    expect(noPnpm.checks.find((check) => check.name === 'pnpm')).toMatchObject({ status: 'fail' });
    const oldPnpm = evaluatePreflight({ ...goodProbe(), pnpmVersion: '10.4.0' });
    expect(oldPnpm.checks.find((check) => check.name === 'pnpm').status).toBe('fail');
  });

  it('fails when Chromium cannot start', () => {
    const report = evaluatePreflight({
      ...goodProbe(),
      chromium: { available: false, detail: 'libglib-2.0.so.0: cannot open shared object file' },
    });
    expect(report.ok).toBe(false);
    const chromium = report.checks.find((check) => check.name === 'chromium');
    expect(chromium.status).toBe('fail');
    expect(chromium.detail).toContain('libglib');
    expect(chromium.hint).toContain('playwright install chromium');
  });

  it('fails when canvas cannot load or sees no usable fonts', () => {
    const noCanvas = evaluatePreflight({
      ...goodProbe(),
      canvas: { loaded: false, fontFamilies: 0, sampleTextWidth: 0, detail: 'module missing' },
    });
    expect(noCanvas.ok).toBe(false);
    expect(noCanvas.checks.find((check) => check.name === 'canvas').status).toBe('fail');

    const noFonts = evaluatePreflight({
      ...goodProbe(),
      canvas: { loaded: true, fontFamilies: 0, sampleTextWidth: 0, detail: '' },
    });
    expect(noFonts.ok).toBe(false);
    const fonts = noFonts.checks.find((check) => check.name === 'fonts');
    expect(fonts.status).toBe('fail');
    expect(fonts.hint).toContain('$HOME/.fonts');

    const zeroWidth = evaluatePreflight({
      ...goodProbe(),
      canvas: { loaded: true, fontFamilies: 3, sampleTextWidth: 0, detail: '' },
    });
    expect(zeroWidth.ok).toBe(false);
  });
});
