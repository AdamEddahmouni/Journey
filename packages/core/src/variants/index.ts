/**
 * Reusable presentation variants (schema version 1).
 *
 * A presentation variant is a deterministic preset for appearance and export
 * settings. It is independent of the recorded workflow: resolving a variant
 * never edits steps, never recaptures the browser and never mutates the
 * project presentation or its elements/brand. Explicit overrides win over
 * variant defaults.
 *
 * Only settings the existing protocol, compositor and exporter support are
 * mapped to real fields. Intents without a protocol field (scene transitions,
 * cursor trails, automatic portrait reframing, callout synthesis) are kept as
 * descriptive direction metadata and marked in `VARIANT_CONTROL_SUPPORT`.
 */

import { z } from 'zod';
import { presentationSchema, type Presentation } from '@journey/protocol';
import type { ExportQuality, VideoFormat } from '../capture/compositor.js';
import type { Pace } from '../motion/index.js';

export const PRESENTATION_VARIANT_SCHEMA_VERSION = 1 as const;

export const PRESENTATION_VARIANT_IDS = [
  'clean-technical',
  'cinematic-showcase',
  'release-fast',
  'documentation-tutorial',
  'minimal-capture',
  'portrait-social',
] as const;

export type PresentationVariantId = (typeof PRESENTATION_VARIANT_IDS)[number];

export const VARIANT_PACES = ['fast', 'normal', 'slow'] as const;
export const VARIANT_FORMATS = ['mp4', 'webm', 'gif'] as const;
export const VARIANT_QUALITIES = ['draft', 'balanced', 'high'] as const;
export const VARIANT_FRAMINGS = ['overview', 'balanced', 'close', 'portrait'] as const;
export const VARIANT_TRANSITIONS = ['cut', 'crossfade'] as const;
export const VARIANT_CALLOUT_DENSITIES = ['none', 'low', 'medium', 'high'] as const;
export const VARIANT_INTRO_OUTROS = ['none', 'minimal', 'branded'] as const;

const variantStageSchema = z
  .object({
    background: z.enum(['theme', 'dark', 'light', 'grid']),
    radius: z.number().int().min(0).max(48),
  })
  .strict();

const variantPresentationSchema = z
  .object({
    width: z.number().int().min(320).max(7_680),
    height: z.number().int().min(240).max(4_320),
    fps: z.number().int().min(1).max(120),
    theme: z.enum(['light', 'dark']),
    motion: z.enum(['smooth', 'none']),
    stage: variantStageSchema,
    cursor: z.enum(['arrow', 'dot']),
  })
  .strict();

const variantDirectionSchema = z
  .object({
    pace: z.enum(VARIANT_PACES),
    framing: z.enum(VARIANT_FRAMINGS),
    transition: z.enum(VARIANT_TRANSITIONS),
    calloutDensity: z.enum(VARIANT_CALLOUT_DENSITIES),
    introOutro: z.enum(VARIANT_INTRO_OUTROS),
  })
  .strict();

const variantExportDefaultsSchema = z
  .object({
    format: z.enum(VARIANT_FORMATS),
    quality: z.enum(VARIANT_QUALITIES),
  })
  .strict();

/**
 * Versioned presentation profile. `aspectRatio` is checked against the two
 * stage dimensions so a preset cannot describe a different shape than it
 * renders. Stage sizes must be even and within the real compositor bounds
 * (320x240 to 3840x2160).
 */
export const presentationVariantSchema = z
  .object({
    schemaVersion: z.literal(PRESENTATION_VARIANT_SCHEMA_VERSION),
    id: z.enum(PRESENTATION_VARIANT_IDS),
    label: z.string().min(1).max(60),
    description: z.string().min(1).max(240),
    aspectRatio: z.enum(['16:9', '9:16']),
    presentation: variantPresentationSchema,
    exportDefaults: variantExportDefaultsSchema,
    direction: variantDirectionSchema,
  })
  .strict()
  .superRefine((variant, context) => {
    const { width, height } = variant.presentation;
    if (width % 2 !== 0 || height % 2 !== 0) {
      context.addIssue({
        code: 'custom',
        message: 'Presentation variant width and height must be even.',
        path: ['presentation'],
      });
    }
    if (width > 3_840 || height > 2_160) {
      context.addIssue({
        code: 'custom',
        message: 'Presentation variant stage must not exceed 3840x2160.',
        path: ['presentation'],
      });
    }
    const matchesAspect =
      variant.aspectRatio === '16:9' ? width * 9 === height * 16 : width * 16 === height * 9;
    if (!matchesAspect) {
      context.addIssue({
        code: 'custom',
        message: `Stage ${width}x${height} does not match aspectRatio ${variant.aspectRatio}.`,
        path: ['aspectRatio'],
      });
    }
  });

export type PresentationVariant = z.infer<typeof presentationVariantSchema>;

export type VariantControl =
  | 'aspect-ratio'
  | 'theme'
  | 'motion'
  | 'fps'
  | 'export-quality'
  | 'pacing'
  | 'framing'
  | 'cursor'
  | 'cursor-trail'
  | 'transition'
  | 'callout-density'
  | 'background'
  | 'intro-outro';

export type VariantControlStatus = 'supported' | 'partial' | 'unsupported';

export interface VariantControlInfo {
  status: VariantControlStatus;
  note: string;
}

/**
 * What each variant intent can actually control today. `partial` means only a
 * related existing setting is applied; `unsupported` means the value is kept
 * as descriptive direction and no renderer field consumes it.
 */
export const VARIANT_CONTROL_SUPPORT: Readonly<Record<VariantControl, VariantControlInfo>> = {
  'aspect-ratio': {
    status: 'supported',
    note: 'Applied as the output stage size. Portrait uses a 1080x1920 stage; the 16:9 page is fitted, not re-cropped.',
  },
  theme: { status: 'supported', note: 'Applied as presentation.theme and export theme.' },
  motion: {
    status: 'supported',
    note: 'Applied as presentation.motion; none disables camera movement and cursor travel.',
  },
  fps: { status: 'supported', note: 'Applied as presentation.fps and export fps.' },
  'export-quality': {
    status: 'supported',
    note: 'Applied as the default export quality; an explicit override wins.',
  },
  pacing: {
    status: 'supported',
    note: 'Applied as the exporter pace (fast/normal/slow), which scales motion timing.',
  },
  framing: {
    status: 'partial',
    note: 'Descriptive intent only. No protocol field overrides planner camera framing; motion and pace shape zoom timing.',
  },
  cursor: {
    status: 'supported',
    note: 'Applied to presentation.cursor. Re-exporting an existing run with exportRun cannot change cursor appearance; compose or re-record from the resolved project presentation.',
  },
  'cursor-trail': {
    status: 'unsupported',
    note: 'No protocol or compositor option controls cursor trail length or style.',
  },
  transition: {
    status: 'unsupported',
    note: 'No scene transition field exists. Only presentation element fades and cut composition are available.',
  },
  'callout-density': {
    status: 'partial',
    note: 'Direction metadata only. Existing project presentation elements are preserved; the variant does not add or remove callouts.',
  },
  background: {
    status: 'partial',
    note: 'Applied to presentation.stage.background for project composition. exportRun reads this from the stored project, so a run export alone cannot override it.',
  },
  'intro-outro': {
    status: 'partial',
    note: 'Direction metadata only. Existing title/end elements are preserved; the variant does not synthesize intro or outro cards.',
  },
};

const RAW_PRESENTATION_VARIANTS: readonly PresentationVariant[] = [
  {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    id: 'clean-technical',
    label: 'Clean technical',
    description:
      'Neutral dark engineering look with grid stage, dot cursor and restrained callouts.',
    aspectRatio: '16:9',
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      stage: { background: 'grid', radius: 12 },
      cursor: 'dot',
    },
    exportDefaults: { format: 'mp4', quality: 'balanced' },
    direction: {
      pace: 'normal',
      framing: 'balanced',
      transition: 'cut',
      calloutDensity: 'low',
      introOutro: 'none',
    },
  },
  {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    id: 'cinematic-showcase',
    label: 'Cinematic product showcase',
    description:
      'Slow dark showcase with a rounded window, branded cards and closer framing intent.',
    aspectRatio: '16:9',
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      stage: { background: 'theme', radius: 28 },
      cursor: 'arrow',
    },
    exportDefaults: { format: 'mp4', quality: 'high' },
    direction: {
      pace: 'slow',
      framing: 'close',
      transition: 'crossfade',
      calloutDensity: 'medium',
      introOutro: 'branded',
    },
  },
  {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    id: 'release-fast',
    label: 'Fast-paced release announcement',
    description: 'Dark, quick pacing with draft export defaults for short release snippets.',
    aspectRatio: '16:9',
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      stage: { background: 'dark', radius: 20 },
      cursor: 'dot',
    },
    exportDefaults: { format: 'mp4', quality: 'draft' },
    direction: {
      pace: 'fast',
      framing: 'balanced',
      transition: 'cut',
      calloutDensity: 'low',
      introOutro: 'minimal',
    },
  },
  {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    id: 'documentation-tutorial',
    label: 'Documentation tutorial',
    description: 'Light, slower walkthrough with a square-ish window and room for more callouts.',
    aspectRatio: '16:9',
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'light',
      motion: 'smooth',
      stage: { background: 'light', radius: 8 },
      cursor: 'arrow',
    },
    exportDefaults: { format: 'mp4', quality: 'balanced' },
    direction: {
      pace: 'slow',
      framing: 'overview',
      transition: 'cut',
      calloutDensity: 'high',
      introOutro: 'minimal',
    },
  },
  {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    id: 'minimal-capture',
    label: 'Minimal screen capture',
    description:
      'Square-cornered light stage with reduced motion and no callout or card treatment.',
    aspectRatio: '16:9',
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'light',
      motion: 'none',
      stage: { background: 'theme', radius: 0 },
      cursor: 'dot',
    },
    exportDefaults: { format: 'mp4', quality: 'draft' },
    direction: {
      pace: 'normal',
      framing: 'overview',
      transition: 'cut',
      calloutDensity: 'none',
      introOutro: 'none',
    },
  },
  {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    id: 'portrait-social',
    label: 'Portrait social demonstration',
    description: '1080x1920 vertical stage with dark rounded framing and fast social pacing.',
    aspectRatio: '9:16',
    presentation: {
      width: 1_080,
      height: 1_920,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      stage: { background: 'dark', radius: 32 },
      cursor: 'dot',
    },
    exportDefaults: { format: 'mp4', quality: 'balanced' },
    direction: {
      pace: 'fast',
      framing: 'portrait',
      transition: 'cut',
      calloutDensity: 'low',
      introOutro: 'branded',
    },
  },
];

const PRESENTATION_VARIANTS: readonly PresentationVariant[] = Object.freeze(
  RAW_PRESENTATION_VARIANTS.map((variant) => Object.freeze(variant)),
);

const presentationOverrideFieldsSchema = z
  .object({
    width: z.number().int().min(320).max(7_680).optional(),
    height: z.number().int().min(240).max(4_320).optional(),
    fps: z.number().int().min(1).max(120).optional(),
    theme: z.enum(['light', 'dark']).optional(),
    motion: z.enum(['smooth', 'none']).optional(),
    cursor: z.enum(['arrow', 'dot']).optional(),
    stage: z
      .object({
        background: z.enum(['theme', 'dark', 'light', 'grid']).optional(),
        radius: z.number().int().min(0).max(48).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Explicit per-call overrides. Unknown keys are rejected, not ignored. */
export const variantOverridesSchema = presentationOverrideFieldsSchema
  .extend({
    pace: z.enum(VARIANT_PACES).optional(),
    format: z.enum(VARIANT_FORMATS).optional(),
    quality: z.enum(VARIANT_QUALITIES).optional(),
  })
  .strict();

export type VariantOverrides = z.infer<typeof variantOverridesSchema>;

/** Real Presentation fields constrained to what the compositor can render. */
const resolvedPresentationSchema = presentationSchema.superRefine((presentation, context) => {
  const { width, height } = presentation;
  if (width % 2 !== 0 || height % 2 !== 0) {
    context.addIssue({
      code: 'custom',
      message: 'Presentation width and height must be even for video output.',
      path: ['width'],
    });
  }
  if (width > 3_840 || height > 2_160) {
    context.addIssue({
      code: 'custom',
      message: 'Presentation stage must not exceed 3840x2160 (the compositor maximum).',
      path: ['width'],
    });
  }
});

export interface VariantExportOptions {
  format: VideoFormat;
  quality: ExportQuality;
  theme: 'light' | 'dark';
  fps: number;
  stage: { width: number; height: number };
  motion: 'smooth' | 'none';
  pace: Pace;
}

export interface ResolvePresentationVariantInput {
  /** Built-in variant id or a validated variant object. */
  variant: string | PresentationVariant;
  /**
   * The project's existing presentation. It is validated and only its
   * elements and brand are preserved; variant fields replace visual settings
   * so the preset is not silently ignored. Use `overrides` for custom values.
   */
  presentation?: Presentation | undefined;
  /** Explicit overrides; highest precedence. Unknown keys are rejected. */
  overrides?: VariantOverrides | undefined;
}

export interface ResolvedPresentationVariant {
  schemaVersion: typeof PRESENTATION_VARIANT_SCHEMA_VERSION;
  variantId: PresentationVariantId;
  /** Validated real protocol presentation; no unsupported fields are added. */
  presentation: Presentation;
  /** Options accepted by exportRun/compose for a presentation-only re-render. */
  exportOptions: VariantExportOptions;
  /** Variant direction metadata; unsupported controls are documented above. */
  direction: PresentationVariant['direction'];
  /** Existing project elements/brand kept untouched. */
  preserved: {
    elementCount: number;
    hasBrand: boolean;
  };
  overridesApplied: string[];
  controlSupport: Readonly<Record<VariantControl, VariantControlInfo>>;
}

export class PresentationVariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PresentationVariantError';
  }
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Parse and validate an untrusted presentation variant. */
export function validatePresentationVariant(input: unknown): PresentationVariant {
  const parsed = presentationVariantSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new PresentationVariantError(
      `Invalid presentation variant: ${path}${issue?.message ?? 'unknown error'}`,
    );
  }
  return parsed.data;
}

/** Return defensive copies of all built-in variants in stable order. */
export function listPresentationVariants(): PresentationVariant[] {
  return PRESENTATION_VARIANTS.map((variant) => clonePlain(variant));
}

/** Look up one built-in variant by id and return a defensive copy. */
export function getPresentationVariant(id: string): PresentationVariant {
  const found = PRESENTATION_VARIANTS.find((variant) => variant.id === id);
  if (!found) {
    throw new PresentationVariantError(
      `Unknown presentation variant "${id}". Valid variants: ${PRESENTATION_VARIANT_IDS.join(', ')}.`,
    );
  }
  return clonePlain(found);
}

/**
 * Resolve a variant plus an optional existing project presentation into a
 * validated protocol presentation and export options, without recapturing.
 * Precedence: variant defaults < explicit overrides. Project elements and
 * brand are preserved exactly. The function never mutates its inputs and
 * returns identical output for identical input.
 */
export function resolvePresentationVariant(
  input: ResolvePresentationVariantInput,
): ResolvedPresentationVariant {
  if (!input || typeof input !== 'object') {
    throw new PresentationVariantError('A variant id or variant object is required.');
  }
  const variant =
    typeof input.variant === 'string'
      ? getPresentationVariant(input.variant)
      : validatePresentationVariant(input.variant);

  let projectPresentation: Presentation | undefined;
  if (input.presentation !== undefined) {
    const parsedProject = presentationSchema.safeParse(input.presentation);
    if (!parsedProject.success) {
      const issue = parsedProject.error.issues[0];
      throw new PresentationVariantError(
        `Invalid project presentation: ${issue?.path.join('.') ?? ''} ${issue?.message ?? 'invalid'}`.trim(),
      );
    }
    projectPresentation = parsedProject.data;
  }

  const overridesResult = variantOverridesSchema.safeParse(input.overrides ?? {});
  if (!overridesResult.success) {
    const issue = overridesResult.error.issues[0];
    throw new PresentationVariantError(
      `Invalid variant overrides: ${issue?.path.join('.') ?? ''} ${issue?.message ?? 'invalid'}`.trim(),
    );
  }
  const overrides = overridesResult.data;
  const overridesApplied: string[] = [];

  const presentation: Presentation = {
    width: overrides.width ?? variant.presentation.width,
    height: overrides.height ?? variant.presentation.height,
    fps: overrides.fps ?? variant.presentation.fps,
    theme: overrides.theme ?? variant.presentation.theme,
    motion: overrides.motion ?? variant.presentation.motion,
    stage: {
      background: overrides.stage?.background ?? variant.presentation.stage.background,
      radius: overrides.stage?.radius ?? variant.presentation.stage.radius,
    },
    cursor: overrides.cursor ?? variant.presentation.cursor,
  };
  for (const key of ['width', 'height', 'fps', 'theme', 'motion', 'cursor'] as const) {
    if (overrides[key] !== undefined) overridesApplied.push(key);
  }
  if (overrides.stage?.background !== undefined) overridesApplied.push('stage.background');
  if (overrides.stage?.radius !== undefined) overridesApplied.push('stage.radius');

  if (projectPresentation?.elements !== undefined) {
    presentation.elements = clonePlain(projectPresentation.elements);
  }
  if (projectPresentation?.brand !== undefined) {
    presentation.brand = clonePlain(projectPresentation.brand);
  }

  const parsedResolved = resolvedPresentationSchema.safeParse(presentation);
  if (!parsedResolved.success) {
    const issue = parsedResolved.error.issues[0];
    throw new PresentationVariantError(
      `Resolved presentation is invalid: ${issue?.path.join('.') ?? ''} ${issue?.message ?? 'invalid'}`.trim(),
    );
  }
  const resolvedPresentation = parsedResolved.data;

  const format = overrides.format ?? variant.exportDefaults.format;
  const quality = overrides.quality ?? variant.exportDefaults.quality;
  const pace = overrides.pace ?? variant.direction.pace;
  if (overrides.format !== undefined) overridesApplied.push('format');
  if (overrides.quality !== undefined) overridesApplied.push('quality');
  if (overrides.pace !== undefined) overridesApplied.push('pace');

  if (
    format === 'gif' &&
    (resolvedPresentation.width > 1_280 ||
      resolvedPresentation.height > 720 ||
      resolvedPresentation.fps > 20)
  ) {
    throw new PresentationVariantError(
      'GIF export supports at most 1280x720 at 20 fps; use MP4 or WebM for this stage.',
    );
  }

  return {
    schemaVersion: PRESENTATION_VARIANT_SCHEMA_VERSION,
    variantId: variant.id,
    presentation: resolvedPresentation,
    exportOptions: {
      format,
      quality,
      theme: resolvedPresentation.theme,
      fps: resolvedPresentation.fps,
      stage: { width: resolvedPresentation.width, height: resolvedPresentation.height },
      motion: resolvedPresentation.motion,
      pace,
    },
    direction: clonePlain(variant.direction),
    preserved: {
      elementCount: projectPresentation?.elements?.length ?? 0,
      hasBrand: projectPresentation?.brand !== undefined,
    },
    overridesApplied,
    controlSupport: VARIANT_CONTROL_SUPPORT,
  };
}
