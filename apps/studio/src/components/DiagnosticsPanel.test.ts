import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunSummary } from '@shared/types';
import type { DiagnosticsView } from '@/lib/diagnostics';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';
import { RunsPanel } from './RunsPanel.js';
import { VideoPanel } from './VideoPanel.js';

const diagnostics: DiagnosticsView = {
  badges: ['Chromium', 'Draft preview', 'Cached export'],
  sections: [
    {
      title: 'Export',
      rows: [{ label: 'Result', value: 'Reused a cached export (no frames composed)' }],
    },
  ],
  warnings: ['Draft quality is for preview only.'],
};

describe('DiagnosticsPanel', () => {
  it('renders a collapsed disclosure with badges, rows and warnings', () => {
    const markup = renderToStaticMarkup(createElement(DiagnosticsPanel, { diagnostics }));
    expect(markup).toContain('<details');
    expect(markup).not.toContain('<details open');
    expect(markup).toContain('Diagnostics');
    expect(markup).toContain('Chromium · Draft preview · Cached export');
    expect(markup).toContain('aria-label="Diagnostic warnings"');
    expect(markup).toContain('Reused a cached export (no frames composed)');
  });

  it('renders nothing when there is no diagnostic data', () => {
    expect(
      renderToStaticMarkup(
        createElement(DiagnosticsPanel, {
          diagnostics: { badges: [], sections: [], warnings: [] },
        }),
      ),
    ).toBe('');
  });
});

describe('VideoPanel preview actions', () => {
  const base = {
    videoUrl: '/api/runs/run-1/video',
    videoFormat: 'mp4' as const,
    meta: {
      durationMs: 1_300,
      output: { width: 640, height: 360, fps: 10, frames: 13 },
      quality: 'draft' as const,
      cacheHit: true,
    },
    reExportRunId: 'run-1',
    onReExport: () => {},
    onPreviewDraft: () => {},
  };

  it('offers a draft preview and re-export with clear artifact status', () => {
    const markup = renderToStaticMarkup(
      createElement(VideoPanel, { ...base, diagnostics, busy: false }),
    );
    expect(markup).toContain('Draft preview');
    expect(markup).toContain('Re-export with current theme');
    expect(markup).toContain('Draft quality · Cached');
    expect(markup).toContain('Diagnostics');
  });

  it('disables preview actions while a job is running', () => {
    const markup = renderToStaticMarkup(createElement(VideoPanel, { ...base, busy: true }));
    expect(markup).toMatch(/disabled=""[^>]*>Draft preview/);
    expect(markup).toMatch(/disabled=""[^>]*>Re-export with current theme/);
  });
});

describe('RunsPanel engine and draft controls', () => {
  const runs: RunSummary[] = [
    {
      id: 'run-chromium',
      status: 'completed',
      createdAt: '2026-12-26T10:00:00.000Z',
      video: 'demo.mp4',
      durationMs: 4_000,
      frames: 120,
      browserEngine: 'chromium',
      browserEngineProbeSupported: true,
      browserEngineProbeOutcome: 'supported',
    },
    {
      id: 'run-blood',
      status: 'completed',
      createdAt: '2026-12-26T09:00:00.000Z',
      video: 'demo.mp4',
      durationMs: 2_000,
      frames: 60,
      browserEngine: 'blood',
      browserEngineProbeOutcome: 'inconclusive',
    },
  ];

  it('shows the engine and a draft preview button per run', () => {
    const markup = renderToStaticMarkup(
      createElement(RunsPanel, {
        runs,
        exportFormat: 'mp4',
        busy: false,
        onExportFormat: () => {},
        onRefresh: () => {},
        onPlay: () => {},
        onExport: () => {},
        onPreviewDraft: () => {},
      }),
    );
    expect(markup).toContain('Chromium');
    expect(markup).toContain('Blood (experimental)');
    expect(markup).toContain('aria-label="Preview draft of run run-chromium"');
    expect(markup).toContain('aria-label="Export run run-blood"');
    expect(markup).toContain('Capability probe: supported');
    expect(markup).toContain('Capability probe: inconclusive');
  });

  it('omits the draft button when no draft handler is supplied', () => {
    const markup = renderToStaticMarkup(
      createElement(RunsPanel, {
        runs,
        exportFormat: 'mp4',
        busy: false,
        onExportFormat: () => {},
        onRefresh: () => {},
        onPlay: () => {},
        onExport: () => {},
      }),
    );
    expect(markup).not.toContain('Preview draft of run');
  });
});
