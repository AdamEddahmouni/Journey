import { describe, expect, it } from 'vitest';
import {
  buildObjectivePlanningDirectives,
  getObjectiveProfile,
  listObjectiveProfiles,
  OBJECTIVE_PROFILE_IDS,
  OBJECTIVE_PROFILE_SCHEMA_VERSION,
  ObjectiveProfileError,
  objectiveProfileTerms,
  objectiveProfileSchema,
  resolveObjectiveProfile,
  validateObjectiveProfile,
} from './index.js';

describe('objective profiles', () => {
  it('defines all nine built-in profiles with stable, valid, versioned data', () => {
    const profiles = listObjectiveProfiles();
    expect(profiles).toHaveLength(9);
    expect(profiles.map((profile) => profile.id)).toEqual([...OBJECTIVE_PROFILE_IDS]);
    for (const profile of profiles) {
      expect(profile.schemaVersion).toBe(OBJECTIVE_PROFILE_SCHEMA_VERSION);
      expect(profile.provenance).toEqual({
        origin: 'built-in',
        profileVersion: 1,
        deterministic: true,
        source: 'journey-objective-profiles',
      });
      expect(objectiveProfileSchema.safeParse(profile).success).toBe(true);
      expect(profile.duration.minMs).toBeLessThanOrEqual(profile.duration.targetMs);
      expect(profile.duration.targetMs).toBeLessThanOrEqual(profile.duration.maxMs);
      expect(profile.discovery.focusTerms.length).toBeGreaterThan(0);
    }
  });

  it('resolves ids deterministically and defaults to product-overview', () => {
    expect(resolveObjectiveProfile().id).toBe('product-overview');
    expect(resolveObjectiveProfile('product-overview')).toEqual(resolveObjectiveProfile());
    for (const id of OBJECTIVE_PROFILE_IDS) {
      expect(resolveObjectiveProfile(id)).toEqual(getObjectiveProfile(id));
    }
    expect(getObjectiveProfile('unknown')).toBeUndefined();
  });

  it('returns fresh copies so callers cannot mutate built-ins', () => {
    const first = resolveObjectiveProfile('product-overview');
    first.name = 'mutated';
    first.duration.targetMs = 3_000;
    first.discovery.focusTerms.push('mutated');
    const second = resolveObjectiveProfile('product-overview');
    expect(second.name).toBe('Product overview');
    expect(second.duration.targetMs).toBe(45_000);
    expect(second.discovery.focusTerms).not.toContain('mutated');
  });

  it('rejects unknown ids and malformed or out-of-bounds profiles', () => {
    expect(() => resolveObjectiveProfile('not-a-profile')).toThrow(ObjectiveProfileError);
    expect(() => resolveObjectiveProfile('not-a-profile')).toThrow(/Available profiles/);

    const base = resolveObjectiveProfile('technical-demo');
    const invalidCases: unknown[] = [
      { ...base, schemaVersion: 2 },
      { ...base, extra: true },
      { ...base, schemaVersion: 1, duration: { targetMs: 5_000, minMs: 10_000, maxMs: 20_000 } },
      { ...base, schemaVersion: 1, camera: { ...base.camera, zoom: 'extreme' } },
      { ...base, schemaVersion: 1, callouts: { ...base.callouts, maxPerScene: 99 } },
      { ...base, schemaVersion: 1, pacing: { ...base.pacing, readingMsPerWord: 1 } },
      { ...base, schemaVersion: 1, provenance: { ...base.provenance, deterministic: false } },
      {
        ...base,
        schemaVersion: 1,
        workflow: { ...base.workflow, relevanceWeights: { control: 4 } },
      },
      null,
      'not-an-object',
    ];
    for (const invalid of invalidCases) {
      const result = validateObjectiveProfile(invalid);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
    }
    expect(() => resolveObjectiveProfile(base as never)).not.toThrow();
    expect(() => resolveObjectiveProfile({ ...base, schemaVersion: 2 } as never)).toThrow(
      ObjectiveProfileError,
    );
  });

  it('accepts a valid custom profile with the same schema and provenance rules', () => {
    const base = resolveObjectiveProfile('support-tutorial');
    const custom = {
      ...base,
      id: 'custom-refunds',
      name: 'Refund walkthrough',
      provenance: { ...base.provenance, origin: 'custom' as const, source: 'test-suite' },
    };
    const validated = validateObjectiveProfile(custom);
    expect(validated.ok).toBe(true);
    if (validated.ok) expect(validated.profile.provenance.origin).toBe('custom');
    expect(resolveObjectiveProfile(custom).id).toBe('custom-refunds');
    expect(resolveObjectiveProfile(custom).provenance.origin).toBe('custom');
  });

  it('produces different planning directives for different objectives', () => {
    const overview = buildObjectivePlanningDirectives('product-overview');
    const onboarding = buildObjectivePlanningDirectives('onboarding-walkthrough');
    const social = buildObjectivePlanningDirectives('short-form-social');

    expect(overview.requiresOutcome).toBe(true);
    expect(overview.sceneOrdering).toBe('context-first');
    expect(overview.context.establishContext).toBe(true);
    expect(overview.actionSelection.allowMultiPage).toBe(true);

    expect(onboarding.actionSelection.preferForms).toBe(true);
    expect(onboarding.actionSelection.allowMultiPage).toBe(false);
    expect(onboarding.completion.requireCompletion).toBe(true);
    expect(onboarding.pacing.readingMsPerWord).toBeGreaterThan(overview.pacing.readingMsPerWord);

    expect(social.duration.targetMs).toBeLessThan(overview.duration.targetMs);
    expect(social.context.establishContext).toBe(false);
    expect(social.callouts.maxPerScene).toBeLessThan(overview.callouts.maxPerScene);
    expect(social.camera.zoom).toBe('dynamic');
    expect(social.completion.allowOutcomeHold).toBe(false);
    expect(social.terms).not.toEqual(overview.terms);
  });

  it('derives deterministic objective terms from profile focus terms and the goal', () => {
    const first = objectiveProfileTerms('technical-demo', 'Inspect API data and inspect results');
    const second = objectiveProfileTerms('technical-demo', 'Inspect API data and inspect results');
    expect(first).toEqual(second);
    expect(first).toContain('workflow');
    expect(first).toContain('api');
    expect(first.filter((term) => term === 'inspect')).toHaveLength(1);
    expect(first.length).toBeLessThanOrEqual(24);
    expect(objectiveProfileTerms('developer-documentation', '')).toEqual(
      objectiveProfileTerms('developer-documentation'),
    );
  });

  it('keeps directives serialisable and detached from built-in definitions', () => {
    const first = buildObjectivePlanningDirectives('sales-demo', 'Compare pricing plans');
    const input = resolveObjectiveProfile('sales-demo');
    const second = buildObjectivePlanningDirectives(input, 'Compare pricing plans');
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
    expect(first).toEqual(second);
    first.workflow.preferredPatterns.push('mutated');
    expect(buildObjectivePlanningDirectives('sales-demo', 'Compare pricing plans')).toEqual(second);
    expect(first.terms).toContain('pricing');
    expect(first.terms).toContain('plan');
  });
});
