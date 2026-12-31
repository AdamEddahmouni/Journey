import {
  DEFAULT_PRESENTATION,
  type JourneyProject,
  type PresentationElement,
} from '@journey/protocol';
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

  it('disables applying a template that would exceed the element limit', () => {
    const elements: PresentationElement[] = Array.from({ length: 39 }, (_, index) => ({
      id: `chapter-${index}`,
      kind: 'chapter' as const,
      text: `Chapter ${index}`,
    }));
    const buttonFor = (markup: string) =>
      markup.match(/<button[^>]*>Apply template<\/button>/)?.[0] ?? '';
    const full = render({ ...DEFAULT_PRESENTATION, elements });
    expect(buttonFor(full)).toContain('disabled=""');
    expect(full).toContain('This template needs 3 element slots; 1 remains.');
    expect(buttonFor(render(DEFAULT_PRESENTATION))).not.toContain('disabled=""');
  });

  it('shows logo image upload, preview and removal controls', () => {
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC';
    const markup = render({
      ...DEFAULT_PRESENTATION,
      brand: { logo: { image, position: 'bottom-left' } },
    });
    expect(markup).toContain('aria-label="Logo image"');
    expect(markup).toContain('type="file"');
    expect(markup).toContain('accept="image/png,image/jpeg,image/webp"');
    expect(markup).toContain('2,000,000 pixels');
    expect(markup).toContain('alt="Brand logo preview"');
    expect(markup).toContain(`src="${image}"`);
    expect(markup).toContain('Remove logo image');
    expect(markup).toContain('value="bottom-left"');
  });
});
