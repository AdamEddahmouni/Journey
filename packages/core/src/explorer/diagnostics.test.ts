import { describe, expect, it } from 'vitest';
import { discoveryTruncation, type DiscoveryDiagnostics } from './index.js';

function diagnostics(overrides: Partial<DiscoveryDiagnostics> = {}): DiscoveryDiagnostics {
  return {
    elapsedMs: 1_000,
    pagesVisited: 10,
    pagesSkipped: 0,
    linksDiscovered: 30,
    linksQueued: 20,
    linksFiltered: 0,
    stopReason: 'queue-empty',
    limits: { maxPages: 10, maxDepth: 2, timeoutMs: 60_000 },
    inaccessible: { viewsWithoutControl: 0, hiddenElementsWithoutPrerequisite: 0 },
    unsupportedInteractions: [],
    ...overrides,
  };
}

describe('discoveryTruncation', () => {
  it('returns null when discovery finished on its own or was cancelled', () => {
    expect(discoveryTruncation(undefined)).toBeNull();
    expect(discoveryTruncation(diagnostics())).toBeNull();
    expect(discoveryTruncation(diagnostics({ stopReason: 'cancelled' }))).toBeNull();
  });

  it('names the exact page limit and a larger retry value', () => {
    expect(discoveryTruncation(diagnostics({ stopReason: 'page-limit' }))).toEqual({
      kind: 'page-limit',
      limit: 10,
      retry: '--max-pages 20',
      message:
        'Discovery stopped at the page limit (10 pages); retry with --max-pages 20 to scan more.',
    });
  });

  it('names the timeout in seconds and a larger retry value', () => {
    expect(discoveryTruncation(diagnostics({ stopReason: 'timeout' }))).toEqual({
      kind: 'timeout',
      limit: 60_000,
      retry: '--discovery-timeout 120',
      message:
        'Discovery stopped at the discovery timeout (60 s); retry with --discovery-timeout 120 to scan more.',
    });
  });

  it('uses the singular form for a one-page limit', () => {
    const truncation = discoveryTruncation(
      diagnostics({
        stopReason: 'page-limit',
        limits: { maxPages: 1, maxDepth: 0, timeoutMs: 45_000 },
      }),
    );
    expect(truncation?.message).toBe(
      'Discovery stopped at the page limit (1 page); retry with --max-pages 2 to scan more.',
    );
  });
});
