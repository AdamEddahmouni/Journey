import { describe, expect, it } from 'vitest';
import {
  DEVICE_PRESETS,
  devicePreset,
  devicePresetFor,
  parsePresentationDevice,
  parseProject,
  projectJsonSchema,
  safeParseProject,
} from './index.js';

const baseProject = {
  schemaVersion: 1,
  name: 'Device project',
  target: { url: 'http://localhost:3000' },
  presentation: {
    width: 1_080,
    height: 1_920,
    fps: 30,
    theme: 'dark',
    motion: 'smooth',
  },
  steps: [{ id: 'step-001', action: 'wait', durationMs: 100 }],
};

describe('device presets', () => {
  it('exposes distinct phone and tablet presets with even portrait stages', () => {
    expect(DEVICE_PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(DEVICE_PRESETS.map((preset) => preset.id)).size).toBe(DEVICE_PRESETS.length);
    for (const preset of DEVICE_PRESETS) {
      expect(preset.isMobile).toBe(true);
      expect(preset.hasTouch).toBe(true);
      expect(preset.viewport.width).toBeLessThan(preset.viewport.height);
      expect(preset.deviceScaleFactor).toBeGreaterThanOrEqual(2);
      expect(preset.stage.width % 2).toBe(0);
      expect(preset.stage.height % 2).toBe(0);
      expect(preset.stage.height).toBeGreaterThan(preset.stage.width);
      expect(devicePreset(preset.id)).toEqual(preset);
    }
    expect(DEVICE_PRESETS.map((preset) => preset.id)).toContain('iphone-15');
    expect(DEVICE_PRESETS.map((preset) => preset.id)).toContain('pixel-8');
    expect(devicePreset('unknown')).toBeNull();
  });

  it('accepts an additive presentation.device object and leaves other projects unchanged', () => {
    const withDevice = parseProject({
      ...baseProject,
      presentation: { ...baseProject.presentation, device: { preset: 'iphone-15', frame: true } },
    });
    expect(withDevice.presentation.device).toEqual({ preset: 'iphone-15', frame: true });
    expect(devicePresetFor(withDevice.presentation.device)?.viewport).toEqual({
      width: 393,
      height: 852,
    });

    const withoutDevice = parseProject(baseProject);
    expect(withoutDevice.presentation.device).toBeUndefined();
    expect(devicePresetFor(withoutDevice.presentation.device)).toBeNull();
  });

  it('rejects unknown presets, non-boolean frames and stray keys', () => {
    expect(safeParseProject(baseProject).success).toBe(true);
    expect(
      safeParseProject({
        ...baseProject,
        presentation: { ...baseProject.presentation, device: { preset: 'iphone-99' } },
      }).success,
    ).toBe(false);
    expect(
      safeParseProject({
        ...baseProject,
        presentation: {
          ...baseProject.presentation,
          device: { preset: 'iphone-15', frame: 'yes' },
        },
      }).success,
    ).toBe(false);
    expect(() => parsePresentationDevice({ preset: 'pixel-8' })).not.toThrow();
    expect(() => parsePresentationDevice(null)).toThrow();
  });

  it('exports the optional device field in the generated JSON Schema', () => {
    const schema = projectJsonSchema(1) as {
      properties?: {
        presentation?: {
          properties?: {
            device?: { properties?: Record<string, unknown> };
          };
        };
      };
    };
    expect(schema.properties?.presentation?.properties?.device?.properties).toMatchObject({
      preset: expect.anything(),
      frame: expect.anything(),
    });
  });
});
