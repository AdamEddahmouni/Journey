import { describe, expect, it } from 'vitest';
import { sampleStddev } from './benchmark-stats.mjs';

describe('sampleStddev', () => {
  it('returns null for zero or one sample', () => {
    expect(sampleStddev([])).toBeNull();
    expect(sampleStddev([42])).toBeNull();
  });

  it('matches the sample standard deviation for a fixed series', () => {
    const values = [2, 4, 4, 4, 5, 5, 7, 9];
    // Bessel-corrected sample stddev (n − 1 denominator).
    expect(sampleStddev(values)).toBeCloseTo(2.138, 2);
  });

  it('treats identical samples as zero spread', () => {
    expect(sampleStddev([10, 10, 10])).toBe(0);
  });
});
