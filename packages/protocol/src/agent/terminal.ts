import { z } from 'zod';
import { keyChordSchema } from './keys.js';
import { agentIdSchema } from './primitives.js';

/** ASCII control characters (C0 and DEL); newlines and escapes are never literal text. */
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** One line of literal terminal text with a bounded length and no control characters. */
function literalTerminalText(max: number, message: string) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !hasControlCharacter(value), message);
}

/** Text typed into a terminal as literal input; line breaks and control keys use `key`. */
export const terminalTextSchema = literalTerminalText(
  500,
  'Terminal text must not contain control characters',
);

/**
 * One exact command line. Command allowlists compare entries literally: an
 * entry never acts as a prefix, wildcard or regular expression.
 */
export const terminalCommandSchema = literalTerminalText(
  500,
  'Terminal commands must not contain control characters',
).refine((value) => value.trim() === value, 'Terminal commands must not have outer whitespace');

/** Literal text to wait for in the redacted terminal stream. */
export const terminalWaitTextSchema = literalTerminalText(
  200,
  'Terminal wait text must not contain control characters',
);

const commandOperation = z.object({
  operation: z.literal('command'),
  command: terminalCommandSchema,
});

const typeOperation = z.object({
  operation: z.literal('type'),
  text: terminalTextSchema,
});

const keyOperation = z.object({
  operation: z.literal('key'),
  key: keyChordSchema,
});

const resizeOperation = z.object({
  operation: z.literal('resize'),
  columns: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
});

const waitForOperation = z.object({
  operation: z.literal('waitFor'),
  text: terminalWaitTextSchema,
  timeoutMs: z.number().int().min(0).max(30_000),
});

/** The closed set of terminal operations, without action identity. */
export const terminalOperationSchema = z.discriminatedUnion('operation', [
  commandOperation,
  typeOperation,
  keyOperation,
  resizeOperation,
  waitForOperation,
]);

/**
 * The closed terminal action set. It is validated before policy classification,
 * joins the live agent action union, and never enters a v2 desktop project.
 */
export const terminalActionSchema = z.discriminatedUnion('operation', [
  commandOperation.extend({ kind: z.literal('terminal'), id: agentIdSchema }),
  typeOperation.extend({ kind: z.literal('terminal'), id: agentIdSchema }),
  keyOperation.extend({ kind: z.literal('terminal'), id: agentIdSchema }),
  resizeOperation.extend({ kind: z.literal('terminal'), id: agentIdSchema }),
  waitForOperation.extend({ kind: z.literal('terminal'), id: agentIdSchema }),
]);

export type TerminalOperation = z.infer<typeof terminalOperationSchema>;
export type TerminalAction = z.infer<typeof terminalActionSchema>;
