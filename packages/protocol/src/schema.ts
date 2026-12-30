import { z } from 'zod';
import { logoImageDataUrlSchema } from './brand-image.js';

/** Version of the Journey project and action protocol. */
export const SCHEMA_VERSION = 1;

/**
 * Supported action names. Keep this list in sync with `stepSchema`.
 *
 * The action protocol is deliberately closed: no arbitrary JavaScript,
 * shell commands, file uploads or OS automation can be expressed.
 */
export const ACTION_NAMES = [
  'navigate',
  'click',
  'hover',
  'scroll',
  'type',
  'select',
  'wait',
  'focus',
  'assert',
] as const;

export type ActionName = (typeof ACTION_NAMES)[number];

const idSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'IDs may only contain letters, digits, "-" and "_"');

/**
 * An http(s) URL. Hostnames are intentionally permissive: Journey is
 * local-first, so localhost, private IPs and IPv6 literals are valid targets.
 * Origin authorization is enforced by the Actor's safety policy instead.
 */
const httpUrlSchema = z.url({
  protocol: /^https?$/,
  hostname: /^[a-zA-Z0-9.:[\]_-]{1,253}$/,
});

/**
 * Concrete ARIA roles. Abstract roles (`widget`, `input`, ...) cannot be
 * matched by a browser locator, so they are deliberately absent. Early
 * validation turns an unknown role into a clear protocol error instead of a
 * delayed Playwright failure while a recording is running.
 */
export const ARIA_ROLES = [
  'alert',
  'alertdialog',
  'application',
  'article',
  'banner',
  'blockquote',
  'button',
  'caption',
  'cell',
  'checkbox',
  'code',
  'columnheader',
  'combobox',
  'comment',
  'complementary',
  'contentinfo',
  'definition',
  'deletion',
  'dialog',
  'directory',
  'document',
  'emphasis',
  'feed',
  'figure',
  'form',
  'generic',
  'grid',
  'gridcell',
  'group',
  'heading',
  'img',
  'insertion',
  'link',
  'list',
  'listbox',
  'listitem',
  'log',
  'main',
  'marquee',
  'math',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'meter',
  'navigation',
  'none',
  'note',
  'option',
  'paragraph',
  'presentation',
  'progressbar',
  'radio',
  'radiogroup',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'scrollbar',
  'search',
  'searchbox',
  'separator',
  'slider',
  'spinbutton',
  'status',
  'strong',
  'subscript',
  'suggestion',
  'superscript',
  'switch',
  'tab',
  'table',
  'tablist',
  'tabpanel',
  'term',
  'textbox',
  'time',
  'timer',
  'toolbar',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
] as const;

export type AriaRole = (typeof ARIA_ROLES)[number];

/** A standard ARIA role, validated early instead of at locator time. */
const ariaRoleSchema = z
  .string()
  .min(1)
  .superRefine((role, context) => {
    if (!(ARIA_ROLES as readonly string[]).includes(role)) {
      context.addIssue({
        code: 'custom',
        message: `Unknown ARIA role "${role}". Use a standard role such as "button", "link" or "textbox".`,
      });
    }
  });

/**
 * How an element is located. Prefer accessible semantics and stable test IDs
 * over CSS selectors or coordinates.
 */
export const targetSchema = z.discriminatedUnion('strategy', [
  z.object({ strategy: z.literal('role'), role: ariaRoleSchema, name: z.string().min(1) }),
  z.object({ strategy: z.literal('label'), name: z.string().min(1) }),
  z.object({ strategy: z.literal('heading'), name: z.string().min(1) }),
  z.object({ strategy: z.literal('testId'), value: z.string().min(1) }),
  z.object({ strategy: z.literal('text'), text: z.string().min(1) }),
  z.object({ strategy: z.literal('css'), selector: z.string().min(1) }),
]);

export type ElementTarget = z.infer<typeof targetSchema>;

/**
 * Per-step cinematic overrides. `zoom` caps the camera framing for the step
 * (1 = overview; the engine never crops the target to honour it) and
 * `durationMs` overrides the hold on the step's result.
 *
 * `keyframes` is an optional, additive refinement (ADR 0004): each entry sets
 * the camera zoom and/or the cursor position at a time relative to the step's
 * interaction. A step without keyframes behaves exactly as before, so old
 * projects remain valid and no schema-version migration is needed.
 */
export const EASING_NAMES = ['linear', 'cubic', 'minimum-jerk'] as const;

export type EasingName = (typeof EASING_NAMES)[number];

/** At most this many keyframes per step: a bounded refinement, not a timeline. */
export const MAX_KEYFRAMES_PER_STEP = 20;

export const motionKeyframeSchema = z
  .object({
    /** Milliseconds from the step's interaction. Times are non-decreasing. */
    atMs: z.number().int().min(0).max(30_000),
    zoom: z.number().min(1).max(1.5).optional(),
    /** Cursor position in application viewport CSS pixels; both or neither. */
    cursorX: z.number().min(0).max(7_680).optional(),
    cursorY: z.number().min(0).max(4_320).optional(),
    /** How the value is approached from the previous keyframe. */
    easing: z.enum(EASING_NAMES).optional(),
  })
  .superRefine((keyframe, context) => {
    const hasZoom = keyframe.zoom !== undefined;
    const hasCursor = keyframe.cursorX !== undefined || keyframe.cursorY !== undefined;
    if (!hasZoom && !hasCursor) {
      context.addIssue({
        code: 'custom',
        message: 'A keyframe must set zoom, a cursor position, or both.',
      });
    }
    if ((keyframe.cursorX === undefined) !== (keyframe.cursorY === undefined)) {
      context.addIssue({
        code: 'custom',
        message: 'A cursor keyframe needs both cursorX and cursorY.',
      });
    }
  });

export type MotionKeyframe = z.infer<typeof motionKeyframeSchema>;

const keyframesSchema = z
  .array(motionKeyframeSchema)
  .max(MAX_KEYFRAMES_PER_STEP)
  .refine(
    (frames) =>
      frames.every((frame, index) => index === 0 || frame.atMs >= frames[index - 1]!.atMs),
    { message: 'Keyframe times must be non-decreasing.' },
  );

export const MAX_MOTION_DURATION_MS = 5_000;

export const motionSchema = z.object({
  zoom: z.number().min(1).max(1.5).optional(),
  durationMs: z.number().int().min(0).max(MAX_MOTION_DURATION_MS).optional(),
  keyframes: keyframesSchema.optional(),
});

export type StepMotion = z.infer<typeof motionSchema>;

const stepBase = {
  id: idSchema,
  motion: motionSchema.optional(),
  /**
   * Optional logical section (for example "Introduction" or "Checkout").
   * Scenes are a grouping of ordinary steps, not a new action language;
   * files without them stay valid.
   */
  scene: z.string().min(1).max(60).optional(),
};

export const stepSchema = z.discriminatedUnion('action', [
  z.object({
    ...stepBase,
    action: z.literal('navigate'),
    url: httpUrlSchema,
  }),
  z.object({
    ...stepBase,
    action: z.literal('click'),
    target: targetSchema,
  }),
  z.object({
    ...stepBase,
    action: z.literal('hover'),
    target: targetSchema,
  }),
  z.object({
    ...stepBase,
    action: z.literal('scroll'),
    target: targetSchema,
    offsetY: z.number().int().min(-10_000).max(10_000).optional(),
  }),
  z.object({
    ...stepBase,
    action: z.literal('type'),
    target: targetSchema,
    text: z.string().max(500),
  }),
  z.object({
    ...stepBase,
    action: z.literal('select'),
    target: targetSchema,
    value: z.string().min(1).max(200),
  }),
  z.object({
    ...stepBase,
    action: z.literal('wait'),
    durationMs: z.number().int().min(0).max(30_000),
  }),
  z.object({
    ...stepBase,
    action: z.literal('focus'),
    target: targetSchema,
  }),
  z.object({
    ...stepBase,
    action: z.literal('assert'),
    target: targetSchema,
    state: z.enum(['visible', 'hidden']).optional(),
    text: z.string().min(1).max(500).optional(),
  }),
]);

export type JourneyStep = z.infer<typeof stepSchema>;

/**
 * A region of the application viewport, in CSS pixels (the same space as a
 * captured target box), for highlights and callouts.
 */
const regionSchema = z.object({
  x: z.number().min(0).max(20_000),
  y: z.number().min(0).max(20_000),
  width: z.number().min(1).max(20_000),
  height: z.number().min(1).max(20_000),
});

const elementBase = {
  id: idSchema,
  /** Start on the composition clock. Ignored when `anchor` is `end`. */
  fromMs: z.number().int().min(0).max(3_600_000).optional(),
  /** How long it stays; the kind has a documented default. */
  durationMs: z.number().int().min(100).max(120_000).optional(),
  /** `end` places the element so it finishes with the composition. */
  anchor: z.enum(['start', 'end']).optional(),
  /** Draw order: higher is drawn later, on top. */
  layer: z.number().int().min(0).max(20).optional(),
  /** Normalized anchor within the stage (0..1). Kind-specific defaults. */
  x: z.number().min(0).max(1).optional(),
  y: z.number().min(0).max(1).optional(),
};

/**
 * A structured presentation element drawn over the demonstration. Elements
 * are data, not baked pixels: they stay editable in the project, are resolved
 * against the composition clock and are rendered by the compositor. All of
 * them are optional and additive, so a project without elements renders
 * exactly as before.
 */
export const presentationElementSchema = z.discriminatedUnion('kind', [
  z.object({
    ...elementBase,
    kind: z.literal('title'),
    text: z.string().min(1).max(120),
    subtitle: z.string().max(200).optional(),
  }),
  z.object({
    ...elementBase,
    kind: z.literal('end'),
    text: z.string().min(1).max(120),
    subtitle: z.string().max(200).optional(),
  }),
  z.object({ ...elementBase, kind: z.literal('chapter'), text: z.string().min(1).max(80) }),
  z.object({ ...elementBase, kind: z.literal('caption'), text: z.string().min(1).max(200) }),
  z.object({
    ...elementBase,
    kind: z.literal('lower-third'),
    text: z.string().min(1).max(80),
    subtitle: z.string().max(120).optional(),
  }),
  z.object({
    ...elementBase,
    kind: z.literal('callout'),
    text: z.string().min(1).max(160),
    /** What the callout points at; the bubble follows `x`/`y`.
     *  A region is required: an unanchored callout is just a caption. */
    region: regionSchema,
  }),
  z.object({
    ...elementBase,
    kind: z.literal('highlight'),
    text: z.string().max(120).optional(),
    region: regionSchema,
  }),
  z.object({
    ...elementBase,
    kind: z.literal('step'),
    index: z.number().int().min(1).max(99),
    text: z.string().max(160).optional(),
  }),
]);

export type PresentationElement = z.infer<typeof presentationElementSchema>;
export type PresentationElementKind = PresentationElement['kind'];

export const BRAND_LOGO_POSITIONS = [
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
] as const;

/**
 * Persistent brand mark. A logo needs text, an embedded image, or both.
 * `image` is a validated base64 data URL (PNG, JPEG or WebP); see
 * `brand-image.ts` for the asset limits.
 */
export const brandLogoSchema = z
  .object({
    text: z
      .string()
      .min(1)
      .max(40)
      .refine((value) => value.trim().length > 0, 'Logo text cannot be blank.')
      .optional(),
    image: logoImageDataUrlSchema.optional(),
    position: z.enum(BRAND_LOGO_POSITIONS).optional(),
  })
  .superRefine((logo, context) => {
    if (logo.text === undefined && logo.image === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'A brand logo needs text, an image, or both.',
        path: [],
      });
    }
  });

export type BrandLogo = z.infer<typeof brandLogoSchema>;

/** Brand configuration shared by every element and the persistent mark. */
export const brandSchema = z.object({
  /** Product or team name; also the default logo text when no image or logo text is set. */
  name: z.string().min(1).max(60).optional(),
  /** Six-digit hex accent used by elements and the logo. */
  accent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex colour such as "#38bdf8"')
    .optional(),
  font: z.enum(['system', 'serif', 'mono']).optional(),
  logo: brandLogoSchema.optional(),
});

export type Brand = z.infer<typeof brandSchema>;

/**
 * Browser capture viewport for a native recording. The application is laid
 * out at these CSS pixels and captured at this size; the output stage may then
 * match the viewport aspect instead of letterboxing a landscape page inside a
 * portrait or square stage. Omitted means the legacy 1920x1080 viewport.
 */
export const captureViewportSchema = z
  .object({
    width: z.number().int().min(320).max(3_840),
    height: z.number().int().min(240).max(3_840),
  })
  .superRefine((viewport, context) => {
    if (viewport.width % 2 !== 0 || viewport.height % 2 !== 0) {
      context.addIssue({
        code: 'custom',
        message: 'Capture viewport width and height must be even.',
        path: [],
      });
    }
  });

export type CaptureViewport = z.infer<typeof captureViewportSchema>;

/**
 * Visual transition at recorded scene boundaries. `cut` is the default and
 * draws no transition; the shorter path is simply omitting this object.
 * `durationMs` is the blend length and defaults to 500 ms when omitted.
 */
export const sceneTransitionSchema = z.object({
  kind: z.enum(['cut', 'fade', 'wipe', 'dip']),
  durationMs: z.number().int().min(100).max(2_000).optional(),
});

export type SceneTransition = z.infer<typeof sceneTransitionSchema>;

/**
 * Subject-aware direction overrides. Both fields are optional so an absent or
 * partial object keeps the documented defaults: adaptive framing and natural
 * (Fitts-aware) cursor pacing.
 */
export const presentationPacingSchema = z.object({
  /** `subject` frames interaction targets tighter; `wide` keeps more context. */
  camera: z.enum(['adaptive', 'subject', 'wide']).optional(),
  /** Cursor travel and settle profile layered on the demonstration pace. */
  cursor: z.enum(['snappy', 'natural', 'deliberate']).optional(),
});

export type PresentationPacing = z.infer<typeof presentationPacingSchema>;

export const presentationSchema = z.object({
  /**
   * Output stage size, in pixels. The application viewport is independent of
   * it; the composition scales into the stage. The renderer requires even
   * dimensions and supports up to 3840x2160.
   */
  width: z.number().int().min(320).max(7_680),
  height: z.number().int().min(240).max(4_320),
  fps: z.number().int().min(1).max(120),
  /** Optional native browser viewport; absent keeps the legacy 1920x1080 capture. */
  captureViewport: captureViewportSchema.optional(),
  theme: z.enum(['light', 'dark']),
  /** `smooth` animates camera and cursor; `none` keeps the overview and snaps the cursor. */
  motion: z.enum(['smooth', 'none']),
  /**
   * Appearance of the stage behind the application window. Every field is
   * optional: an absent field is exactly the v0.2.0 look.
   */
  stage: z
    .object({
      /** `theme` follows the presentation theme; the others are fixed. */
      background: z.enum(['theme', 'dark', 'light', 'grid']).optional(),
      /** Window corner radius in design pixels (0 is a square window). */
      radius: z.number().int().min(0).max(48).optional(),
    })
    .optional(),
  /** Cursor shape; `arrow` is the existing one. */
  cursor: z.enum(['arrow', 'dot']).optional(),
  /** Optional visual transition at recorded scene boundaries. */
  sceneTransition: sceneTransitionSchema.optional(),
  /** Optional subject-aware camera framing and cursor pacing. */
  pacing: presentationPacingSchema.optional(),
  /** Structured overlays: title and end cards, chapters, captions, callouts... */
  elements: z
    .array(presentationElementSchema)
    .max(40)
    .superRefine((elements, context) => {
      // Ids are the editing and layering identity; a duplicate silently makes
      // one element uneditable in Studio.
      const seen = new Set<string>();
      elements.forEach((element, index) => {
        if (seen.has(element.id)) {
          context.addIssue({
            code: 'custom',
            message: `Duplicate presentation element id "${element.id}".`,
            path: [index, 'id'],
          });
        }
        seen.add(element.id);
      });
    })
    .optional(),
  /** Brand configuration for elements and the persistent mark. */
  brand: brandSchema.optional(),
});

export type Presentation = z.infer<typeof presentationSchema>;

/** Default browser capture viewport for recordings without a native viewport. */
export const DEFAULT_CAPTURE_VIEWPORT = { width: 1_920, height: 1_080 } as const;

/**
 * Native output presets. Each preset pairs the encoded stage with a matching
 * browser viewport, so portrait and square demonstrations are laid out and
 * captured for that shape instead of scaling a 16:9 recording into it.
 */
export const PRESENTATION_PRESETS = {
  landscape: {
    width: 1_920,
    height: 1_080,
    captureViewport: { width: 1_920, height: 1_080 },
  },
  portrait: {
    width: 1_080,
    height: 1_920,
    captureViewport: { width: 1_080, height: 1_920 },
  },
  square: {
    width: 1_080,
    height: 1_080,
    captureViewport: { width: 1_080, height: 1_080 },
  },
} as const satisfies Record<
  string,
  { width: number; height: number; captureViewport: { width: number; height: number } }
>;

export type PresentationPreset = keyof typeof PRESENTATION_PRESETS;

/** The browser viewport for a presentation; legacy projects keep 1920x1080. */
export function captureViewportForPresentation(
  presentation: Pick<Presentation, 'captureViewport'> | undefined,
): { width: number; height: number } {
  return presentation?.captureViewport
    ? { width: presentation.captureViewport.width, height: presentation.captureViewport.height }
    : { width: DEFAULT_CAPTURE_VIEWPORT.width, height: DEFAULT_CAPTURE_VIEWPORT.height };
}

/** Presentation used when a demonstration is generated without explicit settings. */
export const DEFAULT_PRESENTATION: Presentation = {
  width: 1_920,
  height: 1_080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

export const projectSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  name: z.string().min(1).max(120),
  target: z.object({
    url: httpUrlSchema,
  }),
  presentation: presentationSchema,
  steps: z.array(stepSchema).min(1).max(500),
});

export type JourneyProject = z.infer<typeof projectSchema>;

/** Parse untrusted input into a validated Journey project. */
export function parseProject(input: unknown): JourneyProject {
  return projectSchema.parse(input);
}

/** Non-throwing variant for UI and CLI validation flows. */
export function safeParseProject(input: unknown): z.ZodSafeParseResult<JourneyProject> {
  return projectSchema.safeParse(input);
}
