/**
 * Universal target adapter contract (ADR 0011).
 *
 * One contract for live target execution. Browser, desktop and terminal
 * families implement it; the agent loop, policy engine and orchestration call
 * only this contract. Adapters execute validated actions and report results.
 * They never classify risk, decide policy or widen an action.
 */

/** Closed list of the ten contract operations, in ADR order. */
export const TARGET_ADAPTER_OPERATIONS = [
  'capabilities',
  'discover',
  'launchOrAttach',
  'observe',
  'interact',
  'capture',
  'synchronize',
  'verifyState',
  'reset',
  'cleanup',
] as const;

export type TargetAdapterOperation = (typeof TARGET_ADAPTER_OPERATIONS)[number];

/**
 * Platform an adapter drives. `fake` is a deterministic in-memory test adapter;
 * `unsupported` means the adapter cannot drive this platform.
 */
export type TargetPlatform = 'windows' | 'macos' | 'linux' | 'fake' | 'unsupported';

/** Bounded limits an adapter reports; absent means the adapter declares none. */
export interface TargetLimits {
  /** Maximum time one bounded call may take, in milliseconds. */
  actionTimeoutMs?: number;
  /** Maximum bytes returned by `observe`. */
  observationBytes?: number;
  /** Maximum bytes returned by `capture`. */
  captureBytes?: number;
  /** Maximum identities returned by `discover`. */
  discoveryTargets?: number;
}

/** What a target adapter can do. Read-only; calling it has no side effects. */
export interface TargetCapabilities {
  /** Target family name, for example "terminal", "browser" or "desktop". */
  family: string;
  platform: TargetPlatform;
  /**
   * Closed contract operations this adapter implements. Callers fail closed
   * when an operation is unsupported; an adapter never simulates support.
   */
  operations: readonly TargetAdapterOperation[];
  limits?: TargetLimits;
}

/**
 * Cooperative controls for one contract call. A pre-aborted signal returns an
 * `ok: false` result without side effects; an abort during a call stops it when
 * the adapter can do so safely.
 */
export interface TargetCallOptions {
  signal?: AbortSignal;
}

/** One bounded metadata value in a target identity; never a filesystem path or secret. */
export type TargetIdentityValue = string | number | boolean;

/** One candidate target identity. Never contains filesystem paths or secrets. */
export interface TargetIdentity {
  /** Opaque bounded identity used only with the adapter that discovered it. */
  id: string;
  family: string;
  /** Untrusted human-readable label. */
  label?: string;
  /** Bounded family metadata such as window bounds or tab state; never paths or secrets. */
  metadata?: Readonly<Record<string, TargetIdentityValue>>;
}

/**
 * Stable failure code. `unsupported` means the adapter does not implement the
 * operation and refused it without side effects.
 */
export type TargetFailureCode = 'unsupported';

export interface TargetSuccess {
  ok: true;
  detail?: string;
}

export interface TargetFailure {
  ok: false;
  code?: TargetFailureCode;
  detail?: string;
}

/** Result of starting, interacting, synchronizing or resetting a target. */
export type TargetResult = TargetSuccess | TargetFailure;

export interface TargetDiscoverySuccess<
  TIdentity extends TargetIdentity = TargetIdentity,
> extends TargetSuccess {
  targets: readonly TIdentity[];
}

/** Result of listing candidate targets. */
export type TargetDiscoveryResult<TIdentity extends TargetIdentity = TargetIdentity> =
  TargetDiscoverySuccess<TIdentity> | TargetFailure;

export interface TargetObservationSuccess<TObservation = unknown> extends TargetSuccess {
  /** Untrusted, bounded and redacted observation data; shape is family-specific. */
  observation: TObservation;
}

/** Result of reading target state. */
export type TargetObservationResult<TObservation = unknown> =
  TargetObservationSuccess<TObservation> | TargetFailure;

export interface TargetCaptureSuccess<TCapture = unknown> extends TargetSuccess {
  /** Bounded capture data; shape is family-specific. */
  capture: TCapture;
}

/** Result of capturing frames or redacted surface state. */
export type TargetCaptureResult<TCapture = unknown> =
  TargetCaptureSuccess<TCapture> | TargetFailure;

export interface TargetVerificationSuccess extends TargetSuccess {
  /** True when the assertion held; false when the check ran and did not match. */
  verified: boolean;
}

/** Result of checking a precondition or assertion without mutation. */
export type TargetVerificationResult = TargetVerificationSuccess | TargetFailure;

/** Fail-closed result for an operation the adapter does not implement. */
export function unsupportedTargetOperation(operation: TargetAdapterOperation): TargetFailure {
  return {
    ok: false,
    code: 'unsupported',
    detail: `The target adapter does not support the ${operation} operation.`,
  };
}

/**
 * One live target family behind the universal contract. Family-specific
 * payloads stay typed through the generic parameters:
 *
 * - `TAction`: one validated action from the family's closed protocol set.
 * - `TLaunch`: the family's launch or attach input, resolved after policy allows it.
 * - `TCondition`: one bounded literal condition for `synchronize`.
 * - `TAssertion`: one read-only assertion for `verifyState`.
 * - `TObservation`: bounded, redacted observation data returned by `observe`.
 * - `TCapture`: bounded capture data returned by `capture`.
 * - `TIdentity`: bounded candidate identity returned by `discover`.
 */
export interface TargetAdapter<
  TAction = unknown,
  TLaunch = unknown,
  TCondition = unknown,
  TAssertion = unknown,
  TObservation = unknown,
  TCapture = unknown,
  TIdentity extends TargetIdentity = TargetIdentity,
> {
  /** Report supported operations, platform and limits. No side effects. */
  capabilities(): TargetCapabilities;
  /** List candidate targets and bounded identities. Read-only. */
  discover(options?: TargetCallOptions): Promise<TargetDiscoveryResult<TIdentity>>;
  /** Attach to an existing target or start a new one after policy approval. */
  launchOrAttach(target: TLaunch, options?: TargetCallOptions): Promise<TargetResult>;
  /** Read bounded, redacted, untrusted target state. */
  observe(options?: TargetCallOptions): Promise<TargetObservationResult<TObservation>>;
  /** Perform one validated action from the family's closed action set. */
  interact(action: TAction, options?: TargetCallOptions): Promise<TargetResult>;
  /** Capture frames or redacted surface state within bounds. */
  capture(options?: TargetCallOptions): Promise<TargetCaptureResult<TCapture>>;
  /** Wait for one bounded literal condition with a bounded timeout. */
  synchronize(condition: TCondition, options?: TargetCallOptions): Promise<TargetResult>;
  /** Check a precondition or assertion without mutation. */
  verifyState(
    assertion: TAssertion,
    options?: TargetCallOptions,
  ): Promise<TargetVerificationResult>;
  /** Return the target to a declared starting state when supported and allowed. */
  reset(options?: TargetCallOptions): Promise<TargetResult>;
  /** Release handles, connections and owned processes. Always called. */
  cleanup(): Promise<void>;
}
