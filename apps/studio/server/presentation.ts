/**
 * Studio presentation lab server helpers: run presentation diagnostics and
 * presentation-variant metadata. Everything the renderer applies comes from
 * the same core modules the CLI uses; Studio adds no second configuration.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PresentationVariantError,
  analyzePresentationDiagnostics,
  listPresentationVariants,
  resolvePresentationVariant,
  type CapturedFrame,
  type PresentationVariant,
  type ResolvedPresentationVariant,
  type Timeline,
} from '@journey/core';
import {
  desktopProjectSchema,
  projectSchema,
  type JourneyProject,
  type Presentation,
} from '@journey/protocol';
import { z } from 'zod';
import type {
  PresentationDiagnosticView,
  PresentationDiagnosticsResponse,
  PresentationDiagnosticsReportView,
  PresentationVariantInfo,
  PresentationVariantsResponse,
} from '../shared/types.js';

const MAX_EVIDENCE_BYTES = 8 * 1024 * 1024;
const MAX_EVIDENCE_MS = 60 * 60 * 1_000;

/** An error with an HTTP status the route can return without a stack trace. */
export class StudioPresentationError extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'StudioPresentationError';
  }
}

function readBoundedJson(path: string): { value: unknown } | { error: string } {
  if (!existsSync(path)) return { error: 'missing' };
  try {
    if (!statSync(path).isFile()) return { error: 'missing' };
    if (statSync(path).size > MAX_EVIDENCE_BYTES) return { error: 'too large' };
    return { value: JSON.parse(readFileSync(path, 'utf8')) as unknown };
  } catch {
    return { error: 'invalid JSON' };
  }
}

/**
 * Read a run evidence file only if its real path is the plain file directly
 * inside the run directory. A symlink or junction pointing elsewhere is
 * rejected instead of followed.
 */
function readRunJson(runDir: string, name: string): { value: unknown } | { error: string } {
  let realDir: string;
  try {
    realDir = realpathSync(runDir);
  } catch {
    return { error: 'missing' };
  }
  const target = join(runDir, name);
  if (!existsSync(target)) return { error: 'missing' };
  let realTarget: string;
  try {
    realTarget = realpathSync(target);
  } catch {
    return { error: 'unreadable' };
  }
  if (realTarget !== join(realDir, name)) {
    return { error: 'outside the run directory' };
  }
  return readBoundedJson(realTarget);
}

/** The stored project's presentation, if present and valid. */
export function readStoredPresentation(runDir: string): Presentation | null {
  const read = readRunJson(runDir, 'demo.journey.json');
  if (!('value' in read)) return null;
  const raw = read.value as { schemaVersion?: unknown };
  const parsed =
    raw && raw.schemaVersion === 2
      ? desktopProjectSchema.safeParse(raw)
      : projectSchema.safeParse(raw);
  return parsed.success ? parsed.data.presentation : null;
}

function loadStoredBrowserProject(runDir: string): JourneyProject {
  const read = readRunJson(runDir, 'demo.journey.json');
  if (!('value' in read)) {
    throw new StudioPresentationError(
      read.error === 'missing'
        ? 'This run has no stored project, so presentation diagnostics are unavailable.'
        : `The stored project cannot be read (${read.error}).`,
      409,
    );
  }
  const parsed = projectSchema.safeParse(read.value);
  if (!parsed.success) {
    throw new StudioPresentationError(
      'The stored project is not a valid browser Journey project.',
      422,
    );
  }
  return parsed.data;
}

const boxSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
});

const pointerEventSchema = z
  .object({
    type: z.enum(['click', 'hover', 'type', 'select', 'focus']),
    tMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS),
    x: z.number().finite(),
    y: z.number().finite(),
    box: boxSchema.nullable(),
    label: z.string().nullable(),
    dispatchedAtMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS).optional(),
    motion: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

const scrollEventSchema = z
  .object({
    type: z.literal('scroll'),
    tMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS),
    fromY: z.number().finite(),
    toY: z.number().finite(),
    durationMs: z.number().finite().nonnegative(),
  })
  .loose();

const navigateEventSchema = z
  .object({
    type: z.literal('navigate'),
    tMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS),
    url: z.string(),
  })
  .loose();

const waitEventSchema = z
  .object({
    type: z.literal('wait'),
    tMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS),
    durationMs: z.number().finite().nonnegative(),
  })
  .loose();

const timelineEventSchema = z.union([
  pointerEventSchema,
  scrollEventSchema,
  navigateEventSchema,
  waitEventSchema,
]);

const timelineSchema = z.object({
  viewport: z.object({
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }),
  endedAtMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS),
  events: z.array(timelineEventSchema).max(100_000),
});

const framesSchema = z
  .array(
    z
      .object({
        tMs: z.number().finite().nonnegative().max(MAX_EVIDENCE_MS),
        presentedAtMs: z.number().finite().min(-60_000).max(MAX_EVIDENCE_MS).optional(),
        file: z.string().optional(),
      })
      .loose(),
  )
  .max(500_000);

/**
 * Load optional timeline and frame evidence. Run artifacts are untrusted:
 * a missing file leaves the checks unevaluated, and a malformed file is
 * reported in notes instead of being passed to the analyzer.
 */
export function readRunEvidence(runDir: string): {
  timeline?: Timeline;
  frames?: CapturedFrame[];
  notes: string[];
} {
  const notes: string[] = [];
  let timeline: Timeline | undefined;
  const timelineRead = readRunJson(runDir, 'timeline.json');
  if ('value' in timelineRead) {
    const parsed = timelineSchema.safeParse(timelineRead.value);
    if (parsed.success) {
      timeline = parsed.data as unknown as Timeline;
    } else {
      notes.push('timeline.json is malformed, so timeline checks were not evaluated.');
    }
  } else if (timelineRead.error !== 'missing') {
    notes.push(
      `timeline.json could not be read (${timelineRead.error}), so timeline checks were not evaluated.`,
    );
  }
  let frames: CapturedFrame[] | undefined;
  const framesRead = readRunJson(runDir, 'frames.json');
  if ('value' in framesRead) {
    const parsed = framesSchema.safeParse(framesRead.value);
    if (parsed.success) {
      frames = parsed.data as unknown as CapturedFrame[];
    } else {
      notes.push('frames.json is malformed, so frame checks were not evaluated.');
    }
  } else if (framesRead.error !== 'missing') {
    notes.push(
      `frames.json could not be read (${framesRead.error}), so frame checks were not evaluated.`,
    );
  }
  return {
    ...(timeline === undefined ? {} : { timeline }),
    ...(frames === undefined ? {} : { frames }),
    notes,
  };
}

function variantInfo(
  resolved: ResolvedPresentationVariant,
  variant: PresentationVariant,
): PresentationVariantInfo {
  const controlSupport: PresentationVariantInfo['controlSupport'] = {};
  const limitations: PresentationVariantInfo['limitations'] = [];
  for (const [control, info] of Object.entries(resolved.controlSupport)) {
    controlSupport[control] = { status: info.status, note: info.note };
    if (info.status !== 'supported') {
      limitations.push({ control, status: info.status, note: info.note });
    }
  }
  return {
    id: resolved.variantId,
    label: variant.label,
    description: variant.description,
    aspectRatio: variant.aspectRatio,
    exportOptions: {
      format: resolved.exportOptions.format,
      quality: resolved.exportOptions.quality,
      theme: resolved.exportOptions.theme,
      fps: resolved.exportOptions.fps,
      stage: {
        width: resolved.exportOptions.stage.width,
        height: resolved.exportOptions.stage.height,
      },
      motion: resolved.exportOptions.motion,
      pace: resolved.exportOptions.pace,
    },
    exportDefaults: {
      format: variant.exportDefaults.format,
      quality: variant.exportDefaults.quality,
    },
    direction: {
      pace: resolved.direction.pace,
      framing: resolved.direction.framing,
      transition: resolved.direction.transition,
      calloutDensity: resolved.direction.calloutDensity,
      introOutro: resolved.direction.introOutro,
    },
    controlSupport,
    limitations,
    overridesApplied: [...resolved.overridesApplied],
  };
}

/** Built-in variants resolved against an optional project presentation. */
export function listPresentationVariantInfos(
  presentation?: Presentation,
): PresentationVariantsResponse {
  const variants = listPresentationVariants().map((variant) => {
    const resolved = resolvePresentationVariant({
      variant,
      ...(presentation === undefined ? {} : { presentation }),
    });
    return variantInfo(resolved, variant);
  });
  return { variants };
}

/** Resolve a built-in variant id for export defaults; unknown ids are a 400. */
export function resolveVariantForExport(
  variant: string,
  runDir: string,
): ResolvedPresentationVariant {
  const presentation = readStoredPresentation(runDir);
  try {
    return resolvePresentationVariant({
      variant,
      ...(presentation === null ? {} : { presentation }),
    });
  } catch (error) {
    if (error instanceof PresentationVariantError) {
      throw new StudioPresentationError(error.message, 400);
    }
    throw error;
  }
}

/** Presentation diagnostics plus optional variant context for one run. */
export function buildRunDiagnostics(
  runId: string,
  runDir: string,
  variantId?: string,
): PresentationDiagnosticsResponse {
  const storedPresentation = readStoredPresentation(runDir);
  const project = loadStoredBrowserProject(runDir);
  let resolved: ResolvedPresentationVariant | null = null;
  if (variantId !== undefined) {
    const presentation = storedPresentation ?? project.presentation;
    try {
      resolved = resolvePresentationVariant({ variant: variantId, presentation });
    } catch (error) {
      if (error instanceof PresentationVariantError) {
        throw new StudioPresentationError(error.message, 400);
      }
      throw error;
    }
  }
  const evidence = readRunEvidence(runDir);
  const report = analyzePresentationDiagnostics({
    project,
    ...(evidence.timeline === undefined ? {} : { timeline: evidence.timeline }),
    ...(evidence.frames === undefined ? {} : { frames: evidence.frames }),
    ...(resolved === null ? {} : { presentation: resolved.presentation }),
  });
  const view: PresentationDiagnosticsReportView = {
    schemaVersion: report.schemaVersion,
    evaluationStatus: report.evaluationStatus,
    project: {
      name: report.project.name,
      stepCount: report.project.stepCount,
      presentation: {
        width: report.project.presentation.width,
        height: report.project.presentation.height,
        fps: report.project.presentation.fps,
        theme: report.project.presentation.theme,
        motion: report.project.presentation.motion,
      },
    },
    data: report.data,
    evaluatedChecks: report.evaluatedChecks,
    notEvaluated: report.notEvaluated,
    summary: report.summary,
    diagnostics: report.diagnostics as PresentationDiagnosticView[],
  };
  let variant: PresentationVariantInfo | null = null;
  if (resolved !== null) {
    const matches = listPresentationVariants().find((entry) => entry.id === resolved.variantId);
    if (matches) variant = variantInfo(resolved, matches);
  }
  return {
    runId,
    variantId: resolved?.variantId ?? null,
    variant,
    report: view,
    evidenceNotes: evidence.notes,
  };
}
