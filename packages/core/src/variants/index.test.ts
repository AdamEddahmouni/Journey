import { describe, expect, it } from 'vitest';
import { presentationSchema, type Presentation } from '@journey/protocol';
import {
  PRESENTATION_VARIANT_IDS,
  PRESENTATION_VARIANT_SCHEMA_VERSION,
  PresentationVariantError,
  VARIANT_CONTROL_SUPPORT,
  getPresentationVariant,
  listPresentationVariants,
  presentationVariantSchema,
  resolvePresentationVariant,
  validatePresentationVariant,
  variantOverridesSchema,
} from './index.js';

const projectPresentation: Presentation = {
  width: 1_280,
  height: 720,
  fps: 24,
  theme: 'light',
  motion: 'none',
  stage: { background: 'theme', radius: 4 },
  cursor: 'arrow',
  elements: [
    {
      id: 'title-1',
      kind: 'title',
      text: 'Existing title',
      subtitle: 'Keep me',
      fromMs: 0,
      durationMs: 2_500,
    },
  ],
  brand: {
    name: 'Existing brand',
    accent: '#38bdf8',
    logo: { text: 'EB', position: 'top-left' },
  },
};

const snapshot = <T>(value: T): string => JSON.stringify(value);

describe('presentation variants', () => {
  it('exposes six valid, distinct, schema-versioned built-in variants', () => {
    const variants = listPresentationVariants();
    expect(variants).toHaveLength(6);
    expect(variants.map((variant) => variant.id)).toEqual([...PRESENTATION_VARIANT_IDS]);
    expect(new Set(variants.map((variant) => variant.id)).size).toBe(6);
    for (const variant of variants) {
      expect(variant.schemaVersion).toBe(PRESENTATION_VARIANT_SCHEMA_VERSION);
      expect(validatePresentationVariant(variant)).toEqual(variant);
      expect(presentationVariantSchema.safeParse(variant).success).toBe(true);
      expect(getPresentationVariant(variant.id)).toEqual(variant);
    }
    // Returned copies cannot mutate the built-in registry.
    const first = listPresentationVariants();
    first[0]!.presentation.theme = 'light';
    first[0]!.presentation.stage.radius = 48;
    expect(
      listPresentationVariants()[0]!.presentation.theme === 'dark' ||
        listPresentationVariants()[0]!.presentation.theme === 'light',
    ).toBe(true);
    expect(listPresentationVariants()[0]).toEqual(getPresentationVariant('clean-technical'));
    expect(getPresentationVariant('clean-technical').presentation.theme).toBe('dark');
  });

  it('applies all six variants to real protocol presentation fields and export options', () => {
    const allowedPresentationKeys = [
      'brand',
      'cursor',
      'elements',
      'fps',
      'height',
      'motion',
      'stage',
      'theme',
      'width',
    ];
    for (const variant of listPresentationVariants()) {
      const resolved = resolvePresentationVariant({ variant });
      expect(resolved.variantId).toBe(variant.id);
      expect(presentationSchema.safeParse(resolved.presentation).success).toBe(true);
      expect(Object.keys(resolved.presentation).sort()).toEqual(
        expect.arrayContaining(['cursor', 'fps', 'height', 'motion', 'stage', 'theme', 'width']),
      );
      for (const key of Object.keys(resolved.presentation)) {
        expect(allowedPresentationKeys).toContain(key);
      }
      // Descriptive direction fields never leak into the protocol presentation.
      expect('transition' in resolved.presentation).toBe(false);
      expect('framing' in resolved.presentation).toBe(false);
      expect('calloutDensity' in resolved.presentation).toBe(false);
      expect('introOutro' in resolved.presentation).toBe(false);
      expect(resolved.exportOptions).toEqual({
        format: variant.exportDefaults.format,
        quality: variant.exportDefaults.quality,
        theme: variant.presentation.theme,
        fps: variant.presentation.fps,
        stage: { width: variant.presentation.width, height: variant.presentation.height },
        motion: variant.presentation.motion,
        pace: variant.direction.pace,
      });
      expect(resolved.presentation.stage).toEqual(variant.presentation.stage);
      expect(resolved.presentation.cursor).toBe(variant.presentation.cursor);
      expect(resolved.preserved).toEqual({ elementCount: 0, hasBrand: false });
      expect(resolved.overridesApplied).toEqual([]);
    }
  });

  it('qualifies portrait 1080x1920 separately from landscape 1920x1080 and checks aspect ratios', () => {
    const portrait = resolvePresentationVariant({ variant: 'portrait-social' });
    expect(portrait.presentation.width).toBe(1_080);
    expect(portrait.presentation.height).toBe(1_920);
    expect(portrait.exportOptions.stage).toEqual({ width: 1_080, height: 1_920 });
    expect(portrait.direction.framing).toBe('portrait');
    expect(getPresentationVariant('portrait-social').aspectRatio).toBe('9:16');

    for (const id of PRESENTATION_VARIANT_IDS.filter((entry) => entry !== 'portrait-social')) {
      const variant = getPresentationVariant(id);
      expect(variant.aspectRatio).toBe('16:9');
      expect(variant.presentation.width).toBe(1_920);
      expect(variant.presentation.height).toBe(1_080);
    }

    const mismatched = {
      ...getPresentationVariant('cinematic-showcase'),
      aspectRatio: '9:16' as const,
    };
    expect(() => validatePresentationVariant(mismatched)).toThrow(PresentationVariantError);
    expect(() => validatePresentationVariant({ ...mismatched, aspectRatio: '16:9' })).not.toThrow();
  });

  it('preserves existing project elements and brand, applies explicit overrides and never mutates', () => {
    const projectBefore = snapshot(projectPresentation);
    const overrides = {
      fps: 60,
      theme: 'light' as const,
      cursor: 'arrow' as const,
      stage: { radius: 24, background: 'grid' as const },
      quality: 'high' as const,
      pace: 'slow' as const,
    };
    const overridesBefore = snapshot(overrides);
    const resolved = resolvePresentationVariant({
      variant: 'portrait-social',
      presentation: projectPresentation,
      overrides,
    });
    expect(snapshot(projectPresentation)).toBe(projectBefore);
    expect(snapshot(overrides)).toBe(overridesBefore);

    // Variant visuals win over the project's old visual settings.
    expect(resolved.presentation.width).toBe(1_080);
    expect(resolved.presentation.height).toBe(1_920);
    expect(resolved.presentation.motion).toBe('smooth');
    // Explicit overrides win over variant defaults.
    expect(resolved.presentation).toMatchObject({
      fps: 60,
      theme: 'light',
      motion: 'smooth',
      cursor: 'arrow',
      stage: { radius: 24, background: 'grid' },
    });
    expect(resolved.exportOptions).toMatchObject({
      format: 'mp4',
      quality: 'high',
      theme: 'light',
      fps: 60,
      stage: { width: 1_080, height: 1_920 },
      pace: 'slow',
    });
    expect(resolved.overridesApplied).toEqual([
      'fps',
      'theme',
      'cursor',
      'stage.background',
      'stage.radius',
      'quality',
      'pace',
    ]);
    // Existing presentation elements and brand are preserved without shared references.
    expect(resolved.presentation.elements).toEqual(projectPresentation.elements);
    expect(resolved.presentation.brand).toEqual(projectPresentation.brand);
    expect(resolved.presentation.elements).not.toBe(projectPresentation.elements);
    expect(resolved.presentation.brand).not.toBe(projectPresentation.brand);
    expect(resolved.preserved).toEqual({ elementCount: 1, hasBrand: true });
    expect(presentationSchema.safeParse(resolved.presentation).success).toBe(true);

    projectPresentation.elements!.push({
      id: 'later',
      kind: 'caption',
      text: 'Added after resolve',
      fromMs: 100,
      durationMs: 500,
    });
    expect(resolved.presentation.elements).toHaveLength(1);
    expect(resolved.presentation).not.toHaveProperty('transition');
  });

  it('is deterministic for identical inputs', () => {
    const input = {
      variant: 'documentation-tutorial',
      presentation: projectPresentation,
      overrides: { fps: 25 },
    };
    const first = resolvePresentationVariant(input);
    const second = resolvePresentationVariant(input);
    expect(second).toEqual(first);
    expect(snapshot(second)).toBe(snapshot(first));
    expect(resolvePresentationVariant({ variant: getPresentationVariant('release-fast') })).toEqual(
      resolvePresentationVariant({ variant: 'release-fast' }),
    );
  });

  it('documents supported, partial and unsupported controls honestly', () => {
    expect(VARIANT_CONTROL_SUPPORT['aspect-ratio'].status).toBe('supported');
    expect(VARIANT_CONTROL_SUPPORT.theme.status).toBe('supported');
    expect(VARIANT_CONTROL_SUPPORT.pacing.status).toBe('supported');
    expect(VARIANT_CONTROL_SUPPORT['export-quality'].status).toBe('supported');
    expect(VARIANT_CONTROL_SUPPORT.cursor.status).toBe('supported');
    expect(VARIANT_CONTROL_SUPPORT.framing.status).toBe('partial');
    expect(VARIANT_CONTROL_SUPPORT['callout-density'].status).toBe('partial');
    expect(VARIANT_CONTROL_SUPPORT['intro-outro'].status).toBe('partial');
    expect(VARIANT_CONTROL_SUPPORT.background.status).toBe('partial');
    expect(VARIANT_CONTROL_SUPPORT.transition.status).toBe('unsupported');
    expect(VARIANT_CONTROL_SUPPORT['cursor-trail'].status).toBe('unsupported');
    expect(VARIANT_CONTROL_SUPPORT.transition.note).toContain('No scene transition');
    expect(VARIANT_CONTROL_SUPPORT.framing.note).toContain('No protocol field');

    const resolved = resolvePresentationVariant({ variant: 'cinematic-showcase' });
    expect(resolved.direction.transition).toBe('crossfade');
    // crossfade intent is descriptive only; resolved output stays on supported fields.
    expect(resolved.presentation).not.toHaveProperty('transition');
    expect(resolved.controlSupport.transition.status).toBe('unsupported');
  });

  it('rejects malformed variants, unknown ids, invalid overrides and unrenderable stages', () => {
    const base = getPresentationVariant('clean-technical');
    expect(() => getPresentationVariant('unknown-preset')).toThrow(/Unknown presentation variant/);
    expect(() => validatePresentationVariant({ ...base, schemaVersion: 2 })).toThrow(
      PresentationVariantError,
    );
    expect(() => validatePresentationVariant({ ...base, unexpected: true })).toThrow(
      PresentationVariantError,
    );
    expect(() => validatePresentationVariant({ ...base, presentation: undefined })).toThrow(
      PresentationVariantError,
    );
    const missing = { ...base } as Record<string, unknown>;
    delete missing.label;
    expect(() => validatePresentationVariant(missing)).toThrow(PresentationVariantError);

    expect(() =>
      validatePresentationVariant({
        ...base,
        presentation: { ...base.presentation, width: 1_921 },
      }),
    ).toThrow(/even|does not match/);
    expect(() =>
      validatePresentationVariant({
        ...base,
        presentation: { ...base.presentation, width: 5_120 },
      }),
    ).toThrow(/3840x2160/);
    expect(() =>
      resolvePresentationVariant({
        variant: 'clean-technical',
        overrides: { width: 1_921 } as never,
      }),
    ).toThrow(/even/);
    expect(() =>
      resolvePresentationVariant({
        variant: 'clean-technical',
        overrides: { unknownField: true } as never,
      }),
    ).toThrow(/Invalid variant overrides/);
    expect(() =>
      resolvePresentationVariant({
        variant: { ...base, id: 'not-built-in' as never },
      }),
    ).toThrow(PresentationVariantError);
    expect(variantOverridesSchema.safeParse({ stage: { unknown: 1 } }).success).toBe(false);
    expect(variantOverridesSchema.safeParse({ stage: { radius: 12 } }).success).toBe(true);

    // GIF has real technical limits; invalid combinations fail clearly.
    expect(() =>
      resolvePresentationVariant({
        variant: 'portrait-social',
        overrides: { format: 'gif' },
      }),
    ).toThrow(/GIF export supports at most 1280x720/);
    expect(
      resolvePresentationVariant({
        variant: 'clean-technical',
        overrides: { format: 'gif', width: 1_280, height: 720, fps: 20 },
      }).exportOptions.format,
    ).toBe('gif');
  });
});
