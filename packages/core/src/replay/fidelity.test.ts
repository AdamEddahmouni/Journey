import { describe, expect, it } from 'vitest';
import {
  frameDrift,
  REPLAY_FIDELITY_TOLERANCE,
  summarizeFidelity,
  type FrameDrift,
} from './fidelity.js';

describe('frame drift', () => {
  it('reports zero for identical frames', () => {
    const frame = Uint8Array.from([10, 20, 30, 40, 50, 60]);
    expect(frameDrift(frame, frame)).toEqual({ meanAbsDiff: 0, changedPixels: 0 });
  });

  it('averages the absolute channel difference', () => {
    const original = Uint8Array.from([0, 0, 0, 0, 0, 0]);
    const replay = Uint8Array.from([255, 0, 0, 0, 0, 0]);
    // One channel differs by 255 across six channel values.
    expect(frameDrift(original, replay).meanAbsDiff).toBeCloseTo(255 / 6 / 255);
  });

  it('counts a pixel as changed only above the threshold', () => {
    const original = Uint8Array.from([0, 0, 0, 0, 0, 0]);
    const atThreshold = Uint8Array.from([16, 0, 0, 0, 0, 0]);
    const aboveThreshold = Uint8Array.from([17, 0, 0, 0, 0, 0]);
    expect(frameDrift(original, atThreshold).changedPixels).toBe(0);
    expect(frameDrift(original, aboveThreshold).changedPixels).toBe(0.5);
  });

  it('rejects frames of different sizes', () => {
    expect(() => frameDrift(Uint8Array.from([0, 0, 0]), Uint8Array.from([0, 0]))).toThrow(
      /size mismatch/,
    );
  });

  it('rejects empty or non-RGB frames', () => {
    expect(() => frameDrift(new Uint8Array(), new Uint8Array())).toThrow(/RGB/);
    expect(() => frameDrift(Uint8Array.from([0, 0]), Uint8Array.from([0, 0]))).toThrow(/RGB/);
  });
});

describe('fidelity report', () => {
  const drift = (meanAbsDiff: number): FrameDrift => ({ meanAbsDiff, changedPixels: 0 });

  it('summarizes the mean, nearest-rank p95 and the worst frame', () => {
    const report = summarizeFidelity([drift(0.001), drift(0.01), drift(0.004), drift(0.002)], {
      fps: 10,
    });
    // Ascending: 0.001, 0.002, 0.004, 0.01; rank ceil(0.95 * 4) = 4.
    expect(report.p95).toBeCloseTo(0.01);
    expect(report.mean).toBeCloseTo(0.00425);
    expect(report.max).toBeCloseTo(0.01);
    expect(report.worstFrame).toBe(1);
    expect(report.worstAtMs).toBe(100);
    expect(report.withinTolerance).toBe(true);
    expect(report.failures).toEqual([]);
  });

  it('fails a run that exceeds the documented tolerance', () => {
    const report = summarizeFidelity([drift(REPLAY_FIDELITY_TOLERANCE.mean * 2)], { fps: 30 });
    expect(report.withinTolerance).toBe(false);
    expect(report.failures.join(' ')).toMatch(/mean drift/);
  });

  it('enforces each tolerance dimension separately', () => {
    // Mean passes, p95 and max fail when one frame is far off: with ten
    // frames the nearest-rank p95 is the worst value.
    const drifts = Array.from({ length: 10 }, () => drift(0));
    drifts[7] = drift(REPLAY_FIDELITY_TOLERANCE.max * 2);
    const report = summarizeFidelity(drifts, { fps: 30 });
    expect(report.withinTolerance).toBe(false);
    expect(report.failures.join(' ')).toMatch(/p95 drift/);
    expect(report.failures.join(' ')).toMatch(/worst frame/);
    expect(report.failures.join(' ')).not.toMatch(/mean drift/);
  });

  it('rejects an empty run and an invalid rate', () => {
    expect(() => summarizeFidelity([], { fps: 30 })).toThrow(/No frame pairs/);
    expect(() => summarizeFidelity([drift(0)], { fps: 0 })).toThrow(/positive/);
  });
});
