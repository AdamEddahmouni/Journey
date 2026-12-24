import { stepSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import {
  categorize,
  plannedPaths,
  stepForElement,
  targetIdentity,
  type MapElement,
} from './app-map.js';

const element = (overrides: Partial<MapElement>): MapElement => ({
  role: 'button',
  name: 'Save',
  tag: 'button',
  sensitive: false,
  targetable: true,
  ...overrides,
});

describe('application map helpers', () => {
  it('classifies what the map actually knows', () => {
    expect(categorize(element({}))).toBe('reachable');
    expect(categorize(element({ requires: { role: 'tab', name: 'Settings' } }))).toBe(
      'prerequisite',
    );
    expect(categorize(element({ sensitive: true }))).toBe('blocked');
    expect(categorize(element({ targetable: false }))).toBe('unsupported');
  });

  it('uses the same target identity the planner excludes', () => {
    expect(targetIdentity(element({}))).toBe(
      JSON.stringify({ strategy: 'role', role: 'button', name: 'Save' }),
    );
    expect(targetIdentity(element({ role: 'generic', targetStrategy: 'text' }))).toBe(
      JSON.stringify({ strategy: 'text', text: 'Save' }),
    );
  });

  it('builds only grounded steps, and none for blocked elements', () => {
    const id = 'step-test';
    expect(
      stepForElement(element({ role: 'textbox', name: 'Email', tag: 'input' }), id),
    ).toMatchObject({
      action: 'focus',
      target: { strategy: 'role', role: 'textbox', name: 'Email' },
    });
    expect(stepForElement(element({ role: 'link', name: 'Docs', tag: 'a' }), id)).toMatchObject({
      action: 'click',
    });
    expect(
      stepForElement(element({ role: 'heading', name: 'Projects', tag: 'h2' }), id),
    ).toMatchObject({ action: 'scroll', target: { strategy: 'heading', name: 'Projects' } });
    expect(stepForElement(element({ sensitive: true }), id)).toBeNull();
    expect(stepForElement(element({ targetable: false }), id)).toBeNull();
    expect(stepForElement(element({ role: 'paragraph', tag: 'p' }), id)).toBeNull();
    // Every produced step is a schema-valid step.
    expect(() =>
      stepSchema.parse(
        stepForElement(element({ role: 'tab', name: 'Members', tag: 'button' }), id),
      ),
    ).not.toThrow();
  });

  it('collects the paths a project already navigates to', () => {
    const steps = [
      stepSchema.parse({ id: 'a', action: 'navigate', url: 'http://localhost:3000/atlas/' }),
      stepSchema.parse({
        id: 'b',
        action: 'click',
        target: { strategy: 'role', role: 'link', name: 'Projects' },
      }),
      stepSchema.parse({
        id: 'c',
        action: 'navigate',
        url: 'http://localhost:3000/atlas/docs.html',
      }),
    ];
    expect([...plannedPaths(steps)]).toEqual(['/atlas', '/atlas/docs.html']);
  });
});
