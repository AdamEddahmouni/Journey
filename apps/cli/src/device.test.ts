import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { DEVICE_PRESETS, parseProject } from '@journey/protocol';
import { applyDeviceOptions, registerDeviceCommand } from './device.js';
import { CliUsageError, type CliRuntime } from './ci.js';

const project = parseProject({
  schemaVersion: 1,
  name: 'Device test',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1_920, height: 1_080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [{ id: 'step-001', action: 'wait', durationMs: 100 }],
});

describe('device CLI options', () => {
  it('returns the project unchanged without device options', () => {
    expect(applyDeviceOptions(project, {})).toBe(project);
  });

  it('applies a preset viewport metadata and portrait stage without mutating input', () => {
    const next = applyDeviceOptions(project, { device: 'iphone-15' });
    expect(next.presentation.device).toEqual({ preset: 'iphone-15' });
    expect(next.presentation.width).toBe(1_080);
    expect(next.presentation.height).toBe(1_920);
    expect(project.presentation.device).toBeUndefined();
    expect(project.presentation.width).toBe(1_920);
  });

  it('toggles the device frame while keeping an existing preset', () => {
    const withDevice = applyDeviceOptions(project, { device: 'pixel-8' });
    const framed = applyDeviceOptions(withDevice, { deviceFrame: true });
    expect(framed.presentation.device).toEqual({ preset: 'pixel-8', frame: true });
    const unframed = applyDeviceOptions(framed, { deviceFrame: false });
    expect(unframed.presentation.device).toEqual({ preset: 'pixel-8', frame: false });
  });

  it('rejects unknown presets and a frame without a device', () => {
    expect(() => applyDeviceOptions(project, { device: 'unknown' })).toThrow(CliUsageError);
    expect(() => applyDeviceOptions(project, { deviceFrame: true })).toThrow(
      /needs a device preset/,
    );
  });

  it('registers a device list command that reports presets', async () => {
    const info: string[] = [];
    const reports: Array<{ command: string; outcome: unknown }> = [];
    const runtime: CliRuntime = {
      ci: false,
      interactive: false,
      info: (message) => info.push(message),
      progress: () => {},
      report: (command, outcome) => reports.push({ command, outcome }),
    };
    const program = new Command();
    registerDeviceCommand(program, runtime);
    await program.parseAsync(['node', 'journey', 'device', 'list']);
    expect(info.join('\n')).toContain('iphone-15');
    expect(info.join('\n')).toContain('1080x1920');
    expect(reports).toHaveLength(1);
    expect(reports[0]?.command).toBe('device list');
    expect(DEVICE_PRESETS.length).toBeGreaterThanOrEqual(3);
  });
});
