import { z } from 'zod';
import { keyChordSchema } from './keys.js';
import { agentIdSchema, appIdentitySchema, pointSchema } from './primitives.js';
import { terminalActionSchema } from './terminal.js';

export { keyChordSchema };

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

export const keysInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1).max(500) }),
  z.object({
    type: z.literal('chord'),
    chord: keyChordSchema,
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

/**
 * The closed set of desktop actions: the v2 playback action schema and the
 * desktop surface set. Touch, install and terminal actions can never enter it.
 */
export const desktopActionSchema = z.discriminatedUnion('kind', [
  pointerActionSchema,
  keysActionSchema,
  windowActionSchema,
  waitForActionSchema,
]);

export type DesktopAction = z.infer<typeof desktopActionSchema>;

/**
 * The single live agent action union. Live target actions join here only; they
 * never widen `desktopActionSchema` or the schemaVersion 2 project format.
 * Old readers reject unknown kinds at parse instead of skipping them.
 */
export const agentActionSchema = z.discriminatedUnion('kind', [
  pointerActionSchema,
  keysActionSchema,
  windowActionSchema,
  waitForActionSchema,
  terminalActionSchema,
]);

export type AgentAction = z.infer<typeof agentActionSchema>;
