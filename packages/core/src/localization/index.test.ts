import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_CAPTION_TRANSLATION_BYTES,
  localizeProject,
  normalizeLocale,
  parseCaptionTranslations,
  parseLocaleList,
  readCaptionTranslationFile,
  runLocaleMatrix,
  type LocaleMatrixRecorder,
} from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-localization-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: 'Localized walkthrough',
    target: { url: 'https://example.test/' },
    presentation: {
      width: 1280,
      height: 720,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      elements: [
        { id: 'title', kind: 'title', text: 'Welcome' },
        { id: 'cap-intro', kind: 'caption', text: 'Hello', fromMs: 1_000, durationMs: 2_000 },
        { id: 'cap-end', kind: 'caption', text: 'Goodbye', anchor: 'end', durationMs: 1_000 },
      ],
    },
    steps: [
      { id: 's1', action: 'navigate', url: 'https://example.test/' },
      { id: 's2', action: 'wait', durationMs: 100 },
    ],
  };
}

const fakeRecorder: LocaleMatrixRecorder = async (recorded, options) => {
  const runDir = join(options.outputDir, `fixed-${options.locale}`);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  writeFileSync(join(runDir, 'demo.journey.json'), JSON.stringify(recorded));
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      startedAtMs: 0,
      endedAtMs: 4_000,
      viewport: { width: 1280, height: 720 },
      events: [],
    }),
  );
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([
      { file: 'f1.png', tMs: 0 },
      { file: 'f1.png', tMs: 4_000 },
    ]),
  );
  writeFileSync(join(runDir, 'frames', 'f1.png'), '');
  return {
    runDir,
    videoPath: null,
    durationMs: 0,
    frameCount: 2,
    output: null,
    recoveries: [],
  };
};

describe('locale tags', () => {
  it('normalizes common BCP 47 tags and rejects unusable input', () => {
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale(' fr_fr ')).toBe('fr-FR');
    expect(normalizeLocale('zh-hans-cn')).toBe('zh-Hans-CN');
    expect(normalizeLocale('es-419')).toBe('es-419');
    expect(normalizeLocale('de-1996')).toBe('de-1996');
    expect(() => normalizeLocale('')).toThrow(/Invalid locale/);
    expect(() => normalizeLocale('english')).toThrow(/Invalid locale/);
    expect(() => normalizeLocale('en-')).toThrow(/Invalid locale/);
    expect(() => normalizeLocale('en-x-private')).toThrow(/Invalid locale/);
    expect(() => normalizeLocale('en-\u0000')).toThrow(/Invalid locale/);
  });

  it('parses ordered lists, rejects duplicates and bounds the matrix size', () => {
    expect(parseLocaleList('en, fr-fr , zh_hans_cn')).toEqual(['en', 'fr-FR', 'zh-Hans-CN']);
    expect(() => parseLocaleList('en,EN')).toThrow(/Duplicate locale "en"/);
    expect(() => parseLocaleList('en,,fr')).toThrow(/Invalid locale/);
    const many = Array.from({ length: 21 }, (_, index) => {
      const first = String.fromCharCode(97 + Math.floor(index / 26));
      const second = String.fromCharCode(97 + (index % 26));
      return `${first}${second}`;
    });
    expect(() => parseLocaleList(many.join(','))).toThrow(/at most 20 locales/);
  });
});

describe('caption translations', () => {
  it('accepts a bounded id-to-text map and rejects invalid shapes or values', () => {
    expect(parseCaptionTranslations({ 'cap-intro': 'Bonjour', 'cap-2': 'Au revoir' })).toEqual({
      'cap-intro': 'Bonjour',
      'cap-2': 'Au revoir',
    });
    expect(() => parseCaptionTranslations(null)).toThrow(/JSON object/);
    expect(() => parseCaptionTranslations([])).toThrow(/JSON object/);
    expect(() => parseCaptionTranslations({ 'bad id': 'x' })).toThrow(
      /Unknown caption translation field/,
    );
    expect(() => parseCaptionTranslations(JSON.parse('{"__proto__":"x"}'))).toThrow(
      /Unknown caption translation field/,
    );
    expect(() => parseCaptionTranslations({ cap: 1 })).toThrow(/must be a string/);
    expect(() => parseCaptionTranslations({ cap: '   ' })).toThrow(/cannot be blank/);
    expect(() => parseCaptionTranslations({ cap: 'x'.repeat(201) })).toThrow(/longer than 200/);
    expect(() => parseCaptionTranslations({ cap: 'line\u0000break' })).toThrow(
      /control characters/,
    );
    const tooMany = Object.fromEntries(
      Array.from({ length: 201 }, (_, index) => [`cap-${index}`, 'Text']),
    );
    expect(() => parseCaptionTranslations(tooMany)).toThrow(/maximum is 200/);
  });

  it('reads a bounded file and reports missing, invalid and oversized files', () => {
    const root = tempDir();
    const valid = join(root, 'fr.json');
    writeFileSync(valid, JSON.stringify({ 'cap-intro': 'Bonjour' }));
    expect(readCaptionTranslationFile(valid)).toEqual({ 'cap-intro': 'Bonjour' });
    expect(() => readCaptionTranslationFile(join(root, 'missing.json'))).toThrow(/not found/);
    const invalid = join(root, 'invalid.json');
    writeFileSync(invalid, '{ not json');
    expect(() => readCaptionTranslationFile(invalid)).toThrow(/not valid JSON/);
    const oversized = join(root, 'oversized.json');
    writeFileSync(oversized, `{"cap":"${'x'.repeat(MAX_CAPTION_TRANSLATION_BYTES)}"}`);
    expect(() => readCaptionTranslationFile(oversized)).toThrow(/maximum is 65536 bytes/);
  });
});

describe('localizeProject', () => {
  it('clones and localizes matching captions without mutating the input', () => {
    const original = project();
    const result = localizeProject(original, 'fr-fr', {
      'cap-intro': 'Bonjour',
      'extra-id': 'Inconnu',
    });
    expect(result.locale).toBe('fr-FR');
    expect(result.localizedIds).toEqual(['cap-intro']);
    expect(result.missingIds).toEqual(['cap-end']);
    expect(result.extraIds).toEqual(['extra-id']);
    expect(result.warnings).toEqual([
      'No caption translation for "cap-end" in locale "fr-FR"; the original text is kept.',
      'Caption translation id "extra-id" in locale "fr-FR" does not match any caption element.',
    ]);
    const originalElements = (
      original.presentation as { elements: Array<{ id: string; text: string }> }
    ).elements;
    expect(originalElements[1]?.text).toBe('Hello');
    const elements = result.project.presentation.elements ?? [];
    expect(elements.find((element) => element.id === 'cap-intro')).toMatchObject({
      kind: 'caption',
      text: 'Bonjour',
    });
    expect(elements.find((element) => element.id === 'cap-end')).toMatchObject({
      kind: 'caption',
      text: 'Goodbye',
    });
    expect(elements.find((element) => element.id === 'title')).toMatchObject({ text: 'Welcome' });
  });

  it('rejects a desktop project and keeps captions when no translation is given', () => {
    const untouched = localizeProject(project(), 'en');
    expect(untouched.localizedIds).toEqual([]);
    expect(untouched.warnings).toEqual([]);
    expect(() =>
      localizeProject(
        {
          schemaVersion: 2,
          kind: 'desktop',
          name: 'Desktop',
          target: { platform: 'windows' },
          presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
          steps: [],
        },
        'en',
      ),
    ).toThrow();
  });
});

describe('runLocaleMatrix', () => {
  it('records each locale, writes localized caption sidecars and emits a deterministic summary', async () => {
    const root = tempDir();
    const out = join(root, 'locales');
    const options = {
      project: project(),
      locales: ['en', 'fr_fr'],
      translations: { 'fr-FR': { 'cap-intro': 'Bonjour', 'cap-end': 'Au revoir' } },
      outputDir: out,
      recorder: fakeRecorder,
    } as const;
    const summary = await runLocaleMatrix(options);
    expect(summary.schemaVersion).toBe(1);
    expect(summary.project).toBe('Localized walkthrough');
    expect(summary.locales.map((entry) => entry.locale)).toEqual(['en', 'fr-FR']);
    expect(summary.locales.map((entry) => entry.status)).toEqual(['completed', 'completed']);
    const english = summary.locales[0]!;
    const french = summary.locales[1]!;
    expect(english.missingCaptionIds).toEqual([]);
    expect(french.missingCaptionIds).toEqual([]);
    expect(french.localizedCaptionIds).toEqual(['cap-end', 'cap-intro']);
    expect(french.runDir).toBe(join(out, 'fr-FR', 'fixed-fr-FR'));
    expect(french.captions.srt).toBe(join(french.runDir!, 'captions.srt'));
    expect(french.captions.vtt).toBe(join(french.runDir!, 'captions.vtt'));
    expect(french.captions.cues).toBe(2);
    expect(readFileSync(french.captions.srt!, 'utf8')).toContain('Bonjour');
    expect(readFileSync(french.captions.srt!, 'utf8')).toContain('Au revoir');
    expect(readFileSync(french.captions.vtt!, 'utf8')).toContain('WEBVTT');
    expect(readFileSync(english.captions.srt!, 'utf8')).toContain('Hello');
    expect(existsSync(join(out, 'en', 'localization-report.json'))).toBe(false);

    const second = await runLocaleMatrix(options);
    expect(JSON.stringify(second)).toBe(JSON.stringify(summary));
  });

  it('continues after a locale failure and marks remaining locales skipped on abort', async () => {
    const root = tempDir();
    const controller = new AbortController();
    const recorder: LocaleMatrixRecorder = async (recorded, options) => {
      if (options.locale === 'fr') {
        controller.abort();
        throw new Error('Browser failed while opening https://user:secret@example.test/');
      }
      return fakeRecorder(recorded, options);
    };
    const summary = await runLocaleMatrix({
      project: project(),
      locales: ['en', 'fr', 'de'],
      outputDir: join(root, 'out'),
      recorder,
      signal: controller.signal,
    });
    expect(summary.locales.map((entry) => entry.status)).toEqual([
      'completed',
      'failed',
      'skipped',
    ]);
    expect(summary.locales[1]?.error).not.toContain('secret');
    expect(summary.locales[2]?.error).toContain('Cancelled');
  });

  it('rejects caption translations for a locale outside the matrix', async () => {
    await expect(
      runLocaleMatrix({
        project: project(),
        locales: ['en'],
        translations: { fr: { 'cap-intro': 'Bonjour' } },
        outputDir: tempDir(),
        recorder: fakeRecorder,
      }),
    ).rejects.toThrow(/unknown locale "fr"/);
  });
});
