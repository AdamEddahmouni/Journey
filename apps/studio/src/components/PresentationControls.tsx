import type { JourneyProject } from '@journey/protocol';
import { useEffect, useState } from 'react';

/**
 * Common presentation stages. Portrait and square presets carry a matching
 * native browser viewport so the application reflows for that shape instead
 * of being letterboxed. The 720p landscape preset keeps the legacy scaled
 * 1920x1080 capture.
 */
export const PRESETS = [
  {
    label: 'Landscape 1080p (16:9)',
    width: 1920,
    height: 1080,
    captureViewport: { width: 1920, height: 1080 },
  },
  { label: 'Landscape 720p (16:9)', width: 1280, height: 720 },
  {
    label: 'Square 1080 (1:1)',
    width: 1080,
    height: 1080,
    captureViewport: { width: 1080, height: 1080 },
  },
  {
    label: 'Portrait 1080p (9:16)',
    width: 1080,
    height: 1920,
    captureViewport: { width: 1080, height: 1920 },
  },
  {
    label: 'Portrait 4:5',
    width: 1080,
    height: 1350,
    captureViewport: { width: 1080, height: 1350 },
  },
] as const;

export function presetFor(width: number, height: number): string {
  return PRESETS.find((preset) => preset.width === width && preset.height === height)?.label ?? '';
}

const fieldClass =
  'min-h-9 w-full rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';

type Transition = NonNullable<JourneyProject['presentation']['sceneTransition']>;
type Pacing = NonNullable<JourneyProject['presentation']['pacing']>;

/**
 * A bounded numeric input that can actually be typed into. The committed value
 * only changes when the draft is a whole number inside the bounds; intermediate
 * text ("12" on the way to "1280") is kept locally instead of being rejected.
 */
function NumberField({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const parsed = Number(draft);
    if (Number.isInteger(parsed) && parsed >= min && parsed <= max) onCommit(parsed);
    else setDraft(String(value));
  };
  return (
    <label className="grid min-w-0 gap-1 text-xs text-muted">
      {label}
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        className={fieldClass}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            setDraft(String(value));
          }
        }}
      />
    </label>
  );
}

/**
 * Presentation stage controls: the encoded output shape, independent of the
 * application viewport. Owns no project state; every change is reported upward.
 */
export function PresentationControls({
  presentation,
  onChange,
  nativeCapture = true,
}: {
  presentation: JourneyProject['presentation'];
  onChange: (patch: Partial<JourneyProject['presentation']>) => void;
  /** Browser projects can record a native viewport; desktop projects use recorded frames. */
  nativeCapture?: boolean | undefined;
}) {
  const scale = Math.min(112 / presentation.width, 76 / presentation.height);
  const preview = {
    width: Math.max(1, Math.round(presentation.width * scale)),
    height: Math.max(1, Math.round(presentation.height * scale)),
  };
  const transition = presentation.sceneTransition;
  const updateTransition = (patch: Partial<Transition>) => {
    const next: Transition = { ...(transition ?? { kind: 'cut' }), ...patch };
    if (next.kind === 'cut') {
      onChange({ sceneTransition: undefined });
      return;
    }
    onChange({
      sceneTransition: {
        kind: next.kind,
        ...(next.durationMs === undefined ? {} : { durationMs: next.durationMs }),
      },
    });
  };
  const updatePacing = (patch: Partial<Pacing>) => {
    const next = { ...(presentation.pacing ?? {}), ...patch };
    const cleaned: Pacing = {};
    if (next.camera && next.camera !== 'adaptive') cleaned.camera = next.camera;
    if (next.cursor && next.cursor !== 'natural') cleaned.cursor = next.cursor;
    onChange({ pacing: Object.keys(cleaned).length > 0 ? cleaned : undefined });
  };
  return (
    <div className="grid min-w-0 gap-3 rounded-md border border-line bg-surface p-3">
      <div className="flex flex-wrap items-start gap-4">
        <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
          <label className="grid min-w-0 gap-1 text-xs text-muted sm:col-span-2">
            Preset
            <select
              aria-label="Presentation preset"
              className={fieldClass}
              value={presetFor(presentation.width, presentation.height)}
              onChange={(event) => {
                const preset = PRESETS.find((candidate) => candidate.label === event.target.value);
                if (!preset) return;
                if (nativeCapture && 'captureViewport' in preset) {
                  onChange({
                    width: preset.width,
                    height: preset.height,
                    captureViewport: { ...preset.captureViewport },
                  });
                } else {
                  onChange({
                    width: preset.width,
                    height: preset.height,
                    captureViewport: undefined,
                  });
                }
              }}
            >
              <option value="">Custom</option>
              {PRESETS.map((preset) => (
                <option key={preset.label} value={preset.label}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>
          <NumberField
            label="Presentation width"
            value={presentation.width}
            min={320}
            max={7680}
            onCommit={(width) => onChange({ width })}
          />
          <NumberField
            label="Presentation height"
            value={presentation.height}
            min={240}
            max={4320}
            onCommit={(height) => onChange({ height })}
          />
          <NumberField
            label="Presentation frame rate"
            value={presentation.fps}
            min={1}
            max={120}
            onCommit={(fps) => onChange({ fps })}
          />
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Motion
            <select
              aria-label="Motion mode"
              className={fieldClass}
              value={presentation.motion}
              onChange={(event) => onChange({ motion: event.target.value as 'smooth' | 'none' })}
            >
              <option value="smooth">Smooth</option>
              <option value="none">Reduced</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Stage background
            <select
              aria-label="Stage background"
              className={fieldClass}
              value={presentation.stage?.background ?? 'theme'}
              onChange={(event) =>
                onChange({
                  stage: {
                    ...presentation.stage,
                    background: event.target.value as NonNullable<
                      JourneyProject['presentation']['stage']
                    >['background'],
                  },
                })
              }
            >
              <option value="theme">Theme</option>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="grid">Grid</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Cursor
            <select
              aria-label="Cursor style"
              className={fieldClass}
              value={presentation.cursor ?? 'arrow'}
              onChange={(event) =>
                onChange({ cursor: event.target.value as JourneyProject['presentation']['cursor'] })
              }
            >
              <option value="arrow">Arrow</option>
              <option value="dot">Dot</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Transition
            <select
              aria-label="Transition style"
              className={fieldClass}
              value={transition?.kind ?? 'cut'}
              onChange={(event) =>
                updateTransition({ kind: event.target.value as Transition['kind'] })
              }
            >
              <option value="cut">Cut</option>
              <option value="fade">Fade</option>
              <option value="dip">Dip to backdrop</option>
              <option value="wipe">Wipe</option>
            </select>
          </label>
          {transition && transition.kind !== 'cut' && (
            <NumberField
              label="Transition duration (ms)"
              value={transition.durationMs ?? 500}
              min={100}
              max={2_000}
              onCommit={(durationMs) => updateTransition({ durationMs })}
            />
          )}
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Camera framing
            <select
              aria-label="Camera framing"
              className={fieldClass}
              value={presentation.pacing?.camera ?? 'adaptive'}
              onChange={(event) => updatePacing({ camera: event.target.value as Pacing['camera'] })}
            >
              <option value="adaptive">Adaptive</option>
              <option value="subject">Subject focus</option>
              <option value="wide">Wide context</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Cursor pacing
            <select
              aria-label="Cursor pacing"
              className={fieldClass}
              value={presentation.pacing?.cursor ?? 'natural'}
              onChange={(event) => updatePacing({ cursor: event.target.value as Pacing['cursor'] })}
            >
              <option value="natural">Natural</option>
              <option value="snappy">Snappy</option>
              <option value="deliberate">Deliberate</option>
            </select>
          </label>
          <NumberField
            label="Window corner radius"
            value={presentation.stage?.radius ?? 16}
            min={0}
            max={48}
            onCommit={(radius) => onChange({ stage: { ...presentation.stage, radius } })}
          />
        </div>
        <div className="w-full shrink-0 sm:w-32">
          <span className="text-xs text-muted">Stage preview</span>
          <div className="mt-1 grid h-24 place-items-center rounded-md border border-line bg-input p-2">
            <div
              aria-hidden="true"
              className="rounded-sm border border-selected/50 bg-info-soft"
              style={preview}
            />
          </div>
          <p className="mt-1 text-center text-[11px] leading-tight text-muted">
            {presentation.width} × {presentation.height}
            <br />
            {presentation.fps} fps
          </p>
        </div>
      </div>
      <p className="text-xs text-muted">
        {nativeCapture
          ? 'Portrait and square presets record a native matching browser viewport; custom sizes and 720p use the 1920x1080 capture scaled into the stage.'
          : 'Desktop export maps recorded desktop frames into the output stage; no browser viewport is recorded.'}
      </p>
    </div>
  );
}
