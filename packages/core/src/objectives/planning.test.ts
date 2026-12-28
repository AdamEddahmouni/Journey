import type { DiscoveryResult } from '../explorer/index.js';
import { describe, expect, it } from 'vitest';
import { planNarrativeDeterministic } from '../director/index.js';
import { getObjectiveProfile } from './index.js';

function overviewDiscovery(): DiscoveryResult {
  const url = 'http://localhost:3000/';
  return {
    startUrl: url,
    pages: [
      {
        url,
        parentUrl: null,
        depth: 0,
        title: 'Workspace overview',
        headings: ['Workspace overview'],
        headingDetails: [{ text: 'Workspace overview', level: 1, top: 40 }],
        landmarks: [],
        elements: [],
        links: [],
        dynamic: false,
        settleMs: 0,
        viewport: { width: 1440, height: 900 },
      },
    ],
  };
}

describe('objective profile planning integration', () => {
  it('keeps default planning unchanged when no profile is requested', () => {
    const narrative = planNarrativeDeterministic(overviewDiscovery(), 16, 'workspace overview');
    expect(narrative.diagnostics.duration.targetMs).toBeNull();
    expect(narrative.diagnostics.budget.maxSteps).toBe(16);
  });

  it('applies a requested profile duration budget and step preference', () => {
    const profile = getObjectiveProfile('short-form-social')!;
    const narrative = planNarrativeDeterministic(overviewDiscovery(), 16, 'workspace overview', {
      objectiveProfile: 'short-form-social',
    });
    expect(narrative.diagnostics.duration.targetMs).toBe(profile.duration.targetMs);
    expect(narrative.diagnostics.budget.maxSteps).toBe(
      Math.min(16, profile.actionSelection.maxSteps),
    );
    expect(narrative.steps.length).toBeLessThanOrEqual(profile.actionSelection.maxSteps);
  });

  it('rejects a malformed or unknown profile before planning', () => {
    expect(() =>
      planNarrativeDeterministic(overviewDiscovery(), 16, undefined, {
        objectiveProfile: 'not-a-profile',
      }),
    ).toThrow(/objective profile/i);
  });
});
