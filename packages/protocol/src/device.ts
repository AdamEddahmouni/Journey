import { z } from 'zod';

/**
 * Mobile device emulation presets for browser recording.
 *
 * A preset is additive metadata on a project's presentation: it changes the
 * browser viewport, touch support and device pixel ratio for recording, and
 * names a recommended output stage that suits the device orientation. Projects
 * without a preset keep the 1920x1080 desktop viewport unchanged.
 */
export const DEVICE_PRESET_IDS = ['iphone-15', 'pixel-8', 'ipad-mini'] as const;

export type DevicePresetId = (typeof DEVICE_PRESET_IDS)[number];

export interface DevicePreset {
  id: DevicePresetId;
  label: string;
  /** Browser viewport in CSS pixels. */
  viewport: { width: number; height: number };
  /** Emulated device pixel ratio passed to the browser context. */
  deviceScaleFactor: number;
  /** Whether the page reports a mobile viewport and pointer. */
  isMobile: boolean;
  /** Whether the browser exposes touch events. */
  hasTouch: boolean;
  /** Recommended output stage in pixels, matching the 9:16 short-video shape. */
  stage: { width: number; height: number };
}

export const DEVICE_PRESETS: readonly DevicePreset[] = [
  {
    id: 'iphone-15',
    label: 'iPhone 15',
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    stage: { width: 1_080, height: 1_920 },
  },
  {
    id: 'pixel-8',
    label: 'Pixel 8',
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    stage: { width: 1_080, height: 1_920 },
  },
  {
    id: 'ipad-mini',
    label: 'iPad mini',
    viewport: { width: 744, height: 1_133 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    stage: { width: 1_080, height: 1_640 },
  },
];

/** Look up a device preset by id; null when the id is unknown. */
export function devicePreset(id: string): DevicePreset | null {
  return DEVICE_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** Presentation device selection. `frame` is an optional drawn device bezel. */
export const deviceSchema = z.object({
  preset: z.enum(DEVICE_PRESET_IDS),
  frame: z.boolean().optional(),
});

export type PresentationDevice = z.infer<typeof deviceSchema>;

/** The preset for a presentation device selection, or null when unset/unknown. */
export function devicePresetFor(device: PresentationDevice | undefined): DevicePreset | null {
  return device === undefined ? null : devicePreset(device.preset);
}

/** Parse an untrusted device selection. */
export function parsePresentationDevice(input: unknown): PresentationDevice {
  return deviceSchema.parse(input);
}
