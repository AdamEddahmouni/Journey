import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpHandler } from './mcp.js';

/**
 * The MCP adapter is a thin protocol boundary over validated Journey
 * operations: it must answer the protocol correctly, refuse unknown tools and
 * bad arguments without crashing, and never widen what Journey can do.
 */

const directory = mkdtempSync(join(tmpdir(), 'journey-mcp-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const project = {
  schemaVersion: 1,
  name: 'MCP project',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
    { id: 'step-002', action: 'wait', durationMs: 500, scene: 'Intro' },
  ],
};

function projectFile(): string {
  const path = join(directory, 'demo.journey.json');
  writeFileSync(path, JSON.stringify(project));
  return path;
}

interface Reply {
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function call(
  handler: ReturnType<typeof createMcpHandler>,
  message: unknown,
): Promise<Reply> {
  const reply = await handler.handle(JSON.stringify(message));
  if (reply === null) throw new Error('expected a reply');
  return JSON.parse(reply) as Reply;
}

const handler = () =>
  createMcpHandler({
    cwd: directory,
    planFn: (async () => ({
      steps: [{ id: 'step-001', action: 'wait', durationMs: 1 }],
      planner: 'automatic' as const,
      notes: ['fake planner'],
    })) as never,
    exportFn: (async () => join(directory, 'export.mp4')) as never,
  });

describe('MCP adapter', () => {
  it('initializes and ignores the initialized notification', async () => {
    const mcp = handler();
    const init = await call(mcp, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init.result).toMatchObject({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'journey' },
    });
    await expect(
      mcp.handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    ).resolves.toBeNull();
  });

  it('lists the bounded tool set', async () => {
    const reply = await call(handler(), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = reply.result?.tools as Array<{ name: string; inputSchema: unknown }>;
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'journey_export_run',
      'journey_inspect_project',
      'journey_plan',
      'journey_validate_project',
    ]);
    expect(tools.every((tool) => tool.inputSchema)).toBe(true);
  });

  it('inspects and validates a project file', async () => {
    const path = projectFile();
    const mcp = handler();
    const inspected = await call(mcp, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'journey_inspect_project', arguments: { path } },
    });
    const summary = JSON.parse(
      (inspected.result?.content as Array<{ text: string }>)[0]!.text,
    ) as Record<string, unknown>;
    expect(summary).toMatchObject({ name: 'MCP project', steps: 2, scenes: ['Intro'] });

    const validated = await call(mcp, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'journey_validate_project', arguments: { path } },
    });
    const result = JSON.parse((validated.result?.content as Array<{ text: string }>)[0]!.text) as {
      valid: boolean;
    };
    expect(result.valid).toBe(true);
  });

  it('plans through the injected engine and refuses non-http URLs', async () => {
    const mcp = handler();
    const planned = await call(mcp, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'journey_plan', arguments: { url: 'http://localhost:3000' } },
    });
    expect(planned.result?.isError).toBeUndefined();
    const refused = await call(mcp, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'journey_plan', arguments: { url: 'file:///etc/passwd' } },
    });
    expect(refused.result?.isError).toBe(true);
  });

  it('reports bad arguments and unknown tools as tool errors, not crashes', async () => {
    const mcp = handler();
    const missingPath = await call(mcp, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'journey_inspect_project', arguments: {} },
    });
    expect(missingPath.result?.isError).toBe(true);
    const extraArgument = await call(mcp, {
      jsonrpc: '2.0',
      id: 70,
      method: 'tools/call',
      params: {
        name: 'journey_inspect_project',
        arguments: { path: projectFile(), unexpected: true },
      },
    });
    expect(extraArgument.result?.isError).toBe(true);
    expect((extraArgument.result?.content as Array<{ text: string }>)[0]!.text).toMatch(
      /Unexpected argument\(s\).*unexpected/,
    );
    const unknown = await call(mcp, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'journey_shell', arguments: {} },
    });
    expect(unknown.error?.code).toBe(-32602);
  });

  it('exports a run through the injected engine and validates the format', async () => {
    const mcp = handler();
    const ok = await call(mcp, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'journey_export_run', arguments: { runDir: directory, format: 'webm' } },
    });
    const payload = JSON.parse((ok.result?.content as Array<{ text: string }>)[0]!.text) as {
      output: string;
    };
    expect(payload.output).toContain('export.mp4');

    const badFormat = await call(mcp, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'journey_export_run', arguments: { runDir: directory, format: 'avi' } },
    });
    expect(badFormat.result?.isError).toBe(true);
  });

  it('forwards the plan goal and step bound to the engine', async () => {
    let seen: Record<string, unknown> | undefined;
    const mcp = createMcpHandler({
      cwd: directory,
      planFn: (async (request: Record<string, unknown>) => {
        seen = request;
        return {
          steps: [{ id: 'step-001', action: 'wait', durationMs: 1 }],
          planner: 'automatic' as const,
          notes: [],
        };
      }) as never,
    });
    await call(mcp, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'journey_plan',
        arguments: { url: 'http://localhost:3000', goal: 'Show billing', maxSteps: 5 },
      },
    });
    expect(seen).toMatchObject({ goal: 'Show billing', maxSteps: 5, mode: 'automatic' });
  });

  it('forwards the browser engine and reports the selected engine', async () => {
    let seen: Record<string, unknown> | undefined;
    const mcp = createMcpHandler({
      cwd: directory,
      planFn: (async (request: Record<string, unknown>) => {
        seen = request;
        return {
          steps: [{ id: 'step-001', action: 'wait', durationMs: 1 }],
          planner: 'automatic' as const,
          notes: [],
          engine: {
            engine: 'blood',
            requested: 'blood',
            reason: 'explicitly requested',
            cdpUrl: 'http://127.0.0.1:9222',
          },
        };
      }) as never,
    });
    const reply = await call(mcp, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'journey_plan',
        arguments: { url: 'http://localhost:3000', engine: 'blood' },
      },
    });
    expect(reply.result?.isError).toBeUndefined();
    expect(seen).toMatchObject({ browserEngine: 'blood', mode: 'automatic' });
    const payload = JSON.parse(
      (reply.result?.content as Array<{ text: string }>)[0]!.text,
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({
      browserEngine: 'blood',
      browserEngineRequested: 'blood',
      browserEngineReason: 'explicitly requested',
    });
  });

  it('refuses an unknown browser engine as a tool error', async () => {
    const mcp = handler();
    const reply = await call(mcp, {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'journey_plan',
        arguments: { url: 'http://localhost:3000', engine: 'webkit' },
      },
    });
    expect(reply.result?.isError).toBe(true);
    expect((reply.result?.content as Array<{ text: string }>)[0]!.text).toMatch(
      /"engine" must be one of chromium, auto or blood/,
    );
  });

  it('rejects malformed JSON and unknown methods at the protocol level', async () => {
    const mcp = handler();
    expect(JSON.parse((await mcp.handle('{nope')) as string).error.code).toBe(-32700);
    const unknown = await call(mcp, { jsonrpc: '2.0', id: 9, method: 'resources/list' });
    expect(unknown.error?.code).toBe(-32601);
  });
});
