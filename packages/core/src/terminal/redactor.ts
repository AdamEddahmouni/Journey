import { Buffer } from 'node:buffer';
import { looksSensitiveValue, redactUrlForAi } from '../privacy.js';

/** Redaction categories reported without values. */
export const TERMINAL_REDACTION_CATEGORIES = [
  'declared-secret',
  'pem',
  'url',
  'bearer',
  'basic',
  'provider-key',
  'jwt',
  'sensitive-assignment',
  'email',
  'uuid',
  'hex-token',
  'token-like',
  'card-number',
  'workspace-path',
  'temp-path',
  'home-path',
  'oversized',
  'osc52',
] as const;
export type TerminalRedactionCategory = (typeof TERMINAL_REDACTION_CATEGORIES)[number];

/** Counts by category and affected step ids; it never carries a value. */
export interface TerminalRedactionReport {
  counts: Record<TerminalRedactionCategory, number>;
  redactedStepIds: string[];
  totalRedactions: number;
}

export interface TerminalRedactorOptions {
  /** Declared secret values read from the local profile, kept in memory only. */
  secrets?: readonly string[];
  /** User home root(s), replaced with `[home]`. */
  home?: string | readonly string[];
  /** Temporary directory root(s), replaced with `[tmp]`. */
  temp?: string | readonly string[];
  /** Declared working directory, replaced with `[workspace]`. */
  cwd?: string;
}

/**
 * Read declared secret values from the environment. A missing or empty
 * variable fails and names only the variable, never a value.
 */
export function resolveTerminalSecrets(
  names: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const values: string[] = [];
  for (const name of names) {
    const value = env[name];
    if (value === undefined || value.length === 0) {
      throw new Error(`Terminal secret variable "${name}" is not set.`);
    }
    values.push(value);
  }
  return values;
}

const REDACTED = '[redacted]';
const MAX_MASK_COLUMNS = 64;
const MAX_CARRY = 8192;

const SENSITIVE_QUERY_NAME =
  /(^|[-_.])(access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|password|passwd|pwd|api[-_]?key|apikey|key|auth|authorization|session|sessionid|sid|code|otp|signature|sig|credential|credentials|email|e[-_]?mail|user|username|login|phone|ssn|card|cvv|iban|account|q|query|search)([-_.]|$)/i;
const SENSITIVE_KEY_EXACT =
  /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|token|secret|password|passwd|authorization|cookie|session(?:[_-]?id)?)$/i;
const SENSITIVE_KEY_SUFFIX =
  /(?:^|[_-])(?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|token|secret|password|passwd|authorization|cookie|session(?:[_-]?id)?)$/i;

function isSensitiveKeyName(name: string): boolean {
  const clean = name.replace(/^--+/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(clean)) return false;
  return SENSITIVE_KEY_EXACT.test(clean) || SENSITIVE_KEY_SUFFIX.test(clean);
}
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;

function secretForms(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
    const base64 = Buffer.from(secret, 'utf8').toString('base64');
    forms.add(base64);
    forms.add(base64.replace(/=+$/, ''));
    forms.add(base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  }
  return [...forms].filter((form) => form.length > 0).sort((a, b) => b.length - a.length);
}

interface PathRule {
  root: string;
  category: TerminalRedactionCategory;
  marker: string;
}

function toRoots(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return typeof value === 'string' ? [value] : [...value];
}

function stripTrailingSeparators(value: string): string {
  let end = value.length;
  while (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code !== 0x2f && code !== 0x5c) break;
    end -= 1;
  }
  return value.slice(0, end);
}

function trimPathRoot(value: string): string {
  let root = value.trim();
  if (root.length === 0) return '';
  const driveRoot = /^[A-Za-z]:[\\/]$/.test(root);
  if (!driveRoot) root = stripTrailingSeparators(root);
  if (root === '' || root === '/' || root === '\\') return '';
  return root;
}

function pathRules(options: TerminalRedactorOptions): PathRule[] {
  const rules: PathRule[] = [];
  const add = (value: string, category: TerminalRedactionCategory, marker: string) => {
    const root = trimPathRoot(value);
    if (root === '') return;
    const variants = new Set<string>([root]);
    if (root.includes('\\')) variants.add(root.replace(/\\/g, '/'));
    if (root.includes('/')) variants.add(root.replace(/\//g, '\\'));
    for (const variant of variants) rules.push({ root: variant, category, marker });
  };
  if (options.cwd !== undefined) add(options.cwd, 'workspace-path', '[workspace]');
  for (const root of toRoots(options.temp)) add(root, 'temp-path', '[tmp]');
  for (const root of toRoots(options.home)) add(root, 'home-path', '[home]');
  return rules;
}

interface EscapeToken {
  kind: 'escape';
  text: string;
}

interface CharToken {
  kind: 'char';
  text: string;
  start: number;
  plainStart: number;
  plainEnd: number;
  width: number;
}

type Token = EscapeToken | CharToken;

interface TokenizedText {
  tokens: Token[];
  plain: string;
  incompleteIndex: number | null;
  osc52Dropped: number;
}

function parseEscapeEnd(input: string, start: number): number | 'incomplete' | 'invalid' {
  const next = input.charCodeAt(start + 1);
  if (Number.isNaN(next)) return 'incomplete';
  if (next === 0x5b) {
    let j = start + 2;
    while (j < input.length) {
      const code = input.charCodeAt(j);
      if (code >= 0x20 && code <= 0x3f) {
        j += 1;
        continue;
      }
      if (code >= 0x40 && code <= 0x7e) return j + 1;
      return 'invalid';
    }
    return 'incomplete';
  }
  if (next === 0x5d) {
    let j = start + 2;
    while (j < input.length) {
      const code = input.charCodeAt(j);
      if (code === 0x07) return j + 1;
      if (code === 0x1b) {
        if (j + 1 >= input.length) return 'incomplete';
        if (input.charCodeAt(j + 1) === 0x5c) return j + 2;
      }
      j += 1;
    }
    return 'incomplete';
  }
  if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
    let j = start + 2;
    while (j < input.length) {
      if (input.charCodeAt(j) === 0x1b) {
        if (j + 1 >= input.length) return 'incomplete';
        if (input.charCodeAt(j + 1) === 0x5c) return j + 2;
      }
      j += 1;
    }
    return 'incomplete';
  }
  let j = start + 1;
  while (j < input.length) {
    const code = input.charCodeAt(j);
    if (code >= 0x20 && code <= 0x2f) {
      j += 1;
      continue;
    }
    if (code >= 0x30 && code <= 0x7e) return j + 1;
    return 'invalid';
  }
  return 'incomplete';
}

function displayWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0;
  if (code >= 0x300 && code <= 0x36f) return 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function tokenize(input: string): TokenizedText {
  const tokens: Token[] = [];
  const parts: string[] = [];
  let plainLength = 0;
  let osc52Dropped = 0;
  let i = 0;
  while (i < input.length) {
    if (input.charCodeAt(i) === 0x1b) {
      const end = parseEscapeEnd(input, i);
      if (end === 'incomplete') {
        return { tokens, plain: parts.join(''), incompleteIndex: i, osc52Dropped };
      }
      if (end === 'invalid') {
        tokens.push({ kind: 'escape', text: '\x1b' });
        i += 1;
        continue;
      }
      const escape = input.slice(i, end);
      // OSC 52 writes the host clipboard and can carry secrets. Drop it instead
      // of copying its payload into the transcript.
      if (escape.startsWith('\x1b]52;')) osc52Dropped += 1;
      else tokens.push({ kind: 'escape', text: escape });
      i = end;
      continue;
    }
    const code = input.codePointAt(i) ?? 0;
    const char = String.fromCodePoint(code);
    tokens.push({
      kind: 'char',
      text: char,
      start: i,
      plainStart: plainLength,
      plainEnd: plainLength + char.length,
      width: displayWidth(char),
    });
    parts.push(char);
    plainLength += char.length;
    i += char.length;
  }
  return { tokens, plain: parts.join(''), incompleteIndex: null, osc52Dropped };
}

interface Candidate {
  start: number;
  end: number;
  category: TerminalRedactionCategory;
  priority: number;
  replacement: 'mask' | string;
  declared?: boolean;
}

function replacePathRoots(text: string, paths: readonly PathRule[]): string {
  let out = text;
  for (const rule of paths) out = out.split(rule.root).join(rule.marker);
  return out;
}

function redactTerminalUrl(raw: string, paths: readonly PathRule[]): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return REDACTED;
  }
  let redacted: string;
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    redacted = redactUrlForAi(raw);
  } else {
    const pathname = url.pathname
      .split('/')
      .map((segment) => (looksSensitiveValue(segment) ? REDACTED : segment))
      .join('/');
    const query: string[] = [];
    for (const [name, value] of url.searchParams) {
      const safe =
        SENSITIVE_QUERY_NAME.test(name) || looksSensitiveValue(value)
          ? REDACTED
          : value.slice(0, 200);
      query.push(`${encodeURIComponent(name)}=${encodeURIComponent(safe)}`);
    }
    redacted = `${url.protocol}//${url.host}${pathname}${query.length > 0 ? `?${query.join('&')}` : ''}`;
  }
  return replacePathRoots(redacted, paths);
}

function isTokenLike(value: string): boolean {
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

function collectCandidates(
  plain: string,
  secrets: readonly string[],
  paths: readonly PathRule[],
): Candidate[] {
  const candidates: Candidate[] = [];

  const declared: Array<[number, number]> = [];
  for (const form of secrets) {
    let from = 0;
    while (from <= plain.length - form.length) {
      const index = plain.indexOf(form, from);
      if (index === -1) break;
      declared.push([index, index + form.length]);
      from = index + form.length;
    }
  }
  declared.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const range of declared) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([range[0], range[1]]);
    }
  }
  for (const [start, end] of merged) {
    candidates.push({
      start,
      end,
      category: 'declared-secret',
      priority: 0,
      replacement: 'mask',
      declared: true,
    });
  }

  const pemRe =
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
  for (const match of plain.matchAll(pemRe)) {
    candidates.push({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      category: 'pem',
      priority: 1,
      replacement: REDACTED,
    });
  }

  for (const rule of paths) {
    let from = 0;
    while (from <= plain.length - rule.root.length) {
      const index = plain.indexOf(rule.root, from);
      if (index === -1) break;
      from = index + rule.root.length;
      const before = index === 0 || !/[A-Za-z0-9_]/.test(plain[index - 1] ?? '');
      const afterIndex = index + rule.root.length;
      const after = afterIndex >= plain.length || !/[A-Za-z0-9_-]/.test(plain[afterIndex] ?? '');
      if (!before || !after) continue;
      candidates.push({
        start: index,
        end: afterIndex,
        category: rule.category,
        priority: 2,
        replacement: rule.marker,
      });
    }
  }

  const urlRe = /\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]+/gi;
  for (const match of plain.matchAll(urlRe)) {
    const raw = match[0];
    const trailing = /[.,;:!?]+$/.exec(raw);
    const url = trailing === null ? raw : raw.slice(0, -trailing[0].length);
    const start = match.index ?? 0;
    if (url.length === 0) continue;
    candidates.push({
      start,
      end: start + url.length,
      category: 'url',
      priority: 3,
      replacement: redactTerminalUrl(url, paths),
    });
  }

  const bearerRe = /\bBearer[ \t]+([A-Za-z0-9._~+/=-]{4,})/gi;
  for (const match of plain.matchAll(bearerRe)) {
    const value = match[1] ?? '';
    const start = (match.index ?? 0) + match[0].length - value.length;
    candidates.push({
      start,
      end: start + value.length,
      category: 'bearer',
      priority: 4,
      replacement: 'mask',
    });
  }

  const basicRe = /\bBasic[ \t]+([A-Za-z0-9+/=]{8,})/gi;
  for (const match of plain.matchAll(basicRe)) {
    const value = match[1] ?? '';
    const start = (match.index ?? 0) + match[0].length - value.length;
    candidates.push({
      start,
      end: start + value.length,
      category: 'basic',
      priority: 4,
      replacement: 'mask',
    });
  }

  const providerRe =
    /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AKIA|AIza|hf_|xai-|gsk_|pplx-|npm_|nvapi-|csk-|sbp_)[A-Za-z0-9_=-]{6,}\b/g;
  for (const match of plain.matchAll(providerRe)) {
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'provider-key',
      priority: 4,
      replacement: 'mask',
    });
  }

  const jwtRe = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
  for (const match of plain.matchAll(jwtRe)) {
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'jwt',
      priority: 4,
      replacement: 'mask',
    });
  }

  const assignmentRe =
    /(^|[^A-Za-z0-9_-])((?:--)?[A-Za-z0-9_-]+)([ \t]*[=:][ \t]*["']?)([^\s&"',;]+)/gi;
  for (const match of plain.matchAll(assignmentRe)) {
    const key = match[2] ?? '';
    const value = match[4] ?? '';
    if (!isSensitiveKeyName(key)) continue;
    if (/^(?:bearer|basic)$/i.test(value)) continue;
    const start =
      (match.index ?? 0) + (match[1]?.length ?? 0) + key.length + (match[3]?.length ?? 0);
    candidates.push({
      start,
      end: start + value.length,
      category: 'sensitive-assignment',
      priority: 5,
      replacement: 'mask',
    });
  }

  const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  for (const match of plain.matchAll(emailRe)) {
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'email',
      priority: 6,
      replacement: 'mask',
    });
  }

  const uuidRe = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
  for (const match of plain.matchAll(uuidRe)) {
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'uuid',
      priority: 7,
      replacement: 'mask',
    });
  }

  const hexRe = /\b[a-fA-F0-9]{32,}\b/g;
  for (const match of plain.matchAll(hexRe)) {
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'hex-token',
      priority: 8,
      replacement: 'mask',
    });
  }

  const tokenRe = /\b[A-Za-z0-9_-]{32,}\b/g;
  for (const match of plain.matchAll(tokenRe)) {
    if (!isTokenLike(match[0])) continue;
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'token-like',
      priority: 9,
      replacement: 'mask',
    });
  }

  const cardRe = /\b(?:\d[ -]?){13,19}\b/g;
  for (const match of plain.matchAll(cardRe)) {
    const start = match.index ?? 0;
    candidates.push({
      start,
      end: start + match[0].length,
      category: 'card-number',
      priority: 10,
      replacement: 'mask',
    });
  }

  return candidates;
}

function selectCandidates(candidates: Candidate[]): Candidate[] {
  const protectedRanges = candidates
    .filter((candidate) => candidate.declared === true)
    .map((candidate) => ({ start: candidate.start, end: candidate.end }));
  const sorted = [...candidates].sort(
    (a, b) => a.start - b.start || a.priority - b.priority || b.end - b.start - (a.end - a.start),
  );
  const selected: Candidate[] = [];
  let lastEnd = -1;
  for (const candidate of sorted) {
    if (candidate.start < lastEnd) continue;
    if (candidate.declared !== true) {
      const partial = protectedRanges.some(
        (range) =>
          candidate.start < range.end &&
          candidate.end > range.start &&
          !(candidate.start <= range.start && candidate.end >= range.end),
      );
      if (partial) continue;
    }
    selected.push(candidate);
    lastEnd = candidate.end;
  }
  return selected;
}

type MatchPlan = { kind: 'mask' } | { kind: 'marker'; text: string };

function planFor(match: Candidate, plain: string): MatchPlan {
  if (match.replacement !== 'mask') return { kind: 'marker', text: match.replacement };
  let width = 0;
  for (const char of plain.slice(match.start, match.end)) width += displayWidth(char);
  if (width <= 0 || width > MAX_MASK_COLUMNS) return { kind: 'marker', text: REDACTED };
  return { kind: 'mask' };
}

function applyMatches(tokens: Token[], plain: string, matches: Candidate[]): string {
  const plans = matches.map((match) => planFor(match, plain));
  const out: string[] = [];
  let matchIndex = 0;
  let emitted = -1;
  for (const token of tokens) {
    if (token.kind === 'escape') {
      out.push(token.text);
      continue;
    }
    while (matchIndex < matches.length && matches[matchIndex]!.end <= token.plainStart) {
      matchIndex += 1;
    }
    const match = matches[matchIndex];
    if (match !== undefined && token.plainStart >= match.start) {
      const plan = plans[matchIndex]!;
      if (plan.kind === 'mask') {
        out.push('*'.repeat(token.width));
      } else if (emitted !== matchIndex) {
        out.push(plan.text);
        emitted = matchIndex;
      }
    } else {
      out.push(token.text);
    }
  }
  return out.join('');
}

function looksSensitiveKey(word: string): boolean {
  return isSensitiveKeyName(word.replace(/[=:]$/, ''));
}

function isBearerOrBasic(word: string): boolean {
  return /^(?:bearer|basic)$/i.test(word);
}

/** Raw index where the pending text can be emitted without splitting a possible secret. */
function safeCut(pending: string, secrets: readonly string[]): number {
  const { tokens, plain, incompleteIndex } = tokenize(pending);
  const limit = incompleteIndex ?? pending.length;
  let cut = limit;
  if (incompleteIndex !== null) cut = incompleteIndex;

  const unitRaw: number[] = new Array<number>(plain.length);
  let unit = 0;
  for (const token of tokens) {
    if (token.kind !== 'char') continue;
    for (let u = 0; u < token.text.length; u += 1) unitRaw[unit + u] = token.start;
    unit += token.text.length;
  }
  const isWhitespace = (u: number) => /\s/.test(plain[u] ?? '');
  const rawAt = (u: number) => (u >= 0 && u < plain.length ? (unitRaw[u] ?? limit) : limit);
  const wordBefore = (end: number): { start: number; end: number; text: string } | undefined => {
    let i = end - 1;
    while (i >= 0 && isWhitespace(i)) i -= 1;
    if (i < 0) return undefined;
    const wordEnd = i + 1;
    while (i >= 0 && !isWhitespace(i)) i -= 1;
    const start = i + 1;
    return { start, end: wordEnd, text: plain.slice(start, wordEnd) };
  };

  if (plain.length > 0) {
    let lastNonWhitespace = plain.length - 1;
    while (lastNonWhitespace >= 0 && isWhitespace(lastNonWhitespace)) lastNonWhitespace -= 1;
    if (lastNonWhitespace >= 0) {
      const endsWithWhitespace = lastNonWhitespace < plain.length - 1;
      if (!endsWithWhitespace) {
        let start = lastNonWhitespace;
        while (start > 0 && !isWhitespace(start - 1)) start -= 1;
        let holdUnit = start;
        const previous = wordBefore(start);
        if (previous !== undefined) {
          if (isBearerOrBasic(previous.text) || looksSensitiveKey(previous.text)) {
            holdUnit = previous.start;
          } else if (previous.text === '=' || previous.text === ':') {
            const key = wordBefore(previous.start);
            if (key !== undefined && looksSensitiveKey(key.text)) holdUnit = key.start;
          }
        }
        cut = Math.min(cut, rawAt(holdUnit));
      } else {
        const previous = wordBefore(plain.length);
        if (previous !== undefined) {
          if (isBearerOrBasic(previous.text) || looksSensitiveKey(previous.text)) {
            cut = Math.min(cut, rawAt(previous.start));
          } else if (previous.text === '=' || previous.text === ':') {
            const key = wordBefore(previous.start);
            if (key !== undefined && looksSensitiveKey(key.text)) {
              cut = Math.min(cut, rawAt(key.start));
            }
          }
        }
      }
    }
    for (const form of secrets) {
      const max = Math.min(form.length - 1, plain.length);
      for (let k = max; k > 0; k -= 1) {
        if (plain.endsWith(form.slice(0, k))) {
          cut = Math.min(cut, rawAt(plain.length - k));
          break;
        }
      }
    }
  }
  return Math.max(0, cut);
}

/**
 * Streaming terminal redactor. It holds a bounded carry buffer so a secret
 * split across chunks or ANSI color runs is still caught, copies escape
 * sequences unchanged without matching them as text, masks inline matches to
 * the same display width (up to 64 columns, then `[redacted]`), replaces PEM
 * blocks and path roots with fixed markers, and reports counts by category and
 * step id without values.
 */
export class TerminalRedactor {
  private readonly secrets: readonly string[];
  private readonly paths: readonly PathRule[];
  private readonly decoder = new TextDecoder('utf-8');
  private readonly counts: Record<TerminalRedactionCategory, number>;
  private readonly stepIds = new Set<string>();
  private readonly stepOrder: string[] = [];
  private pending = '';
  private pemOpen = false;
  private secretTailRemaining = 0;
  private lastStepId: string | undefined;

  constructor(options: TerminalRedactorOptions = {}) {
    this.secrets = secretForms(options.secrets ?? []);
    this.paths = pathRules(options);
    this.counts = Object.fromEntries(
      TERMINAL_REDACTION_CATEGORIES.map((category) => [category, 0]),
    ) as Record<TerminalRedactionCategory, number>;
  }

  /** Redact one complete input string, such as a command line or typed text. */
  redactText(text: string, stepId?: string): string {
    const activeStep = stepId ?? this.lastStepId;
    if (stepId !== undefined) this.lastStepId = stepId;
    return this.redactWithEngine(text, activeStep);
  }

  /** Process one output chunk (text or raw bytes) and return the safe prefix. */
  push(chunk: string | Uint8Array, stepId?: string): string {
    if (stepId !== undefined) this.lastStepId = stepId;
    const text = typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true });
    this.pending += text;
    return this.process(false, stepId ?? this.lastStepId);
  }

  /** Flush the carry buffer at end of stream. */
  flush(): string {
    const rest = this.decoder.decode();
    if (rest.length > 0) this.pending += rest;
    return this.process(true, this.lastStepId);
  }

  report(): TerminalRedactionReport {
    const counts = { ...this.counts };
    const totalRedactions = TERMINAL_REDACTION_CATEGORIES.reduce(
      (sum, category) => sum + counts[category],
      0,
    );
    return { counts, redactedStepIds: [...this.stepOrder], totalRedactions };
  }

  private record(category: TerminalRedactionCategory, stepId: string | undefined): void {
    this.counts[category] += 1;
    if (stepId !== undefined && !this.stepIds.has(stepId)) {
      this.stepIds.add(stepId);
      this.stepOrder.push(stepId);
    }
  }

  private marker(category: TerminalRedactionCategory, stepId: string | undefined): string {
    this.record(category, stepId);
    return REDACTED;
  }

  private redactWithEngine(text: string, stepId: string | undefined): string {
    const { tokens, plain, osc52Dropped } = tokenize(text);
    for (let i = 0; i < osc52Dropped; i += 1) this.record('osc52', stepId);
    const candidates = collectCandidates(plain, this.secrets, this.paths);
    const matches = selectCandidates(candidates);
    for (const match of matches) this.record(match.category, stepId);
    return applyMatches(tokens, plain, matches);
  }

  /** Mask the rest of a declared secret whose head crossed the carry cap. */
  private consumeSecretTail(): { out: string; rest: string; remaining: number } {
    const { tokens, incompleteIndex } = tokenize(this.pending);
    let out = '';
    let remaining = this.secretTailRemaining;
    for (const token of tokens) {
      if (remaining <= 0) break;
      if (token.kind === 'escape') {
        out += token.text;
        continue;
      }
      out += '*'.repeat(token.width);
      remaining -= token.text.length;
      if (remaining <= 0) {
        return {
          out,
          rest: this.pending.slice(token.start + token.text.length),
          remaining: 0,
        };
      }
    }
    if (remaining <= 0) return { out, rest: '', remaining: 0 };
    if (incompleteIndex !== null) {
      return { out, rest: this.pending.slice(incompleteIndex), remaining };
    }
    return { out, rest: '', remaining };
  }

  private process(final: boolean, stepId: string | undefined): string {
    let out = '';
    while (true) {
      if (this.secretTailRemaining > 0) {
        if (this.pending.length === 0) {
          if (final) this.secretTailRemaining = 0;
          break;
        }
        const consumed = this.consumeSecretTail();
        out += consumed.out;
        this.pending = consumed.rest;
        if (consumed.remaining > 0) {
          this.secretTailRemaining = final ? 0 : consumed.remaining;
          break;
        }
        this.secretTailRemaining = 0;
        if (this.pending.length === 0) break;
        continue;
      }
      if (this.pemOpen) {
        const end = PEM_END.exec(this.pending);
        if (end === null) {
          if (final) {
            out += this.marker('pem', stepId);
            this.pending = '';
            this.pemOpen = false;
            break;
          }
          if (this.pending.length > MAX_CARRY) this.pending = '';
          break;
        }
        this.pending = this.pending.slice(end.index + end[0].length);
        out += this.marker('pem', stepId);
        this.pemOpen = false;
        continue;
      }

      const begin = PEM_BEGIN.exec(this.pending);
      if (begin !== null) {
        const before = this.pending.slice(0, begin.index);
        this.pending = this.pending.slice(begin.index);
        if (before.length > 0) out += this.redactWithEngine(before, stepId);
        const end = PEM_END.exec(this.pending);
        if (end !== null) {
          out += this.marker('pem', stepId);
          this.pending = this.pending.slice(end.index + end[0].length);
          continue;
        }
        if (final) {
          out += this.marker('pem', stepId);
          this.pending = '';
          continue;
        }
        this.pemOpen = true;
        if (this.pending.length > MAX_CARRY) this.pending = '';
        break;
      }

      if (this.pending.length === 0) break;
      if (final) {
        out += this.redactWithEngine(this.pending, stepId);
        this.pending = '';
        break;
      }
      const cut = safeCut(this.pending, this.secrets);
      if (cut > 0) {
        out += this.redactWithEngine(this.pending.slice(0, cut), stepId);
        this.pending = this.pending.slice(cut);
      }
      if (this.pending.length > MAX_CARRY) {
        const visible = tokenize(this.pending).plain;
        const prefixForm = this.secrets.find(
          (form) => visible.length > 0 && visible.length < form.length && form.startsWith(visible),
        );
        out += this.marker('oversized', stepId);
        if (prefixForm !== undefined) {
          this.record('declared-secret', stepId);
          this.secretTailRemaining = prefixForm.length - visible.length;
        }
        this.pending = '';
      }
      break;
    }
    return out;
  }
}
