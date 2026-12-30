import { describe, expect, it } from 'vitest';
import {
  createRecordingOptionsSnapshot,
  FRESH_REPLAY_OPTION_POLICY,
  FreshReplayPermissionError,
  recordingOptionsSnapshotSchema,
  resolveFreshReplayOptions,
  validateFreshReplayPermissionRequest,
} from './options.js';

const snapshot = createRecordingOptionsSnapshot(
  {
    pace: 'fast',
    headed: true,
    viewport: { width: 1_280, height: 720 },
    deviceScaleFactor: 1.5,
    noSideEffects: true,
    allowRequests: ['POST http://127.0.0.1:3000/api/items'],
    allowConsequentialActions: true,
    storageState: '/private/canary-session.json',
    skipExport: true,
  },
  'light',
);

describe('recording option snapshots', () => {
  it('stores normalized safe options and only boolean permission markers', () => {
    expect(snapshot).toEqual({
      schemaVersion: 1,
      theme: 'light',
      pace: 'fast',
      headed: true,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      guard: { noSideEffects: true },
      output: { skipExport: true, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: true,
        allowRequests: true,
        storageState: true,
      },
    });
    const raw = JSON.stringify(snapshot);
    expect(raw).not.toContain('canary-session');
    expect(raw).not.toContain('/api/items');
    expect(raw).not.toContain('outputPath');
  });

  it('defaults to the engine viewport, scale, theme and output policy', () => {
    const defaults = createRecordingOptionsSnapshot({}, 'dark');
    expect(defaults).toMatchObject({
      theme: 'dark',
      pace: 'normal',
      headed: false,
      viewport: { width: 1_920, height: 1_080 },
      deviceScaleFactor: 2,
      guard: { noSideEffects: false },
      output: { skipExport: false, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: false,
        allowRequests: false,
        storageState: false,
      },
    });
  });

  it('rejects invalid bounds and extra output path fields', () => {
    expect(() =>
      createRecordingOptionsSnapshot({ viewport: { width: 10, height: 10 } }, 'dark'),
    ).toThrow();
    expect(() => createRecordingOptionsSnapshot({ deviceScaleFactor: 9 }, 'dark')).toThrow();
    expect(
      recordingOptionsSnapshotSchema.safeParse({
        ...snapshot,
        output: { skipExport: false, format: 'mp4', path: '../escape.mp4' },
      }).success,
    ).toBe(false);
    expect(
      recordingOptionsSnapshotSchema.safeParse({ ...snapshot, schemaVersion: 2 }).success,
    ).toBe(false);
  });
});

describe('fresh replay option policy', () => {
  it('declares inherited, reset and renewed-confirmation policy explicitly', () => {
    expect(FRESH_REPLAY_OPTION_POLICY.inherited).toContain('theme');
    expect(FRESH_REPLAY_OPTION_POLICY.inherited).toContain('pace');
    expect(FRESH_REPLAY_OPTION_POLICY.inherited).toContain('viewport');
    expect(FRESH_REPLAY_OPTION_POLICY.inherited).toContain('deviceScaleFactor');
    expect(FRESH_REPLAY_OPTION_POLICY.inherited).toContain('output.skipExport');
    expect(FRESH_REPLAY_OPTION_POLICY.reset).toEqual([
      'allowConsequentialActions',
      'allowRequests',
      'storageState',
    ]);
    expect(FRESH_REPLAY_OPTION_POLICY.renewedConfirmationRequired).toEqual([
      'allowConsequentialActions',
    ]);
    expect(FRESH_REPLAY_OPTION_POLICY.fixedOutput).toEqual({
      format: 'mp4',
      fileName: 'demo.mp4',
    });
  });

  it('preserves safe options and resets all sensitive permissions by default', () => {
    const resolved = resolveFreshReplayOptions(snapshot);
    expect(resolved).toMatchObject({
      theme: 'light',
      pace: 'fast',
      headed: true,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      noSideEffects: true,
      skipExport: true,
      allowConsequentialActions: false,
    });
    expect(resolved.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Consequential action permission was not carried forward/),
        expect.stringMatching(/request allowlist was not carried forward/),
        expect.stringMatching(/session state was not carried forward/),
      ]),
    );
  });

  it('renews consequential actions only with an explicit grant and confirmation', () => {
    const resolved = resolveFreshReplayOptions(snapshot, {
      allowConsequentialActions: true,
      confirmRenewedPermissions: true,
    });
    expect(resolved.allowConsequentialActions).toBe(true);
    expect(resolved.warnings).toEqual(
      expect.arrayContaining([expect.stringMatching(/renewed explicitly/)]),
    );
    expect(() =>
      validateFreshReplayPermissionRequest({ allowConsequentialActions: true }),
    ).toThrowError(FreshReplayPermissionError);
    expect(() =>
      resolveFreshReplayOptions(snapshot, {
        allowConsequentialActions: true,
        confirmRenewedPermissions: false,
      }),
    ).toThrowError(/renewed explicit confirmation/);
    expect(() =>
      validateFreshReplayPermissionRequest({ confirmRenewedPermissions: true }),
    ).toThrowError(/requires allowConsequentialActions: true/);
  });

  it('falls back to defaults for legacy and malformed snapshots', () => {
    for (const value of [
      undefined,
      null,
      'not-an-object',
      { ...snapshot, output: { skipExport: false, format: 'mp4', path: '/tmp/escape.mp4' } },
      { ...snapshot, deviceScaleFactor: 99 },
    ]) {
      const resolved = resolveFreshReplayOptions(value);
      expect(resolved).toEqual({
        headed: false,
        viewport: { width: 1_920, height: 1_080 },
        deviceScaleFactor: 2,
        noSideEffects: false,
        skipExport: false,
        allowConsequentialActions: false,
        warnings: [],
      });
    }
  });

  it('allows a new explicit grant when the original run had no permission marker', () => {
    const resolved = resolveFreshReplayOptions(undefined, {
      allowConsequentialActions: true,
      confirmRenewedPermissions: true,
    });
    expect(resolved.allowConsequentialActions).toBe(true);
  });
});
