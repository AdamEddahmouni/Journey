import { projectSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import type { DiscoveryResult } from '../explorer/index.js';
import { planDeterministic } from './index.js';

const discovery: DiscoveryResult = {
  startUrl: 'http://localhost:3000/',
  pages: [
    {
      url: 'http://localhost:3000/',
      title: 'Home',
      headings: ['Welcome', 'Features', 'How it works'],
      elements: [
        {
          role: 'link',
          name: 'Pricing',
          sensitive: false,
          href: 'http://localhost:3000/pricing',
        },
        { role: 'button', name: 'Start free', sensitive: false, href: null },
        { role: 'button', name: 'Delete account', sensitive: true, href: null },
      ],
      links: ['http://localhost:3000/pricing'],
    },
    {
      url: 'http://localhost:3000/pricing',
      title: 'Pricing',
      headings: ['Plans', 'Starter'],
      elements: [],
      links: [],
    },
  ],
};

const presentation = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark' as const,
  motion: 'smooth' as const,
};

describe('deterministic planner', () => {
  it('starts with navigation and produces a valid bounded project', () => {
    const steps = planDeterministic(discovery);
    expect(steps[0]).toMatchObject({ action: 'navigate', url: discovery.startUrl });
    expect(steps.length).toBeLessThanOrEqual(12);
    expect(() =>
      projectSchema.parse({
        schemaVersion: 1,
        name: 'Planner test',
        target: { url: discovery.startUrl },
        presentation,
        steps,
      }),
    ).not.toThrow();
  });

  it('never targets sensitive controls', () => {
    const steps = planDeterministic(discovery);
    expect(JSON.stringify(steps)).not.toContain('Delete account');
  });

  it('follows the link to a discovered page', () => {
    const steps = planDeterministic(discovery);
    expect(
      steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Pricing',
      ),
    ).toBe(true);
  });

  it('respects the step budget', () => {
    expect(planDeterministic(discovery, 3)).toHaveLength(3);
  });
});
