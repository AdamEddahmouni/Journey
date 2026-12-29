import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscoveryBudget, discoveryStopReason } from './budgets.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('DiscoveryBudget', () => {
  it('tracks one shared deadline and clamps phase timeouts', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
    const budget = new DiscoveryBudget(45_000);

    expect(budget.remainingMs()).toBe(45_000);
    expect(budget.navigationTimeoutMs()).toBe(15_000);
    expect(budget.settleBudgetMs(2_500)).toBe(2_500);
    expect(budget.settleBudgetMs(undefined)).toBe(2_500);
    expect(budget.canStartProbe()).toBe(true);

    vi.advanceTimersByTime(10_000);
    expect(budget.elapsedMs).toBe(10_000);
    expect(budget.remainingMs()).toBe(35_000);
    expect(budget.expired()).toBe(false);

    vi.advanceTimersByTime(35_000);
    expect(budget.elapsedMs).toBe(45_000);
    expect(budget.expired()).toBe(true);
    expect(budget.navigationTimeoutMs()).toBe(1_000);
    expect(budget.settleBudgetMs(2_500)).toBe(0);
    expect(budget.canStartProbe()).toBe(false);
  });

  it('keeps a one-second reserve before settling and probing', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
    const budget = new DiscoveryBudget(11_000);

    vi.advanceTimersByTime(9_000);
    expect(budget.remainingMs()).toBe(2_000);
    expect(budget.settleBudgetMs(2_500)).toBe(1_000);
    expect(budget.canStartProbe()).toBe(true);

    vi.advanceTimersByTime(1_000);
    expect(budget.remainingMs()).toBe(1_000);
    expect(budget.canStartProbe()).toBe(false);
    expect(budget.settleBudgetMs(2_500)).toBe(0);
  });

  it('clamps navigation to the minimum and settle to zero on a short run', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
    const budget = new DiscoveryBudget(500);

    expect(budget.navigationTimeoutMs()).toBe(1_000);
    expect(budget.settleBudgetMs(2_500)).toBe(0);
  });
});

describe('discoveryStopReason', () => {
  const base = {
    cancelled: false,
    pagesVisited: 1,
    maxPages: 10,
    queued: 0,
    expired: false,
    depthLimitReached: false,
  };

  it('reports cancellation before any other reason', () => {
    expect(
      discoveryStopReason({
        cancelled: true,
        pagesVisited: 10,
        maxPages: 10,
        queued: 2,
        expired: true,
        depthLimitReached: true,
      }),
    ).toBe('cancelled');
  });

  it('reports page limit before timeout when both are reached', () => {
    expect(
      discoveryStopReason({
        cancelled: false,
        pagesVisited: 10,
        maxPages: 10,
        queued: 2,
        expired: true,
        depthLimitReached: true,
      }),
    ).toBe('page-limit');
  });

  it('reports timeout only when links remain queued', () => {
    expect(discoveryStopReason({ ...base, queued: 2, expired: true })).toBe('timeout');
    expect(discoveryStopReason({ ...base, queued: 0, expired: true })).toBe('queue-empty');
    expect(discoveryStopReason({ ...base, queued: 2, expired: false })).toBe('queue-empty');
  });

  it('reports a depth limit only after page and time limits', () => {
    expect(discoveryStopReason({ ...base, depthLimitReached: true })).toBe('depth-limit');
    expect(
      discoveryStopReason({ ...base, queued: 2, expired: true, depthLimitReached: true }),
    ).toBe('timeout');
    expect(discoveryStopReason({ ...base, queued: 0, depthLimitReached: false })).toBe(
      'queue-empty',
    );
  });
});
