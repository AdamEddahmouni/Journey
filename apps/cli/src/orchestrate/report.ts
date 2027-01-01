import {
  SafetyError,
  type OrchestrationRunResult,
  type TerminalRedactionReport,
} from '@journey/core';
import { printableLine } from '../cli-helpers.js';

/** Redacted terminal state after cleanup; the report never carries a value. */
export interface OrchestrateTerminalReport {
  targetId: string;
  /** Redacted transcript tail, bounded by the adapter. */
  output: string;
  redaction: TerminalRedactionReport;
}

/** One stored project played during the run. */
export interface OrchestratePlaybackReport {
  projectId: string;
  schemaVersion: 1 | 2;
  /** Set for a schemaVersion 2 project: the video rendered from its stored frames. */
  video?: string;
}

export type OrchestrateReport = OrchestrationRunResult & {
  terminals: OrchestrateTerminalReport[];
  /** Played projects in step order. */
  playbacks: OrchestratePlaybackReport[];
};

function printableLines(text: string): string[] {
  return text.split(/\r?\n/).map(printableLine);
}

/** Human-readable lines for a run report; the JSON report keeps the raw redacted stream. */
export function formatOrchestrateReport(report: OrchestrateReport): string[] {
  const lines: string[] = [];
  lines.push(`Orchestration ${report.orchestrationId ?? '(unknown)'}: ${report.outcome}`);
  if (report.detail !== undefined) lines.push(`  ${printableLine(report.detail)}`);
  for (const step of report.steps) {
    const policy =
      step.policy === undefined ? '' : `  policy ${step.policy.decision} (${step.policy.risk})`;
    const detail = step.detail === undefined ? '' : `  ${printableLine(step.detail)}`;
    lines.push(`  ${step.status.padEnd(9)}  ${step.id}  ${step.type}${policy}${detail}`);
  }
  for (const playback of report.playbacks) {
    const result = playback.video === undefined ? 'played' : printableLine(playback.video);
    lines.push(`Playback ${playback.projectId} (v${playback.schemaVersion}): ${result}`);
  }
  for (const terminal of report.terminals) {
    lines.push('', `Terminal ${terminal.targetId} (redacted output):`);
    const outputLines = printableLines(terminal.output);
    while (outputLines.length > 0 && outputLines[outputLines.length - 1] === '') {
      outputLines.pop();
    }
    if (outputLines.length === 0) lines.push('  (no output)');
    for (const line of outputLines) lines.push(line.length === 0 ? '' : `  ${line}`);
    const { redactedStepIds, totalRedactions } = terminal.redaction;
    const steps = redactedStepIds.length === 0 ? '' : ` (steps: ${redactedStepIds.join(', ')})`;
    lines.push(`Redactions: ${totalRedactions}${steps}`);
  }
  return lines;
}

/**
 * One classified error for a run that did not complete. A run refused only by
 * policy denials is a safety failure (exit code 3); a failed step, a declined
 * confirmation, cleanup failure or a stop stays a runtime failure.
 */
export function outcomeError(result: OrchestrationRunResult): Error {
  const problem = result.steps.find(
    (step) => step.status === 'failed' || step.status === 'refused',
  );
  const message =
    problem !== undefined && problem.detail !== undefined
      ? `Step "${problem.id}" ${problem.status === 'failed' ? 'failed' : 'was refused'}: ${problem.detail}`
      : (result.detail ?? `The orchestration run ${result.outcome}.`);
  const refusedByPolicy = result.steps.some(
    (step) => step.status === 'refused' && step.policy?.decision === 'deny',
  );
  const anyFailed = result.steps.some((step) => step.status === 'failed');
  return refusedByPolicy && !anyFailed ? new SafetyError(message) : new Error(message);
}
