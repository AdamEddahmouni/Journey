import { z } from 'zod';
import { agentActionSchema } from './actions.js';
import { agentIdSchema, appIdentitySchema, pointSchema, timestampSchema } from './primitives.js';

/** Risk classes, computed by the policy engine from the action and its context. */
export const riskClassSchema = z.enum(['observe', 'navigate', 'reversible', 'consequential']);

export const policyDecisionSchema = z.enum(['allow', 'confirm', 'deny']);

export const actionResultSchema = z.enum(['executed', 'refused', 'failed', 'cancelled']);

export type RiskClass = z.infer<typeof riskClassSchema>;
export type PolicyDecision = z.infer<typeof policyDecisionSchema>;
export type ActionResult = z.infer<typeof actionResultSchema>;

/** How a proposed target was resolved to a point. */
export const groundingStrategySchema = z.enum([
  'ax-exact',
  'ax-normalized',
  'ax-unique-name',
  'vision-verified',
  'vision-unverified',
]);

/** Confidence in the recorded grounding, derived from the resolver's evidence. */
export const groundingConfidenceSchema = z.enum(['high', 'medium', 'low']);

/** The resolved element's screen rectangle in physical pixels. */
export const groundingBoundsSchema = pointSchema.extend({
  width: z.number().int().min(0).max(65_535),
  height: z.number().int().min(0).max(65_535),
});

/**
 * What the agent did to resolve a proposed target, recorded after the fact by
 * the agent. It is evidence, never model-supplied policy: it cannot change the
 * risk class or the policy decision, and entries without it stay valid.
 */
export const groundingEvidenceSchema = z.object({
  strategy: groundingStrategySchema,
  role: z.string().min(1).max(60),
  name: z.string().min(1).max(200),
  bounds: groundingBoundsSchema.optional(),
  confidence: groundingConfidenceSchema,
});

export type GroundingEvidence = z.infer<typeof groundingEvidenceSchema>;

/**
 * One journal entry: what was proposed, how it was classified, what the policy
 * decided and what happened. The model never supplies the risk or the decision.
 */
export const journalEntrySchema = z
  .object({
    action: agentActionSchema,
    /** The application that was in front, recorded by the agent, not the model. */
    app: appIdentitySchema.optional(),
    /** When the action was journaled, from the agent's clock. */
    startedAt: timestampSchema.optional(),
    /** How the target was grounded, recorded by the agent, not the model. */
    grounding: groundingEvidenceSchema.optional(),
    risk: riskClassSchema,
    decision: policyDecisionSchema,
    result: actionResultSchema,
    durationMs: z.number().int().min(0).max(600_000).optional(),
  })
  .superRefine((entry, context) => {
    if (entry.decision === 'deny' && entry.result !== 'refused') {
      context.addIssue({
        code: 'custom',
        path: ['result'],
        message: 'A denied action can only be recorded as refused',
      });
    }
  });

export type JournalEntry = z.infer<typeof journalEntrySchema>;

export const AGENT_SESSION_VERSION = 1;

/**
 * The agent session journal. It is deliberately not a Journey project: it
 * records desktop actions and policy decisions, and is versioned on its own
 * (decision D3). Media is never stored here.
 */
export const agentSessionSchema = z
  .object({
    schemaVersion: z.literal(AGENT_SESSION_VERSION),
    kind: z.literal('agent.session'),
    id: agentIdSchema,
    createdAt: timestampSchema,
    platform: z.enum(['windows', 'macos', 'linux']),
    instruction: z.string().min(1).max(2000),
    model: z.object({
      provider: z.string().min(1).max(120),
      name: z.string().min(1).max(120),
    }),
    entries: z.array(journalEntrySchema).max(10_000),
    outcome: z.enum(['completed', 'stopped', 'failed']).optional(),
    /** Why the session ended this way, when it did not complete cleanly. */
    outcomeDetail: z.string().min(1).max(500).optional(),
  })
  .superRefine((session, context) => {
    const seen = new Set<string>();
    session.entries.forEach((entry, index) => {
      if (seen.has(entry.action.id)) {
        context.addIssue({
          code: 'custom',
          path: ['entries', index, 'action', 'id'],
          message: `Duplicate action id "${entry.action.id}"`,
        });
      }
      seen.add(entry.action.id);
    });
  });

export type AgentSession = z.infer<typeof agentSessionSchema>;

/** Parse untrusted input into a validated agent session. */
export function parseAgentSession(input: unknown): AgentSession {
  return agentSessionSchema.parse(input);
}

/** Non-throwing variant for UI and CLI validation flows. */
export function safeParseAgentSession(input: unknown): z.ZodSafeParseResult<AgentSession> {
  return agentSessionSchema.safeParse(input);
}
