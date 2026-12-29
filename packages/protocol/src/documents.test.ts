import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  anyProjectSchema,
  classifyProjectDocument,
  desktopProjectSchema,
  inspectProjectDocument,
  isJourneyProjectDocument,
  parseAnyProject,
  parseProject,
  projectSchema,
} from './index.js';

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'),
  ) as unknown;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

describe('document classification (Q1)', () => {
  const supported = [
    ['browser-v1-minimal.journey.json', 'browser', 'journey-project-v1', 1, true],
    ['browser-v1-full.journey.json', 'browser', 'journey-project-v1', 1, true],
    ['desktop-v2-minimal.journey.json', 'desktop', 'journey-project-v2', 2, true],
    ['desktop-v2-full.journey.json', 'desktop', 'journey-project-v2', 2, true],
    ['composition-v2.json', 'composition', 'journey-composition-v2', 2, false],
  ] as const;

  it('recognises every supported document fixture before parsing', () => {
    for (const [file, kind, format, version, project] of supported) {
      const document = fixture(file);
      const original = JSON.stringify(document);
      expect(inspectProjectDocument(document), file).toEqual({
        kind,
        format,
        schemaVersion: version,
        supported: true,
        project,
        reason: null,
      });
      expect(classifyProjectDocument(document), file).toBe(kind);
      expect(isJourneyProjectDocument(document), file).toBe(project);
      // Inspection is pure: the input is untouched.
      expect(JSON.stringify(document), file).toBe(original);
    }
  });

  it('discriminates conflicting or unknown markers with explicit reasons', () => {
    const cases: Array<[string, unknown, RegExp]> = [
      ['null', null, /must be a JSON object/],
      ['array', [], /must be a JSON object/],
      ['string', 'journey', /must be a JSON object/],
      [
        'missing schemaVersion',
        { name: 'x' },
        /schemaVersion must be a finite integer; found missing/,
      ],
      ['string schemaVersion', { schemaVersion: '1' }, /found "1"/],
      ['NaN schemaVersion', { schemaVersion: Number.NaN }, /found NaN/],
      ['infinite schemaVersion', { schemaVersion: Number.POSITIVE_INFINITY }, /found Infinity/],
      ['fractional schemaVersion', { schemaVersion: 1.5 }, /found 1.5/],
      ['zero version', { schemaVersion: 0 }, /Unsupported schemaVersion 0/],
      ['future version', { schemaVersion: 3 }, /Unsupported schemaVersion 3/],
      [
        'browser version with kind',
        { schemaVersion: 1, kind: 'desktop' },
        /has no "kind" field; found "desktop"/,
      ],
      ['browser version with clips', { schemaVersion: 1, clips: [] }, /not a composition document/],
      [
        'version 2 without markers',
        { schemaVersion: 2, steps: [] },
        /requires kind "desktop".*or a "clips" array/,
      ],
      [
        'version 2 with unknown kind',
        { schemaVersion: 2, kind: 'browser' },
        /recognises kind "desktop" only; found "browser"/,
      ],
      [
        'desktop and composition markers together',
        { schemaVersion: 2, kind: 'desktop', clips: [] },
        /Conflicting document markers.*kind.*desktop.*clips/,
      ],
      [
        'composition clips mixed with project fields',
        { schemaVersion: 2, clips: [], steps: [] },
        /Conflicting document markers.*clips.*project fields/,
      ],
    ];
    for (const [label, input, reason] of cases) {
      const inspection = inspectProjectDocument(input);
      expect(inspection, label).toMatchObject({
        kind: 'unknown',
        format: 'unknown',
        supported: false,
        project: false,
      });
      expect(inspection.reason, label).toMatch(reason);
      expect(classifyProjectDocument(input), label).toBe('unknown');
      expect(isJourneyProjectDocument(input), label).toBe(false);
    }
  });

  it('classifies structurally even when a recognised document is invalid', () => {
    // Classification is not validation: a browser-shaped document with no steps is still
    // browser v1, and the parser then reports the real problem.
    expect(inspectProjectDocument({ schemaVersion: 1 })).toMatchObject({
      kind: 'browser',
      supported: true,
      project: true,
    });
    expect(inspectProjectDocument({ schemaVersion: 2, kind: 'desktop' })).toMatchObject({
      kind: 'desktop',
      supported: true,
      project: true,
    });
    // Composition documents share schemaVersion 2; the clips marker decides the type.
    expect(inspectProjectDocument({ schemaVersion: 2, clips: [] })).toMatchObject({
      kind: 'composition',
      format: 'journey-composition-v2',
      supported: true,
      project: false,
    });
  });
});

describe('supported format fixtures (Q2)', () => {
  it('opens, saves, reopens and re-serializes browser v1 projects losslessly', () => {
    for (const file of ['browser-v1-minimal.journey.json', 'browser-v1-full.journey.json']) {
      const raw = fixture(file);
      const opened = parseProject(raw);
      expect(opened, file).toEqual(parseAnyProject(raw));
      const saved = `${JSON.stringify(opened, null, 2)}\n`;
      const reopened = parseProject(JSON.parse(saved) as unknown);
      expect(reopened, file).toEqual(opened);
      const resaved = `${JSON.stringify(reopened, null, 2)}\n`;
      expect(resaved, file).toBe(saved);
    }
  });

  it('opens, saves, reopens and re-serializes desktop v2 projects losslessly', () => {
    for (const file of ['desktop-v2-minimal.journey.json', 'desktop-v2-full.journey.json']) {
      const raw = fixture(file);
      const opened = desktopProjectSchema.parse(raw);
      expect(opened, file).toEqual(parseAnyProject(raw));
      const saved = `${JSON.stringify(opened, null, 2)}\n`;
      const reopened = desktopProjectSchema.parse(JSON.parse(saved) as unknown);
      expect(reopened, file).toEqual(opened);
      expect(`${JSON.stringify(reopened, null, 2)}\n`, file).toBe(saved);
    }
  });

  it('keeps the composition document outside the project schemas', () => {
    const composition = fixture('composition-v2.json');
    expect(classifyProjectDocument(composition)).toBe('composition');
    expect(projectSchema.safeParse(composition).success).toBe(false);
    expect(anyProjectSchema.safeParse(composition).success).toBe(false);
    // Pure JSON round trip preserves the separate document exactly.
    const saved = `${JSON.stringify(composition, null, 2)}\n`;
    expect(JSON.parse(saved)).toEqual(composition);
  });

  it('never mutates frozen fixture input while classifying or parsing', () => {
    for (const file of [
      'browser-v1-minimal.journey.json',
      'browser-v1-full.journey.json',
      'desktop-v2-minimal.journey.json',
      'desktop-v2-full.journey.json',
      'composition-v2.json',
    ]) {
      const frozen = deepFreeze(fixture(file));
      expect(() => inspectProjectDocument(frozen)).not.toThrow();
      if (file !== 'composition-v2.json') expect(() => parseAnyProject(frozen)).not.toThrow();
    }
  });
});
