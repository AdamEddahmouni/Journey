import {
  agentProposalSchema,
  agentSessionSchema,
  desktopActionSchema,
  type ActionResult,
  type AgentProposal,
  type AgentSession,
  type DesktopAction,
  type ElementQuery,
  type GroundingEvidence,
  type JournalEntry,
} from '@journey/protocol';
import { assembleAxExcerpt, type AxExcerpt } from '../agent/context.js';
import type { ModelProvider } from '../agent/gateway.js';
import {
  allowsVisionFallback,
  resolveElementWithRepair,
  sameWindowIdentity,
  type GroundingBounds,
  type GroundingPoint,
  type GroundingRefusal,
  type GroundingResult,
  type GroundingSuccess,
} from './grounding.js';
import type { AxSnapshot, AxSource } from './perception/ax.js';
import {
  InputArbiter,
  decidePolicy,
  redactJournalEntry,
  type PolicyContext,
  type PolicyResult,
} from './policy.js';
import { agentPlatform, type AgentPlatform } from './platform.js';
import type { DesktopSurface, DesktopWindow, PerformResult, ScreenFrame } from './surface.js';
import { outsideFrameRefusal, resolveElementWithVision } from './vision.js';

export interface PlannerInput {
  instruction: string;
  frontWindow?: DesktopWindow;
  windows: DesktopWindow[];
  history: JournalEntry[];
  /** A bounded, untrusted accessibility excerpt of the front window, when available. */
  ax?: AxExcerpt;
  /** Set on the one repair call after an element target was refused. */
  repair?: GroundingRepair;
}

/**
 * A refused element target and why. It is the only extra context a repair call
 * gets: the planner sees the typed refusal, with the candidate list when the
 * match was ambiguous (the model prompt lists a bounded number), and may
 * correct the target or fall back to a point.
 */
export interface GroundingRepair {
  /** The element query that was refused. */
  query: ElementQuery;
  /** The refusal, with candidates when the match was ambiguous. */
  refusal: GroundingRefusal;
}

/**
 * Proposes the next action, or undefined when the task is done. Model output
 * is untrusted: the loop validates it against the protocol before anything.
 */
export interface AgentPlanner {
  propose(
    input: PlannerInput,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<unknown | undefined>;
}

/**
 * Optional opt-in session recorder (ADR 0009). Hooks receive the same
 * injected clock as the loop, so frame and action times share one clock.
 */
export interface SessionRecorder {
  start?(now: Date): Promise<void>;
  beforeAction?(input: {
    action: DesktopAction;
    front?: DesktopWindow | undefined;
    grounding?: GroundingEvidence | undefined;
    now: Date;
  }): Promise<void>;
  afterAction?(input: {
    action: DesktopAction;
    front?: DesktopWindow | undefined;
    grounding?: GroundingEvidence | undefined;
    now: Date;
    result: PerformResult;
  }): Promise<void>;
  stop?(session: AgentSession): Promise<void>;
}

export interface RunAgentSessionOptions {
  sessionId: string;
  instruction: string;
  surface: DesktopSurface;
  planner: AgentPlanner;
  model: { provider: string; name: string };
  platform?: AgentPlatform;
  /** Hard bound on dispatched actions; the default is 25. */
  maxActions?: number;
  /** Present a consequential action to the user. Absent means unattended. */
  confirm?: (action: DesktopAction, reasons: string[]) => Promise<boolean>;
  arbiter?: InputArbiter;
  /** Cooperative cancellation, checked before proposing and before dispatch. */
  signal?: AbortSignal;
  /**
   * Accessibility trees for the model excerpt and element grounding, when the
   * platform has them. Absent means element proposals cannot be grounded, and
   * everything else runs exactly as before.
   */
  ax?: AxSource;
  /**
   * A vision adapter for the pixel fallback, used only when accessibility
   * grounding refuses. It must declare vision capability, and the surface must
   * report frame geometry. Absent means a refused element target stays
   * refused, exactly as before.
   */
  vision?: ModelProvider;
  /** Explicit opt-in recorder; frames stay ephemeral when absent. */
  recorder?: SessionRecorder | undefined;
  now?: () => Date;
}

const DEFAULT_MAX_ACTIONS = 25;

function actionEntry(input: {
  action: DesktopAction;
  front: DesktopWindow | undefined;
  policy: PolicyResult;
  result: ActionResult;
  grounding?: GroundingEvidence | undefined;
  startedAt: Date;
  durationMs?: number;
}): JournalEntry {
  return redactJournalEntry({
    action: input.action,
    ...(input.front?.app ? { app: input.front.app } : {}),
    startedAt: input.startedAt.toISOString(),
    ...(input.grounding ? { grounding: input.grounding } : {}),
    risk: input.policy.risk,
    decision: input.policy.decision,
    result: input.result,
    ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
  });
}

/** One refused element proposal, journaled with the query and the reason. */
function refusalEntry(input: {
  target: ElementTarget;
  refusal: GroundingRefusal;
  front: DesktopWindow | undefined;
  startedAt: Date;
}): JournalEntry {
  return {
    refused: {
      query: input.target.query,
      gesture: input.target.gesture,
      refusal: {
        kind: input.refusal.kind,
        detail: boundedText(input.refusal.detail, 500, 'Refused.'),
      },
    },
    ...(input.front?.app ? { app: input.front.app } : {}),
    startedAt: input.startedAt.toISOString(),
    result: 'refused',
  };
}

interface ElementTarget {
  query: ElementQuery;
  gesture: 'move' | 'click' | 'doubleClick' | 'scroll';
}

/** The element a pointer proposal names, when it names one instead of a point. */
function elementTargetOf(proposal: AgentProposal): ElementTarget | undefined {
  if (proposal.kind !== 'pointer' || proposal.gesture.type === 'drag') return undefined;
  const { element, type } = proposal.gesture;
  return element === undefined ? undefined : { query: element, gesture: type };
}

/** The concrete action a proposal already is, or undefined when it needs grounding. */
function concreteActionOf(proposal: AgentProposal): DesktopAction | undefined {
  const target = elementTargetOf(proposal);
  if (target !== undefined) return undefined;
  const validated = desktopActionSchema.safeParse(proposal);
  return validated.success ? validated.data : undefined;
}

/** Rebuild a resolved element gesture as the concrete action at the resolved point. */
function resolvedActionOf(
  proposal: AgentProposal,
  point: GroundingPoint,
): DesktopAction | undefined {
  if (proposal.kind !== 'pointer') return undefined;
  const gesture = proposal.gesture;
  let concrete: unknown;
  switch (gesture.type) {
    case 'drag':
      return undefined;
    case 'move':
      concrete = { kind: 'pointer', id: proposal.id, gesture: { type: 'move', point } };
      break;
    case 'click':
    case 'doubleClick':
      concrete = {
        kind: 'pointer',
        id: proposal.id,
        gesture: { type: gesture.type, point, button: gesture.button },
      };
      break;
    case 'scroll':
      concrete = {
        kind: 'pointer',
        id: proposal.id,
        gesture: { type: 'scroll', point, deltaX: gesture.deltaX, deltaY: gesture.deltaY },
      };
      break;
  }
  const validated = desktopActionSchema.safeParse(concrete);
  return validated.success ? validated.data : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function boundedText(value: string, max: number, fallback: string): string {
  const text = value.trim();
  if (text.length === 0) return fallback;
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * The journal evidence for one resolution. The accessibility tree is platform
 * data: role and name are unbounded and bounds may be fractional, so they are
 * bounded to what the journal schema accepts rather than failing the whole
 * session document later. An empty name still resolved, so it gets a
 * placeholder instead of an invalid entry.
 */
function evidenceOf(result: GroundingSuccess): GroundingEvidence {
  const bounds: GroundingBounds = result.node.bounds;
  return {
    strategy: result.strategy,
    role: boundedText(result.node.role, 60, 'unknown'),
    name: boundedText(result.node.name, 200, 'unnamed'),
    bounds: {
      x: clamp(Math.round(bounds.x), -32_768, 32_767),
      y: clamp(Math.round(bounds.y), -32_768, 32_767),
      width: clamp(Math.round(bounds.width), 0, 65_535),
      height: clamp(Math.round(bounds.height), 0, 65_535),
    },
    confidence: result.confidence,
  };
}

/**
 * One bounded excerpt of the front window, or undefined when there is no
 * source, no front window, or the provider fails. The source already degrades
 * to undefined on timeout; a thrown error is treated the same way so
 * perception can never fail the session.
 */
async function readAxExcerpt(
  source: AxSource | undefined,
  window: DesktopWindow | undefined,
): Promise<AxExcerpt | undefined> {
  if (source === undefined || window === undefined) return undefined;
  try {
    return assembleAxExcerpt(await source.axSnapshot(window));
  } catch {
    return undefined;
  }
}

/** Stands in when no AX source is wired, so an element target is still refused, never guessed. */
const UNAVAILABLE_AX_SOURCE: AxSource = { axSnapshot: async () => undefined };

type ProposalResolution =
  | { status: 'action'; action: DesktopAction; grounding?: GroundingEvidence | undefined }
  | { status: 'refused'; entry: JournalEntry }
  | { status: 'failed' };

/**
 * Turn one validated proposal into either a concrete action or a refusal.
 *
 * An element target is resolved against the live tree before the policy ever
 * sees it, with at most one repair: the planner is asked once with the typed
 * refusal (and the candidate list for ambiguity) and may return a corrected
 * element or a concrete action. When accessibility still refuses with
 * `not-found`, one pixel fallback runs before the refusal is journaled; any
 * other refusal is a tree disagreement that the pixel path must not override.
 * The fallback never gets a repair of its own, so the repair budget is shared
 * rather than doubled.
 */
async function groundProposal(input: {
  proposal: AgentProposal;
  front: DesktopWindow | undefined;
  source: AxSource | undefined;
  surface: DesktopSurface;
  vision: ModelProvider | undefined;
  signal: AbortSignal | undefined;
  repair: (repair: GroundingRepair) => Promise<unknown>;
  startedAt: Date;
}): Promise<ProposalResolution> {
  const target = elementTargetOf(input.proposal);
  if (target === undefined) {
    const action = concreteActionOf(input.proposal);
    return action === undefined ? { status: 'failed' } : { status: 'action', action };
  }

  if (input.front === undefined) {
    // There is nothing to resolve against and no window to repair for; the
    // refusal is journaled and the next turn re-reads the desktop.
    return {
      status: 'refused',
      entry: refusalEntry({
        target,
        refusal: {
          ok: false,
          kind: 'stale-window',
          detail: 'No front window is available to ground the target.',
        },
        front: undefined,
        startedAt: input.startedAt,
      }),
    };
  }

  const source = input.source ?? UNAVAILABLE_AX_SOURCE;
  let repairProposal: AgentProposal | undefined;
  let repairFailed = false;

  const result = await resolveElementWithRepair(source, input.front, target.query, {
    repropose: async (refusal) => {
      let reply: unknown;
      try {
        reply = await input.repair({ query: target.query, refusal });
      } catch {
        repairFailed = true;
        return undefined;
      }
      const parsed = agentProposalSchema.safeParse(reply);
      if (!parsed.success) return undefined;
      repairProposal = parsed.data;
      return elementTargetOf(parsed.data)?.query;
    },
  });

  if (repairFailed) return { status: 'failed' };

  if (result.ok) {
    const resolved = repairProposal ?? input.proposal;
    const action = resolvedActionOf(resolved, result.point);
    return action === undefined
      ? { status: 'failed' }
      : { status: 'action', action, grounding: evidenceOf(result) };
  }

  // A repair may replace the element target with an already concrete action.
  let finalProposal = input.proposal;
  let refusedTarget = target;
  if (repairProposal !== undefined) {
    const repairedTarget = elementTargetOf(repairProposal);
    if (repairedTarget === undefined) {
      const action = concreteActionOf(repairProposal);
      return action === undefined ? { status: 'failed' } : { status: 'action', action };
    }
    finalProposal = repairProposal;
    refusedTarget = repairedTarget;
  }

  // Accessibility is exhausted, including its one repair. Try the pixel
  // fallback once before journaling the refusal; it is strictly weaker
  // evidence, so it never repairs and never overrides a tree disagreement.
  const pixel = await visionFallback({
    provider: input.vision,
    surface: input.surface,
    source: input.source,
    front: input.front,
    query: refusedTarget.query,
    refusal: result,
    signal: input.signal,
  });
  if (pixel !== undefined && pixel.ok) {
    const action = resolvedActionOf(finalProposal, pixel.point);
    return action === undefined
      ? { status: 'failed' }
      : { status: 'action', action, grounding: evidenceOf(pixel) };
  }

  return {
    status: 'refused',
    entry: refusalEntry({
      target: refusedTarget,
      refusal: pixel !== undefined && !pixel.ok ? pixel : result,
      front: input.front,
      startedAt: input.startedAt,
    }),
  };
}

/**
 * One pixel resolution: capture a frame with geometry, ask the vision adapter
 * and cross-check its point against a fresh accessibility snapshot when the
 * platform has one. Undefined means the fallback is unavailable or produced no
 * usable answer; a returned refusal is real evidence that the pixel path
 * failed, and it is journaled instead of the accessibility refusal.
 *
 * Only a refusal that allows the pixel fallback is eligible (see
 * `allowsVisionFallback`): a target the tree refused as ambiguous, disabled,
 * offscreen or stale stays refused with its own reason. The front window is
 * read again at capture time, so the bounds check uses where the window is now
 * and a focus change during the turn skips the fallback instead of resolving
 * against the wrong window. A front window that does not overlap the captured
 * frame is refused as offscreen before the model is asked, so a capture that
 * misses a second screen cannot resolve against another window. Window
 * containment is checked when the surface reports window bounds; without them
 * an unverified click depends on the policy's confirmation gate.
 */
async function visionFallback(input: {
  provider: ModelProvider | undefined;
  surface: DesktopSurface;
  source: AxSource | undefined;
  front: DesktopWindow;
  query: ElementQuery;
  refusal: GroundingRefusal;
  signal: AbortSignal | undefined;
}): Promise<GroundingResult | undefined> {
  const { provider, front, query, refusal, source, surface } = input;
  if (!allowsVisionFallback(refusal)) return undefined;
  if (provider === undefined || !provider.capabilities.vision) return undefined;
  const captured = await captureFrontFrame(surface, front);
  if (captured === undefined) return undefined;
  const outOfFrame = outsideFrameRefusal(captured.window, captured.frame.geometry);
  if (outOfFrame !== undefined) return outOfFrame;
  const snapshot = await crossCheckSnapshot(source, captured.window);
  try {
    return await resolveElementWithVision({
      provider,
      query,
      frame: captured.frame,
      ...(snapshot === undefined ? {} : { snapshot }),
      window: captured.window,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch {
    // A provider failure is a missing fallback, never a failed session.
    return undefined;
  }
}

/**
 * Capture one frame with the front window as it is at capture time. Undefined
 * when the surface cannot map pixels, the capture fails, or the front window is
 * no longer the one the turn observed - the proposal is stale then.
 */
async function captureFrontFrame(
  surface: DesktopSurface,
  front: DesktopWindow,
): Promise<{ frame: ScreenFrame; window: DesktopWindow } | undefined> {
  if (surface.captureFrame === undefined) return undefined;
  try {
    const latest = await surface.frontWindow();
    if (latest === undefined || !sameWindowIdentity(latest, front)) return undefined;
    const frame = await surface.captureFrame();
    return { frame, window: latest };
  } catch {
    return undefined;
  }
}

/** A fresh tree of the front window for the cross-check, or undefined when none belongs to it. */
async function crossCheckSnapshot(
  source: AxSource | undefined,
  window: DesktopWindow,
): Promise<AxSnapshot | undefined> {
  if (source === undefined) return undefined;
  try {
    const snapshot = await source.axSnapshot(window);
    return snapshot !== undefined && sameWindowIdentity(snapshot.window, window)
      ? snapshot
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Run one bounded session: propose, validate, ground, classify, confirm,
 * perform, journal. Returns a validated session document; it never returns raw
 * model output and never lets an unvalidated action reach the surface.
 *
 * Grounding runs strictly before the policy, never after or around it: a
 * resolved element becomes an ordinary concrete action, so the risk class, the
 * never-unattended rule and confirmation apply to it unchanged. A refused
 * element proposal is journaled as refused and the loop continues, matching how
 * a policy refusal is handled: the refusal enters the history for the next
 * turn, and `maxActions` still bounds a planner that never recovers.
 */
export async function runAgentSession(options: RunAgentSessionOptions): Promise<AgentSession> {
  const { surface, planner, instruction } = options;
  const maxActions = options.maxActions ?? DEFAULT_MAX_ACTIONS;
  const arbiter = options.arbiter ?? new InputArbiter();
  const now = options.now ?? (() => new Date());
  const entries: JournalEntry[] = [];
  let outcome: 'completed' | 'stopped' | 'failed' = 'completed';
  let outcomeDetail: string | undefined;

  await options.recorder?.start?.(now());

  for (let index = 0; index < maxActions; index++) {
    if (options.signal?.aborted) {
      outcome = 'stopped';
      outcomeDetail = 'Stopped before dispatch.';
      break;
    }
    const front = await surface.frontWindow();
    const windows = await surface.listWindows();
    const ax = await readAxExcerpt(options.ax, front);
    const turn: PlannerInput = {
      instruction,
      ...(front ? { frontWindow: front } : {}),
      windows,
      history: [...entries],
      ...(ax ? { ax } : {}),
    };

    let proposed: unknown;
    try {
      proposed = await planner.propose(
        turn,
        options.signal === undefined ? {} : { signal: options.signal },
      );
    } catch {
      if (options.signal?.aborted) {
        outcome = 'stopped';
        outcomeDetail = 'Stopped while planning.';
      } else {
        outcome = 'failed';
        outcomeDetail = 'The planner failed.';
      }
      break;
    }
    if (proposed === undefined) break;

    const parsed = agentProposalSchema.safeParse(proposed);
    if (!parsed.success) {
      outcome = 'failed';
      outcomeDetail = 'The model proposed an invalid action.';
      break;
    }

    const resolution = await groundProposal({
      proposal: parsed.data,
      front,
      source: options.ax,
      surface,
      vision: options.vision,
      signal: options.signal,
      repair: (repair) =>
        planner.propose(
          { ...turn, repair },
          options.signal === undefined ? {} : { signal: options.signal },
        ),
      startedAt: now(),
    });

    if (resolution.status === 'failed') {
      if (options.signal?.aborted) {
        outcome = 'stopped';
        outcomeDetail = 'Stopped while grounding the target.';
      } else {
        outcome = 'failed';
        outcomeDetail = 'The proposal could not be resolved to an action.';
      }
      break;
    }
    if (resolution.status === 'refused') {
      if (options.signal?.aborted) {
        outcome = 'stopped';
        outcomeDetail = 'Stopped while grounding the target.';
        break;
      }
      entries.push(resolution.entry);
      if (index === maxActions - 1) {
        outcome = 'stopped';
        outcomeDetail = 'The action bound was reached.';
      }
      continue;
    }

    // The loop owns ids so a model cannot create duplicates or reuse one.
    const action: DesktopAction = { ...resolution.action, id: `a${index + 1}` };

    const context: PolicyContext = {
      ...(front?.app ? { app: front.app } : {}),
      ...(resolution.grounding
        ? { elementName: resolution.grounding.name, grounding: resolution.grounding }
        : {}),
      unattended: options.confirm === undefined,
    };
    const policy = decidePolicy(action, context);

    if (options.signal?.aborted || arbiter.isEngaged || !arbiter.canDispatch()) {
      entries.push(
        actionEntry({
          action,
          front,
          policy,
          result: 'cancelled',
          grounding: resolution.grounding,
          startedAt: now(),
        }),
      );
      outcome = 'stopped';
      outcomeDetail = 'Stopped before dispatch.';
      break;
    }

    if (policy.decision === 'deny') {
      entries.push(
        actionEntry({
          action,
          front,
          policy,
          result: 'refused',
          grounding: resolution.grounding,
          startedAt: now(),
        }),
      );
      continue;
    }

    if (policy.decision === 'confirm') {
      const confirmed = options.confirm ? await options.confirm(action, policy.reasons) : false;
      if (!confirmed) {
        entries.push(
          actionEntry({
            action,
            front,
            policy,
            result: 'refused',
            grounding: resolution.grounding,
            startedAt: now(),
          }),
        );
        continue;
      }
    }

    if (options.signal?.aborted) {
      entries.push(
        actionEntry({
          action,
          front,
          policy,
          result: 'cancelled',
          grounding: resolution.grounding,
          startedAt: now(),
        }),
      );
      outcome = 'stopped';
      outcomeDetail = 'Stopped before dispatch.';
      break;
    }

    // The injected clock also measures duration, so a fixed clock makes a
    // whole session document deterministic for golden-journal tests.
    await options.recorder?.beforeAction?.({
      action,
      ...(front === undefined ? {} : { front }),
      ...(resolution.grounding === undefined ? {} : { grounding: resolution.grounding }),
      now: now(),
    });
    const startedAt = now();
    const started = startedAt.getTime();
    let result: PerformResult;
    try {
      result = await surface.perform(action, {
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(action.kind === 'keys' ? { targetWindow: front } : {}),
      });
    } catch (error) {
      if (!options.signal?.aborted) throw error;
      result = { ok: false, detail: 'Cancelled' };
    }
    await options.recorder?.afterAction?.({
      action,
      ...(front === undefined ? {} : { front }),
      ...(resolution.grounding === undefined ? {} : { grounding: resolution.grounding }),
      now: now(),
      result,
    });
    if (options.signal?.aborted && !result.ok) {
      entries.push(
        actionEntry({
          action,
          front,
          policy,
          result: 'cancelled',
          grounding: resolution.grounding,
          startedAt,
          durationMs: now().getTime() - started,
        }),
      );
      outcome = 'stopped';
      outcomeDetail = 'Stopped while performing the action.';
      break;
    }
    entries.push(
      actionEntry({
        action,
        front,
        policy,
        result: result.ok ? 'executed' : 'failed',
        grounding: resolution.grounding,
        startedAt,
        durationMs: now().getTime() - started,
      }),
    );
    if (options.signal?.aborted) {
      outcome = 'stopped';
      outcomeDetail = 'Stopped after the action.';
      break;
    }
    if (index === maxActions - 1) {
      outcome = 'stopped';
      outcomeDetail = 'The action bound was reached.';
    }
  }

  const session = agentSessionSchema.parse({
    schemaVersion: 1,
    kind: 'agent.session',
    id: options.sessionId,
    createdAt: now().toISOString(),
    platform: options.platform ?? agentPlatform(),
    instruction,
    model: options.model,
    entries,
    outcome,
    ...(outcomeDetail === undefined ? {} : { outcomeDetail }),
  });
  await options.recorder?.stop?.(session);
  return session;
}
