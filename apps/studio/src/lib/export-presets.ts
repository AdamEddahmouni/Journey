import type { JourneyProject } from '@journey/protocol';

export type ExportFormat = 'mp4' | 'webm' | 'gif';

export interface NamedExportPreset {
  id: string;
  label: string;
  description: string;
  width: number;
  height: number;
  format: ExportFormat;
  /** Native browser capture viewport, when the preset records at this shape. */
  captureViewport?: { width: number; height: number };
}

/**
 * Named export presets bundle the stage shape with the export container the
 * Studio server can actually produce. They stay in the UI layer: selecting one
 * writes ordinary presentation fields through the existing project editor, so
 * undo/redo and validation are shared.
 */
export const NAMED_EXPORT_PRESETS: readonly NamedExportPreset[] = [
  {
    id: 'landscape-1080p-mp4',
    label: 'Landscape 1080p MP4',
    description: '16:9 landscape stage with native 1920×1080 capture, encoded as H.264 MP4.',
    width: 1920,
    height: 1080,
    format: 'mp4',
    captureViewport: { width: 1920, height: 1080 },
  },
  {
    id: 'landscape-1080p-webm',
    label: 'Landscape 1080p WebM',
    description: '16:9 landscape stage with native 1920×1080 capture, encoded as WebM.',
    width: 1920,
    height: 1080,
    format: 'webm',
    captureViewport: { width: 1920, height: 1080 },
  },
  {
    id: 'vertical-1080p-mp4',
    label: 'Vertical 9:16 1080p MP4',
    description:
      'Vertical stage with native 1080×1920 capture for short-form video, encoded as MP4.',
    width: 1080,
    height: 1920,
    format: 'mp4',
    captureViewport: { width: 1080, height: 1920 },
  },
  {
    id: 'square-1080p-mp4',
    label: 'Square 1:1 1080p MP4',
    description: 'Square stage with native 1080×1080 capture, encoded as MP4.',
    width: 1080,
    height: 1080,
    format: 'mp4',
    captureViewport: { width: 1080, height: 1080 },
  },
  {
    id: 'draft-720p-mp4',
    label: 'Draft 720p MP4',
    description: '1280×720 draft stage scaled from the 1920×1080 capture, encoded as MP4.',
    width: 1280,
    height: 720,
    format: 'mp4',
  },
  {
    id: 'gif-960x540',
    label: 'GIF 960×540',
    description: '960×540 looped GIF scaled from the 1920×1080 capture.',
    width: 960,
    height: 540,
    format: 'gif',
  },
];

export function findNamedExportPreset(id: string): NamedExportPreset | undefined {
  return NAMED_EXPORT_PRESETS.find((preset) => preset.id === id);
}

/**
 * Resolve the named preset matching the current stage and export container.
 * The capture viewport is not part of the key: desktop projects and legacy
 * projects can use the same stage and container without a native viewport.
 */
export function resolveNamedExportPreset(
  presentation: Pick<JourneyProject['presentation'], 'width' | 'height'>,
  format: ExportFormat,
): NamedExportPreset | null {
  return (
    NAMED_EXPORT_PRESETS.find(
      (preset) =>
        preset.width === presentation.width &&
        preset.height === presentation.height &&
        preset.format === format,
    ) ?? null
  );
}

/**
 * The presentation patch for a preset. Browser projects adopt the matching
 * native viewport; presets without a native viewport (and desktop projects)
 * clear any stale viewport so capture and stage cannot drift apart.
 */
export function exportPresetPatch(
  preset: NamedExportPreset,
  nativeCapture = true,
): Partial<JourneyProject['presentation']> {
  const captureViewport =
    nativeCapture && preset.captureViewport
      ? { width: preset.captureViewport.width, height: preset.captureViewport.height }
      : undefined;
  return {
    width: preset.width,
    height: preset.height,
    captureViewport,
  };
}
