import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkChromium,
  chromiumInstallCommand,
  MINIMUM_NODE_VERSION,
  playwrightCliPath,
  SUPPORTED_NODE_RANGE,
  supportsNodeVersion,
} from './doctor.js';

describe('Node.js support floor', () => {
  it('declares 22.13 as the minimum and the qualified lines', () => {
    expect(MINIMUM_NODE_VERSION).toBe('22.13');
    expect(SUPPORTED_NODE_RANGE).toBe('^22.13.0 || ^24.0.0 || ^26.0.0');
  });

  it('rejects versions below the floor', () => {
    expect(supportsNodeVersion('22.12.0')).toBe(false);
    expect(supportsNodeVersion('22.0.0')).toBe(false);
    expect(supportsNodeVersion('21.7.3')).toBe(false);
    expect(supportsNodeVersion('20.19.0')).toBe(false);
  });

  it('rejects odd-numbered Current lines and unqualified future majors', () => {
    expect(supportsNodeVersion('23.11.1')).toBe(false);
    expect(supportsNodeVersion('25.8.2')).toBe(false);
    expect(supportsNodeVersion('27.0.0')).toBe(false);
    // A new LTS is added to the range only after it is qualified.
    expect(supportsNodeVersion('28.0.0')).toBe(false);
  });

  it('accepts the floor and every newer LTS line', () => {
    expect(supportsNodeVersion('22.13.0')).toBe(true);
    expect(supportsNodeVersion('22.23.5')).toBe(true);
    expect(supportsNodeVersion('v24.0.0')).toBe(true);
    expect(supportsNodeVersion('26.15.0')).toBe(true);
  });
});

describe('Chromium diagnostics', () => {
  it('reports a concrete path and an actionable repair hint', () => {
    const check = checkChromium();
    expect(typeof check.ok).toBe('boolean');
    expect(check.detail.length).toBeGreaterThan(0);
    expect(check.hint).toContain('playwright install chromium');
    expect(check.hint).toContain('journey doctor --fix --apply');
    if (!check.ok) {
      expect(check.hint).not.toMatch(/sudo/i);
    }
  });

  it('resolves the bundled Playwright CLI for a non-elevated install command', () => {
    const cli = playwrightCliPath();
    expect(cli).not.toBeNull();
    expect(existsSync(cli!)).toBe(true);
    const command = chromiumInstallCommand();
    expect(command).not.toBeNull();
    expect(command?.command).toBe(process.execPath);
    expect(command?.args).toEqual([cli, 'install', 'chromium']);
    expect(command?.display).not.toMatch(/sudo/i);
  });
});
