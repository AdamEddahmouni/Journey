import { planRunRecovery, type RunFailure } from '@journey/core';
import type { RunSummary } from '@shared/types';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunsPanel } from './RunsPanel.js';

const step = { index: 1, id: 'step-002', action: 'click', target: 'button "Save"' };

const ambiguous: RunFailure = {
  code: 'AMBIGUOUS_TARGET',
  stage: 'capture',
  message: 'Run stopped: ambiguous target button "Save" resolved to 2 elements; refusing to guess.',
  retryable: false,
  dispatchUncertain: false,
  ambiguous: true,
  step,
  candidates: ['Save in form: Billing', 'Save in form: Profile'],
};

const uncertain: RunFailure = {
  code: 'TARGET_NOT_FOUND',
  stage: 'capture',
  message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
  retryable: false,
  dispatchUncertain: true,
  ambiguous: false,
  priorInteractions: false,
  step,
};

const retryable: RunFailure = {
  code: 'TARGET_NOT_FOUND',
  stage: 'capture',
  message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
  retryable: true,
  dispatchUncertain: false,
  ambiguous: false,
  priorInteractions: false,
  step,
};

const freshReplay: RunFailure = {
  code: 'TARGET_NOT_FOUND',
  stage: 'capture',
  message: 'Timeout 5s exceeded: could not resolve button "Save" for "click".',
  retryable: false,
  dispatchUncertain: false,
  ambiguous: false,
  priorInteractions: true,
  step,
};

const exportFailure: RunFailure = {
  code: 'EXPORT_FAILED',
  stage: 'export',
  message: 'FFmpeg exited with code 1.',
  retryable: true,
  dispatchUncertain: false,
  ambiguous: false,
};

const runFor = (id: string, failure?: RunFailure): RunSummary => ({
  id,
  status: failure ? 'failed' : 'completed',
  createdAt: '2026-01-01T00:00:00.000Z',
  video: null,
  durationMs: null,
  frames: 0,
  ...(failure ? { failure, recovery: planRunRecovery(failure) } : {}),
});

const render = (runs: RunSummary[]): string =>
  renderToStaticMarkup(
    createElement(RunsPanel, {
      runs,
      exportFormat: 'mp4',
      busy: false,
      onExportFormat: () => {},
      onRefresh: () => {},
      onPlay: () => {},
      onExport: () => {},
      onRetry: () => {},
      onOpenProject: () => {},
      onReplan: () => {},
    }),
  );

describe('RunsPanel failure recovery', () => {
  it('shows an ambiguous failure with candidates and no retry button', () => {
    const markup = render([runFor('ambiguous', ambiguous)]);
    expect(markup).toContain('AMBIGUOUS_TARGET');
    expect(markup).toContain('step 2 (step-002) click on button &quot;Save&quot;');
    expect(markup).toContain('Save in form: Billing');
    expect(markup).toContain('Save in form: Profile');
    expect(markup).toContain('Edit step step-002');
    expect(markup).toContain('Open project');
    expect(markup).toContain('Retry is off:');
    expect(markup).toContain('matches several controls');
    expect(markup).not.toContain('aria-label="Retry run ambiguous"');
  });

  it('shows the uncertain-dispatch warning and hides retry', () => {
    const markup = render([runFor('uncertain', uncertain)]);
    expect(markup).toContain('may already have reached the page');
    expect(markup).toContain('Retry is off:');
    expect(markup).not.toContain('aria-label="Retry run uncertain"');
    expect(markup).toContain('aria-label="Edit failed step of run uncertain"');
  });

  it('offers retry only when the failure record allows it', () => {
    const markup = render([runFor('retryable', retryable)]);
    expect(markup).toContain('aria-label="Retry run retryable"');
    expect(markup).not.toContain('Retry is off:');
  });

  it('offers an explicit confirmed fresh replay when earlier interactions ran', () => {
    const markup = render([runFor('prior', freshReplay)]);
    expect(markup).toContain('aria-label="Start fresh replay of run prior"');
    expect(markup).toContain('Start fresh replay from step 1');
    expect(markup).toContain('Earlier completed steps may have changed the application');
    expect(markup).toContain('Retry is off:');
    expect(markup).toContain(
      'Earlier completed steps may have changed the application, so a plain retry is not safe',
    );
    expect(markup).not.toContain('aria-label="Retry run prior"');
    expect(markup).not.toContain('Confirm fresh replay of run prior');
  });

  it('warns that consequential-action permission is not inherited on a fresh replay', () => {
    const run = runFor('prior', freshReplay);
    run.recording = {
      schemaVersion: 1,
      theme: 'light',
      pace: 'fast',
      headed: false,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      guard: { noSideEffects: true },
      output: { skipExport: true, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: true,
        allowRequests: true,
        storageState: true,
      },
    };
    const markup = render([run]);
    expect(markup).toContain('Consequential-action permission is not inherited');
    expect(markup).toContain('aria-label="Start fresh replay of run prior"');
    expect(markup).not.toContain('canary-session');
  });

  it('offers the renewed-permission checkbox beside a safe retry', () => {
    const run = runFor('retry-permission', retryable);
    run.recording = {
      schemaVersion: 1,
      theme: 'light',
      pace: 'fast',
      headed: false,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      guard: { noSideEffects: true },
      output: { skipExport: true, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: true,
        allowRequests: false,
        storageState: false,
      },
    };
    const markup = render([run]);
    expect(markup).toContain('Consequential-action permission is not inherited');
    expect(markup).toContain(
      'aria-label="Renew consequential action permission for run retry-permission"',
    );
    expect(markup).toContain('aria-label="Retry run retry-permission"');
  });

  it('offers re-export for an export failure and leaves normal runs unchanged', () => {
    const failed = render([runFor('export-failed', exportFailure)]);
    expect(failed).toContain('aria-label="Re-export run export-failed"');
    expect(failed).not.toContain('aria-label="Retry run export-failed"');
    const normal = render([runFor('completed')]);
    expect(normal).not.toContain('Failure details');
    expect(normal).not.toContain('Retry run');
    expect(normal).toContain('aria-label="Open project of run completed"');
  });
});
