/**
 * Recording option snapshots and the fresh-replay policy.
 *
 * A failed run records the effective recording options in its manifest so a
 * later retry can reproduce safe presentation settings. The snapshot is local
 * run metadata: it never stores secrets, session-state paths or request
 * allowlist entries, only bounded values and booleans that say whether a
 * sensitive option was used.
 *
 * Fresh replay is a new run, never a checkpoint continuation. Safe options are
 * inherited; authorization for consequential actions and other security
 * sensitive inputs is reset and needs an explicit renewed grant in the retry
 * request. Output paths are never inherited or accepted: every replay creates
 * a fresh run directory under the caller's authorized runs root and uses the
 * fixed `demo.mp4` output name chosen by the engine.
 */
import { z } from 'zod';
import type { ThemeName } from '../capture/compositor.js';
import type { Pace } from '../motion/index.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';

export const MIN_RECORDING_VIEWPORT_WIDTH = 320;
export const MAX_RECORDING_VIEWPORT_WIDTH = 8_192;
export const MIN_RECORDING_VIEWPORT_HEIGHT = 240;
export const MAX_RECORDING_VIEWPORT_HEIGHT = 8_192;
export const DEFAULT_RECORDING_DEVICE_SCALE_FACTOR = 2;
export const MIN_RECORDING_DEVICE_SCALE_FACTOR = 0.5;
export const MAX_RECORDING_DEVICE_SCALE_FACTOR = 4;
/** Recording always produces MP4; output file names are engine-controlled. */
export const RECORDING_OUTPUT_FORMAT = 'mp4';
export const RECORDING_OUTPUT_FILE = 'demo.mp4';

export const recordingViewportSchema = z
  .object({
    width: z.number().int().min(MIN_RECORDING_VIEWPORT_WIDTH).max(MAX_RECORDING_VIEWPORT_WIDTH),
    height: z.number().int().min(MIN_RECORDING_VIEWPORT_HEIGHT).max(MAX_RECORDING_VIEWPORT_HEIGHT),
  })
  .strict();
export type RecordingViewport = z.infer<typeof recordingViewportSchema>;

export const recordingDeviceScaleFactorSchema = z
  .number()
  .finite()
  .min(MIN_RECORDING_DEVICE_SCALE_FACTOR)
  .max(MAX_RECORDING_DEVICE_SCALE_FACTOR);

/**
 * Stored effective options. Strict validation rejects any extra field, so a
 * crafted or newer snapshot can never inject a path or an unknown permission.
 */
export const recordingOptionsSnapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    /** Effective theme used for the recording stage and video. */
    theme: z.enum(['light', 'dark']),
    /** Effective pace used by the Actor and motion profile. */
    pace: z.enum(['fast', 'normal', 'slow']),
    /** Whether the original run showed a visible browser window. */
    headed: z.boolean(),
    viewport: recordingViewportSchema,
    deviceScaleFactor: recordingDeviceScaleFactorSchema,
    guard: z
      .object({
        /** The opt-in no-side-effects guard was enabled. */
        noSideEffects: z.boolean(),
      })
      .strict(),
    output: z
      .object({
        /** True for a capture-only run that skipped composition/encoding. */
        skipExport: z.boolean(),
        /** Fixed engine format; no filename or path is stored. */
        format: z.literal(RECORDING_OUTPUT_FORMAT),
      })
      .strict(),
    sensitivePermissions: z
      .object({
        /** Marker only. Never inherited; a renewed grant needs confirmation. */
        allowConsequentialActions: z.boolean(),
        /** Marker only. Entries are not stored and are not inherited. */
        allowRequests: z.boolean(),
        /** Marker only. The session-state path/content is never stored. */
        storageState: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type RecordingOptionsSnapshot = z.infer<typeof recordingOptionsSnapshotSchema>;

export interface RecordingOptionsSnapshotInput {
  theme?: ThemeName | undefined;
  pace?: Pace | undefined;
  headed?: boolean | undefined;
  viewport?: RecordingViewport | undefined;
  deviceScaleFactor?: number | undefined;
  noSideEffects?: boolean | undefined;
  allowRequests?: readonly string[] | undefined;
  allowConsequentialActions?: boolean | undefined;
  storageState?: string | undefined;
  skipExport?: boolean | undefined;
}

/**
 * Build the manifest snapshot from effective options. Callers pass normalized
 * values; this function also validates the bounds before they reach storage.
 */
export function createRecordingOptionsSnapshot(
  input: RecordingOptionsSnapshotInput,
  effectiveTheme: ThemeName,
): RecordingOptionsSnapshot {
  return recordingOptionsSnapshotSchema.parse({
    schemaVersion: 1,
    theme: effectiveTheme,
    pace: input.pace ?? 'normal',
    headed: input.headed === true,
    viewport: input.viewport ?? APPLICATION_VIEWPORT,
    deviceScaleFactor: input.deviceScaleFactor ?? DEFAULT_RECORDING_DEVICE_SCALE_FACTOR,
    guard: { noSideEffects: input.noSideEffects === true },
    output: { skipExport: input.skipExport === true, format: RECORDING_OUTPUT_FORMAT },
    sensitivePermissions: {
      allowConsequentialActions: input.allowConsequentialActions === true,
      allowRequests: (input.allowRequests?.length ?? 0) > 0,
      storageState: typeof input.storageState === 'string' && input.storageState.length > 0,
    },
  });
}

/**
 * The explicit fresh-replay policy:
 *
 * - inherited: theme, pace, headed, viewport, deviceScaleFactor, noSideEffects
 *   guard and capture-only output preference;
 * - reset: allowConsequentialActions, allowRequests and storageState;
 * - renewed confirmation required: allowConsequentialActions.
 *
 * Viewport, presentation size and device scaling are safe rendering settings.
 * Stored project dimensions/FPS stay in the stored project itself. Output
 * paths are never inherited: new runs always use a fresh contained directory.
 */
export const FRESH_REPLAY_OPTION_POLICY = {
  inherited: [
    'theme',
    'pace',
    'headed',
    'viewport',
    'deviceScaleFactor',
    'guard.noSideEffects',
    'output.skipExport',
  ],
  reset: ['allowConsequentialActions', 'allowRequests', 'storageState'],
  renewedConfirmationRequired: ['allowConsequentialActions'],
  fixedOutput: { format: RECORDING_OUTPUT_FORMAT, fileName: RECORDING_OUTPUT_FILE },
} as const;

export type FreshReplayPermissionErrorCode =
  'PERMISSION_CONFIRMATION_REQUIRED' | 'INVALID_PERMISSION_RENEWAL';

/** A retry asked for a sensitive permission without a valid renewed grant. */
export class FreshReplayPermissionError extends Error {
  constructor(
    readonly code: FreshReplayPermissionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'FreshReplayPermissionError';
  }
}

/** The request fields that can carry a renewed permission on a retry. */
export interface FreshReplayPermissionRequest {
  allowConsequentialActions?: boolean | undefined;
  confirmRenewedPermissions?: boolean | undefined;
}

/**
 * Validate renewed permission fields. A grant without explicit confirmation
 * is refused; a confirmation without a grant is malformed. Neither can be
 * inherited from the failed run.
 */
export function validateFreshReplayPermissionRequest(request: FreshReplayPermissionRequest): void {
  if (request.allowConsequentialActions === true && request.confirmRenewedPermissions !== true) {
    throw new FreshReplayPermissionError(
      'PERMISSION_CONFIRMATION_REQUIRED',
      'Consequential action permission needs renewed explicit confirmation for this fresh replay. Send allowConsequentialActions: true together with confirmRenewedPermissions: true, or omit both to keep it off.',
    );
  }
  if (request.confirmRenewedPermissions === true && request.allowConsequentialActions !== true) {
    throw new FreshReplayPermissionError(
      'INVALID_PERMISSION_RENEWAL',
      'Renewed permission confirmation requires allowConsequentialActions: true; omit both to keep consequential actions off.',
    );
  }
}

/** Effective safe options passed to the new record job. */
export interface ResolvedFreshReplayOptions {
  /** Undefined for legacy/malformed snapshots: keep the stored project theme. */
  theme?: ThemeName | undefined;
  /** Undefined for legacy/malformed snapshots: use normal pace. */
  pace?: Pace | undefined;
  headed: boolean;
  viewport: RecordingViewport;
  deviceScaleFactor: number;
  noSideEffects: boolean;
  skipExport: boolean;
  /** Effective permission after the policy; never inherited. */
  allowConsequentialActions: boolean;
  /** Human-readable notes about options that were reset or not inherited. */
  warnings: string[];
}

/**
 * Resolve the effective options for a retry/new recording from an untrusted
 * manifest snapshot and the retry request.
 *
 * Legacy manifests have no snapshot: they replay with engine defaults and keep
 * the stored project's own presentation theme/dimensions. A malformed
 * snapshot is treated the same way, never partially trusted.
 */
export function resolveFreshReplayOptions(
  snapshotInput: unknown,
  request: FreshReplayPermissionRequest = {},
): ResolvedFreshReplayOptions {
  validateFreshReplayPermissionRequest(request);
  const parsed = recordingOptionsSnapshotSchema.safeParse(snapshotInput);
  const snapshot = parsed.success ? parsed.data : undefined;
  const warnings: string[] = [];

  const renewConsequential =
    request.allowConsequentialActions === true && request.confirmRenewedPermissions === true;
  if (renewConsequential) {
    warnings.push('Consequential action permission was renewed explicitly for this fresh replay.');
  } else if (snapshot?.sensitivePermissions.allowConsequentialActions === true) {
    warnings.push(
      'Consequential action permission was not carried forward; it stays off unless renewed explicitly for this replay.',
    );
  }
  if (snapshot?.sensitivePermissions.allowRequests === true) {
    warnings.push(
      'The original request allowlist was not carried forward; re-record with the allowlist if the application still needs those requests.',
    );
  }
  if (snapshot?.sensitivePermissions.storageState === true) {
    warnings.push(
      'The original saved session state was not carried forward; sign in or provide session state again for a new recording.',
    );
  }

  return {
    ...(snapshot === undefined ? {} : { theme: snapshot.theme, pace: snapshot.pace }),
    headed: snapshot?.headed ?? false,
    viewport: snapshot?.viewport ?? APPLICATION_VIEWPORT,
    deviceScaleFactor: snapshot?.deviceScaleFactor ?? DEFAULT_RECORDING_DEVICE_SCALE_FACTOR,
    noSideEffects: snapshot?.guard.noSideEffects ?? false,
    skipExport: snapshot?.output.skipExport ?? false,
    allowConsequentialActions: renewConsequential,
    warnings,
  };
}

/** A valid stored snapshot, or null for a missing/malformed value. */
export function readRecordingOptionsSnapshot(value: unknown): RecordingOptionsSnapshot | null {
  const parsed = recordingOptionsSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
