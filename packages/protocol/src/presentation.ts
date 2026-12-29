import type { PresentationElement } from './schema.js';

/** Default lifetime per element kind, in milliseconds. */
export const DEFAULT_ELEMENT_DURATION_MS: Record<PresentationElement['kind'], number> = {
  title: 2_500,
  end: 3_000,
  chapter: 2_000,
  caption: 2_000,
  'lower-third': 2_500,
  callout: 2_500,
  highlight: 2_000,
  step: 2_000,
};

/** An element with its composition-clock window resolved. */
export type ResolvedPresentationElement = PresentationElement & {
  startMs: number;
  endMs: number;
};

/**
 * Place elements on the composition clock. `end`-anchored elements are
 * resolved backwards from the composition length, so an end card does not
 * need to know the duration when it is authored.
 */
export function resolvePresentationElements(
  elements: PresentationElement[],
  compositionMs: number,
): ResolvedPresentationElement[] {
  return elements.map((element) => {
    const duration = element.durationMs ?? DEFAULT_ELEMENT_DURATION_MS[element.kind];
    const endAnchored = element.anchor === 'end';
    const startMs = endAnchored ? Math.max(0, compositionMs - duration) : (element.fromMs ?? 0);
    // An end-anchored element finishes with the composition even when it is
    // longer than the composition; it is never left hanging past the end.
    const endMs = endAnchored ? Math.min(compositionMs, startMs + duration) : startMs + duration;
    return { ...element, startMs, endMs };
  });
}

/** Opacity at a time, with a short fade in and out (0 when outside the window). */
export function elementOpacity(startMs: number, endMs: number, tMs: number, fadeMs = 300): number {
  if (tMs < startMs || tMs > endMs) return 0;
  const fade = Math.min(fadeMs, (endMs - startMs) / 2);
  return Math.min(1, (tMs - startMs) / Math.max(1, fade), (endMs - tMs) / Math.max(1, fade));
}

/** A reusable presentation template: elements generated for a project title. */
export interface PresentationTemplate {
  id: string;
  label: string;
  description: string;
  build: (title: string, compositionMs: number) => PresentationElement[];
}

/**
 * Start of the first of two 2 s blocks that follow a 2 s title card and end
 * before an end card of 3 s. The preferred position is a fraction of the
 * composition, clamped so short compositions keep every block clear of the
 * title and the end card.
 */
function blockPairStart(compositionMs: number, fraction: number): number {
  const preferred = Math.round(compositionMs * fraction);
  const latest = Math.max(0, compositionMs - 9_000);
  return Math.max(2_000, Math.min(preferred, latest));
}

/**
 * Templates are data, not hidden behavior: applying one adds ordinary
 * elements the user can then edit or remove. Ids are stable per template; the
 * editor de-duplicates them when a template is applied twice.
 */
export const PRESENTATION_TEMPLATES: PresentationTemplate[] = [
  {
    id: 'walkthrough',
    label: 'Walkthrough',
    description: 'A title card, a mid-way chapter marker and an end card.',
    build: (title, compositionMs) => [
      {
        id: 'tpl-walkthrough-title',
        kind: 'title',
        text: title,
        subtitle: 'A guided walkthrough',
        fromMs: 0,
        durationMs: 2_500,
      },
      {
        id: 'tpl-walkthrough-chapter',
        kind: 'chapter',
        text: 'In the application',
        fromMs: Math.round(compositionMs * 0.35),
        durationMs: 2_000,
      },
      {
        id: 'tpl-walkthrough-end',
        kind: 'end',
        text: 'Thanks for watching',
        subtitle: title,
        anchor: 'end',
        durationMs: 3_000,
      },
    ],
  },
  {
    id: 'brand-intro',
    label: 'Brand intro',
    description: 'A title card, a lower third and an end card for a branded clip.',
    build: (title, compositionMs) => [
      {
        id: 'tpl-brand-title',
        kind: 'title',
        text: title,
        fromMs: 0,
        durationMs: 2_000,
      },
      {
        id: 'tpl-brand-lower',
        kind: 'lower-third',
        text: title,
        subtitle: 'Recorded with Journey',
        fromMs: Math.round(compositionMs * 0.4),
        durationMs: 2_500,
      },
      {
        id: 'tpl-brand-end',
        kind: 'end',
        text: title,
        subtitle: 'Thanks for watching',
        anchor: 'end',
        durationMs: 2_500,
      },
    ],
  },
  {
    id: 'release-note',
    label: 'Release note',
    description: 'A title card, chapters for what is new and what changed, and an end card.',
    build: (title, compositionMs) => {
      const blocksStart = blockPairStart(compositionMs, 0.25);
      return [
        {
          id: 'tpl-release-title',
          kind: 'title',
          text: title,
          subtitle: 'Release notes',
          fromMs: 0,
          durationMs: 2_000,
        },
        {
          id: 'tpl-release-whats-new',
          kind: 'chapter',
          text: "What's new",
          fromMs: blocksStart,
          durationMs: 2_000,
        },
        {
          id: 'tpl-release-fixes',
          kind: 'chapter',
          text: 'Fixes and improvements',
          fromMs: blocksStart + 2_000,
          durationMs: 2_000,
        },
        {
          id: 'tpl-release-end',
          kind: 'end',
          text: 'Try it now',
          subtitle: title,
          anchor: 'end',
          durationMs: 3_000,
        },
      ];
    },
  },
  {
    id: 'feature-tour',
    label: 'Feature tour',
    description: 'A title card, two numbered stops and an end card for a guided feature tour.',
    build: (title, compositionMs) => {
      const blocksStart = blockPairStart(compositionMs, 0.3);
      return [
        {
          id: 'tpl-tour-title',
          kind: 'title',
          text: title,
          subtitle: 'Feature tour',
          fromMs: 0,
          durationMs: 2_000,
        },
        {
          id: 'tpl-tour-step-1',
          kind: 'step',
          index: 1,
          text: 'The feature in action',
          fromMs: blocksStart,
          durationMs: 2_000,
        },
        {
          id: 'tpl-tour-step-2',
          kind: 'step',
          index: 2,
          text: 'Why it matters',
          fromMs: blocksStart + 2_000,
          durationMs: 2_000,
        },
        {
          id: 'tpl-tour-end',
          kind: 'end',
          text: 'See it for yourself',
          subtitle: title,
          anchor: 'end',
          durationMs: 3_000,
        },
      ];
    },
  },
  {
    id: 'onboarding',
    label: 'Onboarding',
    description: 'A welcome title, a check-in caption, a tip and a next-steps end card.',
    build: (title, compositionMs) => {
      const blocksStart = blockPairStart(compositionMs, 0.4);
      return [
        {
          id: 'tpl-onboarding-title',
          kind: 'title',
          text: title,
          subtitle: 'Getting started',
          fromMs: 0,
          durationMs: 2_000,
        },
        {
          id: 'tpl-onboarding-caption-1',
          kind: 'caption',
          text: 'Follow along with each step.',
          fromMs: blocksStart,
          durationMs: 2_000,
        },
        {
          id: 'tpl-onboarding-tip',
          kind: 'lower-third',
          text: 'Tip',
          subtitle: 'Pause or replay any section.',
          fromMs: blocksStart + 2_000,
          durationMs: 2_000,
        },
        {
          id: 'tpl-onboarding-end',
          kind: 'end',
          text: "You're ready to start",
          subtitle: title,
          anchor: 'end',
          durationMs: 3_000,
        },
      ];
    },
  },
];
