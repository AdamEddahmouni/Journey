import type { PresentationElement } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import {
  captionRows,
  newCaptionElement,
  nextCaptionStartMs,
  updateCaptionAnchor,
  updateCaptionDuration,
  updateCaptionStart,
} from './captions.js';

const caption = (raw: Record<string, unknown>): PresentationElement =>
  ({
    id: 'caption-1',
    kind: 'caption',
    text: 'Caption',
    ...raw,
  }) as PresentationElement;

describe('caption list helpers', () => {
  it('resolves end-anchored captions and sorts rows by start time', () => {
    const rows = captionRows(
      [
        { id: 'title-1', kind: 'title', text: 'Title' } as PresentationElement,
        caption({ id: 'late', text: 'Last', fromMs: 5_000, durationMs: 1_000 }),
        caption({ id: 'outro', text: 'Outro', anchor: 'end', durationMs: 2_000 }),
      ],
      10_000,
    );
    expect(rows.map((row) => row.id)).toEqual(['late', 'outro']);
    expect(rows[1]).toMatchObject({ startMs: 8_000, endMs: 10_000, durationMs: 2_000 });
    expect(rows[0]?.element).toMatchObject({ id: 'late', fromMs: 5_000 });
  });

  it('omits empty caption windows', () => {
    const endAnchored = caption({ id: 'edge', anchor: 'end', durationMs: 2_000 });
    // A zero-length composition still resolves to an empty window.
    expect(captionRows([endAnchored], 0)).toEqual([]);
  });

  it('appends new captions after the current list and clamps near the end', () => {
    const existing = [
      caption({ id: 'a', fromMs: 0, durationMs: 1_000 }),
      caption({ id: 'b', fromMs: 1_000, durationMs: 2_000 }),
    ];
    expect(nextCaptionStartMs([], 20_000)).toBe(0);
    expect(nextCaptionStartMs(existing, 20_000)).toBe(3_000);
    expect(nextCaptionStartMs(existing, 4_000)).toBe(2_000);
    expect(nextCaptionStartMs(existing, 500)).toBe(0);
  });

  it('creates a schema-shaped caption with a fitting duration', () => {
    const created = newCaptionElement([], 20_000, 'new-1');
    expect(created).toEqual({
      id: 'new-1',
      kind: 'caption',
      text: 'New caption',
      fromMs: 0,
      durationMs: 2_000,
    });
    expect(newCaptionElement([], 800, 'new-2')).toMatchObject({
      fromMs: 0,
      durationMs: 800,
    });
    const after = newCaptionElement(
      [caption({ id: 'a', fromMs: 0, durationMs: 4_000 })],
      20_000,
      'new-3',
    );
    expect(after).toMatchObject({ fromMs: 4_000, durationMs: 2_000 });
  });

  it('editing the start clears an end anchor and preserves the visible duration', () => {
    const endAnchored = caption({ id: 'end', anchor: 'end', durationMs: 2_000 });
    const moved = updateCaptionStart(endAnchored, 500, 2_000);
    expect(moved).toMatchObject({ id: 'end', kind: 'caption', fromMs: 500, durationMs: 2_000 });
    expect('anchor' in moved).toBe(false);
    expect(updateCaptionStart(moved, -50)).toMatchObject({ fromMs: 0 });
    expect(updateCaptionStart(moved, 9_999_999)).toMatchObject({ fromMs: 3_600_000 });
    expect(updateCaptionStart(moved, Number.NaN)).toMatchObject({ fromMs: 500 });
  });

  it('clamps duration edits and keeps the anchor behaviour', () => {
    const element = caption({ id: 'a', anchor: 'end', durationMs: 2_000 });
    expect(updateCaptionDuration(element, 50).durationMs).toBe(100);
    expect(updateCaptionDuration(element, 500_000).durationMs).toBe(120_000);
    expect(updateCaptionDuration(element, Number.NaN).durationMs).toBe(2_000);
    const updated = updateCaptionDuration(element, 1_500);
    expect(updated).toMatchObject({ anchor: 'end', durationMs: 1_500 });
    // Original element is not mutated.
    expect(element.durationMs).toBe(2_000);
    expect(updateCaptionDuration(caption({ id: 'bare' }), Number.NaN).durationMs).toBe(2_000);
  });

  it('falls back to the protocol default caption duration when start clears an end anchor', () => {
    const bare = caption({ id: 'bare', anchor: 'end' });
    expect(updateCaptionStart(bare, 500)).toMatchObject({ fromMs: 500, durationMs: 2_000 });
    const invalid = caption({ id: 'invalid', anchor: 'end', durationMs: Number.NaN });
    expect(updateCaptionStart(invalid, 500)).toMatchObject({ fromMs: 500, durationMs: 2_000 });
  });

  it('updates the anchor independently of stored timing fields', () => {
    const start = caption({ id: 'a', fromMs: 500, durationMs: 1_500, layer: 3 });
    const end = updateCaptionAnchor(start, 'end');
    expect(end).toEqual({ ...start, anchor: 'end' });
    const back = updateCaptionAnchor(end, 'start');
    expect(back).toEqual(start);
    expect('anchor' in back).toBe(false);
  });
});
