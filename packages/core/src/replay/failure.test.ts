import type { JourneyStep } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { ActorAbortError, AmbiguousTargetError, HiddenControlError } from '../actor/index.js';
import { SafetyError, SideEffectBlockedError } from '../safety/index.js';
import {
  describeRunFailure,
  MAX_FAILURE_CANDIDATES,
  MAX_FAILURE_MESSAGE,
  planRunRecovery,
  runFailureSchema,
  type RunFailure,
} from './failure.js';

const clickStep = {
  id: 'step-003',
  action: 'click',
  target: { strategy: 'role', role: 'button', name: 'Save' },
} as const satisfies JourneyStep;

const stepContext = { index: 2, step: clickStep };

describe('structured run failures', () => {
  it('classifies an ambiguous target with bounded candidates and no retry', () => {
    const error = new AmbiguousTargetError('Run stopped: ambiguous target button "Save".', [
      'Save (candidate 1)',
      'Save in Billing',
      'Save in Profile',
      'Save in Footer',
      'Save in Header',
      'Save in Extra',
    ]);
    const failure = describeRunFailure(error, { stage: 'capture', step: stepContext });
    expect(failure).toMatchObject({
      code: 'AMBIGUOUS_TARGET',
      stage: 'capture',
      ambiguous: true,
      dispatchUncertain: false,
      retryable: false,
      step: { index: 2, id: 'step-003', action: 'click', target: 'button "Save"' },
    });
    expect(failure.candidates).toHaveLength(MAX_FAILURE_CANDIDATES);
    expect(failure.candidates).not.toContain('Save in Extra');
    expect(runFailureSchema.parse(failure)).toEqual(failure);
  });

  it.each([
    [
      new HiddenControlError('Refusing to click "Save": the control is disabled.'),
      'HIDDEN_CONTROL',
      'capture',
      false,
    ],
    [
      new SafetyError('Refusing to click "Delete": consequential action.'),
      'SAFETY_BLOCKED',
      'capture',
      false,
    ],
    [
      new SideEffectBlockedError([
        { method: 'POST', origin: 'http://localhost:3000', path: '/api/save' },
      ]),
      'NO_SIDE_EFFECTS_BLOCKED',
      'guard',
      false,
    ],
    [new ActorAbortError('Run cancelled.'), 'CANCELLED', 'capture', true],
    [
      new Error('Assertion failed: heading "Done" was not visible.'),
      'ASSERTION_FAILED',
      'capture',
      true,
    ],
    [
      new Error('Maximum recording duration (180 s) exceeded.'),
      'DURATION_EXCEEDED',
      'capture',
      false,
    ],
  ] as const)('classifies %s', (error, code, stage, retryable) => {
    const failure = describeRunFailure(error, { stage: 'capture', step: stepContext });
    expect(failure.code).toBe(code);
    expect(failure.stage).toBe(stage);
    expect(failure.retryable).toBe(retryable);
    expect(failure.ambiguous).toBe(false);
    expect(failure.dispatchUncertain).toBe(false);
  });

  it('classifies a timeout that could not resolve a target as retryable', () => {
    const timeout = Object.assign(new Error('Timeout 5000ms exceeded.'), { name: 'TimeoutError' });
    const failure = describeRunFailure(timeout, { stage: 'capture', step: stepContext });
    expect(failure).toMatchObject({
      code: 'TARGET_NOT_FOUND',
      retryable: true,
      dispatchUncertain: false,
    });
  });

  it('marks a step whose input may have reached the page as uncertain and not retryable', () => {
    const timeout = Object.assign(
      new Error('locator.pressSequentially: Timeout 10000ms exceeded.'),
      {
        name: 'TimeoutError',
      },
    );
    const failure = describeRunFailure(timeout, {
      stage: 'capture',
      step: stepContext,
      dispatchUncertain: true,
    });
    expect(failure).toMatchObject({
      code: 'TARGET_NOT_FOUND',
      dispatchUncertain: true,
      retryable: false,
      ambiguous: false,
    });
  });

  it('uses explicit cancellation and stage for setup and export failures', () => {
    expect(
      describeRunFailure(new Error('Target page closed.'), { stage: 'capture', cancelled: true }),
    ).toMatchObject({ code: 'CANCELLED' });
    expect(
      describeRunFailure(new Error('spawn chromium ENOENT'), { stage: 'setup' }),
    ).toMatchObject({ code: 'SETUP_FAILED', stage: 'setup', retryable: true });
    expect(
      describeRunFailure(new Error('FFmpeg exited with code 1'), { stage: 'export' }),
    ).toMatchObject({
      code: 'EXPORT_FAILED',
      stage: 'export',
      retryable: true,
      dispatchUncertain: false,
    });
    expect(
      describeRunFailure(new Error('No browser frames were captured; nothing to export.'), {
        stage: 'export',
      }),
    ).toMatchObject({ code: 'CAPTURE_FAILED', stage: 'export', retryable: true });
  });

  it('bounds and cleans hostile messages and candidate descriptions', () => {
    const long = 'x'.repeat(2_000);
    const error = new AmbiguousTargetError(`Run stopped:\u0000\n${long}`, [
      `Save\u0007 ${long}`,
      '   ',
    ]);
    const failure = describeRunFailure(error, { stage: 'capture', step: stepContext });
    expect(failure.message.length).toBeLessThanOrEqual(MAX_FAILURE_MESSAGE);
    expect(failure.message).not.toMatch(/\p{Cc}/u);
    expect(failure.candidates).toHaveLength(1);
    expect(failure.candidates?.[0]?.length).toBeLessThanOrEqual(301);
    // A manifest must never carry raw markup from the page.
    const html = new AmbiguousTargetError('Run stopped: <button onclick="x">Save</button>', []);
    const cleaned = describeRunFailure(html, { stage: 'capture' }).message;
    expect(cleaned).not.toContain('<button');
    expect(cleaned).not.toContain('</button>');
    expect(cleaned).toContain('Save');
    expect(runFailureSchema.safeParse({ code: 'NOT_A_CODE' }).success).toBe(false);
  });

  it('redacts credentials, query values, tokens, emails and local paths from diagnostics', () => {
    const rawUrl =
      'https://alice:TOP_SECRET_PASSWORD@example.test/callback?access_token=CANARY_TOKEN_123&account=CANARY_ACCOUNT_9#CANARY_FRAGMENT';
    const navigateStep = {
      id: 'step-001',
      action: 'navigate',
      url: rawUrl,
    } as const satisfies JourneyStep;
    const message = `page.goto failed for ${rawUrl} with Bearer CANARY_BEARER_TOKEN and sk-CANARY1234567890, user alice@example.test at /home/alice/private/notes.txt, reference ACC-123456789`;
    const failure = describeRunFailure(new Error(message), {
      stage: 'capture',
      step: { index: 0, step: navigateStep },
    });
    const serialized = JSON.stringify(failure);
    for (const secret of [
      'TOP_SECRET_PASSWORD',
      'alice',
      'CANARY_TOKEN_123',
      'CANARY_ACCOUNT_9',
      'CANARY_FRAGMENT',
      'CANARY_BEARER_TOKEN',
      'sk-CANARY1234567890',
      'alice@example.test',
      '/home/alice/private/notes.txt',
      '123456789',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(failure.step?.target).toContain('https://example.test/callback');
    expect(failure.step?.target).toContain('access_token=redacted');
    expect(failure.step?.target).toContain('account=redacted');
    expect(failure.message).toContain('Bearer [redacted]');
    expect(failure.message).toContain('[local-path]');
    expect(runFailureSchema.parse(failure)).toEqual(failure);
  });

  it('redacts common provider keys, data URLs, UUIDs, spaced paths and key/value pairs', () => {
    const message = [
      'Google key AIzaSyD-CANARY_GOOGLE_KEY_12345',
      'hf_CANARY_HF_KEY_12345',
      'xai-CANARY_XAI_KEY_12345',
      'gsk_CANARY_GROQ_KEY_12345',
      'pplx-CANARY_PPLX_KEY_12345',
      'npm_CANARY_NPM_TOKEN_12345',
      'Basic dXNlcjpDQU5BUllfUEFTUw==',
      'data:image/png;base64,Q0FOQVJZX0RBVEE=',
      'account 123e4567-e89b-12d3-a456-426614174000',
      'file "/home/alice/private dir/secret.txt"',
      'win C:\\Users\\alice\\secret file.txt',
      'access_token=CANARY_OUTSIDE_TOKEN',
    ].join(', ');
    const failure = describeRunFailure(new Error(message), { stage: 'capture' });
    const serialized = JSON.stringify(failure);
    for (const secret of [
      'CANARY_GOOGLE',
      'CANARY_HF',
      'CANARY_XAI',
      'CANARY_GROQ',
      'CANARY_PPLX',
      'CANARY_NPM',
      'dXNlcjpDQU5BUllfUEFTUw',
      'Q0FOQVJZX0RBVEE',
      '123e4567-e89b-12d3-a456-426614174000',
      'alice',
      'private dir',
      'secret.txt',
      'secret file.txt',
      'CANARY_OUTSIDE_TOKEN',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(failure.message).toContain('Basic [redacted]');
    expect(failure.message).toContain('[data-url]');
    expect(failure.message).toContain('[redacted-id]');
    expect(failure.message).toContain('[local-path]');
    expect(failure.message).toContain('access_token=redacted');
  });
});

describe('recovery plans', () => {
  const failureFor = (
    error: unknown,
    options: { dispatchUncertain?: boolean; priorInteractions?: boolean } = {},
  ): RunFailure =>
    describeRunFailure(error, {
      stage: 'capture',
      step: stepContext,
      dispatchUncertain: options.dispatchUncertain,
      priorInteractions: options.priorInteractions,
    });

  it('offers retry only for a safe, non-ambiguous, non-uncertain failure', () => {
    const timeout = Object.assign(new Error('Timeout 5000ms exceeded.'), { name: 'TimeoutError' });
    const plan = planRunRecovery(failureFor(timeout));
    expect(plan.options.map((option) => option.action)).toEqual([
      'retry',
      'edit-step',
      'replan',
      'open-project',
    ]);
    expect(plan.blocked).toEqual([]);
    const retry = plan.options.find((option) => option.action === 'retry');
    expect(retry?.requiresUserChoice).toBe(false);
    // Retry always starts a fresh recording; the label must say so plainly.
    expect(retry?.label).toBe('Retry from step 1');
    expect(retry?.reason).toMatch(/from step 1/);
  });

  it('offers only an explicit fresh replay when earlier interactions completed', () => {
    const timeout = Object.assign(new Error('Timeout 5000ms exceeded.'), { name: 'TimeoutError' });
    const failure = failureFor(timeout, { priorInteractions: true });
    expect(failure).toMatchObject({
      code: 'TARGET_NOT_FOUND',
      retryable: false,
      dispatchUncertain: false,
      priorInteractions: true,
    });
    const plan = planRunRecovery(failure);
    expect(plan.options.map((option) => option.action)).not.toContain('retry');
    const replay = plan.options.find((option) => option.action === 'fresh-replay');
    expect(replay).toMatchObject({
      label: 'Start fresh replay from step 1',
      requiresUserChoice: true,
    });
    expect(replay?.reason).toMatch(/Earlier completed steps interacted/);
    expect(plan.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /Earlier completed steps may have changed/,
    );
  });

  it('treats an older failure record without priorInteractions as needing confirmation', () => {
    const older: RunFailure = {
      code: 'TARGET_NOT_FOUND',
      stage: 'capture',
      message: 'Timeout 5s exceeded.',
      retryable: true,
      dispatchUncertain: false,
      ambiguous: false,
    };
    const plan = planRunRecovery(older);
    expect(plan.options.map((option) => option.action)).not.toContain('retry');
    expect(plan.options.find((option) => option.action === 'fresh-replay')).toMatchObject({
      requiresUserChoice: true,
    });
  });

  it('never offers retry for an ambiguous target and surfaces the choices', () => {
    const error = new AmbiguousTargetError('Run stopped: ambiguous target button "Save".', [
      'Save in Billing',
      'Save in Profile',
    ]);
    const plan = planRunRecovery(failureFor(error));
    expect(plan.options.map((option) => option.action)).toEqual([
      'select-target',
      'edit-step',
      'replan',
      'open-project',
    ]);
    const select = plan.options.find((option) => option.action === 'select-target');
    expect(select?.requiresUserChoice).toBe(true);
    expect(select?.candidates).toEqual(['Save in Billing', 'Save in Profile']);
    expect(plan.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /matches several controls/,
    );
  });

  it('never offers retry when the dispatch outcome is uncertain', () => {
    const plan = planRunRecovery(
      failureFor(new Error('locator.click: Target closed'), { dispatchUncertain: true }),
    );
    expect(plan.options.map((option) => option.action)).not.toContain('retry');
    expect(plan.options.map((option) => option.action)).toContain('edit-step');
    expect(plan.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /may already have reached the page/,
    );
  });

  it('keeps retry blocked even when a hand-crafted record claims it is retryable', () => {
    const uncertain: RunFailure = {
      code: 'TARGET_NOT_FOUND',
      stage: 'capture',
      message: 'Timeout',
      retryable: true,
      dispatchUncertain: true,
      ambiguous: false,
    };
    expect(planRunRecovery(uncertain).options.map((option) => option.action)).not.toContain(
      'retry',
    );
    const ambiguous: RunFailure = {
      code: 'AMBIGUOUS_TARGET',
      stage: 'capture',
      message: 'Run stopped',
      retryable: true,
      dispatchUncertain: false,
      ambiguous: true,
      candidates: ['A', 'B'],
    };
    const plan = planRunRecovery(ambiguous);
    expect(plan.options.map((option) => option.action)).not.toContain('retry');
    expect(
      plan.options.find((option) => option.action === 'select-target')?.requiresUserChoice,
    ).toBe(true);
  });

  it('blocks retry for safety, hidden controls and the duration limit', () => {
    for (const error of [
      new SafetyError('Refusing to click "Delete".'),
      new HiddenControlError('Refusing to click "Save": hidden.'),
      new Error('Maximum recording duration (180 s) exceeded.'),
    ]) {
      const plan = planRunRecovery(failureFor(error));
      expect(plan.options.map((option) => option.action)).not.toContain('retry');
      expect(plan.blocked.find((block) => block.action === 'retry')?.reason).toBeTruthy();
    }
  });

  it('offers re-export instead of retry for an export failure', () => {
    const exportFailure = describeRunFailure(new Error('FFmpeg exited with code 1'), {
      stage: 'export',
      step: null,
      priorInteractions: true,
    });
    const plan = planRunRecovery(exportFailure);
    expect(plan.options.map((option) => option.action)).toEqual(['re-export', 'open-project']);
    expect(plan.blocked.find((block) => block.action === 'retry')?.reason).toMatch(/re-export/);
    const noFrames = planRunRecovery(
      describeRunFailure(new Error('No browser frames were captured; nothing to export.'), {
        stage: 'export',
      }),
    );
    expect(noFrames.options.map((option) => option.action)).toEqual(['open-project']);
    expect(noFrames.blocked.find((block) => block.action === 'retry')?.reason).toMatch(
      /No frames were captured/,
    );
  });
});
