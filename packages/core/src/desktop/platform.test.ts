import { describe, expect, it } from 'vitest';
import { UnsupportedPlatformError, agentPlatform, createDesktopSurface } from './platform.js';
import { WindowsDesktop } from './windows.js';

describe('agentPlatform', () => {
  it.each([
    ['win32', 'windows'],
    ['darwin', 'macos'],
    ['linux', 'linux'],
  ] as const)('maps %s to %s', (platform, expected) => {
    expect(agentPlatform(platform)).toBe(expected);
  });

  it('refuses a platform the protocol does not name', () => {
    expect(() => agentPlatform('freebsd')).toThrow(UnsupportedPlatformError);
    expect(() => agentPlatform('freebsd')).toThrow(/freebsd/);
  });
});

describe('createDesktopSurface', () => {
  it.each(['darwin', 'linux'] as const)(
    'reports %s as not implemented instead of spawning the Windows helper',
    async (platform) => {
      await expect(createDesktopSurface(platform)).rejects.toThrow(UnsupportedPlatformError);
      await expect(createDesktopSurface(platform)).rejects.toThrow(/not implemented on .+ yet/);
    },
  );

  it('builds the Windows adapter on win32', async () => {
    await expect(createDesktopSurface('win32')).resolves.toBeInstanceOf(WindowsDesktop);
  });
});
