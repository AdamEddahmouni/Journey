import { stepSchema, type JourneyStep } from '@journey/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Timeline } from './Timeline.js';

const step = (raw: Record<string, unknown>): JourneyStep =>
  stepSchema.parse({ id: 'step-1', ...raw });

const steps: JourneyStep[] = [
  step({ action: 'navigate', url: 'http://localhost:3000' }),
  step({
    action: 'click',
    target: { strategy: 'role', role: 'button', name: 'Save' },
    motion: { durationMs: 600, keyframes: [{ atMs: 300, zoom: 1.2 }] },
  }),
  step({ action: 'wait', durationMs: 1_000 }),
];

function render(selectedIndex: number | null = null): string {
  return renderToStaticMarkup(
    createElement(Timeline, {
      steps,
      onChange: () => {},
      selectedIndex,
      onSelect: () => {},
    }),
  );
}

describe('Timeline component', () => {
  it('renders every step as a labelled block on the track', () => {
    const markup = render();
    expect(markup).toContain('aria-label="Timeline"');
    expect(markup).toContain('aria-label="Step 1: navigate"');
    expect(markup).toContain('aria-label="Step 2: click"');
    expect(markup).toContain('aria-label="Step 3: wait"');
    expect(markup).toContain('aria-label="Step timeline. Arrow keys select, Space plays');
  });

  it('shows the total duration from the shared estimate', () => {
    // navigate 900 + click (238 + 600) + wait 1000 + 300 tail = 3038 ms.
    const markup = render();
    expect(markup).toContain('0:00.0 / 0:03.0');
  });

  it('marks the selected step and shows its inspector', () => {
    const markup = render(1);
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('Selected step 2');
    expect(markup).toContain('Motion keyframes (1)');
    expect(markup).toContain('Keyframe 1 time');
  });

  it('renders each keyframe as its own draggable control and offers zoom', () => {
    const markup = render(1);
    expect(markup).toContain('Keyframe 1 of step 2 at 300 ms');
    expect(markup).toContain('aria-label="Zoom timeline in"');
    expect(markup).toContain('aria-label="Zoom timeline out"');
  });

  it('offers duplicate and remove for the selected step in the inspector', () => {
    const selected = render(1);
    expect(selected).toContain('aria-label="Duplicate selected step"');
    expect(selected).toContain('aria-label="Remove selected step"');
    expect(render(null)).not.toContain('Duplicate selected step');
  });

  it('shows presentation elements in a second lane', () => {
    const markup = renderToStaticMarkup(
      createElement(Timeline, {
        steps,
        elements: [
          { id: 'chapter-1', kind: 'chapter', text: 'Intro', fromMs: 0, durationMs: 1_000 },
        ],
        onChange: () => {},
        selectedIndex: null,
        onSelect: () => {},
      }),
    );
    expect(markup).toContain('aria-label="Presentation elements lane"');
    expect(markup).toContain('chapter');
  });

  it('renders an empty-state hint instead of blocks', () => {
    const markup = renderToStaticMarkup(
      createElement(Timeline, {
        steps: [],
        onChange: () => {},
        selectedIndex: null,
        onSelect: () => {},
      }),
    );
    expect(markup).toContain('Plan or add a step to see the timeline.');
    expect(markup).not.toContain('aria-label="Step 1');
  });
});
