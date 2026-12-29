import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VideoPanel } from './VideoPanel.js';

const render = (videoFormat: 'mp4' | 'gif'): string =>
  renderToStaticMarkup(
    createElement(VideoPanel, {
      videoUrl: '/api/runs/run-1/video',
      videoFormat,
      meta: { durationMs: 4_200, output: { width: 1_920, height: 1_080, fps: 30, frames: 126 } },
      reExportRunId: null,
      onReExport: () => {},
    }),
  );

describe('VideoPanel', () => {
  it('overlays action and title safe areas on the video', () => {
    const markup = render('mp4');
    expect(markup).toContain('aria-label="Demonstration video"');
    expect(markup).toContain('data-safe-area="action"');
    expect(markup).toContain('data-safe-area="title"');
    expect(markup).toContain('90% action safe');
    expect(markup).toContain('80% title safe');
    expect(markup).toContain('4.2s');
  });

  it('keeps the same guides for a GIF result', () => {
    const markup = render('gif');
    expect(markup).toContain('alt="Demonstration GIF"');
    expect(markup).toContain('data-safe-area="action"');
    expect(markup).toContain('data-safe-area="title"');
  });
});
