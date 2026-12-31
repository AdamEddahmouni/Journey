import type { Presentation } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import {
  captionCheckMessages,
  clipCleanupMessage,
  clipRangeForScene,
  clipRangeForTransition,
  formatClipBytes,
  containRectPercent,
  exportChangeLabels,
  linkRecordedScenes,
  nearestCachedPreviewTime,
  nearestFrameIndex,
  nearestPreviewFrame,
  previewEffectSummary,
  previewFrameUrl,
  previewPrefetchTimes,
  previewTimeForPlayhead,
  previewTimeForScene,
  scenePreviewFrame,
  type PreviewFrame,
  type PreviewScene,
} from './preview.js';

const frames: PreviewFrame[] = [
  { file: '001.jpg', tMs: 100 },
  { file: '002.jpg', tMs: 900 },
  { file: '003.jpg', tMs: 1_700 },
];

const scene = (startMs: number, durationMs: number): PreviewScene => ({
  label: 'Scene',
  scene: null,
  startMs,
  durationMs,
  endMs: startMs + durationMs,
});

describe('scene preview helpers', () => {
  it('maps the planning playhead fraction onto the recorded clock', () => {
    expect(previewTimeForPlayhead(0, 4_000, 2_000)).toBe(0);
    expect(previewTimeForPlayhead(1_000, 4_000, 2_000)).toBe(500);
    expect(previewTimeForPlayhead(5_000, 4_000, 2_000)).toBe(2_000);
    expect(previewTimeForPlayhead(1_000, 0, 2_000)).toBe(0);
    expect(previewTimeForPlayhead(1_000, 4_000, 0)).toBe(0);
  });

  it('picks the nearest frame and prefers the earlier frame on a tie', () => {
    expect(nearestFrameIndex(frames, 0)).toBe(0);
    expect(nearestFrameIndex(frames, 480)).toBe(0);
    expect(nearestFrameIndex(frames, 520)).toBe(1);
    expect(nearestFrameIndex(frames, 1_600)).toBe(2);
    expect(nearestFrameIndex([], 100)).toBe(-1);
    expect(nearestPreviewFrame(frames, 900)?.file).toBe('002.jpg');
    expect(nearestPreviewFrame([], 900)).toBeNull();
  });

  it('selects a representative frame at each scene midpoint', () => {
    // Scene midpoint 1,000 on a 4,000ms timeline maps to 500ms on a 2,000ms run.
    expect(scenePreviewFrame(frames, scene(0, 2_000), 4_000, 2_000)?.file).toBe('001.jpg');
    // Scene midpoint 3,000 maps to 1,500ms -> nearest is 1,700ms.
    expect(scenePreviewFrame(frames, scene(2_000, 2_000), 4_000, 2_000)?.file).toBe('003.jpg');
    expect(scenePreviewFrame([], scene(0, 1_000), 1_000, 1_000)).toBeNull();
  });

  it('links Studio scenes to recorded scene spans by label and index', () => {
    const studioScenes: PreviewScene[] = [
      { label: 'Overview', scene: 'Overview', startMs: 0, durationMs: 2_000, endMs: 2_000 },
      { label: 'Pricing', scene: 'Pricing', startMs: 2_000, durationMs: 1_000, endMs: 3_000 },
      { label: 'FAQ', scene: 'FAQ', startMs: 3_000, durationMs: 1_000, endMs: 4_000 },
    ];
    const recorded = [
      { scene: 'Overview', startMs: 0, endMs: 1_879 },
      { scene: 'Pricing', startMs: 1_879, endMs: 2_694 },
      { scene: 'FAQ', startMs: 2_694, endMs: 4_000 },
    ];
    const linked = linkRecordedScenes(studioScenes, recorded);
    expect(linked.map((scene) => scene.recordedSpan)).toEqual(recorded);
    // A scene without a matching recorded label keeps the overall-time fallback.
    const mixed = linkRecordedScenes(
      [{ label: 'Unassigned', scene: null, startMs: 0, durationMs: 1_000, endMs: 1_000 }],
      recorded,
    );
    expect(mixed[0]?.recordedSpan).toBeUndefined();
  });

  it('maps playhead and thumbnail times inside the linked recorded span', () => {
    const linked = linkRecordedScenes(
      [{ label: 'Pricing', scene: 'Pricing', startMs: 2_000, durationMs: 1_000, endMs: 3_000 }],
      [{ scene: 'Pricing', startMs: 1_879, endMs: 2_694 }],
    )[0]!;
    expect(previewTimeForScene(2_500, linked, 4_000, 8_000)).toBe(2_287);
    expect(previewTimeForScene(0, linked, 4_000, 8_000)).toBe(1_879);
    expect(previewTimeForScene(9_000, linked, 4_000, 8_000)).toBe(2_694);
    // The recorded span midpoint is 2,286.5ms, nearest to the 2,300ms frame.
    const tight: PreviewFrame[] = [
      { file: 'a.jpg', tMs: 2_000 },
      { file: 'b.jpg', tMs: 2_300 },
      { file: 'c.jpg', tMs: 3_000 },
    ];
    expect(scenePreviewFrame(tight, linked, 4_000, 8_000)?.file).toBe('b.jpg');
  });

  it('builds contained API URLs for run frames', () => {
    expect(previewFrameUrl('run-1', '00001.jpg')).toBe('/api/runs/run-1/frames/00001.jpg');
    expect(previewFrameUrl('a/b', 'x y.png')).toBe('/api/runs/a%2Fb/frames/x%20y.png');
  });
});

const basePresentation: Presentation = {
  width: 1_920,
  height: 1_080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

const previewMetadata = {
  transition: { kind: 'fade' as const, progress: 0.52 },
  elements: [{ id: 'cap', kind: 'caption', text: 'Welcome to Acme Analytics' }],
  camera: { zoom: 1.8 },
  cursor: { x: 100, y: 80, opacity: 1 },
};

describe('previewEffectSummary', () => {
  it('describes the current edits before a composed frame arrives', () => {
    const summary = previewEffectSummary({
      ...basePresentation,
      sceneTransition: { kind: 'fade', durationMs: 750 },
      pacing: { camera: 'subject', cursor: 'deliberate' },
      elements: [{ id: 'cap', kind: 'caption', text: 'Welcome', fromMs: 0, durationMs: 1_000 }],
    });
    expect(summary).toEqual([
      { key: 'transition', label: 'Transition', value: 'Fade · 750 ms' },
      { key: 'captions', label: 'Captions', value: '1 timed' },
      { key: 'camera', label: 'Camera', value: 'Subject focus' },
      { key: 'cursor', label: 'Cursor', value: 'Deliberate' },
    ]);
    expect(previewEffectSummary(basePresentation).map((effect) => effect.value)).toEqual([
      'Cut',
      'None',
      'Adaptive',
      'Natural',
    ]);
    expect(previewEffectSummary(undefined)).toEqual([]);
  });

  it('adds live transition, caption, camera and cursor state from the frame', () => {
    const summary = previewEffectSummary(
      {
        ...basePresentation,
        sceneTransition: { kind: 'fade', durationMs: 750 },
        pacing: { camera: 'subject', cursor: 'deliberate' },
        elements: [{ id: 'cap', kind: 'caption', text: 'Welcome', fromMs: 0, durationMs: 1_000 }],
      },
      previewMetadata,
    );
    expect(summary.map((effect) => effect.value)).toEqual([
      'Fade · 750 ms · 52%',
      'Welcome to Acme Analytics',
      'Subject focus · 1.80×',
      'Deliberate · cursor visible',
    ]);
  });

  it('reports captions outside their window and keeps reduced motion authoritative', () => {
    const summary = previewEffectSummary(
      {
        ...basePresentation,
        motion: 'none',
        sceneTransition: { kind: 'wipe' },
        pacing: { camera: 'wide', cursor: 'snappy' },
        elements: [{ id: 'cap', kind: 'caption', text: 'Welcome', fromMs: 0, durationMs: 1_000 }],
      },
      { ...previewMetadata, transition: null, elements: [], cursor: { x: 0, y: 0, opacity: 0 } },
    );
    expect(summary.map((effect) => effect.value)).toEqual([
      'Wipe · 500 ms',
      'None at this time',
      'Reduced motion',
      'Reduced motion',
    ]);
    const hidden = previewEffectSummary(
      { ...basePresentation, pacing: { cursor: 'natural' } },
      { ...previewMetadata, cursor: { x: 0, y: 0, opacity: 0 } },
    );
    expect(hidden.find((effect) => effect.key === 'cursor')?.value).toBe('Natural · cursor hidden');
  });

  it('truncates long caption text in the summary', () => {
    const summary = previewEffectSummary(
      { ...basePresentation, elements: [{ id: 'cap', kind: 'caption', text: 'x'.repeat(80) }] },
      {
        ...previewMetadata,
        elements: [{ id: 'cap', kind: 'caption', text: 'A very long caption '.repeat(4) }],
      },
    );
    const value = summary.find((effect) => effect.key === 'captions')?.value ?? '';
    expect(value.endsWith('…')).toBe(true);
    expect(value.length).toBeLessThanOrEqual(48);
  });
});

describe('composed preview cache, clip and caption helpers', () => {
  it('builds prefetch times on a grid, skipping cached frames and bounding the window', () => {
    expect(previewPrefetchTimes(250, 2_000, [], { slotMs: 100, windowMs: 400, limit: 4 })).toEqual([
      200, 300, 400, 500,
    ]);
    expect(
      previewPrefetchTimes(250, 2_000, [200, 300], { slotMs: 100, windowMs: 400, limit: 4 }),
    ).toEqual([400, 500, 600, 700]);
    // A full window fetches the next batch once one slot inside it is missing.
    const filled = Array.from({ length: 17 }, (_, index) => index * 100);
    expect(
      previewPrefetchTimes(500, 5_000, filled, { slotMs: 100, windowMs: 1_200, limit: 8 }),
    ).toEqual([1_700, 1_800, 1_900, 2_000, 2_100, 2_200, 2_300, 2_400]);
    const filledFurther = [
      ...filled,
      ...Array.from({ length: 8 }, (_, index) => 1_700 + index * 100),
    ];
    expect(
      previewPrefetchTimes(600, 5_000, filledFurther, {
        slotMs: 100,
        windowMs: 1_200,
        limit: 8,
      }),
    ).toEqual([]);
    expect(
      previewPrefetchTimes(1_300, 5_000, filledFurther, {
        slotMs: 100,
        windowMs: 1_200,
        limit: 8,
      }),
    ).toEqual([2_500, 2_600, 2_700, 2_800, 2_900, 3_000, 3_100, 3_200]);
    // The window never asks past the last renderable millisecond.
    expect(
      previewPrefetchTimes(950, 1_000, [], { slotMs: 100, windowMs: 1_200, limit: 10 }),
    ).toEqual([900]);
    expect(previewPrefetchTimes(250, 0, [])).toEqual([]);
    expect(nearestCachedPreviewTime([100, 200, 300], 250)).toBe(200);
    expect(nearestCachedPreviewTime([100, 200, 300], 160)).toBe(200);
    expect(nearestCachedPreviewTime([100, 200, 300], 900, 100)).toBeNull();
    expect(nearestCachedPreviewTime([], 10)).toBeNull();
  });

  it('maps a scene or active transition to a run-clock clip range', () => {
    const linked = linkRecordedScenes(
      [
        {
          label: 'Pricing',
          scene: 'Pricing',
          startMs: 2_000,
          durationMs: 1_000,
          endMs: 3_000,
        },
      ],
      [{ scene: 'Pricing', startMs: 1_879, endMs: 2_694 }],
    )[0]!;
    expect(clipRangeForScene(linked, 4_000, 3_000)).toEqual({ startMs: 1_879, endMs: 2_694 });
    expect(clipRangeForScene(scene(0, 2_000), 4_000, 2_000)).toEqual({
      startMs: 0,
      endMs: 1_000,
    });
    expect(clipRangeForScene(undefined, 4_000, 2_000)).toBeNull();
    // Clips outside the 0.1 s to 60 s bounds are not offered.
    expect(clipRangeForScene(scene(0, 50), 4_000, 2_000)).toBeNull();
    expect(clipRangeForScene(scene(0, 10_000), 10_000, 70_000)).toBeNull();

    const frame = {
      tMs: 1_000,
      durationMs: 2_400,
      transition: { kind: 'fade' as const, progress: 0.5 },
    };
    expect(clipRangeForTransition(frame, 400)).toEqual({ startMs: 800, endMs: 1_200 });
    expect(clipRangeForTransition({ ...frame, transition: null }, 400)).toBeNull();
    expect(
      clipRangeForTransition(
        { tMs: 2_300, durationMs: 2_400, transition: { kind: 'fade', progress: 0.5 } },
        400,
      ),
    ).toEqual({ startMs: 2_100, endMs: 2_400 });
    expect(
      clipRangeForTransition(
        { tMs: 2_380, durationMs: 2_400, transition: { kind: 'fade', progress: 0.1 } },
        500,
      ),
    ).toBeNull();
  });

  it('aligns guides with the contained stage rectangle on any aspect ratio', () => {
    expect(containRectPercent(16 / 9, 16 / 9)).toEqual({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
    });
    const square = containRectPercent(16 / 9, 1);
    expect(square.width).toBeCloseTo(56.25);
    expect(square.height).toBe(100);
    expect(square.left).toBeCloseTo(21.875);
    expect(square.top).toBe(0);
    const portrait = containRectPercent(16 / 9, 9 / 16);
    expect(portrait.width).toBeCloseTo(31.640625);
    expect(portrait.left).toBeCloseTo((100 - 31.640625) / 2);
    const half = containRectPercent(8 / 9, 16 / 9);
    expect(half.width).toBe(100);
    expect(half.height).toBeCloseTo(50);
    expect(half.top).toBeCloseTo(25);
    expect(containRectPercent(0, 1)).toEqual({ left: 0, top: 0, width: 100, height: 100 });
  });

  it('labels export changes and caption checks in plain words', () => {
    expect(exportChangeLabels(['format', 'transition', 'captions', 'pacing'])).toEqual([
      'Format',
      'Transition',
      'Captions and overlays',
      'Camera and cursor',
    ]);
    const ok = captionCheckMessages([
      { id: 'a', text: 'Short', renderedText: 'Short', fits: true, insideTitleSafe: true },
    ])[0];
    expect(ok?.severity).toBe('ok');
    expect(ok?.message).toContain('fits the title-safe area');
    const cut = captionCheckMessages([
      {
        id: 'b',
        text: 'A caption that is too long for one line',
        renderedText: 'A caption that is too long…',
        fits: false,
        insideTitleSafe: true,
      },
    ])[0];
    expect(cut?.severity).toBe('warning');
    expect(cut?.message).toContain('cut off');
    const edge = captionCheckMessages([
      { id: 'c', text: 'Edge', renderedText: 'Edge', fits: true, insideTitleSafe: false },
    ])[0];
    expect(edge?.severity).toBe('warning');
    expect(edge?.message).toContain('outside the title-safe area');
  });

  it('summarizes clip cleanup results in plain words', () => {
    expect(formatClipBytes(0)).toBe('0 B');
    expect(formatClipBytes(512)).toBe('512 B');
    expect(formatClipBytes(1_536)).toBe('1.5 KB');
    expect(formatClipBytes(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(clipCleanupMessage({ removed: 1, bytes: 1_536, failed: 0 })).toBe(
      'Removed 1 clip (1.5 KB).',
    );
    expect(clipCleanupMessage({ removed: 2, bytes: 1_536, failed: 0 })).toBe(
      'Removed 2 clips (1.5 KB).',
    );
    expect(clipCleanupMessage({ removed: 1, bytes: 512, failed: 1 })).toBe(
      'Removed 1 clip (512 B). 1 clip could not be removed.',
    );
    expect(clipCleanupMessage({ removed: 0, bytes: 0, failed: 0 })).toBe(
      'No exported clips to remove.',
    );
    expect(clipCleanupMessage({ removed: 0, bytes: 0, failed: 2 })).toBe(
      '2 clips could not be removed.',
    );
  });
});
