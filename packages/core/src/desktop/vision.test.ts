import { describe, expect, it } from 'vitest';
import { elementQuerySchema, type ElementQuery } from '@journey/protocol';
import type { ChatMessage, ModelProvider, ModelReply } from '../agent/gateway.js';
import {
  buildVisionMessages,
  locateElementWithVision,
  parseVisionAnswer,
  resolveElementWithVision,
  verifyVisionAnswer,
  type VisionAnswer,
} from './vision.js';
import type { AxNode, AxSnapshot } from './perception/ax.js';
import type { GroundingRefusal, GroundingResult, GroundingSuccess } from './grounding.js';
import {
  frameGeometryOf,
  type ScreenFrame,
  type DesktopWindow,
  type FrameGeometry,
} from './surface.js';

const window: DesktopWindow = { app: 'notepad.exe', title: 'Untitled - Notepad', handle: '42' };

/** A 100x100 frame covering a 200x200 physical screen: every frame pixel is 2 physical. */
const doubled: FrameGeometry = frameGeometryOf(
  { x: 0, y: 0, width: 200, height: 200 },
  { width: 100, height: 100 },
);

const frame: ScreenFrame = { png: Buffer.from([1, 2, 3]), geometry: doubled };

function query(input: Omit<ElementQuery, 'app'>): ElementQuery {
  return elementQuerySchema.parse({ app: 'notepad.exe', ...input });
}

interface NodeOverrides {
  bounds?: AxNode['bounds'];
  enabled?: boolean;
  offscreen?: boolean;
  children?: AxNode[];
}

function node(role: string, name: string, overrides: NodeOverrides = {}): AxNode {
  return {
    role,
    name,
    bounds: overrides.bounds ?? { x: 0, y: 0, width: 200, height: 200 },
    enabled: overrides.enabled ?? true,
    focused: false,
    offscreen: overrides.offscreen ?? false,
    children: overrides.children ?? [],
  };
}

function snapshot(nodes: AxNode[]): AxSnapshot {
  return { window, capturedAt: 1, nodes };
}

function expectRefusal(result: GroundingResult): GroundingRefusal {
  if (result.ok) throw new Error('expected a refusal');
  return result;
}

function expectSuccess(result: GroundingResult): GroundingSuccess {
  if (!result.ok) throw new Error(`expected a success, got ${result.kind}`);
  return result;
}

/** A gateway adapter stand-in that answers from a queue and records the prompts. */
class StubProvider implements ModelProvider {
  id = 'stub';
  capabilities = { vision: true, streaming: false, audio: false, structuredOutput: true };
  calls: ChatMessage[][] = [];
  replies: string[];

  constructor(replies: string[]) {
    this.replies = [...replies];
  }

  async complete(messages: ChatMessage[]): Promise<ModelReply> {
    this.calls.push(messages);
    return { text: this.replies.shift() ?? '' };
  }
}

describe('parseVisionAnswer', () => {
  it('parses a point', () => {
    expect(parseVisionAnswer('{"point":{"x":12,"y":34}}')).toEqual({
      ok: true,
      answer: { point: { x: 12, y: 34 } },
    });
  });

  it('parses a box', () => {
    expect(parseVisionAnswer('{"box":{"x":1,"y":2,"width":30,"height":40}}')).toEqual({
      ok: true,
      answer: { box: { x: 1, y: 2, width: 30, height: 40 } },
    });
  });

  it('parses both and ignores surrounding prose', () => {
    const parsed = parseVisionAnswer(
      'Sure: {"point":{"x":5,"y":6},"box":{"x":0,"y":0,"width":10,"height":10}} done',
    );
    expect(parsed).toEqual({
      ok: true,
      answer: { point: { x: 5, y: 6 }, box: { x: 0, y: 0, width: 10, height: 10 } },
    });
  });

  it('rejects a reply without JSON', () => {
    expect(parseVisionAnswer('the save button')).toMatchObject({ ok: false });
  });

  it('rejects malformed JSON', () => {
    expect(parseVisionAnswer('{"point":')).toMatchObject({ ok: false });
  });

  it('rejects an object with neither a point nor a box', () => {
    expect(parseVisionAnswer('{"action":"click"}')).toMatchObject({ ok: false });
  });

  it('rejects non-numeric coordinates', () => {
    expect(parseVisionAnswer('{"point":{"x":"12","y":34}}')).toMatchObject({ ok: false });
  });

  it('rejects a degenerate box', () => {
    expect(parseVisionAnswer('{"box":{"x":1,"y":2,"width":0,"height":40}}')).toMatchObject({
      ok: false,
    });
  });

  it('rejects a box missing its height', () => {
    expect(parseVisionAnswer('{"box":{"x":1,"y":2,"width":3}}')).toMatchObject({ ok: false });
  });
});

describe('buildVisionMessages', () => {
  it('names the target and attaches the frame as one PNG image', () => {
    const messages = buildVisionMessages(query({ role: 'Button', name: 'Save' }), frame);
    const user = messages[1];
    expect(user?.role).toBe('user');
    const parts = Array.isArray(user?.content) ? user.content : [];
    expect(parts[0]).toMatchObject({ type: 'text' });
    expect(JSON.stringify(parts[0])).toContain('role \\"Button\\", name \\"Save\\"');
    expect(parts[1]).toEqual({ type: 'image', mimeType: 'image/png', data: 'AQID' });
  });
});

describe('locateElementWithVision', () => {
  it('returns the parsed answer', async () => {
    const provider = new StubProvider(['{"point":{"x":10,"y":20}}']);
    await expect(
      locateElementWithVision({ provider, query: query({ name: 'Save' }), frame }),
    ).resolves.toEqual({ point: { x: 10, y: 20 } });
    expect(provider.calls).toHaveLength(1);
  });

  it('never calls an adapter that cannot see', async () => {
    const provider = new StubProvider(['{"point":{"x":10,"y":20}}']);
    provider.capabilities = { ...provider.capabilities, vision: false };
    await expect(
      locateElementWithVision({ provider, query: query({ name: 'Save' }), frame }),
    ).resolves.toBeUndefined();
    expect(provider.calls).toHaveLength(0);
  });

  it('skips a frame beyond the adapter image limit', async () => {
    const provider = new StubProvider(['{"point":{"x":10,"y":20}}']);
    provider.capabilities = { ...provider.capabilities, maxImageBytes: 2 };
    await expect(
      locateElementWithVision({ provider, query: query({ name: 'Save' }), frame }),
    ).resolves.toBeUndefined();
    expect(provider.calls).toHaveLength(0);
  });

  it('returns undefined for an unusable reply', async () => {
    const provider = new StubProvider(['I cannot see it']);
    await expect(
      locateElementWithVision({ provider, query: query({ name: 'Save' }), frame }),
    ).resolves.toBeUndefined();
  });
});

describe('resolveElementWithVision', () => {
  it('locates a point and verifies it against the given snapshot and window', async () => {
    const provider = new StubProvider(['{"point":{"x":10,"y":10}}']);
    const save = node('Button', 'Save', { bounds: { x: 10, y: 10, width: 40, height: 20 } });
    const result = await resolveElementWithVision({
      provider,
      query: query({ role: 'Button', name: 'Save' }),
      frame,
      snapshot: snapshot([node('Window', 'Untitled - Notepad', { children: [save] })]),
      window,
    });
    if (result === undefined) throw new Error('expected a result');
    expect(expectSuccess(result)).toMatchObject({
      point: { x: 20, y: 20 },
      strategy: 'vision-verified',
      confidence: 'medium',
      node: { role: 'Button', name: 'Save' },
    });
  });

  it('marks the result unverified when no snapshot is available', async () => {
    const provider = new StubProvider(['{"point":{"x":10,"y":10}}']);
    const result = await resolveElementWithVision({
      provider,
      query: query({ role: 'Button', name: 'Save' }),
      frame,
    });
    if (result === undefined) throw new Error('expected a result');
    expect(expectSuccess(result)).toMatchObject({
      point: { x: 20, y: 20 },
      strategy: 'vision-unverified',
      confidence: 'low',
      node: { bounds: { x: 20, y: 20, width: 1, height: 1 } },
    });
  });

  it('returns undefined when the adapter cannot see', async () => {
    const provider = new StubProvider(['{"point":{"x":10,"y":10}}']);
    provider.capabilities = { ...provider.capabilities, vision: false };
    await expect(
      resolveElementWithVision({ provider, query: query({ name: 'Save' }), frame }),
    ).resolves.toBeUndefined();
    expect(provider.calls).toHaveLength(0);
  });

  it('returns undefined when the reply cannot be parsed', async () => {
    const provider = new StubProvider(['I cannot see it']);
    await expect(
      resolveElementWithVision({ provider, query: query({ name: 'Save' }), frame }),
    ).resolves.toBeUndefined();
  });
});

describe('verifyVisionAnswer', () => {
  const save = node('Button', 'Save', { bounds: { x: 10, y: 10, width: 40, height: 20 } });
  const container = node('Window', 'Untitled - Notepad', { children: [save] });

  function verify(
    answer: VisionAnswer,
    options: {
      query?: ElementQuery;
      snapshot?: AxSnapshot;
      geometry?: FrameGeometry;
      window?: DesktopWindow;
    } = {},
  ): GroundingResult {
    return verifyVisionAnswer({
      query: options.query ?? query({ role: 'Button', name: 'Save' }),
      answer,
      geometry: options.geometry ?? doubled,
      ...(options.snapshot === undefined ? {} : { snapshot: options.snapshot }),
      ...(options.window === undefined ? {} : { window: options.window }),
    });
  }

  it('verifies a point inside an agreeing accessibility node', () => {
    const result = expectSuccess(
      verify({ point: { x: 10, y: 10 } }, { snapshot: snapshot([container]) }),
    );
    expect(result).toEqual({
      ok: true,
      point: { x: 20, y: 20 },
      node: { role: 'Button', name: 'Save', bounds: { x: 10, y: 10, width: 40, height: 20 } },
      strategy: 'vision-verified',
      confidence: 'medium',
    });
  });

  it('verifies a box center when the reply has no point', () => {
    const result = expectSuccess(
      verify({ box: { x: 8, y: 8, width: 4, height: 4 } }, { snapshot: snapshot([container]) }),
    );
    expect(result).toMatchObject({ ok: true, point: { x: 20, y: 20 } });
  });

  it('prefers the smallest agreeing node over its container', () => {
    const outer = node('Pane', 'Save', { bounds: { x: 0, y: 0, width: 200, height: 200 } });
    const inner = node('Button', 'Save', { bounds: { x: 10, y: 10, width: 20, height: 20 } });
    const result = expectSuccess(
      verify(
        { point: { x: 10, y: 10 } },
        { query: query({ name: 'Save' }), snapshot: snapshot([outer, inner]) },
      ),
    );
    expect(result.node).toMatchObject({ role: 'Button', bounds: inner.bounds });
  });

  it('refuses when the node at the point disagrees with the query', () => {
    const refusal = expectRefusal(
      verify(
        { point: { x: 10, y: 10 } },
        { query: query({ role: 'Button', name: 'Cancel' }), snapshot: snapshot([container]) },
      ),
    );
    expect(refusal.kind).toBe('not-found');
    expect(refusal.detail).toContain('Button "Save"');
  });

  it('refuses a point in empty space', () => {
    const small = node('Window', 'Untitled - Notepad', {
      bounds: { x: 0, y: 0, width: 100, height: 100 },
    });
    const refusal = expectRefusal(
      verify({ point: { x: 80, y: 80 } }, { snapshot: snapshot([small]) }),
    );
    expect(refusal.kind).toBe('not-found');
    expect(refusal.detail).toContain('any accessibility node');
  });

  it('refuses a node that is offscreen even when its bounds contain the point', () => {
    const hidden = node('Button', 'Save', {
      bounds: { x: 10, y: 10, width: 40, height: 20 },
      offscreen: true,
    });
    expect(
      expectRefusal(verify({ point: { x: 10, y: 10 } }, { snapshot: snapshot([hidden]) })).kind,
    ).toBe('not-found');
  });

  it('refuses a disabled node even when its bounds contain the point', () => {
    const disabled = node('Button', 'Save', {
      bounds: { x: 10, y: 10, width: 40, height: 20 },
      enabled: false,
    });
    expect(
      expectRefusal(verify({ point: { x: 10, y: 10 } }, { snapshot: snapshot([disabled]) })).kind,
    ).toBe('not-found');
  });

  it('falls back to unverified with the mapped box when no tree is available', () => {
    const result = expectSuccess(
      verify({ point: { x: 10, y: 10 }, box: { x: 5, y: 5, width: 20, height: 20 } }),
    );
    expect(result).toEqual({
      ok: true,
      point: { x: 20, y: 20 },
      node: {
        role: 'Button',
        name: 'Save',
        bounds: { x: 10, y: 10, width: 40, height: 40 },
      },
      strategy: 'vision-unverified',
      confidence: 'low',
    });
  });

  it('falls back to unverified with a one-pixel box for a bare point', () => {
    const result = expectSuccess(verify({ point: { x: 10, y: 10 } }));
    expect(result).toMatchObject({
      ok: true,
      node: { bounds: { x: 20, y: 20, width: 1, height: 1 } },
      strategy: 'vision-unverified',
    });
  });

  it('keeps a query without a role unverified under an unknown role', () => {
    const result = expectSuccess(
      verify({ point: { x: 10, y: 10 } }, { query: query({ name: 'Save' }) }),
    );
    expect(result.node.role).toBe('unknown');
  });

  it('refuses a point outside the screenshot', () => {
    expect(
      expectRefusal(verify({ point: { x: 100, y: 10 } }, { snapshot: snapshot([container]) }))
        .detail,
    ).toContain('outside the screenshot');
  });

  it('refuses a negative point', () => {
    expect(expectRefusal(verify({ point: { x: -1, y: 10 } })).detail).toContain(
      'outside the screenshot',
    );
  });

  it('refuses a point outside the box it came with', () => {
    expect(
      expectRefusal(verify({ point: { x: 90, y: 90 }, box: { x: 0, y: 0, width: 10, height: 10 } }))
        .detail,
    ).toContain('outside the box');
  });

  it('refuses a box that reaches outside the screenshot', () => {
    expect(
      expectRefusal(
        verify({ point: { x: 95, y: 95 }, box: { x: 90, y: 90, width: 20, height: 20 } }),
      ).detail,
    ).toContain('box reaches outside');
  });

  it('refuses a point outside the front window when its bounds are known', () => {
    const small: DesktopWindow = { ...window, bounds: { x: 0, y: 0, width: 10, height: 10 } };
    expect(
      expectRefusal(
        verify({ point: { x: 10, y: 10 } }, { snapshot: snapshot([container]), window: small }),
      ).detail,
    ).toContain('front window');
  });

  it('verifies an element on a second monitor when the frame covers the virtual desktop', () => {
    // Primary 2880x1800 at the origin, a 1920x1080 monitor to its left; the
    // frame is half scale, so one frame pixel is two physical pixels.
    const virtualDesktop: FrameGeometry = frameGeometryOf(
      { x: -1920, y: 0, width: 4800, height: 1800 },
      { width: 2400, height: 900 },
    );
    const leftWindow: DesktopWindow = {
      ...window,
      bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    };
    const saveOnLeft = node('Button', 'Save', {
      bounds: { x: -1850, y: 50, width: 100, height: 100 },
    });
    const result = expectSuccess(
      verify(
        { point: { x: 60, y: 50 } },
        {
          geometry: virtualDesktop,
          snapshot: snapshot([node('Window', 'Untitled - Notepad', { children: [saveOnLeft] })]),
          window: leftWindow,
        },
      ),
    );
    expect(result).toMatchObject({
      ok: true,
      point: { x: -1800, y: 100 },
      strategy: 'vision-verified',
      node: { bounds: { x: -1850, y: 50, width: 100, height: 100 } },
    });
  });

  it('refuses a front window outside the captured frame before trusting a point', () => {
    const leftWindow: DesktopWindow = {
      ...window,
      bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    };
    const refusal = expectRefusal(
      verify({ point: { x: 10, y: 10 } }, { snapshot: snapshot([container]), window: leftWindow }),
    );
    expect(refusal.kind).toBe('offscreen');
    expect(refusal.detail).toContain('outside the captured screen frame');
  });

  it('allows a maximized window whose bounds extend past the frame', () => {
    const maximized: DesktopWindow = {
      ...window,
      bounds: { x: -8, y: -8, width: 216, height: 216 },
    };
    const result = expectSuccess(verify({ point: { x: 10, y: 10 } }, { window: maximized }));
    expect(result.point).toEqual({ x: 20, y: 20 });
  });

  it('maps a scaled frame with a negative origin to the physical point', () => {
    const left: FrameGeometry = frameGeometryOf(
      { x: -1000, y: -500, width: 2000, height: 1000 },
      { width: 1000, height: 500 },
    );
    const button = node('Button', 'Save', {
      bounds: { x: -850, y: -350, width: 100, height: 100 },
    });
    const result = expectSuccess(
      verify({ point: { x: 100, y: 100 } }, { geometry: left, snapshot: snapshot([button]) }),
    );
    expect(result).toMatchObject({
      ok: true,
      point: { x: -800, y: -300 },
      strategy: 'vision-verified',
    });
  });
});
