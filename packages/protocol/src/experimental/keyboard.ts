/**
 * Experimental prototype for ADR 0005 - semantic keyboard actions.
 *
 * This module is deliberately NOT exported from the protocol index and the
 * `press` action is NOT part of `ACTION_NAMES` or `stepSchema`: schema-v1
 * projects and every existing reader are unchanged. It prototypes the two
 * questions the ADR leaves open - the closed key contract and the safety
 * policy - so a future decision has tested code to promote or reject instead
 * of a prose sketch.
 *
 * Nothing here may be wired into the Actor until the ADR is accepted.
 */
import { z } from 'zod';
import { targetSchema } from '../schema.js';

/**
 * The closed key set. No modifiers, function keys, Tab, Delete or Backspace:
 * one key per step, and never a key that moves focus away from the grounded
 * target or erases content.
 */
export const KEYBOARD_PRESS_KEYS = [
  'Enter',
  'Escape',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
] as const;

export type KeyboardPressKey = (typeof KEYBOARD_PRESS_KEYS)[number];

/**
 * The shape a `press` step would have. It is a standalone schema, not a member
 * of the step union, so parsing a project can never produce one.
 */
export const keyboardPressStepSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
  action: z.literal('press'),
  key: z.enum(KEYBOARD_PRESS_KEYS),
  target: targetSchema,
});

export type KeyboardPressStep = z.infer<typeof keyboardPressStepSchema>;

/** Roles where arrow keys are the documented interaction. */
export const ARROW_KEY_ROLES = [
  'slider',
  'spinbutton',
  'listbox',
  'menu',
  'menubar',
  'tablist',
  'tree',
  'grid',
  'radiogroup',
] as const;

/** Roles where Space is the documented activation or toggle key. */
export const SPACE_KEY_ROLES = ['checkbox', 'switch', 'radio', 'button', 'tab'] as const;

export interface KeyboardPressPolicyInput {
  key: KeyboardPressKey;
  /** Resolved ARIA role of the grounded target. */
  role: string;
  /** Input type of the target, when it is an input. */
  inputType?: string | null;
  /** The target looks like a credential, payment or other sensitive field. */
  sensitive?: boolean;
  /**
   * The owning form's submit control, if any. `consequential` is decided by
   * the same safety policy a click goes through; this module never guesses it
   * from the name alone.
   */
  submitter?: { name: string; consequential: boolean } | null;
  /** The run was explicitly allowed to perform consequential actions. */
  allowConsequential?: boolean;
}

export interface KeyboardPressPolicy {
  allowed: boolean;
  /** One sentence a reviewer can check against the ADR. */
  reason: string;
}

/**
 * The ADR 0005 safety rules as a pure decision:
 *
 * - a sensitive field is never focused by a press step;
 * - Enter is a potential submission: a consequential submitter blocks it
 *   unless consequential actions were explicitly allowed;
 * - arrows are only for widgets where they are the documented interaction;
 * - Space only activates or toggles;
 * - Escape may dismiss anything, but can never confirm.
 */
export function keyboardPressPolicy(input: KeyboardPressPolicyInput): KeyboardPressPolicy {
  if (input.sensitive) {
    return { allowed: false, reason: 'The target is a sensitive field; press never focuses it.' };
  }
  if (input.key === 'Escape') {
    return { allowed: true, reason: 'Escape may dismiss the grounded target; it cannot confirm.' };
  }
  if (input.key === 'Enter') {
    const submitter = input.submitter;
    if (submitter?.consequential && !input.allowConsequential) {
      return {
        allowed: false,
        reason: `Enter would submit through "${submitter.name}", a consequential action.`,
      };
    }
    return {
      allowed: true,
      reason: submitter
        ? `Enter submits through "${submitter.name}", which the safety policy allows.`
        : 'Enter activates the grounded target, with no form submission behind it.',
    };
  }
  if (input.key === 'Space') {
    return (SPACE_KEY_ROLES as readonly string[]).includes(input.role)
      ? { allowed: true, reason: `Space is the documented key for role "${input.role}".` }
      : { allowed: false, reason: `Space is not meaningful on role "${input.role}".` };
  }
  // The four arrow keys.
  if ((ARROW_KEY_ROLES as readonly string[]).includes(input.role)) {
    return { allowed: true, reason: `Arrows are the documented interaction for "${input.role}".` };
  }
  if (input.role === 'textbox' || input.role === 'searchbox') {
    return {
      allowed: false,
      reason: 'An arrow key only moves the caret in a text field; it demonstrates nothing.',
    };
  }
  return {
    allowed: false,
    reason: `Arrows are not a meaningful interaction on role "${input.role}".`,
  };
}

/**
 * The compatibility facts a decision needs. A `press` step is a new action, so
 * a v1 reader cannot execute it; capability negotiation or a version bump is
 * required before it can be written into a project.
 */
export const KEYBOARD_PROTOCOL_EVALUATION = {
  action: 'press',
  minimumWriterSchemaVersion: 2,
  readsSchemaV1: true,
  writesSchemaV1: false,
  capability: 'keyboard.press',
  migration:
    'v1 projects remain readable and unchanged; a project that contains press is written as v2 and must be rejected by a v1 reader with a clear message instead of dropping the step.',
} as const;

/** Whether a reader that understands `schemaVersion` can execute press. */
export function supportsKeyboardPress(schemaVersion: number): boolean {
  return schemaVersion >= KEYBOARD_PROTOCOL_EVALUATION.minimumWriterSchemaVersion;
}
