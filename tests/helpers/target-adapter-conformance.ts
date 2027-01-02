import { describe, expect, it } from 'vitest';
import {
  TARGET_ADAPTER_OPERATIONS,
  type TargetAdapter,
  type TargetAdapterOperation,
  type TargetCallOptions,
  type TargetCapabilities,
  type TargetIdentity,
} from '../../packages/core/src/target/contract.js';

/** Valid and malformed inputs used to exercise one adapter family. */
export interface TargetAdapterConformanceInputs<TAction, TLaunch, TCondition, TAssertion> {
  /** Required when the adapter reports `launchOrAttach`. */
  launch?: TLaunch;
  /** Required when the adapter reports `interact`. */
  action?: TAction;
  /** Required when the adapter reports `synchronize`. */
  condition?: TCondition;
  /** Required when the adapter reports `verifyState`. */
  assertion?: TAssertion;
  /** Required when the adapter reports `interact`. */
  invalidAction?: unknown;
  /** Required when the adapter reports `synchronize`. */
  invalidCondition?: unknown;
}

export interface TargetAdapterConformanceOptions<TAction, TLaunch, TCondition, TAssertion> {
  name: string;
  createAdapter(): TargetAdapter<TAction, TLaunch, TCondition, TAssertion>;
  /** Resolved at test time, after any suite setup hooks have run. */
  inputs(): TargetAdapterConformanceInputs<TAction, TLaunch, TCondition, TAssertion>;
  /**
   * Optional snapshot of side-effecting state. When supplied, unsupported,
   * pre-aborted and malformed calls must leave it unchanged.
   */
  state?(adapter: TargetAdapter<TAction, TLaunch, TCondition, TAssertion>): unknown;
}

const CONFORMANCE_OPERATIONS = [
  'discover',
  'launchOrAttach',
  'observe',
  'interact',
  'capture',
  'synchronize',
  'verifyState',
  'reset',
] as const satisfies readonly TargetAdapterOperation[];

type ConformanceOperation = (typeof CONFORMANCE_OPERATIONS)[number];
type UntypedAdapter = TargetAdapter<unknown, unknown, unknown, unknown>;
type UntypedInputs = TargetAdapterConformanceInputs<unknown, unknown, unknown, unknown>;

interface ResultShape {
  ok: boolean;
  code?: string;
  detail?: string;
}

function asUntyped<TAction, TLaunch, TCondition, TAssertion>(
  adapter: TargetAdapter<TAction, TLaunch, TCondition, TAssertion>,
): UntypedAdapter {
  return adapter as unknown as UntypedAdapter;
}

function inputsOf<TAction, TLaunch, TCondition, TAssertion>(
  inputs: TargetAdapterConformanceInputs<TAction, TLaunch, TCondition, TAssertion>,
): UntypedInputs {
  return inputs as unknown as UntypedInputs;
}

function requiredInput<T>(value: T | undefined, label: string, adapterName: string): T {
  if (value === undefined) {
    throw new Error(`${adapterName}: inputs() must provide a value for ${label}.`);
  }
  return value;
}

async function invokeOperation(
  adapter: UntypedAdapter,
  operation: ConformanceOperation,
  inputs: UntypedInputs,
  callOptions: TargetCallOptions = {},
): Promise<ResultShape> {
  switch (operation) {
    case 'discover':
      return adapter.discover(callOptions);
    case 'launchOrAttach':
      return adapter.launchOrAttach(inputs.launch, callOptions);
    case 'observe':
      return adapter.observe(callOptions);
    case 'interact':
      return adapter.interact(inputs.action, callOptions);
    case 'capture':
      return adapter.capture(callOptions);
    case 'synchronize':
      return adapter.synchronize(inputs.condition, callOptions);
    case 'verifyState':
      return adapter.verifyState(inputs.assertion, callOptions);
    case 'reset':
      return adapter.reset(callOptions);
  }
}

async function launchIfSupported(
  adapter: UntypedAdapter,
  capabilities: TargetCapabilities,
  inputs: UntypedInputs,
  adapterName: string,
): Promise<void> {
  if (!capabilities.operations.includes('launchOrAttach')) return;
  const launch = requiredInput(inputs.launch, 'launch', adapterName);
  const result = await adapter.launchOrAttach(launch, {});
  expect(result).toMatchObject({ ok: true });
}

function expectIdentity(target: TargetIdentity): void {
  expect(typeof target.id).toBe('string');
  expect(target.id.length).toBeGreaterThan(0);
  expect(target.id.length).toBeLessThanOrEqual(256);
  expect(/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(target.id)).toBe(false);
  expect(typeof target.family).toBe('string');
  expect(target.family.length).toBeGreaterThan(0);
  expect(target.family.length).toBeLessThanOrEqual(60);
  if (target.label !== undefined) {
    expect(typeof target.label).toBe('string');
    expect(target.label.length).toBeLessThanOrEqual(300);
  }
  if (target.metadata !== undefined) {
    const entries = Object.entries(target.metadata);
    expect(entries.length).toBeLessThanOrEqual(32);
    for (const [key, value] of entries) {
      expect(key.length).toBeGreaterThan(0);
      expect(key.length).toBeLessThanOrEqual(64);
      if (typeof value === 'string') {
        expect(value.length).toBeLessThanOrEqual(300);
        expect(/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(value)).toBe(false);
      } else if (typeof value === 'number') {
        expect(Number.isFinite(value)).toBe(true);
      } else {
        expect(typeof value).toBe('boolean');
      }
    }
  }
}

/**
 * Shared contract tests for one target adapter family. Every operation is
 * exercised: a supported operation must work with valid inputs, and an
 * unsupported one must fail closed with a non-empty typed `unsupported` result
 * and no simulated success. Terminal adapters run this suite alongside their
 * family-specific behavior tests.
 */
export function describeTargetAdapterConformance<TAction, TLaunch, TCondition, TAssertion>(
  options: TargetAdapterConformanceOptions<TAction, TLaunch, TCondition, TAssertion>,
): void {
  describe(`TargetAdapter conformance: ${options.name}`, () => {
    it('reports stable capabilities with valid operations and limits', async () => {
      const adapter = options.createAdapter();
      try {
        const first = adapter.capabilities();
        const second = adapter.capabilities();
        expect(second).toEqual(first);
        expect(typeof first.family).toBe('string');
        expect(first.family.trim().length).toBeGreaterThan(0);
        expect(['windows', 'macos', 'linux', 'fake', 'unsupported']).toContain(first.platform);
        expect(first.operations).toContain('capabilities');
        expect(first.operations).toContain('cleanup');
        expect(new Set(first.operations).size).toBe(first.operations.length);
        for (const operation of first.operations) {
          expect(TARGET_ADAPTER_OPERATIONS).toContain(operation);
        }
        if (first.limits !== undefined) {
          for (const value of Object.values(first.limits)) {
            if (value === undefined) continue;
            expect(Number.isInteger(value)).toBe(true);
            expect(value).toBeGreaterThan(0);
          }
        }
      } finally {
        await adapter.cleanup();
      }
    });

    for (const operation of CONFORMANCE_OPERATIONS) {
      it(`implements ${operation} or fails closed with unsupported`, async () => {
        const adapter = options.createAdapter();
        const raw = asUntyped(adapter);
        const inputs = inputsOf(options.inputs());
        try {
          const capabilities = adapter.capabilities();
          if (!capabilities.operations.includes(operation)) {
            const before = options.state?.(adapter);
            const result = await invokeOperation(raw, operation, inputs);
            if (options.state !== undefined) {
              expect(options.state(adapter)).toEqual(before);
            }
            expect(result).toMatchObject({ ok: false, code: 'unsupported' });
            expect(typeof result.detail).toBe('string');
            expect(result.detail?.trim().length ?? 0).toBeGreaterThan(0);
            return;
          }
          if (operation === 'launchOrAttach') {
            const launch = requiredInput(inputs.launch, 'launch', options.name);
            expect(await raw.launchOrAttach(launch, {})).toMatchObject({ ok: true });
            return;
          }
          await launchIfSupported(raw, capabilities, inputs, options.name);
          switch (operation) {
            case 'discover': {
              const result = await raw.discover({});
              if (!result.ok) throw new Error(`${options.name}: discover failed.`);
              expect(Array.isArray(result.targets)).toBe(true);
              for (const target of result.targets) expectIdentity(target);
              break;
            }
            case 'observe': {
              const result = await raw.observe({});
              if (!result.ok) throw new Error(`${options.name}: observe failed.`);
              expect(result.observation).not.toBeUndefined();
              break;
            }
            case 'interact': {
              const action = requiredInput(inputs.action, 'action', options.name);
              expect(await raw.interact(action, {})).toMatchObject({ ok: true });
              break;
            }
            case 'capture': {
              const result = await raw.capture({});
              if (!result.ok) throw new Error(`${options.name}: capture failed.`);
              expect(result.capture).not.toBeUndefined();
              break;
            }
            case 'synchronize': {
              if (capabilities.operations.includes('interact')) {
                const action = requiredInput(inputs.action, 'action', options.name);
                expect(await raw.interact(action, {})).toMatchObject({ ok: true });
              }
              const condition = requiredInput(inputs.condition, 'condition', options.name);
              expect(await raw.synchronize(condition, {})).toMatchObject({ ok: true });
              break;
            }
            case 'verifyState': {
              const assertion = requiredInput(inputs.assertion, 'assertion', options.name);
              const result = await raw.verifyState(assertion, {});
              if (!result.ok) throw new Error(`${options.name}: verifyState failed.`);
              expect(typeof result.verified).toBe('boolean');
              break;
            }
            case 'reset': {
              expect(await raw.reset({})).toMatchObject({ ok: true });
              break;
            }
          }
        } finally {
          await adapter.cleanup();
        }
      });
    }

    it('checks a pre-aborted signal before dispatch on every supported operation', async () => {
      const probe = options.createAdapter();
      const capabilities = probe.capabilities();
      await probe.cleanup();
      const controller = new AbortController();
      controller.abort();
      for (const operation of CONFORMANCE_OPERATIONS) {
        if (!capabilities.operations.includes(operation)) continue;
        const adapter = options.createAdapter();
        const raw = asUntyped(adapter);
        const inputs = inputsOf(options.inputs());
        try {
          if (operation !== 'launchOrAttach') {
            await launchIfSupported(raw, capabilities, inputs, options.name);
          }
          const before = options.state?.(adapter);
          const result = await invokeOperation(raw, operation, inputs, {
            signal: controller.signal,
          });
          if (options.state !== undefined) {
            expect(options.state(adapter)).toEqual(before);
          }
          expect(result.ok).toBe(false);
        } finally {
          await adapter.cleanup();
        }
      }
    });

    it('rejects a malformed action when interact is supported', async () => {
      const adapter = options.createAdapter();
      const raw = asUntyped(adapter);
      const inputs = inputsOf(options.inputs());
      try {
        const capabilities = adapter.capabilities();
        if (!capabilities.operations.includes('interact')) return;
        const invalidAction = requiredInput(inputs.invalidAction, 'invalidAction', options.name);
        await launchIfSupported(raw, capabilities, inputs, options.name);
        const before = options.state?.(adapter);
        expect((await raw.interact(invalidAction, {})).ok).toBe(false);
        if (options.state !== undefined) {
          expect(options.state(adapter)).toEqual(before);
        }
      } finally {
        await adapter.cleanup();
      }
    });

    it('rejects a malformed condition when synchronize is supported', async () => {
      const adapter = options.createAdapter();
      const raw = asUntyped(adapter);
      const inputs = inputsOf(options.inputs());
      try {
        const capabilities = adapter.capabilities();
        if (!capabilities.operations.includes('synchronize')) return;
        const invalidCondition = requiredInput(
          inputs.invalidCondition,
          'invalidCondition',
          options.name,
        );
        await launchIfSupported(raw, capabilities, inputs, options.name);
        const before = options.state?.(adapter);
        expect((await raw.synchronize(invalidCondition, {})).ok).toBe(false);
        if (options.state !== undefined) {
          expect(options.state(adapter)).toEqual(before);
        }
      } finally {
        await adapter.cleanup();
      }
    });

    it('cleans up safely before launch and is idempotent', async () => {
      const adapter = options.createAdapter();
      await expect(adapter.cleanup()).resolves.toBeUndefined();
      await expect(adapter.cleanup()).resolves.toBeUndefined();
    });
  });
}
