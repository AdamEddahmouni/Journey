import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_DURATION_MS,
  elementOpacity,
  PRESENTATION_TEMPLATES,
  resolvePresentationElements,
} from './presentation.js';
import { presentationElementSchema } from './schema.js';

describe('presentation element timing', () => {
  const chapter = presentationElementSchema.parse({
    id: 'chapter-1',
    kind: 'chapter',
    text: 'Intro',
  });
  const endCard = presentationElementSchema.parse({
    id: 'end-1',
    kind: 'end',
    text: 'Thanks',
    anchor: 'end',
  });

  it('resolves from the start by default and backwards for end-anchored elements', () => {
    const resolved = resolvePresentationElements([chapter, endCard], 10_000);
    expect(resolved[0]).toMatchObject({ startMs: 0, endMs: DEFAULT_ELEMENT_DURATION_MS.chapter });
    expect(resolved[1]).toMatchObject({ startMs: 7_000, endMs: 10_000 });
  });

  it('honours explicit start and duration over the defaults', () => {
    const resolved = resolvePresentationElements(
      [{ ...chapter, fromMs: 2_000, durationMs: 500 }],
      10_000,
    );
    expect(resolved[0]).toMatchObject({ startMs: 2_000, endMs: 2_500 });
  });

  it('never anchors an end card before zero or past the composition', () => {
    const resolved = resolvePresentationElements([{ ...endCard, durationMs: 5_000 }], 2_000);
    expect(resolved[0]).toMatchObject({ startMs: 0, endMs: 2_000 });
  });

  it('fades in and out and is invisible outside the window', () => {
    expect(elementOpacity(1_000, 3_000, 999)).toBe(0);
    expect(elementOpacity(1_000, 3_000, 1_000)).toBe(0);
    expect(elementOpacity(1_000, 3_000, 1_150)).toBeCloseTo(0.5);
    expect(elementOpacity(1_000, 3_000, 2_000)).toBe(1);
    expect(elementOpacity(1_000, 3_000, 2_850)).toBeCloseTo(0.5);
    expect(elementOpacity(1_000, 3_000, 3_001)).toBe(0);
  });
});

describe('presentation templates', () => {
  it('generate schema-valid, uniquely identified elements', () => {
    for (const template of PRESENTATION_TEMPLATES) {
      const elements = template.build('Atlas', 20_000);
      expect(elements.length).toBeGreaterThan(0);
      expect(new Set(elements.map((element) => element.id)).size).toBe(elements.length);
      for (const element of elements) {
        expect(presentationElementSchema.safeParse(element).success).toBe(true);
      }
    }
  });

  it('place their elements inside the composition', () => {
    for (const template of PRESENTATION_TEMPLATES) {
      const elements = template.build('Atlas', 20_000);
      const resolved = resolvePresentationElements(elements, 20_000);
      for (const element of resolved) {
        expect(element.startMs).toBeGreaterThanOrEqual(0);
        expect(element.endMs).toBeLessThanOrEqual(20_000);
      }
      expect(resolved.some((element) => element.kind === 'end')).toBe(true);
    }
  });

  it('offers release note, feature tour and onboarding templates with unique ids', () => {
    const ids = PRESENTATION_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['release-note', 'feature-tour', 'onboarding']));
    const onboarding = PRESENTATION_TEMPLATES.find((template) => template.id === 'onboarding');
    expect(onboarding?.build('Atlas', 20_000).map((element) => element.kind)).toEqual([
      'title',
      'caption',
      'lower-third',
      'end',
    ]);
  });
});
