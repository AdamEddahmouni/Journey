import { describe, expect, it } from 'vitest';
import { MINIMUM_NODE_VERSION, supportsNodeVersion } from './doctor.js';

describe('Node.js support floor', () => {
  it('declares 22.13 as the minimum', () => {
    expect(MINIMUM_NODE_VERSION).toBe('22.13');
  });

  it('rejects versions below the floor', () => {
    expect(supportsNodeVersion('22.12.0')).toBe(false);
    expect(supportsNodeVersion('22.0.0')).toBe(false);
    expect(supportsNodeVersion('21.7.3')).toBe(false);
    expect(supportsNodeVersion('20.19.0')).toBe(false);
  });

  it('rejects odd-numbered Current lines that are not LTS', () => {
    expect(supportsNodeVersion('23.11.1')).toBe(false);
    expect(supportsNodeVersion('25.8.2')).toBe(false);
    expect(supportsNodeVersion('27.0.0')).toBe(false);
  });

  it('accepts the floor and every newer LTS line', () => {
    expect(supportsNodeVersion('22.13.0')).toBe(true);
    expect(supportsNodeVersion('22.23.5')).toBe(true);
    expect(supportsNodeVersion('v24.0.0')).toBe(true);
    expect(supportsNodeVersion('26.15.0')).toBe(true);
  });
});
