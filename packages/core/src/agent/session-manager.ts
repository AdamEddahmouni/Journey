import type { JournalEntry } from '@journey/protocol';

/** One independent agent session's identity. Each lane owns its own journal. */
export interface SessionLane {
  id: string;
  label: string;
  createdAt: number;
}

export interface SessionManagerOptions {
  /** Injected clock, in epoch milliseconds. */
  now: () => number;
}

/**
 * Keeps several agent sessions apart in one process. Each lane has its own
 * journal, so an entry recorded for one session can never be read as another
 * session's history.
 */
export class SessionManager {
  private readonly now: () => number;
  private readonly lanes = new Map<string, SessionLane>();
  private readonly journals = new Map<string, JournalEntry[]>();

  constructor(options: SessionManagerOptions) {
    this.now = options.now;
  }

  /** Create a lane. A duplicate id is a caller bug, so it is rejected. */
  add(input: { id: string; label: string }): SessionLane {
    if (this.lanes.has(input.id)) {
      throw new Error(`Session lane "${input.id}" already exists`);
    }
    const lane: SessionLane = { id: input.id, label: input.label, createdAt: this.now() };
    this.lanes.set(lane.id, lane);
    this.journals.set(lane.id, []);
    return { ...lane };
  }

  /** Remove a lane and its journal; true when the lane existed. */
  remove(id: string): boolean {
    this.journals.delete(id);
    return this.lanes.delete(id);
  }

  get(id: string): SessionLane | undefined {
    const lane = this.lanes.get(id);
    return lane === undefined ? undefined : { ...lane };
  }

  /** Lanes sorted by creation time. */
  list(): SessionLane[] {
    return [...this.lanes.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((lane) => ({ ...lane }));
  }

  /** Append to one lane's journal only; an unknown lane is a caller bug. */
  recordEntry(id: string, entry: JournalEntry): void {
    const journal = this.journals.get(id);
    if (journal === undefined) throw new Error(`Unknown session lane "${id}"`);
    journal.push(entry);
  }

  /** A copy of the lane's journal, safe for the caller to keep or mutate. */
  entries(id: string): JournalEntry[] {
    return [...(this.journals.get(id) ?? [])];
  }
}
