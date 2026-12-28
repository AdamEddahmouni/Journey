import { describe, expect, it } from 'vitest';
import { projectSchema, type JourneyProject, type PresentationElement } from '@journey/protocol';
import type { Timeline } from '../timeline.js';
import { analyzePresentationDiagnostics } from './index.js';

function makeProject(options: {
  steps?: JourneyProject['steps'];
  presentation?: Partial<JourneyProject['presentation']>;
  elements?: PresentationElement[];
}): JourneyProject {
  const presentation = {
    width: 1_920,
    height: 1_080,
    fps: 30,
    theme: 'dark' as const,
    motion: 'smooth' as const,
    ...options.presentation,
    ...(options.elements === undefined ? {} : { elements: options.elements }),
  };
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'Diagnostics fixture',
    target: { url: 'http://localhost:3000/' },
    presentation,
    steps: options.steps ?? [
      { id: 'step-001', action: 'navigate', url: 'http://localhost:3000/' },
      {
        id: 'step-002',
        scene: 'Overview',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Save' },
      },
      { id: 'step-003', scene: 'Overview', action: 'wait', durationMs: 500 },
    ],
  });
}

const cleanTimeline: Timeline = {
  viewport: { width: 1_920, height: 1_080 },
  endedAtMs: 2_200,
  events: [
    { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
    {
      type: 'click',
      tMs: 500,
      x: 960,
      y: 520,
      box: { x: 900, y: 500, width: 120, height: 40 },
      label: 'Save',
    },
    { type: 'wait', tMs: 1_200, durationMs: 500 },
  ],
};

describe('analyzePresentationDiagnostics', () => {
  it('reports a clean project with complete timeline and frame evidence', () => {
    const report = analyzePresentationDiagnostics({
      project: makeProject({}),
      timeline: cleanTimeline,
      frames: [
        { file: 'frame-001.jpg', tMs: 0 },
        { file: 'frame-002.jpg', tMs: 500 },
        { file: 'frame-003.jpg', tMs: 1_200 },
      ],
    });
    expect(report.schemaVersion).toBe(1);
    expect(report.evaluationStatus).toBe('complete');
    expect(report.notEvaluated).toEqual([]);
    expect(report.diagnostics).toEqual([]);
    expect(report.summary).toMatchObject({
      total: 0,
      deterministicDefects: 0,
      heuristicRecommendations: 0,
    });
    expect(report.evaluatedChecks).toEqual(
      expect.arrayContaining(['timeline-events', 'cursor-path', 'camera-motion']),
    );
    expect(report.data.sourceViewportOrigin).toBe('timeline-viewport');
  });

  it('separates deterministic defects from heuristic recommendations with timestamps and scenes', () => {
    const project = makeProject({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000/' },
        {
          id: 'step-002',
          scene: 'Overview',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Save' },
          // Valid schema values (cursor max 7680), but far outside this viewport.
          motion: {
            keyframes: [
              { atMs: 0, zoom: 1 },
              { atMs: 100, zoom: 1.5 },
              { atMs: 200, cursorX: 2_500, cursorY: 100 },
            ],
          },
        },
      ],
      elements: [
        {
          id: 'too-long-callout',
          kind: 'callout',
          text: 'This callout explains the entire workflow in far too little time for a viewer to read it',
          region: { x: 1_800, y: 100, width: 300, height: 100 },
          fromMs: 200,
          durationMs: 500,
          x: 0.5,
          y: 0.5,
        },
      ],
    });
    const timeline: Timeline = {
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: 1_200,
      events: [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
        {
          type: 'click',
          tMs: 1_000,
          x: 2_500,
          y: 100,
          box: null,
          label: 'Save',
        },
      ],
    };
    const report = analyzePresentationDiagnostics({ project, timeline });

    const cursor = report.diagnostics.find(
      (entry) => entry.kind === 'cursor-outside-frame' && entry.evidence.source === 'pointer-event',
    );
    expect(cursor).toBeDefined();
    expect(cursor?.classification).toBe('deterministic-defect');
    expect(cursor?.severity).toBe('error');
    expect(cursor?.timestampMs).toBe(1_000);
    expect(cursor?.stepId).toBe('step-002');
    expect(cursor?.scene).toBe('Overview');

    const keyframeCursor = report.diagnostics.find(
      (entry) =>
        entry.kind === 'cursor-outside-frame' && entry.evidence.source === 'motion-keyframe',
    );
    expect(keyframeCursor?.classification).toBe('deterministic-defect');
    expect(keyframeCursor?.timestampMs).toBe(1_200);
    expect(keyframeCursor?.stepId).toBe('step-002');

    const region = report.diagnostics.find((entry) => entry.kind === 'focus-region-out-of-bounds');
    expect(region?.classification).toBe('deterministic-defect');
    expect(region?.severity).toBe('error');
    expect(region?.elementId).toBe('too-long-callout');
    expect(region?.timestampMs).toBe(200);

    const text = report.diagnostics.find((entry) => entry.kind === 'unreadable-text');
    expect(text?.classification).toBe('heuristic-recommendation');
    expect(text?.severity).toBe('warning');
    expect(text?.elementId).toBe('too-long-callout');
    expect(text?.timestampMs).toBe(200);
    expect(text?.evidence.words).toBeGreaterThan(10);
    expect(text?.evidence.model).toContain('280 ms per word');

    const rapidZoom = report.diagnostics.find((entry) => entry.kind === 'rapid-camera-movement');
    expect(rapidZoom?.classification).toBe('heuristic-recommendation');
    expect(rapidZoom?.timestampMs).toBe(1_100);
    expect(rapidZoom?.stepId).toBe('step-002');
    expect(rapidZoom?.scene).toBe('Overview');
    expect(rapidZoom?.evidence.source).toBe('motion-keyframe');

    const abrupt = report.diagnostics.find((entry) => entry.kind === 'abrupt-framing-change');
    expect(abrupt?.classification).toBe('heuristic-recommendation');
    expect(abrupt?.timestampMs).toBe(1_100);

    const hold = report.diagnostics.find((entry) => entry.kind === 'insufficient-result-hold');
    expect(hold?.classification).toBe('heuristic-recommendation');
    expect(hold?.timestampMs).toBe(1_000);
    expect(hold?.endTimestampMs).toBe(1_200);
    expect(hold?.stepId).toBe('step-002');
    expect(hold?.scene).toBe('Overview');

    expect(report.summary.deterministicDefects).toBeGreaterThanOrEqual(3);
    expect(report.summary.heuristicRecommendations).toBeGreaterThanOrEqual(4);
    expect(report.notEvaluated.map((entry) => entry.check)).toContain('frames');
    // Stable identifiers and deterministic ordering.
    expect(report.diagnostics.map((entry) => entry.id)).toEqual(
      report.diagnostics.map((_, index) => `diag-${String(index + 1).padStart(3, '0')}`),
    );
    expect(report).toEqual(analyzePresentationDiagnostics({ project, timeline }));
  });

  it('detects portrait content clipping and small rendered text', () => {
    const project = makeProject({
      presentation: { width: 1_080, height: 1_920 },
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000/' },
        { id: 'step-002', scene: 'Result', action: 'wait', durationMs: 800 },
      ],
      elements: [
        {
          id: 'portrait-note',
          kind: 'callout',
          text: 'Key result remains visible',
          region: { x: 1_800, y: 100, width: 300, height: 100 },
          fromMs: 100,
          durationMs: 800,
          x: 0.5,
          y: 0.5,
        },
      ],
    });
    const timeline: Timeline = {
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: 1_200,
      events: [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
        { type: 'wait', tMs: 500, durationMs: 400 },
      ],
    };
    const report = analyzePresentationDiagnostics({
      project,
      timeline,
      sourceDimensions: { width: 1_920, height: 1_080 },
    });
    const clipping = report.diagnostics.find((entry) => entry.kind === 'portrait-content-clipping');
    expect(clipping).toBeDefined();
    expect(clipping?.classification).toBe('deterministic-defect');
    expect(clipping?.severity).toBe('error');
    expect(clipping?.elementId).toBe('portrait-note');
    expect(clipping?.evidence.portraitStage).toBe(true);
    expect(clipping?.evidence.sourceViewport).toEqual({ width: 1_920, height: 1_080 });
    const smallText = report.diagnostics.find(
      (entry) =>
        entry.kind === 'unreadable-text' &&
        entry.elementId === 'portrait-note' &&
        entry.evidence.effectiveFontPx !== undefined,
    );
    expect(smallText?.classification).toBe('heuristic-recommendation');
    expect(Number(smallText?.evidence.effectiveFontPx)).toBeLessThan(11);
  });

  it('flags a callout bubble placed over its target as a heuristic recommendation', () => {
    const project = makeProject({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000/' },
        { id: 'step-002', scene: 'Form', action: 'wait', durationMs: 1_000 },
      ],
      elements: [
        {
          id: 'overlap-callout',
          kind: 'callout',
          text: 'Click the save button now',
          region: { x: 800, y: 400, width: 200, height: 80 },
          fromMs: 500,
          durationMs: 1_400,
          x: 0.45,
          y: 0.4,
        },
      ],
    });
    const timeline: Timeline = {
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: 2_000,
      events: [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
        { type: 'wait', tMs: 500, durationMs: 1_000 },
      ],
    };
    const report = analyzePresentationDiagnostics({ project, timeline });
    const overlap = report.diagnostics.find((entry) => entry.kind === 'callout-overlaps-content');
    expect(overlap).toBeDefined();
    expect(overlap?.classification).toBe('heuristic-recommendation');
    expect(overlap?.severity).toBe('warning');
    expect(overlap?.elementId).toBe('overlap-callout');
    expect(overlap?.timestampMs).toBe(500);
    expect(Number(overlap?.evidence.overlapRatio)).toBeGreaterThanOrEqual(0.2);
    expect(overlap?.evidence.model).toContain('estimated');
    expect(report.diagnostics.some((entry) => entry.kind === 'portrait-content-clipping')).toBe(
      false,
    );
  });

  it('evaluates authored element timing without inventing timeline or frame measurements', () => {
    const project = makeProject({
      elements: [
        {
          id: 'short-caption',
          kind: 'caption',
          text: 'Short note',
          fromMs: 0,
          durationMs: 2_000,
        },
      ],
    });
    const report = analyzePresentationDiagnostics({ project });
    expect(report.evaluationStatus).toBe('partial');
    expect(report.data.timeline).toBe(false);
    expect(report.data.frames).toBe(false);
    expect(report.data.sourceViewport).toBeNull();
    expect(report.data.sourceViewportOrigin).toBeNull();
    expect(report.diagnostics).toEqual([]);
    const checks = report.notEvaluated.map((entry) => entry.check);
    expect(checks).toEqual(expect.arrayContaining(['timeline', 'frames', 'presentation-bounds']));
    expect(report.evaluatedChecks).toContain('presentation-elements');
    expect(report.evaluatedChecks).not.toContain('cursor-path');
    // A missing timeline must never produce a fabricated timeline defect.
    expect(
      report.diagnostics.some(
        (entry) =>
          entry.kind === 'cursor-outside-frame' ||
          entry.kind === 'insufficient-result-hold' ||
          entry.kind === 'long-inactivity',
      ),
    ).toBe(false);
  });

  it('reports capture frame gaps containing interactions and missing frame evidence', () => {
    const project = makeProject({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000/' },
        {
          id: 'step-002',
          scene: 'Actions',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Save' },
        },
      ],
    });
    const timeline: Timeline = {
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: 6_500,
      events: [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
        {
          type: 'click',
          tMs: 500,
          x: 960,
          y: 540,
          box: { x: 900, y: 520, width: 120, height: 40 },
          label: 'Save',
        },
      ],
    };
    const withGap = analyzePresentationDiagnostics({
      project,
      timeline,
      frames: [
        { file: 'frame-001.jpg', tMs: 0 },
        { file: 'frame-002.jpg', tMs: 6_500 },
      ],
    });
    const gap = withGap.diagnostics.find((entry) => entry.kind === 'capture-frame-gap');
    expect(gap?.classification).toBe('heuristic-recommendation');
    expect(gap?.timestampMs).toBe(0);
    expect(gap?.endTimestampMs).toBe(6_500);
    expect(gap?.evidence.interactionsInGap).toBe(1);
    expect(gap?.evidence.model).toContain('damage-driven');

    const empty = analyzePresentationDiagnostics({ project, timeline, frames: [] });
    const missing = empty.diagnostics.find((entry) => entry.kind === 'missing-frame-evidence');
    expect(missing?.classification).toBe('deterministic-defect');
    expect(missing?.timestampMs).toBeNull();
    expect(missing?.evidence.frameCount).toBe(0);
  });
});
