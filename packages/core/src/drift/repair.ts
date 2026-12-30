/**
 * Reviewable project repair for drift.
 *
 * A repair is never guessed silently: the caller proposes a concrete target
 * or URL change, the engine validates the resulting browser project, returns
 * a structured diff proposal, and applies it only to an explicit output path.
 * Applying writes atomically, keeps a backup when replacing a file in place
 * and appends a repair history record next to the repaired project.
 */

import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { projectSchema } from '@journey/protocol';
import { redactDiagnosticText } from '../replay/failure.js';
import { assertRegularFile, ensureRealDirectory, readRun, writeFileAtomic } from './run.js';
import { safeChild, safeRoot } from './paths.js';
import { projectDigest, normalizeOptionalString, projectIdentity } from './manifest.js';
import {
  DRIFT_REPAIR_HISTORY_KIND,
  DRIFT_REPAIR_PROPOSAL_KIND,
  DRIFT_SCHEMA_VERSION,
  DriftError,
  type ApplyRepairOptions,
  type DriftProject,
  type DriftRepairChange,
  type DriftRepairHistoryLog,
  type DriftRepairHistoryRecord,
  type DriftRepairProposal,
  type DriftStepOutcome,
  type RepairProposalOptions,
  type UndoRepairOptions,
  type UndoRepairResult,
} from './types.js';

export interface ApplyRepairResult {
  projectPath: string;
  project: ReturnType<typeof projectSchema.parse>;
  proposal: DriftRepairProposal;
  backupPath: string | null;
  historyPath: string;
  historyRecord: DriftRepairHistoryRecord;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeText(value: string): string {
  const redacted = redactDiagnosticText(value).trim();
  const safe = redacted === '' ? '[redacted]' : redacted;
  return safe.length > 600 ? `${safe.slice(0, 599)}…` : safe;
}

function sanitizeOutcome(outcome: DriftStepOutcome): DriftStepOutcome {
  return {
    ...outcome,
    ...(outcome.reason === undefined ? {} : { reason: safeText(outcome.reason) }),
    ...(outcome.expected === undefined ? {} : { expected: safeText(outcome.expected) }),
    ...(outcome.actual === undefined ? {} : { actual: safeText(outcome.actual) }),
  };
}

function readProjectDocument(projectPath: string): Record<string, unknown> {
  const resolved = safeRoot(projectPath);
  if (!existsSync(resolved)) {
    throw new DriftError('repair.project-not-found', `Project file not found: ${resolved}`);
  }
  assertRegularFile(resolved, 'repair.unsafe-path', 'Project file');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolved, 'utf8')) as unknown;
  } catch (error) {
    throw new DriftError(
      'repair.invalid-project',
      `Project file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(raw)) {
    throw new DriftError('repair.invalid-project', 'Project file must contain a JSON object.');
  }
  if (raw['schemaVersion'] !== 1) {
    throw new DriftError(
      'repair.unsupported-project',
      'Drift repair currently edits browser schemaVersion 1 projects only.',
    );
  }
  return raw;
}

function validateProjectDocument(document: unknown): ReturnType<typeof projectSchema.parse> {
  const parsed = projectSchema.safeParse(document);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DriftError(
      'repair.invalid-project',
      `The repaired project is invalid${issue ? ` at ${issue.path.join('.') || 'root'}: ${issue.message}` : '.'}`,
    );
  }
  return parsed.data;
}

function normalizedIdentity(document: unknown): string {
  const parsed = validateProjectDocument(document) as unknown as DriftProject;
  return projectIdentity(parsed);
}

/** Build a reviewable repair proposal without writing any file. */
export function buildRepairProposal(
  projectInput: unknown,
  options: RepairProposalOptions,
): DriftRepairProposal {
  const current = validateProjectDocument(projectInput);
  const stepId = options.stepId.trim();
  if (stepId === '') {
    throw new DriftError('repair.invalid-step', 'A non-empty step id is required.');
  }
  const index = current.steps.findIndex((step) => step.id === stepId);
  if (index < 0) {
    throw new DriftError('repair.step-not-found', `Project has no step "${stepId}".`);
  }
  const step = current.steps[index]!;
  if (options.target !== undefined && options.url !== undefined) {
    throw new DriftError(
      'repair.invalid-change',
      'Provide either a target or a URL change, not both.',
    );
  }
  if (options.target === undefined && options.url === undefined) {
    throw new DriftError('repair.no-change', 'Provide a replacement target or URL for the step.');
  }
  if (step.action === 'navigate') {
    if (options.target !== undefined) {
      throw new DriftError('repair.invalid-change', 'A navigate step has no target.');
    }
    if (options.url === undefined) {
      throw new DriftError('repair.no-change', 'A navigate step can only be repaired with a URL.');
    }
  } else if (step.action === 'wait') {
    throw new DriftError(
      'repair.no-change',
      `Step "${stepId}" is a wait step without a target or URL to repair.`,
    );
  } else if (options.target === undefined) {
    throw new DriftError(
      'repair.invalid-change',
      `Step "${stepId}" (${step.action}) needs a replacement target.`,
    );
  } else if (options.url !== undefined) {
    throw new DriftError(
      'repair.invalid-change',
      `Step "${stepId}" (${step.action}) has no URL; provide a target.`,
    );
  }

  const record = current as unknown as Record<string, unknown>;
  const steps = record['steps'] as Array<Record<string, unknown>>;
  const nextSteps = steps.map((entry, entryIndex) =>
    entryIndex === index
      ? {
          ...entry,
          ...(options.target === undefined ? {} : { target: options.target }),
          ...(options.url === undefined ? {} : { url: options.url }),
        }
      : entry,
  );
  const nextDocument = { ...record, steps: nextSteps };
  validateProjectDocument(nextDocument);

  const currentStepRecord = (current as unknown as { steps: Array<Record<string, unknown>> }).steps[
    index
  ]!;
  const before =
    options.target === undefined ? currentStepRecord['url'] : currentStepRecord['target'];
  const after = options.target === undefined ? options.url : options.target;
  if (JSON.stringify(before) === JSON.stringify(after)) {
    throw new DriftError(
      'repair.no-change',
      `Step "${stepId}" already has the proposed ${options.target === undefined ? 'URL' : 'target'}.`,
    );
  }
  const field: DriftRepairChange['field'] = options.target === undefined ? 'url' : 'target';
  const changes: DriftRepairChange[] = [{ field, before, after }];
  const sourceDigest = projectDigest(projectInput);
  const proposedDigest = projectDigest(nextDocument);
  const beforeText = JSON.stringify(before, null, 2)
    .split('\n')
    .map((line) => `-${line}`)
    .join('\n');
  const afterText = JSON.stringify(after, null, 2)
    .split('\n')
    .map((line) => `+${line}`)
    .join('\n');
  const unifiedDiff = [
    `--- a/${current.name}`,
    `+++ b/${current.name}`,
    `@@ step "${stepId}" (index ${index}) field ${field} @@`,
    beforeText,
    afterText,
  ].join('\n');

  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_PROPOSAL_KIND,
    generatedAt: (options.now ?? new Date()).toISOString(),
    stepId,
    action: step.action,
    reason: normalizeOptionalString(options.reason) ?? `Update ${field} for drift ${field}.`,
    observedFailure:
      options.observedFailure === undefined || options.observedFailure === null
        ? null
        : sanitizeOutcome(options.observedFailure),
    changes,
    sourceProjectDigest: sourceDigest,
    sourceProjectIdentity: normalizedIdentity(projectInput),
    proposedProjectDigest: proposedDigest,
    proposedProjectIdentity: normalizedIdentity(nextDocument),
    unifiedDiff,
    ...(options.candidate === undefined ? {} : { candidate: options.candidate }),
  };
}

/** Read the observed failure outcome for a step from a candidate run. */
export function observedFailureForStep(
  runDir: string,
  stepId?: string | undefined,
  baselineStepId?: string | undefined,
): DriftStepOutcome | null {
  const run = readRun(runDir);
  const outcome =
    run.outcomes.find((entry) => entry.stepId === stepId) ??
    (baselineStepId === undefined
      ? undefined
      : run.outcomes.find((entry) => entry.stepId === baselineStepId));
  return outcome === undefined ? null : sanitizeOutcome(outcome);
}

function validateProposal(value: unknown): DriftRepairProposal {
  if (!isRecord(value))
    throw new DriftError('repair.invalid-proposal', 'Proposal must be an object.');
  if (
    value['schemaVersion'] !== DRIFT_SCHEMA_VERSION ||
    value['kind'] !== DRIFT_REPAIR_PROPOSAL_KIND
  ) {
    throw new DriftError('repair.invalid-proposal', 'Unsupported repair proposal document.');
  }
  if (
    typeof value['stepId'] !== 'string' ||
    !Array.isArray(value['changes']) ||
    value['changes'].length === 0 ||
    typeof value['sourceProjectDigest'] !== 'string' ||
    typeof value['proposedProjectDigest'] !== 'string'
  ) {
    throw new DriftError('repair.invalid-proposal', 'Repair proposal is incomplete.');
  }
  const candidate = value['candidate'];
  if (candidate !== undefined) {
    if (
      !isRecord(candidate) ||
      typeof candidate['candidateId'] !== 'string' ||
      !['high-confidence', 'ambiguous', 'unsupported'].includes(
        String(candidate['classification']),
      ) ||
      !['high-confidence', 'reviewer-explicit'].includes(String(candidate['selection'])) ||
      typeof candidate['score'] !== 'number' ||
      !Array.isArray(candidate['reasonCodes']) ||
      candidate['reasonCodes'].some((code) => typeof code !== 'string')
    ) {
      throw new DriftError(
        'repair.invalid-proposal',
        'Repair proposal candidate metadata is invalid.',
      );
    }
  }
  return value as unknown as DriftRepairProposal;
}

function readHistory(path: string): DriftRepairHistoryLog {
  path = safeRoot(path);
  const empty: DriftRepairHistoryLog = {
    schemaVersion: 1,
    kind: DRIFT_REPAIR_HISTORY_KIND,
    repairs: [],
  };
  if (!existsSync(path)) return empty;
  assertRegularFile(path, 'repair.unsafe-path', 'Repair history');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    throw new DriftError(
      'repair.invalid-history',
      `Repair history is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    !isRecord(raw) ||
    raw['schemaVersion'] !== 1 ||
    raw['kind'] !== DRIFT_REPAIR_HISTORY_KIND ||
    !Array.isArray(raw['repairs'])
  ) {
    throw new DriftError('repair.invalid-history', 'Repair history has an unexpected shape.');
  }
  for (const [index, entry] of raw['repairs'].entries()) {
    if (
      !isRecord(entry) ||
      (entry['action'] !== 'apply' && entry['action'] !== 'undo') ||
      typeof entry['appliedAt'] !== 'string' ||
      (entry['reviewer'] !== null && typeof entry['reviewer'] !== 'string') ||
      typeof entry['stepId'] !== 'string' ||
      typeof entry['reason'] !== 'string' ||
      typeof entry['sourceDigest'] !== 'string' ||
      typeof entry['resultDigest'] !== 'string' ||
      (entry['backupFile'] !== null && typeof entry['backupFile'] !== 'string') ||
      !isRecord(entry['proposal'])
    ) {
      throw new DriftError(
        'repair.invalid-history',
        `Repair history entry ${index + 1} has an unexpected shape.`,
      );
    }
  }
  return raw as unknown as DriftRepairHistoryLog;
}

/** Path of the repair history log stored next to a project. */
export function repairHistoryPath(projectPath: string): string {
  return `${safeRoot(projectPath)}.repairs.json`;
}

/** Read the append-only repair history for a project (an empty log when absent). */
export function readRepairHistory(projectPath: string): DriftRepairHistoryLog {
  return readHistory(repairHistoryPath(projectPath));
}

/**
 * Apply a previously built proposal to an explicit output project path.
 * Refuses stale proposals, symlink targets and invalid results.
 */
export function applyRepairProposal(
  projectPathInput: string,
  proposalInput: DriftRepairProposal,
  options: ApplyRepairOptions,
): ApplyRepairResult {
  const proposal = validateProposal(proposalInput);
  const projectPath = safeRoot(projectPathInput);
  const outPath = safeRoot(options.outPath);
  const document = readProjectDocument(projectPath);
  const currentDigest = projectDigest(document);
  if (currentDigest !== proposal.sourceProjectDigest) {
    throw new DriftError(
      'repair.stale-proposal',
      'The project changed after this repair proposal was built. Build a new proposal first.',
    );
  }
  const record = document as unknown as Record<string, unknown>;
  const steps = record['steps'] as Array<Record<string, unknown>>;
  let targetIndex = -1;
  for (let index = 0; index < steps.length; index += 1) {
    if (steps[index]!['id'] === proposal.stepId) {
      targetIndex = index;
      break;
    }
  }
  if (targetIndex < 0) {
    throw new DriftError('repair.step-not-found', `Project has no step "${proposal.stepId}".`);
  }
  const currentStep = steps[targetIndex]!;
  for (const change of proposal.changes) {
    const existing = currentStep[change.field];
    if (JSON.stringify(existing) !== JSON.stringify(change.before)) {
      throw new DriftError(
        'repair.stale-proposal',
        `Step "${proposal.stepId}" no longer matches the proposal's previous ${change.field}.`,
      );
    }
  }
  const nextSteps = steps.map((entry, index) => {
    if (index !== targetIndex) return entry;
    const updated = { ...entry };
    for (const change of proposal.changes) updated[change.field] = change.after;
    return updated;
  });
  const nextDocument = { ...record, steps: nextSteps };
  const validated = validateProjectDocument(nextDocument);
  const nextDigest = projectDigest(nextDocument);
  if (nextDigest !== proposal.proposedProjectDigest) {
    throw new DriftError(
      'repair.invalid-proposal',
      'The proposal does not produce the project digest recorded in the proposal.',
    );
  }

  if (existsSync(outPath)) {
    const stats = lstatSync(outPath);
    if (stats.isSymbolicLink()) {
      throw new DriftError(
        'repair.unsafe-path',
        `Refusing to write through a symbolic link: ${outPath}`,
      );
    }
    if (!stats.isFile()) {
      throw new DriftError(
        'repair.invalid-output',
        `Repair output must be a file path: ${outPath}`,
      );
    }
  }
  ensureRealDirectory(dirname(outPath), 'repair.unsafe-path');
  const now = options.now ?? new Date();
  const inPlace = projectPath === outPath;
  let backupPath: string | null = null;
  if (existsSync(outPath)) {
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    backupPath = safeChild(dirname(outPath), `${basename(outPath)}.pre-repair-${stamp}.bak`);
    writeFileAtomic(backupPath, readFileSync(outPath));
  }
  writeFileAtomic(outPath, `${JSON.stringify(nextDocument, null, 2)}\n`);
  const historyPath = `${outPath}.repairs.json`;
  const recordEntry: DriftRepairHistoryRecord = {
    action: 'apply',
    appliedAt: now.toISOString(),
    reviewer: normalizeOptionalString(options.reviewer),
    stepId: proposal.stepId,
    reason: proposal.reason,
    sourceDigest: currentDigest,
    resultDigest: nextDigest,
    backupFile: backupPath === null ? null : basename(backupPath),
    proposal,
  };
  try {
    const history = readHistory(historyPath);
    writeFileAtomic(
      historyPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          kind: DRIFT_REPAIR_HISTORY_KIND,
          repairs: [...history.repairs, recordEntry],
        },
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    // Do not leave a repaired project without its history record.
    if (backupPath !== null) {
      writeFileAtomic(outPath, readFileSync(backupPath));
    } else if (!inPlace) {
      try {
        unlinkSync(outPath);
      } catch {
        // The original error is more useful.
      }
    }
    throw error;
  }
  return {
    projectPath: outPath,
    project: validated,
    proposal,
    backupPath,
    historyPath,
    historyRecord: recordEntry,
  };
}

/**
 * Undo the most recent applied repair in place. Refuses stale projects where
 * newer edits happened after the repair, and appends an undo record instead of
 * erasing history. Undo is a single level per apply; a second undo refuses
 * until a new repair is applied.
 */
export function undoLastRepair(
  projectPathInput: string,
  options: UndoRepairOptions = {},
): UndoRepairResult {
  const projectPath = safeRoot(projectPathInput);
  const document = readProjectDocument(projectPath);
  const currentDigest = projectDigest(document);
  const historyPath = repairHistoryPath(projectPath);
  const history = readHistory(historyPath);
  const last = history.repairs[history.repairs.length - 1];
  if (last === undefined) {
    throw new DriftError('repair.nothing-to-undo', 'There is no recorded repair to undo.');
  }
  if (last.action !== 'apply') {
    throw new DriftError('repair.nothing-to-undo', 'The last recorded repair is already undone.');
  }
  if (currentDigest !== last.resultDigest) {
    throw new DriftError(
      'repair.undo-stale',
      'The project changed after the recorded repair; undo would overwrite newer edits.',
    );
  }
  validateProposal(last.proposal);
  const record = document as unknown as Record<string, unknown>;
  const steps = record['steps'] as Array<Record<string, unknown>>;
  const targetIndex = steps.findIndex((entry) => entry['id'] === last.stepId);
  if (targetIndex < 0) {
    throw new DriftError('repair.step-not-found', `Project has no step "${last.stepId}".`);
  }
  const preUndoBytes = readFileSync(projectPath);
  let restoredDigest: string;
  if (last.backupFile !== null) {
    if (basename(last.backupFile) !== last.backupFile) {
      throw new DriftError(
        'repair.invalid-history',
        'Repair backup name is not a plain file name.',
      );
    }
    const backupPath = safeChild(dirname(projectPath), last.backupFile);
    assertRegularFile(backupPath, 'repair.unsafe-path', 'Repair backup');
    const backupText = readFileSync(backupPath, 'utf8');
    let restoredDocument: unknown;
    try {
      restoredDocument = JSON.parse(backupText) as unknown;
    } catch (error) {
      throw new DriftError(
        'repair.invalid-history',
        `Repair backup is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    validateProjectDocument(restoredDocument);
    restoredDigest = projectDigest(restoredDocument);
    if (restoredDigest !== last.sourceDigest) {
      throw new DriftError(
        'repair.undo-stale',
        'The pre-repair backup does not match the digest recorded in the repair history.',
      );
    }
    writeFileAtomic(projectPath, backupText);
  } else {
    const currentStep = steps[targetIndex]!;
    for (const change of last.proposal.changes) {
      if (JSON.stringify(currentStep[change.field]) !== JSON.stringify(change.after)) {
        throw new DriftError(
          'repair.undo-stale',
          `Step "${last.stepId}" no longer matches the recorded repaired ${change.field}.`,
        );
      }
    }
    const restoredSteps = steps.map((entry, index) => {
      if (index !== targetIndex) return entry;
      const updated = { ...entry };
      for (const change of last.proposal.changes) updated[change.field] = change.before;
      return updated;
    });
    const nextDocument = { ...record, steps: restoredSteps };
    validateProjectDocument(nextDocument);
    restoredDigest = projectDigest(nextDocument);
    if (restoredDigest !== last.sourceDigest) {
      throw new DriftError(
        'repair.undo-stale',
        'Restoring the recorded changes does not reproduce the pre-repair project digest.',
      );
    }
    writeFileAtomic(projectPath, `${JSON.stringify(nextDocument, null, 2)}\n`);
  }
  const now = options.now ?? new Date();
  const recordEntry: DriftRepairHistoryRecord = {
    action: 'undo',
    appliedAt: now.toISOString(),
    reviewer: normalizeOptionalString(options.reviewer),
    stepId: last.stepId,
    reason: normalizeOptionalString(options.reason) ?? `Undo repair for step "${last.stepId}".`,
    sourceDigest: currentDigest,
    resultDigest: restoredDigest,
    backupFile: last.backupFile,
    proposal: last.proposal,
  };
  try {
    writeFileAtomic(
      historyPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          kind: DRIFT_REPAIR_HISTORY_KIND,
          repairs: [...history.repairs, recordEntry],
        },
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    writeFileAtomic(projectPath, preUndoBytes);
    throw error;
  }
  return {
    projectPath,
    restoredDigest,
    reversedDigest: currentDigest,
    historyPath,
    historyRecord: recordEntry,
    undoneRecord: last,
  };
}

/** Convenience helper used by tests and tooling to read a project document safely. */
export function readRepairProject(projectPath: string): Record<string, unknown> {
  return readProjectDocument(projectPath);
}
