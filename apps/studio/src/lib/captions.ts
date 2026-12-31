import {
  DEFAULT_ELEMENT_DURATION_MS,
  resolvePresentationElements,
  type PresentationElement,
} from '@journey/protocol';

/** Shared element limit from the presentation schema. */
export const MAX_PRESENTATION_ELEMENTS = 40;
/** Default caption length used when appending a new caption. */
export const NEW_CAPTION_DURATION_MS = 2_000;
export const MAX_START_MS = 3_600_000;
export const MIN_DURATION_MS = 100;
export const MAX_DURATION_MS = 120_000;
const DEFAULT_CAPTION_DURATION_MS = DEFAULT_ELEMENT_DURATION_MS.caption;

/** One caption resolved against the composition clock, in start-time order. */
export interface CaptionRow {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  /** The original project element, without resolved timing fields added. */
  element: PresentationElement;
}

function compositionValue(compositionMs: number): number {
  return Number.isFinite(compositionMs) && compositionMs > 0 ? Math.floor(compositionMs) : 0;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const safe = Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, safe));
}

function clampDuration(value: number, fallback: number): number {
  return clampInt(value, MIN_DURATION_MS, MAX_DURATION_MS, fallback);
}

function captionElements(elements: readonly PresentationElement[]): PresentationElement[] {
  return elements.filter(
    (element): element is Extract<PresentationElement, { kind: 'caption' }> =>
      element.kind === 'caption',
  );
}

/**
 * Resolve caption elements for the editor. End-anchored captions follow the
 * same clock as the compositor; rows with an empty window are omitted.
 */
export function captionRows(
  elements: readonly PresentationElement[],
  compositionMs: number,
): CaptionRow[] {
  const composition = compositionValue(compositionMs);
  const captions = captionElements(elements);
  const resolved = resolvePresentationElements(captions, composition);
  const rows: CaptionRow[] = [];
  resolved.forEach((entry, index) => {
    if (entry.kind !== 'caption') return;
    const original = captions[index];
    if (!original || !Number.isFinite(entry.startMs) || !Number.isFinite(entry.endMs)) return;
    if (entry.endMs <= entry.startMs) return;
    rows.push({
      id: entry.id,
      text: entry.text,
      startMs: Math.max(0, entry.startMs),
      endMs: Math.max(0, entry.endMs),
      durationMs: Math.max(0, entry.endMs - entry.startMs),
      element: original,
    });
  });
  return rows.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      a.endMs - b.endMs ||
      a.id.localeCompare(b.id) ||
      a.text.localeCompare(b.text),
  );
}

/**
 * Start time for a caption appended after the current list. When the last
 * caption leaves less than a default 2 s block, the start clamps back so a new
 * caption still fits inside the composition.
 */
export function nextCaptionStartMs(
  elements: readonly PresentationElement[],
  compositionMs: number,
): number {
  const composition = compositionValue(compositionMs);
  const lastEnd = captionRows(elements, composition).reduce(
    (latest, row) => Math.max(latest, row.endMs),
    0,
  );
  const latestStart = Math.max(0, composition - NEW_CAPTION_DURATION_MS);
  return Math.max(0, Math.min(lastEnd, latestStart));
}

/** Build a new caption element placed after the current caption list. */
export function newCaptionElement(
  elements: readonly PresentationElement[],
  compositionMs: number,
  id: string,
): PresentationElement {
  const composition = compositionValue(compositionMs);
  const fromMs = nextCaptionStartMs(elements, composition);
  // Keep the default 2 s hold unless the composition is shorter; a
  // composition of at least 100 ms still gets a schema-valid caption.
  let durationMs = NEW_CAPTION_DURATION_MS;
  if (composition >= 100) {
    const available = Math.max(MIN_DURATION_MS, composition - fromMs);
    durationMs = Math.min(NEW_CAPTION_DURATION_MS, available);
  }
  return {
    id,
    kind: 'caption',
    text: 'New caption',
    fromMs,
    durationMs: clampDuration(durationMs, NEW_CAPTION_DURATION_MS),
  } as PresentationElement;
}

/**
 * Set an explicit start time. Editing the start always anchors to the start:
 * an end-anchored caption keeps its visible duration instead of jumping.
 */
export function updateCaptionStart(
  element: PresentationElement,
  startMs: number,
  resolvedDurationMs?: number,
): PresentationElement {
  const { anchor: _anchor, durationMs: _durationMs, ...base } = element;
  const nextDuration =
    element.anchor === 'end'
      ? clampDuration(
          resolvedDurationMs ?? element.durationMs ?? DEFAULT_CAPTION_DURATION_MS,
          DEFAULT_CAPTION_DURATION_MS,
        )
      : element.durationMs;
  return {
    ...base,
    fromMs: clampInt(startMs, 0, MAX_START_MS, element.fromMs ?? 0),
    ...(nextDuration === undefined ? {} : { durationMs: nextDuration }),
  } as PresentationElement;
}

/** Set a caption's duration, keeping the anchor behaviour unchanged. */
export function updateCaptionDuration(
  element: PresentationElement,
  durationMs: number,
): PresentationElement {
  return {
    ...element,
    durationMs: clampDuration(durationMs, element.durationMs ?? DEFAULT_CAPTION_DURATION_MS),
  } as PresentationElement;
}

/** Change a caption's anchor without changing its stored timing fields. */
export function updateCaptionAnchor(
  element: PresentationElement,
  anchor: 'start' | 'end',
): PresentationElement {
  const { anchor: _anchor, ...base } = element;
  return (anchor === 'end' ? { ...base, anchor: 'end' } : base) as PresentationElement;
}
