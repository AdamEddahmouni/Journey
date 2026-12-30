/**
 * Journey SDK - a bounded public programmatic interface.
 *
 * Every operation delegates to the shared engine in `@journey/core` and keeps
 * its schema, origin-containment, safety-policy and session-privacy rules.
 * The SDK adds explicit confirmations for state-changing baseline and project
 * operations, typed progress events and cancellation.
 */

export { createJourney } from './client.js';
export {
  SdkCancelledError,
  SdkConfirmationError,
  SdkError,
  SdkValidationError,
  isSdkError,
} from './errors.js';
export type {
  SdkErrorCode,
  SdkErrorDetails,
  SdkErrorJSON,
  SdkErrorOptions,
  SdkValidationErrorCode,
} from './errors.js';
export type { SdkEvent, SdkEventListener, SdkOperation } from './events.js';
export { SDK_API_VERSION } from './types.js';
export type {
  Journey,
  JourneyOptions,
  ProjectValidationResult,
  SdkBatchApi,
  SdkBatchRecordOptions,
  SdkBatchResult,
  SdkCapabilities,
  SdkDriftAcceptOptions,
  SdkDriftApi,
  SdkDriftBaselineCreateOptions,
  SdkDriftBaselineResult,
  SdkDriftCompareOptions,
  SdkDriftCompareResult,
  SdkDriftRollbackOptions,
  SdkExportOptions,
  SdkExportResult,
  SdkFailureContext,
  SdkOperationResults,
  SdkPlanRequest,
  SdkPlanResult,
  SdkProjectSchemaIssue,
  SdkRecordOptions,
  SdkRegenerateOptions,
  SdkRegenerationPlanOptions,
  SdkRepairApplyOptions,
  SdkResultFor,
  SdkRepairProposalOptions,
  SdkValidateProjectOptions,
  SdkWatchCycleInfo,
  SdkWatchOptions,
  SdkWatcher,
} from './types.js';

export {
  ACTION_NAMES,
  DESKTOP_PROJECT_VERSION,
  PRESENTATION_PRESETS,
  SCHEMA_VERSION,
  projectSchema,
} from '@journey/protocol';
export type {
  ElementTarget,
  JourneyProject,
  JourneyStep,
  Presentation,
  PresentationPreset,
} from '@journey/protocol';

export { CORE_VERSION, RUN_FAILURE_CODES, RUN_FAILURE_STAGES, VIDEO_FORMATS } from '@journey/core';
export type {
  AcceptBaselineResult,
  ApplyRepairResult,
  BaselineReviewLog,
  BatchReport,
  BatchWatchChange,
  DiscoveryResult,
  DriftBaseline,
  DriftClassification,
  DriftCode,
  DriftComparison,
  DriftMask,
  DriftMetadataInput,
  DriftRepairProposal,
  DriftStepOutcome,
  DriftThresholds,
  ExportTimings,
  LoadedBatchConfig,
  Pace,
  PlanResult,
  PlanValidationIssue,
  RecoveryPlan,
  RecordResult,
  RecordingViewport,
  RegenerateSelectivelyResult,
  RegenerationPlan,
  RollbackBaselineResult,
  RunFailure,
  RunFailureCode,
  RunFailureContext,
  RunFailureStage,
  RunManifest,
  ThemeName,
  VideoFormat,
} from '@journey/core';
