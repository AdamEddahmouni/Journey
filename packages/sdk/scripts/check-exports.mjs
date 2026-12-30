#!/usr/bin/env node
/**
 * Validate the public export boundary of @journey/sdk before it is packed.
 * Checks manifest paths, declaration files, runtime exports and the documented
 * type-only export inventory. Uses only Node built-ins and package outputs.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));

export const RUNTIME_EXPORTS = [
  'ACTION_NAMES',
  'CORE_VERSION',
  'DESKTOP_PROJECT_VERSION',
  'PRESENTATION_PRESETS',
  'RUN_FAILURE_CODES',
  'RUN_FAILURE_STAGES',
  'SCHEMA_VERSION',
  'SDK_API_VERSION',
  'SdkCancelledError',
  'SdkConfirmationError',
  'SdkError',
  'SdkValidationError',
  'VIDEO_FORMATS',
  'createJourney',
  'isSdkError',
  'projectSchema',
].sort();

export const TYPE_EXPORTS = [
  'AcceptBaselineResult',
  'ApplyRepairResult',
  'BaselineReviewLog',
  'BatchReport',
  'BatchWatchChange',
  'DiscoveryResult',
  'DriftBaseline',
  'DriftClassification',
  'DriftCode',
  'DriftComparison',
  'DriftMask',
  'DriftMetadataInput',
  'DriftRepairProposal',
  'DriftStepOutcome',
  'DriftThresholds',
  'ElementTarget',
  'ExportTimings',
  'Journey',
  'JourneyOptions',
  'JourneyProject',
  'JourneyStep',
  'LoadedBatchConfig',
  'Pace',
  'PlanResult',
  'PlanValidationIssue',
  'Presentation',
  'PresentationPreset',
  'ProjectValidationResult',
  'RecoveryPlan',
  'RecordResult',
  'RecordingViewport',
  'RegenerateSelectivelyResult',
  'RegenerationPlan',
  'RollbackBaselineResult',
  'RunFailure',
  'RunFailureCode',
  'RunFailureContext',
  'RunFailureStage',
  'RunManifest',
  'SdkBatchApi',
  'SdkBatchRecordOptions',
  'SdkBatchResult',
  'SdkCapabilities',
  'SdkDriftAcceptOptions',
  'SdkDriftApi',
  'SdkDriftBaselineCreateOptions',
  'SdkDriftBaselineResult',
  'SdkDriftCompareOptions',
  'SdkDriftCompareResult',
  'SdkDriftRollbackOptions',
  'SdkErrorCode',
  'SdkErrorDetails',
  'SdkErrorJSON',
  'SdkErrorOptions',
  'SdkEvent',
  'SdkEventListener',
  'SdkExportOptions',
  'SdkExportResult',
  'SdkFailureContext',
  'SdkOperation',
  'SdkOperationResults',
  'SdkPlanRequest',
  'SdkPlanResult',
  'SdkProjectSchemaIssue',
  'SdkRecordOptions',
  'SdkRegenerateOptions',
  'SdkRegenerationPlanOptions',
  'SdkRepairApplyOptions',
  'SdkRepairProposalOptions',
  'SdkResultFor',
  'SdkValidateProjectOptions',
  'SdkValidationErrorCode',
  'SdkWatchCycleInfo',
  'SdkWatchOptions',
  'SdkWatcher',
  'ThemeName',
  'VideoFormat',
].sort();

function declaredExportNames(source) {
  const names = new Set();
  for (const match of source.matchAll(
    /export\s+(?:type\s+)?\{([\s\S]*?)\}(?:\s+from\s+['"][^'"]+['"])?/g,
  )) {
    for (const part of match[1].split(',')) {
      const cleaned = part.trim().replace(/^type\s+/, '');
      const name = cleaned
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (name) names.add(name);
    }
  }
  for (const match of source.matchAll(
    /export\s+(?:declare\s+)?(?:interface|type|class|const|function|enum)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    names.add(match[1]);
  }
  return names;
}

export async function checkSdkExports() {
  const rootExport = manifest.exports?.['.'];
  if (!rootExport || typeof rootExport !== 'object') {
    throw new Error('@journey/sdk must expose only the root export.');
  }
  if (Object.keys(manifest.exports).join(',') !== '.') {
    throw new Error('Unexpected subpath export in @journey/sdk.');
  }
  const typesPath = join(packageRoot, rootExport.types ?? '');
  const importPath = join(packageRoot, rootExport.import ?? '');
  if (!rootExport.types?.startsWith('./dist/') || !existsSync(typesPath)) {
    throw new Error(`Missing declaration entry: ${rootExport.types ?? '(none)'}`);
  }
  if (!rootExport.import?.startsWith('./dist/') || !existsSync(importPath)) {
    throw new Error(`Missing runtime entry: ${rootExport.import ?? '(none)'}`);
  }
  if (!Array.isArray(manifest.files) || !manifest.files.includes('dist')) {
    throw new Error('Package files must include dist.');
  }
  if (manifest.private !== true) {
    throw new Error(
      '@journey/sdk must keep private:true until publication is explicitly authorized.',
    );
  }
  const declarations = readFileSync(typesPath, 'utf8');
  const declaredTypes = declaredExportNames(declarations);
  const missingTypes = TYPE_EXPORTS.filter((name) => !declaredTypes.has(name));
  if (missingTypes.length > 0) {
    throw new Error(`Declaration entry is missing documented types: ${missingTypes.join(', ')}`);
  }
  const runtime = await import(pathToFileURL(importPath).href);
  const actualRuntime = Object.keys(runtime).sort();
  if (JSON.stringify(actualRuntime) !== JSON.stringify(RUNTIME_EXPORTS)) {
    throw new Error(
      `Runtime export boundary changed.\nExpected: ${RUNTIME_EXPORTS.join(', ')}\nActual: ${actualRuntime.join(', ')}`,
    );
  }
  return {
    ok: true,
    private: true,
    runtimeExports: actualRuntime,
    typeExports: TYPE_EXPORTS,
    types: rootExport.types,
    import: rootExport.import,
    declarationBytes: declarations.length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await checkSdkExports();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
