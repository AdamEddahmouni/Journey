import type { ExportQuality, ProbeDiagnostics } from './types.js';

/**
 * Honest, user-readable warnings for a run or export result. Shared by the
 * server (job results) and the UI (run details) so both say the same thing.
 * Warnings name only facts the caller actually has; they never invent a
 * missing duration or a vanished probe, and keep draft previews separate from
 * final output.
 */
export function buildWarnings(input: {
  status?: string | undefined;
  failureStage?: string | undefined;
  error?: string | undefined;
  probe?: Pick<ProbeDiagnostics, 'supported' | 'outcome' | 'checks'> | undefined;
  probeError?: string | undefined;
  quality?: ExportQuality | undefined;
  cacheHit?: boolean | undefined;
}): string[] {
  const warnings: string[] = [];
  if (input.status === 'failed') {
    warnings.push(
      input.error
        ? `The run failed${input.failureStage ? ` at ${input.failureStage}` : ''}: ${input.error}`
        : 'The run failed. Check the log for the cause.',
    );
  } else if (input.status === 'cancelled') {
    warnings.push('The run or export was cancelled.');
  } else if (input.status === 'captured') {
    warnings.push('This run has no exported video yet.');
  }
  if (input.probeError) {
    warnings.push(`The engine capability probe did not finish: ${input.probeError}`);
  }
  if (input.probe && !input.probe.supported) {
    const failed = input.probe.checks.filter((check) => !check.ok).map((check) => check.name);
    if (input.probe.outcome === 'inconclusive') {
      warnings.push(
        `The last engine capability probe was inconclusive${failed.length > 0 ? ` (${failed.join(', ')})` : ''}; the next run probes again.`,
      );
    } else if (failed.length > 0) {
      warnings.push(`Engine capability checks failed: ${failed.join(', ')}.`);
    } else {
      warnings.push('The engine capability probe did not pass.');
    }
  }
  if (input.quality === 'draft') {
    warnings.push(
      'Draft quality is for preview only. Export at balanced or high quality for the final video.',
    );
  }
  return [...new Set(warnings)];
}
