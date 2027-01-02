import { DEVICE_PRESETS, devicePreset, type JourneyProject } from '@journey/protocol';
import { useEffect, useState } from 'react';

/** Common presentation stages. The application viewport is always 1920x1080. */
export const PRESETS = [
  { label: 'Landscape 1080p (16:9)', width: 1920, height: 1080 },
  { label: 'Landscape 720p (16:9)', width: 1280, height: 720 },
  { label: 'Square 1080 (1:1)', width: 1080, height: 1080 },
  { label: 'Portrait 1080p (9:16)', width: 1080, height: 1920 },
  { label: 'Portrait 4:5', width: 1080, height: 1350 },
] as const;

export function presetFor(width: number, height: number): string {
  return PRESETS.find((preset) => preset.width === width && preset.height === height)?.label ?? '';
}

const fieldClass =
  'min-h-9 w-full rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';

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
}: {
  presentation: JourneyProject['presentation'];
  onChange: (patch: Partial<JourneyProject['presentation']>) => void;
}) {
  const scale = Math.min(112 / presentation.width, 76 / presentation.height);
  const preview = {
    width: Math.max(1, Math.round(presentation.width * scale)),
    height: Math.max(1, Math.round(presentation.height * scale)),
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
                if (preset) onChange({ width: preset.width, height: preset.height });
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
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Device preset
            <select
              aria-label="Device preset"
              className={fieldClass}
              value={presentation.device?.preset ?? ''}
              onChange={(event) => {
                const preset = devicePreset(event.target.value);
                if (!preset) {
                  onChange({ device: undefined });
                  return;
                }
                onChange({
                  device: {
                    preset: preset.id,
                    ...(presentation.device?.frame ? { frame: true } : {}),
                  },
                  width: preset.stage.width,
                  height: preset.stage.height,
                });
              }}
            >
              <option value="">Desktop (1920 × 1080 viewport)</option>
              {DEVICE_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label} ({preset.viewport.width} × {preset.viewport.height})
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-end gap-2 pb-2 text-xs text-muted">
            <input
              aria-label="Device frame"
              type="checkbox"
              disabled={!presentation.device}
              checked={presentation.device?.frame === true}
              onChange={(event) => {
                const current = presentation.device;
                if (!current) return;
                onChange({
                  device: event.target.checked
                    ? { ...current, frame: true }
                    : { preset: current.preset },
                });
              }}
            />
            Draw device frame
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
        Without a device preset, the application keeps the desktop viewport, so a different stage
        aspect ratio letterboxes rather than reflows the app. Choosing a device preset emulates that
        phone viewport during recording and switches to its portrait stage; the optional device
        frame draws a bezel around the page.
      </p>
    </div>
  );
}
