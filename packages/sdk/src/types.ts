import type {
  AcceptBaselineResult,
  ApplyRepairResult,
  BaselineReviewLog,
  BatchReport,
  BatchWatchChange,
  DiscoveryResult,
  DriftBaseline,
  DriftComparison,
  DriftMask,
  DriftMetadataInput,
  DriftRepairProposal,
  DriftStepOutcome,
  DriftThresholds,
  ExportCacheOptions,
  ExportQuality,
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
  RunFailureContext,
  RunManifest,
  ThemeName,
  VideoFormat,
} from '@journey/core';
import type { JourneyProject, JourneyStep, PresentationPreset } from '@journey/protocol';
import type { SdkEventListener } from './events.js';

/** Semantic version of this public SDK surface. Breaking changes bump it. */
export const SDK_API_VERSION = 1 as const;

export interface JourneyOptions {
  /** Default output directory for record operations that omit `outputDir`. */
  runsDir?: string | undefined;
  /** Default baseline directory for drift operations that omit `baselineDir`. */
  baselineDir?: string | undefined;
}

export interface SdkProjectSchemaIssue {
  path: string;
  message: string;
}

export interface ProjectValidationResult {
  valid: boolean;
  project: JourneyProject | null;
  schemaIssues: SdkProjectSchemaIssue[];
  issues: PlanValidationIssue[];
}

export interface SdkValidateProjectOptions {
  allowConsequentialActions?: boolean | undefined;
  approvedOrigins?: ReadonlySet<string> | undefined;
  maxDurationMs?: number | undefined;
  maxSteps?: number | undefined;
}

export interface SdkPlanRequest {
  url: string;
  goal?: string | undefined;
  /** Deterministic automatic planning (default) or explicit manual steps. */
  mode?: 'automatic' | 'manual' | undefined;
  manualSteps?: JourneyStep[] | undefined;
  /** Reuse discovery the caller already obtained. */
  discovery?: DiscoveryResult | undefined;
  exclude?: string[] | undefined;
  maxSteps?: number | undefined;
  targetDurationMs?: number | undefined;
  explorerTimeoutMs?: number | undefined;
  explorerMaxPages?: number | undefined;
  explorerMaxDepth?: number | undefined;
  noSideEffects?: boolean | undefined;
  allowRequests?: readonly string[] | undefined;
  /** Authorized local session state file; never copied into a project or manifest. */
  storageState?: string | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkPlanResult {
  result: PlanResult;
  /** True when AI providers are not part of this SDK surface. Always false. */
  modelFree: true;
}

export interface SdkRecordOptions {
  /** Overrides the client's `runsDir`. */
  outputDir?: string | undefined;
  headed?: boolean | undefined;
  theme?: ThemeName | undefined;
  pace?: Pace | undefined;
  preset?: PresentationPreset | undefined;
  viewport?: RecordingViewport | undefined;
  deviceScaleFactor?: number | undefined;
  allowConsequentialActions?: boolean | undefined;
  noSideEffects?: boolean | undefined;
  allowRequests?: readonly string[] | undefined;
  /** Authorized local session state file; never copied into a project or manifest. */
  storageState?: string | undefined;
  skipExport?: boolean | undefined;
  appRevision?: string | undefined;
  fixtureSeed?: string | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkExportOptions {
  outputPath?: string | undefined;
  format?: VideoFormat | undefined;
  quality?: ExportQuality | undefined;
  gifPalette?: 'auto' | 'single-pass' | 'two-pass' | undefined;
  theme?: ThemeName | undefined;
  fps?: number | undefined;
  stage?: { width: number; height: number } | undefined;
  pace?: Pace | undefined;
  motion?: 'smooth' | 'none' | undefined;
  cache?: boolean | ExportCacheOptions | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: SdkEventListener | undefined;
  onCache?: ((hit: boolean) => void) | undefined;
  onTimings?: ((timings: ExportTimings) => void) | undefined;
}

export interface SdkExportResult {
  outputPath: string;
  format: VideoFormat;
  cacheHit: boolean | null;
  timings?: ExportTimings;
}

export interface SdkFailureContext {
  stage: RunFailureContext['stage'];
  step?: RunFailureContext['step'];
  dispatchUncertain?: boolean | undefined;
  cancelled?: boolean | undefined;
  priorInteractions?: boolean | undefined;
}

export interface SdkBatchApi {
  /** Resolve and validate a batch config without recording. */
  loadConfig(configPath: string): LoadedBatchConfig;
  /** Record every item in a batch config with bounded concurrency. */
  record(configPath: string, options?: SdkBatchRecordOptions): Promise<SdkBatchResult>;
}

export interface SdkBatchRecordOptions {
  concurrency?: number | undefined;
  skipExport?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkBatchResult {
  config: LoadedBatchConfig;
  report: BatchReport<RecordResult>;
}

export interface SdkWatchCycleInfo {
  cycle: number;
  reason: string;
  startedAt: string;
  change: BatchWatchChange | null;
}

export interface SdkWatchOptions {
  configPath: string;
  debounceMs?: number | undefined;
  concurrency?: number | undefined;
  skipExport?: boolean | undefined;
  /**
   * Extra application files or directories to watch. They are resolved from
   * the current working directory and must not overlap recording outputs.
   */
  watchPaths?: readonly string[] | undefined;
  /** Run one initial cycle after the watchers are installed. Defaults to true. */
  runOnStart?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: SdkEventListener | undefined;
  onCycleStart?: ((info: SdkWatchCycleInfo) => void) | undefined;
  onCycleComplete?:
    ((info: SdkWatchCycleInfo & { report: BatchReport<RecordResult> }) => void) | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

export interface SdkWatcher {
  /** Close watchers, abort the active cycle and wait for its cleanup. */
  close(): Promise<void>;
  watchedDirectories(): string[];
  readonly closed: boolean;
  readonly cycleCount: number;
}

export interface SdkDriftBaselineCreateOptions {
  baselineDir?: string | undefined;
  metadata?: DriftMetadataInput | undefined;
  masks?: readonly DriftMask[] | undefined;
  maxMaskedAreaRatio?: number | undefined;
  now?: Date | undefined;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkDriftBaselineResult {
  baseline: DriftBaseline;
  baselineDir: string;
}

export interface SdkDriftCompareOptions {
  baselineDir?: string | undefined;
  metadata?: DriftMetadataInput | undefined;
  masks?: readonly DriftMask[] | undefined;
  outcomes?: readonly DriftStepOutcome[] | undefined;
  thresholds?: Partial<DriftThresholds> | undefined;
  maxMaskedAreaRatio?: number | undefined;
  rerunCommand?: string | undefined;
  now?: Date | undefined;
  /** Write a self-contained local HTML report (with assets) into this directory. */
  reportDir?: string | undefined;
  generateOverlay?: boolean | undefined;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkDriftCompareResult {
  comparison: DriftComparison;
  baselineDir: string;
  reportPath: string | null;
}

export interface SdkDriftAcceptOptions extends Omit<
  SdkDriftCompareOptions,
  'reportDir' | 'generateOverlay'
> {
  reviewer: string;
  note?: string | undefined;
  allowEnvironmentMismatch?: boolean | undefined;
  /** Explicit confirmation for replacing the reviewed baseline. */
  confirmReplace: true;
}

export interface SdkDriftRollbackOptions {
  baselineDir?: string | undefined;
  reviewer?: string | undefined;
  note?: string | undefined;
  now?: Date | undefined;
  onEvent?: SdkEventListener | undefined;
  /** Explicit confirmation for restoring the previous baseline. */
  confirmRollback: true;
}

export interface SdkRepairProposalOptions {
  stepId: string;
  target?: unknown;
  url?: string | undefined;
  reason?: string | undefined;
  observedFailure?: DriftStepOutcome | null | undefined;
  now?: Date | undefined;
}

export interface SdkRepairApplyOptions extends SdkRepairProposalOptions {
  outPath: string;
  reviewer?: string | undefined;
  /** Explicit confirmation for writing the repaired project. */
  confirmWrite: true;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkRegenerationPlanOptions {
  sourceRunDir: string;
  project?: unknown;
  projectPath?: string | undefined;
  affectedStepIds?: readonly string[] | undefined;
  sessionState?: boolean | undefined;
}

export interface SdkRegenerateOptions {
  sourceRunDir: string;
  project?: unknown;
  projectPath?: string | undefined;
  outDir: string;
  affectedStepIds?: readonly string[] | undefined;
  sessionState?: boolean | undefined;
  appRevision?: string | undefined;
  replace?: boolean | undefined;
  /** Required when `replace` is true. */
  confirmReplace?: boolean | undefined;
  planOnly?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: SdkEventListener | undefined;
}

export interface SdkDriftApi {
  createBaseline(
    runDir: string,
    options?: SdkDriftBaselineCreateOptions,
  ): Promise<SdkDriftBaselineResult>;
  readBaseline(baselineDir?: string): DriftBaseline;
  history(baselineDir?: string): BaselineReviewLog;
  compare(runDir: string, options?: SdkDriftCompareOptions): Promise<SdkDriftCompareResult>;
  accept(runDir: string, options: SdkDriftAcceptOptions): Promise<AcceptBaselineResult>;
  rollback(options: SdkDriftRollbackOptions): Promise<RollbackBaselineResult>;
  /** Build a reviewed repair proposal without writing a file. */
  previewRepair(projectInput: unknown, options: SdkRepairProposalOptions): DriftRepairProposal;
  /** Apply a repair to an explicit output path. Never applies implicitly. */
  applyRepair(projectPath: string, options: SdkRepairApplyOptions): ApplyRepairResult;
  /** Build a deterministic selective-regeneration plan without recording. */
  planRegeneration(options: SdkRegenerationPlanOptions): RegenerationPlan;
  regenerate(options: SdkRegenerateOptions): Promise<RegenerateSelectivelyResult>;
}

export interface SdkCapabilities {
  apiVersion: typeof SDK_API_VERSION;
  coreVersion: string;
  protocol: {
    browserSchemaVersion: number;
    desktopSchemaVersion: number;
    actionNames: readonly string[];
  };
  runtime: {
    node: string;
    nodeSupported: boolean;
    minimumNodeVersion: string;
    supportedNodeRange: string;
    platform: NodeJS.Platform;
    arch: string;
  };
  operations: {
    planning: {
      modes: readonly ['automatic', 'manual'];
      modelFree: true;
      aiProviders: false;
    };
    validation: true;
    recording: {
      browserCapture: true;
      presets: readonly PresentationPreset[];
      maxBatchConcurrency: number;
    };
    export: {
      formats: readonly VideoFormat[];
      themes: readonly ThemeName[];
    };
    failureDiagnostics: true;
    drift: {
      baseline: true;
      reviewHistory: true;
      compare: true;
      repairPreview: true;
      repairApply: true;
      regenerationPlan: true;
      selectiveRegeneration: true;
    };
    batch: {
      record: true;
      watch: true;
    };
  };
  safety: {
    browserRunsAcceptSchemaV1Only: true;
    approvedOriginContainment: true;
    consequentialActionsBlockedByDefault: true;
    noSideEffectsGuard: 'opt-in';
    sessionState: 'local-secret-never-stored-in-project';
    rawBrowserControl: false;
    shellAccess: false;
    credentialsHandling: false;
    modelProviders: false;
  };
  environment: {
    chromium: {
      available: boolean;
      hint: string;
    };
  };
}

/** Typed results for the documented SDK operations. */
export interface SdkOperationResults {
  capabilities: SdkCapabilities;
  validation: ProjectValidationResult;
  plan: SdkPlanResult;
  record: RecordResult;
  export: SdkExportResult;
  batch: SdkBatchResult;
  driftBaseline: SdkDriftBaselineResult;
  driftCompare: SdkDriftCompareResult;
  driftRegenerate: RegenerateSelectivelyResult;
  recovery: RecoveryPlan;
}

/** Look up the result type of one SDK operation by name. */
export type SdkResultFor<K extends keyof SdkOperationResults> = SdkOperationResults[K];

export interface Journey {
  readonly apiVersion: typeof SDK_API_VERSION;
  capabilities(): SdkCapabilities;
  /** Validate a project object against the browser schema and semantic rules. */
  validateProject(input: unknown, options?: SdkValidateProjectOptions): ProjectValidationResult;
  /** Read and validate a project file against the browser schema and semantic rules. */
  validateProjectFile(path: string, options?: SdkValidateProjectOptions): ProjectValidationResult;
  /** Plan deterministically or validate explicit manual steps. No AI providers. */
  plan(request: SdkPlanRequest): Promise<SdkPlanResult>;
  /** Record and optionally export a browser schemaVersion 1 project object or file. */
  record(projectInput: JourneyProject | string, options?: SdkRecordOptions): Promise<RecordResult>;
  /** Re-compose an existing run from its stored frames and timeline. */
  exportRun(runDir: string, options?: SdkExportOptions): Promise<SdkExportResult>;
  /** List bounded run manifests in an output directory (newest first). */
  listRuns(outputDir: string): RunManifest[];
  /** Classify a thrown failure with the engine's structured, redacted diagnostics. */
  describeFailure(error: unknown, context: SdkFailureContext): RunFailure;
  /** Derive safe recovery choices for a structured failure. */
  planRecovery(failure: RunFailure): RecoveryPlan;
  readonly batch: SdkBatchApi;
  watch(options: SdkWatchOptions): SdkWatcher;
  readonly drift: SdkDriftApi;
}
