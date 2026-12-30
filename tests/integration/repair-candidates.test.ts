import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { projectSchema, type ElementTarget } from '@journey/protocol';
import {
  applyRepairProposal,
  buildRepairProposalFromCandidate,
  collectRepairSnapshot,
  discoverRepairCandidates,
  discoverRepairCandidatesLive,
  originalElementForTarget,
  recordProject,
  revalidateRepairTarget,
  targetMatchesSnapshotElement,
} from '@journey/core';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-repair-candidates-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Scenario {
  name: string;
  target: ElementTarget;
  recoverable: boolean;
  expectedClassification: 'high-confidence' | 'ambiguous' | 'unsupported';
  expectedTarget?: ElementTarget;
  expectedBlocker?: string;
}

const scenarios: Scenario[] = [
  {
    name: 'renamed',
    target: { strategy: 'role', role: 'button', name: 'Show summary' },
    recoverable: true,
    expectedClassification: 'high-confidence',
    expectedTarget: { strategy: 'role', role: 'button', name: 'View summary' },
  },
  {
    name: 'relocated',
    target: { strategy: 'role', role: 'button', name: 'Export orders' },
    recoverable: true,
    expectedClassification: 'high-confidence',
    expectedTarget: { strategy: 'role', role: 'button', name: 'Download orders' },
  },
  {
    name: 'navigation',
    target: { strategy: 'role', role: 'link', name: 'Reports' },
    recoverable: true,
    expectedClassification: 'high-confidence',
    expectedTarget: { strategy: 'role', role: 'menuitem', name: 'Reports' },
  },
  {
    name: 'menu',
    target: { strategy: 'role', role: 'menuitem', name: 'Preferences' },
    recoverable: true,
    expectedClassification: 'high-confidence',
    expectedTarget: { strategy: 'role', role: 'menuitem', name: 'Settings' },
  },
  {
    name: 'duplicates',
    target: { strategy: 'role', role: 'button', name: 'Download report' },
    recoverable: true,
    expectedClassification: 'high-confidence',
    expectedTarget: { strategy: 'testId', value: 'download-orders' },
  },
  {
    name: 'hidden',
    target: { strategy: 'role', role: 'button', name: 'Delete workspace' },
    recoverable: false,
    expectedClassification: 'unsupported',
    expectedBlocker: 'repair.target-hidden',
  },
  {
    name: 'removed',
    target: { strategy: 'role', role: 'button', name: 'Legacy export' },
    recoverable: false,
    expectedClassification: 'unsupported',
  },
  {
    name: 'workflow',
    target: { strategy: 'role', role: 'button', name: 'Publish' },
    recoverable: false,
    expectedClassification: 'unsupported',
  },
  {
    name: 'state',
    target: { strategy: 'role', role: 'button', name: 'Continue to billing' },
    recoverable: false,
    expectedClassification: 'unsupported',
  },
];

function fixtureProject(origin: string, name: string, target: ElementTarget): unknown {
  const url = `${origin}/drifting/app-versions/v2/${name}.html`;
  return projectSchema.parse({
    schemaVersion: 1,
    name: `Repair fixture ${name}`,
    target: { url },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      { id: 'step-001', action: 'navigate', url },
      { id: 'step-002', action: 'click', target },
    ],
  });
}

describe('intelligent repair over application-version fixtures', () => {
  it('measures candidate correctness and false-recovery rates across all scenarios', async () => {
    const { server, origin } = await startFixtureServer();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const results: Array<{
        name: string;
        recoverable: boolean;
        classification: string;
        recommendedCandidateId: string | null;
        target: ElementTarget | null;
        expectedTarget: ElementTarget | null;
        correct: boolean;
        falseRecovery: boolean;
        reasonCodes: string[];
        excluded: string[];
      }> = [];
      let correctHighConfidence = 0;
      let recoverableCount = 0;
      let falseRecoveries = 0;
      let safeRefusals = 0;
      let unrecoverableCount = 0;

      for (const scenario of scenarios) {
        await page.goto(`${origin}/drifting/app-versions/v1/${scenario.name}.html`);
        const before = await collectRepairSnapshot(page);
        const original = before.elements.find((entry) =>
          targetMatchesSnapshotElement(scenario.target, entry),
        );
        expect(original, `${scenario.name} v1 original target`).toBeDefined();
        const originalElement = originalElementForTarget(before, scenario.target);
        await page.goto(`${origin}/drifting/app-versions/v2/${scenario.name}.html`);
        const after = await collectRepairSnapshot(page);
        const discovery = discoverRepairCandidates(
          fixtureProject(origin, scenario.name, scenario.target),
          {
            stepId: 'step-002',
            snapshot: after,
            originalElement,
            observedFailure: { stepId: 'step-002', status: 'failed', code: 'target-loss' },
          },
        );
        expect(discovery.classification, scenario.name).toBe(scenario.expectedClassification);
        if (scenario.expectedBlocker !== undefined) {
          expect(discovery.blockers, scenario.name).toContain(scenario.expectedBlocker);
        }
        for (const candidate of discovery.candidates) {
          expect(candidate.reasons.length, `${scenario.name} candidate reasons`).toBeGreaterThan(0);
          expect(candidate.score, `${scenario.name} candidate score`).toBeGreaterThan(0);
        }
        const top =
          discovery.recommendedCandidateId === null
            ? undefined
            : discovery.candidates.find(
                (candidate) => candidate.candidateId === discovery.recommendedCandidateId,
              );
        const target = top?.target ?? null;
        const expectedTarget = scenario.expectedTarget ?? null;
        const correct =
          scenario.recoverable &&
          discovery.classification === 'high-confidence' &&
          target !== null &&
          JSON.stringify(target) === JSON.stringify(expectedTarget);
        const falseRecovery = discovery.classification === 'high-confidence' && !correct;
        if (scenario.recoverable) {
          recoverableCount += 1;
          if (correct) correctHighConfidence += 1;
        } else {
          unrecoverableCount += 1;
          if (
            discovery.classification !== 'high-confidence' &&
            discovery.recommendedCandidateId === null
          ) {
            safeRefusals += 1;
          }
        }
        if (falseRecovery) falseRecoveries += 1;
        results.push({
          name: scenario.name,
          recoverable: scenario.recoverable,
          classification: discovery.classification,
          recommendedCandidateId: discovery.recommendedCandidateId,
          target,
          expectedTarget,
          correct,
          falseRecovery,
          reasonCodes: discovery.reasons.map((reason) => reason.code),
          excluded: discovery.excluded.map((entry) => entry.reason),
        });
      }

      // Duplicate controls without original context must remain ambiguous and
      // never become an automatic recovery.
      await page.goto(`${origin}/drifting/app-versions/v2/duplicates.html`);
      const duplicatesSnapshot = await collectRepairSnapshot(page);
      const ambiguous = discoverRepairCandidates(
        fixtureProject(origin, 'duplicates', {
          strategy: 'role',
          role: 'button',
          name: 'Download report',
        }),
        { stepId: 'step-002', snapshot: duplicatesSnapshot },
      );
      expect(ambiguous.classification).toBe('ambiguous');
      expect(ambiguous.recommendedCandidateId).toBeNull();
      expect(ambiguous.candidates.every((candidate) => candidate.target !== null)).toBe(true);

      expect(recoverableCount).toBe(5);
      expect(unrecoverableCount).toBe(4);
      expect(correctHighConfidence).toBe(recoverableCount);
      expect(falseRecoveries).toBe(0);
      expect(safeRefusals).toBe(unrecoverableCount);
      expect(results.filter((entry) => entry.name === 'workflow')[0]?.excluded).toContain(
        'control.disabled',
      );
      expect(results.filter((entry) => entry.name === 'hidden')[0]?.reasonCodes).toContain(
        'repair.target-hidden',
      );

      const metrics = {
        scenarios: results.length,
        recoverable: recoverableCount,
        unrecoverable: unrecoverableCount,
        correctHighConfidence,
        candidateCorrectness: correctHighConfidence / recoverableCount,
        falseRecoveries,
        falseRecoveryRate: falseRecoveries / results.length,
        safeRefusals,
        safeRefusalRate: safeRefusals / unrecoverableCount,
        duplicateWithoutContext: {
          classification: ambiguous.classification,
          recommendedCandidateId: ambiguous.recommendedCandidateId,
          candidates: ambiguous.candidates.length,
        },
        results,
      };
      const evidencePath = process.env['JOURNEY_REPAIR_EVIDENCE'];
      if (evidencePath !== undefined && evidencePath !== '') {
        writeFileSync(evidencePath, `${JSON.stringify(metrics, null, 2)}\n`);
      }
    } finally {
      await browser.close();
      await closeServer(server);
    }
  }, 120_000);

  it('discovers live in Chromium, revalidates, applies and completes a fresh replay', async () => {
    const { server, origin } = await startFixtureServer();
    const dir = tempDir();
    try {
      const url = `${origin}/drifting/app-versions/v2/renamed.html`;
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: 'Live repair fixture',
        target: { url },
        presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [
          { id: 'step-001', action: 'navigate', url },
          {
            id: 'step-002',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Show summary' },
          },
        ],
      });
      const projectPath = join(dir, 'demo.journey.json');
      writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);

      const live = await discoverRepairCandidatesLive(project, {
        stepId: 'step-002',
        observedFailure: {
          stepId: 'step-002',
          status: 'failed',
          code: 'target-loss',
          reason: 'button "Show summary" not found',
        },
      });
      expect(live.discovery.classification).toBe('high-confidence');
      const candidateId = live.discovery.recommendedCandidateId;
      expect(candidateId).not.toBeNull();
      const candidate = live.discovery.candidates.find(
        (entry) => entry.candidateId === candidateId,
      )!;
      expect(candidate.evidence.name).toBe('View summary');
      expect(candidate.target).toEqual({
        strategy: 'role',
        role: 'button',
        name: 'View summary',
      });
      expect(candidate.reasons.length).toBeGreaterThan(0);

      const revalidated = revalidateRepairTarget(candidate.target!, live.snapshot, {
        action: 'click',
        candidateId: candidate.candidateId,
      });
      expect(revalidated.ok).toBe(true);
      expect(revalidated.matchCount).toBe(1);

      const proposal = buildRepairProposalFromCandidate(project, live.discovery, candidateId!, {
        observedFailure: {
          stepId: 'step-002',
          status: 'failed',
          code: 'target-loss',
          reason: 'button "Show summary" not found',
        },
      });
      expect(proposal.candidate).toMatchObject({
        candidateId,
        classification: 'high-confidence',
        selection: 'high-confidence',
      });
      const repairedPath = join(dir, 'repaired.journey.json');
      const applied = applyRepairProposal(projectPath, proposal, {
        outPath: repairedPath,
        reviewer: 'Repair test',
      });
      expect(applied.project.steps[1]).toMatchObject({
        target: { strategy: 'role', role: 'button', name: 'View summary' },
      });

      const replayed = await recordProject(projectSchema.parse(applied.project), {
        outputDir: join(dir, 'runs'),
        pace: 'fast',
        theme: 'dark',
        skipExport: true,
      });
      const manifest = JSON.parse(readFileSync(join(replayed.runDir, 'run.json'), 'utf8')) as {
        status: string;
      };
      expect(['completed', 'captured']).toContain(manifest.status);
      expect(replayed.videoPath).toBeNull();
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
