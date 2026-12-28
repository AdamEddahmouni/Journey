import { describe, expect, it } from 'vitest';
import { finiteSampleValues, sampleStddev } from './benchmark-stats.mjs';

describe('sampleStddev', () => {
  it('returns null for zero or one finite sample', () => {
    expect(sampleStddev([])).toBeNull();
    expect(sampleStddev([42])).toBeNull();
  });

  it('matches the sample standard deviation for a fixed series', () => {
    const values = [2, 4, 4, 4, 5, 5, 7, 9];
    expect(sampleStddev(values)).toBeCloseTo(2.138, 2);
  });

  it('treats identical samples as zero spread', () => {
    expect(sampleStddev([10, 10, 10])).toBe(0);
  });

  it('ignores null, undefined, NaN and Infinity so stddev never becomes NaN', () => {
    expect(sampleStddev([1, null, 3, undefined, 5, NaN, 7, Infinity, -Infinity])).toBeCloseTo(
      2.582,
      2,
    );
    expect(finiteSampleValues([1, null, NaN])).toEqual([1]);
    expect(sampleStddev([NaN, Infinity])).toBeNull();
    expect(sampleStddev([Number.NaN, Number.POSITIVE_INFINITY])).toBeNull();
  });
});
