/**
 * Deterministic goal interpretation.
 *
 * Turns a free-text objective into a bounded GoalIntent against the discovered
 * application map. Categories are coarse and documented; no model is involved.
 */

import type { DiscoveryResult } from '../explorer/index.js';
import { elementKey, normalizeName } from '../identity.js';
import { stripFragment } from '../url.js';

/**
 * How a stated objective was understood against the discovered application.
 * Categories are deterministic: no model is involved.
 */
export type GoalCategory = 'overview' | 'feature' | 'section' | 'workflow' | 'unsupported';

export interface GoalIntent {
  category: GoalCategory;
  /** One sentence for humans: what the goal was matched to. */
  explanation: string;
  /** Page URLs ranked by relevance, best first. */
  pages: string[];
  /** Section heading texts that match the goal. */
  sections: string[];
  /** Element keys (`elementKey`: role and name) that match the goal. */
  controls: string[];
  /** The clauses the objective was decomposed into, in order. */
  objectives?: string[];
}

/** Words that do not make a goal more specific than "show me the product". */
const GENERIC_GOAL_WORDS = new Set([
  'product',
  'overview',
  'app',
  'site',
  'website',
  'everything',
  'general',
  'tour',
  'walkthrough',
]);

/**
 * Interpret a free-text goal deterministically against the discovered map.
 * The categories are deliberately coarse and documented: overview (nothing
 * specific asked), feature (one matching control), workflow (several matching
 * controls on one page), section (a matching heading), unsupported (the goal
 * named nothing the application exposes - the overview is shown instead).
 * This is bounded interpretation, not natural-language understanding.
 */
function interpretClause(goal: string | undefined, discovery: DiscoveryResult): GoalIntent {
  const trimmed = (goal ?? '').trim();
  const overview = (explanation: string): GoalIntent => ({
    category: 'overview',
    explanation,
    pages: [],
    sections: [],
    controls: [],
  });
  if (trimmed.length === 0) return overview('No goal given: showing a general overview.');
  const significant = [...words(trimmed)].filter((word) => !GENERIC_GOAL_WORDS.has(word));
  if (significant.length === 0) {
    return overview('The goal asks for a general overview.');
  }
  const needle = significant.join(' ');

  const pageScores = new Map<string, number>();
  const sections: string[] = [];
  const controlMatches: Array<{ key: string; page: string; score: number }> = [];
  for (const page of discovery.pages) {
    let score = wordOverlap(needle, page.title) * 2;
    for (const heading of page.headingDetails) {
      const overlap = wordOverlap(needle, heading.text);
      if (overlap > 0) {
        sections.push(heading.text);
        score += overlap * 2;
      }
    }
    for (const element of page.elements) {
      if (!element.targetable || element.sensitive) continue;
      const overlap = wordOverlap(needle, element.name);
      if (overlap > 0) {
        controlMatches.push({
          key: elementKey(element),
          page: page.url,
          score: overlap,
        });
        score += overlap * 3;
      }
    }
    if (score > 0) pageScores.set(page.url, score);
  }
  // Only the best-matching controls count: "export report" should not drag in
  // every other control that happens to share the word "report".
  const bestControlScore = Math.max(0, ...controlMatches.map((match) => match.score));
  const bestControls = controlMatches.filter((match) => match.score === bestControlScore);
  const controls = [...new Set(bestControls.map((match) => match.key))];
  const controlsPerPage = new Map<string, number>();
  for (const match of bestControls) {
    controlsPerPage.set(match.page, (controlsPerPage.get(match.page) ?? 0) + 1);
  }
  const pages = [...pageScores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([url]) => url);

  if ([...controlsPerPage.values()].some((count) => count >= 2)) {
    return {
      category: 'workflow',
      explanation: 'The goal names several controls on one page; showing them in order.',
      pages,
      sections,
      controls,
    };
  }
  if (controls.length > 0) {
    return {
      category: 'feature',
      explanation: 'The goal names a control the application exposes; focusing on it.',
      pages,
      sections,
      controls,
    };
  }
  if (sections.length > 0) {
    return {
      category: 'section',
      explanation: 'The goal names a section of the application; focusing on it.',
      pages,
      sections,
      controls,
    };
  }
  if (pages.length > 0) {
    return {
      category: 'section',
      explanation: 'The goal names a page of the application; opening it first.',
      pages,
      sections,
      controls,
    };
  }
  return {
    category: 'unsupported',
    explanation: 'The goal did not match anything the application exposes; showing the overview.',
    pages: [],
    sections: [],
    controls: [],
  };
}

/** Split an objective into clauses: "manage members and billing" names two. */
function goalClauses(goal: string | undefined): string[] {
  if (!goal) return [];
  return goal
    .split(/\s*(?:[,;]|\band\b|\bthen\b|&)\s*/i)
    .map((clause) => clause.trim())
    .filter(
      (clause) =>
        clause.length > 0 && [...words(clause)].some((word) => !GENERIC_GOAL_WORDS.has(word)),
    );
}

/**
 * Interpret a free-text objective against the discovered application.
 *
 * The objective is first decomposed into clauses (its "objectives"), each
 * interpreted by the same bounded clause matcher; the results are merged in
 * order. Decomposition changes nothing for a single-clause goal, and never
 * claims natural-language understanding: the categories stay coarse and the
 * explanation names what was actually matched.
 */
export function interpretGoal(goal: string | undefined, discovery: DiscoveryResult): GoalIntent {
  const clauses = goalClauses(goal);
  if (clauses.length <= 1) {
    const intent = interpretClause(clauses[0] ?? goal, discovery);
    return clauses.length === 0 ? intent : { ...intent, objectives: clauses };
  }

  const intents = clauses.map((clause) => interpretClause(clause, discovery));
  const pageScores = new Map<string, { score: number; order: number }>();
  intents.forEach((intent, order) => {
    intent.pages.forEach((url, rank) => {
      const entry = pageScores.get(url) ?? { score: 0, order };
      entry.score += Math.max(1, 20 - rank * 5);
      entry.order = Math.min(entry.order, order);
      pageScores.set(url, entry);
    });
  });
  const pages = [...pageScores.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order || a[0].localeCompare(b[0]))
    .map(([url]) => url);
  const sections = [...new Set(intents.flatMap((intent) => intent.sections))];
  const controls = [...new Set(intents.flatMap((intent) => intent.controls))];

  const controlsPerPage = new Map<string, number>();
  for (const key of controls) {
    const page = discovery.pages.find((candidate) =>
      candidate.elements.some((element) => elementKey(element) === key),
    );
    if (page) controlsPerPage.set(page.url, (controlsPerPage.get(page.url) ?? 0) + 1);
  }
  const category: GoalCategory = [...controlsPerPage.values()].some((count) => count >= 2)
    ? 'workflow'
    : controls.length > 0
      ? 'feature'
      : sections.length > 0 || pages.length > 0
        ? 'section'
        : intents.every((intent) => intent.category === 'unsupported')
          ? 'unsupported'
          : 'overview';
  return {
    category,
    explanation: `The objective names ${clauses.length} parts (${clauses.join('; ')}); matching them in order.`,
    pages,
    sections,
    controls,
    objectives: clauses,
  };
}

/**
 * Compare discovered URLs independent of a trailing slash, so a link to
 * `/pricing` still matches a page that redirected to `/pricing/`.
 */
export function urlKey(url: string): string {
  try {
    const parsed = new URL(stripFragment(url));
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return url;
  }
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'your',
  'this',
  'that',
  'from',
  'into',
  'show',
  'main',
  'page',
  'application',
  'demonstrate',
]);

function words(text: string | undefined): Set<string> {
  if (!text) return new Set();
  return new Set(
    normalizeName(text)
      .split(' ')
      .filter((word) => word.length >= 4 && !STOP_WORDS.has(word)),
  );
}

export function wordOverlap(a: string | undefined, b: string | undefined): number {
  const first = words(a);
  const second = words(b);
  let count = 0;
  for (const word of first) if (second.has(word)) count += 1;
  return count;
}
