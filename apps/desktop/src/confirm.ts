/**
 * The single gate between a proposed agent action and its execution.
 *
 * Every confirmation an agent asks for is parked here until a human answers it
 * or the run is stopped. Nothing else decides whether an action is allowed:
 * this queue is the only path a confirmation can take.
 */

export interface PendingConfirmation {
  id: string;
  action: unknown;
  reasons: string[];
}

interface PendingEntry {
  confirmation: PendingConfirmation;
  resolve: (allowed: boolean) => void;
}

export class ConfirmationQueue {
  private readonly entries = new Map<string, PendingEntry>();
  private nextId = 1;

  /** Enqueue a confirmation and wait for its answer. */
  ask(action: unknown, reasons: string[]): Promise<boolean> {
    const id = `confirm-${String(this.nextId)}`;
    this.nextId += 1;

    const confirmation: PendingConfirmation = { id, action, reasons: [...reasons] };

    return new Promise<boolean>((resolve) => {
      this.entries.set(id, { confirmation, resolve });
    });
  }

  /** A snapshot of what is still waiting for an answer. */
  pending(): PendingConfirmation[] {
    return [...this.entries.values()].map(({ confirmation }) => ({
      ...confirmation,
      reasons: [...confirmation.reasons],
    }));
  }

  /** Answer one confirmation. Returns false when the id is unknown. */
  resolve(id: string, allowed: boolean): boolean {
    const entry = this.entries.get(id);
    if (entry === undefined) {
      return false;
    }

    this.entries.delete(id);
    entry.resolve(allowed);
    return true;
  }

  /** Deny everything that is pending, for example when the run is stopped. */
  denyAll(): void {
    const entries = [...this.entries.values()];
    this.entries.clear();

    for (const entry of entries) {
      entry.resolve(false);
    }
  }
}
