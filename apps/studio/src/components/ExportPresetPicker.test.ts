import type { JourneyProject } from '@journey/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExportPresetPicker } from './ExportPresetPicker.js';

const presentation: JourneyProject['presentation'] = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

function render(
  overrides: Partial<JourneyProject['presentation']> = {},
  format: 'mp4' | 'webm' | 'gif' = 'mp4',
  nativeCapture = true,
): string {
  return renderToStaticMarkup(
    createElement(ExportPresetPicker, {
      presentation: { ...presentation, ...overrides },
      format,
      nativeCapture,
      onApply: () => {},
    }),
  );
}

describe('ExportPresetPicker component', () => {
  it('renders the named preset selector with all options and the active description', () => {
    const markup = render();
    expect(markup).toContain('aria-label="Named export preset"');
    expect(markup).toContain('Custom stage and format');
    expect(markup).toContain('Landscape 1080p MP4');
    expect(markup).toContain('Vertical 9:16 1080p MP4');
    expect(markup).toMatch(/value="landscape-1080p-mp4"[^>]*selected/);
    expect(markup).toContain('16:9 landscape stage with native 1920×1080 capture');
  });

  it('shows a custom summary when the stage or format does not match a preset', () => {
    const markup = render({ width: 1600, height: 900 }, 'webm');
    expect(markup).toContain('Custom: 1600×900, WEBM.');
    expect(markup).not.toMatch(/value="landscape-1080p-webm"[^>]*selected/);
  });

  it('explains desktop capture behaviour when native capture is unavailable', () => {
    const markup = render({ width: 1080, height: 1920 }, 'mp4', false);
    expect(markup).toContain('Desktop projects map recorded frames into the chosen stage');
    expect(markup).toMatch(/value="vertical-1080p-mp4"[^>]*selected/);
  });
});
