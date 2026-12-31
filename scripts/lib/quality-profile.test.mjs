import { describe, expect, it, vi } from 'vitest';

import { qualityMotionProfile } from './quality-profile.mjs';

describe('quality script motion profile', () => {
  it('forwards the project motion and cursor pacing', () => {
    const call = vi.fn((...args) => args);
    expect(qualityMotionProfile(call, { motion: 'smooth', pacing: 'deliberate' })).toEqual([
      'normal',
      'smooth',
      'deliberate',
    ]);
  });

  it('falls back to smooth motion when no project or motion is available', () => {
    const call = vi.fn((...args) => args);
    expect(qualityMotionProfile(call, null)).toEqual(['normal', 'smooth', undefined]);
    expect(qualityMotionProfile(call, {})).toEqual(['normal', 'smooth', undefined]);
  });
});
