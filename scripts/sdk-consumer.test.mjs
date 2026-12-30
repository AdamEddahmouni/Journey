import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkSdkConsumer } from './check-sdk-consumer.mjs';

describe('packed SDK consumer outside the workspace', () => {
  it('installs the packed @journey/sdk and runs the independent example', () => {
    // CI runs build before tests; if dist is absent, the script builds it.
    const distReady =
      existsSync(join(process.cwd(), 'packages/protocol/dist/index.js')) &&
      existsSync(join(process.cwd(), 'packages/core/dist/index.js')) &&
      existsSync(join(process.cwd(), 'packages/sdk/dist/index.js'));
    const report = checkSdkConsumer({ build: !distReady });
    expect(report.ok).toBe(true);
    expect(report.outsideWorkspace).toBe(true);
    expect(report.static.ok).toBe(true);
    expect(report.static.capabilities.apiVersion).toBe(1);
    expect(report.static.capabilities.modelFree).toBe(true);
    expect(report.static.capabilities.aiProviders).toBe(false);
    expect(report.static.capabilities.rawBrowserControl).toBe(false);
    expect(report.static.capabilities.shellAccess).toBe(false);
    expect(report.static.capabilities.credentialsHandling).toBe(false);
    expect(report.static.validation.valid).toBe(true);
    expect(report.static.invalidProject.valid).toBe(false);
    expect(report.static.repairPreview.hasDiff).toBe(true);
    expect(report.static.errors).toMatchObject({
      validationCode: 'invalid-options',
      validationJsonCode: 'invalid-options',
      validationIsSdkError: true,
      cancelledCode: 'cancelled',
      cancelledIsSdkError: true,
      confirmationCode: 'confirmation-required',
    });
    expect(report.declarations).toEqual({
      installed: true,
      runtimeExportsVerified: true,
      consumerTypecheck: true,
    });
  }, 120_000);
});
