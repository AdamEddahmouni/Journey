import { z } from 'zod';
import { httpUrlSchema, stepActionSchema } from '../schema.js';
import { agentIdSchema, timestampSchema } from './primitives.js';
import { terminalCommandSchema, terminalOperationSchema } from './terminal.js';

/** Version of the orchestration execution document, versioned on its own. */
export const ORCHESTRATION_VERSION = 1;

/** What the run does after a failed step. `stop` leaves later steps unstarted. */
export const orchestrationFailurePolicySchema = z.enum(['stop', 'continue']);
export type OrchestrationFailurePolicy = z.infer<typeof orchestrationFailurePolicySchema>;

/**
 * A stored playback project, referenced by identifier and never by path. The
 * schemaVersion names the project version the orchestration was authored
 * against; a reader that does not support that version rejects the reference.
 */
export const orchestrationProjectReferenceSchema = z.object({
  id: agentIdSchema,
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
});
export type OrchestrationProjectReference = z.infer<typeof orchestrationProjectReferenceSchema>;

/**
 * A shareable terminal target declaration. `profileId` names the private local
 * profile that holds the program, arguments, working directory, environment
 * names and secret names; those values never appear in this document.
 */
export const orchestrationTerminalTargetSchema = z.object({
  id: agentIdSchema,
  family: z.literal('terminal'),
  profileId: agentIdSchema,
  allowCommands: z.array(terminalCommandSchema).max(50),
});
export type OrchestrationTerminalTarget = z.infer<typeof orchestrationTerminalTargetSchema>;

/**
 * A shareable browser target declaration. `url` is the starting page; its
 * origin is the only origin live navigation may reach. The binding carries no
 * local profile, session or endpoint values, so the document stays shareable.
 */
export const orchestrationBrowserTargetSchema = z.object({
  id: agentIdSchema,
  family: z.literal('browser'),
  url: httpUrlSchema.refine(
    (value) => !/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(value),
    'Browser target URLs must not include credentials',
  ),
});
export type OrchestrationBrowserTarget = z.infer<typeof orchestrationBrowserTargetSchema>;

/** Closed set of target bindings. Later target families add a variant. */
export const orchestrationTargetSchema = z.discriminatedUnion('family', [
  orchestrationTerminalTargetSchema,
  orchestrationBrowserTargetSchema,
]);
export type OrchestrationTarget = z.infer<typeof orchestrationTargetSchema>;

/** One browser step action without its own id: the step id supplies it. */
export const orchestrationBrowserActionSchema = stepActionSchema;
export type OrchestrationBrowserAction = z.infer<typeof orchestrationBrowserActionSchema>;

/** Play a stored project from captured media. No target adapter is called. */
export const orchestrationPlaybackStepSchema = z.object({
  type: z.literal('playback'),
  id: agentIdSchema,
  project: orchestrationProjectReferenceSchema,
});
export type OrchestrationPlaybackStep = z.infer<typeof orchestrationPlaybackStepSchema>;

/** Run one closed terminal operation on a declared terminal target. */
export const orchestrationTerminalStepSchema = z.object({
  type: z.literal('terminal'),
  id: agentIdSchema,
  target: agentIdSchema,
  action: terminalOperationSchema,
});
export type OrchestrationTerminalStep = z.infer<typeof orchestrationTerminalStepSchema>;

/** Run one closed browser action on a declared browser target. */
export const orchestrationBrowserStepSchema = z.object({
  type: z.literal('browser'),
  id: agentIdSchema,
  target: agentIdSchema,
  action: orchestrationBrowserActionSchema,
});
export type OrchestrationBrowserStep = z.infer<typeof orchestrationBrowserStepSchema>;

/** Closed set of step kinds. Later kinds add a variant that old readers reject. */
export const orchestrationStepSchema = z.discriminatedUnion('type', [
  orchestrationPlaybackStepSchema,
  orchestrationTerminalStepSchema,
  orchestrationBrowserStepSchema,
]);
export type OrchestrationStep = z.infer<typeof orchestrationStepSchema>;

/**
 * Normalize an http(s) URL to its origin without relying on the URL global, so
 * this package stays free of platform types. Default ports are dropped and the
 * scheme and host compare case-insensitively. Undefined means unreadable or
 * credential-bearing.
 */
function httpOrigin(value: string): string | undefined {
  const match = /^(https?):\/\/([^/?#]+)/i.exec(value);
  if (match === null) return undefined;
  const scheme = match[1]!.toLowerCase();
  let authority = match[2]!.toLowerCase();
  if (authority.includes('@')) return undefined;
  const hostPort = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(authority);
  if (hostPort === null) return undefined;
  const host = hostPort[1]!;
  const port = hostPort[2];
  if (
    port === undefined ||
    (scheme === 'http' && port === '80') ||
    (scheme === 'https' && port === '443')
  ) {
    authority = host;
  } else {
    authority = `${host}:${port}`;
  }
  return `${scheme}://${authority}`;
}

/**
 * The `journey.orchestration` execution document. It is not a Journey project,
 * stores no media and is never accepted by any project parser. Live steps run
 * through the agent loop and policy engine; playback steps never call adapters.
 */
export const orchestrationSchema = z
  .object({
    schemaVersion: z.literal(ORCHESTRATION_VERSION),
    kind: z.literal('orchestration'),
    id: agentIdSchema,
    name: z.string().min(1).max(120),
    createdAt: timestampSchema,
    targets: z.array(orchestrationTargetSchema).max(20),
    failurePolicy: orchestrationFailurePolicySchema.default('stop'),
    steps: z.array(orchestrationStepSchema).min(1).max(200),
  })
  .superRefine((document, context) => {
    const targets = new Map<string, OrchestrationTarget>();
    document.targets.forEach((target, index) => {
      if (targets.has(target.id)) {
        context.addIssue({
          code: 'custom',
          path: ['targets', index, 'id'],
          message: `Duplicate target id "${target.id}"`,
        });
      } else {
        targets.set(target.id, target);
      }
      if (target.family !== 'terminal') return;
      const seenCommands = new Set<string>();
      target.allowCommands.forEach((command, commandIndex) => {
        if (seenCommands.has(command)) {
          context.addIssue({
            code: 'custom',
            path: ['targets', index, 'allowCommands', commandIndex],
            message: 'Duplicate allowed command',
          });
        }
        seenCommands.add(command);
      });
    });

    const stepIds = new Set<string>();
    document.steps.forEach((step, index) => {
      if (stepIds.has(step.id)) {
        context.addIssue({
          code: 'custom',
          path: ['steps', index, 'id'],
          message: `Duplicate step id "${step.id}"`,
        });
      }
      stepIds.add(step.id);
      if (step.type === 'playback') return;
      const target = targets.get(step.target);
      if (!target) {
        context.addIssue({
          code: 'custom',
          path: ['steps', index, 'target'],
          message: `Unknown target "${step.target}"`,
        });
        return;
      }
      if (step.type === 'terminal') {
        if (target.family !== 'terminal') {
          context.addIssue({
            code: 'custom',
            path: ['steps', index, 'target'],
            message: `Target "${step.target}" is not a terminal target`,
          });
          return;
        }
        if (
          step.action.operation === 'command' &&
          !target.allowCommands.includes(step.action.command)
        ) {
          context.addIssue({
            code: 'custom',
            path: ['steps', index, 'action', 'command'],
            message: 'Command is not in the target allowlist',
          });
        }
        return;
      }
      if (target.family !== 'browser') {
        context.addIssue({
          code: 'custom',
          path: ['steps', index, 'target'],
          message: `Target "${step.target}" is not a browser target`,
        });
        return;
      }
      if (step.action.action === 'navigate') {
        const stepOrigin = httpOrigin(step.action.url);
        const targetOrigin = httpOrigin(target.url);
        if (stepOrigin === undefined || targetOrigin === undefined || stepOrigin !== targetOrigin) {
          context.addIssue({
            code: 'custom',
            path: ['steps', index, 'action', 'url'],
            message: 'Navigation is outside the browser target origin',
          });
        }
      }
    });
  });

export type OrchestrationDocument = z.infer<typeof orchestrationSchema>;

/** Parse untrusted input into a validated orchestration document. */
export function parseOrchestration(input: unknown): OrchestrationDocument {
  return orchestrationSchema.parse(input);
}

/** Non-throwing variant for UI and CLI validation flows. */
export function safeParseOrchestration(
  input: unknown,
): z.ZodSafeParseResult<OrchestrationDocument> {
  return orchestrationSchema.safeParse(input);
}
