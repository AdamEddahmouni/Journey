import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BrandProfileControls } from './BrandProfileControls.js';

describe('BrandProfileControls', () => {
  it('renders the brand file import input with an accessible name and JSON accept list', () => {
    const markup = renderToStaticMarkup(
      createElement(BrandProfileControls, {
        brand: { name: 'Atlas', accent: '#38bdf8' },
        onApply: () => {},
      }),
    );
    expect(markup).toContain('Import brand file');
    expect(markup).toContain('aria-label="Import brand file"');
    expect(markup).toContain('type="file"');
    expect(markup).toContain('accept="application/json,.json"');
    expect(markup).toContain('Save brand profile');
    expect(markup).toContain('Apply saved brand');
    expect(markup).toContain('Remove saved brand');
  });
});
