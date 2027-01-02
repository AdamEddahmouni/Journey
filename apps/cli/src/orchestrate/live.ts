import { printableLine } from '../cli-helpers.js';

/**
 * Live progress for a run: one line when a step starts, escaped redacted
 * output lines as terminal chunks arrive, and escaped playback progress
 * notes. Terminal output is buffered per target until a newline so a chunk
 * boundary never splits a line; a trailing partial line is flushed before the
 * next step and when the run ends.
 */
export class LiveOutput {
  private readonly pending = new Map<string, string>();
  private readonly emitLine: (line: string) => void;

  constructor(emitLine: (line: string) => void) {
    this.emitLine = emitLine;
  }

  /** Flush earlier output, then announce the step that is starting. */
  startStep(step: { id: string; type: string }): void {
    this.flush();
    this.emitLine(`step ${step.id} (${step.type})`);
  }

  /** Escape and print one progress message, such as browser playback progress. */
  note(message: string): void {
    this.emitLine(`  | ${printableLine(message)}`);
  }

  /** Stream one redacted terminal chunk for a target. */
  write(targetId: string, text: string): void {
    if (text.length === 0) return;
    const combined = `${this.pending.get(targetId) ?? ''}${text}`;
    const lines = combined.split('\n');
    const rest = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      this.emitLine(`  | ${printableLine(line)}`);
    }
    if (rest.length > 0) this.pending.set(targetId, rest);
    else this.pending.delete(targetId);
  }

  /** Print every buffered partial line; call before the final report. */
  flush(): void {
    for (const [targetId, text] of this.pending) {
      if (text.length > 0) this.emitLine(`  | ${printableLine(text)}`);
      this.pending.delete(targetId);
    }
  }
}
