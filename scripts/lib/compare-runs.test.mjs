import { describe, expect, it } from 'vitest';
import { parseCompareArgs, parsePsnrLog, samplePsnr } from './compare-runs.mjs';

const frames = (count, psnr = 30) =>
  Array.from({ length: count }, (_, index) => ({
    n: index + 1,
    psnr: typeof psnr === 'function' ? psnr(index + 1) : psnr,
  }));

describe('parseCompareArgs', () => {
  it('parses runs and options with defaults', () => {
    expect(parseCompareArgs(['run-a', 'run-b', '--samples', '4', '--json', 'out.json'])).toEqual({
      runA: 'run-a',
      runB: 'run-b',
      samples: 4,
      out: 'artifacts/comparison.mp4',
      jsonFile: 'out.json',
      requestedFont: null,
    });
  });

  it('reports a missing value instead of accepting undefined or the next option', () => {
    for (const option of ['--out', '--font', '--json', '--samples']) {
      expect(parseCompareArgs(['run-a', 'run-b', option])).toEqual({
        error: `${option} requires a value.`,
      });
      expect(parseCompareArgs(['run-a', 'run-b', option, '--json'])).toEqual({
        error: `${option} requires a value.`,
      });
    }
  });

  it('rejects unknown options, duplicate options, bad sample counts and wrong arity', () => {
    expect(parseCompareArgs(['run-a', 'run-b', '--fast'])).toEqual({
      error: 'Unknown option: --fast',
    });
    expect(parseCompareArgs(['run-a', 'run-b', '--out', 'a', '--out', 'b'])).toEqual({
      error: '--out was provided more than once.',
    });
    expect(parseCompareArgs(['run-a', 'run-b', '--samples', '1'])).toEqual({
      error: '--samples must be an integer of at least 2.',
    });
    expect(parseCompareArgs(['run-a'])).toEqual({ error: 'Expected two runs: <runA> <runB>.' });
  });
});

describe('parsePsnrLog', () => {
  it('parses numeric and infinite PSNR values', () => {
    const log = [
      'n:1 mse_avg:12.50 psnr_avg:37.10',
      'n:2 mse_avg:0.00 psnr_avg:inf',
      'n:3 mse_avg:1.00 psnr_avg:41.00',
    ].join('\r\n');

    expect(parsePsnrLog(log)).toEqual([
      { n: 1, psnr: 37.1 },
      { n: 2, psnr: Infinity },
      { n: 3, psnr: 41 },
    ]);
  });
});

describe('samplePsnr', () => {
  it('samples only frames inside the shorter run', () => {
    // 120 frames at 30 fps cover 4 s; the shorter run ends at 3.333 s.
    const result = samplePsnr(frames(120), { samples: 8, duration: 3.333, fps: 30 });

    expect(result.samples).toHaveLength(8);
    expect(result.samples.every((entry) => entry.tMs < 3333)).toBe(true);
    expect(result.samples.map((entry) => entry.tMs)).toEqual([
      200, 600, 1033, 1433, 1867, 2267, 2700, 3100,
    ]);
  });

  it('reports infinite PSNR for identical videos', () => {
    const result = samplePsnr(frames(30, Infinity), { samples: 4, duration: 1, fps: 30 });

    expect(result.samples.every((entry) => entry.psnr === 'inf')).toBe(true);
    expect(result.meanPsnr).toBe('inf');
    expect(result.minPsnr).toBe('inf');
  });

  it('uses finite samples when some frames are identical', () => {
    const result = samplePsnr(
      frames(30, (n) => (n <= 15 ? Infinity : 20)),
      { samples: 4, duration: 1, fps: 30 },
    );

    expect(result.samples.map((entry) => entry.psnr)).toEqual(['inf', 'inf', 20, 20]);
    expect(result.meanPsnr).toBe(20);
    expect(result.minPsnr).toBe(20);
  });

  it('caps the sample count and rejects runs with no overlapping frame', () => {
    expect(samplePsnr(frames(2), { samples: 8, duration: 1, fps: 30 }).samples).toHaveLength(2);
    expect(() => samplePsnr(frames(30), { samples: 2, duration: 0, fps: 30 })).toThrow(
      /shorter run/,
    );
  });
});
