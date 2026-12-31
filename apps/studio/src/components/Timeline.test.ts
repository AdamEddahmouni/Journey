import { effectiveHoldMs, stepSchema, type JourneyStep } from '@journey/protocol';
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

  it('shows the editable hold instead of the full estimated step span', () => {
    const click = step({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Save' },
    });
    const markup = renderToStaticMarkup(
      createElement(Timeline, {
        steps: [click],
        onChange: () => {},
        selectedIndex: 0,
        onSelect: () => {},
      }),
    );
    expect(markup).toMatch(
      new RegExp(
        `aria-label="Selected step hold in milliseconds"[^>]*value="${effectiveHoldMs(click)}"`,
      ),
    );
  });

  it('renders each keyframe as its own draggable control and offers zoom', () => {
    const markup = render(1);
    expect(markup).toContain('Keyframe 1 of step 2 at 300 ms');
    expect(markup).toContain('aria-label="Zoom timeline in"');
    expect(markup).toContain('aria-label="Zoom timeline out"');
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
    expect(markup).not.toContain('aria-label="Story segments and chapters lane"');
  });
});

const sceneSteps: JourneyStep[] = [
  step({ id: 'open-1', action: 'wait', durationMs: 500, scene: 'Opening' }),
  step({ id: 'open-2', action: 'wait', durationMs: 250, scene: 'Opening' }),
  step({ id: 'demo-1', action: 'wait', durationMs: 400, scene: 'Demo' }),
  step({ id: 'close-1', action: 'wait', durationMs: 300, scene: 'Closing' }),
];

function renderScenes(selectedIndex: number | null, stepsInput = sceneSteps): string {
  return renderToStaticMarkup(
    createElement(Timeline, {
      steps: stepsInput,
      elements: [{ id: 'chapter-1', kind: 'chapter', text: 'Intro', fromMs: 0, durationMs: 1_000 }],
      onChange: () => {},
      selectedIndex,
      onSelect: () => {},
    }),
  );
}

describe('Timeline scene and chapter lane', () => {
  it('groups contiguous steps into proportional scene segments with chapter markers', () => {
    const markup = renderScenes(1);
    expect(markup).toContain('aria-label="Story segments and chapters lane"');
    expect(markup).toContain('aria-label="Segment Opening: steps 1-2');
    expect(markup).toContain('aria-label="Segment Demo: steps 3-3');
    expect(markup).toContain('aria-label="Segment Closing: steps 4-4');
    expect(markup).toContain('aria-label="Chapter marker: Intro"');
    expect(markup).toContain('Opening · 0:00.8');
  });

  it('shows scene controls for the selected scene and disables boundary moves', () => {
    const first = renderScenes(1);
    expect(first).toContain('aria-label="Segment controls for Opening"');
    expect(first).toMatch(/aria-label="Move segment Opening earlier"[^>]*disabled/);
    expect(first).not.toMatch(/aria-label="Move segment Opening later"[^>]*disabled/);
    expect(first).not.toMatch(/aria-label="Shorten segment Opening hold by 250 ms"[^>]*disabled/);
    expect(first).not.toMatch(/aria-label="Extend segment Opening hold by 250 ms"[^>]*disabled/);

    const middle = renderScenes(2);
    expect(middle).toContain('aria-label="Segment controls for Demo"');
    expect(middle).not.toMatch(/aria-label="Move segment Demo earlier"[^>]*disabled/);
    expect(middle).not.toMatch(/aria-label="Move segment Demo later"[^>]*disabled/);

    const last = renderScenes(3);
    expect(last).toContain('aria-label="Segment controls for Closing"');
    expect(last).not.toMatch(/aria-label="Move segment Closing earlier"[^>]*disabled/);
    expect(last).toMatch(/aria-label="Move segment Closing later"[^>]*disabled/);
  });

  it('shows no scene controls when no step is selected and marks unassigned steps', () => {
    const markup = renderScenes(null, steps);
    expect(markup).toContain('aria-label="Story segments and chapters lane"');
    expect(markup).toContain('aria-label="Segment Unassigned: steps 1-3');
    expect(markup).not.toContain('Segment controls for');
  });

  it('disables shortening a scene whose trailing hold is already zero', () => {
    const markup = renderScenes(0, [
      step({ id: 'still-1', action: 'wait', durationMs: 0, scene: 'Still' }),
    ]);
    expect(markup).toContain('aria-label="Segment controls for Still"');
    expect(markup).toMatch(/aria-label="Shorten segment Still hold by 250 ms"[^>]*disabled/);
    expect(markup).not.toMatch(/aria-label="Extend segment Still hold by 250 ms"[^>]*disabled/);
  });
});
