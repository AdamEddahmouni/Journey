/**
 * Versioned objective profiles (lane B1).
 *
 * An objective profile is bounded, deterministic direction data: it tells the
 * Explorer which terms to prioritise, tells the workflow planner which kinds
 * of actions and outcomes matter, and tells the Director how long and how
 * emphatically to present the result. Profiles are plain validated data, not
 * hidden behaviour and not a model.
 *
 * Built-in profiles are immutable defaults. Every read returns a fresh copy,
 * so a caller cannot mutate shared state. Custom profiles use the same
 * schema; unknown fields are rejected. Resolution never reads the clock or
 * random state.
 *
 * Wiring this module into the Director and Explorer is deliberately separate:
 * callers pass the terms or directives they need, and existing planning stays
 * on its current defaults until a profile is explicitly selected.
 */

import { z } from 'zod';
import { normalizeObjectiveTerm, objectiveTerms } from '../explorer/objective.js';

/** Version of the objective profile shape and resolution semantics. */
export const OBJECTIVE_PROFILE_SCHEMA_VERSION = 1 as const;

/** Stable identifiers for the nine built-in objective profiles. */
export const OBJECTIVE_PROFILE_IDS = [
  'product-overview',
  'feature-introduction',
  'onboarding-walkthrough',
  'technical-demo',
  'developer-documentation',
  'release-announcement',
  'support-tutorial',
  'sales-demo',
  'short-form-social',
] as const;

export type ObjectiveProfileId = (typeof OBJECTIVE_PROFILE_IDS)[number];

const boundedWeight = z.number().min(0).max(2);

const provenanceSchema = z
  .object({
    origin: z.enum(['built-in', 'custom']),
    profileVersion: z.literal(OBJECTIVE_PROFILE_SCHEMA_VERSION),
    deterministic: z.literal(true),
    source: z.string().min(1).max(120),
  })
  .strict();

/**
 * Validated profile shape. All numeric values are bounded so a profile can
 * never turn into an unbounded duration, an extreme zoom or an unlimited tour.
 */
export const objectiveProfileSchema = z
  .object({
    schemaVersion: z.literal(OBJECTIVE_PROFILE_SCHEMA_VERSION),
    id: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(600),
    provenance: provenanceSchema,
    discovery: z
      .object({
        /** Focus terms added to the user objective for ranking/target order. */
        focusTerms: z.array(z.string().min(1).max(40)).min(1).max(24),
        /** Page budget hint; existing Explorer limits still apply. */
        preferredPageBudget: z.number().int().min(1).max(20),
        /** Prefer short paths over deep exploration when true. */
        shallowFirst: z.boolean(),
      })
      .strict(),
    workflow: z
      .object({
        relevanceWeights: z
          .object({
            control: boundedWeight,
            form: boundedWeight,
            milestone: boundedWeight,
            navigationPenalty: boundedWeight,
            redundantActionPenalty: boundedWeight,
          })
          .strict(),
        preferredPatterns: z.array(z.string().min(1).max(40)).max(16),
        avoidedPatterns: z.array(z.string().min(1).max(40)).max(16),
      })
      .strict(),
    actionSelection: z
      .object({
        preferForms: z.boolean(),
        preferPrimaryControls: z.boolean(),
        allowMultiPage: z.boolean(),
        maxSteps: z.number().int().min(2).max(24),
      })
      .strict(),
    sceneOrdering: z.enum([
      'context-first',
      'feature-first',
      'outcome-first',
      'problem-solution',
      'documentation-order',
    ]),
    duration: z
      .object({
        targetMs: z.number().int().min(3_000).max(180_000),
        minMs: z.number().int().min(3_000).max(180_000),
        maxMs: z.number().int().min(3_000).max(180_000),
      })
      .strict()
      .refine((value) => value.minMs <= value.targetMs && value.targetMs <= value.maxMs, {
        message: 'duration must satisfy minMs <= targetMs <= maxMs',
        path: ['targetMs'],
      }),
    pacing: z
      .object({
        readingMsPerWord: z.number().int().min(40).max(300),
        baseHoldMs: z.number().int().min(100).max(5_000),
        transitionMs: z.number().int().min(0).max(2_000),
      })
      .strict(),
    camera: z
      .object({
        zoom: z.enum(['none', 'subtle', 'standard', 'dynamic']),
        smoothMotion: z.boolean(),
        cursorEmphasis: z.enum(['subtle', 'standard', 'strong']),
      })
      .strict(),
    callouts: z
      .object({
        density: z.enum(['none', 'low', 'medium', 'high']),
        maxPerScene: z.number().int().min(0).max(8),
        includeContextCallout: z.boolean(),
      })
      .strict(),
    context: z
      .object({
        establishContext: z.boolean(),
        includeProblemStatement: z.boolean(),
        maxIntroMs: z.number().int().min(0).max(15_000),
      })
      .strict(),
    completion: z
      .object({
        requireOutcomeReveal: z.boolean(),
        requireCompletion: z.boolean(),
        /** Waiting for a verified outcome is allowed instead of being trimmed. */
        allowOutcomeHold: z.boolean(),
      })
      .strict(),
  })
  .strict();

export type ObjectiveProfile = z.infer<typeof objectiveProfileSchema>;
export type ObjectiveProfileInput = z.input<typeof objectiveProfileSchema>;

export class ObjectiveProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObjectiveProfileError';
  }
}

function builtIn(
  profile: Omit<ObjectiveProfile, 'schemaVersion' | 'provenance'>,
): ObjectiveProfile {
  return objectiveProfileSchema.parse({
    ...profile,
    schemaVersion: OBJECTIVE_PROFILE_SCHEMA_VERSION,
    provenance: {
      origin: 'built-in',
      profileVersion: OBJECTIVE_PROFILE_SCHEMA_VERSION,
      deterministic: true,
      source: 'journey-objective-profiles',
    },
  });
}

const BUILT_IN_PROFILES: readonly ObjectiveProfile[] = [
  builtIn({
    id: 'product-overview',
    name: 'Product overview',
    description:
      'Balanced tour of the main surfaces with context first and one clear outcome. Matches the default deterministic plan.',
    discovery: {
      focusTerms: ['overview', 'features', 'product'],
      preferredPageBudget: 4,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1,
        form: 0.6,
        milestone: 1,
        navigationPenalty: 1,
        redundantActionPenalty: 0.8,
      },
      preferredPatterns: ['overview', 'feature', 'view-switch'],
      avoidedPatterns: ['destructive', 'account-settings', 'sign-out'],
    },
    actionSelection: {
      preferForms: false,
      preferPrimaryControls: true,
      allowMultiPage: true,
      maxSteps: 12,
    },
    sceneOrdering: 'context-first',
    duration: { targetMs: 45_000, minMs: 20_000, maxMs: 90_000 },
    pacing: { readingMsPerWord: 110, baseHoldMs: 800, transitionMs: 320 },
    camera: { zoom: 'subtle', smoothMotion: true, cursorEmphasis: 'standard' },
    callouts: { density: 'low', maxPerScene: 2, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: false, maxIntroMs: 3_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: false, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'feature-introduction',
    name: 'Feature introduction',
    description:
      'Focus on one new capability: the feature action first, then the resulting state and its value.',
    discovery: {
      focusTerms: ['feature', 'new', 'create', 'edit'],
      preferredPageBudget: 4,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1.2,
        form: 0.8,
        milestone: 1.1,
        navigationPenalty: 1.1,
        redundantActionPenalty: 1,
      },
      preferredPatterns: ['feature', 'primary-action', 'create', 'reveal'],
      avoidedPatterns: ['navigation', 'settings', 'destructive'],
    },
    actionSelection: {
      preferForms: true,
      preferPrimaryControls: true,
      allowMultiPage: true,
      maxSteps: 12,
    },
    sceneOrdering: 'feature-first',
    duration: { targetMs: 40_000, minMs: 18_000, maxMs: 80_000 },
    pacing: { readingMsPerWord: 115, baseHoldMs: 800, transitionMs: 320 },
    camera: { zoom: 'standard', smoothMotion: true, cursorEmphasis: 'standard' },
    callouts: { density: 'medium', maxPerScene: 3, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: true, maxIntroMs: 4_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: false, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'onboarding-walkthrough',
    name: 'Onboarding walkthrough',
    description:
      'Step-by-step first-run flow that favours forms and ends only after the final step is visibly complete.',
    discovery: {
      focusTerms: ['onboarding', 'start', 'setup', 'continue'],
      preferredPageBudget: 3,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1,
        form: 1.2,
        milestone: 1.2,
        navigationPenalty: 1.2,
        redundantActionPenalty: 1,
      },
      preferredPatterns: ['form', 'step', 'continue', 'next', 'complete'],
      avoidedPatterns: ['pricing', 'settings', 'destructive'],
    },
    actionSelection: {
      preferForms: true,
      preferPrimaryControls: true,
      allowMultiPage: false,
      maxSteps: 16,
    },
    sceneOrdering: 'context-first',
    duration: { targetMs: 60_000, minMs: 25_000, maxMs: 120_000 },
    pacing: { readingMsPerWord: 125, baseHoldMs: 900, transitionMs: 350 },
    camera: { zoom: 'subtle', smoothMotion: true, cursorEmphasis: 'strong' },
    callouts: { density: 'medium', maxPerScene: 2, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: true, maxIntroMs: 4_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: true, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'technical-demo',
    name: 'Technical demonstration',
    description:
      'Compact, precise walkthrough for technical audiences with low callout noise and verified outcomes.',
    discovery: {
      focusTerms: ['workflow', 'api', 'data', 'build', 'inspect'],
      preferredPageBudget: 5,
      shallowFirst: false,
    },
    workflow: {
      relevanceWeights: {
        control: 1.2,
        form: 0.5,
        milestone: 1,
        navigationPenalty: 0.8,
        redundantActionPenalty: 1.2,
      },
      preferredPatterns: ['inspect', 'filter', 'run', 'compare', 'state-change'],
      avoidedPatterns: ['marketing', 'signup', 'subscribe', 'destructive'],
    },
    actionSelection: {
      preferForms: false,
      preferPrimaryControls: true,
      allowMultiPage: true,
      maxSteps: 14,
    },
    sceneOrdering: 'feature-first',
    duration: { targetMs: 70_000, minMs: 30_000, maxMs: 150_000 },
    pacing: { readingMsPerWord: 105, baseHoldMs: 700, transitionMs: 250 },
    camera: { zoom: 'standard', smoothMotion: true, cursorEmphasis: 'standard' },
    callouts: { density: 'low', maxPerScene: 2, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: false, maxIntroMs: 3_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: false, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'developer-documentation',
    name: 'Developer documentation',
    description:
      'Slower, readable order for documentation and reference surfaces; content reading time carries more of the budget.',
    discovery: {
      focusTerms: ['docs', 'guide', 'reference', 'example', 'api'],
      preferredPageBudget: 5,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 0.8,
        form: 0.4,
        milestone: 1,
        navigationPenalty: 1.3,
        redundantActionPenalty: 1,
      },
      preferredPatterns: ['documentation', 'section', 'link', 'example'],
      avoidedPatterns: ['checkout', 'purchase', 'destructive', 'sign-out'],
    },
    actionSelection: {
      preferForms: false,
      preferPrimaryControls: false,
      allowMultiPage: true,
      maxSteps: 10,
    },
    sceneOrdering: 'documentation-order',
    duration: { targetMs: 80_000, minMs: 35_000, maxMs: 180_000 },
    pacing: { readingMsPerWord: 150, baseHoldMs: 1_000, transitionMs: 300 },
    camera: { zoom: 'subtle', smoothMotion: true, cursorEmphasis: 'subtle' },
    callouts: { density: 'medium', maxPerScene: 3, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: true, maxIntroMs: 5_000 },
    completion: { requireOutcomeReveal: false, requireCompletion: false, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'release-announcement',
    name: 'Release announcement',
    description:
      'Short, energetic update: lead with the clearest outcome, keep navigation minimal and show strong callouts.',
    discovery: {
      focusTerms: ['new', 'release', 'highlight', 'demo'],
      preferredPageBudget: 3,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1.1,
        form: 0.5,
        milestone: 1.3,
        navigationPenalty: 1.4,
        redundantActionPenalty: 1.2,
      },
      preferredPatterns: ['reveal', 'primary-action', 'toggle', 'result'],
      avoidedPatterns: ['long-form', 'settings', 'navigation', 'destructive'],
    },
    actionSelection: {
      preferForms: false,
      preferPrimaryControls: true,
      allowMultiPage: false,
      maxSteps: 8,
    },
    sceneOrdering: 'outcome-first',
    duration: { targetMs: 25_000, minMs: 10_000, maxMs: 45_000 },
    pacing: { readingMsPerWord: 90, baseHoldMs: 650, transitionMs: 220 },
    camera: { zoom: 'dynamic', smoothMotion: true, cursorEmphasis: 'strong' },
    callouts: { density: 'high', maxPerScene: 3, includeContextCallout: false },
    context: { establishContext: false, includeProblemStatement: false, maxIntroMs: 2_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: false, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'support-tutorial',
    name: 'Support tutorial',
    description:
      'Problem-and-solution lesson that favours forms, gives explicit callouts and ends at a completed result.',
    discovery: {
      focusTerms: ['fix', 'troubleshoot', 'settings', 'save', 'resolve'],
      preferredPageBudget: 4,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1,
        form: 1.1,
        milestone: 1.2,
        navigationPenalty: 1.1,
        redundantActionPenalty: 1,
      },
      preferredPatterns: ['form', 'toggle', 'save', 'retry', 'complete'],
      avoidedPatterns: ['pricing', 'marketing', 'destructive'],
    },
    actionSelection: {
      preferForms: true,
      preferPrimaryControls: true,
      allowMultiPage: true,
      maxSteps: 14,
    },
    sceneOrdering: 'problem-solution',
    duration: { targetMs: 50_000, minMs: 20_000, maxMs: 110_000 },
    pacing: { readingMsPerWord: 125, baseHoldMs: 900, transitionMs: 320 },
    camera: { zoom: 'standard', smoothMotion: true, cursorEmphasis: 'strong' },
    callouts: { density: 'high', maxPerScene: 3, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: true, maxIntroMs: 5_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: true, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'sales-demo',
    name: 'Sales demonstration',
    description:
      'Value-led product highlight: compact, confident camera and callouts, with the business outcome shown early.',
    discovery: {
      focusTerms: ['value', 'pricing', 'plans', 'benefits', 'compare'],
      preferredPageBudget: 4,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1,
        form: 0.5,
        milestone: 1.3,
        navigationPenalty: 1.2,
        redundantActionPenalty: 1,
      },
      preferredPatterns: ['value', 'plan', 'compare', 'primary-action', 'result'],
      avoidedPatterns: ['settings', 'admin', 'destructive', 'long-form'],
    },
    actionSelection: {
      preferForms: false,
      preferPrimaryControls: true,
      allowMultiPage: true,
      maxSteps: 10,
    },
    sceneOrdering: 'outcome-first',
    duration: { targetMs: 35_000, minMs: 15_000, maxMs: 75_000 },
    pacing: { readingMsPerWord: 100, baseHoldMs: 750, transitionMs: 280 },
    camera: { zoom: 'dynamic', smoothMotion: true, cursorEmphasis: 'strong' },
    callouts: { density: 'medium', maxPerScene: 3, includeContextCallout: true },
    context: { establishContext: true, includeProblemStatement: true, maxIntroMs: 4_000 },
    completion: { requireOutcomeReveal: true, requireCompletion: false, allowOutcomeHold: true },
  }),
  builtIn({
    id: 'short-form-social',
    name: 'Short-form social showcase',
    description:
      'Very brief single-feature clip: fast pacing, dynamic camera, little context and one clear outcome.',
    discovery: {
      focusTerms: ['highlight', 'demo', 'quick', 'result'],
      preferredPageBudget: 2,
      shallowFirst: true,
    },
    workflow: {
      relevanceWeights: {
        control: 1.2,
        form: 0.6,
        milestone: 1.4,
        navigationPenalty: 1.5,
        redundantActionPenalty: 1.4,
      },
      preferredPatterns: ['primary-action', 'toggle', 'reveal', 'result'],
      avoidedPatterns: ['navigation', 'settings', 'long-form', 'destructive', 'pricing'],
    },
    actionSelection: {
      preferForms: false,
      preferPrimaryControls: true,
      allowMultiPage: false,
      maxSteps: 6,
    },
    sceneOrdering: 'feature-first',
    duration: { targetMs: 15_000, minMs: 8_000, maxMs: 25_000 },
    pacing: { readingMsPerWord: 80, baseHoldMs: 550, transitionMs: 180 },
    camera: { zoom: 'dynamic', smoothMotion: true, cursorEmphasis: 'strong' },
    callouts: { density: 'low', maxPerScene: 1, includeContextCallout: false },
    context: { establishContext: false, includeProblemStatement: false, maxIntroMs: 1_500 },
    completion: { requireOutcomeReveal: true, requireCompletion: false, allowOutcomeHold: false },
  }),
];

const PROFILE_BY_ID = new Map(BUILT_IN_PROFILES.map((profile) => [profile.id, profile]));

function cloneProfile(profile: ObjectiveProfile): ObjectiveProfile {
  return structuredClone(profile);
}

/** Validate unknown input against the versioned profile schema. */
export function validateObjectiveProfile(
  input: unknown,
): { ok: true; profile: ObjectiveProfile } | { ok: false; errors: string[] } {
  const parsed = objectiveProfileSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }
  return { ok: true, profile: parsed.data };
}

/** All built-in profiles in stable order, as fresh copies. */
export function listObjectiveProfiles(): ObjectiveProfile[] {
  return BUILT_IN_PROFILES.map(cloneProfile);
}

/** One built-in profile by id, or undefined when the id is not built in. */
export function getObjectiveProfile(id: string): ObjectiveProfile | undefined {
  const profile = PROFILE_BY_ID.get(id);
  return profile === undefined ? undefined : cloneProfile(profile);
}

/**
 * Resolve an optional profile id or custom profile value. Undefined selects the
 * existing default behaviour (`product-overview`). Invalid input throws an
 * ObjectiveProfileError with every validation message; nothing is guessed.
 */
export function resolveObjectiveProfile(
  input?: string | ObjectiveProfileInput | ObjectiveProfile | undefined,
): ObjectiveProfile {
  if (input === undefined) {
    const fallback = PROFILE_BY_ID.get('product-overview');
    if (fallback === undefined) {
      throw new ObjectiveProfileError('Built-in objective profiles are unavailable.');
    }
    return cloneProfile(fallback);
  }
  if (typeof input === 'string') {
    const profile = PROFILE_BY_ID.get(input);
    if (profile === undefined) {
      throw new ObjectiveProfileError(
        `Unknown objective profile "${input}". Available profiles: ${OBJECTIVE_PROFILE_IDS.join(', ')}.`,
      );
    }
    return cloneProfile(profile);
  }
  const validated = validateObjectiveProfile(input);
  if (!validated.ok) {
    throw new ObjectiveProfileError(`Invalid objective profile: ${validated.errors.join('; ')}.`);
  }
  return cloneProfile(validated.profile);
}

/**
 * Objective terms for discovery/planning: profile focus terms first, then the
 * user goal's meaningful terms. Deterministic, deduplicated, max 24 terms.
 */
export function objectiveProfileTerms(
  profileOrId?: string | ObjectiveProfileInput | ObjectiveProfile | undefined,
  goal?: string,
): string[] {
  const profile = resolveObjectiveProfile(profileOrId);
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of [...profile.discovery.focusTerms, ...objectiveTerms(goal ?? '')]) {
    const term = normalizeObjectiveTerm(raw);
    if (term.length === 0 || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
    if (terms.length >= 24) break;
  }
  return terms;
}

/** Planning directives derived from a validated profile; safe to serialise. */
export interface ObjectivePlanningDirectives {
  schemaVersion: 1;
  profileId: string;
  profileName: string;
  provenance: ObjectiveProfile['provenance'];
  terms: string[];
  discovery: ObjectiveProfile['discovery'];
  workflow: ObjectiveProfile['workflow'];
  actionSelection: ObjectiveProfile['actionSelection'];
  sceneOrdering: ObjectiveProfile['sceneOrdering'];
  duration: ObjectiveProfile['duration'];
  pacing: ObjectiveProfile['pacing'];
  camera: ObjectiveProfile['camera'];
  callouts: ObjectiveProfile['callouts'];
  context: ObjectiveProfile['context'];
  completion: ObjectiveProfile['completion'];
  /** True when this directive requires a visible final outcome. */
  requiresOutcome: boolean;
}

/**
 * Build deterministic directives a Director/Explorer adapter can consume
 * without mutating any existing defaults. The returned object is a fresh copy.
 */
export function buildObjectivePlanningDirectives(
  profileOrId?: string | ObjectiveProfileInput | ObjectiveProfile | undefined,
  goal?: string,
): ObjectivePlanningDirectives {
  const profile = resolveObjectiveProfile(profileOrId);
  return {
    schemaVersion: OBJECTIVE_PROFILE_SCHEMA_VERSION,
    profileId: profile.id,
    profileName: profile.name,
    provenance: structuredClone(profile.provenance),
    terms: objectiveProfileTerms(profile, goal),
    discovery: structuredClone(profile.discovery),
    workflow: structuredClone(profile.workflow),
    actionSelection: structuredClone(profile.actionSelection),
    sceneOrdering: profile.sceneOrdering,
    duration: structuredClone(profile.duration),
    pacing: structuredClone(profile.pacing),
    camera: structuredClone(profile.camera),
    callouts: structuredClone(profile.callouts),
    context: structuredClone(profile.context),
    completion: structuredClone(profile.completion),
    requiresOutcome:
      profile.completion.requireOutcomeReveal || profile.completion.requireCompletion,
  };
}
