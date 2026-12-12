import { describe, expect, it } from 'vitest';
import { diskBudgetError, MIN_FREE_DISK_BYTES } from './index.js';

/**
 * Storage limits are a safety floor, not a recording-length limit: below it
 * the capture must fail clearly instead of filling the volume.
 */
describe('capture storage budget', () => {
  it('never blocks when the volume cannot be read', () => {
    expect(diskBudgetError(null)).toBeNull();
  });

  it('allows a volume with room to spare', () => {
    expect(diskBudgetError(MIN_FREE_DISK_BYTES)).toBeNull();
    expect(diskBudgetError(MIN_FREE_DISK_BYTES * 10)).toBeNull();
  });

  it('stops the capture below the floor and reports the actual free space', () => {
    const error = diskBudgetError(100 * 1024 * 1024);
    expect(error?.message).toContain('stopped storing frames');
    expect(error?.message).toContain('100 MB');
  });
});
