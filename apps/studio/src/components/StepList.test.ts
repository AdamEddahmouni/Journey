import { stepSchema } from '@journey/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StepList } from './StepList.js';

const steps = [
  stepSchema.parse({
    id: 'step-1',
    action: 'navigate',
    url: 'http://localhost:3000',
    scene: 'Intro',
  }),
  stepSchema.parse({
    id: 'step-2',
    action: 'click',
    target: { strategy: 'role', role: 'button', name: 'Save' },
    scene: 'Intro',
  }),
];

const render = (): string =>
  renderToStaticMarkup(createElement(StepList, { steps, onChange: () => {} }));

describe('StepList', () => {
  it('offers per-step selection and draggable rows', () => {
    const markup = render();
    expect(markup).toContain('aria-label="Select step 1"');
    expect(markup).toContain('aria-label="Select step 2"');
    expect(markup).toContain('draggable="true"');
  });

  it('offers scene-level selection next to the scene tools', () => {
    const markup = render();
    expect(markup).toContain('aria-label="Select scene Intro"');
    expect(markup).toContain('aria-label="Duplicate scene Intro"');
  });

  it('shows no group toolbar until something is selected', () => {
    expect(render()).not.toContain('aria-label="Selected steps"');
  });
});
