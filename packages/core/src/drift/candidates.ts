/**
 * Deterministic repair candidate discovery for demo drift.
 *
 * A changed application rarely removes one control in isolation: names change,
 * controls move between landmarks, menus regroup, and duplicates appear. This
 * module turns a bounded page snapshot into ranked replacement candidates with
 * explicit reasons, classifies the result as high-confidence, ambiguous or
 * unsupported, and never executes an ambiguous choice silently. Proposals and
 * project writes stay explicit in `repair.ts`; revalidation checks a chosen
 * target against the observed page before a reviewer applies it.
 */

import { ARIA_ROLES, projectSchema, targetSchema } from '@journey/protocol';
import type { ElementTarget, JourneyProject, JourneyStep } from '@journey/protocol';
import { chromium } from 'playwright';
import type { Page } from 'playwright';
import { Actor } from '../actor/index.js';
import { requestGuardFor, newJourneyContext } from '../browser.js';
import { normalizeName } from '../identity.js';
import { redactDiagnosticText } from '../replay/failure.js';
import { createSafetyPolicy } from '../safety/index.js';
import { buildRepairProposal } from './repair.js';
import {
  DRIFT_REPAIR_CANDIDATES_KIND,
  DRIFT_REPAIR_SNAPSHOT_KIND,
  DRIFT_SCHEMA_VERSION,
  DriftError,
  type DriftRepairAttributes,
  type DriftRepairCandidate,
  type DriftRepairCandidateProvenance,
  type DriftRepairCandidateReason,
  type DriftRepairCandidates,
  type DriftRepairClassification,
  type DriftRepairElement,
  type DriftRepairExcludedElement,
  type DriftRepairLandmark,
  type DriftRepairProposal,
  type DriftRepairReference,
  type DriftRepairRevalidation,
  type DriftRepairSnapshot,
  type DriftStepOutcome,
  type RepairCandidateDiscoveryOptions,
  type RepairCandidateSelectionOptions,
} from './types.js';

const SNAPSHOT_MAX_ELEMENTS = 200;
const COLLECT_MAX_ELEMENTS = 160;
const MAX_NAME = 300;
const MAX_TEXT = 300;
const MAX_CONTEXT = 300;
const MAX_ID = 120;
const HIGH_SCORE = 50;
const PLAUSIBLE_SCORE = 30;
const HIGH_MARGIN = 10;
const DEFAULT_MAX_CANDIDATES = 8;
const MAX_LISTED_CANDIDATES = 20;
const SUPPORTED_ACTIONS = new Set(['click', 'hover', 'focus', 'type', 'select', 'assert']);
const ARIA_ROLE_SET = new Set<string>(ARIA_ROLES as readonly string[]);

const ACTIVATE_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'treeitem',
  'switch',
  'checkbox',
  'radio',
  'combobox',
]);
const TEXT_ROLES = new Set(['textbox', 'searchbox', 'spinbutton']);
const FOCUS_ROLES = new Set([...ACTIVATE_ROLES, ...TEXT_ROLES, 'slider']);
const SELECT_ROLES = new Set(['combobox', 'listbox', 'option']);

/** Related wording used only for deterministic, explainable name similarity. */
const WORD_FAMILIES: readonly (readonly string[])[] = [
  ['show', 'view', 'display', 'reveal', 'preview'],
  ['remove', 'delete', 'erase', 'clear', 'discard'],
  ['create', 'add', 'new'],
  ['edit', 'modify', 'change', 'update'],
  ['save', 'store', 'persist'],
  ['open', 'launch', 'expand'],
  ['close', 'dismiss', 'collapse'],
  ['cancel', 'dismiss'],
  ['submit', 'send', 'continue', 'next', 'proceed'],
  ['search', 'find', 'lookup'],
  ['settings', 'preferences', 'options', 'configuration', 'config'],
  ['export', 'download'],
  ['upload', 'import'],
  ['details', 'information', 'info'],
  ['help', 'support', 'docs', 'documentation'],
  ['report', 'reports', 'summary'],
  ['account', 'profile'],
  ['billing', 'payment', 'payments', 'invoices', 'invoice'],
  ['result', 'results', 'output', 'outputs'],
];

const WORD_CANONICAL = new Map<string, string>();
for (const family of WORD_FAMILIES) {
  const canonical = family[0]!;
  for (const word of family) WORD_CANONICAL.set(word, canonical);
}

function canonicalToken(token: string): string {
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) {
    const singular = token.slice(0, -1);
    return WORD_CANONICAL.get(singular) ?? WORD_CANONICAL.get(token) ?? singular;
  }
  return WORD_CANONICAL.get(token) ?? token;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeText(value: string, limit = 240): string {
  const redacted = redactDiagnosticText(value)
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const safe = redacted === '' ? '[redacted]' : redacted;
  return safe.length > limit ? `${safe.slice(0, limit - 1)}…` : safe;
}

function normalizeInputText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function sanitizedContext(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const normalized = normalizeInputText(value, MAX_CONTEXT * 2);
  if (normalized === '') return null;
  return safeText(normalized, MAX_CONTEXT);
}

function snapshotError(message: string): never {
  throw new DriftError('repair.invalid-snapshot', message);
}

function optionalSnapshotString(value: unknown, field: string, limit: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string')
    snapshotError(`Snapshot field "${field}" must be a string or null.`);
  const normalized = normalizeInputText(value, limit);
  return normalized === '' ? null : normalized;
}

function requiredSnapshotString(value: unknown, field: string, limit: number): string {
  if (typeof value !== 'string') snapshotError(`Snapshot field "${field}" must be a string.`);
  return normalizeInputText(value, limit);
}

function snapshotBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') snapshotError(`Snapshot field "${field}" must be a boolean.`);
  return value;
}

function snapshotNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    snapshotError(`Snapshot field "${field}" must be a finite number.`);
  }
  return value;
}

function parseSnapshotAttributes(value: unknown, field: string): DriftRepairAttributes {
  if (value === null || value === undefined) {
    return {
      id: null,
      testId: null,
      name: null,
      placeholder: null,
      hrefPath: null,
      autocomplete: null,
      controls: null,
    };
  }
  if (!isRecord(value)) snapshotError(`Snapshot field "${field}" must be an object.`);
  return {
    id: optionalSnapshotString(value['id'], `${field}.id`, MAX_ID),
    testId: optionalSnapshotString(value['testId'], `${field}.testId`, MAX_ID),
    name: optionalSnapshotString(value['name'], `${field}.name`, MAX_ID),
    placeholder: optionalSnapshotString(value['placeholder'], `${field}.placeholder`, 160),
    hrefPath: optionalSnapshotString(value['hrefPath'], `${field}.hrefPath`, 200),
    autocomplete: optionalSnapshotString(value['autocomplete'], `${field}.autocomplete`, 60),
    controls: optionalSnapshotString(value['controls'], `${field}.controls`, MAX_ID),
  };
}

function parseSnapshotLandmark(value: unknown, field: string): DriftRepairLandmark | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) snapshotError(`Snapshot field "${field}" must be an object or null.`);
  const role = requiredSnapshotString(value['role'], `${field}.role`, 60).toLowerCase();
  if (role === '') snapshotError(`Snapshot field "${field}.role" must not be empty.`);
  return { role, name: optionalSnapshotString(value['name'], `${field}.name`, 120) };
}

function parseSnapshotBounds(
  value: unknown,
  field: string,
): { x: number; y: number; width: number; height: number } | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) snapshotError(`Snapshot field "${field}" must be an object or null.`);
  const x = snapshotNumber(value['x'], `${field}.x`);
  const y = snapshotNumber(value['y'], `${field}.y`);
  const width = snapshotNumber(value['width'], `${field}.width`);
  const height = snapshotNumber(value['height'], `${field}.height`);
  if (Math.abs(x) > 1_000_000 || Math.abs(y) > 1_000_000) {
    snapshotError(`Snapshot field "${field}" coordinates are out of range.`);
  }
  if (width <= 0 || height <= 0 || width > 1_000_000 || height > 1_000_000) {
    snapshotError(`Snapshot field "${field}" must have a positive, bounded size.`);
  }
  return { x, y, width, height };
}

function sanitizeSnapshotUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') snapshotError('Snapshot field "url" must be a string or null.');
  const trimmed = value.trim();
  if (trimmed === '') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      snapshotError('Snapshot url must use http or https.');
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch (error) {
    if (error instanceof DriftError) throw error;
    snapshotError('Snapshot url is not a valid URL.');
  }
}

/**
 * Validate and normalize an untrusted repair snapshot. Strings are bounded,
 * control characters are stripped, context text is redacted, and candidate ids
 * are generated deterministically when a caller omits them.
 */
export function parseRepairSnapshot(value: unknown): DriftRepairSnapshot {
  if (!isRecord(value)) snapshotError('Repair snapshot must be a JSON object.');
  if (value['kind'] !== DRIFT_REPAIR_SNAPSHOT_KIND) {
    snapshotError(`Repair snapshot kind must be "${DRIFT_REPAIR_SNAPSHOT_KIND}".`);
  }
  if (value['schemaVersion'] !== DRIFT_SCHEMA_VERSION) {
    snapshotError(`Unsupported repair snapshot schemaVersion ${String(value['schemaVersion'])}.`);
  }
  const rawElements = value['elements'];
  if (!Array.isArray(rawElements)) snapshotError('Repair snapshot needs an elements array.');
  if (rawElements.length > SNAPSHOT_MAX_ELEMENTS) {
    snapshotError(`Repair snapshot has more than ${SNAPSHOT_MAX_ELEMENTS} elements.`);
  }
  let viewport: { width: number; height: number } | null = null;
  if (value['viewport'] !== null && value['viewport'] !== undefined) {
    if (!isRecord(value['viewport'])) snapshotError('Snapshot field "viewport" must be an object.');
    const width = snapshotNumber(value['viewport']['width'], 'viewport.width');
    const height = snapshotNumber(value['viewport']['height'], 'viewport.height');
    if (width <= 0 || height <= 0 || width > 16_384 || height > 16_384) {
      snapshotError('Snapshot viewport must be positive and at most 16384 pixels per side.');
    }
    viewport = { width: Math.round(width), height: Math.round(height) };
  }
  const seenIds = new Set<string>();
  const elements: DriftRepairElement[] = rawElements.map((raw, index) => {
    if (!isRecord(raw)) snapshotError(`Snapshot element ${index + 1} must be an object.`);
    const field = `elements[${index}]`;
    const rawId = raw['candidateId'];
    let candidateId: string;
    if (rawId === undefined || rawId === null) {
      candidateId = `cand-${String(index + 1).padStart(3, '0')}`;
    } else if (
      typeof rawId === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(rawId.trim())
    ) {
      candidateId = rawId.trim();
    } else {
      snapshotError(`Snapshot field "${field}.candidateId" is invalid.`);
    }
    if (seenIds.has(candidateId)) {
      snapshotError(`Snapshot duplicates candidate id "${candidateId}".`);
    }
    seenIds.add(candidateId);
    const role = requiredSnapshotString(raw['role'], `${field}.role`, 60).toLowerCase();
    if (role === '') snapshotError(`Snapshot field "${field}.role" must not be empty.`);
    const name = requiredSnapshotString(raw['name'], `${field}.name`, MAX_NAME);
    const visibleText = normalizeInputText(raw['visibleText'], MAX_TEXT);
    const tag = (requiredSnapshotString(raw['tag'], `${field}.tag`, 30) || role).toLowerCase();
    const sectionPathRaw = raw['sectionPath'];
    let sectionPath: string[] = [];
    if (sectionPathRaw !== undefined && sectionPathRaw !== null) {
      if (!Array.isArray(sectionPathRaw) || sectionPathRaw.length > 8) {
        snapshotError(`Snapshot field "${field}.sectionPath" must be a short string array.`);
      }
      sectionPath = sectionPathRaw
        .map((entry) => normalizeInputText(entry, 100))
        .filter((entry) => entry !== '');
    }
    const domIndexRaw = raw['domIndex'];
    const domIndex =
      domIndexRaw === undefined
        ? index
        : Math.max(0, Math.round(snapshotNumber(domIndexRaw, `${field}.domIndex`)));
    return {
      candidateId,
      role,
      name,
      labelText: optionalSnapshotString(raw['labelText'], `${field}.labelText`, MAX_NAME),
      visibleText,
      tag,
      inputType:
        optionalSnapshotString(raw['inputType'], `${field}.inputType`, 30)?.toLowerCase() ?? null,
      attributes: parseSnapshotAttributes(raw['attributes'], `${field}.attributes`),
      landmark: parseSnapshotLandmark(raw['landmark'], `${field}.landmark`),
      heading: optionalSnapshotString(raw['heading'], `${field}.heading`, 120),
      sectionPath,
      structuralPath: normalizeInputText(raw['structuralPath'], 180),
      domIndex,
      bounds: parseSnapshotBounds(raw['bounds'], `${field}.bounds`),
      visible: snapshotBoolean(raw['visible'], `${field}.visible`, true),
      enabled: snapshotBoolean(raw['enabled'], `${field}.enabled`, true),
      occluded: snapshotBoolean(raw['occluded'], `${field}.occluded`, false),
      contextText: sanitizedContext(raw['contextText']),
    };
  });
  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_SNAPSHOT_KIND,
    url: sanitizeSnapshotUrl(value['url']),
    viewport,
    elements,
  };
}

function emptySnapshot(): DriftRepairSnapshot {
  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_SNAPSHOT_KIND,
    url: null,
    viewport: null,
    elements: [],
  };
}

function normalizedEquals(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizeName(a ?? '');
  return left !== '' && left === normalizeName(b ?? '');
}

function sameStableValue(a: string | null | undefined, b: string | null | undefined): boolean {
  return typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim() === b.trim();
}

interface CssTargetHints {
  id?: string;
  testId?: string;
  name?: string;
  placeholder?: string;
}

/** Parse only simple stable CSS selectors; complex selectors are never guessed. */
function parseSimpleCss(selector: string): CssTargetHints | null {
  const text = selector.trim();
  const id = /^#([A-Za-z_][A-Za-z0-9_-]*)$/.exec(text);
  if (id) return { id: id[1]! };
  const attr =
    /^\[(data-testid|data-test|name|placeholder)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]+))\]$/.exec(
      text,
    );
  if (!attr) return null;
  const value = (attr[2] ?? attr[3] ?? attr[4] ?? '').trim();
  if (value === '') return null;
  switch (attr[1]) {
    case 'data-testid':
    case 'data-test':
      return { testId: value };
    case 'name':
      return { name: value };
    case 'placeholder':
      return { placeholder: value };
    default:
      return null;
  }
}

/** Whether a snapshot element matches a protocol target (exact semantics). */
export function targetMatchesSnapshotElement(
  target: ElementTarget,
  element: DriftRepairElement,
): boolean {
  switch (target.strategy) {
    case 'role':
      return (
        element.role === target.role.toLowerCase() && normalizedEquals(element.name, target.name)
      );
    case 'label':
      return element.labelText !== null && normalizedEquals(element.labelText, target.name);
    case 'heading':
      return element.role === 'heading' && normalizedEquals(element.name, target.name);
    case 'testId':
      return sameStableValue(element.attributes.testId, target.value);
    case 'text':
      return (
        normalizedEquals(element.visibleText, target.text) ||
        (element.visibleText === '' && normalizedEquals(element.name, target.text))
      );
    case 'css': {
      const hints = parseSimpleCss(target.selector);
      if (!hints) return false;
      if (hints.id !== undefined) return sameStableValue(element.attributes.id, hints.id);
      if (hints.testId !== undefined)
        return sameStableValue(element.attributes.testId, hints.testId);
      if (hints.name !== undefined) return sameStableValue(element.attributes.name, hints.name);
      if (hints.placeholder !== undefined) {
        return sameStableValue(element.attributes.placeholder, hints.placeholder);
      }
      return false;
    }
  }
}

function targetMatchesLoose(target: ElementTarget, element: DriftRepairElement): boolean {
  const includes = (haystack: string | null | undefined, needle: string): boolean => {
    const wanted = normalizeName(needle);
    return wanted !== '' && normalizeName(haystack ?? '').includes(wanted);
  };
  switch (target.strategy) {
    case 'role':
      return element.role === target.role.toLowerCase() && includes(element.name, target.name);
    case 'label':
      return element.labelText !== null && includes(element.labelText, target.name);
    case 'heading':
      return element.role === 'heading' && includes(element.name, target.name);
    case 'text':
      return includes(element.visibleText, target.text) || includes(element.name, target.text);
    case 'testId':
    case 'css':
      return targetMatchesSnapshotElement(target, element);
  }
}

function originalTargetStatus(
  target: ElementTarget,
  snapshot: DriftRepairSnapshot,
): DriftRepairCandidates['originalTargetStatus'] {
  const matches = snapshot.elements.filter((element) =>
    targetMatchesSnapshotElement(target, element),
  );
  const visible = matches.filter((element) => element.visible);
  if (visible.length > 1) return 'ambiguous';
  if (visible.length === 1) return 'present';
  return matches.length > 0 ? 'hidden' : 'missing';
}

function targetableRole(role: string, name: string): boolean {
  return (
    name.trim() !== '' &&
    ARIA_ROLE_SET.has(role) &&
    role !== 'generic' &&
    role !== 'none' &&
    role !== 'presentation'
  );
}

function countTargetMatches(
  target: ElementTarget,
  elements: readonly DriftRepairElement[],
): number {
  if (target.strategy === 'role' || target.strategy === 'heading') {
    return elements.filter(
      (element) => element.visible && targetMatchesSnapshotElement(target, element),
    ).length;
  }
  return elements.filter((element) => targetMatchesSnapshotElement(target, element)).length;
}

function validUniqueTarget(
  target: ElementTarget,
  elements: readonly DriftRepairElement[],
): ElementTarget | null {
  const parsed = targetSchema.safeParse(target);
  if (!parsed.success) return null;
  return countTargetMatches(parsed.data, elements) === 1 ? parsed.data : null;
}

function deriveCandidateTarget(
  originalTarget: ElementTarget,
  element: DriftRepairElement,
  elements: readonly DriftRepairElement[],
): ElementTarget | null {
  const candidates: ElementTarget[] = [];
  if (element.attributes.testId !== null) {
    candidates.push({ strategy: 'testId', value: element.attributes.testId });
  }
  if (targetableRole(element.role, element.name)) {
    candidates.push({
      strategy: 'role',
      role: element.role as (typeof ARIA_ROLES)[number],
      name: element.name,
    });
  }
  if (element.role === 'heading' && element.name !== '') {
    candidates.push({ strategy: 'heading', name: element.name });
  }
  if (element.labelText !== null) {
    candidates.push({ strategy: 'label', name: element.labelText });
  }
  if (element.visibleText !== '' && element.visibleText.length <= MAX_TEXT) {
    candidates.push({ strategy: 'text', text: element.visibleText });
  }
  if (element.attributes.id !== null && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(element.attributes.id)) {
    candidates.push({ strategy: 'css', selector: `#${element.attributes.id}` });
  }
  // Prefer a strategy that keeps the original locator semantics when it is
  // unique and valid; otherwise take the first unique accessible target.
  const preferred = candidates.filter(
    (candidate) => candidate.strategy === originalTarget.strategy,
  );
  for (const candidate of [...preferred, ...candidates]) {
    const valid = validUniqueTarget(candidate, elements);
    if (valid !== null) {
      if (JSON.stringify(valid) !== JSON.stringify(originalTarget)) return valid;
    }
  }
  return null;
}

/** Role families used only to explain a compatible role change. */
function roleFamily(role: string): string {
  if (ACTIVATE_ROLES.has(role)) return 'activate';
  if (TEXT_ROLES.has(role)) return 'text';
  if (SELECT_ROLES.has(role)) return 'select';
  if (role === 'heading' || role === 'paragraph' || role === 'generic') return 'content';
  return 'other';
}

function actionSupportsElement(action: string, element: DriftRepairElement): boolean {
  switch (action) {
    case 'click':
      return ACTIVATE_ROLES.has(element.role);
    case 'hover':
    case 'focus':
      return FOCUS_ROLES.has(element.role);
    case 'type':
      return (
        TEXT_ROLES.has(element.role) ||
        element.tag === 'textarea' ||
        (element.tag === 'input' &&
          !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'hidden', 'image'].includes(
            element.inputType ?? 'text',
          ))
      );
    case 'select':
      return SELECT_ROLES.has(element.role) || element.tag === 'select';
    case 'assert':
      return true;
    default:
      return false;
  }
}

function tokenSet(name: string): { raw: Set<string>; canonical: Set<string> } {
  const raw = new Set(
    normalizeName(name)
      .split(' ')
      .filter((token) => token !== ''),
  );
  const canonical = new Set([...raw].map(canonicalToken));
  return { raw, canonical };
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface NameSimilarity {
  score: number;
  code: 'name.exact' | 'name.related-wording' | 'name.similar' | null;
  label: string;
}

function nameSimilarity(originalName: string | null, candidateName: string): NameSimilarity {
  if (
    originalName === null ||
    normalizeName(originalName) === '' ||
    normalizeName(candidateName) === ''
  ) {
    return { score: 0, code: null, label: '' };
  }
  if (normalizedEquals(originalName, candidateName)) {
    return {
      score: 28,
      code: 'name.exact',
      label: `Accessible name matches exactly: "${candidateName}".`,
    };
  }
  const original = tokenSet(originalName);
  const candidate = tokenSet(candidateName);
  const raw = similarity(original.raw, candidate.raw);
  const canonical = similarity(original.canonical, candidate.canonical);
  const best = Math.max(raw, canonical);
  if (best < 0.2) return { score: 0, code: null, label: '' };
  const score = Math.max(1, Math.round(28 * best));
  if (canonical > raw + 0.05) {
    return {
      score,
      code: 'name.related-wording',
      label: `Accessible name "${candidateName}" uses related wording for "${originalName}" (${Math.round(canonical * 100)}% canonical token overlap).`,
    };
  }
  return {
    score,
    code: 'name.similar',
    label: `Accessible name "${candidateName}" shares ${Math.round(best * 100)}% token overlap with "${originalName}".`,
  };
}

function originalRoleFor(
  originalTarget: ElementTarget,
  originalElement: DriftRepairReference | null,
): string | null {
  if (originalTarget.strategy === 'role') return originalTarget.role.toLowerCase();
  if (originalTarget.strategy === 'heading') return 'heading';
  return originalElement?.role?.toLowerCase() ?? null;
}

function originalNameFor(
  originalTarget: ElementTarget,
  originalElement: DriftRepairReference | null,
): string | null {
  switch (originalTarget.strategy) {
    case 'role':
    case 'label':
    case 'heading':
      return originalTarget.name;
    case 'text':
      return originalTarget.text;
    case 'testId':
    case 'css':
      return (
        originalElement?.name ?? originalElement?.labelText ?? originalElement?.visibleText ?? null
      );
  }
}

function originalAttributesFor(
  originalTarget: ElementTarget,
  originalElement: DriftRepairReference | null,
): Partial<DriftRepairAttributes> {
  const attributes: Partial<DriftRepairAttributes> = { ...(originalElement?.attributes ?? {}) };
  if (originalTarget.strategy === 'testId') attributes.testId ??= originalTarget.value;
  if (originalTarget.strategy === 'css') {
    const hints = parseSimpleCss(originalTarget.selector);
    if (hints?.id !== undefined) attributes.id ??= hints.id;
    if (hints?.testId !== undefined) attributes.testId ??= hints.testId;
    if (hints?.name !== undefined) attributes.name ??= hints.name;
    if (hints?.placeholder !== undefined) attributes.placeholder ??= hints.placeholder;
  }
  return attributes;
}

function expectedOutcomePhrases(
  project: JourneyProject,
  step: JourneyStep,
  observedFailure: DriftStepOutcome | null,
): string[] {
  const index = project.steps.findIndex((entry) => entry.id === step.id);
  const phrases: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const normalized = normalizeInputText(value, 120);
    if (normalized.length >= 3) phrases.push(normalized);
  };
  if (step.action === 'assert') add(step.text);
  for (const next of project.steps.slice(index + 1, index + 4)) {
    if (next.action === 'assert') add(next.text);
  }
  add(observedFailure?.expected);
  add(observedFailure?.actual);
  return [...new Set(phrases)].slice(0, 5);
}

function previousInteractionPhrases(project: JourneyProject, step: JourneyStep): string[] {
  const index = project.steps.findIndex((entry) => entry.id === step.id);
  const phrases: string[] = [];
  for (const previous of project.steps.slice(Math.max(0, index - 2), index)) {
    if ('target' in previous && previous.target !== undefined) {
      const target = previous.target;
      if (
        target.strategy === 'role' ||
        target.strategy === 'label' ||
        target.strategy === 'heading'
      ) {
        const normalized = normalizeInputText(target.name, 80);
        if (normalized.length >= 3) phrases.push(normalized);
      } else if (target.strategy === 'text') {
        const normalized = normalizeInputText(target.text, 80);
        if (normalized.length >= 3) phrases.push(normalized);
      } else if (target.strategy === 'testId') {
        const normalized = normalizeInputText(target.value, 80);
        if (normalized.length >= 3) phrases.push(normalized);
      }
    }
  }
  return [...new Set(phrases)].slice(0, 2);
}

interface CandidateScore {
  score: number;
  reasons: DriftRepairCandidateReason[];
}

function scoreCandidate(input: {
  element: DriftRepairElement;
  originalTarget: ElementTarget;
  originalElement: DriftRepairReference | null;
  snapshot: DriftRepairSnapshot;
  expectedPhrases: readonly string[];
  previousPhrases: readonly string[];
}): CandidateScore {
  const { element, originalTarget, originalElement, snapshot, expectedPhrases, previousPhrases } =
    input;
  const reasons: DriftRepairCandidateReason[] = [];
  const add = (code: string, message: string, weight: number): void => {
    if (weight <= 0) return;
    reasons.push({ code, message: safeText(message, 220), weight });
  };

  const originalRole = originalRoleFor(originalTarget, originalElement);
  if (originalRole !== null) {
    if (originalRole === element.role) {
      add('role.exact', `Same role "${element.role}".`, 22);
    } else if (
      roleFamily(originalRole) !== 'other' &&
      roleFamily(originalRole) === roleFamily(element.role)
    ) {
      add(
        'role.related',
        `Role changed from "${originalRole}" to "${element.role}" but both support the ${roleFamily(element.role)} interaction family.`,
        8,
      );
    }
  }

  const originalName = originalNameFor(originalTarget, originalElement);
  const similarityResult = nameSimilarity(originalName, element.name);
  if (similarityResult.code !== null) {
    add(similarityResult.code, similarityResult.label, similarityResult.score);
  }

  const originalAttributes = originalAttributesFor(originalTarget, originalElement);
  const attributeWeights: Array<{
    key: keyof DriftRepairAttributes;
    weight: number;
    label: string;
  }> = [
    { key: 'testId', weight: 34, label: 'test id' },
    { key: 'id', weight: 30, label: 'id' },
    { key: 'name', weight: 16, label: 'name attribute' },
    { key: 'placeholder', weight: 14, label: 'placeholder' },
    { key: 'hrefPath', weight: 12, label: 'link path' },
    { key: 'autocomplete', weight: 6, label: 'autocomplete hint' },
    { key: 'controls', weight: 8, label: 'aria-controls reference' },
  ];
  for (const entry of attributeWeights) {
    const before = originalAttributes[entry.key];
    const after = element.attributes[entry.key];
    if (sameStableValue(before, after)) {
      add(
        `attribute.${entry.key === 'testId' ? 'test-id' : entry.key === 'hrefPath' ? 'href-path' : entry.key === 'autocomplete' ? 'autocomplete' : entry.key}`,
        `Stable ${entry.label} matches: "${after}".`,
        entry.weight,
      );
    }
  }

  if (
    originalTarget.strategy === 'testId' &&
    sameStableValue(element.attributes.testId, originalTarget.value)
  ) {
    add(
      'anchor.target-test-id',
      `Original test id target "${originalTarget.value}" still matches this element.`,
      20,
    );
  }
  if (originalTarget.strategy === 'css') {
    const hints = parseSimpleCss(originalTarget.selector);
    if (hints?.id !== undefined && sameStableValue(element.attributes.id, hints.id)) {
      add(
        'anchor.target-id',
        `Original CSS id target "#${hints.id}" still matches this element.`,
        22,
      );
    }
    if (hints?.testId !== undefined && sameStableValue(element.attributes.testId, hints.testId)) {
      add(
        'anchor.target-test-id',
        `Original CSS test id target "${hints.testId}" still matches this element.`,
        20,
      );
    }
  }
  if (
    originalTarget.strategy === 'text' &&
    normalizedEquals(element.visibleText, originalTarget.text)
  ) {
    add(
      'anchor.target-text',
      `Original text target "${originalTarget.text}" still matches this element.`,
      12,
    );
  }

  if (originalElement !== null) {
    const originalLandmark = originalElement.landmark ?? null;
    const candidateLandmark = element.landmark;
    if (originalLandmark !== null && candidateLandmark !== null) {
      const originalLandmarkRole = originalLandmark.role.toLowerCase();
      const candidateLandmarkRole = candidateLandmark.role.toLowerCase();
      if (originalLandmarkRole === candidateLandmarkRole) {
        const originalLandmarkName = normalizeName(originalLandmark.name ?? '');
        const candidateLandmarkName = normalizeName(candidateLandmark.name ?? '');
        if (originalLandmarkName === candidateLandmarkName) {
          add(
            'context.landmark',
            `Same landmark region "${candidateLandmark.role}${candidateLandmark.name ? `: ${candidateLandmark.name}` : ''}".`,
            14,
          );
        } else {
          add(
            'context.landmark-role',
            `Same landmark role "${candidateLandmark.role}" even though its name changed.`,
            7,
          );
        }
      }
    }
    if (originalElement.heading && element.heading) {
      if (normalizedEquals(originalElement.heading, element.heading)) {
        add('context.heading', `Same nearest heading "${element.heading}".`, 12);
      } else {
        const headingSimilarity = similarity(
          tokenSet(originalElement.heading).canonical,
          tokenSet(element.heading).canonical,
        );
        if (headingSimilarity >= 0.5) {
          add(
            'context.heading-related',
            `Nearest heading "${element.heading}" is related to "${originalElement.heading}".`,
            Math.max(2, Math.round(6 * headingSimilarity)),
          );
        }
      }
    }
    const originalSections = (originalElement.sectionPath ?? []).map((entry) =>
      normalizeName(entry),
    );
    if (originalSections.length > 0 && element.sectionPath.length > 0) {
      const candidateSections = element.sectionPath.map((entry) => normalizeName(entry));
      const originalSet = new Set(originalSections.filter((entry) => entry !== ''));
      const candidateSet = new Set(candidateSections.filter((entry) => entry !== ''));
      const shared = [...originalSet].filter((entry) => candidateSet.has(entry)).length;
      const union = originalSet.size + candidateSet.size - shared;
      if (shared > 0 && union > 0) {
        add(
          'context.section-path',
          `Shares ${shared}/${union} landmark path segments with the original element.`,
          Math.max(2, Math.round(6 * (shared / union))),
        );
      }
    }
    if (originalElement.structuralPath && element.structuralPath) {
      const originalTags = originalElement.structuralPath.split('>').map((part) => part.trim());
      const candidateTags = element.structuralPath.split('>').map((part) => part.trim());
      const originalSet = new Set(originalTags);
      const candidateSet = new Set(candidateTags);
      const shared = [...originalSet].filter((entry) => candidateSet.has(entry)).length;
      const union = originalSet.size + candidateSet.size - shared;
      if (shared > 0 && union > 0) {
        const exact = originalTags.join('>') === candidateTags.join('>');
        add(
          exact ? 'context.structure' : 'context.structure-related',
          exact
            ? `Same structural path "${element.structuralPath}".`
            : `Shares ${shared}/${union} structural tags with the original element.`,
          exact ? 6 : Math.max(1, Math.round(4 * (shared / union))),
        );
      }
    }
    const beforeBounds = originalElement.bounds ?? null;
    if (beforeBounds !== null && element.bounds !== null) {
      const viewportWidth = snapshot.viewport?.width ?? 1920;
      const viewportHeight = snapshot.viewport?.height ?? 1080;
      const beforeX = beforeBounds.x + beforeBounds.width / 2;
      const beforeY = beforeBounds.y + beforeBounds.height / 2;
      const afterX = element.bounds.x + element.bounds.width / 2;
      const afterY = element.bounds.y + element.bounds.height / 2;
      const dx = Math.abs(beforeX - afterX) / Math.max(1, viewportWidth);
      const dy = Math.abs(beforeY - afterY) / Math.max(1, viewportHeight);
      const distance = Math.min(1, Math.hypot(dx, dy));
      const positionScore = Math.round(12 * (1 - distance));
      if (positionScore >= 2) {
        add(
          'position.near',
          `Element center is near the original position (${Math.round(dx * 100)}% horizontal, ${Math.round(dy * 100)}% vertical of the viewport).`,
          positionScore,
        );
      }
    }
  }

  for (const phrase of expectedPhrases) {
    if (normalizedEquals(element.visibleText, phrase) || normalizedEquals(element.name, phrase)) {
      add('outcome.expected-text', `Element text matches the expected outcome "${phrase}".`, 14);
      break;
    }
  }
  for (const phrase of expectedPhrases) {
    const wanted = normalizeName(phrase);
    if (wanted === '') continue;
    const haystacks = [
      element.contextText ?? '',
      element.heading ?? '',
      element.landmark?.name ?? '',
      ...element.sectionPath,
    ];
    if (haystacks.some((value) => normalizeName(value).includes(wanted))) {
      add(
        'outcome.expected-context',
        `Element context mentions the expected outcome "${phrase}".`,
        8,
      );
      break;
    }
  }
  for (const phrase of previousPhrases) {
    const wanted = normalizeName(phrase);
    if (wanted === '') continue;
    const haystacks = [
      element.contextText ?? '',
      element.heading ?? '',
      element.landmark?.name ?? '',
      ...element.sectionPath,
    ];
    if (haystacks.some((value) => normalizeName(value).includes(wanted))) {
      add(
        'context.previous-interaction',
        `Element context matches the previous interaction "${phrase}".`,
        6,
      );
      break;
    }
  }

  const score = Math.min(
    100,
    reasons.reduce((total, reason) => total + reason.weight, 0),
  );
  return { score, reasons };
}

const STRONG_ANCHOR_CODES = new Set([
  'name.exact',
  'name.related-wording',
  'name.similar',
  'attribute.test-id',
  'attribute.id',
  'anchor.target-test-id',
  'anchor.target-id',
  'anchor.target-text',
  'outcome.expected-text',
]);

function reasonsHaveStrongAnchor(reasons: readonly DriftRepairCandidateReason[]): boolean {
  return reasons.some((reason) => STRONG_ANCHOR_CODES.has(reason.code) && reason.weight >= 14);
}

function candidateConfidence(
  score: number,
  reasons: readonly DriftRepairCandidateReason[],
): DriftRepairCandidate['confidence'] {
  if (score >= HIGH_SCORE && reasonsHaveStrongAnchor(reasons)) return 'high';
  if (score >= PLAUSIBLE_SCORE) return 'medium';
  return 'low';
}

function toReference(element: DriftRepairElement): DriftRepairReference {
  return {
    role: element.role,
    name: element.name,
    labelText: element.labelText,
    visibleText: element.visibleText,
    tag: element.tag,
    inputType: element.inputType,
    attributes: element.attributes,
    landmark: element.landmark,
    heading: element.heading,
    sectionPath: element.sectionPath,
    structuralPath: element.structuralPath,
    bounds: element.bounds,
    domIndex: element.domIndex,
  };
}

/** Extract the original element context for a target from a snapshot, if present. */
export function originalElementForTarget(
  snapshotInput: unknown,
  targetInput: unknown,
): DriftRepairReference | null {
  const snapshot = parseRepairSnapshot(snapshotInput);
  const target = targetSchema.safeParse(targetInput);
  if (!target.success) {
    throw new DriftError('repair.invalid-target', 'Repair target is not a valid protocol target.');
  }
  const match =
    snapshot.elements.find(
      (element) => element.visible && targetMatchesSnapshotElement(target.data, element),
    ) ?? snapshot.elements.find((element) => targetMatchesSnapshotElement(target.data, element));
  return match === undefined ? null : toReference(match);
}

function baseDiscovery(
  project: JourneyProject,
  step: JourneyStep,
  stepIndex: number,
  originalTarget: ElementTarget | null,
  classification: DriftRepairClassification,
  reasons: DriftRepairCandidates['reasons'],
  blockers: string[],
  now: Date,
): DriftRepairCandidates {
  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_CANDIDATES_KIND,
    generatedAt: now.toISOString(),
    stepId: step.id,
    action: step.action,
    originalTarget,
    classification,
    recommendedCandidateId: null,
    candidates: [],
    excluded: [],
    blockers,
    reasons,
    originalTargetStatus: 'missing',
    summary: {
      elementsInspected: 0,
      eligible: 0,
      plausible: 0,
      high: 0,
      ambiguous: 0,
      topScore: null,
      runnerUpScore: null,
      margin: null,
    },
  };
  void project;
  void stepIndex;
}

/**
 * Discover and rank deterministic replacement candidates for one step from an
 * observed page snapshot. Pure: no browser or filesystem access.
 */
export function discoverRepairCandidates(
  projectInput: unknown,
  options: RepairCandidateDiscoveryOptions,
): DriftRepairCandidates {
  const project = projectSchema.parse(projectInput);
  const snapshot = parseRepairSnapshot(options.snapshot);
  const now = options.now ?? new Date();
  const stepId = options.stepId.trim();
  if (stepId === '') {
    throw new DriftError('repair.invalid-step', 'A non-empty step id is required.');
  }
  const stepIndex = project.steps.findIndex((step) => step.id === stepId);
  if (stepIndex < 0) {
    throw new DriftError('repair.step-not-found', `Project has no step "${stepId}".`);
  }
  const step = project.steps[stepIndex]!;
  const originalTarget = 'target' in step && step.target !== undefined ? step.target : null;
  const observedFailure = options.observedFailure ?? null;
  const maxCandidates = Math.max(
    1,
    Math.min(MAX_LISTED_CANDIDATES, Math.round(options.maxCandidates ?? DEFAULT_MAX_CANDIDATES)),
  );

  if (!SUPPORTED_ACTIONS.has(step.action) || originalTarget === null) {
    const discovery = baseDiscovery(
      project,
      step,
      stepIndex,
      originalTarget,
      'unsupported',
      [
        {
          code: 'repair.action-unsupported',
          message: `Candidate discovery supports target-bearing click, hover, focus, type, select and assert steps; step "${step.id}" is "${step.action}". Use an explicit replacement target or URL for this step.`,
        },
      ],
      ['repair.action-unsupported'],
      now,
    );
    discovery.originalTargetStatus = 'missing';
    discovery.summary.elementsInspected = snapshot.elements.length;
    return discovery;
  }

  const targetStatus = originalTargetStatus(originalTarget, snapshot);
  if (targetStatus === 'present' || targetStatus === 'hidden') {
    const code = targetStatus === 'present' ? 'repair.target-present' : 'repair.target-hidden';
    const discovery = baseDiscovery(
      project,
      step,
      stepIndex,
      originalTarget,
      'unsupported',
      [
        {
          code,
          message:
            targetStatus === 'present'
              ? `The original target for step "${step.id}" is still present and visible; no target replacement is needed.`
              : `The original target for step "${step.id}" exists only in a hidden state; repair will not guess around a hidden control.`,
        },
      ],
      [code],
      now,
    );
    discovery.originalTargetStatus = targetStatus;
    discovery.summary.elementsInspected = snapshot.elements.length;
    return discovery;
  }

  if (observedFailure?.status === 'failed' && observedFailure.code === 'wrong-outcome') {
    const discovery = baseDiscovery(
      project,
      step,
      stepIndex,
      originalTarget,
      'unsupported',
      [
        {
          code: 'repair.wrong-outcome-not-target-loss',
          message: `Step "${step.id}" failed with a wrong-outcome result rather than a missing target; repair will not replace its target to mask a behavior change. Review the application change or edit the step explicitly.`,
        },
      ],
      ['repair.wrong-outcome-not-target-loss'],
      now,
    );
    discovery.originalTargetStatus = targetStatus;
    discovery.summary.elementsInspected = snapshot.elements.length;
    return discovery;
  }

  const originalReference = options.originalElement ?? null;
  const expectedPhrases = expectedOutcomePhrases(project, step, observedFailure);
  const previousPhrases = previousInteractionPhrases(project, step);
  const excluded: DriftRepairExcludedElement[] = [];
  const scored: Array<{ element: DriftRepairElement; candidate: DriftRepairCandidate }> = [];

  for (const element of snapshot.elements) {
    if (!actionSupportsElement(step.action, element)) {
      excluded.push({
        candidateId: element.candidateId,
        role: element.role,
        name: element.name,
        reason: 'action.incompatible',
      });
      continue;
    }
    if (!element.visible) {
      excluded.push({
        candidateId: element.candidateId,
        role: element.role,
        name: element.name,
        reason: 'visibility.hidden',
      });
      continue;
    }
    if (step.action !== 'assert') {
      if (!element.enabled) {
        excluded.push({
          candidateId: element.candidateId,
          role: element.role,
          name: element.name,
          reason: 'control.disabled',
        });
        continue;
      }
      if (element.occluded) {
        excluded.push({
          candidateId: element.candidateId,
          role: element.role,
          name: element.name,
          reason: 'control.occluded',
        });
        continue;
      }
    }
    const scoredResult = scoreCandidate({
      element,
      originalTarget,
      originalElement: originalReference,
      snapshot,
      expectedPhrases,
      previousPhrases,
    });
    if (scoredResult.score <= 0) {
      excluded.push({
        candidateId: element.candidateId,
        role: element.role,
        name: element.name,
        reason: 'signals.none',
      });
      continue;
    }
    const target = deriveCandidateTarget(originalTarget, element, snapshot.elements);
    const reasons = [...scoredResult.reasons];
    if (target === null) {
      let roleMatches = 0;
      if (targetableRole(element.role, element.name)) {
        roleMatches = countTargetMatches(
          {
            strategy: 'role',
            role: element.role as (typeof ARIA_ROLES)[number],
            name: element.name,
          },
          snapshot.elements,
        );
      }
      reasons.push({
        code: 'target.not-unique',
        message:
          roleMatches > 1
            ? `No unique locator can be derived: ${element.role} "${element.name}" matches ${roleMatches} elements and no unique stable test id, id or text is available.`
            : 'No unique protocol-valid locator can be derived from this element; review it manually.',
        weight: 0,
      });
    }
    scored.push({
      element,
      candidate: {
        candidateId: element.candidateId,
        rank: 0,
        target,
        confidence: candidateConfidence(scoredResult.score, reasons),
        score: scoredResult.score,
        reasons,
        evidence: {
          role: element.role,
          name: element.name,
          tag: element.tag,
          visible: element.visible,
          enabled: element.enabled,
          occluded: element.occluded,
          attributes: element.attributes,
          landmark: element.landmark,
          heading: element.heading,
          sectionPath: element.sectionPath,
          bounds: element.bounds,
          contextText: element.contextText,
        },
      },
    });
  }

  scored.sort((left, right) => {
    if (right.candidate.score !== left.candidate.score) {
      return right.candidate.score - left.candidate.score;
    }
    if (left.element.domIndex !== right.element.domIndex) {
      return left.element.domIndex - right.element.domIndex;
    }
    return left.candidate.candidateId.localeCompare(right.candidate.candidateId);
  });
  const allCandidates = scored.map((entry, index) => {
    entry.candidate.rank = index + 1;
    return entry.candidate;
  });
  const candidates = allCandidates.slice(0, maxCandidates);
  const top = allCandidates[0];
  const second = allCandidates[1];
  const plausible = allCandidates.filter((candidate) => candidate.score >= PLAUSIBLE_SCORE);
  const topScore = top?.score ?? null;
  const runnerUpScore = second?.score ?? null;
  const margin =
    topScore === null ? null : runnerUpScore === null ? topScore : topScore - runnerUpScore;

  const reasons: DriftRepairCandidates['reasons'] = [];
  const blockers: string[] = [];
  let classification: DriftRepairClassification;
  let recommendedCandidateId: string | null = null;

  if (top === undefined) {
    classification = 'unsupported';
    reasons.push({
      code: 'repair.candidates.no-eligible-elements',
      message: `No eligible visible controls match step "${step.id}" in the observed page snapshot.`,
    });
  } else if (!reasonsHaveStrongAnchor(top.reasons)) {
    classification = 'unsupported';
    reasons.push({
      code: 'repair.candidates.no-identity-anchor',
      message: `Best candidate ${top.evidence.role} "${top.evidence.name}" shares page context but no accessible name, stable attribute or expected-outcome identity with the original target; refusing to guess a replacement.`,
    });
  } else if (
    top.score >= HIGH_SCORE &&
    top.target !== null &&
    (second === undefined ||
      !reasonsHaveStrongAnchor(second.reasons) ||
      (margin ?? 0) >= HIGH_MARGIN)
  ) {
    classification = 'high-confidence';
    recommendedCandidateId = top.candidateId;
    reasons.push({
      code: 'repair.candidates.high-confidence',
      message: `Selected ${top.evidence.role} "${top.evidence.name}" (candidate ${top.candidateId}, score ${top.score}) as the unique high-confidence match${second === undefined ? '.' : !reasonsHaveStrongAnchor(second.reasons) ? `, with no other candidate carrying an identity anchor.` : `, ${margin} points ahead of the runner-up.`}`,
    });
  } else if (top.score >= PLAUSIBLE_SCORE) {
    classification = 'ambiguous';
    if (top.target === null) {
      reasons.push({
        code: 'repair.candidates.target-not-unique',
        message: `The best candidate ${top.evidence.role} "${top.evidence.name}" scored ${top.score} but has no unique locator; select a stable control or provide an explicit target.`,
      });
    } else if (
      second !== undefined &&
      second.score >= PLAUSIBLE_SCORE &&
      reasonsHaveStrongAnchor(second.reasons) &&
      (margin ?? 0) < HIGH_MARGIN
    ) {
      reasons.push({
        code: 'repair.candidates.ambiguous-margin',
        message: `Candidates ${top.evidence.role} "${top.evidence.name}" (${top.score}) and ${second.evidence.role} "${second.evidence.name}" (${second.score}) are within ${margin ?? 0} points; review and select explicitly.`,
      });
    } else if (top.score < HIGH_SCORE) {
      reasons.push({
        code: 'repair.candidates.insufficient-evidence',
        message: `Best candidate ${top.evidence.role} "${top.evidence.name}" scored ${top.score}, below the ${HIGH_SCORE}-point automatic threshold; review and select explicitly.`,
      });
    } else {
      reasons.push({
        code: 'repair.candidates.ambiguous-margin',
        message: `Best candidate ${top.evidence.role} "${top.evidence.name}" scored ${top.score} with runner-up ${second?.score ?? 0}; the margin is below ${HIGH_MARGIN} points.`,
      });
    }
  } else {
    classification = 'unsupported';
    reasons.push({
      code: 'repair.candidates.no-plausible-match',
      message: `Best candidate ${top.evidence.role} "${top.evidence.name}" scored only ${top.score} (below ${PLAUSIBLE_SCORE}); use an explicit target or review the application change manually.`,
    });
  }

  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_CANDIDATES_KIND,
    generatedAt: now.toISOString(),
    stepId: step.id,
    action: step.action,
    originalTarget,
    classification,
    recommendedCandidateId,
    candidates,
    excluded,
    blockers,
    reasons,
    originalTargetStatus: targetStatus,
    summary: {
      elementsInspected: snapshot.elements.length,
      eligible: scored.length,
      plausible: plausible.length,
      high: allCandidates.filter((candidate) => candidate.confidence === 'high').length,
      ambiguous: allCandidates.filter((candidate) => candidate.confidence === 'medium').length,
      topScore,
      runnerUpScore,
      margin,
    },
  };
}

/**
 * Select one candidate explicitly. High-confidence recommendations may be
 * selected without extra confirmation; any ambiguous or lower-confidence
 * choice requires `confirmAmbiguous: true`. Unsupported/blocked results can
 * never be selected through candidate discovery.
 */
export function selectRepairCandidate(
  discoveryInput: DriftRepairCandidates,
  candidateId: string,
  options: RepairCandidateSelectionOptions = {},
): DriftRepairCandidate {
  if (
    !isRecord(discoveryInput) ||
    discoveryInput.kind !== DRIFT_REPAIR_CANDIDATES_KIND ||
    discoveryInput.schemaVersion !== DRIFT_SCHEMA_VERSION ||
    !Array.isArray(discoveryInput.candidates)
  ) {
    throw new DriftError(
      'repair.invalid-discovery',
      'Repair candidate discovery document is invalid.',
    );
  }
  const discovery = discoveryInput;
  if (discovery.blockers.length > 0 || discovery.classification === 'unsupported') {
    throw new DriftError(
      'repair.candidate-unsupported',
      `Candidate repair is blocked for step "${discovery.stepId}": ${discovery.reasons.map((reason) => reason.message).join(' ')}`,
    );
  }
  const trimmed = candidateId.trim();
  if (trimmed === '') {
    throw new DriftError('repair.invalid-candidate', 'A non-empty candidate id is required.');
  }
  const candidate = discovery.candidates.find((entry) => entry.candidateId === trimmed);
  if (candidate === undefined) {
    const available = discovery.candidates.map((entry) => entry.candidateId).join(', ') || 'none';
    throw new DriftError(
      'repair.candidate-not-found',
      `Candidate "${trimmed}" was not found. Available candidates: ${available}.`,
    );
  }
  if (candidate.target === null) {
    throw new DriftError(
      'repair.candidate-not-targetable',
      `Candidate "${candidate.candidateId}" has no unique protocol-valid target and cannot be applied.`,
    );
  }
  const isAutomatic =
    discovery.classification === 'high-confidence' &&
    discovery.recommendedCandidateId === candidate.candidateId;
  if (!isAutomatic && options.confirmAmbiguous !== true) {
    throw new DriftError(
      'repair.ambiguous-candidate',
      `Candidate "${candidate.candidateId}" is ${discovery.classification === 'ambiguous' ? 'ambiguous' : `not the high-confidence recommendation (${candidate.confidence} confidence)`}; pass confirmAmbiguous to select it explicitly.`,
    );
  }
  return candidate;
}

/**
 * Build a reviewable repair proposal from a discovered candidate. The caller
 * still decides whether and where to apply it.
 */
export function buildRepairProposalFromCandidate(
  projectInput: unknown,
  discovery: DriftRepairCandidates,
  candidateId: string,
  options: {
    confirmAmbiguous?: boolean | undefined;
    reason?: string | undefined;
    observedFailure?: DriftStepOutcome | null | undefined;
    now?: Date | undefined;
  } = {},
): DriftRepairProposal {
  const project = projectSchema.parse(projectInput);
  const step = project.steps.find((entry) => entry.id === discovery.stepId);
  if (step === undefined || !('target' in step) || step.target === undefined) {
    throw new DriftError(
      'repair.step-not-found',
      `Project has no target-bearing step "${discovery.stepId}".`,
    );
  }
  if (
    discovery.originalTarget !== null &&
    JSON.stringify(step.target) !== JSON.stringify(discovery.originalTarget)
  ) {
    throw new DriftError(
      'repair.stale-discovery',
      `Discovery for step "${discovery.stepId}" was generated for a different target; rerun candidate discovery.`,
    );
  }
  const candidate = selectRepairCandidate(discovery, candidateId, {
    ...(options.confirmAmbiguous === undefined
      ? {}
      : { confirmAmbiguous: options.confirmAmbiguous }),
  });
  if (candidate.target === null) {
    throw new DriftError(
      'repair.candidate-not-targetable',
      `Candidate "${candidate.candidateId}" has no unique target.`,
    );
  }
  const automatic =
    discovery.classification === 'high-confidence' &&
    discovery.recommendedCandidateId === candidate.candidateId;
  const provenance: DriftRepairCandidateProvenance = {
    candidateId: candidate.candidateId,
    classification: discovery.classification,
    selection: automatic ? 'high-confidence' : 'reviewer-explicit',
    score: candidate.score,
    reasonCodes: candidate.reasons.map((reason) => reason.code),
  };
  const summaryReasons = candidate.reasons
    .filter((reason) => reason.weight > 0)
    .slice(0, 3)
    .map((reason) => reason.message)
    .join(' ');
  const reason =
    options.reason ??
    `Replaced drift target with candidate ${candidate.candidateId} (${candidate.evidence.role} "${candidate.evidence.name}", ${candidate.confidence} confidence, score ${candidate.score}).${summaryReasons === '' ? '' : ` ${summaryReasons}`}`;
  return buildRepairProposal(projectInput, {
    stepId: discovery.stepId,
    target: candidate.target,
    reason: safeText(reason, 600),
    observedFailure: options.observedFailure ?? null,
    candidate: provenance,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

/**
 * Revalidate a chosen target against the observed page snapshot. A repair is
 * only safe when exactly one element matches and it is actionable for the
 * step's action.
 */
export function revalidateRepairTarget(
  targetInput: unknown,
  snapshotInput: unknown,
  options: { action?: string | null | undefined; candidateId?: string | null | undefined } = {},
): DriftRepairRevalidation {
  const snapshot = parseRepairSnapshot(snapshotInput);
  const parsedTarget = targetSchema.safeParse(targetInput);
  if (!parsedTarget.success) {
    throw new DriftError('repair.invalid-target', 'Repair target is not a valid protocol target.');
  }
  const target = parsedTarget.data;
  const action = options.action ?? null;
  let matches = snapshot.elements.filter((element) =>
    targetMatchesSnapshotElement(target, element),
  );
  if (target.strategy === 'role' || target.strategy === 'heading') {
    matches = matches.filter((element) => element.visible);
  }
  const reasons: DriftRepairRevalidation['reasons'] = [];
  if (matches.length === 0 && action !== null && action !== 'assert') {
    const loose = snapshot.elements.filter(
      (element) =>
        (target.strategy !== 'role' && target.strategy !== 'heading' ? true : element.visible) &&
        targetMatchesLoose(target, element),
    );
    if (loose.length > 0) {
      matches = loose;
      reasons.push({
        code: 'repair.revalidation.substring-fallback',
        message:
          'No exact match was found; revalidation matched the documented substring fallback.',
      });
    }
  }
  const publicMatches = matches.map((element) => ({
    candidateId: element.candidateId,
    visible: element.visible,
    enabled: element.enabled,
    occluded: element.occluded,
  }));
  if (matches.length === 0) {
    reasons.push({
      code: 'repair.revalidation.not-found',
      message: `Target ${JSON.stringify(target)} does not match any element in the observed page snapshot.`,
    });
    return { ok: false, target, action, matchCount: 0, matches: publicMatches, reasons };
  }
  if (matches.length > 1) {
    reasons.push({
      code: 'repair.revalidation.ambiguous',
      message: `Target ${JSON.stringify(target)} matches ${matches.length} elements (${matches.map((element) => element.candidateId).join(', ')}); choose a unique target.`,
    });
    return {
      ok: false,
      target,
      action,
      matchCount: matches.length,
      matches: publicMatches,
      reasons,
    };
  }
  const single = matches[0]!;
  let ok = true;
  const fail = (code: string, message: string): void => {
    ok = false;
    reasons.push({ code, message });
  };
  if (options.candidateId != null && single.candidateId !== options.candidateId) {
    fail(
      'repair.revalidation.candidate-mismatch',
      `Target resolved to candidate "${single.candidateId}" instead of the selected candidate "${options.candidateId}".`,
    );
  }
  if (!single.visible) {
    fail(
      'repair.revalidation.hidden',
      `Target resolved to candidate "${single.candidateId}" but it is hidden.`,
    );
  }
  const interactive = action !== null && action !== 'assert';
  if (interactive && !single.enabled) {
    fail(
      'repair.revalidation.disabled',
      `Target resolved to candidate "${single.candidateId}" but it is disabled.`,
    );
  }
  if (interactive && single.occluded) {
    fail(
      'repair.revalidation.occluded',
      `Target resolved to candidate "${single.candidateId}" but another element covers it.`,
    );
  }
  if (interactive && !actionSupportsElement(action, single)) {
    fail(
      'repair.revalidation.incompatible-action',
      `Target resolved to candidate "${single.candidateId}" with role "${single.role}", which does not support "${action}".`,
    );
  }
  if (ok) {
    reasons.push({
      code: 'repair.revalidation.unique',
      message: `Target matches exactly one visible${interactive ? ', enabled and uncovered' : ''} element (candidate "${single.candidateId}").`,
    });
  }
  return { ok, target, action, matchCount: 1, matches: publicMatches, reasons };
}

/** Build a sanitized snapshot from a live Playwright page. */
export async function collectRepairSnapshot(page: Page): Promise<DriftRepairSnapshot> {
  const raw = await page.evaluate((maxElements) => {
    const ACCEPTED_ROLES = new Set([
      'button',
      'link',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'tab',
      'option',
      'switch',
      'checkbox',
      'radio',
      'combobox',
      'textbox',
      'searchbox',
      'spinbutton',
      'slider',
      'listbox',
      'treeitem',
      'heading',
      'paragraph',
      'generic',
      'status',
      'alert',
    ]);
    const SELECTOR = [
      'a[href]',
      'button',
      'summary',
      'input:not([type="hidden"])',
      'select',
      'textarea',
      '[role]',
      '[contenteditable="true"]',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p[id]',
      'span[id]',
      '[data-testid]',
      '[data-test]',
      '[aria-live]',
    ].join(', ');
    const LANDMARK_SELECTOR = [
      'header',
      'nav',
      'main',
      'footer',
      'aside',
      'form',
      'dialog',
      '[role="banner"]',
      '[role="navigation"]',
      '[role="main"]',
      '[role="contentinfo"]',
      '[role="complementary"]',
      '[role="search"]',
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[role="region"]',
    ].join(', ');
    const clean = (value: string, limit: number): string => {
      let stripped = '';
      for (const char of value) {
        const code = char.charCodeAt(0);
        stripped += code <= 0x1f || code === 0x7f ? ' ' : char;
      }
      return stripped.replace(/\s+/g, ' ').trim().slice(0, limit);
    };
    const textOf = (node: Element | null | undefined): string =>
      node ? clean((node as HTMLElement).innerText ?? node.textContent ?? '', 300) : '';
    const roleOf = (el: Element): string => {
      const explicit = (el.getAttribute('role') ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '';
      if (explicit !== '') return explicit;
      const tag = el.tagName.toLowerCase();
      const inputType = (el.getAttribute('type') ?? '').toLowerCase();
      if (tag === 'header') return 'banner';
      if (tag === 'nav') return 'navigation';
      if (tag === 'main') return 'main';
      if (tag === 'footer') return 'contentinfo';
      if (tag === 'aside') return 'complementary';
      if (tag === 'form') return 'form';
      if (tag === 'dialog') return 'dialog';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'button' || tag === 'summary') return 'button';
      if (tag === 'select')
        return el.hasAttribute('multiple') || el.getAttribute('size') !== null
          ? 'listbox'
          : 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input') {
        if (inputType === 'checkbox') return 'checkbox';
        if (inputType === 'radio') return 'radio';
        if (inputType === 'range') return 'slider';
        if (inputType === 'number') return 'spinbutton';
        if (inputType === 'search') return 'searchbox';
        if (['button', 'submit', 'reset', 'image'].includes(inputType)) return 'button';
        return 'textbox';
      }
      if (/^h[1-6]$/.test(tag)) return 'heading';
      if ((el as HTMLElement).isContentEditable) return 'textbox';
      if (tag === 'p') return 'paragraph';
      if (tag === 'img') return 'img';
      return 'generic';
    };
    const labelledbyText = (el: Element): string => {
      const ids = (el.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).filter(Boolean);
      return clean(
        ids
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .filter((text) => text.trim() !== '')
          .join(' '),
        300,
      );
    };
    const labelTextFor = (el: Element): string => {
      const labelledby = labelledbyText(el);
      if (labelledby !== '') return labelledby;
      const ariaLabel = clean(el.getAttribute('aria-label') ?? '', 300);
      if (ariaLabel !== '') return ariaLabel;
      if ('labels' in el) {
        const labels = (el as HTMLInputElement).labels;
        if (labels && labels.length > 0) {
          return clean(
            Array.from(labels)
              .map((label) => label.textContent ?? '')
              .join(' '),
            300,
          );
        }
      }
      return '';
    };
    const accessibleName = (el: Element): string => {
      const labelledby = labelledbyText(el);
      if (labelledby !== '') return labelledby;
      const ariaLabel = clean(el.getAttribute('aria-label') ?? '', 300);
      if (ariaLabel !== '') return ariaLabel;
      const tag = el.tagName.toLowerCase();
      const inputType = (el.getAttribute('type') ?? '').toLowerCase();
      if (tag === 'input' && ['button', 'submit', 'reset'].includes(inputType)) {
        const value = clean(el.getAttribute('value') ?? '', 300);
        if (value !== '') return value;
      }
      if (tag === 'input' && inputType === 'image') {
        const alt = clean(el.getAttribute('alt') ?? '', 300);
        if (alt !== '') return alt;
      }
      if ('labels' in el) {
        const labels = (el as HTMLInputElement).labels;
        if (labels && labels.length > 0) {
          const text = clean(
            Array.from(labels)
              .map((label) => label.textContent ?? '')
              .join(' '),
            300,
          );
          if (text !== '') return text;
        }
      }
      const contentRole = [
        'button',
        'link',
        'heading',
        'tab',
        'menuitem',
        'menuitemcheckbox',
        'menuitemradio',
        'option',
        'treeitem',
        'switch',
        'checkbox',
        'radio',
        'status',
        'alert',
      ].includes(roleOf(el));
      if (contentRole) {
        const text = textOf(el);
        if (text !== '') return text;
      }
      if (tag === 'input' || tag === 'textarea') {
        const placeholder = clean(el.getAttribute('placeholder') ?? '', 300);
        if (placeholder !== '') return placeholder;
      }
      if ((el as HTMLElement).isContentEditable) {
        const text = textOf(el);
        if (text !== '') return text;
      }
      return clean(el.getAttribute('title') ?? '', 300);
    };
    const landmarkFor = (el: Element): HTMLElement | null => {
      let current = el.parentElement;
      while (current) {
        if (current.matches(LANDMARK_SELECTOR)) return current;
        current = current.parentElement;
      }
      return null;
    };
    const landmarkInfo = (el: HTMLElement): { role: string; name: string | null } => {
      const role = roleOf(el);
      const labelledby = labelledbyText(el);
      if (labelledby !== '') return { role, name: labelledby };
      const ariaLabel = clean(el.getAttribute('aria-label') ?? '', 120);
      if (ariaLabel !== '') return { role, name: ariaLabel };
      const heading = el.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]');
      const headingText = heading ? textOf(heading) : '';
      if (headingText !== '') return { role, name: headingText.slice(0, 120) };
      const legend = el.querySelector('legend');
      const legendText = legend ? textOf(legend) : '';
      if (legendText !== '') return { role, name: legendText.slice(0, 120) };
      return { role, name: null };
    };
    const landmarkDescriptor = (el: HTMLElement): string => {
      const info = landmarkInfo(el);
      return info.name ? `${info.role}: ${info.name}` : info.role;
    };
    const boundsOf = (
      el: Element,
    ): { x: number; y: number; width: number; height: number } | null => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      };
    };
    const visibilityOf = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        Number.parseFloat(style.opacity || '1') <= 0
      ) {
        return false;
      }
      let ancestor: Element | null = el;
      while (ancestor) {
        if (ancestor.hasAttribute('hidden')) return false;
        if (ancestor.getAttribute('aria-hidden') === 'true') return false;
        ancestor = ancestor.parentElement;
      }
      return true;
    };
    const occludedOf = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
      const top = document.elementFromPoint(cx, cy);
      if (!top) return false;
      return !el.contains(top) && !top.contains(el);
    };
    const roots = Array.from(document.querySelectorAll(SELECTOR)).slice(0, maxElements);
    const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]'));
    const elements: Array<Record<string, unknown>> = [];
    let domIndex = 0;
    for (const el of roots) {
      const role = roleOf(el);
      if (!ACCEPTED_ROLES.has(role)) continue;
      const labelText = labelTextFor(el);
      const name = accessibleName(el);
      const visibleText =
        el.tagName.toLowerCase() === 'input'
          ? clean(
              (el as HTMLInputElement).value &&
                ['button', 'submit', 'reset'].includes(
                  (el.getAttribute('type') ?? '').toLowerCase(),
                )
                ? (el as HTMLInputElement).value
                : '',
              300,
            )
          : textOf(el);
      const stableId = clean(el.getAttribute('id') ?? '', 120);
      let hrefPath: string | null = null;
      if (el.tagName.toLowerCase() === 'a' && el.hasAttribute('href')) {
        try {
          const url = new URL(el.getAttribute('href') ?? '', location.href);
          hrefPath = clean(url.pathname, 200);
        } catch {
          hrefPath = null;
        }
      }
      const landmarkEl = landmarkFor(el);
      const landmark = landmarkEl ? landmarkInfo(landmarkEl) : null;
      const sectionPath: string[] = [];
      let cursor: Element | null = landmarkEl;
      while (cursor && sectionPath.length < 4) {
        if (cursor.matches(LANDMARK_SELECTOR))
          sectionPath.unshift(landmarkDescriptor(cursor as HTMLElement));
        cursor = cursor.parentElement;
      }
      const sameLandmarkHeadings = landmarkEl
        ? headings.filter(
            (heading) =>
              landmarkEl.contains(heading) &&
              (heading.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          )
        : [];
      const fallbackHeadings = headings.filter(
        (heading) =>
          (heading.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
          heading !== el,
      );
      const nearestHeading =
        sameLandmarkHeadings[sameLandmarkHeadings.length - 1] ??
        fallbackHeadings[fallbackHeadings.length - 1];
      const headingText =
        role === 'heading' ? name || visibleText : nearestHeading ? textOf(nearestHeading) : '';
      const structuralParts: string[] = [];
      let ancestorEl: Element | null = el;
      while (ancestorEl && structuralParts.length < 5) {
        structuralParts.unshift(ancestorEl.tagName.toLowerCase());
        ancestorEl = ancestorEl.parentElement;
      }
      const visible = visibilityOf(el);
      const enabled =
        !(el as HTMLButtonElement).disabled &&
        !el.matches(':disabled') &&
        el.getAttribute('aria-disabled') !== 'true';
      const parentContext = el.parentElement ? textOf(el.parentElement) : '';
      const contextText = parentContext !== '' ? parentContext.slice(0, 300) : null;
      elements.push({
        candidateId: `cand-${String(domIndex + 1).padStart(3, '0')}`,
        role,
        name,
        labelText: labelText === '' ? null : labelText,
        visibleText,
        tag: el.tagName.toLowerCase(),
        inputType:
          typeof el.getAttribute === 'function'
            ? (el.getAttribute('type') ?? '').toLowerCase() || null
            : null,
        attributes: {
          id: stableId === '' ? null : stableId,
          testId:
            clean(el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? '', 120) ||
            null,
          name: clean(el.getAttribute('name') ?? '', 120) || null,
          placeholder: clean(el.getAttribute('placeholder') ?? '', 160) || null,
          hrefPath,
          autocomplete: clean(el.getAttribute('autocomplete') ?? '', 60) || null,
          controls: clean(el.getAttribute('aria-controls') ?? '', 120) || null,
        },
        landmark,
        heading: headingText === '' ? null : clean(headingText, 120),
        sectionPath,
        structuralPath: structuralParts.join(' > '),
        domIndex,
        bounds: boundsOf(el),
        visible,
        enabled,
        occluded: visible ? occludedOf(el) : false,
        contextText,
      });
      domIndex += 1;
      if (elements.length >= maxElements) break;
    }
    return {
      url: `${location.origin}${location.pathname}`,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      elements,
    };
  }, COLLECT_MAX_ELEMENTS);

  return parseRepairSnapshot({
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_SNAPSHOT_KIND,
    url: raw.url,
    viewport: raw.viewport,
    elements: raw.elements,
  });
}

export interface LiveRepairDiscoveryResult {
  discovery: DriftRepairCandidates;
  snapshot: DriftRepairSnapshot;
  originalElement: DriftRepairReference | null;
}

/**
 * Inspect the current application state with a real browser for one step.
 * Steps before the repaired step run through the normal validated Actor under
 * the safety policy; the failed step itself is not executed. No baseline
 * permission is inherited: consequential actions stay blocked unless the
 * caller explicitly opts in for this inspection.
 */
export async function discoverRepairCandidatesLive(
  projectInput: unknown,
  options: {
    stepId: string;
    observedFailure?: DriftStepOutcome | null | undefined;
    originalElement?: DriftRepairReference | null | undefined;
    allowConsequentialActions?: boolean | undefined;
    storageState?: string | undefined;
    timeoutMs?: number | undefined;
    maxDurationMs?: number | undefined;
    now?: Date | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<LiveRepairDiscoveryResult> {
  const project = projectSchema.parse(projectInput);
  const stepId = options.stepId.trim();
  if (stepId === '') {
    throw new DriftError('repair.invalid-step', 'A non-empty step id is required.');
  }
  const stepIndex = project.steps.findIndex((step) => step.id === stepId);
  if (stepIndex < 0) {
    throw new DriftError('repair.step-not-found', `Project has no step "${stepId}".`);
  }
  const step = project.steps[stepIndex]!;
  if (!SUPPORTED_ACTIONS.has(step.action) || !('target' in step) || step.target === undefined) {
    const snapshot = emptySnapshot();
    const discovery = discoverRepairCandidates(project, {
      stepId,
      snapshot,
      ...(options.observedFailure === undefined
        ? {}
        : { observedFailure: options.observedFailure }),
      ...(options.originalElement === undefined
        ? {}
        : { originalElement: options.originalElement }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    return { discovery, snapshot, originalElement: options.originalElement ?? null };
  }

  const policy = createSafetyPolicy(project.target.url, {
    allowConsequentialActions: options.allowConsequentialActions === true,
  });
  const browser = await chromium.launch({ headless: true });
  let snapshot: DriftRepairSnapshot;
  try {
    const context = await newJourneyContext(browser, {
      viewport: {
        width: project.presentation.captureViewport?.width ?? 1920,
        height: project.presentation.captureViewport?.height ?? 1080,
      },
      ...(options.storageState === undefined ? {} : { storageState: options.storageState }),
      guard: { approvedOrigins: policy.approvedOrigins },
    });
    const guard = requestGuardFor(context);
    try {
      const page = await context.newPage();
      const startedAt = performance.now();
      const actor = new Actor(page, {
        now: () => Math.round(performance.now() - startedAt),
        policy,
        postInteractionHoldMs: 0,
        pace: 'fast',
        maxDurationMs: options.maxDurationMs ?? 45_000,
        recoveryBudgetMs: 1_500,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      try {
        await actor.run(project.steps.slice(0, stepIndex));
        guard?.throwIfBlocked();
      } catch (error) {
        const guardError = guard?.error();
        const reason = guardError ?? error;
        throw new DriftError(
          'repair.discovery-replay-failed',
          `Could not reach step "${stepId}" for candidate discovery: ${safeText(reason instanceof Error ? reason.message : String(reason), 400)}`,
        );
      }
      snapshot = await collectRepairSnapshot(page);
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
  const discovery = discoverRepairCandidates(project, {
    stepId,
    snapshot,
    ...(options.observedFailure === undefined ? {} : { observedFailure: options.observedFailure }),
    ...(options.originalElement === undefined ? {} : { originalElement: options.originalElement }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { discovery, snapshot, originalElement: options.originalElement ?? null };
}
