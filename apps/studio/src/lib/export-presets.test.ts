import { describe, expect, it } from 'vitest';
import {
  NAMED_EXPORT_PRESETS,
  exportPresetPatch,
  findNamedExportPreset,
  resolveNamedExportPreset,
} from './export-presets.js';

describe('named export presets', () => {
  it('defines unique, even-sized presets with valid formats and matching viewports', () => {
    const ids = NAMED_EXPORT_PRESETS.map((preset) => preset.id);
    const labels = NAMED_EXPORT_PRESETS.map((preset) => preset.label);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(labels).size).toBe(labels.length);
    for (const preset of NAMED_EXPORT_PRESETS) {
      expect(preset.id).toMatch(/^[a-z0-9-]+$/);
      expect(['mp4', 'webm', 'gif']).toContain(preset.format);
      expect(preset.width % 2).toBe(0);
      expect(preset.height % 2).toBe(0);
      expect(preset.width).toBeGreaterThanOrEqual(320);
      expect(preset.height).toBeGreaterThanOrEqual(240);
      if (preset.captureViewport) {
        expect(preset.captureViewport).toEqual({ width: preset.width, height: preset.height });
      }
    }
  });

  it('resolves presets by stage size and export format only', () => {
    expect(resolveNamedExportPreset({ width: 1920, height: 1080 }, 'mp4')?.id).toBe(
      'landscape-1080p-mp4',
    );
    expect(resolveNamedExportPreset({ width: 1920, height: 1080 }, 'webm')?.id).toBe(
      'landscape-1080p-webm',
    );
    expect(resolveNamedExportPreset({ width: 1080, height: 1920 }, 'mp4')?.id).toBe(
      'vertical-1080p-mp4',
    );
    expect(resolveNamedExportPreset({ width: 1280, height: 720 }, 'mp4')?.id).toBe(
      'draft-720p-mp4',
    );
    expect(resolveNamedExportPreset({ width: 1080, height: 1920 }, 'webm')).toBeNull();
    expect(resolveNamedExportPreset({ width: 1600, height: 900 }, 'mp4')).toBeNull();
    expect(findNamedExportPreset('square-1080p-mp4')?.format).toBe('mp4');
    expect(findNamedExportPreset('missing')).toBeUndefined();
  });

  it('builds a stage patch with a copied native viewport for browser capture', () => {
    const vertical = findNamedExportPreset('vertical-1080p-mp4')!;
    const patch = exportPresetPatch(vertical, true);
    expect(patch).toEqual({
      width: 1080,
      height: 1920,
      captureViewport: { width: 1080, height: 1920 },
    });
    expect(patch.captureViewport).not.toBe(vertical.captureViewport);
    const draft = findNamedExportPreset('draft-720p-mp4')!;
    expect(exportPresetPatch(draft, true)).toEqual({
      width: 1280,
      height: 720,
      captureViewport: undefined,
    });
    expect(exportPresetPatch(vertical, false).captureViewport).toBeUndefined();
    expect(exportPresetPatch(vertical, false)).toMatchObject({ width: 1080, height: 1920 });
  });
});
