/**
 * A narrow, local MCP adapter over Journey's validated operations.
 *
 * It speaks the MCP stdio transport (newline-delimited JSON-RPC 2.0) without
 * a framework and exposes only bounded operations: reading and validating a
 * project, planning a demonstration from an authorized URL, and re-exporting
 * an existing run. It never exposes raw browser control, arbitrary shell or
 * filesystem access, or authentication credentials. Journey works fully
 * without it; `journey mcp` is opt-in.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
  exportRun,
  plan,
  validateProject,
  type BrowserEngineSelection,
  type VideoFormat,
} from '@journey/core';
import { CORE_VERSION } from '@journey/core';
import { parseProject, type JourneyProject } from '@journey/protocol';

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'journey_inspect_project',
    description:
      'Read a Journey project file and summarize its name, target, presentation, steps and scenes.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path to a Journey project JSON file' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'journey_validate_project',
    description:
      'Validate a Journey project against the protocol schema and the semantic action rules.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path to a Journey project JSON file' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'journey_plan',
    description:
      'Discover a local web application and plan a demonstration deterministically. Opens a local browser; no data leaves the machine.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Application URL (http or https)' },
        goal: { type: 'string', description: 'Optional demonstration objective' },
        maxSteps: { type: 'integer', minimum: 1, maximum: 100 },
        engine: {
          type: 'string',
          enum: ['chromium', 'auto', 'blood'],
          description:
            'Browser engine (experimental, ADR 0011): chromium (default), auto (Blood for headless discovery when reachable) or blood (loopback CDP only)',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'journey_export_run',
    description: 'Re-compose an existing Journey recording into MP4, WebM or GIF.',
    inputSchema: {
      type: 'object',
      properties: {
        runDir: { type: 'string', description: 'Path to a recorded run directory' },
        format: { type: 'string', enum: ['mp4', 'webm', 'gif'] },
      },
      required: ['runDir'],
      additionalProperties: false,
    },
  },
];

export interface McpServerOptions {
  /** Directory that relative paths resolve against. */
  cwd?: string;
  /** Injectable engine operations for tests. */
  planFn?: typeof plan;
  exportFn?: typeof exportRun;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

/** The MCP protocol revision this adapter implements. */
const PROTOCOL_VERSION = '2024-11-05';

/**
 * One MCP session as a pure request handler: `handle` takes a JSON-RPC line
 * and returns the reply line, or null for a notification.
 */
export function createMcpHandler(options: McpServerOptions = {}) {
  const cwd = options.cwd ?? process.cwd();
  const planFn = options.planFn ?? plan;
  const exportFn = options.exportFn ?? exportRun;

  const readProjectFile = (value: unknown): JourneyProject => {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error('"path" must be a non-empty string.');
    }
    const path = resolve(cwd, value);
    if (!existsSync(path)) throw new Error(`Project file not found: ${path}`);
    return parseProject(JSON.parse(readFileSync(path, 'utf8')));
  };

  const callTool = async (name: string, args: Record<string, unknown>): Promise<McpToolResult> => {
    // The published input schemas are closed objects; enforce that here so an
    // argument the tool does not document is refused instead of ignored.
    const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
    const allowed = new Set(Object.keys(tool?.inputSchema.properties ?? {}));
    const unexpected = Object.keys(args).filter((key) => !allowed.has(key));
    if (unexpected.length > 0) {
      throw new Error(`Unexpected argument(s) for ${name}: ${unexpected.join(', ')}.`);
    }
    switch (name) {
      case 'journey_inspect_project': {
        const project = readProjectFile(args.path);
        const scenes = [
          ...new Set(project.steps.flatMap((step) => (step.scene ? [step.scene] : []))),
        ];
        return textResult({
          name: project.name,
          target: project.target.url,
          presentation: project.presentation,
          steps: project.steps.length,
          scenes,
        });
      }
      case 'journey_validate_project': {
        const project = readProjectFile(args.path);
        const issues = validateProject(project);
        return textResult({
          valid: issues.every((issue) => issue.severity !== 'error'),
          issues,
        });
      }
      case 'journey_plan': {
        if (typeof args.url !== 'string') throw new Error('"url" must be a string.');
        const parsed = new URL(args.url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('Only http and https URLs can be demonstrated.');
        }
        if (args.goal !== undefined && typeof args.goal !== 'string') {
          throw new Error('"goal" must be a string.');
        }
        const maxSteps = args.maxSteps;
        if (
          maxSteps !== undefined &&
          (!Number.isInteger(maxSteps) || (maxSteps as number) < 1 || (maxSteps as number) > 100)
        ) {
          throw new Error('"maxSteps" must be an integer between 1 and 100.');
        }
        const engine = args.engine;
        if (engine !== undefined && !['chromium', 'auto', 'blood'].includes(engine as string)) {
          throw new Error('"engine" must be one of chromium, auto or blood.');
        }
        const result = await planFn({
          url: parsed.toString(),
          mode: 'automatic',
          ...(typeof args.goal === 'string' && args.goal.trim() !== ''
            ? { goal: args.goal.slice(0, 500) }
            : {}),
          ...(maxSteps === undefined ? {} : { maxSteps: maxSteps as number }),
          ...(engine === undefined ? {} : { browserEngine: engine as BrowserEngineSelection }),
        });
        return textResult({
          planner: result.planner,
          steps: result.steps,
          notes: result.notes,
          browserEngine: result.engine?.engine ?? null,
          browserEngineRequested: result.engine?.requested ?? null,
          browserEngineReason: result.engine?.reason ?? null,
        });
      }
      case 'journey_export_run': {
        if (typeof args.runDir !== 'string') throw new Error('"runDir" must be a string.');
        const format = args.format;
        if (format !== undefined && !['mp4', 'webm', 'gif'].includes(format as string)) {
          throw new Error('"format" must be one of mp4, webm or gif.');
        }
        const runDir = resolve(cwd, args.runDir);
        if (!existsSync(runDir)) throw new Error(`Run directory not found: ${runDir}`);
        const output = await exportFn(runDir, {
          ...(format === undefined ? {} : { format: format as VideoFormat }),
        });
        return textResult({ output });
      }
      default:
        throw new Error(`Unknown tool "${name}".`);
    }
  };

  return {
    async handle(line: string): Promise<string | null> {
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(line) as JsonRpcRequest;
      } catch {
        return errorResponse(null, -32700, 'Parse error');
      }
      if (typeof request !== 'object' || request === null || typeof request.method !== 'string') {
        return errorResponse(null, -32600, 'Invalid Request');
      }
      const notification = request.id === undefined;
      const id = request.id ?? null;

      switch (request.method) {
        case 'initialize': {
          return response(id, {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'journey', version: CORE_VERSION },
          });
        }
        case 'notifications/initialized':
          return null;
        case 'ping':
          return notification ? null : response(id, {});
        case 'tools/list':
          return response(id, { tools: MCP_TOOLS });
        case 'tools/call': {
          const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
          if (
            typeof params.name !== 'string' ||
            !MCP_TOOLS.some((tool) => tool.name === params.name)
          ) {
            return errorResponse(id, -32602, 'Unknown tool.');
          }
          const args =
            typeof params.arguments === 'object' && params.arguments !== null
              ? (params.arguments as Record<string, unknown>)
              : {};
          try {
            return response(id, await callTool(params.name, args));
          } catch (cause) {
            return response(id, {
              content: [
                { type: 'text', text: cause instanceof Error ? cause.message : String(cause) },
              ],
              isError: true,
            } satisfies McpToolResult);
          }
        }
        default:
          return notification
            ? null
            : errorResponse(id, -32601, `Method not found: ${request.method}`);
      }
    },
  };
}

function textResult(value: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function response(id: string | number | null, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

function errorResponse(id: string | number | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
}

/** Serve MCP over stdio until the input stream closes. */
export async function runMcpServer(options: McpServerOptions = {}): Promise<void> {
  const handler = createMcpHandler(options);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const reply = await handler.handle(line);
    if (reply !== null) process.stdout.write(`${reply}\n`);
  }
}
