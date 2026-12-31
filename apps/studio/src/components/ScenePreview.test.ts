import type { Presentation } from '@journey/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScenePreview } from './ScenePreview.js';

const scenes = [
  { scene: 'Intro', label: 'Intro', startMs: 0, endMs: 1_200, durationMs: 1_200 },
  { scene: 'Details', label: 'Details', startMs: 1_200, endMs: 2_400, durationMs: 1_200 },
];

function render(runId: string | null, selectedSceneIndex = 0, presentation?: Presentation): string {
  return renderToStaticMarkup(
    createElement(ScenePreview, {
      runId,
      scenes,
      selectedSceneIndex,
      playheadMs: 200,
      totalMs: 2_400,
      storyboard: { sceneLabel: 'Intro', scene: 'Intro', stepLabel: 'Step 1: navigate' },
      onSeekScene: () => {},
      ...(presentation ? { presentation } : {}),
    }),
  );
}

describe('ScenePreview', () => {
  it('shows the storyboard preview and segment thumbnails without a run', () => {
    const markup = render(null);
    expect(markup).toContain('aria-label="Playback preview"');
    expect(markup).toContain('aria-label="Storyboard preview"');
    expect(markup).toContain('Storyboard preview');
    expect(markup).toContain('Step 1: navigate');
    expect(markup).toContain('aria-label="Story segment thumbnails"');
    expect(markup).toContain('aria-label="Thumbnail Intro: seek to 0:00.0"');
    expect(markup).toContain('aria-label="Thumbnail Details: seek to 0:01.2"');
    expect(markup).not.toContain('Playhead preview frame');
  });

  it('marks the selected thumbnail and keeps segment labels out of the Scene label', () => {
    const markup = render(null, 1);
    expect(markup).toMatch(/aria-label="Thumbnail Details:[^"]*"[^>]*aria-pressed="true"/);
    expect(markup).not.toContain('aria-label="Scene');
  });

  it('lists the current transition, captions, camera and cursor edits', () => {
    const markup = render(null, 0, {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      sceneTransition: { kind: 'fade', durationMs: 750 },
      pacing: { camera: 'subject', cursor: 'deliberate' },
      elements: [{ id: 'cap', kind: 'caption', text: 'Welcome', fromMs: 0, durationMs: 1_000 }],
    });
    expect(markup).toContain('aria-label="Preview edits"');
    expect(markup).toContain('Fade · 750 ms');
    expect(markup).toContain('1 timed');
    expect(markup).toContain('Subject focus');
    expect(markup).toContain('Deliberate');
  });
});
