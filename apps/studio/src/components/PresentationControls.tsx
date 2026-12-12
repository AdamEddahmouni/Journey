import type { JourneyProject } from '@journey/protocol';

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
  'w-full rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none';

/**
 * Presentation stage controls: the encoded output shape, independent of the
 * application viewport. Owns no state; every change is reported upward.
 */
export function PresentationControls({
  presentation,
  onChange,
}: {
  presentation: JourneyProject['presentation'];
  onChange: (patch: Partial<JourneyProject['presentation']>) => void;
}) {
  return (
    <div className="grid gap-2 rounded-md border border-neutral-800 bg-neutral-900/40 p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs text-neutral-400">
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
        <label className="grid gap-1 text-xs text-neutral-400">
          Width
          <input
            aria-label="Presentation width"
            type="number"
            min={320}
            max={7680}
            className={`${fieldClass} w-24`}
            value={presentation.width}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              if (Number.isInteger(value) && value >= 320 && value <= 7680) {
                onChange({ width: value });
              }
            }}
          />
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
          Height
          <input
            aria-label="Presentation height"
            type="number"
            min={240}
            max={4320}
            className={`${fieldClass} w-24`}
            value={presentation.height}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              if (Number.isInteger(value) && value >= 240 && value <= 4320) {
                onChange({ height: value });
              }
            }}
          />
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
          FPS
          <input
            aria-label="Presentation frame rate"
            type="number"
            min={1}
            max={120}
            className={`${fieldClass} w-20`}
            value={presentation.fps}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              if (Number.isInteger(value) && value >= 1 && value <= 120) {
                onChange({ fps: value });
              }
            }}
          />
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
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
      </div>
      <p className="text-xs text-neutral-500">
        Output stage only: the application keeps its own viewport, so a different aspect ratio
        letterboxes rather than reflows the app.
      </p>
    </div>
  );
}
