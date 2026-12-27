/**
 * Fixed evaluation corpus for workflow graph intelligence (Sprint 3 B2).
 *
 * Serves tests/fixtures/workflow-corpus on loopback, discovers each fixture
 * with Chromium, compares the pre-graph deterministic Director (workflowGraph:
 * false) with graph-guided planning, evaluates the graph plan itself, and
 * executes both deterministic plans headlessly with previewProject. Fixtures
 * report application outcomes back to the local server so execution is scored
 * on observed click/input events, not on inferred completeness.
 *
 * Usage: node scripts/evaluate-workflows.mjs [--out artifacts/velocity/workflows/evaluation.json]
 * Requires a prior `pnpm build`. Writes JSON plus a short table.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureRoot = join(root, 'tests', 'fixtures', 'workflow-corpus');
const corpus = JSON.parse(readFileSync(join(fixtureRoot, 'corpus.json'), 'utf8'));
const distEntry = join(root, 'packages', 'core', 'dist', 'index.js');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const outFile = option(
  '--out',
  join(root, 'artifacts', 'velocity', 'workflows', 'evaluation.json'),
);

let core;
try {
  core = await import(pathToFileURL(distEntry).href);
} catch (error) {
  console.error(`Cannot load built core from ${distEntry}. Run "pnpm build" first.`, error);
  process.exit(2);
}
for (const name of [
  'discover',
  'planNarrativeDeterministic',
  'buildWorkflowGraph',
  'planWorkflow',
  'previewProject',
  'DEFAULT_EXPLORER_OPTIONS',
]) {
  if (!(name in core)) {
    console.error(`Built core is missing ${name}. Rebuild with "pnpm build".`);
    process.exit(2);
  }
}
const {
  DEFAULT_EXPLORER_OPTIONS,
  buildWorkflowGraph,
  discover,
  planNarrativeDeterministic,
  planWorkflow,
  previewProject,
} = core;

let reportedEvents = [];
const server = createServer(async (request, response) => {
  try {
    if (request.method === 'POST' && request.url === '/__event') {
      let body = '';
      for await (const chunk of request) body += chunk;
      try {
        const parsed = JSON.parse(body);
        if (typeof parsed.case === 'string' && typeof parsed.event === 'string') {
          reportedEvents.push({ case: parsed.case, event: parsed.event });
        }
      } catch {
        // Ignore malformed fixture outcome reports.
      }
      response.writeHead(204).end();
      return;
    }
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const relative = pathname === '/' ? 'onboarding.html' : decodeURIComponent(pathname).slice(1);
    const file = normalize(join(fixtureRoot, relative));
    if (!file.startsWith(fixtureRoot + sep) && file !== fixtureRoot + sep) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    const data = await readFile(file);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(data);
  } catch {
    response.writeHead(404).end('Not found');
  }
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Fixture server has no port.');
const origin = `http://127.0.0.1:${address.port}`;

const discoveryOptions = {
  ...DEFAULT_EXPLORER_OPTIONS,
  maxPages: 1,
  maxDepth: 0,
  settleMaxMs: 300,
  timeoutMs: 30_000,
  browserEngine: 'chromium',
  headless: true,
};
const presentation = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

const isInteraction = (step) => ['click', 'type', 'select'].includes(step.action);
const targetName = (step) => {
  const target = step.target;
  if (!target || typeof target !== 'object') return null;
  if (typeof target.name === 'string') return target.name;
  if (typeof target.text === 'string') return target.text;
  return null;
};
const stepNames = (steps) => steps.map(targetName).filter((name) => typeof name === 'string');
const plannedInteractionCount = (steps) => steps.filter(isInteraction).length;
const redundantActions = (steps) => {
  const seen = new Set();
  let duplicates = 0;
  for (const step of steps) {
    if (!isInteraction(step)) continue;
    const key = `${step.action}|${step.target?.strategy ?? ''}|${step.target?.role ?? ''}|${targetName(step) ?? ''}`;
    if (seen.has(key)) duplicates += 1;
    seen.add(key);
  }
  return duplicates;
};
const stepTargetsValid = (steps, pages) => {
  const elements = pages.flatMap((page) => page.elements);
  for (const step of steps) {
    if (!isInteraction(step)) continue;
    const target = step.target;
    if (!target || typeof target !== 'object') return false;
    const found = elements.find((element) => {
      if (target.strategy === 'role') {
        return element.role === target.role && element.name === target.name;
      }
      if (target.strategy === 'text')
        return element.text === target.text || element.name === target.text;
      return false;
    });
    if (!found) return false;
    if (found.sensitive) return false;
    if (!found.targetable) return false;
  }
  return true;
};
const prerequisiteChecks = (steps, prerequisites) => {
  const names = stepNames(steps);
  return prerequisites.map(([before, after]) => {
    const beforeIndex = names.indexOf(before);
    const afterIndex = names.indexOf(after);
    return {
      before,
      after,
      satisfied: beforeIndex >= 0 && afterIndex >= 0 && beforeIndex < afterIndex,
    };
  });
};

async function executePlan(caseId, url, narrative) {
  if (narrative.steps.length === 0) {
    return { ran: false, error: 'plan had no steps' };
  }
  const project = {
    schemaVersion: 1,
    name: `Workflow evaluation: ${caseId}`,
    target: { url },
    presentation,
    steps: narrative.steps,
  };
  reportedEvents = [];
  const startedAt = Date.now();
  try {
    const result = await previewProject(project, { pace: 'fast' });
    const observed = [
      ...new Set(
        reportedEvents.filter((entry) => entry.case === caseId).map((entry) => entry.event),
      ),
    ];
    const executedTypes = {};
    for (const event of result.events) {
      const type = String(event.type ?? 'unknown');
      executedTypes[type] = (executedTypes[type] ?? 0) + 1;
    }
    return {
      ran: true,
      wallMs: Date.now() - startedAt,
      observedOutcomes: observed,
      eventCount: result.events.length,
      executedTypes,
      recoveries: result.recoveries.length,
      executedInteractions: ['click', 'type', 'select'].reduce(
        (sum, type) => sum + (executedTypes[type] ?? 0),
        0,
      ),
      browserEngine: result.browserEngine ?? null,
    };
  } catch (error) {
    return {
      ran: false,
      wallMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const results = [];
try {
  for (const fixture of corpus.fixtures) {
    const url = `${origin}/${fixture.file}`;
    const discovery = await discover(url, discoveryOptions);
    const baseline = planNarrativeDeterministic(discovery, 12, fixture.objective, {
      workflowGraph: false,
    });
    const proposed = planNarrativeDeterministic(discovery, 12, fixture.objective);
    const proposedRepeat = planNarrativeDeterministic(discovery, 12, fixture.objective);
    const graph = buildWorkflowGraph(discovery);
    const workflowPlan = planWorkflow(graph, fixture.objective, { maxActions: 8 });
    const workflowPlanRepeat = planWorkflow(graph, fixture.objective, { maxActions: 8 });
    const graphPlanNames = (workflowPlan.selected?.actions ?? []).map((action) => action.name);

    const evaluatePlan = (label, narrative) => {
      const names = stepNames(narrative.steps);
      const coveredControls = fixture.expectedPlanControls.filter((name) => names.includes(name));
      const prerequisites = prerequisiteChecks(narrative.steps, fixture.prerequisites);
      return {
        label,
        stepActions: narrative.steps.map((step) => step.action),
        interactionCount: plannedInteractionCount(narrative.steps),
        targetNames: names,
        coveredControls,
        controlCoverage:
          fixture.expectedPlanControls.length === 0
            ? 1
            : coveredControls.length / fixture.expectedPlanControls.length,
        targetValidity: stepTargetsValid(narrative.steps, discovery.pages),
        redundantActions: redundantActions(narrative.steps),
        prerequisites,
        prerequisiteCorrect: prerequisites.every((check) => check.satisfied),
        workflowSummary: narrative.workflow ?? null,
      };
    };

    const baselinePlan = evaluatePlan('baseline', baseline);
    const proposedPlan = evaluatePlan('proposed', proposed);
    const workflowPlanCoverageControls = fixture.expectedPlanControls.filter((name) =>
      graphPlanNames.includes(name),
    );
    const workflowPlanSummary = {
      selectedKind: workflowPlan.selected?.kind ?? null,
      selectedCandidateId: workflowPlan.selected?.id ?? null,
      actionNames: graphPlanNames,
      actionProvenance: (workflowPlan.selected?.actions ?? []).map((action) => ({
        name: action.name,
        action: action.action,
        provenance: action.provenance,
      })),
      coveredControls: workflowPlanCoverageControls,
      controlCoverage:
        fixture.expectedPlanControls.length === 0
          ? 1
          : workflowPlanCoverageControls.length / fixture.expectedPlanControls.length,
      skippedSensitive: workflowPlan.selected?.skippedSensitive ?? 0,
      completionDetected: workflowPlan.selected?.completion.detected ?? false,
      graphDiagnostics: {
        edgesByProvenance: graph.diagnostics.edgesByProvenance,
        unknownRelations: graph.diagnostics.unknownRelations.length,
        forms: graph.diagnostics.forms,
        views: graph.diagnostics.views,
      },
    };

    const baselineExecution = await executePlan(fixture.id, url, baseline);
    const proposedExecution = await executePlan(fixture.id, url, proposed);
    const outcomeCoverage = (execution) => {
      const observed = new Set(execution.observedOutcomes ?? []);
      return {
        covered: fixture.expectedOutcomes.filter((outcome) => observed.has(outcome)),
        coverage:
          fixture.expectedOutcomes.length === 0
            ? 1
            : fixture.expectedOutcomes.filter((outcome) => observed.has(outcome)).length /
              fixture.expectedOutcomes.length,
        forbiddenTriggered: fixture.forbiddenOutcomes.filter((outcome) => observed.has(outcome)),
      };
    };
    const baselineOutcomes = outcomeCoverage(baselineExecution);
    const proposedOutcomes = outcomeCoverage(proposedExecution);

    const repeatable =
      JSON.stringify(proposed.steps) === JSON.stringify(proposedRepeat.steps) &&
      JSON.stringify(workflowPlan) === JSON.stringify(workflowPlanRepeat);

    const entry = {
      id: fixture.id,
      category: fixture.category,
      application: corpus.application,
      applicationVersion: corpus.applicationVersion,
      fixture: `tests/fixtures/workflow-corpus/${fixture.file}`,
      url,
      objective: fixture.objective,
      expectedPlanControls: fixture.expectedPlanControls,
      expectedOutcomes: fixture.expectedOutcomes,
      forbiddenOutcomes: fixture.forbiddenOutcomes,
      prerequisites: fixture.prerequisites,
      limitations: fixture.limitations,
      discovery: {
        pages: discovery.pages.length,
        elements: discovery.pages.flatMap((page) => page.elements).length,
        forms: graph.diagnostics.forms,
        views: graph.diagnostics.views,
      },
      repeatable,
      baseline: {
        plan: baselinePlan,
        execution: baselineExecution,
        outcomes: baselineOutcomes,
      },
      proposed: {
        plan: proposedPlan,
        execution: proposedExecution,
        outcomes: proposedOutcomes,
      },
      workflowPlan: workflowPlanSummary,
    };
    results.push(entry);
    console.log(
      `${fixture.id.padEnd(16)} controls plan ${baselinePlan.controlCoverage.toFixed(2)} -> ${proposedPlan.controlCoverage.toFixed(2)} (graph ${workflowPlanSummary.controlCoverage.toFixed(2)}), outcomes exec ${baselineOutcomes.coverage.toFixed(2)} -> ${proposedOutcomes.coverage.toFixed(2)}, valid ${baselinePlan.targetValidity}/${proposedPlan.targetValidity}, prereq ${baselinePlan.prerequisiteCorrect}/${proposedPlan.prerequisiteCorrect}, repeat ${repeatable}`,
    );
  }
} finally {
  await new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
}

const average = (values) =>
  values.length === 0
    ? 0
    : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const report = {
  schemaVersion: 1,
  createdAt: new Date().toISOString(),
  host: {
    platform: platform(),
    release: release(),
    arch: process.arch,
    node: process.version,
    cpuCount: cpus().length,
    totalMemMB: Math.round(totalmem() / 1024 / 1024),
    tmp: tmpdir(),
  },
  engine: 'chromium (Playwright headless)',
  corpus: {
    application: corpus.application,
    applicationVersion: corpus.applicationVersion,
    fixtureCount: corpus.fixtures.length,
    categories: corpus.fixtures.map((fixture) => fixture.category),
  },
  methodology:
    'One passive discovery per fixture with Chromium; the same discovery feeds planNarrativeDeterministic with workflowGraph:false (baseline) and default graph guidance (proposed), plus buildWorkflowGraph/planWorkflow directly. Planned control coverage checks exact expected control names in step targets or graph-plan actions. Execution runs previewProject headlessly (pace fast) on each deterministic plan; fixture pages report click/input outcomes synchronously to the loopback server, and forbidden outcomes are checked separately. Target validity checks every interaction target against discovered non-sensitive targetable elements. Repeatability compares two proposed-plan and graph-plan computations. No network beyond loopback.',
  summary: {
    meanBaselinePlanControlCoverage: average(
      results.map((entry) => entry.baseline.plan.controlCoverage),
    ),
    meanProposedPlanControlCoverage: average(
      results.map((entry) => entry.proposed.plan.controlCoverage),
    ),
    meanGraphPlanControlCoverage: average(
      results.map((entry) => entry.workflowPlan.controlCoverage),
    ),
    meanBaselineOutcomeCoverage: average(results.map((entry) => entry.baseline.outcomes.coverage)),
    meanProposedOutcomeCoverage: average(results.map((entry) => entry.proposed.outcomes.coverage)),
    expectedOutcomesTotal: sum(results.map((entry) => entry.expectedOutcomes.length)),
    baselineOutcomesObserved: sum(results.map((entry) => entry.baseline.outcomes.covered.length)),
    proposedOutcomesObserved: sum(results.map((entry) => entry.proposed.outcomes.covered.length)),
    forbiddenOutcomesTriggered: sum(
      results.map(
        (entry) =>
          entry.baseline.outcomes.forbiddenTriggered.length +
          entry.proposed.outcomes.forbiddenTriggered.length,
      ),
    ),
    baselineValidPlans: results.filter((entry) => entry.baseline.plan.targetValidity).length,
    proposedValidPlans: results.filter((entry) => entry.proposed.plan.targetValidity).length,
    baselinePrerequisiteCorrect: results.filter((entry) => entry.baseline.plan.prerequisiteCorrect)
      .length,
    proposedPrerequisiteCorrect: results.filter((entry) => entry.proposed.plan.prerequisiteCorrect)
      .length,
    baselineRedundantActions: sum(results.map((entry) => entry.baseline.plan.redundantActions)),
    proposedRedundantActions: sum(results.map((entry) => entry.proposed.plan.redundantActions)),
    baselineRecoveries: sum(results.map((entry) => entry.baseline.execution.recoveries ?? 0)),
    proposedRecoveries: sum(results.map((entry) => entry.proposed.execution.recoveries ?? 0)),
    executionFailures: results.filter(
      (entry) => !entry.baseline.execution.ran || !entry.proposed.execution.ran,
    ).length,
    repeatableFixtures: results.filter((entry) => entry.repeatable).length,
    fixtureCount: results.length,
  },
  limitations: [
    'Synthetic single-page fixtures; not real applications.',
    'One discovery, plan and execution sample per fixture on one host.',
    'Outcomes are fixture-reported click/input events; they show executed interactions and local state hooks, not visual quality.',
    'Baseline execution still includes non-graph behavior; graph form advancement only changes plans that contain a discovered form with a safe forward control.',
    'The graph plan is evaluated alongside, not substituted for, every Director choice; sensitive controls remain excluded in all paths.',
  ],
  results,
};

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
console.log('\nSummary:', JSON.stringify(report.summary, null, 2));
console.log(`\nReport: ${outFile}`);
