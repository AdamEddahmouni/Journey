import type { PresentationElement } from '@journey/protocol';
import {
  MAX_DURATION_MS,
  MAX_PRESENTATION_ELEMENTS,
  MAX_START_MS,
  MIN_DURATION_MS,
  NEW_CAPTION_DURATION_MS,
  captionRows,
  newCaptionElement,
  updateCaptionAnchor,
  updateCaptionDuration,
  updateCaptionStart,
} from '../lib/captions.js';
import { NumberField } from './NumberField.js';

const fieldClass =
  'min-h-8 min-w-0 rounded-md border border-line-strong bg-input px-2 py-1 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const smallButtonClass =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-line-strong px-1.5 py-0.5 text-xs text-secondary hover:border-line-hover hover:text-ink disabled:opacity-40';

let captionCounter = 0;
function newCaptionId(): string {
  captionCounter += 1;
  return `el-caption-${Date.now().toString(36)}-${captionCounter.toString(36)}`;
}

function formatClock(ms: number): string {
  const totalTenths = Math.max(0, Math.round(ms / 100));
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function clampText(value: string): string {
  return value.slice(0, 200);
}

/**
 * Caption-list editor: timed caption elements in start-time order, with
 * inline text, timing, anchor, layer and position editing. Every change goes
 * through the project's own element list, so validation, persistence and undo
 * are shared with the rest of the editor.
 */
export function CaptionListEditor({
  elements,
  compositionMs,
  onChange,
}: {
  elements: PresentationElement[];
  /** Approximate composition length, used to resolve end-anchored captions. */
  compositionMs: number;
  onChange: (elements: PresentationElement[], coalesce?: string | null) => void;
}) {
  const rows = captionRows(elements, compositionMs);
  const atLimit = elements.length >= MAX_PRESENTATION_ELEMENTS;

  const add = () => {
    if (atLimit) return;
    const next = newCaptionElement(elements, compositionMs, newCaptionId());
    onChange([...elements, next], null);
  };

  const updateText = (id: string, raw: string) => {
    const text = clampText(raw);
    onChange(
      elements.map((element) =>
        element.id === id && element.kind === 'caption' ? { ...element, text } : element,
      ),
      `caption:${id}:text`,
    );
  };

  const normalizeText = (id: string) => {
    const target = elements.find((element) => element.id === id);
    if (!target || target.kind !== 'caption') return;
    if (target.text.trim().length > 0) return;
    onChange(
      elements.map((element) =>
        element.id === id && element.kind === 'caption' ? { ...element, text: 'Caption' } : element,
      ),
      null,
    );
  };

  const updateStart = (row: (typeof rows)[number], value: number) => {
    const next = updateCaptionStart(row.element, value, row.durationMs);
    onChange(
      elements.map((element) =>
        element.id === row.id && element.kind === 'caption' ? next : element,
      ),
      `caption:${row.id}:start`,
    );
  };

  const updateDuration = (row: (typeof rows)[number], value: number) => {
    const next = updateCaptionDuration(row.element, value);
    onChange(
      elements.map((element) =>
        element.id === row.id && element.kind === 'caption' ? next : element,
      ),
      `caption:${row.id}:duration`,
    );
  };

  const updateAnchor = (row: (typeof rows)[number], anchor: 'start' | 'end') => {
    onChange(
      elements.map((element) =>
        element.id === row.id && element.kind === 'caption'
          ? updateCaptionAnchor(element, anchor)
          : element,
      ),
      `caption:${row.id}:anchor`,
    );
  };

  const updateField = (id: string, patch: Record<string, unknown>, coalesce: string) => {
    onChange(
      elements.map((element) =>
        element.id === id && element.kind === 'caption'
          ? ({ ...element, ...patch } as PresentationElement)
          : element,
      ),
      coalesce,
    );
  };

  const duplicate = (row: (typeof rows)[number]) => {
    if (atLimit) return;
    const composition = Number.isFinite(compositionMs) ? Math.max(0, Math.floor(compositionMs)) : 0;
    const latestStart = Math.max(0, composition - 100);
    const { anchor: _anchor, ...base } = row.element;
    const clone = {
      ...base,
      id: newCaptionId(),
      fromMs: Math.max(0, Math.min(row.endMs, latestStart)),
      durationMs: Math.max(100, Math.round(row.durationMs)),
    } as PresentationElement;
    onChange([...elements, clone], null);
  };

  const remove = (id: string) => {
    onChange(
      elements.filter((element) => element.id !== id),
      null,
    );
  };

  return (
    <section
      aria-label="Caption list"
      className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">
          Captions ({rows.length})
        </span>
        <button
          type="button"
          className={smallButtonClass}
          disabled={atLimit}
          title={
            atLimit
              ? `A presentation can hold up to ${MAX_PRESENTATION_ELEMENTS} elements.`
              : `Add a ${NEW_CAPTION_DURATION_MS} ms caption`
          }
          onClick={add}
        >
          Add caption
        </button>
      </div>
      <p className="text-xs text-muted">
        Timed captions on the composition clock. End-anchored captions follow the end of the
        composition; changing Start anchors the caption at the new start time.
      </p>

      {rows.length === 0 ? (
        <p className="text-xs text-muted">No captions yet. Add one to place a timed caption.</p>
      ) : (
        <ol className="grid min-w-0 gap-2">
          {rows.map((row, index) => (
            <li
              key={row.id}
              className="grid min-w-0 gap-2 rounded border border-line bg-sunken p-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-secondary">Caption {index + 1}</span>
                <input
                  aria-label={`Caption ${index + 1} text`}
                  className={`${fieldClass} min-w-40 flex-1`}
                  placeholder="Caption text"
                  maxLength={200}
                  value={row.text}
                  onChange={(event) => updateText(row.id, event.target.value)}
                  onBlur={() => normalizeText(row.id)}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <NumberField
                  label="Start (ms)"
                  ariaLabel={`Caption ${index + 1} start`}
                  value={row.startMs}
                  min={0}
                  max={MAX_START_MS}
                  step={100}
                  className="flex items-center gap-1 text-xs text-muted"
                  inputClassName={`${fieldClass} w-24`}
                  onCommit={(value) => updateStart(row, value)}
                />
                <NumberField
                  label="Hold (ms)"
                  ariaLabel={`Caption ${index + 1} duration`}
                  value={row.durationMs}
                  min={MIN_DURATION_MS}
                  max={MAX_DURATION_MS}
                  step={100}
                  className="flex items-center gap-1 text-xs text-muted"
                  inputClassName={`${fieldClass} w-24`}
                  onCommit={(value) => updateDuration(row, value)}
                />
                <span className="font-mono text-[11px] text-muted">
                  Ends {formatClock(row.endMs)}
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Duplicate caption ${index + 1}`}
                    title="Duplicate this caption after it ends"
                    disabled={atLimit}
                    onClick={() => duplicate(row)}
                  >
                    Duplicate
                  </button>
                  <button
                    type="button"
                    className={smallButtonClass}
                    aria-label={`Remove caption ${index + 1}`}
                    title="Remove this caption"
                    onClick={() => remove(row.id)}
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <label className="flex items-center gap-1">
                  Anchor
                  <select
                    aria-label={`Caption ${index + 1} anchor`}
                    className={`${fieldClass} w-24`}
                    value={row.element.anchor === 'end' ? 'end' : 'start'}
                    onChange={(event) =>
                      updateAnchor(row, event.target.value === 'end' ? 'end' : 'start')
                    }
                  >
                    <option value="start">Start</option>
                    <option value="end">End</option>
                  </select>
                </label>
                <NumberField
                  label="Layer"
                  ariaLabel={`Caption ${index + 1} layer`}
                  value={row.element.layer ?? 0}
                  min={0}
                  max={20}
                  className="flex items-center gap-1 text-xs text-muted"
                  inputClassName={`${fieldClass} w-20`}
                  onCommit={(layer) => updateField(row.id, { layer }, `caption:${row.id}:layer`)}
                />
                <NumberField
                  label="X"
                  ariaLabel={`Caption ${index + 1} X`}
                  value={row.element.x}
                  min={0}
                  max={1}
                  step={0.05}
                  integer={false}
                  placeholder="auto"
                  className="flex items-center gap-1 text-xs text-muted"
                  inputClassName={`${fieldClass} w-20`}
                  onCommit={(x) => updateField(row.id, { x }, `caption:${row.id}:x`)}
                  onClear={() => updateField(row.id, { x: undefined }, `caption:${row.id}:x`)}
                />
                <NumberField
                  label="Y"
                  ariaLabel={`Caption ${index + 1} Y`}
                  value={row.element.y}
                  min={0}
                  max={1}
                  step={0.05}
                  integer={false}
                  placeholder="auto"
                  className="flex items-center gap-1 text-xs text-muted"
                  inputClassName={`${fieldClass} w-20`}
                  onCommit={(y) => updateField(row.id, { y }, `caption:${row.id}:y`)}
                  onClear={() => updateField(row.id, { y: undefined }, `caption:${row.id}:y`)}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
