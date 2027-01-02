import { describe, expect, it } from 'vitest';
import { describeTargetAdapterConformance } from '../../../../tests/helpers/target-adapter-conformance.js';
import type { AxSnapshot } from './perception/ax.js';
import { FakeDesktop } from './fake.js';
import type { DesktopWindow } from './surface.js';
import {
  DESKTOP_ADAPTER_OPERATIONS,
  DesktopTargetAdapter,
  type DesktopSynchronizeCondition,
  type DesktopTargetAction,
  type DesktopTargetBinding,
} from './target-adapter.js';

const moveAction: DesktopTargetAction = {
  kind: 'pointer',
  id: 'conf-move',
  gesture: { type: 'move', point: { x: 5, y: 6 } },
};
const waitCondition: DesktopSynchronizeCondition = {
  kind: 'waitFor',
  id: 'conf-wait',
  condition: { type: 'window', app: 'notepad.exe' },
  timeoutMs: 0,
};
const launch: DesktopTargetBinding = {};
const conformanceStates = new WeakMap<object, () => unknown>();

function createFixture(
  windows: DesktopWindow[] = [{ app: 'notepad.exe', title: 'Untitled - Notepad' }],
  options: { captureBytes?: number; discoveryTargets?: number } = {},
) {
  const desktop = new FakeDesktop(windows);
  const adapter = new DesktopTargetAdapter({
    surface: desktop,
    platform: 'fake',
    ...options,
  });
  return {
    adapter,
    desktop,
    state: () => ({
      attached: adapter.attachedTarget,
      performed: desktop.performed.length,
      windows: desktop.windows.length,
    }),
  };
}

describeTargetAdapterConformance<
  DesktopTargetAction,
  DesktopTargetBinding,
  DesktopSynchronizeCondition,
  unknown
>({
  name: 'desktop wrapper around DesktopSurface',
  createAdapter() {
    const fixture = createFixture();
    conformanceStates.set(fixture.adapter, fixture.state);
    return fixture.adapter;
  },
  inputs() {
    return {
      launch,
      action: moveAction,
      condition: waitCondition,
      invalidAction: { kind: 'terminal', id: 'bad', operation: 'command', command: 'echo x' },
      invalidCondition: moveAction,
    };
  },
  state(adapter) {
    return conformanceStates.get(adapter as object)?.();
  },
});

describe('DesktopTargetAdapter', () => {
  it('reports desktop operations and fails closed on unsupported host platforms', async () => {
    const fixture = createFixture();
    const capabilities = fixture.adapter.capabilities();
    expect(capabilities.family).toBe('desktop');
    expect(capabilities.platform).toBe('fake');
    expect(capabilities.operations).toEqual([...DESKTOP_ADAPTER_OPERATIONS]);
    expect(capabilities.limits).toEqual({
      captureBytes: 5 * 1024 * 1024,
      discoveryTargets: 50,
    });
    expect(await fixture.adapter.verifyState()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await fixture.adapter.reset()).toMatchObject({ ok: false, code: 'unsupported' });

    const unsupported = new DesktopTargetAdapter({
      surface: new FakeDesktop(),
      platform: 'freebsd',
    });
    expect(unsupported.capabilities()).toMatchObject({
      family: 'desktop',
      platform: 'unsupported',
      operations: ['capabilities', 'cleanup'],
    });
    expect(await unsupported.discover()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.launchOrAttach(launch, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.observe()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.interact(moveAction, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.capture()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.synchronize(waitCondition, {})).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(await unsupported.verifyState()).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await unsupported.reset()).toMatchObject({ ok: false, code: 'unsupported' });
    await expect(unsupported.cleanup()).resolves.toBeUndefined();
  });

  it('lists bounded window identities without filesystem paths', async () => {
    const fixture = createFixture(
      [
        {
          app: '/usr/bin/secret-app',
          title: '  Hello\u0000World  ',
          handle: '42',
          bounds: { x: -10.4, y: 5.6, width: 100.2, height: 50.4 },
        },
        { app: 'notepad.exe', title: 'Second' },
      ],
      { discoveryTargets: 2 },
    );
    const result = await fixture.adapter.discover();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.targets).toHaveLength(2);
    expect(result.targets[0]).toMatchObject({
      family: 'desktop',
      label: 'Hello World',
      metadata: { app: 'secret-app', x: -10, y: 6, width: 100, height: 50 },
    });
    expect(result.targets[0]?.id).toMatch(/^window-[0-9a-f]{8}$/);
    expect(JSON.stringify(result.targets)).not.toContain('/usr/bin/secret-app');
    expect(JSON.stringify(result.targets)).not.toContain('42');

    const limited = createFixture(undefined, { discoveryTargets: 1 });
    const only = await limited.adapter.discover();
    expect(only.ok).toBe(true);
    if (only.ok) expect(only.targets).toHaveLength(1);
    await fixture.adapter.cleanup();
  });

  it('attaches to a discovered window and pins keyboard actions to it', async () => {
    const window: DesktopWindow = {
      app: 'notepad.exe',
      title: 'Untitled - Notepad',
      handle: '7',
    };
    const fixture = createFixture([window]);
    const discovered = await fixture.adapter.discover();
    expect(discovered.ok).toBe(true);
    if (!discovered.ok) return;
    const windowId = discovered.targets[0]!.id;

    const seen: Array<Record<string, unknown>> = [];
    const perform = fixture.desktop.perform.bind(fixture.desktop);
    fixture.desktop.perform = async (action, options = {}) => {
      seen.push(options as Record<string, unknown>);
      return perform(action, options);
    };
    expect(await fixture.adapter.launchOrAttach({ windowId })).toEqual({ ok: true });
    expect(fixture.adapter.attachedTarget).toBe(true);
    expect(await fixture.adapter.launchOrAttach({ windowId })).toMatchObject({
      ok: false,
      detail: 'The desktop target is already attached.',
    });
    expect(
      await fixture.adapter.interact({
        kind: 'keys',
        id: 'type-1',
        input: { type: 'text', text: 'hi' },
      }),
    ).toEqual({ ok: true });
    expect(seen[0]?.targetWindow).toMatchObject({ app: 'notepad.exe', handle: '7' });
    await fixture.adapter.cleanup();
  });

  it('rejects invalid bindings, unknown window ids and calls before attach or after cleanup', async () => {
    const fixture = createFixture();
    expect(await fixture.adapter.observe()).toMatchObject({
      ok: false,
      detail: 'The desktop target is not attached.',
    });
    expect(await fixture.adapter.interact(moveAction)).toMatchObject({
      ok: false,
      detail: 'The desktop target is not attached.',
    });
    expect(await fixture.adapter.capture()).toMatchObject({
      ok: false,
      detail: 'The desktop target is not attached.',
    });
    expect(await fixture.adapter.synchronize(waitCondition)).toMatchObject({
      ok: false,
      detail: 'The desktop target is not attached.',
    });
    expect(
      await fixture.adapter.launchOrAttach(null as unknown as DesktopTargetBinding),
    ).toMatchObject({
      ok: false,
      detail: 'The desktop target binding is invalid.',
    });
    expect(await fixture.adapter.launchOrAttach({ windowId: '../escape' })).toMatchObject({
      ok: false,
      detail: 'The desktop target binding is invalid.',
    });
    expect(await fixture.adapter.launchOrAttach({ windowId: 'window-missing' })).toMatchObject({
      ok: false,
      detail: 'The desktop window is not available.',
    });
    expect(fixture.adapter.attachedTarget).toBe(false);

    expect(await fixture.adapter.launchOrAttach(launch)).toEqual({ ok: true });
    expect(
      await fixture.adapter.interact({
        kind: 'waitFor',
        id: 'bad',
      } as unknown as DesktopTargetAction),
    ).toEqual({ ok: false, detail: 'The desktop action is invalid.' });
    expect(await fixture.adapter.interact(moveAction)).toEqual({ ok: true });
    expect(fixture.desktop.performed).toHaveLength(1);

    await fixture.adapter.cleanup();
    expect(await fixture.adapter.launchOrAttach(launch)).toMatchObject({
      ok: false,
      detail: 'The desktop target was cleaned up.',
    });
    expect(await fixture.adapter.interact(moveAction)).toMatchObject({
      ok: false,
      detail: 'The desktop target is not attached.',
    });
  });

  it('observes bounded state with an accessibility excerpt and captures within the byte budget', async () => {
    const snapshot: AxSnapshot = {
      window: { app: 'notepad.exe', title: 'Untitled - Notepad', handle: '1' },
      nodes: [
        {
          role: 'button',
          name: 'Save',
          bounds: { x: 0, y: 0, width: 40, height: 20 },
          children: [],
        },
      ],
    };
    const desktop = new FakeDesktop(
      [{ app: 'notepad.exe', title: 'Untitled - Notepad', handle: '1' }],
      {
        axTrees: { '1': snapshot },
      },
    );
    const adapter = new DesktopTargetAdapter({
      surface: desktop,
      ax: { axSnapshot: async () => snapshot },
      platform: 'fake',
    });
    expect(await adapter.observe()).toMatchObject({ ok: false });
    expect(await adapter.launchOrAttach(launch)).toEqual({ ok: true });
    const observed = await adapter.observe();
    expect(observed.ok).toBe(true);
    if (observed.ok) {
      expect(observed.observation.frontWindow).toEqual({
        app: 'notepad.exe',
        title: 'Untitled - Notepad',
      });
      expect(observed.observation.windows).toHaveLength(1);
      expect(observed.observation.ax?.text).toContain('screen_content');
      expect(observed.observation.ax?.stats).toBeDefined();
    }
    const captured = await adapter.capture();
    expect(captured.ok).toBe(true);
    if (captured.ok) {
      expect(captured.capture.bytes).toBeGreaterThan(0);
      expect(captured.capture.png.length).toBe(captured.capture.bytes);
      expect(captured.capture.geometry).toMatchObject({
        bounds: { x: 0, y: 0, width: 1, height: 1 },
      });
    }
    await adapter.cleanup();

    const tiny = createFixture(undefined, { captureBytes: 1 });
    expect(await tiny.adapter.launchOrAttach(launch)).toEqual({ ok: true });
    expect(await tiny.adapter.capture()).toMatchObject({
      ok: false,
      detail: 'The desktop capture exceeds the byte budget.',
    });
    await tiny.adapter.cleanup();
  });

  it('maps surface failures and exceptions to bounded failures', async () => {
    const fixture = createFixture();
    await fixture.adapter.launchOrAttach(launch);
    fixture.desktop.perform = async () => ({ ok: false, detail: 'no such window' });
    expect(await fixture.adapter.interact(moveAction)).toEqual({
      ok: false,
      detail: 'no such window',
    });
    fixture.desktop.perform = async () => {
      throw new Error('helper crashed');
    };
    expect(await fixture.adapter.synchronize(waitCondition)).toEqual({
      ok: false,
      detail: 'helper crashed',
    });
    fixture.desktop.listWindows = async () => {
      throw new Error('listing failed');
    };
    expect(await fixture.adapter.discover()).toEqual({
      ok: false,
      detail: 'The desktop windows could not be listed.',
    });
    expect(await fixture.adapter.observe()).toMatchObject({ ok: false });
    await fixture.adapter.cleanup();
  });
});
