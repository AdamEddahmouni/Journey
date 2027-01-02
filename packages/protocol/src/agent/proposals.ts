import { z } from 'zod';
import {
  keysActionSchema,
  pointerButtonSchema,
  waitForActionSchema,
  windowActionSchema,
} from './actions.js';
import { agentIdSchema, elementQuerySchema, pointSchema } from './primitives.js';

const pointerTargetShape = {
  point: pointSchema.optional(),
  element: elementQuerySchema.optional(),
};

/** Exactly one of point or element: both is ambiguous, neither has no target. */
const hasExactlyOneTarget = (gesture: { point?: unknown; element?: unknown }): boolean =>
  (gesture.point === undefined) !== (gesture.element === undefined);

/**
 * One pointer target in a proposal: a concrete point or a semantic element
 * query that the grounder resolves to one. Exactly one is required - a
 * gesture carrying both is rejected rather than silently preferring one.
 */
function withPointerTarget<Shape extends z.ZodRawShape>(shape: Shape) {
  return z
    .object({ ...shape, ...pointerTargetShape })
    .refine(hasExactlyOneTarget, 'A pointer gesture needs exactly one of point or element');
}

/**
 * A proposed pointer gesture. Unlike a concrete action, a single-target
 * gesture may name an element instead of a point. Drag stays concrete: its
 * two endpoints are independent targets, not one element.
 */
export const proposalPointerGestureSchema = z.discriminatedUnion('type', [
  withPointerTarget({ type: z.literal('move') }),
  withPointerTarget({ type: z.literal('click'), button: pointerButtonSchema.default('left') }),
  withPointerTarget({
    type: z.literal('doubleClick'),
    button: pointerButtonSchema.default('left'),
  }),
  withPointerTarget({
    type: z.literal('scroll'),
    deltaX: z.number().int().min(-10_000).max(10_000),
    deltaY: z.number().int().min(-10_000).max(10_000),
  }),
  z.object({
    type: z.literal('drag'),
    from: pointSchema,
    to: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
]);

export const proposalPointerActionSchema = z.object({
  kind: z.literal('pointer'),
  id: agentIdSchema,
  gesture: proposalPointerGestureSchema,
});

/**
 * What a model may propose to the desktop loop: the closed desktop action set,
 * except that a pointer gesture can target an element instead of a point. It
 * stays closed to desktop kinds, so live-only kinds such as terminal are
 * rejected. It is untrusted input - the grounder resolves the element query
 * and the policy still decides, so a proposal is never an action until it is
 * validated and grounded.
 */
export const agentProposalSchema = z.discriminatedUnion('kind', [
  proposalPointerActionSchema,
  keysActionSchema,
  windowActionSchema,
  waitForActionSchema,
]);

export type AgentProposal = z.infer<typeof agentProposalSchema>;

/** Parse untrusted model output into a validated proposal. */
export function parseAgentProposal(input: unknown): AgentProposal {
  return agentProposalSchema.parse(input);
}

/** Non-throwing variant for the proposal and repair flow. */
export function safeParseAgentProposal(input: unknown): z.ZodSafeParseResult<AgentProposal> {
  return agentProposalSchema.safeParse(input);
}
