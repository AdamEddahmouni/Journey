import type { JourneyProject } from '@journey/protocol';
import {
  NAMED_EXPORT_PRESETS,
  resolveNamedExportPreset,
  type ExportFormat,
  type NamedExportPreset,
} from '@/lib/export-presets';

const fieldClass =
  'min-h-9 w-full rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';

/**
 * One control that picks a named stage + export format pair. It owns no state:
 * applying a preset updates the project presentation through the editor's
 * normal undoable path and updates the Studio export format used for runs.
 */
export function ExportPresetPicker({
  presentation,
  format,
  nativeCapture = true,
  onApply,
}: {
  presentation: JourneyProject['presentation'];
  format: ExportFormat;
  nativeCapture?: boolean | undefined;
  onApply: (preset: NamedExportPreset) => void;
}) {
  const active = resolveNamedExportPreset(presentation, format);
  return (
    <div className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 flex-1 gap-1 text-xs text-muted sm:max-w-sm">
          Named export preset
          <select
            aria-label="Named export preset"
            className={fieldClass}
            value={active?.id ?? ''}
            onChange={(event) => {
              const preset = NAMED_EXPORT_PRESETS.find(
                (candidate) => candidate.id === event.target.value,
              );
              if (preset) onApply(preset);
            }}
          >
            <option value="">Custom stage and format</option>
            {NAMED_EXPORT_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <p className="min-w-0 flex-1 text-xs text-muted">
          {active
            ? active.description
            : `Custom: ${presentation.width}×${presentation.height}, ${format.toUpperCase()}. Pick a named preset to set the stage shape and export container together.`}
        </p>
      </div>
      <p className="text-[11px] leading-snug text-muted">
        {nativeCapture
          ? 'Presets with a native viewport record the browser at that shape; draft and GIF presets use the 1920×1080 capture scaled into the stage.'
          : 'Desktop projects map recorded frames into the chosen stage; no browser viewport is recorded.'}
      </p>
    </div>
  );
}
