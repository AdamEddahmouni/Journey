#!/usr/bin/env node
/**
 * Validates a pull request title against the same Conventional Commits shape
 * enforced by @commitlint/config-conventional on commit subjects.
 * Strips a trailing " (#1234)" suffix before validation (GitHub squash merges).
 */

const CONVENTIONAL_TYPES = new Set([
  'build',
  'chore',
  'ci',
  'docs',
  'feat',
  'fix',
  'perf',
  'refactor',
  'revert',
  'style',
  'test',
]);

const PR_NUMBER_SUFFIX = /\s\(#\d+\)$/;

/** @param {string} title */
export function normalizePullRequestTitle(title) {
  return title.trim().replace(PR_NUMBER_SUFFIX, '').trim();
}

/**
 * @param {string} title Raw PR title (may include PR number suffix).
 * @returns {{ ok: true } | { ok: false; reason: string }}
 */
export function validatePullRequestTitle(title) {
  if (!title || !String(title).trim()) {
    return { ok: false, reason: 'empty title' };
  }

  const header = normalizePullRequestTitle(title);
  if (header.length > 100) {
    return { ok: false, reason: 'header exceeds 100 characters (after removing PR number suffix)' };
  }

  const match = header.match(/^([a-z]+)(?:\(([^)]+)\))?(!)?: ([\s\S]+)$/);
  if (!match) {
    return { ok: false, reason: 'subject does not match type(scope)?: description' };
  }

  const [, type, , , subject] = match;
  if (!CONVENTIONAL_TYPES.has(type)) {
    return { ok: false, reason: `unknown type "${type}"` };
  }
  if (!subject || !subject.trim()) {
    return { ok: false, reason: 'empty subject after colon' };
  }
  if (subject.endsWith('.')) {
    return { ok: false, reason: 'subject must not end with a period' };
  }
  if (subject !== subject.trim()) {
    return { ok: false, reason: 'subject has leading or trailing whitespace' };
  }
  const bannedCases = ['sentence-case', 'start-case', 'pascal-case', 'upper-case'];
  for (const name of bannedCases) {
    if (matchesCase(subject, name)) {
      return { ok: false, reason: `subject must not use ${name}` };
    }
  }

  return { ok: true };
}

/** @param {string} value @param {string} kind */
function matchesCase(value, kind) {
  if (kind === 'upper-case') {
    return value === value.toUpperCase() && /[A-Z]/.test(value);
  }
  if (kind === 'pascal-case') {
    return /^([A-Z][a-z0-9]+)+$/.test(value.replace(/[^A-Za-z0-9]/g, '')) && /[a-z]/.test(value);
  }
  if (kind === 'start-case') {
    return /^([A-Z][a-z0-9]*)(\s[A-Z][a-z0-9]*)+$/.test(value);
  }
  if (kind === 'sentence-case') {
    return /^[A-Z][a-z]+(\s[a-z0-9]+)*$/.test(value);
  }
  return false;
}

function main() {
  const title = process.argv[2] ?? process.env.PR_TITLE ?? '';
  const result = validatePullRequestTitle(title);
  if (!result.ok) {
    console.error(`Invalid pull request title: ${result.reason}`);
    console.error(`Title: ${JSON.stringify(title)}`);
    process.exit(1);
  }
}

if (import.meta.url === new URL(process.argv[1], 'file:').href) {
  main();
}
