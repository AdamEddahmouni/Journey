/**
 * Multi-locale recording and localized captions.
 *
 * One validated browser v1 project is recorded once per requested locale with
 * the Playwright context locale set, and each run receives localized SRT and
 * WebVTT caption sidecars from a bounded translation map. Projects are never
 * mutated in place: every locale gets a validated clone, and every locale
 * result is reported in input order so summaries are deterministic.
 */

import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import { writeCaptionSidecar } from '../captions/index.js';
import { redactDiagnosticText } from '../replay/failure.js';
import { recordProject, type RecordResult } from '../replay/index.js';

/** Longest accepted locale tag, matching the common BCP 47 display limit. */
export const MAX_LOCALE_LENGTH = 35;
/** Largest caption translation JSON document accepted from disk. */
export const MAX_CAPTION_TRANSLATION_BYTES = 64 * 1024;
/** Most caption translations accepted in one file. */
export const MAX_CAPTION_TRANSLATION_ENTRIES = 200;
/** Most locales accepted in one matrix run. */
export const MAX_LOCALES = 20;
/** Longest localized caption text, matching the protocol caption bound. */
export const MAX_LOCALIZED_CAPTION_LENGTH = 200;

const LOCALE_LANGUAGE = /^[A-Za-z]{2,3}$/;
const LOCALE_SCRIPT = /^[A-Za-z]{4}$/;
const LOCALE_REGION = /^(?:[A-Za-z]{2}|\d{3})$/;
const LOCALE_VARIANT = /^(?:[A-Za-z0-9]{5,8}|\d[A-Za-z0-9]{3})$/;
const CAPTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** A validated mapping from caption element id to localized text. */
export type CaptionTranslations = Readonly<Record<string, string>>;

function isControlCharacter(code: number): boolean {
  return (
    code <= 0x08 ||
    (code >= 0x0b && code <= 0x0c) ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f
  );
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (isControlCharacter(value.charCodeAt(index))) return true;
  }
  return false;
}

function inputLabel(value: string): string {
  let controlFree = '';
  for (const character of value) {
    controlFree += isControlCharacter(character.codePointAt(0) ?? 0) ? '?' : character;
  }
  return controlFree.length > 48 ? `${controlFree.slice(0, 48)}...` : controlFree;
}

/**
 * Validate and canonicalize one locale tag: `fr_fr` becomes `fr-FR`,
 * `zh-hans-cn` becomes `zh-Hans-CN`, and `es-419` stays `es-419`. Language is
 * lowercase, a script is title case, a region is uppercase and variants are
 * lowercase. Extensions and private-use tags are rejected because the context
 * locale option needs a plain language tag.
 */
export function normalizeLocale(input: string): string {
  if (typeof input !== 'string') {
    throw new Error('Locale must be a string.');
  }
  const raw = input.trim();
  if (raw.length === 0 || raw.length > MAX_LOCALE_LENGTH) {
    throw new Error(
      `Invalid locale "${inputLabel(raw)}": use a language tag of 1 to ${MAX_LOCALE_LENGTH} characters, such as "en" or "fr-FR".`,
    );
  }
  const segments = raw.replace(/_/g, '-').split('-');
  const language = segments[0];
  if (!language || !LOCALE_LANGUAGE.test(language)) {
    throw new Error(
      `Invalid locale "${inputLabel(raw)}": use a language tag such as "en", "fr-FR" or "zh-Hans-CN".`,
    );
  }
  const normalized = [language.toLowerCase()];
  let seenScript = false;
  let seenRegion = false;
  for (const segment of segments.slice(1)) {
    if (segment.length === 0) {
      throw new Error(`Invalid locale "${inputLabel(raw)}": empty subtag.`);
    }
    if (!seenScript && LOCALE_SCRIPT.test(segment)) {
      normalized.push(`${segment[0]!.toUpperCase()}${segment.slice(1).toLowerCase()}`);
      seenScript = true;
      continue;
    }
    if (!seenRegion && LOCALE_REGION.test(segment)) {
      normalized.push(segment.toUpperCase());
      seenRegion = true;
      continue;
    }
    if (LOCALE_VARIANT.test(segment)) {
      normalized.push(segment.toLowerCase());
      continue;
    }
    throw new Error(
      `Invalid locale "${inputLabel(raw)}": subtag "${inputLabel(segment)}" is not a script, region or variant.`,
    );
  }
  return normalized.join('-');
}

/**
 * Parse a comma-separated locale list, normalize each tag and reject empty,
 * invalid or duplicate entries. Order is preserved.
 */
export function parseLocaleList(input: string): string[] {
  if (typeof input !== 'string') {
    throw new Error('Locales must be a comma-separated string.');
  }
  const parts = input.split(',');
  if (parts.length === 0 || parts.every((part) => part.trim().length === 0)) {
    throw new Error('At least one locale is required.');
  }
  const normalized = parts.map((part) => normalizeLocale(part));
  const seen = new Set<string>();
  for (const locale of normalized) {
    if (seen.has(locale)) {
      throw new Error(`Duplicate locale "${locale}" in the locale list.`);
    }
    seen.add(locale);
  }
  if (normalized.length > MAX_LOCALES) {
    throw new Error(`A locale matrix can contain at most ${MAX_LOCALES} locales.`);
  }
  return normalized;
}

function normalizeLocaleList(locales: readonly string[]): string[] {
  if (!Array.isArray(locales) || locales.length === 0) {
    throw new Error('At least one locale is required.');
  }
  if (locales.length > MAX_LOCALES) {
    throw new Error(`A locale matrix can contain at most ${MAX_LOCALES} locales.`);
  }
  const normalized = locales.map((locale) => normalizeLocale(locale));
  const seen = new Set<string>();
  for (const locale of normalized) {
    if (seen.has(locale)) {
      throw new Error(`Duplicate locale "${locale}" in the locale list.`);
    }
    seen.add(locale);
  }
  return normalized;
}

/**
 * Validate a translation map: a plain JSON object mapping caption element ids
 * to non-empty localized text. Unknown shapes, invalid ids, non-string or
 * blank values, control characters, oversized text and oversized maps are
 * rejected instead of being passed to the project.
 */
export function parseCaptionTranslations(input: unknown): CaptionTranslations {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(
      'Caption translations must be a JSON object mapping caption element ids to localized text.',
    );
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_CAPTION_TRANSLATION_ENTRIES) {
    throw new Error(
      `Caption translations contain ${entries.length} entries; the maximum is ${MAX_CAPTION_TRANSLATION_ENTRIES}.`,
    );
  }
  const result: Record<string, string> = {};
  for (const [id, value] of entries) {
    if (!CAPTION_ID.test(id)) {
      throw new Error(
        `Unknown caption translation field "${inputLabel(id)}": keys must be caption element ids (letters, digits, "-" and "_", up to 64 characters).`,
      );
    }
    if (typeof value !== 'string') {
      throw new Error(`Caption translation for "${id}" must be a string.`);
    }
    if (value.trim().length === 0) {
      throw new Error(`Caption translation for "${id}" cannot be blank.`);
    }
    if (value.length > MAX_LOCALIZED_CAPTION_LENGTH) {
      throw new Error(
        `Caption translation for "${id}" is longer than ${MAX_LOCALIZED_CAPTION_LENGTH} characters.`,
      );
    }
    if (hasControlCharacters(value)) {
      throw new Error(`Caption translation for "${id}" cannot contain control characters.`);
    }
    result[id] = value;
  }
  return result;
}

/** Read and validate one bounded caption translation JSON file. */
export function readCaptionTranslationFile(filePathInput: string): CaptionTranslations {
  const filePath = resolve(filePathInput);
  if (!existsSync(filePath)) {
    throw new Error(`Caption translation file not found: ${filePath}.`);
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error(`Caption translation path is not a file: ${filePath}.`);
  }
  if (stats.size > MAX_CAPTION_TRANSLATION_BYTES) {
    throw new Error(
      `Caption translation file ${filePath} is ${stats.size} bytes; the maximum is ${MAX_CAPTION_TRANSLATION_BYTES} bytes.`,
    );
  }
  const text = readFileSync(filePath, 'utf8');
  if (Buffer.byteLength(text, 'utf8') > MAX_CAPTION_TRANSLATION_BYTES) {
    throw new Error(
      `Caption translation file ${filePath} exceeds the ${MAX_CAPTION_TRANSLATION_BYTES}-byte limit.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Caption translation file ${filePath} is not valid JSON.`);
  }
  return parseCaptionTranslations(parsed);
}

export interface LocalizedProjectResult {
  /** Validated browser v1 project clone with localized caption texts. */
  project: JourneyProject;
  /** Canonical locale tag used for this clone. */
  locale: string;
  /** Caption element ids that received a translation, sorted. */
  localizedIds: string[];
  /** Caption element ids missing from the translation map, sorted. */
  missingIds: string[];
  /** Translation ids that match no caption element, sorted. */
  extraIds: string[];
  /** Deterministic human-readable warnings for missing and extra ids. */
  warnings: string[];
}

/**
 * Clone a browser v1 project and replace caption text for matching element
 * ids. The input project is never mutated. Missing translations keep the
 * original caption text and are reported; translation ids that match no
 * caption element are reported too. The localized clone is validated against
 * the protocol schema before it is returned.
 */
export function localizeProject(
  projectInput: unknown,
  localeInput: string,
  translationsInput?: CaptionTranslations | undefined,
): LocalizedProjectResult {
  const locale = normalizeLocale(localeInput);
  const project = projectSchema.parse(projectInput);
  const translations =
    translationsInput === undefined ? undefined : parseCaptionTranslations(translationsInput);
  const localized = projectSchema.parse(JSON.parse(JSON.stringify(project)) as unknown);
  const elements = localized.presentation.elements ?? [];
  const captionIds: string[] = [];
  const localizedIds: string[] = [];

  for (const element of elements) {
    if (element.kind !== 'caption') continue;
    captionIds.push(element.id);
    if (translations === undefined) continue;
    const text = translations[element.id];
    if (text === undefined) continue;
    element.text = text;
    localizedIds.push(element.id);
  }

  const captionSet = new Set(captionIds);
  const missingIds =
    translations === undefined
      ? []
      : [...captionSet].filter((id) => translations[id] === undefined).sort();
  const extraIds =
    translations === undefined
      ? []
      : Object.keys(translations)
          .filter((id) => !captionSet.has(id))
          .sort();
  localizedIds.sort();

  const warnings = [
    ...missingIds.map(
      (id) =>
        `No caption translation for "${id}" in locale "${locale}"; the original text is kept.`,
    ),
    ...extraIds.map(
      (id) =>
        `Caption translation id "${id}" in locale "${locale}" does not match any caption element.`,
    ),
  ];

  return { project: localized, locale, localizedIds, missingIds, extraIds, warnings };
}

export interface LocaleRunContext {
  /** Directory for this locale; the recorder creates its run inside it. */
  outputDir: string;
  /** Canonical locale tag passed to the browser context. */
  locale: string;
  /** Capture only; skip composition and encoding. */
  skipExport: boolean;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
}

export type LocaleMatrixRecorder = (
  project: JourneyProject,
  options: LocaleRunContext,
) => Promise<RecordResult>;

export interface LocaleMatrixInput {
  /** Browser schema v1 project to localize and record for each locale. */
  project: unknown;
  /** Requested locale tags; normalized, deduplicated and ordered. */
  locales: readonly string[];
  /** Optional caption translation map keyed by locale. */
  translations?:
    | Readonly<Record<string, CaptionTranslations>>
    | ReadonlyMap<string, CaptionTranslations>
    | undefined;
  /** Output directory; each locale records into `<outputDir>/<locale>`. */
  outputDir: string;
  /** Capture only; skip video exports. */
  skipExport?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
  /** Injectable recorder for tests; defaults to the real recordProject. */
  recorder?: LocaleMatrixRecorder | undefined;
}

export type LocaleMatrixStatus = 'completed' | 'failed' | 'skipped';

export interface LocaleMatrixEntry {
  locale: string;
  status: LocaleMatrixStatus;
  /** Run directory, or null when the locale produced no run. */
  runDir: string | null;
  video: string | null;
  frames: number | null;
  captions: {
    srt: string | null;
    vtt: string | null;
    cues: number;
  };
  localizedCaptionIds: string[];
  missingCaptionIds: string[];
  extraCaptionIds: string[];
  warnings: string[];
  error?: string | undefined;
}

export interface LocaleMatrixSummary {
  schemaVersion: 1;
  project: string;
  locales: LocaleMatrixEntry[];
}

function normalizeTranslations(
  translations: LocaleMatrixInput['translations'],
  knownLocales: ReadonlySet<string>,
): Map<string, CaptionTranslations> {
  const normalized = new Map<string, CaptionTranslations>();
  if (translations === undefined) return normalized;
  const entries =
    translations instanceof Map
      ? [...translations.entries()]
      : Object.entries(translations as Readonly<Record<string, CaptionTranslations>>);
  for (const [rawLocale, map] of entries) {
    const key = normalizeLocale(rawLocale);
    if (!knownLocales.has(key)) {
      throw new Error(`Caption translations were provided for unknown locale "${key}".`);
    }
    if (normalized.has(key)) {
      throw new Error(`Duplicate caption translations for locale "${key}".`);
    }
    normalized.set(key, parseCaptionTranslations(map));
  }
  return normalized;
}

function errorText(error: unknown): string {
  return redactDiagnosticText(error instanceof Error ? error.message : String(error));
}

function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Record one browser v1 project for each locale into `<outputDir>/<locale>`,
 * write SRT and WebVTT caption sidecars per run and return a deterministic
 * summary in input locale order. A locale failure does not stop later locales
 * unless the operation was cancelled; cancelled remaining locales are marked
 * skipped. The summary carries no timestamps and sorted id lists.
 */
export async function runLocaleMatrix(input: LocaleMatrixInput): Promise<LocaleMatrixSummary> {
  const locales = normalizeLocaleList(input.locales);
  const project = projectSchema.parse(input.project);
  const localeSet = new Set(locales);
  const translationsByLocale = normalizeTranslations(input.translations, localeSet);
  const outputRoot = resolve(input.outputDir);
  const recorder: LocaleMatrixRecorder =
    input.recorder ?? ((projectToRecord, options) => recordProject(projectToRecord, options));
  const skipExport = input.skipExport ?? false;
  const entries: LocaleMatrixEntry[] = [];

  let cancelled = false;
  for (const locale of locales) {
    const baseEntry = {
      locale,
      localizedCaptionIds: [] as string[],
      missingCaptionIds: [] as string[],
      extraCaptionIds: [] as string[],
      warnings: [] as string[],
    };
    if (cancelled || signalAborted(input.signal)) {
      cancelled = true;
      entries.push({
        ...baseEntry,
        status: 'skipped',
        runDir: null,
        video: null,
        frames: null,
        captions: { srt: null, vtt: null, cues: 0 },
        error: 'Cancelled before this locale started.',
      });
      continue;
    }

    let localization: LocalizedProjectResult;
    try {
      localization = localizeProject(project, locale, translationsByLocale.get(locale));
    } catch (error) {
      entries.push({
        ...baseEntry,
        status: 'failed',
        runDir: null,
        video: null,
        frames: null,
        captions: { srt: null, vtt: null, cues: 0 },
        error: errorText(error),
      });
      continue;
    }

    const localeDir = join(outputRoot, locale);
    let run: RecordResult | undefined;
    try {
      mkdirSync(localeDir, { recursive: true });
      input.onProgress?.(`Recording locale ${locale}`, 0);
      run = await recorder(localization.project, {
        outputDir: localeDir,
        locale,
        skipExport,
        signal: input.signal,
        onProgress: input.onProgress,
      });
      const srt = writeCaptionSidecar(run.runDir, { format: 'srt' });
      const vtt = writeCaptionSidecar(run.runDir, { format: 'vtt' });
      entries.push({
        locale,
        status: 'completed',
        runDir: run.runDir,
        video: run.videoPath,
        frames: run.frameCount,
        captions: { srt: srt.output, vtt: vtt.output, cues: srt.count },
        localizedCaptionIds: localization.localizedIds,
        missingCaptionIds: localization.missingIds,
        extraCaptionIds: localization.extraIds,
        warnings: [...localization.warnings],
      });
      input.onProgress?.(`Completed locale ${locale}`, 1);
    } catch (error) {
      if (signalAborted(input.signal)) cancelled = true;
      entries.push({
        locale,
        status: 'failed',
        runDir: run?.runDir ?? null,
        video: run?.videoPath ?? null,
        frames: run?.frameCount ?? null,
        captions: { srt: null, vtt: null, cues: 0 },
        localizedCaptionIds: localization.localizedIds,
        missingCaptionIds: localization.missingIds,
        extraCaptionIds: localization.extraIds,
        warnings: [...localization.warnings],
        error: errorText(error),
      });
    }
  }

  return { schemaVersion: 1, project: project.name, locales: entries };
}
