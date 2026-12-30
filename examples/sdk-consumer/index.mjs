/**
 * Independent @journey/sdk consumer: capability discovery, validation,
 * structured failure diagnostics and a pure repair preview.
 *
 * It needs no browser, model provider or credentials. Run `node index.mjs`
 * from this package after installing the packed workspace tarballs.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJourney } from '@journey/sdk';

const here = dirname(fileURLToPath(import.meta.url));
const journey = createJourney();
const project = JSON.parse(readFileSync(join(here, 'example.journey.json'), 'utf8'));

const capabilities = journey.capabilities();
const validation = journey.validateProject(project);
const invalid = journey.validateProject({
  ...project,
  target: { url: 'file:///etc/passwd' },
});

const failure = journey.describeFailure(
  new Error('Timeout 5s exceeded: could not resolve button "Show result" for "click".'),
  { stage: 'capture', priorInteractions: false },
);
const recovery = journey.planRecovery(failure);

const proposal = journey.drift.previewRepair(project, {
  stepId: 'step-002',
  target: { strategy: 'role', role: 'button', name: 'View result' },
  reason: 'button label changed in app revision 2',
});

if (
  !validation.valid ||
  invalid.valid ||
  recovery.options.length === 0 ||
  proposal.changes.length === 0
) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        validation,
        invalid,
        recovery,
        repairPreview: proposal,
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      source: 'packed @journey/sdk',
      capabilities: {
        apiVersion: capabilities.apiVersion,
        coreVersion: capabilities.coreVersion,
        modelFree: capabilities.operations.planning.modelFree,
        aiProviders: capabilities.operations.planning.aiProviders,
        browserCapture: capabilities.operations.recording.browserCapture,
        drift: capabilities.operations.drift,
        batch: capabilities.operations.batch,
        rawBrowserControl: capabilities.safety.rawBrowserControl,
        shellAccess: capabilities.safety.shellAccess,
        credentialsHandling: capabilities.safety.credentialsHandling,
      },
      validation: {
        valid: validation.valid,
        issues: validation.issues.length,
        schemaIssues: validation.schemaIssues.length,
      },
      invalidProject: {
        valid: invalid.valid,
        schemaIssueCodes: invalid.schemaIssues.length,
      },
      failureDiagnostics: {
        code: failure.code,
        stage: failure.stage,
        retryable: failure.retryable,
        recoveryActions: recovery.options.map((option) => option.action),
      },
      repairPreview: {
        stepId: proposal.stepId,
        changes: proposal.changes.length,
        hasDiff: proposal.unifiedDiff.length > 0,
      },
    },
    null,
    2,
  ),
);
