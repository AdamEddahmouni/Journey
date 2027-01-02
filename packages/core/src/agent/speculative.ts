import { desktopActionSchema, type DesktopAction } from '@journey/protocol';
import { decidePolicy, type PolicyContext, type PolicyResult } from '../desktop/policy.js';

export interface SpeculativeDecision {
  dispatch: boolean;
  action?: DesktopAction;
  policy?: PolicyResult;
  error?: string;
}

/**
 * Whether a proposal made while the user is still speaking may be dispatched
 * early. Only a validated action the policy would allow anyway, and never a
 * consequential one, even if a future policy were to allow it.
 */
export function decideSpeculative(
  proposal: unknown,
  context: PolicyContext = {},
): SpeculativeDecision {
  const parsed = desktopActionSchema.safeParse(proposal);
  if (!parsed.success) return { dispatch: false, error: 'The proposal is not a valid action.' };
  const policy = decidePolicy(parsed.data, context);
  if (policy.risk === 'consequential') return { dispatch: false, action: parsed.data, policy };
  if (policy.decision !== 'allow') return { dispatch: false, action: parsed.data, policy };
  return { dispatch: true, action: parsed.data, policy };
}
