import { z } from 'zod';
import { desktopActionSchema } from './agent/actions.js';
import { agentIdSchema, appIdentitySchema, timestampSchema } from './agent/primitives.js';
import { presentationSchema } from './schema.js';

/**
 * Version 2 of the Journey project document (ADR 0009). Version 1 browser
 * projects stay exactly as they are; a v2 document is a desktop recording
 * played back from captured frames, never a script of OS actions.
 */
export const DESKTOP_PROJECT_VERSION = 2;

/** A focus region in normalized frame coordinates (0..1). */
export const desktopFocusSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export type DesktopFocus = z.infer<typeof desktopFocusSchema>;

/** A redacted, bounded summary of what the journal redactor removed. */
export const redactionReportSchema = z.object({
  totalEntries: z.number().int().min(0).max(10_000),
  executedEntries: z.number().int().min(0).max(10_000),
  redactedEntries: z.number().int().min(0).max(10_000),
  redactedActionIds: z.array(agentIdSchema).max(10_000),
});

export type RedactionReport = z.infer<typeof redactionReportSchema>;

export const desktopProjectStepSchema = z.object({
  /** Step id; the projected action keeps its own journal id. */
  id: agentIdSchema,
  action: z.literal('desktop'),
  /**
   * The recorded desktop action, displayed for context; never re-executed by
   * Studio. Only desktopActionSchema is accepted, so live-only kinds fail closed.
   */
  desktop: desktopActionSchema,
  /** Start on the recording clock, in milliseconds after idle gaps were trimmed. */
  atMs: z
    .number()
    .int()
    .min(0)
    .max(60 * 60 * 1_000),
  /** Presentation hold after the action, in milliseconds. */
  holdMs: z.number().int().min(0).max(30_000).optional(),
  /** Optional logical scene; defaults to the recorded application identity. */
  scene: z.string().min(1).max(60).optional(),
  /** Grounding rectangle mapped into normalized captured-frame coordinates. */
  focus: desktopFocusSchema.optional(),
  /** Front application recorded by the agent, when known. */
  app: appIdentitySchema.optional(),
  /** Redacted summary of the action for display. */
  description: z.string().min(1).max(200).optional(),
});

export type DesktopProjectStep = z.infer<typeof desktopProjectStepSchema>;

export const desktopRecordingInfoSchema = z.object({
  frames: z.number().int().min(0).max(100_000),
  framesBytes: z.number().int().min(0).optional(),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(60 * 60 * 1_000),
  geometry: z
    .object({
      bounds: z.object({
        x: z.number().int(),
        y: z.number().int(),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      }),
      frame: z.object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      }),
      scale: z.number().positive(),
    })
    .optional(),
});

export type DesktopRecordingInfo = z.infer<typeof desktopRecordingInfoSchema>;

/**
 * A Journey project version 2: a desktop session projected onto captured
 * frames. The target is a desktop platform, the steps are recorded agent
 * actions anchored to the recording clock, and `source` carries the session
 * identity, redaction report and geometry needed to re-export without
 * touching the desktop again.
 */
export const desktopProjectSchema = z.object({
  schemaVersion: z.literal(DESKTOP_PROJECT_VERSION),
  kind: z.literal('desktop'),
  name: z.string().min(1).max(120),
  target: z.object({
    platform: z.enum(['windows', 'macos', 'linux']),
    app: appIdentitySchema.optional(),
    /** Captured frame dimensions; the compositor maps this viewport to the stage. */
    viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  }),
  presentation: presentationSchema,
  steps: z.array(desktopProjectStepSchema).min(1).max(500),
  source: z
    .object({
      sessionId: agentIdSchema,
      createdAt: timestampSchema,
      instruction: z.string().min(1).max(2000).optional(),
      model: z.object({
        provider: z.string().min(1).max(120),
        name: z.string().min(1).max(120),
      }),
      outcome: z.enum(['completed', 'stopped', 'failed']).optional(),
      recording: desktopRecordingInfoSchema,
      redaction: redactionReportSchema,
    })
    .optional(),
});

export type DesktopProject = z.infer<typeof desktopProjectSchema>;
export type JourneyProjectLike = z.infer<typeof desktopProjectSchema>;

/** Type guard for project documents that use the desktop v2 contract. */
export function isDesktopProject(project: { schemaVersion: number }): project is DesktopProject {
  return project.schemaVersion === DESKTOP_PROJECT_VERSION;
}

/** A short human-readable line for one recorded desktop step. */
export function describeDesktopStep(step: DesktopProjectStep): string {
  const action = step.desktop;
  switch (action.kind) {
    case 'pointer': {
      const gesture = action.gesture;
      switch (gesture.type) {
        case 'move':
          return `move to ${gesture.point.x},${gesture.point.y}`;
        case 'click':
          return `click ${gesture.point.x},${gesture.point.y}`;
        case 'doubleClick':
          return `double-click ${gesture.point.x},${gesture.point.y}`;
        case 'drag':
          return `drag ${gesture.from.x},${gesture.from.y} → ${gesture.to.x},${gesture.to.y}`;
        case 'scroll':
          return `scroll ${gesture.point.x},${gesture.point.y} (${gesture.deltaY})`;
        default: {
          const unreachable: never = gesture;
          return `pointer ${String(unreachable)}`;
        }
      }
    }
    case 'keys':
      return action.input.type === 'text' ? 'type text' : `press ${action.input.chord}`;
    case 'window':
      return `${action.operation} ${action.app}`;
    case 'waitFor':
      return action.condition.type === 'window'
        ? `wait for window ${action.condition.app}`
        : `wait for ${action.condition.name}`;
  }
}

/**
 * Coarse duration estimate for a v2 desktop step, used by Studio timelines.
 * The recorded `holdMs` wins; otherwise a short action-type default applies.
 */
export function estimateDesktopStepDurationMs(step: DesktopProjectStep): number {
  if (step.holdMs !== undefined) return step.holdMs;
  return step.desktop.kind === 'waitFor' ? 1_000 : 800;
}
