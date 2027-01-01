import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import {
  fakeBrowserPage,
  type FakePageOverrides,
} from '../../../../tests/helpers/fake-browser-page.js';
import { describeTargetAdapterConformance } from '../../../../tests/helpers/target-adapter-conformance.js';
import { createSafetyPolicy } from '../safety/index.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import { checkChromium } from '../doctor.js';
import type { RequestGuardHandle } from './containment.js';
import {
  BROWSER_ADAPTER_OPERATIONS,
  BrowserTargetAdapter,
  createGuardedBrowserSession,
  openPlaywrightBrowserSession,
  type BrowserActorSession,
  type BrowserAssertion,
  type BrowserSynchronizeCondition,
  type BrowserTargetBinding,
  type BrowserTargetAction,
} from './target-adapter.js';

const START_URL = 'http://localhost:3000/';
const policy = createSafetyPolicy(START_URL);

const fakePage = (overrides: FakePageOverrides = {}) => fakeBrowserPage(overrides, START_URL);

function fakeGuard(
  controller: AbortController,
  error: () => Error | undefined,
): RequestGuardHandle {
  return {
    enabled: true,
    blockedRequests: [],
    allowlistedRequests: [],
    signal: controller.signal,
    report: () => undefined,
    error: () => error() as ReturnType<RequestGuardHandle['error']>,
    throwIfBlocked: () => {
      const current = error();
      if (current !== undefined) throw current;
    },
  };
}

function createFixture(overrides: FakePageOverrides = {}) {
  let opens = 0;
  let closes = 0;
  const fake = fakePage(overrides);
  const adapter = new BrowserTargetAdapter({
    policy,
    actor: { postInteractionHoldMs: 0, recoveryBudgetMs: 0 },
    now: () => 0,
    openSession: async () => {
      opens += 1;
      return {
        page: fake.page,
        close: async () => {
          closes += 1;
        },
      };
    },
  });
  return {
    adapter,
    fake,
    state: () => ({
      attached: adapter.attached,
      opens,
      closes,
      gotos: [...fake.gotos],
      url: fake.url(),
      closed: fake.page.isClosed(),
    }),
  };
}

const launch: BrowserTargetBinding = { url: START_URL, headed: false };
const navigateAction: BrowserTargetAction = {
  id: 'conf-navigate',
  action: 'navigate',
  url: 'http://localhost:3000/app',
  motion: { durationMs: 0 },
};
const assertStep: BrowserAssertion = {
  id: 'conf-assert',
  action: 'assert',
  target: { strategy: 'role', role: 'button', name: 'Ready' },
  state: 'visible',
  text: 'Ready',
  motion: { durationMs: 0 },
};

const conformanceStates = new WeakMap<object, () => unknown>();

describeTargetAdapterConformance<
  BrowserTargetAction,
  BrowserTargetBinding,
  BrowserSynchronizeCondition,
  BrowserAssertion
>({
  name: 'browser wrapper around the Actor',
  createAdapter() {
    const fixture = createFixture();
    conformanceStates.set(fixture.adapter, fixture.state);
    return fixture.adapter;
  },
  inputs() {
    return {
      launch,
      action: navigateAction,
      condition: assertStep,
      assertion: assertStep,
      invalidAction: { id: 'bad-action', action: 'upload', path: '/etc/passwd' },
      invalidCondition: { id: 'bad-condition', action: 'click' },
    };
  },
  state(adapter) {
    return conformanceStates.get(adapter as object)?.();
  },
});

describe('BrowserTargetAdapter', () => {
  it('reports browser capabilities and fails closed on unsupported host platforms', async () => {
    const fixture = createFixture();
    const capabilities = fixture.adapter.capabilities();
    expect(capabilities.family).toBe('browser');
    expect(capabilities.platform).not.toBe('unsupported');
    expect(capabilities.operations).toEqual([...BROWSER_ADAPTER_OPERATIONS]);
    expect(await fixture.adapter.discover()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await fixture.adapter.observe()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await fixture.adapter.capture()).toMatchObject({ ok: false, code: 'unsupported' });
    await fixture.adapter.cleanup();

    const unsupported = new BrowserTargetAdapter({ policy, platform: 'freebsd' });
    expect(unsupported.capabilities()).toEqual({
      family: 'browser',
      platform: 'unsupported',
      operations: ['capabilities', 'cleanup'],
    });
    expect(await unsupported.discover()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.launchOrAttach(launch, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.interact(navigateAction, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.observe()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.capture()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.synchronize(assertStep, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.verifyState(assertStep, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.reset({})).toMatchObject({ ok: false, code: 'unsupported' });
    await expect(unsupported.cleanup()).resolves.toBeUndefined();
  });

  it('rejects invalid bindings and URLs before opening a session', async () => {
    let opens = 0;
    const adapter = new BrowserTargetAdapter({
      policy,
      openSession: async () => {
        opens += 1;
        return { page: fakePage().page, close: async () => {} };
      },
    });
    expect(await adapter.launchOrAttach({ url: 'javascript:alert(1)' })).toMatchObject({
      ok: false,
    });
    expect(
      await adapter.launchOrAttach({ url: START_URL, headed: 'yes' as unknown as boolean }),
    ).toMatchObject({ ok: false });
    expect(await adapter.launchOrAttach(null as unknown as BrowserTargetBinding)).toMatchObject({
      ok: false,
    });
    expect(opens).toBe(0);
    expect(adapter.attached).toBe(false);
    await adapter.cleanup();
  });

  it('rejects invalid attach endpoints before opening a session and forwards a valid attach', async () => {
    let opens = 0;
    const seen: BrowserTargetBinding[] = [];
    const adapter = new BrowserTargetAdapter({
      policy,
      openSession: async (target) => {
        opens += 1;
        seen.push(target);
        return { page: fakePage().page, close: async () => {} };
      },
    });
    for (const attach of [
      { cdpEndpoint: 'http://user:pass@127.0.0.1:9222' },
      { cdpEndpoint: 'http://127.0.0.1:9222/?token=1' },
      { cdpEndpoint: 'http://127.0.0.1:9222/#frag' },
      { cdpEndpoint: 'file:///tmp/browser' },
      { cdpEndpoint: `http://127.0.0.1:9222/${'x'.repeat(600)}` },
      { cdpEndpoint: '' },
      { cdpEndpoint: 'http://127.0.0.1:9222\u0000' },
      { cdpEndpoint: 9222 },
      { cdpEndpoint: 'http://127.0.0.1:9222', extra: true },
      'http://127.0.0.1:9222',
    ]) {
      expect(
        await adapter.launchOrAttach({
          url: START_URL,
          attach: attach as unknown as { cdpEndpoint: string },
        }),
      ).toMatchObject({ ok: false, detail: 'The browser attach endpoint is invalid.' });
    }
    expect(opens).toBe(0);
    expect(adapter.attached).toBe(false);
    const binding: BrowserTargetBinding = {
      url: START_URL,
      attach: { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc' },
    };
    expect(await adapter.launchOrAttach(binding)).toEqual({ ok: true });
    expect(seen).toEqual([binding]);
    await adapter.cleanup();
  });

  it('fails closed when the binding URL leaves the approved origins', async () => {
    const fixture = createFixture();
    expect(await fixture.adapter.launchOrAttach({ url: 'http://evil.example/' })).toEqual({
      ok: false,
      detail: 'The browser target URL is outside the approved origins.',
    });
    expect(fixture.state()).toMatchObject({ attached: false, opens: 0, closes: 0 });
    await fixture.adapter.cleanup();
  });

  it('openPlaywrightBrowserSession rejects an invalid attach endpoint before connecting', async () => {
    await expect(
      openPlaywrightBrowserSession(
        {
          url: START_URL,
          attach: { cdpEndpoint: 'http://user:pass@127.0.0.1:9222' },
        },
        { policy },
      ),
    ).rejects.toThrow('The browser attach endpoint is invalid.');
  });

  it('forwards binding and launch options to the session opener', async () => {
    let seenTarget: BrowserTargetBinding | undefined;
    let seenOptions: Record<string, unknown> | undefined;
    const onProgress = (): void => {};
    const page = fakePage().page;
    const adapter = new BrowserTargetAdapter({
      policy,
      storageState: 'session.json',
      noSideEffects: true,
      allowRequests: ['POST http://localhost:3000/api'],
      onProgress,
      openSession: async (target, options) => {
        seenTarget = target;
        seenOptions = options as unknown as Record<string, unknown>;
        return { page, close: async () => {} };
      },
    });
    const headed = { url: START_URL, headed: true };
    expect(await adapter.launchOrAttach(headed)).toEqual({ ok: true });
    expect(seenTarget).toEqual(headed);
    expect(seenOptions).toMatchObject({
      policy,
      storageState: 'session.json',
      noSideEffects: true,
      allowRequests: ['POST http://localhost:3000/api'],
      onProgress,
    });
    expect(seenOptions).not.toHaveProperty('headed');
    await adapter.cleanup();
  });

  it('delegates navigate, reset, safety refusal and action errors to the Actor', async () => {
    const fixture = createFixture();
    await fixture.adapter.launchOrAttach(launch);
    expect(await fixture.adapter.interact(navigateAction)).toEqual({ ok: true });
    expect(fixture.fake.gotos).toEqual(['http://localhost:3000/app']);
    expect(fixture.fake.url()).toBe('http://localhost:3000/app');

    expect(await fixture.adapter.reset()).toEqual({ ok: true });
    expect(fixture.fake.gotos).toEqual(['http://localhost:3000/app', START_URL]);

    const outside: BrowserTargetAction = {
      id: 'outside',
      action: 'navigate',
      url: 'http://evil.example/',
      motion: { durationMs: 0 },
    };
    const refused = await fixture.adapter.interact(outside);
    expect(refused).toMatchObject({ ok: false });
    if (!refused.ok) expect(refused.detail).toContain('outside the approved origins');
    expect(fixture.fake.gotos).toEqual(['http://localhost:3000/app', START_URL]);

    const waitCondition: BrowserSynchronizeCondition = {
      id: 'wait-zero',
      action: 'wait',
      durationMs: 0,
    };
    expect(await fixture.adapter.synchronize(waitCondition)).toEqual({ ok: true });
    await fixture.adapter.cleanup();

    const failing = createFixture({ gotoError: new Error('navigation transport failed') });
    await failing.adapter.launchOrAttach(launch);
    expect(await failing.adapter.interact(navigateAction)).toMatchObject({
      ok: false,
      detail: 'navigation transport failed',
    });
    await failing.adapter.cleanup();
  });

  it('returns typed verification results and keeps invalid assertions out of the Actor', async () => {
    const passing = createFixture();
    await passing.adapter.launchOrAttach(launch);
    expect(await passing.adapter.verifyState(assertStep)).toEqual({ ok: true, verified: true });
    const before = passing.state();
    expect(
      await passing.adapter.verifyState(navigateAction as unknown as BrowserAssertion),
    ).toMatchObject({ ok: false, detail: 'The browser assertion is invalid.' });
    expect(passing.state()).toEqual(before);
    await passing.adapter.cleanup();

    const mismatched = createFixture({ text: 'Wrong' });
    await mismatched.adapter.launchOrAttach(launch);
    const result = await mismatched.adapter.verifyState(assertStep);
    expect(result).toMatchObject({ ok: true, verified: false });
    if (result.ok) expect(result.detail).toContain('Assertion failed');
    await mismatched.adapter.cleanup();
  });

  it('reports closed pages and non-assertion errors as failures, not verified results', async () => {
    const closed = createFixture({ closed: true });
    await closed.adapter.launchOrAttach(launch);
    expect(await closed.adapter.verifyState(assertStep)).toEqual({
      ok: false,
      detail: 'The browser page is closed.',
    });
    expect(await closed.adapter.interact(navigateAction)).toEqual({
      ok: false,
      detail: 'The browser page is closed.',
    });
    expect(closed.fake.gotos).toEqual([]);
    await closed.adapter.cleanup();

    const closing = createFixture({ closeDuringWaitFor: true });
    await closing.adapter.launchOrAttach(launch);
    expect(await closing.adapter.verifyState(assertStep)).toEqual({
      ok: false,
      detail: 'The browser page is closed.',
    });
    await closing.adapter.cleanup();

    const broken = createFixture({ locatorError: new Error('renderer crashed') });
    await broken.adapter.launchOrAttach(launch);
    expect(await broken.adapter.verifyState(assertStep)).toEqual({
      ok: false,
      detail: 'renderer crashed',
    });
    await broken.adapter.cleanup();

    const missing = createFixture({ count: 0 });
    await missing.adapter.launchOrAttach(launch);
    const result = await missing.adapter.verifyState(assertStep);
    expect(result).toMatchObject({ ok: true, verified: false });
    if (result.ok) expect(result.detail).toContain('Timeout');
    await missing.adapter.cleanup();
  });

  it('returns the guard failure when a blocked request precedes or aborts a call', async () => {
    const blocked = new Error('The request guard blocked a state-changing request.');
    const controller = new AbortController();
    controller.abort();
    const fake = fakePage();
    const adapter = new BrowserTargetAdapter({
      policy,
      actor: { postInteractionHoldMs: 0, recoveryBudgetMs: 0 },
      now: () => 0,
      openSession: async () => ({
        page: fake.page,
        guard: fakeGuard(controller, () => blocked),
        close: async () => {},
      }),
    });
    await adapter.launchOrAttach(launch);
    expect(await adapter.interact(navigateAction)).toEqual({ ok: false, detail: blocked.message });
    expect(await adapter.verifyState(assertStep)).toEqual({ ok: false, detail: blocked.message });
    expect(fake.gotos).toEqual([]);
    await adapter.cleanup();

    let activeError: Error | undefined;
    const duringController = new AbortController();
    const duringFake = fakePage({
      onGoto: () => {
        activeError = blocked;
        duringController.abort();
      },
    });
    const during = new BrowserTargetAdapter({
      policy,
      actor: { postInteractionHoldMs: 0, recoveryBudgetMs: 0 },
      now: () => 0,
      openSession: async () => ({
        page: duringFake.page,
        guard: fakeGuard(duringController, () => activeError),
        close: async () => {},
      }),
    });
    await during.launchOrAttach(launch);
    expect(await during.interact(navigateAction)).toEqual({ ok: false, detail: blocked.message });
    await during.cleanup();
  });

  it('fails synchronize when an assertion condition does not match', async () => {
    const mismatch = createFixture({ text: 'Wrong' });
    await mismatch.adapter.launchOrAttach(launch);
    const result = await mismatch.adapter.synchronize(assertStep);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.detail).toContain('Assertion failed');
    await mismatch.adapter.cleanup();
  });

  it('uses a fresh run clock for Actor calls when no clock is provided', async () => {
    const fake = fakePage();
    const adapter = new BrowserTargetAdapter({
      policy,
      actor: { postInteractionHoldMs: 0, recoveryBudgetMs: 0 },
      openSession: async () => ({ page: fake.page, close: async () => {} }),
    });
    expect(await adapter.launchOrAttach(launch)).toEqual({ ok: true });
    expect(await adapter.interact(navigateAction)).toEqual({ ok: true });
    await adapter.cleanup();
  });

  it('closes the session once, is idempotent and refuses calls after cleanup', async () => {
    const beforeLaunch = createFixture();
    await expect(beforeLaunch.adapter.cleanup()).resolves.toBeUndefined();
    expect(beforeLaunch.state()).toMatchObject({ attached: false, opens: 0, closes: 0 });

    const fixture = createFixture();
    expect(await fixture.adapter.launchOrAttach(launch)).toEqual({ ok: true });
    expect(fixture.adapter.attached).toBe(true);
    await fixture.adapter.cleanup();
    expect(fixture.state()).toMatchObject({ attached: false, closes: 1 });
    await fixture.adapter.cleanup();
    expect(fixture.state().closes).toBe(1);

    expect(await fixture.adapter.interact(navigateAction)).toMatchObject({
      ok: false,
      detail: 'The browser target is not attached.',
    });
    expect(await fixture.adapter.reset()).toMatchObject({
      ok: false,
      detail: 'The browser target is not attached.',
    });
    expect(await fixture.adapter.launchOrAttach(launch)).toMatchObject({
      ok: false,
      detail: 'The browser target was cleaned up.',
    });
  });

  it('refuses concurrent launches and closes a session that finishes after cleanup', async () => {
    let resolveOpen: ((session: BrowserActorSession) => void) | undefined;
    const openPromise = new Promise<BrowserActorSession>((resolve) => {
      resolveOpen = resolve;
    });
    let opens = 0;
    let closes = 0;
    const adapter = new BrowserTargetAdapter({
      policy,
      openSession: () => {
        opens += 1;
        return openPromise;
      },
    });
    const first = adapter.launchOrAttach(launch);
    expect(await adapter.launchOrAttach(launch)).toMatchObject({
      ok: false,
      detail: 'The browser target is already attached.',
    });
    resolveOpen?.({ page: fakePage().page, close: async () => {} });
    expect(await first).toEqual({ ok: true });
    await adapter.cleanup();
    expect(opens).toBe(1);

    let resolveLate: ((session: BrowserActorSession) => void) | undefined;
    const latePromise = new Promise<BrowserActorSession>((resolve) => {
      resolveLate = resolve;
    });
    const late = new BrowserTargetAdapter({
      policy,
      openSession: () => latePromise,
    });
    const pending = late.launchOrAttach(launch);
    await late.cleanup();
    resolveLate?.({
      page: fakePage().page,
      close: async () => {
        closes += 1;
      },
    });
    expect(await pending).toMatchObject({
      ok: false,
      detail: 'The browser target was cleaned up.',
    });
    expect(closes).toBe(1);
  });

  it('waits for one shared close during concurrent cleanup and propagates close failure', async () => {
    let resolveClose: (() => void) | undefined;
    const pendingClose = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    const adapter = new BrowserTargetAdapter({
      policy,
      openSession: async () => ({ page: fakePage().page, close: () => pendingClose }),
    });
    await adapter.launchOrAttach(launch);
    const first = adapter.cleanup();
    const second = adapter.cleanup();
    let secondDone = false;
    void second.then(() => {
      secondDone = true;
    });
    await Promise.resolve();
    expect(secondDone).toBe(false);
    resolveClose?.();
    await Promise.all([first, second]);
    expect(secondDone).toBe(true);

    const rejecting = new BrowserTargetAdapter({
      policy,
      openSession: async () => ({
        page: fakePage().page,
        close: async () => {
          throw new Error('close failed');
        },
      }),
    });
    await rejecting.launchOrAttach(launch);
    await expect(rejecting.cleanup()).rejects.toThrow('close failed');
    await expect(rejecting.cleanup()).rejects.toThrow('close failed');
  });

  it('creates a guarded context and closes context and browser with the session', async () => {
    const optionsSeen: unknown[] = [];
    let contextClosed = 0;
    let browserClosed = 0;
    const page = fakePage().page;
    const context = {
      route: async () => {},
      newPage: async () => page,
      close: async () => {
        contextClosed += 1;
      },
    };
    const browser = {
      newContext: async (options: unknown) => {
        optionsSeen.push(options);
        return context;
      },
      close: async () => {
        browserClosed += 1;
      },
    };
    const session = await createGuardedBrowserSession(browser as unknown as Browser, {
      policy,
    });
    expect(session.page).toBe(page);
    expect(session.guard).toBeDefined();
    expect(optionsSeen[0]).toMatchObject({
      viewport: APPLICATION_VIEWPORT,
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    await session.close();
    expect(contextClosed).toBe(1);
    expect(browserClosed).toBe(1);
  });

  it('closes the context and browser when session creation fails', async () => {
    let contextClosed = 0;
    let browserClosed = 0;
    const browser = {
      newContext: async () => ({
        route: async () => {},
        newPage: async () => {
          throw new Error('page failed');
        },
        close: async () => {
          contextClosed += 1;
        },
      }),
      close: async () => {
        browserClosed += 1;
      },
    };
    await expect(
      createGuardedBrowserSession(browser as unknown as Browser, { policy }),
    ).rejects.toThrow('page failed');
    expect(contextClosed).toBe(1);
    expect(browserClosed).toBe(1);
  });
});

function chromiumRuns(): boolean {
  const chromium = checkChromium();
  if (!chromium.ok) return false;
  return spawnSync(chromium.detail, ['--version'], { stdio: 'ignore' }).status === 0;
}

const hasChromium = chromiumRuns();

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close();
        reject(new Error('The probe server did not expose a port.'));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForCdp(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return true;
    } catch {
      // The browser is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

describe.skipIf(!hasChromium)('BrowserTargetAdapter real Chromium', () => {
  it('drives a page through the Actor behind TargetAdapter', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><button>Ready</button></body></html>');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      server.close();
      throw new Error('The local test server did not expose a port.');
    }
    const url = `http://127.0.0.1:${address.port}/`;
    const adapter = new BrowserTargetAdapter({
      policy: createSafetyPolicy(url),
      actor: { postInteractionHoldMs: 0 },
    });
    try {
      expect(await adapter.launchOrAttach({ url, headed: false })).toEqual({ ok: true });
      expect(
        await adapter.interact({
          id: 'real-navigate',
          action: 'navigate',
          url,
          motion: { durationMs: 0 },
        }),
      ).toEqual({ ok: true });
      expect(
        await adapter.verifyState({
          id: 'real-assert',
          action: 'assert',
          target: { strategy: 'role', role: 'button', name: 'Ready' },
          state: 'visible',
          text: 'Ready',
          motion: { durationMs: 0 },
        }),
      ).toEqual({ ok: true, verified: true });
      expect(await adapter.reset({})).toEqual({ ok: true });
    } finally {
      await adapter.cleanup();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);

  it('attaches to a running browser through CDP and leaves it running after cleanup', async () => {
    const chromePath = checkChromium().detail;
    const cdpPort = await freePort();
    const userData = mkdtempSync(join(tmpdir(), 'journey-cdp-'));
    const child = spawn(
      chromePath,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userData}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><button>Ready</button></body></html>');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    try {
      expect(await waitForCdp(cdpPort, 15_000)).toBe(true);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('The local test server did not expose a port.');
      }
      const url = `http://127.0.0.1:${address.port}/`;
      const adapter = new BrowserTargetAdapter({
        policy: createSafetyPolicy(url),
        actor: { postInteractionHoldMs: 0 },
      });
      try {
        expect(
          await adapter.launchOrAttach({
            url,
            attach: { cdpEndpoint: `http://127.0.0.1:${cdpPort}` },
          }),
        ).toEqual({ ok: true });
        expect(
          await adapter.interact({
            id: 'attach-navigate',
            action: 'navigate',
            url,
            motion: { durationMs: 0 },
          }),
        ).toEqual({ ok: true });
        expect(
          await adapter.verifyState({
            id: 'attach-assert',
            action: 'assert',
            target: { strategy: 'role', role: 'button', name: 'Ready' },
            state: 'visible',
            text: 'Ready',
            motion: { durationMs: 0 },
          }),
        ).toEqual({ ok: true, verified: true });
      } finally {
        await adapter.cleanup();
      }
      // Cleanup disconnects and closes the adapter's context; the user's browser stays up.
      expect(child.exitCode).toBeNull();
      const version = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
      expect(version.ok).toBe(true);
    } finally {
      if (child.exitCode === null) {
        child.kill();
        await Promise.race([
          new Promise<void>((resolve) => child.once('exit', () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(userData, { recursive: true, force: true });
    }
  }, 30_000);
});
