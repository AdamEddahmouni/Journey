import { describe, expect, it } from 'vitest';
import type { PresentationDiagnosticsReportView, PresentationVariantInfo } from '@shared/types';
import {
  evaluationBanner,
  evidenceEntries,
  formatTimestamp,
  recaptureGuidance,
  variantSettingRows,
  variantSummary,
} from './presentation-lab.js';

function report(
  overrides: Partial<PresentationDiagnosticsReportView> = {},
): PresentationDiagnosticsReportView {
  return {
    schemaVersion: 1,
    evaluationStatus: 'complete',
    project: {
      name: 'Demo',
      stepCount: 2,
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    },
    data: {
      timeline: true,
      frames: true,
      sourceDimensions: true,
      sourceViewport: { width: 1920, height: 1080 },
      sourceViewportOrigin: 'timeline-viewport',
    },
    evaluatedChecks: ['timeline-events', 'cursor-path', 'camera-motion'],
    notEvaluated: [],
    summary: {
      total: 0,
      errors: 0,
      warnings: 0,
      infos: 0,
      deterministicDefects: 0,
      heuristicRecommendations: 0,
    },
    diagnostics: [],
    ...overrides,
  };
}

const variant: PresentationVariantInfo = {
  id: 'portrait-social',
  label: 'Portrait social',
  description: 'Vertical clip',
  aspectRatio: '9:16',
  exportOptions: {
    format: 'mp4',
    quality: 'balanced',
    theme: 'dark',
    fps: 30,
    stage: { width: 1080, height: 1920 },
    motion: 'smooth',
    pace: 'fast',
  },
  exportDefaults: { format: 'mp4', quality: 'balanced' },
  direction: {
    pace: 'fast',
    framing: 'portrait',
    transition: 'cut',
    calloutDensity: 'low',
    introOutro: 'branded',
  },
  controlSupport: {},
  limitations: [],
  overridesApplied: [],
};

describe('presentation lab view helpers', () => {
  it('calls a fully evaluated report with zero findings clean', () => {
    const banner = evaluationBanner(report());
    expect(banner.evaluation).toBe('complete');
    expect(banner.tone).toBe('clean');
    expect(banner.title).toBe('Fully evaluated — no findings');
  });

  it('never calls a partial report with zero findings clean', () => {
    const banner = evaluationBanner(
      report({
        evaluationStatus: 'partial',
        data: {
          timeline: false,
          frames: false,
          sourceDimensions: false,
          sourceViewport: null,
          sourceViewportOrigin: null,
        },
        notEvaluated: [
          { check: 'timeline-events', reason: 'No timeline was supplied.' },
          { check: 'capture-frame-gap', reason: 'No frame manifest was supplied.' },
        ],
      }),
    );
    expect(banner.evaluation).toBe('partial');
    expect(banner.tone).toBe('partial');
    expect(banner.title).toBe('Partially evaluated — not a clean result');
    expect(banner.detail).toContain('0 findings reported');
    expect(banner.detail).toContain('2 checks could not be evaluated');
    expect(banner.detail).not.toMatch(/no findings/i);
  });

  it('distinguishes complete reports with findings from clean ones', () => {
    const banner = evaluationBanner(
      report({
        summary: {
          total: 2,
          errors: 1,
          warnings: 1,
          infos: 0,
          deterministicDefects: 1,
          heuristicRecommendations: 1,
        },
      }),
    );
    expect(banner.evaluation).toBe('complete');
    expect(banner.tone).toBe('findings');
    expect(banner.title).toBe('Fully evaluated — 2 findings');
    expect(banner.detail).toContain('1 error, 1 warning, 0 info');
  });

  it('keeps every evidence key visible', () => {
    const evidence = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`key${index}`, index]),
    );
    expect(evidenceEntries(evidence)).toHaveLength(10);
  });

  it('warns that portrait output from stored landscape frames is not readable', () => {
    const guidance = recaptureGuidance(variant);
    expect(guidance.portrait).toBe(true);
    expect(guidance.tone).toBe('warning');
    expect(guidance.text).toContain('Export without recapture is possible');
    expect(guidance.text).toContain('Readable portrait is not supported');
    expect(guidance.text).toContain('portrait-viewport capture and reframing');
  });

  it('states no recapture is needed for a landscape variant', () => {
    const landscape: PresentationVariantInfo = {
      ...variant,
      id: 'clean-technical',
      aspectRatio: '16:9',
      exportOptions: {
        ...variant.exportOptions,
        stage: { width: 1920, height: 1080 },
        theme: 'light',
        quality: 'high',
      },
      direction: { ...variant.direction, framing: 'overview' },
    };
    const guidance = recaptureGuidance(landscape);
    expect(guidance.portrait).toBe(false);
    expect(guidance.tone).toBe('info');
    expect(guidance.text).toBe(
      'Recapture required: No — the variant re-renders the stored frames.',
    );
  });

  it('formats timestamps and nested evidence without dropping values', () => {
    expect(formatTimestamp(null)).toBe('time unknown');
    expect(formatTimestamp(1250)).toBe('1.25 s (1250 ms)');
    expect(
      evidenceEntries({
        overlap: 42,
        box: [1, 2],
        nested: { a: true } as never,
        missing: null as never,
      }),
    ).toEqual([
      { key: 'overlap', value: '42' },
      { key: 'box', value: '1, 2' },
      { key: 'nested', value: '{"a":true}' },
      { key: 'missing', value: '—' },
    ]);
  });

  it('describes variant settings from the resolved export options', () => {
    expect(variantSettingRows(variant)).toEqual([
      { label: 'Output', value: '1080×1920' },
      { label: 'Frame rate', value: '30 fps' },
      { label: 'Theme', value: 'dark' },
      { label: 'Motion', value: 'smooth' },
      { label: 'Pace', value: 'fast' },
      { label: 'Format', value: 'MP4' },
      { label: 'Quality', value: 'balanced' },
    ]);
    expect(variantSummary(variant)).toBe('1080×1920 · 30 fps · dark · balanced · pace fast');
  });
});
