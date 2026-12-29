/**
 * Capability-grouped environment diagnostics and the previewable `doctor --fix`
 * repair plan. Checks are grouped so an unset optional AI provider never hides
 * a usable local recorder; repairs never elevate privileges.
 */

import { spawnSync } from 'node:child_process';
import {
  aiEndpointIssue,
  aiProviderFromEnv,
  checkChromium,
  chromiumInstallCommand,
  describeAiEndpoint,
  installPlaywrightChromium,
  MINIMUM_NODE_VERSION,
  supportsNodeVersion,
  type AiProviderConfig,
  type ChromiumCheck,
} from '@journey/core';
import type { CliRuntime } from './ci.js';

export type DoctorCapability = 'runtime' | 'recording' | 'export' | 'optional-ai' | 'project';

export type DoctorStatus = 'pass' | 'fail' | 'skipped';

export type CapabilityState = 'ready' | 'needs-attention' | 'not-configured';

export interface DoctorCheck {
  id: string;
  name: string;
  ok: boolean;
  capability: DoctorCapability;
  status: DoctorStatus;
  hint?: string | undefined;
}

export interface DoctorApplyResult {
  ok: boolean;
  message: string;
}

export interface DoctorDeps {
  nodeVersion: string;
  hasCommand(name: string): boolean;
  checkChromium(): ChromiumCheck;
  aiProvider(): AiProviderConfig | undefined;
  installChromium(stdio: 'inherit' | 'pipe'): DoctorApplyResult;
  chromiumInstallAvailable(): { display: string } | null;
}

export interface DoctorFixPlan {
  checkId: string;
  capability: DoctorCapability;
  kind: 'automatic' | 'manual';
  description: string;
  command?: string | undefined;
  manual?: string | undefined;
}

export interface DoctorAppliedFix {
  checkId: string;
  description: string;
  ok: boolean;
  message: string;
}

export interface PublicDoctorFixPlan {
  checkId: string;
  capability: DoctorCapability;
  kind: 'automatic' | 'manual';
  description: string;
  command?: string | undefined;
  manual?: string | undefined;
}

const CAPABILITY_GROUPS: ReadonlyArray<{ id: DoctorCapability; label: string }> = [
  { id: 'runtime', label: 'Runtime' },
  { id: 'recording', label: 'Recording (Chromium)' },
  { id: 'export', label: 'Video export (FFmpeg)' },
  { id: 'optional-ai', label: 'Optional AI planner' },
  { id: 'project', label: 'Project' },
];

const CAPABILITY_WORD: Record<DoctorCapability, string> = {
  runtime: 'runtime',
  recording: 'recording',
  export: 'export',
  'optional-ai': 'optional AI',
  project: 'project',
};

const STATE_LABEL: Record<CapabilityState, string> = {
  ready: 'ready',
  'needs-attention': 'needs attention',
  'not-configured': 'not configured',
};

export function defaultDoctorDeps(): DoctorDeps {
  return {
    nodeVersion: process.versions.node,
    hasCommand(name: string): boolean {
      return spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0;
    },
    checkChromium,
    aiProvider: () => aiProviderFromEnv(),
    installChromium(stdio) {
      const result = installPlaywrightChromium({ stdio });
      return {
        ok: result.ok,
        message: result.ok
          ? 'Installed Playwright Chromium.'
          : (result.error ??
            `Playwright install exited with code ${result.exitCode ?? 'unknown'}.`),
      };
    },
    chromiumInstallAvailable() {
      const plan = chromiumInstallCommand();
      return plan ? { display: plan.display } : null;
    },
  };
}

/** Collect every environment check with an explicit capability grouping. */
export function collectDoctorChecks(deps: DoctorDeps): DoctorCheck[] {
  const nodeOk = supportsNodeVersion(deps.nodeVersion);
  const checks: DoctorCheck[] = [
    {
      id: 'node',
      name: `Node.js >= ${MINIMUM_NODE_VERSION} (found ${deps.nodeVersion})`,
      ok: nodeOk,
      capability: 'runtime',
      status: nodeOk ? 'pass' : 'fail',
      hint: `Install Node.js ${MINIMUM_NODE_VERSION}+, 24 or 26 LTS (26 recommended) from https://nodejs.org.`,
    },
  ];

  const chromium = deps.checkChromium();
  const mismatch =
    !chromium.ok && chromium.otherInstalled && chromium.otherInstalled.length > 0
      ? `Playwright expects ${chromium.expected ?? 'a different Chromium build'}, but found ${chromium.otherInstalled.join(', ')}. Reinstall the matching browser build.`
      : undefined;
  checks.push({
    id: 'chromium',
    name: `Chromium for Playwright (${chromium.detail})`,
    ok: chromium.ok,
    capability: 'recording',
    status: chromium.ok ? 'pass' : 'fail',
    hint: mismatch ? `${mismatch} ${chromium.hint}` : chromium.hint,
  });

  const ffmpeg = deps.hasCommand('ffmpeg');
  checks.push({
    id: 'ffmpeg',
    name: 'FFmpeg available on PATH',
    ok: ffmpeg,
    capability: 'export',
    status: ffmpeg ? 'pass' : 'fail',
    hint: 'Install FFmpeg and ffprobe from the same installation and add its bin directory to PATH: https://ffmpeg.org/download.html',
  });
  const ffprobe = deps.hasCommand('ffprobe');
  checks.push({
    id: 'ffprobe',
    name: 'ffprobe available on PATH',
    ok: ffprobe,
    capability: 'export',
    status: ffprobe ? 'pass' : 'fail',
    hint: 'ffprobe ships with FFmpeg; add the same bin directory to PATH.',
  });

  // Optional AI configuration: unset is fine and shown as SKIP so the local
  // recorder and exporter stay visibly usable without any provider.
  const ai = deps.aiProvider();
  if (ai) {
    const { origin } = describeAiEndpoint(ai.baseUrl);
    const issue = aiEndpointIssue(ai.baseUrl);
    const ok = origin !== null && issue === null;
    checks.push({
      id: 'ai-config',
      name: `AI planner endpoint ${origin ?? `(invalid URL: ${ai.baseUrl})`}`,
      ok,
      capability: 'optional-ai',
      status: ok ? 'pass' : 'fail',
      hint:
        issue ?? 'Set JOURNEY_AI_BASE_URL to a valid http(s) endpoint, or unset the AI variables.',
    });
  } else {
    checks.push({
      id: 'ai-config',
      name: 'AI planner endpoint (not configured; deterministic planning works without it)',
      ok: true,
      capability: 'optional-ai',
      status: 'skipped',
    });
  }

  return checks;
}

/** One readable state per capability that has at least one check. */
export function summarizeCapabilities(
  checks: readonly DoctorCheck[],
): Record<string, CapabilityState> {
  const summary: Record<string, CapabilityState> = {};
  for (const group of CAPABILITY_GROUPS) {
    const groupChecks = checks.filter((check) => check.capability === group.id);
    if (groupChecks.length === 0) continue;
    if (groupChecks.some((check) => check.status === 'fail')) {
      summary[group.id] = 'needs-attention';
    } else if (groupChecks.every((check) => check.status === 'skipped')) {
      summary[group.id] = 'not-configured';
    } else {
      summary[group.id] = 'ready';
    }
  }
  return summary;
}

/** Print the capability-grouped report to the runtime's human output. */
export function printDoctorReport(
  runtime: CliRuntime,
  checks: readonly DoctorCheck[],
  capabilities: Record<string, CapabilityState>,
): void {
  for (const group of CAPABILITY_GROUPS) {
    const groupChecks = checks.filter((check) => check.capability === group.id);
    if (groupChecks.length === 0) continue;
    runtime.info(group.label);
    for (const check of groupChecks) {
      const label = check.status === 'pass' ? 'PASS' : check.status === 'fail' ? 'FAIL' : 'SKIP';
      runtime.info(`  ${label}  ${check.name}`);
      if (check.status === 'fail' && check.hint) runtime.info(`        fix: ${check.hint}`);
    }
  }
  const entries = CAPABILITY_GROUPS.filter((group) => group.id in capabilities).map(
    (group) => `${CAPABILITY_WORD[group.id]} ${STATE_LABEL[capabilities[group.id] ?? 'ready']}`,
  );
  runtime.info(`\nCapabilities: ${entries.join(' · ')}`);
}

/** Turn failed checks into previewable repairs; only supported items are automatic. */
export function planDoctorFixes(checks: readonly DoctorCheck[], deps: DoctorDeps): DoctorFixPlan[] {
  const plans: DoctorFixPlan[] = [];
  for (const check of checks) {
    if (check.ok) continue;
    if (check.id === 'chromium') {
      const install = deps.chromiumInstallAvailable();
      plans.push(
        install
          ? {
              checkId: check.id,
              capability: check.capability,
              kind: 'automatic',
              description: 'Install Playwright Chromium',
              command: install.display,
            }
          : {
              checkId: check.id,
              capability: check.capability,
              kind: 'manual',
              description: 'Install Playwright Chromium',
              manual: check.hint ?? 'Run: npx playwright install chromium',
            },
      );
      continue;
    }
    plans.push({
      checkId: check.id,
      capability: check.capability,
      kind: 'manual',
      description: check.name,
      manual: check.hint ?? 'Follow the fix hint above.',
    });
  }
  return plans;
}

export function toPublicFixPlan(plan: DoctorFixPlan): PublicDoctorFixPlan {
  return {
    checkId: plan.checkId,
    capability: plan.capability,
    kind: plan.kind,
    description: plan.description,
    ...(plan.command === undefined ? {} : { command: plan.command }),
    ...(plan.manual === undefined ? {} : { manual: plan.manual }),
  };
}

/** Show what `--apply` would do without changing anything. */
export function printFixPreview(runtime: CliRuntime, plans: readonly DoctorFixPlan[]): void {
  if (plans.length === 0) {
    runtime.info('\nNo supported repairs apply to the current checks.');
    return;
  }
  runtime.info('\nRepair preview (no changes applied):');
  for (const plan of plans) {
    runtime.info(
      `  ${plan.kind === 'automatic' ? 'AUTO  ' : 'MANUAL'}  [${CAPABILITY_WORD[plan.capability]}] ${plan.description}`,
    );
    if (plan.command) runtime.info(`            command: ${plan.command}`);
    if (plan.manual) runtime.info(`            manual:  ${plan.manual}`);
  }
  const hasAutomatic = plans.some((plan) => plan.kind === 'automatic');
  runtime.info(
    hasAutomatic
      ? '\nPreview only. Run "journey doctor --fix --apply" to run the supported repair(s). Manual steps are never run automatically, and nothing elevates privileges.'
      : '\nPreview only. These items need manual recovery; no command is run automatically.',
  );
}

/** Run only the supported automatic repairs and report each outcome. */
export async function applyDoctorFixes(
  runtime: CliRuntime,
  plans: readonly DoctorFixPlan[],
  deps: DoctorDeps,
): Promise<DoctorAppliedFix[]> {
  const applied: DoctorAppliedFix[] = [];
  for (const plan of plans) {
    if (plan.kind !== 'automatic') continue;
    runtime.info(`\nApplying: ${plan.description}`);
    if (plan.command) runtime.info(`  command: ${plan.command}`);
    const result = deps.installChromium(runtime.ci ? 'pipe' : 'inherit');
    applied.push({
      checkId: plan.checkId,
      description: plan.description,
      ok: result.ok,
      message: result.message,
    });
    runtime.info(`  ${result.ok ? 'Done' : 'Failed'}: ${result.message}`);
  }
  if (applied.length === 0) runtime.info('\nNo automatic repair applies to the current checks.');
  return applied;
}

/** List manual recovery steps that were never executed automatically. */
export function printManualFixes(runtime: CliRuntime, plans: readonly DoctorFixPlan[]): void {
  const manual = plans.filter((plan) => plan.kind === 'manual');
  if (manual.length === 0) return;
  runtime.info('\nManual steps (not run automatically):');
  for (const plan of manual) {
    runtime.info(
      `  [${CAPABILITY_WORD[plan.capability]}] ${plan.description}: ${plan.manual ?? 'Follow the fix hint above.'}`,
    );
  }
}
