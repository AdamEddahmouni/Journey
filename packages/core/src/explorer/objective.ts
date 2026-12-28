/**
 * Transparent, deterministic objective-aware discovery ranking.
 *
 * No model is involved. An objective is split into normalised terms; links,
 * page headings and targetable controls are scored by how many distinct
 * objective terms they contain. Link labels count twice and URL path words
 * count once. Every score is explainable by listing the matched terms, and
 * ties keep discovery (document) order, so a run is repeatable.
 *
 * Ranking only reorders the same safe frontier the explorer already builds:
 * origin, destructive-label and guard filters run before this module sees a
 * link, and no objective can widen navigation or add a page beyond the
 * existing page, depth and time bounds.
 */

import type { DiscoveredElement, DiscoveredPage } from './index.js';

const MAX_OBJECTIVE_TERMS = 24;
const MAX_RELEVANT_TARGETS = 100;

/** Common words that do not name an application feature. */
const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'for',
  'from',
  'how',
  'in',
  'into',
  'is',
  'it',
  'of',
  'on',
  'or',
  'our',
  'page',
  'screen',
  'show',
  'demonstrate',
  'that',
  'the',
  'their',
  'this',
  'to',
  'use',
  'user',
  'users',
  'using',
  'with',
  'your',
]);

/** Lower-case and strip a simple plural so "plans" and "plan" match. */
export function normalizeObjectiveTerm(raw: string): string {
  let term = raw.toLowerCase();
  if (term.length > 4 && term.endsWith('s') && !term.endsWith('ss')) {
    term = term.slice(0, -1);
  }
  return term;
}

function words(text: string): string[] {
  return (text.match(/[\p{L}\p{N}]+/gu) ?? []).map(normalizeObjectiveTerm);
}

/**
 * Split an objective into unique terms (max 24). Stop words and one/two-letter
 * words are ignored; numeric terms are kept. Order is first appearance.
 */
export function objectiveTerms(objective: string): string[] {
  const terms: string[] = [];
  for (const word of words(objective)) {
    if (word.length < 3 && !/^\d+$/.test(word)) continue;
    if (STOP_WORDS.has(word) || terms.includes(word)) continue;
    terms.push(word);
    if (terms.length >= MAX_OBJECTIVE_TERMS) break;
  }
  return terms;
}

export interface TextRelevance {
  score: number;
  matchedTerms: string[];
}

function distinctMatches(text: string, terms: readonly string[]): string[] {
  if (terms.length === 0) return [];
  const tokens = new Set(words(text));
  return terms.filter((term) => tokens.has(term));
}

/**
 * Score a link by its label (2 points per matched term) and URL path words
 * (1 point per matched term). Query strings and fragments are ignored.
 */
export function scoreLinkRelevance(
  name: string,
  href: string,
  terms: readonly string[],
): TextRelevance {
  const matched = new Set<string>();
  let score = 0;
  for (const term of distinctMatches(name, terms)) {
    matched.add(term);
    score += 2;
  }
  // Discovery links are absolute; an unparsable value contributes no path
  // matches rather than being treated as a word list.
  let path = '';
  try {
    path = new URL(href).pathname;
  } catch {
    // Keep the empty path: an unparsable href contributes no path matches.
  }
  for (const term of distinctMatches(path, terms)) {
    matched.add(term);
    score += 1;
  }
  return { score, matchedTerms: terms.filter((term) => matched.has(term)) };
}

/**
 * Score one targetable element. Its accessible name counts twice, its visible
 * text and section context once each; each distinct objective term contributes
 * its highest weight only.
 */
export function scoreElementRelevance(
  element: Pick<DiscoveredElement, 'name' | 'text' | 'section'>,
  terms: readonly string[],
): TextRelevance {
  const weighted = new Map<string, number>();
  const add = (text: string, weight: number): void => {
    for (const term of distinctMatches(text, terms)) {
      weighted.set(term, Math.max(weighted.get(term) ?? 0, weight));
    }
  };
  add(element.name, 2);
  add(element.text, 1);
  if (element.section) add(element.section, 1);
  const matchedTerms = terms.filter((term) => weighted.has(term));
  const score = matchedTerms.reduce((sum, term) => sum + (weighted.get(term) ?? 0), 0);
  return { score, matchedTerms };
}

/** One objective-relevant control found during discovery. */
export interface RelevantObjectiveTarget {
  url: string;
  role: string;
  name: string;
  score: number;
  matchedTerms: string[];
}

/** Transparent objective coverage report attached to discovery diagnostics. */
export interface ObjectiveReport {
  /** Trimmed objective text, capped at 500 characters. */
  text: string;
  /** Normalised, deduplicated objective terms. */
  terms: string[];
  /** Terms found in a page title/heading or a targetable control. */
  matchedTerms: string[];
  /** Terms found nowhere in the discovered pages or targetable controls. */
  missingTerms: string[];
  /** Fraction of terms found (0 when the objective has no usable terms). */
  coverage: number;
  /** Pages whose title, headings or targetable controls matched a term. */
  relevantPages: string[];
  /** Matching targetable controls, best first (up to 100 listed). */
  relevantTargets: RelevantObjectiveTarget[];
  /** Total matching targetable controls before the list cap. */
  relevantTargetCount: number;
  targetsTruncated: boolean;
  /** Extra discovery-run statistic: links scored for the frontier (when wired). */
  frontierScored?: number;
}

/**
 * Evaluate how well a set of discovered pages covers an objective. The same
 * function scores an objective-aware run and a plain baseline run, so the
 * comparison measures ordering and selection rather than two definitions.
 */
export function evaluateObjective(
  pages: readonly DiscoveredPage[],
  objective: string,
): ObjectiveReport {
  const text = objective.trim().slice(0, 500);
  const terms = objectiveTerms(text);
  const foundTerms = new Set<string>();
  const relevantPages: string[] = [];
  const candidates: Array<RelevantObjectiveTarget & { pageIndex: number; elementIndex: number }> =
    [];

  pages.forEach((page, pageIndex) => {
    let pageRelevant = false;
    const headingMatch = new Set<string>();
    for (const term of distinctMatches([page.title, ...page.headings].join(' '), terms)) {
      headingMatch.add(term);
    }
    if (headingMatch.size > 0) {
      pageRelevant = true;
      for (const term of headingMatch) foundTerms.add(term);
    }
    page.elements.forEach((element, elementIndex) => {
      if (!element.targetable) return;
      const relevance = scoreElementRelevance(element, terms);
      if (relevance.matchedTerms.length === 0) return;
      pageRelevant = true;
      for (const term of relevance.matchedTerms) foundTerms.add(term);
      candidates.push({
        url: page.url,
        role: element.role,
        name: element.name,
        score: relevance.score,
        matchedTerms: relevance.matchedTerms,
        pageIndex,
        elementIndex,
      });
    });
    if (pageRelevant && !relevantPages.includes(page.url)) relevantPages.push(page.url);
  });

  candidates.sort(
    (a, b) => b.score - a.score || a.pageIndex - b.pageIndex || a.elementIndex - b.elementIndex,
  );
  const matchedTerms = terms.filter((term) => foundTerms.has(term));
  const missingTerms = terms.filter((term) => !foundTerms.has(term));
  const relevantTargets: RelevantObjectiveTarget[] = candidates
    .slice(0, MAX_RELEVANT_TARGETS)
    .map(({ url, role, name, score, matchedTerms: matched }) => ({
      url,
      role,
      name,
      score,
      matchedTerms: matched,
    }));

  return {
    text,
    terms,
    matchedTerms,
    missingTerms,
    coverage:
      terms.length === 0 ? 0 : Math.round((matchedTerms.length / terms.length) * 1000) / 1000,
    relevantPages,
    relevantTargets,
    relevantTargetCount: candidates.length,
    targetsTruncated: candidates.length > MAX_RELEVANT_TARGETS,
  };
}
