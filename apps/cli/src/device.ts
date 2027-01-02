import {
  DEVICE_PRESETS,
  devicePreset,
  projectSchema,
  type DevicePreset,
  type JourneyProject,
  type PresentationDevice,
} from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

/** Options shared by recording commands that can emulate a device. */
export interface DeviceCliOptions {
  device?: string | undefined;
  /** Commander maps `--device-frame` to true and its absence to undefined. */
  deviceFrame?: boolean | undefined;
}

/** Add the mobile device options to a recording command. */
export function addDeviceOptions(command: Command): Command {
  return command
    .option(
      '--device <preset>',
      `emulate a device viewport and set its portrait stage (${DEVICE_PRESETS.map((preset) => preset.id).join(', ')})`,
    )
    .option('--device-frame', 'draw a device bezel around the recording');
}

/** The built-in device presets, in display order. */
export function listDevicePresets(): readonly DevicePreset[] {
  return DEVICE_PRESETS;
}

/**
 * Apply `--device` / `--device-frame` to a validated project without mutating
 * the input. With no device options the project is returned unchanged.
 */
export function applyDeviceOptions(
  project: JourneyProject,
  options: DeviceCliOptions,
): JourneyProject {
  if (options.device === undefined && options.deviceFrame === undefined) return project;

  let presetId = project.presentation.device?.preset;
  if (options.device !== undefined) {
    const requested = devicePreset(options.device);
    if (!requested) {
      throw new CliUsageError(
        `Unknown device preset "${options.device}". Use ${DEVICE_PRESETS.map((preset) => preset.id).join(', ')}.`,
      );
    }
    presetId = requested.id;
  }
  if (presetId === undefined) {
    throw new CliUsageError(
      '--device-frame needs a device preset; pass --device <preset> or set presentation.device in the project.',
    );
  }
  const preset = devicePreset(presetId);
  if (!preset) {
    throw new CliUsageError(`Unknown device preset "${presetId}".`);
  }

  const frame = options.deviceFrame ?? project.presentation.device?.frame;
  const device: PresentationDevice = {
    preset: preset.id,
    ...(frame === undefined ? {} : { frame }),
  };
  return projectSchema.parse({
    ...project,
    presentation: {
      ...project.presentation,
      device,
      ...(options.device === undefined
        ? {}
        : { width: preset.stage.width, height: preset.stage.height }),
    },
  });
}

/** `journey device list`: show the built-in mobile emulation presets. */
export function registerDeviceCommand(program: Command, runtime: CliRuntime): void {
  const device = program
    .command('device')
    .description('Inspect mobile device emulation presets for recording');

  device
    .command('list')
    .description('List mobile device presets and their viewports and stages')
    .action(() => {
      for (const preset of DEVICE_PRESETS) {
        runtime.info(
          `${preset.id.padEnd(10)} ${preset.viewport.width}x${preset.viewport.height} @${preset.deviceScaleFactor}x  stage ${preset.stage.width}x${preset.stage.height}  touch`,
        );
      }
      runtime.report('device list', {
        ok: true,
        result: { presets: DEVICE_PRESETS },
      });
    });
}
