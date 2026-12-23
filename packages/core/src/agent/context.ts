import type { JournalEntry } from '@journey/protocol';
import type { DesktopWindow } from '../desktop/surface.js';

export interface ContextInput {
  instruction: string;
  frontWindow?: DesktopWindow;
  windows: DesktopWindow[];
  history: JournalEntry[];
  maxWindows?: number;
  maxHistory?: number;
  maxChars?: number;
}

export interface AssembledContext {
  instruction: string;
  frontWindow?: DesktopWindow;
  windows: DesktopWindow[];
  recent: JournalEntry[];
  /** One line per entry that fell out of the recent window. */
  historySummary: string;
  estimatedChars: number;
  truncated: boolean;
}

/** One line per journal entry, for older history. */
export function summarizeEntry(entry: JournalEntry): string {
  const app = entry.app ? ` in ${entry.app}` : '';
  return `${entry.action.kind} ${entry.result} (${entry.risk}, ${entry.decision})${app}`;
}

/**
 * Build the model's working set: the front window first, a bounded window
 * list, the most recent journal entries and a summary of the older ones.
 * Everything is bounded so a long session cannot grow the prompt without limit.
 */
export function assembleContext(input: ContextInput): AssembledContext {
  const maxWindows = input.maxWindows ?? 8;
  const maxHistory = input.maxHistory ?? 10;
  const maxChars = input.maxChars ?? 8_000;
  let truncated = false;

  const rest = input.windows.filter((window) => window.handle !== input.frontWindow?.handle);
  const ordered = input.frontWindow ? [input.frontWindow, ...rest] : rest;
  let windows = ordered.slice(0, maxWindows);
  if (ordered.length > windows.length) truncated = true;

  let recent = input.history.slice(-maxHistory);
  const older = input.history.slice(0, Math.max(0, input.history.length - recent.length));
  let historySummary = older.map(summarizeEntry).join('\n');
  if (older.length > 0) truncated = true;

  const estimate = () =>
    JSON.stringify({
      instruction: input.instruction,
      windows,
      history: recent.length,
      summary: historySummary,
    }).length;

  while (estimate() > maxChars && windows.length > 0) {
    windows = windows.slice(0, -1);
    truncated = true;
  }
  while (estimate() > maxChars && recent.length > 0) {
    const dropped = recent[0];
    recent = recent.slice(1);
    if (dropped === undefined) break;
    historySummary += `${historySummary ? '\n' : ''}${summarizeEntry(dropped)}`;
    truncated = true;
  }
  while (estimate() > maxChars && historySummary.includes('\n')) {
    historySummary = historySummary.slice(historySummary.indexOf('\n') + 1);
    truncated = true;
  }

  return {
    instruction: input.instruction,
    ...(input.frontWindow ? { frontWindow: input.frontWindow } : {}),
    windows,
    recent,
    historySummary,
    estimatedChars: estimate(),
    truncated,
  };
}
