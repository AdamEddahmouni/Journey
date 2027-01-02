import { describe, expect, it } from 'vitest';
import { buildCoverageSummary } from './coverage-summary.mjs';

describe('coverage summary formatter', () => {
  it('formats every metric with percentages and raw counts', () => {
    const markdown = buildCoverageSummary({
      total: {
        statements: { total: 1000, covered: 750, skipped: 0, pct: 75 },
        branches: { total: 400, covered: 300, skipped: 0, pct: 75 },
        functions: { total: 200, covered: 150, skipped: 0, pct: 75 },
        lines: { total: 900, covered: 675, skipped: 0, pct: 75 },
      },
    });
    expect(markdown).toContain('| Statements | 75.00% (750/1000) |');
    expect(markdown).toContain('| Branches | 75.00% (300/400) |');
    expect(markdown).toContain('| Functions | 75.00% (150/200) |');
    expect(markdown).toContain('| Lines | 75.00% (675/900) |');
    expect(markdown).toContain('coverage-report');
  });

  it('handles fractional percentages and missing metric objects', () => {
    const markdown = buildCoverageSummary({
      total: {
        statements: { total: 3, covered: 2, skipped: 0, pct: 66.6666 },
      },
    });
    expect(markdown).toContain('| Statements | 66.67% (2/3) |');
    expect(markdown).toContain('| Branches | n/a |');
  });

  it('rejects documents without a total object', () => {
    expect(() => buildCoverageSummary({})).toThrow(/total/);
    expect(() => buildCoverageSummary(null)).toThrow(/total/);
  });
});
