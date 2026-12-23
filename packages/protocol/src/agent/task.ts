import { z } from 'zod';
import { agentActionSchema } from './actions.js';
import { agentIdSchema, timestampSchema } from './primitives.js';

/** Version of the agent.task document, versioned independently of projects. */
export const AGENT_TASK_VERSION = 1;

/**
 * One typed parameter of a task. Steps refer to it as `{{name}}`; a run
 * supplies a value, otherwise the default is used.
 */
export const agentTaskInputSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Input names must be identifiers'),
    type: z.enum(['string', 'number', 'boolean']),
    defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
    description: z.string().max(200).optional(),
  })
  .superRefine((input, context) => {
    if (input.defaultValue === undefined) return;
    if (typeof input.defaultValue !== input.type) {
      context.addIssue({
        code: 'custom',
        path: ['defaultValue'],
        message: `Default value must be a ${input.type}`,
      });
    }
  });

export type AgentTaskInput = z.infer<typeof agentTaskInputSchema>;

/** A step wraps an action so preconditions and assertions can join later. */
export const agentTaskStepSchema = z.object({
  action: agentActionSchema,
});

export type AgentTaskStep = z.infer<typeof agentTaskStepSchema>;

/**
 * A recorded automation: typed inputs plus the ordered desktop actions to
 * replay. It is not a Journey project and never carries media.
 */
export const agentTaskSchema = z
  .object({
    schemaVersion: z.literal(AGENT_TASK_VERSION),
    kind: z.literal('agent.task'),
    id: agentIdSchema,
    name: z.string().min(1).max(120),
    createdAt: timestampSchema,
    platform: z.enum(['windows', 'macos', 'linux']),
    inputs: z.array(agentTaskInputSchema).max(20),
    steps: z.array(agentTaskStepSchema).min(1).max(500),
  })
  .superRefine((task, context) => {
    const seen = new Set<string>();
    task.inputs.forEach((input, index) => {
      if (seen.has(input.name)) {
        context.addIssue({
          code: 'custom',
          path: ['inputs', index, 'name'],
          message: `Duplicate input name "${input.name}"`,
        });
      }
      seen.add(input.name);
    });
  });

export type AgentTask = z.infer<typeof agentTaskSchema>;

/** Parse untrusted input into a validated task. */
export function parseAgentTask(input: unknown): AgentTask {
  return agentTaskSchema.parse(input);
}

/** Non-throwing variant for UI and CLI validation flows. */
export function safeParseAgentTask(input: unknown): z.ZodSafeParseResult<AgentTask> {
  return agentTaskSchema.safeParse(input);
}
