import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import { projectSchema } from '@journey/protocol';
import {
  applyRepairProposal,
  buildRepairProposal,
  observedFailureForStep,
  readRepairHistory,
  readRepairProject,
  repairHistoryPath,
  undoLastRepair,
} from './repair.js';
import { baseRunSpec, makeRun } from './test-helpers.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-repair-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function projectFile(dir: string): string {
  const path = join(dir, 'demo.journey.json');
  writeFileSync(
    path,
    `${JSON.stringify(
      projectSchema.parse({
        schemaVersion: 1,
        name: 'Repair fixture',
        target: { url: 'http://app.test/' },
        presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Show result' },
          },
          {
            id: 'step-003',
            action: 'assert',
            target: { strategy: 'css', selector: '#result' },
            text: 'Ready',
          },
        ],
      }),
      null,
      2,
    )}\n`,
  );
  return path;
}

describe('drift repair proposals', () => {
  it('builds a deterministic, validated diff without writing files', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    const before = readFileSync(projectPath, 'utf8');
    const project = readRepairProject(projectPath);
    const proposal = buildRepairProposal(project, {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      reason: 'button label changed in app revision 2',
      now: new Date('2026-12-28T12:00:00.000Z'),
    });
    expect(proposal.kind).toBe('journey.drift.repair-proposal');
    expect(proposal.stepId).toBe('step-002');
    expect(proposal.action).toBe('click');
    expect(proposal.changes).toEqual([
      {
        field: 'target',
        before: { strategy: 'role', role: 'button', name: 'Show result' },
        after: { strategy: 'role', role: 'button', name: 'View result' },
      },
    ]);
    expect(proposal.unifiedDiff).toContain('-');
    expect(proposal.unifiedDiff).toContain('View result');
    expect(proposal.sourceProjectDigest).not.toBe(proposal.proposedProjectDigest);
    expect(proposal.sourceProjectIdentity).not.toBe(proposal.proposedProjectIdentity);
    expect(readFileSync(projectPath, 'utf8')).toBe(before);
    expect(existsSync(join(dir, 'demo.journey.json.repairs.json'))).toBe(false);
  });

  it('applies to a new output file and records history without altering the source', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    const sourceBefore = readFileSync(projectPath, 'utf8');
    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      reason: 'label changed',
      now: new Date('2026-12-28T12:00:00.000Z'),
    });
    const outPath = join(dir, 'repaired.journey.json');
    const applied = applyRepairProposal(projectPath, proposal, {
      outPath,
      reviewer: 'Reviewer One',
      now: new Date('2026-12-28T12:05:00.000Z'),
    });
    expect(applied.projectPath).toBe(outPath);
    expect(applied.backupPath).toBeNull();
    const updated = readRepairProject(outPath);
    const steps = updated['steps'] as Array<Record<string, unknown>>;
    expect(steps[1]!['target']).toEqual({ strategy: 'role', role: 'button', name: 'View result' });
    expect(readFileSync(projectPath, 'utf8')).toBe(sourceBefore);
    expect(existsSync(applied.historyPath)).toBe(true);
    const history = JSON.parse(readFileSync(applied.historyPath, 'utf8')) as {
      repairs: Array<Record<string, unknown>>;
    };
    expect(history.repairs).toHaveLength(1);
    expect(history.repairs[0]).toMatchObject({
      action: 'apply',
      reviewer: 'Reviewer One',
      stepId: 'step-002',
      sourceDigest: proposal.sourceProjectDigest,
      resultDigest: proposal.proposedProjectDigest,
      backupFile: null,
    });
  });

  it('keeps a pre-repair backup when updating a project in place', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    const before = readFileSync(projectPath, 'utf8');
    const first = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
    });
    const applied = applyRepairProposal(projectPath, first, {
      outPath: projectPath,
      reviewer: 'Reviewer One',
      now: new Date('2026-12-28T12:05:00.000Z'),
    });
    expect(applied.backupPath).not.toBeNull();
    expect(existsSync(applied.backupPath!)).toBe(true);
    expect(readFileSync(applied.backupPath!, 'utf8')).toBe(before);
    expect(existsSync(projectPath)).toBe(true);
    const second = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'Open result' },
    });
    const appliedAgain = applyRepairProposal(projectPath, second, {
      outPath: projectPath,
      now: new Date('2026-12-28T12:10:00.000Z'),
    });
    const history = JSON.parse(readFileSync(appliedAgain.historyPath, 'utf8')) as {
      repairs: unknown[];
    };
    expect(history.repairs).toHaveLength(2);
  });

  it('rejects stale proposals, invalid targets and unsupported step changes', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
    });
    const project = readRepairProject(projectPath);
    const steps = project['steps'] as Array<Record<string, unknown>>;
    steps[2]!['text'] = 'Changed';
    writeFileSync(projectPath, JSON.stringify(project));
    expect(() =>
      applyRepairProposal(projectPath, proposal, { outPath: join(dir, 'out.json') }),
    ).toThrowError(expect.objectContaining({ code: 'repair.stale-proposal' }));

    const fresh = readRepairProject(projectFile(join(tempDir())));
    expect(() =>
      buildRepairProposal(fresh, {
        stepId: 'step-002',
        target: { strategy: 'role', role: 'not-a-role', name: 'Bad' },
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-project' }));
    expect(() =>
      buildRepairProposal(fresh, { stepId: 'step-001', target: { strategy: 'text', text: 'x' } }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-change' }));
    expect(() =>
      buildRepairProposal(fresh, {
        stepId: 'step-002',
        target: { strategy: 'role', role: 'button', name: 'Show result' },
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.no-change' }));
  });

  it.skipIf(process.platform === 'win32')('rejects a symlinked repair output', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
    });
    const real = join(dir, 'real.json');
    writeFileSync(real, '{}');
    const link = join(dir, 'link.json');
    symlinkSync(real, link);
    expect(() => applyRepairProposal(projectPath, proposal, { outPath: link })).toThrowError(
      expect.objectContaining({ code: 'repair.unsafe-path' }),
    );
  });

  it('undoes an out-of-place repair, appends an undo record and refuses a second undo', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    const sourceBefore = readFileSync(projectPath, 'utf8');
    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      reason: 'label changed',
      now: new Date('2026-12-28T12:00:00.000Z'),
    });
    const outPath = join(dir, 'repaired.journey.json');
    const applied = applyRepairProposal(projectPath, proposal, {
      outPath,
      reviewer: 'Reviewer One',
      now: new Date('2026-12-28T12:05:00.000Z'),
    });
    const repairedBefore = readFileSync(outPath, 'utf8');
    const undone = undoLastRepair(outPath, {
      reviewer: 'Reviewer Two',
      reason: 'label changed back',
      now: new Date('2026-12-28T12:10:00.000Z'),
    });
    expect(undone.projectPath).toBe(outPath);
    expect(undone.restoredDigest).toBe(proposal.sourceProjectDigest);
    expect(undone.reversedDigest).toBe(proposal.proposedProjectDigest);
    expect(undone.undoneRecord.action).toBe('apply');
    expect(undone.historyRecord).toMatchObject({
      action: 'undo',
      reviewer: 'Reviewer Two',
      stepId: 'step-002',
      sourceDigest: proposal.proposedProjectDigest,
      resultDigest: proposal.sourceProjectDigest,
    });
    expect(readFileSync(outPath, 'utf8')).not.toBe(repairedBefore);
    const restoredSteps = readRepairProject(outPath)['steps'] as Array<Record<string, unknown>>;
    expect(restoredSteps[1]?.['target']).toEqual({
      strategy: 'role',
      role: 'button',
      name: 'Show result',
    });
    expect(readFileSync(projectPath, 'utf8')).toBe(sourceBefore);
    expect(repairHistoryPath(outPath)).toBe(applied.historyPath);
    const history = readRepairHistory(outPath);
    expect(history.repairs.map((entry) => entry.action)).toEqual(['apply', 'undo']);
    expect(() => undoLastRepair(outPath)).toThrowError(
      expect.objectContaining({ code: 'repair.nothing-to-undo' }),
    );
  });

  it('restores the exact pre-repair bytes from the backup for an in-place repair and refuses stale undo', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    // Store non-canonical formatting so restoring from the backup is observable.
    const raw = readRepairProject(projectPath);
    writeFileSync(projectPath, `${JSON.stringify(raw)}\n`);
    const sourceBefore = readFileSync(projectPath, 'utf8');
    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
    });
    applyRepairProposal(projectPath, proposal, {
      outPath: projectPath,
      reviewer: 'Reviewer One',
      now: new Date('2026-12-28T12:05:00.000Z'),
    });
    const undone = undoLastRepair(projectPath, { now: new Date('2026-12-28T12:10:00.000Z') });
    expect(undone.restoredDigest).toBe(proposal.sourceProjectDigest);
    expect(readFileSync(projectPath, 'utf8')).toBe(sourceBefore);

    const nextProposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'Open result' },
    });
    applyRepairProposal(projectPath, nextProposal, {
      outPath: projectPath,
      now: new Date('2026-12-28T12:15:00.000Z'),
    });
    const edited = readRepairProject(projectPath);
    edited['name'] = 'Edited after repair';
    writeFileSync(projectPath, `${JSON.stringify(edited, null, 2)}\n`);
    expect(() => undoLastRepair(projectPath)).toThrowError(
      expect.objectContaining({ code: 'repair.undo-stale' }),
    );
  });

  it('returns an empty history when nothing was repaired and rejects malformed candidate metadata', () => {
    const dir = tempDir();
    const projectPath = projectFile(dir);
    expect(readRepairHistory(projectPath).repairs).toEqual([]);
    expect(() => undoLastRepair(projectPath)).toThrowError(
      expect.objectContaining({ code: 'repair.nothing-to-undo' }),
    );
    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      candidate: {
        candidateId: 'cand-001',
        classification: 'high-confidence',
        selection: 'high-confidence',
        score: 64,
        reasonCodes: ['name.related-wording'],
      },
    });
    expect(proposal.candidate?.candidateId).toBe('cand-001');
    const tampered = {
      ...proposal,
      candidate: {
        ...proposal.candidate,
        selection: 'automatic-magic',
      },
    };
    expect(() =>
      applyRepairProposal(projectPath, tampered as typeof proposal, {
        outPath: join(dir, 'repaired.json'),
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-proposal' }));
  });

  it('explains the observed failed outcome from a candidate run with redaction', () => {
    const root = tempDir();
    const run = join(root, 'failed-run');
    makeRun(run, {
      ...baseRunSpec(),
      manifestExtra: {
        status: 'failed',
        failure: {
          code: 'TARGET_NOT_FOUND',
          stage: 'capture',
          message: 'Target not found at http://user:CANARY_SECRET@app.test/?token=CANARY_TOKEN',
          step: { index: 1, id: 'step-002', action: 'click', target: 'button "Show result"' },
        },
      },
    });
    const outcome = observedFailureForStep(run, 'step-002');
    expect(outcome).toMatchObject({ stepId: 'step-002', status: 'failed', code: 'target-loss' });
    expect(outcome?.reason).not.toContain('CANARY_SECRET');
    expect(outcome?.reason).not.toContain('CANARY_TOKEN');
    const project = {
      schemaVersion: 1,
      name: 'Repair fixture',
      target: { url: 'http://app.test/' },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Show result' },
        },
      ],
    };
    const proposal = buildRepairProposal(project, {
      stepId: 'step-002',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      observedFailure: outcome,
      reason: 'observed target loss',
    });
    expect(proposal.observedFailure).toMatchObject({ code: 'target-loss' });
    expect(JSON.stringify(proposal)).not.toContain('CANARY');
  });
});
