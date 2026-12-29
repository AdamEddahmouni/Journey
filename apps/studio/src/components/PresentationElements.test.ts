import { DEFAULT_PRESENTATION, type JourneyProject } from '@journey/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PresentationElements } from './PresentationElements.js';

const render = (presentation: JourneyProject['presentation']): string =>
  renderToStaticMarkup(
    createElement(PresentationElements, {
      presentation,
      title: 'Atlas walkthrough',
      compositionMs: 20_000,
      onChange: () => {},
    }),
  );

describe('PresentationElements', () => {
  it('shows the empty state and the template control', () => {
    const markup = render(DEFAULT_PRESENTATION);
    expect(markup).toContain('Presentation elements (0)');
    expect(markup).toContain('No overlays yet.');
    expect(markup).toContain('aria-label="Presentation template"');
    expect(markup).toContain('Apply template');
    expect(markup).toContain('aria-label="Brand name"');
  });

  it('edits an element and its timing fields', () => {
    const markup = render({
      ...DEFAULT_PRESENTATION,
      elements: [
        {
          id: 'chapter-1',
          kind: 'chapter',
          text: 'Getting started',
          fromMs: 1_000,
          durationMs: 2_000,
        },
      ],
    });
    expect(markup).toContain('Chapter marker');
    expect(markup).toContain('value="Getting started"');
    expect(markup).toContain('aria-label="Element 1 start"');
    expect(markup).toContain('aria-label="Element 1 duration"');
    expect(markup).toContain('aria-label="Remove element 1"');
  });

  it('shows region fields only for anchored elements', () => {
    const withRegion = render({
      ...DEFAULT_PRESENTATION,
      elements: [
        {
          id: 'highlight-1',
          kind: 'highlight',
          region: { x: 10, y: 20, width: 300, height: 100 },
        },
      ],
    });
    expect(withRegion).toContain('aria-label="Element 1 region width"');
    const withoutRegion = render({
      ...DEFAULT_PRESENTATION,
      elements: [{ id: 'caption-1', kind: 'caption', text: 'Hello' }],
    });
    expect(withoutRegion).not.toContain('region width');
  });

  it('renders the brand configuration', () => {
    const markup = render({
      ...DEFAULT_PRESENTATION,
      brand: {
        name: 'Atlas',
        accent: '#ff8800',
        font: 'serif',
        logo: { text: 'Atlas', position: 'bottom-left' },
      },
    });
    expect(markup).toContain('value="Atlas"');
    expect(markup).toContain('value="#ff8800"');
    expect(markup).toContain('value="bottom-left"');
  });

  it('shows local brand profile controls, rights fields and contrast warnings', () => {
    const markup = render({
      ...DEFAULT_PRESENTATION,
      brand: { accent: '#111111', font: 'mono' },
    });
    expect(markup).toContain('aria-label="Brand rights holder"');
    expect(markup).toContain('aria-label="Confirm brand rights"');
    expect(markup).toContain('Save brand profile');
    expect(markup).toContain('Apply saved brand');
    expect(markup).toContain('Remove saved brand');
    expect(markup).toContain('Brand profiles stay in this browser');
    expect(markup).toContain('contrast on the dark stage');
  });
});
