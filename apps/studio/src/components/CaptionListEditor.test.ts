import type { PresentationElement } from '@journey/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CaptionListEditor } from './CaptionListEditor.js';

const caption = (raw: Record<string, unknown>): PresentationElement =>
  ({
    id: 'caption-1',
    kind: 'caption',
    text: 'Caption',
    ...raw,
  }) as PresentationElement;

const render = (elements: PresentationElement[], compositionMs = 20_000): string =>
  renderToStaticMarkup(
    createElement(CaptionListEditor, {
      elements,
      compositionMs,
      onChange: () => {},
    }),
  );

describe('CaptionListEditor', () => {
  it('shows the empty state and the add control', () => {
    const markup = render([]);
    expect(markup).toContain('aria-label="Caption list"');
    expect(markup).toContain('Captions (0)');
    expect(markup).toContain('No captions yet.');
    expect(markup).toContain('Add caption');
  });

  it('renders only captions in start-time order with editable fields', () => {
    const markup = render([
      { id: 'title-1', kind: 'title', text: 'Not a caption' } as PresentationElement,
      caption({ id: 'late', text: 'Second', fromMs: 5_000, durationMs: 2_500 }),
      caption({ id: 'early', text: 'First', fromMs: 1_000, durationMs: 2_000 }),
    ]);
    expect(markup).toContain('Captions (2)');
    expect(markup).not.toContain('Not a caption');
    expect(markup).toContain('aria-label="Caption 1 text"');
    expect(markup).toContain('aria-label="Caption 1 start"');
    expect(markup).toContain('aria-label="Caption 1 duration"');
    expect(markup).toContain('aria-label="Duplicate caption 1"');
    expect(markup).toContain('aria-label="Remove caption 1"');
    expect(markup).toContain('value="First"');
    expect(markup).toContain('value="1000"');
    expect(markup).toContain('value="2000"');
    expect(markup).toContain('Ends 0:03.0');
    // The later caption becomes row 2.
    expect(markup.indexOf('Caption 1 text')).toBeLessThan(markup.indexOf('Caption 2 text'));
    expect(markup).toContain('aria-label="Caption 2 text"');
    expect(markup).toContain('value="Second"');
    expect(markup).toContain('Ends 0:07.5');
  });

  it('resolves end-anchored captions against the composition clock', () => {
    const markup = render([
      caption({ id: 'outro', text: 'Thanks', anchor: 'end', durationMs: 3_000 }),
    ]);
    expect(markup).toContain('value="17000"');
    expect(markup).toContain('Ends 0:20.0');
  });

  it('disables adding and duplicating at the presentation element limit', () => {
    const elements: PresentationElement[] = Array.from({ length: 40 }, (_, index) => ({
      id: `title-${index}`,
      kind: 'title',
      text: `Title ${index}`,
    }));
    const markup = render(elements);
    expect(markup).toContain('Captions (0)');
    const addButton = markup.match(/<button[^>]*>Add caption<\/button>/)?.[0] ?? '';
    expect(addButton).toContain('disabled');

    const withCaption = render([
      ...elements.slice(0, 39),
      caption({ id: 'one', fromMs: 0, durationMs: 2_000 }),
    ]);
    const duplicateButton =
      withCaption.match(
        /<button[^>]*aria-label="Duplicate caption 1"[^>]*>Duplicate<\/button>/,
      )?.[0] ?? '';
    expect(duplicateButton).toContain('disabled');
  });
});
