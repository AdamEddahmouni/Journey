import { z } from 'zod';
import { agentIdSchema, appIdentitySchema, pointSchema } from './primitives.js';

export const pointerButtonSchema = z.enum(['left', 'right', 'middle']);

export const pointerGestureSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), point: pointSchema }),
  z.object({
    type: z.literal('click'),
    point: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
  z.object({
    type: z.literal('doubleClick'),
    point: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
  z.object({
    type: z.literal('drag'),
    from: pointSchema,
    to: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
  z.object({
    type: z.literal('scroll'),
    point: pointSchema,
    deltaX: z.number().int().min(-10_000).max(10_000),
    deltaY: z.number().int().min(-10_000).max(10_000),
  }),
]);

export const pointerActionSchema = z.object({
  kind: z.literal('pointer'),
  id: agentIdSchema,
  gesture: pointerGestureSchema,
});

/**
 * A modifier chord using Journey's documented key names. `Win` is the Windows
 * key, `Meta` is the platform meta modifier (Command on macOS, Super on Linux)
 * and `Cmd` is macOS's name for it. An unknown key is a protocol error, not a
 * runtime surprise.
 */
const KEY_CHORD =
  /^((Ctrl|Alt|Shift|Win|Meta|Cmd)\+)*(F([1-9]|1[0-2])|Enter|Escape|Tab|Backspace|Delete|Space|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|[A-Za-z0-9])$/;

export const keysInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1).max(500) }),
  z.object({
    type: z.literal('chord'),
    chord: z.string().min(2).max(40).regex(KEY_CHORD, 'Unsupported key chord'),
  }),
]);

export const keysActionSchema = z.object({
  kind: z.literal('keys'),
  id: agentIdSchema,
  input: keysInputSchema,
});

export const windowOperationSchema = z.enum(['focus', 'launch', 'close']);

export const windowActionSchema = z.object({
  kind: z.literal('window'),
  id: agentIdSchema,
  operation: windowOperationSchema,
  app: appIdentitySchema,
  titleMatch: z.string().min(1).max(200).optional(),
});

export const waitConditionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('window'),
    app: appIdentitySchema,
    titleMatch: z.string().min(1).max(200).optional(),
  }),
  /**
   * Only the fields the Windows helper checks live here. Other element-query
   * fields belong to grounding proposals and are rejected rather than ignored.
   */
  z.strictObject({
    type: z.literal('element'),
    app: appIdentitySchema,
    name: z.string().min(1).max(200),
    role: z.string().min(1).max(60).optional(),
  }),
]);

export const waitForActionSchema = z.object({
  kind: z.literal('waitFor'),
  id: agentIdSchema,
  condition: waitConditionSchema,
  timeoutMs: z.number().int().min(0).max(30_000),
});

/** The closed set of desktop actions. Nothing outside it can be executed. */
export const agentActionSchema = z.discriminatedUnion('kind', [
  pointerActionSchema,
  keysActionSchema,
  windowActionSchema,
  waitForActionSchema,
]);

export type AgentAction = z.infer<typeof agentActionSchema>;
