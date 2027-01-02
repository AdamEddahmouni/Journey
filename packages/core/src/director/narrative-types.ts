/**
 * Shared narrative planning types.
 *
 * These describe the mutable planning context, scene diagnostics and the tour
 * helpers shared by the narrative and page-tour modules.
 */

import type { JourneyStep } from '@journey/protocol';
import type { DiscoveredElement, DiscoveryResult } from '../explorer/index.js';
import type { GoalIntent } from './goal-intent.js';
import type { GoalProgress, PlannedAction, PrerequisiteChain } from './goal-progress.js';

export interface PlanContext {
  steps: JourneyStep[];
  maxSteps: number;
  goal: string | undefined;
  intent: GoalIntent;
  discovery: DiscoveryResult;
  visited: Set<string>;
  /** Element keys already demonstrated anywhere in this narrative. */
  shown: Set<string>;
  /** Serialized targets the user excluded from the demonstration. */
  excluded: ReadonlySet<string>;
  /** Planning estimate of the duration so far, in milliseconds. */
  estimatedMs: number;
  /** Pages in the order the demonstration reached them. */
  sceneMarks: SceneMark[];
  /** Why each page transition was chosen, with the alternatives it beat. */
  decisions: NarrativeDecision[];
  /** Planned steps that target a control, in execution order. */
  actions: PlannedAction[];
}

/** Where one page's part of the demonstration begins and why it was chosen. */
export interface SceneMark {
  pageUrl: string;
  title: string;
  reason: string;
  startIndex: number;
}

/** One page of a demonstration: what it showed and why it was chosen. */
export interface NarrativeScene {
  /** `opening` is the entry page, `progression` a related page, `conclusion` the last one. */
  role: 'opening' | 'progression' | 'conclusion';
  pageUrl: string;
  title: string;
  /** Why this page follows the previous one; empty for the opening. */
  reason: string;
  stepIds: string[];
}

/** The deterministic plan plus the narrative it followed. */
export interface NarrativePlan {
  steps: JourneyStep[];
  scenes: NarrativeScene[];
  /** Human-readable notes about the narrative (page order, budget, stops). */
  notes: string[];
  /** Machine-readable explanation of the same decisions. */
  diagnostics: NarrativeDiagnostics;
}

/** A scored page-transition decision and the alternatives that lost. */
export interface NarrativeDecision {
  fromPage: string;
  chosen: { pageUrl: string; score: number; reason: string } | null;
  considered: Array<{ pageUrl: string; score: number; reason: string }>;
}

export interface NarrativeDiagnostics {
  intent: GoalIntent;
  budget: { maxSteps: number; used: number; pageLimit: number };
  /** Planning estimate, not the recorded duration. */
  duration: { estimatedMs: number; targetMs: number | null };
  pagesVisited: string[];
  decisions: NarrativeDecision[];
  /** Objective controls split into already satisfied, executed, excluded or unplanned. */
  goals?: GoalProgress[] | undefined;
  /** Prerequisite chains unlocked by planned steps. */
  prerequisiteChains?: PrerequisiteChain[] | undefined;
  stoppedBecause: 'budget' | 'page-limit' | 'no-more-pages' | 'complete';
  /** How much the planner trusts its own narrative, and why. */
  confidence: { level: 'low' | 'medium' | 'high'; score: number; reasons: string[] };
}

export interface TourOptions {
  allowNavigation: boolean;
  sectionBudget: number;
  fieldBudget: number;
  /** Rough requested length; the tour stops adding steps once it is reached. */
  targetDurationMs?: number | undefined;
  /** Why this page follows the previous one; empty for the opening. */
  entryReason?: string;
}

/**
 * The step sink is typed loosely on purpose: every step is parsed by
 * `stepSchema` in the closure that owns the step counter.
 */
export type PushStep = (
  step: Record<string, unknown>,
  source?: { pageUrl: string; element: DiscoveredElement },
) => boolean;
