import { randomUUID } from 'node:crypto';

/**
 * Share links for a running agent session.
 *
 * Security property: a share can only suggest. A ticket grants exactly one
 * permission, `suggest`, and this registry has no API that approves, confirms
 * or executes anything. Suggestions are inert text queued for the local user
 * to read; the local user's confirmation remains the only path to a
 * consequential action.
 *
 * Suggestion text is untrusted input from outside the machine: it is bounded
 * in length and count, and it is never parsed as an action or a command here.
 */

export interface ShareTicket {
  token: string;
  sessionId: string;
  expiresAt: number;
  permission: 'suggest';
}

/** One queued suggestion. Plain data, never an action. */
export interface ShareSuggestion {
  sessionId: string;
  text: string;
  at: number;
}

export interface ShareRegistryOptions {
  /** Injected clock, in epoch milliseconds. */
  now: () => number;
}

/** Longest suggestion text kept, in UTF-16 code units. */
export const MAX_SUGGESTION_LENGTH = 2000;

/** Most suggestions kept per share; older ones are dropped first. */
export const MAX_SUGGESTIONS_PER_SHARE = 100;

export class ShareRegistry {
  private readonly now: () => number;
  private readonly tickets = new Map<string, ShareTicket>();
  private readonly queues = new Map<string, ShareSuggestion[]>();

  constructor(options: ShareRegistryOptions) {
    this.now = options.now;
  }

  /** Mint a suggest-only ticket. The token is the only secret in the share. */
  create(input: { sessionId: string; ttlMs: number }): ShareTicket {
    const ticket: ShareTicket = {
      token: randomUUID(),
      sessionId: input.sessionId,
      expiresAt: this.now() + input.ttlMs,
      permission: 'suggest',
    };
    this.tickets.set(ticket.token, ticket);
    this.queues.set(ticket.token, []);
    return { ...ticket };
  }

  /** The live ticket for a token, or undefined when unknown, revoked or expired. */
  verify(token: string): ShareTicket | undefined {
    const ticket = this.tickets.get(token);
    if (ticket === undefined || !this.isLive(ticket)) return undefined;
    return { ...ticket };
  }

  /** Revoke a token and drop its queue; true when a ticket was removed. */
  revoke(token: string): boolean {
    this.queues.delete(token);
    return this.tickets.delete(token);
  }

  /** Only live tickets, in creation order. */
  list(): ShareTicket[] {
    return [...this.tickets.values()]
      .filter((ticket) => this.isLive(ticket))
      .map((ticket) => ({ ...ticket }));
  }

  /**
   * Queue one suggestion for a live token, or return undefined for an invalid
   * token. The text is capped at MAX_SUGGESTION_LENGTH and the queue keeps the
   * newest MAX_SUGGESTIONS_PER_SHARE entries, so a share can never grow
   * unbounded.
   */
  submitSuggestion(token: string, text: string): ShareSuggestion | undefined {
    const ticket = this.verify(token);
    if (ticket === undefined) return undefined;
    const queue = this.queues.get(token);
    if (queue === undefined) return undefined;
    const suggestion: ShareSuggestion = {
      sessionId: ticket.sessionId,
      text: text.slice(0, MAX_SUGGESTION_LENGTH),
      at: this.now(),
    };
    if (queue.length >= MAX_SUGGESTIONS_PER_SHARE) queue.shift();
    queue.push(suggestion);
    return { ...suggestion };
  }

  /** Queued suggestions for a live token, oldest first; empty otherwise. */
  suggestions(token: string): readonly ShareSuggestion[] {
    if (this.verify(token) === undefined) return [];
    return (this.queues.get(token) ?? []).map((suggestion) => ({ ...suggestion }));
  }

  private isLive(ticket: ShareTicket): boolean {
    return ticket.expiresAt > this.now();
  }
}
