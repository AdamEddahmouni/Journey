/**
 * Motion - cinematic presentation.
 *
 * Converts raw interaction timing into camera keyframes and cursor moves:
 * grouped camera shots, eased cursor travel with a natural velocity profile,
 * click emphasis and pace profiles. The exported video should look directed
 * rather than like a raw browser test.
 *
 * Two coordinate spaces are involved and must not be mixed: events carry
 * browser viewport coordinates, while the compositor draws on the output
 * stage. `cameraForBox` and `cameraAt` work in viewport coordinates; the
 * compositor owns the viewport-to-stage transform.
 */

import type { EasingName, MotionKeyframe } from '@journey/protocol';
import type { Box, PointerActionEvent, TimelineEvent, ViewportSize } from '../timeline.js';

export interface MotionProfile {
  /** Multiplier applied to time-based motion (fast < 1 < slow). */
  durationScale: number;
  cursorMinMs: number;
  cursorMaxMs: number;
  /** The cursor arrives this long before the interaction happens. */
  cursorSettleMs: number;
  /** Fade-in duration when the cursor appears. */
  cursorFadeMs: number;
  clickHighlightMs: number;
  scrollMinMs: number;
  scrollMaxMs: number;
  zoomMin: number;
  zoomMax: number;
  zoomTransitionMs: number;
  /** A zoom change smaller than this keeps the current scale. */
  zoomHysteresis: number;
  /** The camera is framed this long before the interaction happens. */
  cameraSettleMs: number;
  postInteractionHoldMs: number;
  /** When false the camera stays at the overview (reduced motion). */
  cameraEnabled: boolean;
  /** When false the cursor jumps to each target instead of travelling. */
  cursorAnimated: boolean;
}

export const DEFAULT_MOTION_PROFILE: MotionProfile = {
  durationScale: 1,
  cursorMinMs: 220,
  cursorMaxMs: 900,
  cursorSettleMs: 90,
  cursorFadeMs: 120,
  clickHighlightMs: 380,
  scrollMinMs: 500,
  scrollMaxMs: 1_300,
  zoomMin: 1.0,
  zoomMax: 1.5,
  zoomTransitionMs: 520,
  zoomHysteresis: 0.1,
  cameraSettleMs: 120,
  postInteractionHoldMs: 750,
  cameraEnabled: true,
  cursorAnimated: true,
};

export type Pace = 'fast' | 'normal' | 'slow';

const PACE_FACTORS: Record<Pace, number> = { fast: 0.7, normal: 1, slow: 1.4 };

/** Scale the default motion profile for the selected demonstration pace. */
export function motionProfileForPace(pace: Pace): MotionProfile {
  const factor = PACE_FACTORS[pace];
  return {
    ...DEFAULT_MOTION_PROFILE,
    durationScale: factor,
    cursorMinMs: DEFAULT_MOTION_PROFILE.cursorMinMs * factor,
    cursorMaxMs: DEFAULT_MOTION_PROFILE.cursorMaxMs * factor,
    cursorSettleMs: DEFAULT_MOTION_PROFILE.cursorSettleMs * factor,
    cursorFadeMs: DEFAULT_MOTION_PROFILE.cursorFadeMs * factor,
    clickHighlightMs: DEFAULT_MOTION_PROFILE.clickHighlightMs * factor,
    scrollMinMs: DEFAULT_MOTION_PROFILE.scrollMinMs * factor,
    scrollMaxMs: DEFAULT_MOTION_PROFILE.scrollMaxMs * factor,
    zoomTransitionMs: DEFAULT_MOTION_PROFILE.zoomTransitionMs * factor,
    cameraSettleMs: DEFAULT_MOTION_PROFILE.cameraSettleMs * factor,
    postInteractionHoldMs: DEFAULT_MOTION_PROFILE.postInteractionHoldMs * factor,
  };
}

/** The presentation profile for a project's `motion` setting. */
export function motionProfileForMode(pace: Pace, mode: 'smooth' | 'none'): MotionProfile {
  const profile = motionProfileForPace(pace);
  if (mode === 'smooth') return profile;
  return { ...profile, cameraEnabled: false, cursorAnimated: false };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

export function easeInOutCubic(progress: number): number {
  const t = clamp(progress, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Minimum-jerk: the velocity profile of a human reaching movement
 * (bell-shaped acceleration, zero velocity at both ends). Used for the
 * cursor; the camera keeps the gentler cubic ease.
 */
export function minimumJerk(progress: number): number {
  const t = clamp(progress, 0, 1);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

/**
 * Apply a named easing. The default (no name) is minimum-jerk, so a project
 * without easing fields keeps exactly the current feel.
 */
export function applyEasing(easing: EasingName | undefined, progress: number): number {
  switch (easing) {
    case 'linear':
      return clamp(progress, 0, 1);
    case 'cubic':
      return easeInOutCubic(progress);
    case 'minimum-jerk':
    case undefined:
      return minimumJerk(progress);
  }
}

export interface Point {
  x: number;
  y: number;
}

export interface CameraState {
  zoom: number;
  cx: number;
  cy: number;
}

export interface CameraKeyframe extends CameraState {
  atMs: number;
  /** How this state is approached from the previous keyframe (ADR 0004). */
  easing?: EasingName;
}

export interface CursorMove {
  /** Event time: from here the cursor rests exactly on `to`. */
  atMs: number;
  /** Travel begins here. */
  startAtMs: number;
  travelMs: number;
  from: Point;
  to: Point;
  /** Quadratic Bezier control point: a slight, deterministic bow. */
  control: Point;
  /** The cursor fades in at `startAtMs` (first move, or after a page change). */
  fadeIn: boolean;
  /** Easing for this segment; the default keeps the minimum-jerk feel. */
  easing?: EasingName;
}

export interface CursorPlan {
  moves: CursorMove[];
  /** Intervals where the cursor is not drawn (before the first move, page changes). */
  hidden: Array<{ fromMs: number; toMs: number }>;
}

export interface CursorState extends Point {
  opacity: number;
}

/**
 * Fitts's law (Shannon form, MT = a + b * log2(D / W + 1)) predicts how long a
 * human needs to reach a target. `targetSize` is the target's smaller
 * dimension: precision matters more than distance for small controls.
 */
export function fittsDurationMs(
  distance: number,
  targetSize: number,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): number {
  const width = clamp(targetSize, 8, 240);
  const index = Math.log2(Math.max(0, distance) / width + 1);
  const ms = (90 + 150 * index) * profile.durationScale;
  return clamp(ms, profile.cursorMinMs, profile.cursorMaxMs);
}

/** A target's usable size: the smaller dimension, since either can miss. */
function targetSize(box: Box | null): number {
  if (!box) return 48;
  return Math.max(8, Math.min(box.width, box.height));
}

/** What the camera is framing, which changes how tightly it frames it. */
export type ShotKind = 'establish' | 'focus' | 'follow';

/**
 * Choose a framing for a target box: keep the whole target plus context
 * margins inside the viewport, never zooming past the profile bounds.
 *
 * `kind` is the shot's purpose: a form field (`focus`) gets a tighter frame
 * with less surrounding content, an action (`follow`) the standard margin, and
 * a page-level target (`establish`) a wider one that keeps context visible.
 */
export function cameraForBox(
  box: Box,
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
  zoomOverride?: number,
  kind: ShotKind = 'follow',
  contextBox?: Box | null,
): CameraState {
  // With a captured context region, frame the target together with the
  // information needed to understand it (heading, form, header, dialog).
  // Without one (legacy timelines) the previous target-only behavior is kept.
  const framing = contextBox ? unionBox(contextBox, box) : box;
  const base = kind === 'focus' ? 40 : 56;
  const padding = kind === 'focus' ? 0.12 : kind === 'establish' ? 0.26 : 0.18;
  const padX = clamp(base + framing.width * padding, base, 180);
  const padY = clamp(base + framing.height * padding, base, 180);
  const neededWidth = Math.max(1, framing.width + padX * 2);
  const neededHeight = Math.max(1, framing.height + padY * 2);
  let zoom = Math.min(
    viewport.width / neededWidth,
    viewport.height / neededHeight,
    profile.zoomMax,
  );
  zoom = clamp(zoom, profile.zoomMin, profile.zoomMax);
  // An explicit per-step zoom is a bound, never a license to crop the target.
  if (zoomOverride !== undefined) {
    zoom = Math.min(zoom, clamp(zoomOverride, profile.zoomMin, profile.zoomMax));
  }

  const halfWidth = viewport.width / (2 * zoom);
  const halfHeight = viewport.height / (2 * zoom);
  let cx = clamp(framing.x + framing.width / 2, halfWidth, viewport.width - halfWidth);
  let cy = clamp(framing.y + framing.height / 2, halfHeight, viewport.height - halfHeight);
  if (contextBox) {
    // Even when the context is larger than the maximum zoom allows, the
    // interactive target itself stays fully inside the frame.
    if (box.width <= halfWidth * 2) {
      cx = clamp(cx, box.x + box.width - halfWidth, box.x + halfWidth);
      cx = clamp(cx, halfWidth, viewport.width - halfWidth);
    }
    if (box.height <= halfHeight * 2) {
      cy = clamp(cy, box.y + box.height - halfHeight, box.y + halfHeight);
      cy = clamp(cy, halfHeight, viewport.height - halfHeight);
    }
  }
  return { zoom, cx, cy };
}

interface Shot {
  firstAtMs: number;
  lastAtMs: number;
  box: Box;
  /** Context region captured with the interaction, when the timeline has one. */
  contextBox?: Box | undefined;
  zoomOverride: number | undefined;
  kind: ShotKind;
  /** Longest label the viewer must read in this shot (0 when unknown). */
  labelWords: number;
}

interface CameraCue {
  kind: 'shot' | 'reset';
  atMs: number;
  shot?: Shot;
}

function unionBox(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function mergedShotContext(current: Shot, event: PointerActionEvent): Box | undefined {
  if (current.contextBox && event.contextBox) return unionBox(current.contextBox, event.contextBox);
  return event.contextBox ?? current.contextBox;
}

/**
 * Nearby interactions may share a shot only when the combined frame still
 * emphasizes the work. Unioning a page context with a dialog context used to
 * flatten a readable zoom into the overview, so a later region that cannot
 * keep that emphasis starts its own shot.
 */
function mergeKeepsEmphasis(
  current: Shot,
  event: PointerActionEvent,
  mergedBox: Box,
  viewport: ViewportSize,
  profile: MotionProfile,
): boolean {
  if (!current.contextBox || !event.contextBox) return true;
  const currentZoom = cameraForBox(
    current.box,
    viewport,
    profile,
    current.zoomOverride,
    current.kind,
    current.contextBox,
  ).zoom;
  const mergedKind: ShotKind =
    current.kind === 'focus' || shotKindFor(event) === 'focus' ? 'focus' : current.kind;
  const mergedZoom = cameraForBox(
    mergedBox,
    viewport,
    profile,
    current.zoomOverride,
    mergedKind,
    mergedShotContext(current, event),
  ).zoom;
  if (currentZoom < 1.12) return true;
  return mergedZoom + 0.001 >= Math.min(currentZoom - profile.zoomHysteresis, 1.12);
}

function boxCenter(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Interaction types worth framing: things that change or read application state. */
function isFramingEvent(event: TimelineEvent): event is PointerActionEvent {
  return (
    event.type === 'click' ||
    event.type === 'focus' ||
    event.type === 'type' ||
    event.type === 'select'
  );
}

/** The shot purpose implied by the interaction: fields are read, clicks act. */
function shotKindFor(event: PointerActionEvent): ShotKind {
  return event.type === 'type' || event.type === 'select' || event.type === 'focus'
    ? 'focus'
    : 'follow';
}

function hasPoint(event: TimelineEvent): event is PointerActionEvent {
  return (
    event.type === 'click' ||
    event.type === 'hover' ||
    event.type === 'type' ||
    event.type === 'select' ||
    event.type === 'focus'
  );
}

const GROUP_MAX_GAP_MS = 2_800;
/** A quick pair whose combined frame is compact shares one multiple-target shot. */
const MULTI_TARGET_MAX_GAP_MS = 1_500;
const MULTI_TARGET_MAX_WIDTH = 0.7;
const MULTI_TARGET_MAX_HEIGHT = 0.5;

/** Visible words on an interaction label, used for reading-time pacing. */
function labelWordCount(label: string | null | undefined): number {
  if (!label) return 0;
  return label.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Segment events into camera shots. Nearby interactions share one stable
 * framing; a page change, a scroll or an unrelated region starts a new one.
 *
 * Region membership compares the new target with the shot's current box, not
 * with the merged union: a union's centre drifts between two distant targets
 * and used to pull unrelated interactions into one unfocused overview. A quick
 * pair whose combined frame fits within 70% of the width and 50% of the height
 * still shares one multiple-target shot even across regions.
 */
function planShots(
  events: TimelineEvent[],
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): Shot[] {
  const shots: Shot[] = [];
  let current: Shot | null = null;
  let contextChanged = true;

  for (const event of events) {
    if (event.type === 'navigate') {
      current = null;
      contextChanged = true;
      continue;
    }
    if (event.type === 'scroll') {
      // Scrolling moves the content under the camera; boxes captured before
      // and after a scroll live in different coordinate spaces, so the next
      // interaction always starts a new shot.
      if (event.toY !== event.fromY) contextChanged = true;
      continue;
    }
    if (!isFramingEvent(event) || !event.box) continue;

    const zoomOverride = event.motion?.zoom;
    if (
      current &&
      !contextChanged &&
      event.tMs - current.lastAtMs <= GROUP_MAX_GAP_MS &&
      Math.abs((zoomOverride ?? current.zoomOverride ?? 0) - (current.zoomOverride ?? 0)) < 0.001
    ) {
      const merged = unionBox(current.box, event.box);
      const targetCenter = boxCenter(event.box);
      const currentCenter = boxCenter(current.box);
      const sameRegion =
        Math.hypot(targetCenter.x - currentCenter.x, targetCenter.y - currentCenter.y) <
        viewport.width * 0.45;
      const gapMs = event.tMs - current.lastAtMs;
      const fits = merged.width <= viewport.width * 0.82 && merged.height <= viewport.height * 0.62;
      const multiTargetFit =
        gapMs <= MULTI_TARGET_MAX_GAP_MS &&
        merged.width <= viewport.width * MULTI_TARGET_MAX_WIDTH &&
        merged.height <= viewport.height * MULTI_TARGET_MAX_HEIGHT;
      if (
        (sameRegion || multiTargetFit) &&
        fits &&
        mergeKeepsEmphasis(current, event, merged, viewport, profile)
      ) {
        current.box = merged;
        const mergedContext = mergedShotContext(current, event);
        if (mergedContext) current.contextBox = mergedContext;
        current.lastAtMs = event.tMs;
        current.labelWords = Math.max(current.labelWords, labelWordCount(event.label));
        // A field in the group makes the whole frame a reading frame.
        if (shotKindFor(event) === 'focus') current.kind = 'focus';
        contextChanged = false;
        continue;
      }
    }

    current = {
      firstAtMs: event.tMs,
      lastAtMs: event.tMs,
      box: event.box,
      ...(event.contextBox ? { contextBox: event.contextBox } : {}),
      zoomOverride,
      kind: shotKindFor(event),
      labelWords: labelWordCount(event.label),
    };
    shots.push(current);
    contextChanged = false;
  }

  return shots;
}

function cameraCues(
  events: TimelineEvent[],
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): CameraCue[] {
  const cues: CameraCue[] = [];
  const shots = planShots(events, viewport, profile);
  let shotIndex = 0;

  for (const event of events) {
    if (event.type === 'navigate') {
      cues.push({ kind: 'reset', atMs: event.tMs });
      continue;
    }
    if (event.type === 'scroll' && Math.abs(event.toY - event.fromY) >= viewport.height * 0.5) {
      // A long scroll relocates the page under a zoomed camera: pull back.
      cues.push({ kind: 'reset', atMs: event.tMs });
      continue;
    }
    while (shotIndex < shots.length && shots[shotIndex]!.lastAtMs <= event.tMs) {
      const shot = shots[shotIndex]!;
      cues.push({ kind: 'shot', atMs: shot.firstAtMs, shot });
      shotIndex += 1;
    }
  }
  while (shotIndex < shots.length) {
    const shot = shots[shotIndex]!;
    cues.push({ kind: 'shot', atMs: shot.firstAtMs, shot });
    shotIndex += 1;
  }

  return cues;
}

/** Words the default hold already covers; longer labels add reading time. */
const READING_BASE_WORDS = 3;
const READING_EXTRA_PER_WORD_MS = 110;
const READING_MAX_EXTRA_MS = 770;

/** Extra hold for a text-heavy label, scaled by the pace profile. */
function readingExtraMs(words: number, profile: MotionProfile): number {
  if (words <= READING_BASE_WORDS) return 0;
  return (
    Math.min(READING_MAX_EXTRA_MS, (words - READING_BASE_WORDS) * READING_EXTRA_PER_WORD_MS) *
    profile.durationScale
  );
}

/**
 * The minimum time a framing stays readable before the camera may move on.
 * A form field is read more carefully than a button, text-heavy labels get a
 * content-aware reading hold, and the pace profile encodes how quickly this
 * demonstration should feel.
 */
function readableHoldMs(shot: Shot | null, profile: MotionProfile): number {
  if (!shot) return 0;
  const base =
    shot.kind === 'focus' ? profile.postInteractionHoldMs : profile.postInteractionHoldMs * 0.6;
  return base + readingExtraMs(shot.labelWords, profile);
}

/** Whether a box is fully inside what the camera currently shows. */
function boxInside(box: Box, camera: CameraState, viewport: ViewportSize, margin: number): boolean {
  const halfWidth = viewport.width / (2 * camera.zoom);
  const halfHeight = viewport.height / (2 * camera.zoom);
  const left = camera.cx - halfWidth;
  const top = camera.cy - halfHeight;
  return (
    box.x >= left + margin &&
    box.y >= top + margin &&
    box.x + box.width <= left + halfWidth * 2 - margin &&
    box.y + box.height <= top + halfHeight * 2 - margin
  );
}

/**
 * Plan camera moves. Nearby interactions share one shot; page changes return
 * to the overview; long scrolls release an aggressive zoom; far jumps pass
 * through the overview when there is time. Every move settles before the
 * interaction it frames.
 */
export function planCamera(
  events: TimelineEvent[],
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): CameraKeyframe[] {
  const overview: CameraState = {
    zoom: 1,
    cx: viewport.width / 2,
    cy: viewport.height / 2,
  };
  const keyframes: CameraKeyframe[] = [{ atMs: 0, ...overview }];
  if (!profile.cameraEnabled) return keyframes;

  const push = (atMs: number, state: CameraState): void => {
    const last = keyframes[keyframes.length - 1]!;
    // A hold keyframe is never redundant: it is what stops the next ease from
    // stretching backwards across the whole idle gap.
    if (atMs <= last.atMs) return;
    keyframes.push({ atMs, ...state });
  };

  let current: CameraState = overview;
  let currentAt = 0;
  // When the previous framing settled, and what it framed: the minimum
  // readable hold is measured from here.
  let lastFramedAt = 0;
  let lastFramedShot: Shot | null = null;
  const transition = profile.zoomTransitionMs;
  // A scroll relocates the content: the previous framing is no longer what
  // the viewer is reading, so it does not hold the camera back.
  const scrollMoments = events
    .filter((event) => event.type === 'scroll' && event.toY !== event.fromY)
    .map((event) => event.tMs);
  const resetMoments = events
    .filter(
      (event) =>
        event.type === 'navigate' ||
        (event.type === 'scroll' && Math.abs(event.toY - event.fromY) >= viewport.height * 0.5),
    )
    .map((event) => event.tMs);

  for (const cue of cameraCues(events, viewport, profile)) {
    if (cue.kind === 'reset') {
      if (current.zoom > 1.001 || current.cx !== overview.cx || current.cy !== overview.cy) {
        // Never drop a reset: leaving the camera zoomed across a page change
        // or a long scroll is worse than a short, fast transition.
        const start = Math.max(currentAt + 16, cue.atMs - transition);
        if (cue.atMs > start) {
          push(start, current);
          push(cue.atMs, overview);
        } else if (cue.atMs > currentAt) {
          push(cue.atMs, overview);
        }
        current = overview;
        currentAt = Math.max(currentAt, cue.atMs);
      }
      lastFramedAt = cue.atMs;
      lastFramedShot = null;
      continue;
    }

    const shot = cue.shot!;
    const target = cameraForBox(
      shot.box,
      viewport,
      profile,
      shot.zoomOverride,
      shot.kind,
      shot.contextBox,
    );
    // Hysteresis: a small scale difference is not worth a zoom change. An
    // explicit per-step zoom is a request and is never silently dropped.
    if (
      shot.zoomOverride === undefined &&
      Math.abs(target.zoom - current.zoom) < profile.zoomHysteresis
    ) {
      target.zoom = current.zoom;
    }
    // A scroll relocates the content since the last framing: the camera
    // follows it instead of treating the move as jitter or as a hold.
    const scrolledSinceFraming = scrollMoments.some(
      (at) => at > lastFramedAt && at <= shot.firstAtMs,
    );
    // Dead zone: a recentre the viewer cannot see reads as camera jitter.
    // Keep the current centre when the target is already fully framed.
    if (
      !scrolledSinceFraming &&
      Math.abs(target.cx - current.cx) < viewport.width * 0.03 &&
      Math.abs(target.cy - current.cy) < viewport.height * 0.03 &&
      boxInside(shot.box, current, viewport, 12)
    ) {
      target.cx = current.cx;
      target.cy = current.cy;
    }

    const readyAt = shot.firstAtMs - profile.cameraSettleMs;
    const available = readyAt - (currentAt + 60);
    if (available < 80) {
      // Too close to the previous action: hold the current framing.
      currentAt = shot.lastAtMs;
      continue;
    }
    // A zoom that cannot settle and hold before a page change or long scroll
    // only produces a whip: stay at the current framing instead.
    const nextResetAt = resetMoments.find((at) => at > shot.firstAtMs);
    if (
      nextResetAt !== undefined &&
      current.zoom <= 1.05 &&
      target.zoom > 1.08 &&
      nextResetAt < shot.firstAtMs + readableHoldMs(shot, profile)
    ) {
      currentAt = shot.lastAtMs;
      continue;
    }

    // Predictive movement: a longer pan gets more time to travel, so far
    // jumps ease over more of the idle gap instead of whipping at a fixed
    // speed. Near moves keep the profile's base transition.
    const panDistance = Math.hypot(target.cx - current.cx, target.cy - current.cy);
    const distanceScale = clamp((panDistance / Math.max(1, viewport.width) - 0.08) * 1.8, 0, 0.9);
    const panDuration = Math.min(1_400, Math.round(transition * (1 + distanceScale)));
    let startAt = readyAt - panDuration;
    if (startAt < currentAt + 60) startAt = currentAt + 60;
    // Readability: a text-heavy frame gets its reading hold, but reading
    // time comes out of the idle slack, never out of the base pan: a hold may
    // delay departure only up to `readyAt - transition`, so a longer read
    // cannot turn the next move into a faster whip.
    const wantedHold = scrolledSinceFraming ? 0 : readableHoldMs(lastFramedShot, profile);
    if (startAt < lastFramedAt + wantedHold) {
      startAt = Math.max(startAt, Math.min(lastFramedAt + wantedHold, readyAt - transition));
      startAt = Math.max(startAt, currentAt + 60);
    }

    const farJump = panDistance > viewport.width * 0.35;
    if (current.zoom > 1.08 && farJump && startAt - (currentAt + 60) > panDuration * 1.4) {
      // Zoom out, show the whole page, then dive into the next region.
      // The release still respects the previous frame's reading time, and it
      // only happens when there is room for both legs: otherwise the dive is
      // kept and the camera simply moves there.
      const outStart = Math.max(currentAt + 60, lastFramedAt + wantedHold);
      const outEnd = startAt - 80;
      if (outEnd > outStart + 40) {
        push(outStart, current);
        push(outEnd, overview);
        current = overview;
        currentAt = outEnd;
        startAt = Math.max(currentAt + 60, readyAt - panDuration);
      }
    }

    if (readyAt - startAt < 60) {
      currentAt = shot.lastAtMs;
      continue;
    }
    push(startAt, current);
    push(readyAt, target);
    current = target;
    currentAt = shot.lastAtMs;
    lastFramedAt = readyAt;
    lastFramedShot = shot;
  }

  // Outro: if the demonstration ends zoomed in, settle back to the overview
  // during the tail so the final application state is readable in context.
  // Trailing wait events keep the result on screen, but they should not hold
  // a dialog crop after the overlay has closed.
  const lastInteractionAt = events.reduce((latest, event) => {
    if (event.type === 'wait') return latest;
    return Math.max(latest, event.tMs);
  }, 0);
  if (current.zoom > 1.05) {
    const start = Math.max(
      lastInteractionAt + 350,
      lastFramedAt + readableHoldMs(lastFramedShot, profile),
    );
    push(start, current);
    push(start + transition, overview);
  }

  return keyframes;
}

/** Camera state at a point in time, interpolated with a cinematic ease. */
export function cameraAt(keyframes: CameraKeyframe[], tMs: number): CameraState {
  const first = keyframes[0];
  if (!first) return { zoom: 1, cx: 0, cy: 0 };

  let previous = first;
  for (let index = 1; index < keyframes.length; index += 1) {
    const next = keyframes[index]!;
    if (tMs < next.atMs) {
      const span = next.atMs - previous.atMs;
      // The quintic profile (minimum jerk) has zero velocity and zero
      // acceleration at both ends: a pan that starts and stops without a
      // visible kick, with a lower peak speed than a cubic ease.
      const progress = span <= 0 ? 1 : applyEasing(next.easing, (tMs - previous.atMs) / span);
      return {
        zoom: lerp(previous.zoom, next.zoom, progress),
        cx: lerp(previous.cx, next.cx, progress),
        cy: lerp(previous.cy, next.cy, progress),
      };
    }
    previous = next;
  }
  return { zoom: previous.zoom, cx: previous.cx, cy: previous.cy };
}

/** A point near `target`, offset toward the viewport centre for a natural approach. */
function approachPoint(target: Point, viewport: ViewportSize): Point {
  const center = { x: viewport.width / 2, y: viewport.height / 2 };
  const dx = center.x - target.x;
  const dy = center.y - target.y;
  const length = Math.hypot(dx, dy);
  const offset = 48;
  if (length < 1) return { x: target.x - offset, y: target.y - offset * 0.6 };
  return {
    x: clamp(target.x + (dx / length) * offset, 0, viewport.width),
    y: clamp(target.y + (dy / length) * offset, 0, viewport.height),
  };
}

/**
 * Plan cursor moves. The cursor is an overlay: it rests exactly on each
 * interaction point at the event time, travels with a distance- and
 * target-aware duration, and is hidden across page changes instead of
 * misleadingly lingering on the new page.
 */
export function planCursor(
  events: TimelineEvent[],
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): CursorPlan {
  const points: Array<PointerActionEvent> = events.filter(hasPoint);
  const moves: CursorMove[] = [];
  const hidden: Array<{ fromMs: number; toMs: number }> = [];

  if (points.length === 0) {
    return { moves, hidden: [{ fromMs: 0, toMs: Infinity }] };
  }

  const first = points[0]!;
  let position = approachPoint({ x: first.x, y: first.y }, viewport);
  let lastAt = 0;
  let pendingAppear = true;
  // Where a hidden interval starts: the first move (or a page change) ends it.
  let pendingHideFrom: number | null = 0;

  for (const event of events) {
    if (event.type === 'navigate') {
      pendingHideFrom = pendingHideFrom === null ? event.tMs : Math.min(pendingHideFrom, event.tMs);
      pendingAppear = true;
      lastAt = Math.max(lastAt, event.tMs);
      continue;
    }
    if (!hasPoint(event)) {
      lastAt = Math.max(lastAt, event.tMs);
      continue;
    }

    if (pendingAppear) {
      position = approachPoint({ x: event.x, y: event.y }, viewport);
    }

    const from = position;
    const to = { x: event.x, y: event.y };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const desired = profile.cursorAnimated
      ? fittsDurationMs(distance, targetSize(event.box), profile)
      : 0;

    const available = Math.max(0, event.tMs - (lastAt + 60));
    const settle = Math.min(profile.cursorSettleMs, Math.max(0, available - desired));
    const travel = Math.min(desired, Math.max(0, available - settle));
    const startAt = event.tMs - settle - travel;

    // A deterministic bow to the right of the direction of travel: straight
    // lines read as robotic, random jitter reads as broken.
    const length = Math.max(1, distance);
    const bow = Math.min(16, distance * 0.04);
    const control = {
      x: (from.x + to.x) / 2 + ((to.y - from.y) / length) * bow,
      y: (from.y + to.y) / 2 - ((to.x - from.x) / length) * bow,
    };

    if (travel > 0) {
      moves.push({
        atMs: event.tMs,
        startAtMs: startAt,
        travelMs: travel,
        from,
        to,
        control,
        fadeIn: pendingAppear,
      });
    } else {
      // No room to animate (or animation disabled): place it at the target.
      // After a page change it must appear there; otherwise it simply snaps
      // from where it already was at the event time.
      moves.push({
        atMs: event.tMs,
        startAtMs: event.tMs,
        travelMs: 0,
        from: pendingAppear ? to : from,
        to,
        control: to,
        fadeIn: pendingAppear,
      });
    }

    if (pendingHideFrom !== null) {
      if (startAt > pendingHideFrom) hidden.push({ fromMs: pendingHideFrom, toMs: startAt });
      pendingHideFrom = null;
    }

    position = to;
    lastAt = event.tMs;
    pendingAppear = false;
  }

  if (pendingHideFrom !== null) {
    hidden.push({ fromMs: pendingHideFrom, toMs: Infinity });
  }
  return { moves, hidden: mergeIntervals(hidden) };
}

/**
 * Fold per-step motion keyframes into the planned camera and cursor.
 *
 * Keyframe times are relative to the step's interaction and clamped to the
 * step's span (`motion.durationMs`, or the profile's hold). Zoom keyframes set
 * the camera scale while keeping the planned framing centre inside the
 * viewport at that scale; cursor keyframes become eased cursor segments,
 * trimmed so they never overlap the next planned move. The reduced-motion
 * profile is respected: with the camera disabled or the cursor snapped, the
 * corresponding keyframes are ignored. A step without keyframes contributes
 * nothing, so the existing plans are returned unchanged (ADR 0004).
 */
export function applyKeyframeMotion(
  events: TimelineEvent[],
  camera: CameraKeyframe[],
  cursor: CursorPlan,
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): { camera: CameraKeyframe[]; cursor: CursorPlan } {
  const extraCamera: CameraKeyframe[] = [];
  const extraMoves: CursorMove[] = [];

  for (const event of events) {
    if (!hasPoint(event)) continue;
    const keyframes = event.motion?.keyframes ?? [];
    if (keyframes.length === 0) continue;
    const span = event.motion?.durationMs ?? profile.postInteractionHoldMs;
    const start = event.tMs;
    const at = (keyframe: MotionKeyframe): number => start + Math.min(keyframe.atMs, span);

    for (const keyframe of keyframes) {
      if (keyframe.zoom === undefined || !profile.cameraEnabled) continue;
      const atMs = at(keyframe);
      const base = cameraAt(camera, atMs);
      const zoom = clamp(keyframe.zoom, profile.zoomMin, profile.zoomMax);
      // Changing the zoom changes how much of the viewport is visible: the
      // inherited centre must be clamped again or the page edge would show a
      // blank band inside the window.
      const halfWidth = viewport.width / (2 * zoom);
      const halfHeight = viewport.height / (2 * zoom);
      extraCamera.push({
        atMs,
        zoom,
        cx: clamp(base.cx, halfWidth, viewport.width - halfWidth),
        cy: clamp(base.cy, halfHeight, viewport.height - halfHeight),
        ...(keyframe.easing ? { easing: keyframe.easing } : {}),
      });
    }

    if (!profile.cursorAnimated) continue;
    const positioned = keyframes.filter(
      (keyframe): keyframe is MotionKeyframe & { cursorX: number; cursorY: number } =>
        keyframe.cursorX !== undefined && keyframe.cursorY !== undefined,
    );
    let from = { x: event.x, y: event.y };
    let fromAt = start;
    for (const keyframe of positioned) {
      const atMs = Math.max(fromAt, at(keyframe));
      const to = { x: keyframe.cursorX, y: keyframe.cursorY };
      if (atMs > fromAt) {
        extraMoves.push({
          atMs,
          startAtMs: fromAt,
          travelMs: atMs - fromAt,
          from,
          to,
          control: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
          fadeIn: false,
          ...(keyframe.easing ? { easing: keyframe.easing } : {}),
        });
      }
      from = to;
      fromAt = atMs;
    }
  }

  if (extraCamera.length === 0 && extraMoves.length === 0) return { camera, cursor };

  // A keyframe segment must not run into the next planned cursor move: the
  // cursor plan is ordered and non-overlapping, and cursorAt relies on that.
  const boundedMoves = extraMoves.flatMap((move) => {
    const nextBase = cursor.moves.find(
      (base) => base.startAtMs > move.startAtMs && base.startAtMs < move.atMs,
    );
    if (!nextBase) return [move];
    const end = nextBase.startAtMs;
    if (end <= move.startAtMs) return [];
    return [{ ...move, atMs: end, travelMs: end - move.startAtMs }];
  });

  // Stable sorts: at an equal time the base keyframe stays first and the
  // explicit keyframe wins, because the sampler keeps the last one.
  const mergedCamera = [...camera, ...extraCamera]
    .map((keyframe, index) => ({ keyframe, index }))
    .sort((a, b) => a.keyframe.atMs - b.keyframe.atMs || a.index - b.index)
    .map((entry) => entry.keyframe);
  const mergedMoves = [...cursor.moves, ...boundedMoves]
    .map((move, index) => ({ move, index }))
    .sort((a, b) => a.move.atMs - b.move.atMs || a.index - b.index)
    .map((entry) => entry.move);
  return { camera: mergedCamera, cursor: { ...cursor, moves: mergedMoves } };
}

function mergeIntervals(
  intervals: Array<{ fromMs: number; toMs: number }>,
): Array<{ fromMs: number; toMs: number }> {
  const sorted = intervals
    .filter((interval) => interval.toMs > interval.fromMs)
    .sort((a, b) => a.fromMs - b.fromMs);
  const merged: Array<{ fromMs: number; toMs: number }> = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.fromMs <= last.toMs) {
      last.toMs = Math.max(last.toMs, interval.toMs);
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/** Cursor position and visibility at a point in time. */
export function cursorAt(
  plan: CursorPlan,
  tMs: number,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): CursorState {
  const first = plan.moves[0];
  if (!first) return { x: 0, y: 0, opacity: 0 };

  const hidden = plan.hidden.some((interval) => tMs >= interval.fromMs && tMs < interval.toMs);
  if (hidden) {
    // Keep the position meaningful while invisible so a later fade-in starts
    // from the right place.
    const next = plan.moves.find((move) => move.atMs > tMs) ?? first;
    return { x: next.from.x, y: next.from.y, opacity: 0 };
  }

  let previous = first;
  for (const move of plan.moves) {
    if (tMs < move.atMs) {
      if (tMs < move.startAtMs) {
        // Between moves the cursor rests where the previous one left it. The
        // next move's fade-in belongs to its own travel: applying it here would
        // hide the cursor early and teleport it to the next approach point.
        const resting = previous === move ? move.from : previous.to;
        return { x: resting.x, y: resting.y, opacity: opacityFor(previous, tMs, profile) };
      }
      if (move.travelMs <= 0) {
        return { x: move.from.x, y: move.from.y, opacity: opacityFor(move, tMs, profile) };
      }
      const progress = applyEasing(move.easing, (tMs - move.startAtMs) / move.travelMs);
      const inverse = 1 - progress;
      return {
        x:
          inverse * inverse * move.from.x +
          2 * inverse * progress * move.control.x +
          progress * progress * move.to.x,
        y:
          inverse * inverse * move.from.y +
          2 * inverse * progress * move.control.y +
          progress * progress * move.to.y,
        opacity: opacityFor(move, tMs, profile),
      };
    }
    previous = move;
  }
  return { x: previous.to.x, y: previous.to.y, opacity: opacityFor(previous, tMs, profile) };
}

function opacityFor(move: CursorMove, tMs: number, profile: MotionProfile): number {
  if (!move.fadeIn) return 1;
  if (profile.cursorFadeMs <= 0) return 1;
  // A move with no travel is a cut: it is fully visible at the event rather
  // than starting its fade only then.
  const fadeStart = move.travelMs === 0 ? move.atMs - profile.cursorFadeMs : move.startAtMs;
  return clamp((tMs - fadeStart) / profile.cursorFadeMs, 0, 1);
}

export interface ClickRipple {
  tMs: number;
  x: number;
  y: number;
  box: Box | null;
}

export function clickRipples(events: TimelineEvent[]): ClickRipple[] {
  const ripples: ClickRipple[] = [];
  for (const event of events) {
    if (event.type === 'click') {
      // The indicator marks the browser's real input, not the earlier intent:
      // dispatch is measured in-page and can lag the record by several frames.
      ripples.push({
        tMs: event.dispatchedAtMs ?? event.tMs,
        x: event.x,
        y: event.y,
        box: event.box,
      });
    }
  }
  return ripples;
}
