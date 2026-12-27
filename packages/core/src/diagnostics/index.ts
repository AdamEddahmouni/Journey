/**
 * Presentation diagnostics (lane C3).
 *
 * A pure, deterministic analyzer over a validated project, an optional loaded
 * timeline, an optional frame manifest and an optional source viewport.
 *
 * The report keeps two classes strictly separate:
 * - `deterministic-defect`: geometry or schedule facts measured from supplied
 *   data (for example a cursor point outside the viewport, a callout region
 *   outside the captured viewport, or an element that starts after the run
 *   ended).
 * - `heuristic-recommendation`: modeled guidance (reading time, text width,
 *   camera speed and inactivity thresholds). Every such diagnostic names its
 *   model in `evidence`.
 *
 * The analyzer never invents a measurement. When data is absent, the related
 * checks are listed in `notEvaluated` and the report status is `partial`.
 */

import {
  DEFAULT_ELEMENT_DURATION_MS,
  presentationSchema,
  projectSchema,
  type JourneyProject,
  type Presentation,
  type PresentationElement,
} from '@journey/protocol';
import { stageLayout } from '../capture/layout.js';
import {
  cameraAt,
  cursorAt,
  motionProfileForMode,
  planCamera,
  planCursor,
} from '../motion/index.js';
import type {
  Box,
  PointerActionEvent,
  Timeline,
  TimelineEvent,
  ViewportSize,
} from '../timeline.js';

interface Point {
  x: number;
  y: number;
}

export const PRESENTATION_DIAGNOSTICS_VERSION = 1;

/** Reading-time model: 600 ms base plus 280 ms per word (about 214 wpm). */
export const READING_BASE_MS = 600;
export const READING_MS_PER_WORD = 280;
/** Effective rendered type below this size is flagged by the model. */
export const MIN_READABLE_FONT_PX = 11;
/** Consecutive timeline events separated by more than this are reported. */
export const LONG_INACTIVITY_MS = 5_000;
/** Last interaction result shown for less than this is reported. */
export const RESULT_HOLD_MS = 1_200;
/** Camera pan speed and zoom speed guidance thresholds. */
export const RAPID_PAN_PX_PER_SECOND = 1_400;
export const RAPID_ZOOM_PER_SECOND = 2.5;
/** A camera change within this window is checked for abruptness. */
export const ABRUPT_WINDOW_MS = 250;
export const ABRUPT_ZOOM_DELTA = 0.25;
/** Frame gaps longer than this with an interaction inside are reported. */
export const FRAME_GAP_MS = 4_000;
/** Repeated navigation to the same normalized URL within this window. */
export const REPEATED_NAVIGATION_WINDOW_MS = 10_000;

export type DiagnosticSeverity = 'error' | 'warning' | 'info';
export type DiagnosticClass = 'deterministic-defect' | 'heuristic-recommendation';

export type DiagnosticKind =
  | 'cursor-outside-frame'
  | 'cursor-obscured'
  | 'focus-region-out-of-bounds'
  | 'portrait-content-clipping'
  | 'element-outside-composition'
  | 'element-clipped-at-end'
  | 'missing-frame-evidence'
  | 'unreadable-text'
  | 'callout-overlaps-content'
  | 'rapid-camera-movement'
  | 'abrupt-framing-change'
  | 'long-inactivity'
  | 'repeated-navigation'
  | 'insufficient-result-hold'
  | 'capture-frame-gap';

export type DiagnosticEvidenceValue =
  | string
  | number
  | boolean
  | null
  | DiagnosticEvidenceValue[]
  | { [key: string]: DiagnosticEvidenceValue };

export type DiagnosticEvidence = { [key: string]: DiagnosticEvidenceValue };

export interface PresentationDiagnostic {
  /** Stable within the sorted report. */
  id: string;
  kind: DiagnosticKind;
  classification: DiagnosticClass;
  severity: DiagnosticSeverity;
  /** Run-clock milliseconds when known, else null. */
  timestampMs: number | null;
  endTimestampMs?: number;
  stepId: string | null;
  scene: string | null;
  elementId?: string;
  message: string;
  evidence: DiagnosticEvidence;
  correctiveAction: string;
}

export interface NotEvaluatedCheck {
  check: string;
  reason: string;
}

/** Lightweight normalized frame entry; matches CapturedFrame fields. */
export interface DiagnosticsFrame {
  tMs: number;
  presentedAtMs?: number | undefined;
  file?: string | undefined;
}

export interface PresentationDiagnosticsInput {
  project: JourneyProject;
  /** Loaded run timeline. Omit to keep timeline-dependent checks unevaluated. */
  timeline?: Timeline | undefined;
  /** Loaded frame manifest. Omit to keep capture-gap checks unevaluated. */
  frames?: readonly DiagnosticsFrame[] | undefined;
  /** Presentation override; defaults to the project presentation. */
  presentation?: Presentation | undefined;
  /** Captured application viewport; defaults to the timeline viewport. */
  sourceDimensions?: ViewportSize | undefined;
}

export interface PresentationDiagnosticsReport {
  schemaVersion: typeof PRESENTATION_DIAGNOSTICS_VERSION;
  evaluator: 'journey-presentation-diagnostics';
  deterministic: true;
  evaluationStatus: 'complete' | 'partial';
  project: {
    name: string;
    stepCount: number;
    presentation: Presentation;
  };
  data: {
    timeline: boolean;
    frames: boolean;
    sourceDimensions: boolean;
    sourceViewport: ViewportSize | null;
    sourceViewportOrigin: 'explicit' | 'timeline-viewport' | null;
  };
  evaluatedChecks: string[];
  notEvaluated: NotEvaluatedCheck[];
  summary: {
    total: number;
    errors: number;
    warnings: number;
    infos: number;
    deterministicDefects: number;
    heuristicRecommendations: number;
  };
  diagnostics: PresentationDiagnostic[];
}

interface StepReference {
  stepId: string | null;
  scene: string | null;
}

interface MappedEvent {
  tMs: number;
  stepId: string;
  scene: string | null;
}

interface AnalyzedElement {
  element: PresentationElement;
  startMs: number | null;
  endMs: number | null;
  durationMs: number;
}

const ELEMENT_FONT_PX: Record<PresentationElement['kind'], number | null> = {
  title: 46,
  end: 46,
  chapter: 15,
  caption: 18,
  'lower-third': 20,
  callout: 15,
  highlight: null,
  step: 15,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? Math.round(value) : null;
}

function isPointerEvent(event: TimelineEvent): event is PointerActionEvent {
  return (
    event.type === 'click' ||
    event.type === 'hover' ||
    event.type === 'type' ||
    event.type === 'select' ||
    event.type === 'focus'
  );
}

function isInteractionEvent(event: TimelineEvent): boolean {
  return isPointerEvent(event) || event.type === 'scroll';
}

function isStepPointerStep(
  step: JourneyProject['steps'][number],
): step is Extract<
  JourneyProject['steps'][number],
  { action: 'click' | 'hover' | 'type' | 'select' | 'focus' }
> {
  return (
    step.action === 'click' ||
    step.action === 'hover' ||
    step.action === 'type' ||
    step.action === 'select' ||
    step.action === 'focus'
  );
}

/**
 * Align recorded timeline events with project steps in order. Assertions and
 * other non-recording steps emit no event. An implicit navigation after a
 * click/select belongs to that step unless the next project step is an
 * explicit navigate. Unmatched events keep a null reference instead of a
 * guessed one.
 */
function mapEventsToSteps(
  steps: JourneyProject['steps'],
  events: readonly TimelineEvent[],
): StepReference[] {
  const result: StepReference[] = events.map(() => ({ stepId: null, scene: null }));
  let eventIndex = 0;
  for (let stepIndex = 0; stepIndex < steps.length && eventIndex < events.length; stepIndex += 1) {
    const step = steps[stepIndex]!;
    const reference: StepReference = { stepId: step.id, scene: step.scene ?? null };
    if (step.action === 'navigate') {
      if (events[eventIndex]?.type === 'navigate') {
        result[eventIndex] = reference;
        eventIndex += 1;
      }
      continue;
    }
    if (isStepPointerStep(step)) {
      if (events[eventIndex]?.type === step.action) {
        result[eventIndex] = reference;
        eventIndex += 1;
        const nextStep = steps[stepIndex + 1];
        if (
          (step.action === 'click' || step.action === 'select') &&
          events[eventIndex]?.type === 'navigate' &&
          nextStep?.action !== 'navigate'
        ) {
          result[eventIndex] = reference;
          eventIndex += 1;
        }
      }
      continue;
    }
    if (step.action === 'scroll') {
      if (events[eventIndex]?.type === 'scroll') {
        result[eventIndex] = reference;
        eventIndex += 1;
      }
      continue;
    }
    if (step.action === 'wait') {
      if (events[eventIndex]?.type === 'wait') {
        result[eventIndex] = reference;
        eventIndex += 1;
      }
    }
  }
  return result;
}

function normalizeNavigationUrl(url: string): string {
  const withoutHash = url.split('#')[0] ?? url;
  return withoutHash.replace(/\/+$/, '');
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function elementText(element: PresentationElement): string {
  if ('text' in element && typeof element.text === 'string' && element.text.length > 0) {
    return element.text;
  }
  return '';
}

function elementSubtitle(element: PresentationElement): string {
  if ('subtitle' in element && typeof element.subtitle === 'string') return element.subtitle;
  return '';
}

function elementDurationMs(element: PresentationElement): number {
  return element.durationMs ?? DEFAULT_ELEMENT_DURATION_MS[element.kind];
}

/** Resolve windows without inventing a composition length for end anchors. */
function analyzeElements(
  elements: readonly PresentationElement[],
  compositionMs: number | null,
): AnalyzedElement[] {
  return elements.map((element) => {
    const durationMs = elementDurationMs(element);
    if (element.anchor === 'end') {
      if (compositionMs === null) {
        return { element, startMs: null, endMs: null, durationMs };
      }
      const startMs = Math.max(0, compositionMs - durationMs);
      return {
        element,
        startMs,
        endMs: Math.min(compositionMs, startMs + durationMs),
        durationMs,
      };
    }
    const startMs = element.fromMs ?? 0;
    return { element, startMs, endMs: startMs + durationMs, durationMs };
  });
}

function rectIntersectionArea(
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number },
): number {
  const overlapWidth = Math.max(
    0,
    Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x),
  );
  const overlapHeight = Math.max(
    0,
    Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y),
  );
  return overlapWidth * overlapHeight;
}

/** Approximate the callout bubble the compositor draws for an element. */
function calloutBubble(
  element: Extract<PresentationElement, { kind: 'callout' }>,
  stage: ViewportSize,
  designScale: number,
): Box {
  const text = elementText(element);
  // The compositor truncates to 40% of stage width and draws 15 px text plus
  // 13 px padding on each side. Glyph width here is modeled as 0.56 em.
  const modelWidth = Array.from(text).length * 15 * designScale * 0.56 + 26 * designScale;
  const width = Math.min(Math.max(1, modelWidth), stage.width * 0.4 + 26 * designScale);
  const height = 30 * designScale;
  const inset = Math.max(4 * designScale, 4);
  const maxX = Math.max(inset, stage.width - width - inset);
  const maxY = Math.max(inset, stage.height - height - inset);
  return {
    x: clamp(stage.width * (element.x ?? 0.5), inset, maxX),
    y: clamp(stage.height * (element.y ?? 0.3), inset, maxY),
    width,
    height,
  };
}

interface StageMapping {
  page: Box;
  designScale: number;
  screenScale: number;
  cx: number;
  cy: number;
  toStage(x: number, y: number): Point;
}

function stageMapping(
  stage: ViewportSize,
  source: ViewportSize,
  zoom: number,
  centerX: number,
  centerY: number,
): StageMapping {
  const layout = stageLayout(stage, source);
  const halfWidth = source.width / (2 * zoom);
  const halfHeight = source.height / (2 * zoom);
  const cx = clamp(centerX, halfWidth, source.width - halfWidth);
  const cy = clamp(centerY, halfHeight, source.height - halfHeight);
  const screenScale = (layout.page.width / source.width) * zoom;
  return {
    page: layout.page,
    designScale: layout.scale,
    screenScale,
    cx,
    cy,
    toStage(x: number, y: number): Point {
      return {
        x: layout.page.x + layout.page.width / 2 + (x - cx) * screenScale,
        y: layout.page.y + layout.page.height / 2 + (y - cy) * screenScale,
      };
    },
  };
}

/**
 * Analyze presentation geometry, schedule, motion and capture evidence.
 * Deterministic: same input gives the same report byte for byte.
 */
export function analyzePresentationDiagnostics(
  input: PresentationDiagnosticsInput,
): PresentationDiagnosticsReport {
  const project = projectSchema.parse(input.project);
  const presentation = presentationSchema.parse(input.presentation ?? project.presentation);
  const timeline = input.timeline;
  const frames = input.frames;
  const timelineViewport = timeline?.viewport;
  const source = input.sourceDimensions ?? timelineViewport ?? null;
  if (
    source !== null &&
    (!Number.isFinite(source.width) ||
      !Number.isFinite(source.height) ||
      source.width <= 0 ||
      source.height <= 0)
  ) {
    throw new Error('sourceDimensions must have positive finite width and height.');
  }
  const sourceOrigin: 'explicit' | 'timeline-viewport' | null = input.sourceDimensions
    ? 'explicit'
    : timelineViewport
      ? 'timeline-viewport'
      : null;
  const stage: ViewportSize = { width: presentation.width, height: presentation.height };
  const designScale = Math.min(stage.width / 1_920, stage.height / 1_080);
  const isPortrait = stage.height > stage.width;
  const elements = presentation.elements ?? [];
  const events = timeline?.events ?? [];
  const mapped = timeline ? mapEventsToSteps(project.steps, events) : [];
  const mappedEvents: MappedEvent[] = [];
  for (let index = 0; index < events.length; index += 1) {
    const reference = mapped[index];
    const event = events[index];
    if (reference?.stepId && event) {
      mappedEvents.push({ tMs: event.tMs, stepId: reference.stepId, scene: reference.scene });
    }
  }
  mappedEvents.sort((left, right) => left.tMs - right.tMs);

  const refAt = (tMs: number): StepReference => {
    let found: StepReference = { stepId: null, scene: null };
    for (const entry of mappedEvents) {
      if (entry.tMs > tMs) break;
      found = { stepId: entry.stepId, scene: entry.scene };
    }
    return found;
  };
  const firstEventByStep = new Map<string, number>();
  for (const entry of mappedEvents) {
    if (!firstEventByStep.has(entry.stepId)) firstEventByStep.set(entry.stepId, entry.tMs);
  }

  const diagnostics: PresentationDiagnostic[] = [];
  const notEvaluated: NotEvaluatedCheck[] = [];
  const evaluatedChecks: string[] = [];
  const addNotEvaluated = (check: string, reason: string): void => {
    if (!notEvaluated.some((entry) => entry.check === check)) {
      notEvaluated.push({ check, reason });
    }
  };
  const push = (diagnostic: Omit<PresentationDiagnostic, 'id'>): void => {
    diagnostics.push({ id: '', ...diagnostic });
  };
  const basis = timeline ? 'timeline' : 'project-only';

  // --- Timeline event geometry and cursor path --------------------------------
  const profile = motionProfileForMode('normal', presentation.motion);
  let cameraKeyframes = null as ReturnType<typeof planCamera> | null;
  let cursorPlan = null as ReturnType<typeof planCursor> | null;
  if (timeline) {
    evaluatedChecks.push('timeline-events', 'cursor-path', 'camera-motion');
    if (!source) {
      addNotEvaluated('source-viewport', 'No source viewport was supplied.');
    } else {
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index]!;
        if (!isPointerEvent(event)) continue;
        const reference = mapped[index] ?? { stepId: null, scene: null };
        const outside =
          !Number.isFinite(event.x) ||
          !Number.isFinite(event.y) ||
          event.x < 0 ||
          event.y < 0 ||
          event.x > source.width ||
          event.y > source.height;
        if (outside) {
          push({
            kind: 'cursor-outside-frame',
            classification: 'deterministic-defect',
            severity: 'error',
            timestampMs: finiteOrNull(event.tMs),
            stepId: reference.stepId,
            scene: reference.scene,
            message: `Cursor point is outside the ${source.width}x${source.height} captured viewport.`,
            evidence: {
              source: 'pointer-event',
              eventType: event.type,
              x: Number.isFinite(event.x) ? Math.round(event.x * 100) / 100 : null,
              y: Number.isFinite(event.y) ? Math.round(event.y * 100) / 100 : null,
              viewportWidth: source.width,
              viewportHeight: source.height,
              basis,
            },
            correctiveAction:
              'Re-record the step after the control is inside the viewport, or fix the recorded coordinates.',
          });
        }
      }

      cursorPlan = planCursor(events, source, profile);
      for (const move of cursorPlan.moves) {
        const span = move.atMs - move.startAtMs;
        const fractions = span > 0 ? [0.25, 0.5, 0.75, 1] : [0];
        for (const fraction of fractions) {
          const atMs = Math.round(move.startAtMs + span * fraction);
          const cursor = cursorAt(cursorPlan, atMs, profile);
          if (
            cursor.opacity > 0.05 &&
            (cursor.x < 0 || cursor.y < 0 || cursor.x > source.width || cursor.y > source.height)
          ) {
            const reference = refAt(atMs);
            push({
              kind: 'cursor-outside-frame',
              classification: 'deterministic-defect',
              severity: 'error',
              timestampMs: atMs,
              stepId: reference.stepId,
              scene: reference.scene,
              message: `Cursor path leaves the ${source.width}x${source.height} captured viewport.`,
              evidence: {
                source: 'cursor-path-sample',
                x: Math.round(cursor.x * 100) / 100,
                y: Math.round(cursor.y * 100) / 100,
                opacity: Math.round(cursor.opacity * 100) / 100,
                viewportWidth: source.width,
                viewportHeight: source.height,
                basis,
              },
              correctiveAction:
                'Keep interaction targets away from the viewport edge or reduce cursor travel near the edge.',
            });
          }
        }
      }

      // Explicit per-step cursor keyframes outside the viewport.
      for (const step of project.steps) {
        if (!isStepPointerStep(step) || !step.motion?.keyframes) continue;
        const stepFirst = firstEventByStep.get(step.id);
        for (const keyframe of step.motion.keyframes) {
          if (keyframe.cursorX === undefined || keyframe.cursorY === undefined) continue;
          if (
            keyframe.cursorX < 0 ||
            keyframe.cursorY < 0 ||
            keyframe.cursorX > source.width ||
            keyframe.cursorY > source.height
          ) {
            push({
              kind: 'cursor-outside-frame',
              classification: 'deterministic-defect',
              severity: 'error',
              timestampMs: stepFirst === undefined ? null : stepFirst + keyframe.atMs,
              stepId: step.id,
              scene: step.scene ?? null,
              message: `Step motion keyframe places the cursor outside the ${source.width}x${source.height} viewport.`,
              evidence: {
                source: 'motion-keyframe',
                keyframeAtMs: keyframe.atMs,
                x: keyframe.cursorX,
                y: keyframe.cursorY,
                viewportWidth: source.width,
                viewportHeight: source.height,
                basis,
              },
              correctiveAction: 'Set cursorX and cursorY inside the captured viewport bounds.',
            });
          }
        }
      }

      // Camera planned from the recorded events.
      cameraKeyframes = planCamera(events, source, profile);
      for (let index = 1; index < cameraKeyframes.length; index += 1) {
        const previous = cameraKeyframes[index - 1]!;
        const next = cameraKeyframes[index]!;
        const dt = next.atMs - previous.atMs;
        if (dt <= 0) continue;
        const panPx = Math.hypot(next.cx - previous.cx, next.cy - previous.cy);
        const panPxPerSecond = panPx / (dt / 1_000);
        const zoomDelta = Math.abs(next.zoom - previous.zoom);
        const zoomPerSecond = zoomDelta / (dt / 1_000);
        if (panPxPerSecond > RAPID_PAN_PX_PER_SECOND || zoomPerSecond > RAPID_ZOOM_PER_SECOND) {
          const reference = refAt(previous.atMs);
          push({
            kind: 'rapid-camera-movement',
            classification: 'heuristic-recommendation',
            severity: 'warning',
            timestampMs: finiteOrNull(previous.atMs),
            endTimestampMs: Math.round(next.atMs),
            stepId: reference.stepId,
            scene: reference.scene,
            message: 'Camera moves faster than the readability guidance threshold.',
            evidence: {
              panPx: Math.round(panPx),
              panPxPerSecond: Math.round(panPxPerSecond),
              zoomDelta: Math.round(zoomDelta * 1_000) / 1_000,
              zoomPerSecond: Math.round(zoomPerSecond * 1_000) / 1_000,
              durationMs: Math.round(dt),
              thresholdPanPxPerSecond: RAPID_PAN_PX_PER_SECOND,
              thresholdZoomPerSecond: RAPID_ZOOM_PER_SECOND,
              model: 'planned camera keyframes at normal pace',
              basis,
            },
            correctiveAction:
              'Move the next interaction farther away, increase the hold before it, or reduce the camera zoom change.',
          });
        }
        const abrupt =
          dt <= ABRUPT_WINDOW_MS && (zoomDelta > ABRUPT_ZOOM_DELTA || panPx > source.width * 0.4);
        if (abrupt) {
          const reference = refAt(previous.atMs);
          push({
            kind: 'abrupt-framing-change',
            classification: 'heuristic-recommendation',
            severity: 'warning',
            timestampMs: finiteOrNull(previous.atMs),
            endTimestampMs: Math.round(next.atMs),
            stepId: reference.stepId,
            scene: reference.scene,
            message: 'Camera framing changes sharply within a short interval.',
            evidence: {
              durationMs: Math.round(dt),
              panPx: Math.round(panPx),
              zoomDelta: Math.round(zoomDelta * 1_000) / 1_000,
              windowMs: ABRUPT_WINDOW_MS,
              model: 'planned camera keyframes at normal pace',
              basis,
            },
            correctiveAction:
              'Add spacing or a hold between these interactions so the framing can settle gradually.',
          });
        }
      }

      // A pointer target must be inside the camera framing at interaction time.
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index]!;
        if (!isPointerEvent(event) || !event.box) continue;
        const box = event.box;
        if (box.width <= 0 || box.height <= 0) continue;
        const camera = cameraAt(cameraKeyframes, event.tMs);
        const halfWidth = source.width / (2 * camera.zoom);
        const halfHeight = source.height / (2 * camera.zoom);
        const left = camera.cx - halfWidth;
        const top = camera.cy - halfHeight;
        const right = camera.cx + halfWidth;
        const bottom = camera.cy + halfHeight;
        const framed =
          box.x >= left - 1 &&
          box.y >= top - 1 &&
          box.x + box.width <= right + 1 &&
          box.y + box.height <= bottom + 1;
        if (!framed) {
          const reference = mapped[index] ?? { stepId: null, scene: null };
          push({
            kind: 'focus-region-out-of-bounds',
            classification: 'deterministic-defect',
            severity: 'error',
            timestampMs: finiteOrNull(event.tMs),
            stepId: reference.stepId,
            scene: reference.scene,
            message: 'Camera framing does not contain the interaction target at the event time.',
            evidence: {
              source: 'camera-frame',
              zoom: Math.round(camera.zoom * 1_000) / 1_000,
              visibleRegion: {
                x: Math.round(left),
                y: Math.round(top),
                width: Math.round(right - left),
                height: Math.round(bottom - top),
              },
              targetBox: {
                x: Math.round(box.x),
                y: Math.round(box.y),
                width: Math.round(box.width),
                height: Math.round(box.height),
              },
              model: 'planned camera keyframes at normal pace',
              basis,
            },
            correctiveAction:
              'Keep the target inside the camera frame or remove the zoom override that crops it.',
          });
        }
      }

      // Explicit step keyframe camera speed changes.
      for (const step of project.steps) {
        if (!isStepPointerStep(step) || !step.motion?.keyframes) continue;
        const stepFirst = firstEventByStep.get(step.id);
        const keyframes = step.motion.keyframes;
        for (let index = 1; index < keyframes.length; index += 1) {
          const previous = keyframes[index - 1]!;
          const next = keyframes[index]!;
          if (previous.zoom === undefined || next.zoom === undefined) continue;
          const dt = next.atMs - previous.atMs;
          if (dt <= 0) continue;
          const delta = Math.abs(next.zoom - previous.zoom);
          const perSecond = delta / (dt / 1_000);
          const timestamp = stepFirst === undefined ? null : stepFirst + next.atMs;
          if (perSecond > RAPID_ZOOM_PER_SECOND) {
            push({
              kind: 'rapid-camera-movement',
              classification: 'heuristic-recommendation',
              severity: 'warning',
              timestampMs: timestamp,
              stepId: step.id,
              scene: step.scene ?? null,
              message:
                'Camera zoom keyframe changes faster than the readability guidance threshold.',
              evidence: {
                source: 'motion-keyframe',
                zoomDelta: Math.round(delta * 1_000) / 1_000,
                durationMs: dt,
                zoomPerSecond: Math.round(perSecond * 1_000) / 1_000,
                thresholdZoomPerSecond: RAPID_ZOOM_PER_SECOND,
                basis,
              },
              correctiveAction:
                'Spread the zoom keyframes farther apart or use a smaller zoom change.',
            });
          }
          if (dt <= ABRUPT_WINDOW_MS && delta > ABRUPT_ZOOM_DELTA) {
            push({
              kind: 'abrupt-framing-change',
              classification: 'heuristic-recommendation',
              severity: 'warning',
              timestampMs: timestamp,
              stepId: step.id,
              scene: step.scene ?? null,
              message: 'Step keyframes change zoom sharply within a short interval.',
              evidence: {
                source: 'motion-keyframe',
                zoomDelta: Math.round(delta * 1_000) / 1_000,
                durationMs: dt,
                windowMs: ABRUPT_WINDOW_MS,
                basis,
              },
              correctiveAction:
                'Spread the zoom keyframes farther apart or add an intermediate frame.',
            });
          }
        }
      }
    }
  } else {
    addNotEvaluated(
      'timeline',
      'No loaded timeline; cursor path, camera motion, inactivity, repeated navigation and result-hold checks were not evaluated.',
    );
  }

  // --- Timeline pauses, repeated navigation and result hold -------------------
  if (timeline) {
    const ordered = events
      .map((event, index) => ({ event, index }))
      .sort((left, right) => left.event.tMs - right.event.tMs);
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1]!;
      const current = ordered[index]!;
      const gapMs = current.event.tMs - previous.event.tMs;
      if (gapMs > LONG_INACTIVITY_MS) {
        const reference = mapped[previous.index] ?? { stepId: null, scene: null };
        push({
          kind: 'long-inactivity',
          classification: 'heuristic-recommendation',
          severity: 'info',
          timestampMs: finiteOrNull(previous.event.tMs),
          endTimestampMs: Math.round(current.event.tMs),
          stepId: reference.stepId,
          scene: reference.scene,
          message: 'No recorded event occurs for longer than the inactivity guidance threshold.',
          evidence: {
            gapMs: Math.round(gapMs),
            thresholdMs: LONG_INACTIVITY_MS,
            nextEventType: current.event.type,
            model: 'timeline event gaps above 5 s',
            basis,
          },
          correctiveAction:
            'Shorten the wait, or cover an intentional pause with a chapter, caption or callout.',
        });
      }
    }

    let lastNavigation: { url: string; normalized: string; tMs: number; index: number } | null =
      null;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      if (event.type !== 'navigate') continue;
      const normalized = normalizeNavigationUrl(event.url);
      if (
        lastNavigation !== null &&
        lastNavigation.normalized === normalized &&
        event.tMs - lastNavigation.tMs <= REPEATED_NAVIGATION_WINDOW_MS
      ) {
        const reference = mapped[index] ?? { stepId: null, scene: null };
        push({
          kind: 'repeated-navigation',
          classification: 'heuristic-recommendation',
          severity: 'warning',
          timestampMs: finiteOrNull(event.tMs),
          stepId: reference.stepId,
          scene: reference.scene,
          message:
            'Navigation returns to the same normalized URL shortly after the previous visit.',
          evidence: {
            url: event.url,
            normalizedUrl: normalized,
            previousAtMs: finiteOrNull(lastNavigation.tMs),
            intervalMs: Math.round(event.tMs - lastNavigation.tMs),
            windowMs: REPEATED_NAVIGATION_WINDOW_MS,
            basis,
          },
          correctiveAction: 'Remove the duplicate navigation or combine the visits into one scene.',
        });
      }
      lastNavigation = { url: event.url, normalized, tMs: event.tMs, index };
    }

    let lastInteraction: { event: TimelineEvent; index: number } | null = null;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      if (isInteractionEvent(event)) lastInteraction = { event, index };
    }
    if (lastInteraction !== null && Number.isFinite(timeline.endedAtMs)) {
      const holdMs = timeline.endedAtMs - lastInteraction.event.tMs;
      if (holdMs >= 0 && holdMs < RESULT_HOLD_MS) {
        const reference = mapped[lastInteraction.index] ?? { stepId: null, scene: null };
        push({
          kind: 'insufficient-result-hold',
          classification: 'heuristic-recommendation',
          severity: 'warning',
          timestampMs: finiteOrNull(lastInteraction.event.tMs),
          endTimestampMs: Math.round(timeline.endedAtMs),
          stepId: reference.stepId,
          scene: reference.scene,
          message: 'The recording ends too soon after its last interaction to show the result.',
          evidence: {
            holdMs: Math.round(holdMs),
            requiredMs: RESULT_HOLD_MS,
            lastAction: lastInteraction.event.type,
            model: 'minimum 1.2 s result hold',
            basis,
          },
          correctiveAction:
            'Add a wait or a longer step motion hold after the final interaction before stopping the recording.',
        });
      }
    }
  }

  // --- Presentation elements: schedule, bounds, text and callouts ------------
  if (elements.length > 0 || presentation.elements !== undefined) {
    evaluatedChecks.push('presentation-elements', 'text-readability');
    if (!source) {
      addNotEvaluated(
        'presentation-bounds',
        'No source viewport was supplied or present in the timeline; region bounds and callout overlap were not evaluated.',
      );
    }
  }
  const compositionMs = timeline && Number.isFinite(timeline.endedAtMs) ? timeline.endedAtMs : null;
  const analyzed = analyzeElements(elements, compositionMs);
  for (const entry of analyzed) {
    const { element, startMs, endMs, durationMs } = entry;
    const elementTimestamp = startMs === null ? null : finiteOrNull(startMs);
    const reference: StepReference =
      timeline && startMs !== null ? refAt(startMs) : { stepId: null, scene: null };
    const baseEvidence = {
      elementId: element.id,
      elementKind: element.kind,
      timingSource: timeline ? 'timeline' : 'project-element-window',
      basis,
    };
    if (timeline && compositionMs !== null && startMs !== null) {
      if (startMs >= compositionMs) {
        push({
          kind: 'element-outside-composition',
          classification: 'deterministic-defect',
          severity: 'error',
          timestampMs: elementTimestamp,
          stepId: reference.stepId,
          scene: reference.scene,
          elementId: element.id,
          message: `Presentation element "${element.id}" starts after the composition ends.`,
          evidence: {
            ...baseEvidence,
            startMs: Math.round(startMs),
            compositionMs: Math.round(compositionMs),
          },
          correctiveAction: 'Move the element start earlier than the composition end or remove it.',
        });
      } else if (element.anchor !== 'end' && endMs !== null && endMs > compositionMs) {
        push({
          kind: 'element-clipped-at-end',
          classification: 'deterministic-defect',
          severity: 'warning',
          timestampMs: elementTimestamp,
          endTimestampMs: Math.round(compositionMs),
          stepId: reference.stepId,
          scene: reference.scene,
          elementId: element.id,
          message: `Presentation element "${element.id}" remains active after the composition ends and is cut off.`,
          evidence: {
            ...baseEvidence,
            startMs: Math.round(startMs),
            endMs: Math.round(endMs),
            compositionMs: Math.round(compositionMs),
          },
          correctiveAction:
            'Shorten the element duration or anchor it to the end of the composition.',
        });
      }
    }

    // Authored timing can be judged without a timeline, but an end-anchored
    // element without a composition has no start time to report.
    const readableText = [elementText(element), elementSubtitle(element)].filter(Boolean).join(' ');
    const visibleDurationMs =
      timeline && startMs !== null && endMs !== null && compositionMs !== null
        ? Math.max(0, Math.min(endMs, compositionMs) - startMs)
        : durationMs;
    if (readableText.length > 0 && visibleDurationMs > 0) {
      const words = wordCount(readableText);
      const requiredMs = READING_BASE_MS + words * READING_MS_PER_WORD;
      const fontPx = ELEMENT_FONT_PX[element.kind];
      const effectiveFontPx = fontPx === null ? null : fontPx * designScale;
      const tooBrief = visibleDurationMs < requiredMs;
      const tooSmall = effectiveFontPx !== null && effectiveFontPx < MIN_READABLE_FONT_PX;
      if (tooBrief) {
        push({
          kind: 'unreadable-text',
          classification: 'heuristic-recommendation',
          severity: 'warning',
          timestampMs: elementTimestamp,
          ...(startMs === null ? {} : { endTimestampMs: Math.round(startMs + visibleDurationMs) }),
          stepId: reference.stepId,
          scene: reference.scene,
          elementId: element.id,
          message: 'Text is visible for less time than the reading-time model recommends.',
          evidence: {
            ...baseEvidence,
            words,
            durationMs: Math.round(visibleDurationMs),
            modeledRequiredMs: requiredMs,
            model: '600 ms base plus 280 ms per word',
          },
          correctiveAction: `Extend the element to at least ${requiredMs} ms or shorten its text.`,
        });
      }
      if (tooSmall && fontPx !== null && effectiveFontPx !== null) {
        push({
          kind: 'unreadable-text',
          classification: 'heuristic-recommendation',
          severity: 'warning',
          timestampMs: elementTimestamp,
          stepId: reference.stepId,
          scene: reference.scene,
          elementId: element.id,
          message: `Text renders at about ${effectiveFontPx.toFixed(1)} px, below the readability guidance threshold.`,
          evidence: {
            ...baseEvidence,
            fontSizePx: fontPx,
            stageScale: Math.round(designScale * 1_000) / 1_000,
            effectiveFontPx: Math.round(effectiveFontPx * 10) / 10,
            thresholdPx: MIN_READABLE_FONT_PX,
            stageWidth: stage.width,
            stageHeight: stage.height,
            model: 'rendered glyph size below 11 px',
          },
          correctiveAction:
            'Use a larger export stage, a shorter text block, or a presentation variant sized for this aspect ratio.',
        });
      }
    }

    if (!('region' in element)) continue;
    const region = element.region;
    if (source !== null) {
      const regionOutside =
        region.x < 0 ||
        region.y < 0 ||
        region.x + region.width > source.width + 0.01 ||
        region.y + region.height > source.height + 0.01;
      if (regionOutside) {
        const portrait = isPortrait;
        push({
          kind: portrait ? 'portrait-content-clipping' : 'focus-region-out-of-bounds',
          classification: 'deterministic-defect',
          severity: 'error',
          timestampMs: elementTimestamp,
          stepId: reference.stepId,
          scene: reference.scene,
          elementId: element.id,
          message: portrait
            ? `Portrait output clips the ${element.kind} region because it extends outside the captured viewport.`
            : `The ${element.kind} region extends outside the captured viewport.`,
          evidence: {
            ...baseEvidence,
            region: {
              x: region.x,
              y: region.y,
              width: region.width,
              height: region.height,
            },
            sourceViewport: { width: source.width, height: source.height },
            portraitStage: portrait,
            stageWidth: stage.width,
            stageHeight: stage.height,
          },
          correctiveAction: portrait
            ? 'Keep the region inside the captured viewport, or use a portrait capture with a source layout that fits the target frame.'
            : 'Move the region fully inside the captured viewport bounds.',
        });
      }

      if (element.kind === 'callout' && startMs !== null) {
        const camera =
          timeline && cameraKeyframes
            ? cameraAt(cameraKeyframes, startMs)
            : { zoom: 1, cx: source.width / 2, cy: source.height / 2 };
        const mapping = stageMapping(stage, source, camera.zoom, camera.cx, camera.cy);
        const topLeft = mapping.toStage(region.x, region.y);
        const bottomRight = mapping.toStage(region.x + region.width, region.y + region.height);
        const projected = {
          x: topLeft.x,
          y: topLeft.y,
          width: Math.max(1, bottomRight.x - topLeft.x),
          height: Math.max(1, bottomRight.y - topLeft.y),
        };
        const bubble = calloutBubble(element, stage, mapping.designScale);
        const intersection = rectIntersectionArea(projected, bubble);
        const overlapRatio = intersection / Math.max(1, projected.width * projected.height);
        const center = mapping.toStage(region.x + region.width / 2, region.y + region.height / 2);
        const centerCovered =
          center.x >= bubble.x &&
          center.x <= bubble.x + bubble.width &&
          center.y >= bubble.y &&
          center.y <= bubble.y + bubble.height;
        if (overlapRatio >= 0.2 || centerCovered) {
          push({
            kind: 'callout-overlaps-content',
            classification: 'heuristic-recommendation',
            severity: 'warning',
            timestampMs: elementTimestamp,
            stepId: reference.stepId,
            scene: reference.scene,
            elementId: element.id,
            message: 'The callout bubble may cover the content it points to.',
            evidence: {
              ...baseEvidence,
              overlapRatio: Math.round(overlapRatio * 100) / 100,
              centerCovered,
              bubble: {
                x: Math.round(bubble.x),
                y: Math.round(bubble.y),
                width: Math.round(bubble.width),
                height: Math.round(bubble.height),
              },
              targetRegion: {
                x: Math.round(projected.x),
                y: Math.round(projected.y),
                width: Math.round(projected.width),
                height: Math.round(projected.height),
              },
              model: 'estimated 0.56 em glyph width and camera state at element start',
            },
            correctiveAction:
              'Move the callout x/y away from the target region so the bubble and pointer line leave the content visible.',
          });
        }
      }
    }

    // Cursor hidden under full-stage cards or a callout bubble.
    if (timeline && source !== null && cursorPlan && startMs !== null && endMs !== null) {
      const eventTimes = events.filter(isPointerEvent).map((event) => event.tMs);
      for (const sampleMs of eventTimes) {
        if (sampleMs < startMs || sampleMs > endMs) continue;
        const cursor = cursorAt(cursorPlan, sampleMs, profile);
        if (cursor.opacity <= 0.05) continue;
        const referenceAtSample = refAt(sampleMs);
        const camera = cameraKeyframes
          ? cameraAt(cameraKeyframes, sampleMs)
          : { zoom: 1, cx: source.width / 2, cy: source.height / 2 };
        const mapping = stageMapping(stage, source, camera.zoom, camera.cx, camera.cy);
        let obscured = false;
        let location = 'full-stage';
        if (element.kind === 'callout') {
          const bubble = calloutBubble(element, stage, mapping.designScale);
          const point = mapping.toStage(cursor.x, cursor.y);
          obscured =
            point.x >= bubble.x &&
            point.x <= bubble.x + bubble.width &&
            point.y >= bubble.y &&
            point.y <= bubble.y + bubble.height;
          location = 'callout-bubble';
        }
        if (obscured) {
          push({
            kind: 'cursor-obscured',
            classification: 'heuristic-recommendation',
            severity: 'warning',
            timestampMs: finiteOrNull(sampleMs),
            stepId: referenceAtSample.stepId,
            scene: referenceAtSample.scene,
            elementId: element.id,
            message: `The cursor is drawn beneath the "${element.kind}" overlay at an interaction time.`,
            evidence: {
              ...baseEvidence,
              overlayKind: element.kind,
              overlayLocation: location,
              cursorX: Math.round(cursor.x * 100) / 100,
              cursorY: Math.round(cursor.y * 100) / 100,
              model: 'overlay drawing order (presentation elements draw above the cursor)',
            },
            correctiveAction:
              'Move or shorten the overlay so it does not cover the cursor during interactions.',
          });
        }
      }
    }
  }

  // Full-stage cards draw above the cursor; report interactions under them.
  if (timeline && source !== null && cursorPlan) {
    const pointerTimes = events.filter(isPointerEvent).map((event) => event.tMs);
    for (const entry of analyzed) {
      const { element, startMs, endMs } = entry;
      if (element.kind !== 'title' && element.kind !== 'end') continue;
      if (startMs === null || endMs === null) continue;
      for (const sampleMs of pointerTimes) {
        if (sampleMs < startMs || sampleMs > endMs) continue;
        const cursor = cursorAt(cursorPlan, sampleMs, profile);
        if (cursor.opacity <= 0.05) continue;
        const referenceAtSample = refAt(sampleMs);
        push({
          kind: 'cursor-obscured',
          classification: 'heuristic-recommendation',
          severity: 'warning',
          timestampMs: finiteOrNull(sampleMs),
          stepId: referenceAtSample.stepId,
          scene: referenceAtSample.scene,
          elementId: element.id,
          message: `The cursor is drawn beneath the "${element.kind}" overlay at an interaction time.`,
          evidence: {
            elementId: element.id,
            elementKind: element.kind,
            timingSource: 'timeline',
            basis,
            overlayKind: element.kind,
            overlayLocation: 'full-stage',
            cursorX: Math.round(cursor.x * 100) / 100,
            cursorY: Math.round(cursor.y * 100) / 100,
            model: 'overlay drawing order (presentation elements draw above the cursor)',
          },
          correctiveAction:
            'Move or shorten the overlay so it does not cover the cursor during interactions.',
        });
      }
    }
  }

  // --- Frame manifest checks --------------------------------------------------
  if (frames !== undefined) {
    evaluatedChecks.push('frame-manifest');
    if (frames.length === 0) {
      push({
        kind: 'missing-frame-evidence',
        classification: 'deterministic-defect',
        severity: 'error',
        timestampMs: null,
        stepId: null,
        scene: null,
        message: 'The frame manifest contains no frames.',
        evidence: { frameCount: 0, basis },
        correctiveAction: 'Record the project again or inspect why capture produced no frames.',
      });
    } else {
      const orderedFrames = frames
        .map((frame) => ({
          tMs: frame.presentedAtMs ?? frame.tMs,
          file: frame.file ?? null,
        }))
        .filter((frame) => Number.isFinite(frame.tMs))
        .sort((left, right) => left.tMs - right.tMs);
      if (orderedFrames.length === 0) {
        push({
          kind: 'missing-frame-evidence',
          classification: 'deterministic-defect',
          severity: 'error',
          timestampMs: null,
          stepId: null,
          scene: null,
          message: 'The frame manifest has no usable frame timestamps.',
          evidence: { frameCount: frames.length, usableFrames: 0, basis },
          correctiveAction:
            'Inspect the capture output; no frame in the manifest has a finite timestamp.',
        });
      } else if (timeline) {
        for (let index = 1; index < orderedFrames.length; index += 1) {
          const previous = orderedFrames[index - 1]!;
          const current = orderedFrames[index]!;
          const gapMs = current.tMs - previous.tMs;
          if (gapMs <= FRAME_GAP_MS) continue;
          const interactionsInGap = events.filter(
            (event) =>
              isInteractionEvent(event) && event.tMs > previous.tMs && event.tMs < current.tMs,
          );
          if (interactionsInGap.length === 0) continue;
          const reference = refAt(interactionsInGap[0]!.tMs);
          push({
            kind: 'capture-frame-gap',
            classification: 'heuristic-recommendation',
            severity: 'warning',
            timestampMs: finiteOrNull(previous.tMs),
            endTimestampMs: Math.round(current.tMs),
            stepId: reference.stepId,
            scene: reference.scene,
            message:
              'No captured frame change spans recorded interactions for longer than the frame-gap guidance threshold.',
            evidence: {
              gapMs: Math.round(gapMs),
              thresholdMs: FRAME_GAP_MS,
              interactionsInGap: interactionsInGap.length,
              previousFrameFile: previous.file,
              nextFrameFile: current.file,
              model: 'damage-driven frames with interactions inside the gap',
              basis,
            },
            correctiveAction:
              'Check whether those interactions changed the page as intended; if they did, capture may have missed updates.',
          });
        }
      }
    }
  } else {
    addNotEvaluated('frames', 'No loaded frame manifest; capture frame gaps were not evaluated.');
  }

  // --- Deduplicate, sort and expose stable IDs -------------------------------
  const unique = new Map<string, Omit<PresentationDiagnostic, 'id'>>();
  for (const diagnostic of diagnostics) {
    const key = [
      diagnostic.kind,
      diagnostic.timestampMs ?? 'null',
      diagnostic.endTimestampMs ?? 'null',
      diagnostic.stepId ?? '',
      diagnostic.elementId ?? '',
      diagnostic.message,
    ].join('|');
    if (!unique.has(key)) unique.set(key, diagnostic);
  }
  const severityOrder: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2 };
  const sorted = [...unique.values()].sort((left, right) => {
    const leftTime = left.timestampMs ?? Number.POSITIVE_INFINITY;
    const rightTime = right.timestampMs ?? Number.POSITIVE_INFINITY;
    if (leftTime !== rightTime) return leftTime - rightTime;
    if (severityOrder[left.severity] !== severityOrder[right.severity]) {
      return severityOrder[left.severity] - severityOrder[right.severity];
    }
    if (left.kind !== right.kind) return left.kind.localeCompare(right.kind);
    if ((left.elementId ?? '') !== (right.elementId ?? '')) {
      return (left.elementId ?? '').localeCompare(right.elementId ?? '');
    }
    return left.message.localeCompare(right.message);
  });
  const finalDiagnostics: PresentationDiagnostic[] = sorted.map((diagnostic, index) => ({
    ...diagnostic,
    id: `diag-${String(index + 1).padStart(3, '0')}`,
  }));
  const summary = {
    total: finalDiagnostics.length,
    errors: finalDiagnostics.filter((entry) => entry.severity === 'error').length,
    warnings: finalDiagnostics.filter((entry) => entry.severity === 'warning').length,
    infos: finalDiagnostics.filter((entry) => entry.severity === 'info').length,
    deterministicDefects: finalDiagnostics.filter(
      (entry) => entry.classification === 'deterministic-defect',
    ).length,
    heuristicRecommendations: finalDiagnostics.filter(
      (entry) => entry.classification === 'heuristic-recommendation',
    ).length,
  };

  return {
    schemaVersion: PRESENTATION_DIAGNOSTICS_VERSION,
    evaluator: 'journey-presentation-diagnostics',
    deterministic: true,
    evaluationStatus: notEvaluated.length === 0 ? 'complete' : 'partial',
    project: {
      name: project.name,
      stepCount: project.steps.length,
      presentation,
    },
    data: {
      timeline: timeline !== undefined,
      frames: frames !== undefined,
      sourceDimensions: input.sourceDimensions !== undefined,
      sourceViewport: source,
      sourceViewportOrigin: sourceOrigin,
    },
    evaluatedChecks: [...new Set(evaluatedChecks)],
    notEvaluated,
    summary,
    diagnostics: finalDiagnostics,
  };
}
