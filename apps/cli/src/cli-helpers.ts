/**
 * Shared CLI helpers: interrupt cancellation, the bounded confirmation line,
 * terminal-safe text escaping and document issue formatting. Commands and
 * command modules use these instead of keeping private copies.
 */

/**
 * Ctrl+C or SIGTERM during a running command aborts it through the engine's
 * normal cancellation path, so owned processes close and the run records
 * `cancelled` instead of being left half-written. The listeners are removed
 * afterwards; a second signal terminates as usual.
 */
export async function withInterruptCancellation<T>(
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const signals = ['SIGINT', 'SIGTERM'] as const;
  for (const signal of signals) process.once(signal, abort);
  try {
    return await work(controller.signal);
  } finally {
    for (const signal of signals) process.off(signal, abort);
  }
}

/** How much of the action JSON the confirmation line shows before cutting it. */
const CONFIRMATION_ACTION_LIMIT = 200;

/**
 * One-line confirmation prompt: the policy's reasons, then the exact action as
 * compact JSON. The action is untrusted model or document output, so the JSON
 * is bounded and the kind is read defensively instead of assumed.
 */
export function formatConfirmation(action: unknown, reasons: string[]): string {
  const record = typeof action === 'object' && action !== null ? (action as object) : undefined;
  const kind =
    record !== undefined && 'kind' in record && typeof record.kind === 'string'
      ? record.kind
      : record !== undefined && 'action' in record && typeof record.action === 'string'
        ? `browser ${record.action}`
        : 'action';
  const json = compactJson(action);
  const bounded =
    json.length > CONFIRMATION_ACTION_LIMIT
      ? `${json.slice(0, CONFIRMATION_ACTION_LIMIT)}...`
      : json;
  return `Allow ${kind} (${reasons.join('; ')}): ${bounded}`;
}

function compactJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Escape control characters so child output cannot drive the user's terminal. */
export function printableLine(line: string): string {
  let out = '';
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    const visible =
      code === 0x09 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f));
    out += visible ? char : `\\x${code.toString(16).padStart(2, '0')}`;
  }
  return out;
}

export interface DocumentIssue {
  path: readonly PropertyKey[];
  message: string;
}

/** One-line summary of schema issues for an input error; never includes input values. */
export function formatDocumentIssues(issues: readonly DocumentIssue[]): string {
  return issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}
