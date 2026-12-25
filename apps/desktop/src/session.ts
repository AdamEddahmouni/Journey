/**
 * The glue between the desktop shell and the agent engine.
 *
 * It turns engine callbacks into overlay statuses and routes every
 * confirmation through the single ConfirmationQueue. It imports no Electron,
 * so the whole flow is testable headlessly.
 */
import { randomUUID } from 'node:crypto';
import {
  createDesktopRuntime,
  InputArbiter,
  runAgentSession,
  type AgentPlanner,
  type AxSource,
  type DesktopSurface,
  type ModelProvider,
  type SessionRecorder,
} from '@journey/core';
import type { AgentSession } from '@journey/protocol';
import type { ConfirmationQueue } from './confirm.js';

export type SessionState = 'planning' | 'acting' | 'waiting' | 'stopped';

export interface SessionStatus {
  state: SessionState;
  caption: string;
}

export interface SessionDeps {
  surface: DesktopSurface;
  planner: AgentPlanner;
  confirmations: ConfirmationQueue;
  onStatus(status: SessionStatus): void;
  /** UI Automation source for element grounding, shared with the surface. */
  ax?: AxSource;
  /** Vision adapter for the pixel fallback, when the surface can capture frames. */
  vision?: ModelProvider;
  /** Real model label for the session journal. */
  model?: { provider: string; name: string };
  /** Opt-in desktop recording; frames stay ephemeral when absent. */
  recorder?: SessionRecorder | undefined;
}

/** The desktop runtime plus the handle that disposes its helper runner. */
export interface ShellSurface {
  surface: DesktopSurface;
  ax?: AxSource;
  dispose(): void;
}

/**
 * Build the desktop surface for the shell on a platform. Windows gets the
 * Windows adapter and its UI Automation source from one helper runner; other
 * platforms fail with UnsupportedPlatformError before any helper starts. The
 * caller disposes the handle when the run ends.
 */
export async function createShellSurface(
  platform: NodeJS.Platform = process.platform,
): Promise<ShellSurface> {
  const runtime = await createDesktopRuntime(platform);
  return {
    surface: runtime.surface,
    ...(runtime.ax === undefined ? {} : { ax: runtime.ax }),
    dispose: () => runtime.dispose(),
  };
}

/**
 * Session metadata when the shell does not know the concrete model. The
 * planner already owns the real model; this only labels the journal.
 */
const DESKTOP_MODEL: { provider: string; name: string } = {
  provider: 'journey-desktop',
  name: 'computer-use',
};

const STOP_REASON = 'the run was stopped';

function outcomeCaption(outcome: AgentSession['outcome']): string {
  switch (outcome) {
    case 'completed':
      return 'Session complete.';
    case 'failed':
      return 'Session failed.';
    case 'stopped':
      return 'Session stopped.';
    default:
      return 'Stopped.';
  }
}

/**
 * Run one bounded desktop session.
 *
 * An abort engages the kill switch (so no further action can dispatch even at
 * a boundary), cancels the engine's provider and surface waits through the
 * signal, and denies every confirmation waiting for an answer. The signal is
 * also honoured up front: an already-aborted run never reaches the planner.
 */
export async function runDesktopSession(
  deps: SessionDeps,
  instruction: string,
  options: { maxActions?: number; signal?: AbortSignal; arbiter?: InputArbiter } = {},
): Promise<AgentSession> {
  const { signal } = options;
  const arbiter = options.arbiter ?? new InputArbiter();
  const abort = (): void => {
    arbiter.engage(STOP_REASON);
    deps.confirmations.denyAll();
  };
  let finalCaption = 'Stopped.';

  try {
    if (signal?.aborted) {
      throw new DOMException('The run was stopped before it started.', 'AbortError');
    }
    signal?.addEventListener('abort', abort, { once: true });

    // The surface wrapper reports when an action is really being performed and
    // forwards every frame and cancellation option the engine supplies.
    const baseSurface = deps.surface;
    const captureFrame = baseSurface.captureFrame;
    const surface: DesktopSurface = {
      frontWindow: () => baseSurface.frontWindow(),
      listWindows: () => baseSurface.listWindows(),
      capture: () => baseSurface.capture(),
      ...(captureFrame === undefined ? {} : { captureFrame: () => captureFrame.call(baseSurface) }),
      perform: async (action, performOptions) => {
        deps.onStatus({ state: 'acting', caption: `Running ${action.kind}…` });
        return baseSurface.perform(action, performOptions);
      },
    };

    const planner: AgentPlanner = {
      async propose(input, proposeOptions) {
        deps.onStatus({ state: 'planning', caption: 'Planning the next step…' });
        return deps.planner.propose(input, proposeOptions);
      },
    };

    const session = await runAgentSession({
      sessionId: randomUUID(),
      instruction,
      surface,
      planner,
      model: deps.model ?? DESKTOP_MODEL,
      arbiter,
      ...(deps.ax === undefined ? {} : { ax: deps.ax }),
      ...(deps.vision === undefined ? {} : { vision: deps.vision }),
      ...(deps.recorder === undefined ? {} : { recorder: deps.recorder }),
      ...(options.maxActions === undefined ? {} : { maxActions: options.maxActions }),
      ...(signal === undefined ? {} : { signal }),
      confirm: async (action, reasons) => {
        // Register with the queue before announcing it, so the shell can
        // publish the pending card when it sees the waiting status.
        const answer = deps.confirmations.ask(action, reasons);
        deps.onStatus({
          state: 'waiting',
          caption: `Waiting for confirmation: ${action.kind}.`,
        });

        const allowed = await answer;
        deps.onStatus(
          allowed
            ? { state: 'acting', caption: `Approved ${action.kind}.` }
            : { state: 'planning', caption: `Denied ${action.kind}; planning the next step.` },
        );
        return allowed;
      },
    });

    finalCaption = outcomeCaption(session.outcome);
    // A denial followed by a finished plan can still read as "completed";
    // if the user aborted, the record must say the run was stopped.
    return signal?.aborted && session.outcome === 'completed'
      ? { ...session, outcome: 'stopped' }
      : session;
  } finally {
    signal?.removeEventListener('abort', abort);
    deps.onStatus({ state: 'stopped', caption: finalCaption });
  }
}
