import { describe, expect, it } from 'vitest';
import { discoveryTruncationMessage, type DiscoveryDiagnostics } from './index.js';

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

describe('discoveryTruncationMessage', () => {
  it('returns null when discovery finished on its own or was cancelled', () => {
    expect(discoveryTruncationMessage(undefined)).toBeNull();
    expect(discoveryTruncationMessage(diagnostics())).toBeNull();
    expect(discoveryTruncationMessage(diagnostics({ stopReason: 'cancelled' }))).toBeNull();
  });

  it('returns null for older diagnostics without recorded limits', () => {
    const legacy = diagnostics({ stopReason: 'page-limit' });
    delete (legacy as Partial<DiscoveryDiagnostics>).limits;
    expect(discoveryTruncationMessage(legacy)).toBeNull();
  });

  it('names the exact page limit and a larger retry value', () => {
    expect(discoveryTruncationMessage(diagnostics({ stopReason: 'page-limit' }))).toBe(
      'Discovery stopped at the page limit (10 pages); retry with --max-pages 20 to scan more.',
    );
  });

  it('names the timeout in seconds and a larger retry value', () => {
    expect(discoveryTruncationMessage(diagnostics({ stopReason: 'timeout' }))).toBe(
      'Discovery stopped at the discovery timeout (60 s); retry with --discovery-timeout 120 to scan more.',
    );
  });

  it('names the depth limit and the next depth value', () => {
    expect(discoveryTruncationMessage(diagnostics({ stopReason: 'depth-limit' }))).toBe(
      'Discovery stopped at the depth limit (2 levels); retry with --max-depth 3 to scan more.',
    );
    expect(
      discoveryTruncationMessage(
        diagnostics({
          stopReason: 'depth-limit',
          limits: { maxPages: 10, maxDepth: 0, timeoutMs: 60_000 },
        }),
      ),
    ).toBe(
      'Discovery stopped at the depth limit (0 levels); retry with --max-depth 1 to scan more.',
    );
  });

  it('uses the singular form for a one-page limit', () => {
    expect(
      discoveryTruncationMessage(
        diagnostics({
          stopReason: 'page-limit',
          limits: { maxPages: 1, maxDepth: 0, timeoutMs: 45_000 },
        }),
      ),
    ).toBe('Discovery stopped at the page limit (1 page); retry with --max-pages 2 to scan more.');
  });
});
