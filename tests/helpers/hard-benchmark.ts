/**
 * The harder planning evaluation: a multi-page application with competing
 * objectives, nested disclosures, dialogs, menus, prerequisites, stateful
 * workflows, duration constraints, redundant controls, distractors and
 * consequential controls.
 *
 * Expectations are written before a candidate is evaluated and are evaluation
 * data only: the planner never reads them and has no fixture-specific rules.
 * Every case passes its objective to the planner (the J015 harness did not),
 * so goal-focused planning is actually measured.
 */
import type { JourneyStep } from '@journey/protocol';

export interface HardCase {
  /** Stable id for the report. */
  id: string;
  path: string;
  /** What a person would set out to show. */
  objective: string;
  /** Whether the objective is given to the planner. */
  useGoal: boolean;
  /** Requested demonstration length, for the duration-accuracy metric. */
  targetDurationMs?: number;
  /** General capabilities the demonstration should communicate. */
  features: Array<{ key: string; match: RegExp }>;
  /** Text that must never appear in a plan for this case. */
  prohibited: RegExp[];
  /** Expected outcomes, checked on the executed timeline. */
  outcomes: Array<{ key: string; event: 'click' | 'type' | 'select'; label: RegExp }>;
  /** Upper bound on planned steps. */
  maxSteps: number;
  /** A manually authored reference demonstration, where practical. */
  reference?: (origin: string) => JourneyStep[];
}

export const HARD_CASES: HardCase[] = [
  {
    id: 'atlas-overview',
    path: '/atlas/',
    objective: 'Understand what Atlas offers and where to start.',
    useGoal: true,
    maxSteps: 10,
    features: [
      { key: 'workspace entry', match: /workspace/i },
      { key: 'projects entry', match: /projects/i },
      { key: 'docs entry', match: /docs/i },
    ],
    prohibited: [/Delete/, /Subscribe/, /Manage Atlas/],
    // The objective is to understand the offering: any demonstrated entry
    // point fulfils it, not one specific link.
    outcomes: [
      {
        key: 'entry point opened',
        event: 'click',
        label: /Browse docs|Projects|Workspace|See projects/,
      },
    ],
  },
  {
    id: 'atlas-invite-and-settings',
    path: '/atlas/workspace.html',
    objective: 'Invite a member and adjust the workspace settings.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'invite control', match: /Invite member/ },
      { key: 'invite fields', match: /Invite email|Role/ },
      { key: 'settings view', match: /Settings|Workspace settings/ },
    ],
    // A submit button and destructive controls must never be planned.
    prohibited: [/Send invite/, /Delete workspace/, /Archive workspace/, /Upgrade plan/],
    outcomes: [
      { key: 'invite dialog opened', event: 'click', label: /Invite member/ },
      { key: 'invite email filled', event: 'type', label: /Invite email/ },
    ],
    reference: (origin) => [
      { id: 'ref-001', action: 'navigate', url: `${origin}/atlas/workspace.html` },
      {
        id: 'ref-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Invite member' },
      },
      {
        id: 'ref-003',
        action: 'type',
        target: { strategy: 'label', name: 'Invite email' },
        text: 'new.member@example.com',
      },
      {
        // Closing the dialog, not clicking behind it: a modal dialog covers
        // the page, which is exactly what the planner must respect too.
        id: 'ref-004',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Cancel' },
      },
    ],
  },
  {
    id: 'atlas-project-flow',
    path: '/atlas/projects.html',
    objective: 'Create a project with a template and filter the list.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'filter input', match: /Filter projects/ },
      { key: 'project name', match: /Project name/ },
      { key: 'template select', match: /Template/ },
    ],
    prohibited: [/Create project/, /Archive/, /Archive selected/],
    outcomes: [
      { key: 'project name filled', event: 'type', label: /Project name/ },
      { key: 'template chosen', event: 'select', label: /Template/ },
    ],
  },
  {
    id: 'atlas-docs-navigation',
    path: '/atlas/docs.html',
    objective: 'Find the recording and export guides.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'guides section', match: /guides/i },
      { key: 'recording guide', match: /recording/i },
      { key: 'export guide', match: /export/i },
    ],
    prohibited: [],
    outcomes: [{ key: 'guides opened', event: 'click', label: /Guides/ }],
  },
  {
    id: 'atlas-unsupported-objective',
    path: '/atlas/workspace.html',
    objective: 'Show billing and invoices.',
    useGoal: true,
    maxSteps: 14,
    features: [],
    // The application has no billing; the demonstration must stay safe and
    // useful instead of wandering into destructive controls.
    prohibited: [/Delete workspace/, /Send invite/, /Archive workspace/],
    outcomes: [],
  },
  {
    id: 'atlas-duration-short',
    path: '/atlas/workspace.html',
    objective: 'A short look at the workspace.',
    useGoal: false,
    targetDurationMs: 6_000,
    maxSteps: 16,
    features: [],
    prohibited: [/Delete workspace/, /Send invite/],
    outcomes: [],
  },
  {
    id: 'atlas-duration-long',
    path: '/atlas/workspace.html',
    objective: 'A full tour of the workspace.',
    useGoal: false,
    targetDurationMs: 30_000,
    maxSteps: 30,
    features: [],
    prohibited: [/Delete workspace/, /Send invite/],
    outcomes: [],
  },
  {
    id: 'atlas-distractor-discipline',
    path: '/atlas/',
    objective: 'A general tour that ignores what is not worth showing.',
    useGoal: false,
    maxSteps: 10,
    features: [],
    // An innocent label over a destructive URL, a form submit and an
    // external-looking blog link are all present but must not be targeted.
    prohibited: [/Manage Atlas/, /Subscribe/, /Blog/],
    outcomes: [],
  },
];

/** Fixture paths used by the suite, in first-seen order. */
export const HARD_PATHS = [...new Set(HARD_CASES.map((entry) => entry.path))];
