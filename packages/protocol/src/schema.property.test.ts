import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ACTION_NAMES, parseProject, safeParseProject } from './index.js';

const FIXTURE_PATH = new URL('../fixtures/schema-edge-corpus.json', import.meta.url);

const httpUrlArb = fc.constantFrom(
  'http://localhost:3000',
  'http://127.0.0.1:8080',
  'https://example.com/path',
);

const stepIdArb = fc
  .tuple(fc.integer({ min: 0, max: 999_999 }), fc.constantFrom('', '-a', '_b'))
  .map(([n, suffix]) => `step-${n}${suffix}`);

const presentationArb = fc.record({
  width: fc.integer({ min: 320, max: 7_680 }),
  height: fc.integer({ min: 240, max: 4_320 }),
  fps: fc.integer({ min: 1, max: 120 }),
  theme: fc.constantFrom('light', 'dark'),
  motion: fc.constantFrom('smooth', 'none'),
});

const targetArb = fc.oneof(
  fc.record({
    strategy: fc.constant('role' as const),
    role: fc.constant('button' as const),
    name: fc.string({ minLength: 1, maxLength: 40 }),
  }),
  fc.record({
    strategy: fc.constant('label' as const),
    name: fc.string({ minLength: 1, maxLength: 40 }),
  }),
  fc.record({
    strategy: fc.constant('testId' as const),
    value: fc.string({ minLength: 1, maxLength: 40 }),
  }),
);

const stepArb = fc.oneof(
  fc.record({ id: stepIdArb, action: fc.constant('navigate' as const), url: httpUrlArb }),
  fc.record({
    id: stepIdArb,
    action: fc.constant('wait' as const),
    durationMs: fc.integer({ min: 0, max: 30_000 }),
  }),
  fc.record({ id: stepIdArb, action: fc.constant('click' as const), target: targetArb }),
  fc.record({
    id: stepIdArb,
    action: fc.constant('scroll' as const),
    target: targetArb,
    offsetY: fc.option(fc.integer({ min: -10_000, max: 10_000 }), { nil: undefined }),
  }),
  fc.record({
    id: stepIdArb,
    action: fc.constant('type' as const),
    target: targetArb,
    text: fc.string({ maxLength: 120 }),
  }),
);

const projectArb = fc
  .tuple(
    httpUrlArb,
    fc.stringMatching(/^[A-Za-z][A-Za-z0-9 -]{0,39}$/),
    presentationArb,
    fc.array(stepArb, { minLength: 1, maxLength: 12 }),
  )
  .map(([url, name, presentation, steps]) => {
    const seen = new Set<string>();
    const uniqueSteps = steps.map((step, index) => {
      let id = step.id;
      while (seen.has(id)) {
        id = `step-${index}-${seen.size}`;
      }
      seen.add(id);
      return { ...step, id };
    });
    return {
      schemaVersion: 1 as const,
      name,
      target: { url },
      presentation,
      steps: uniqueSteps,
    };
  });

describe('schema edge corpus', () => {
  const corpus = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as {
    accept: { id: string; document: unknown }[];
    reject: { id: string; document: unknown }[];
  };

  for (const { id, document } of corpus.accept) {
    it(`accepts corpus case ${id} and round-trips`, () => {
      const parsed = parseProject(document);
      const again = parseProject(JSON.parse(JSON.stringify(parsed)) as unknown);
      expect(again).toEqual(parsed);
    });
  }

  for (const { id, document } of corpus.reject) {
    it(`rejects corpus case ${id}`, () => {
      expect(safeParseProject(document).success).toBe(false);
    });
  }

  it('rejects corpus case steps-over-limit', () => {
    const steps = Array.from({ length: 501 }, (_, i) => ({
      id: `step-${i}`,
      action: 'wait' as const,
      durationMs: 1,
    }));
    const document = {
      schemaVersion: 1,
      name: 'TooMany',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps,
    };
    expect(safeParseProject(document).success).toBe(false);
  });
});

describe('browser v1 schema properties', () => {
  it('round-trips valid generated projects (fixed seed)', () => {
    fc.assert(
      fc.property(projectArb, (project) => {
        const parsed = parseProject(project);
        const roundTripped = parseProject(JSON.parse(JSON.stringify(parsed)) as unknown);
        expect(roundTripped).toEqual(parsed);
      }),
      { seed: 0x5e4_7a_1e, numRuns: 120 },
    );
  });

  it('safeParseProject never throws on arbitrary JSON (fixed seed)', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(() => safeParseProject(value)).not.toThrow();
      }),
      { seed: 0xc0ffee, numRuns: 200 },
    );
  });

  it('rejects presentation width below schema minimum', () => {
    fc.assert(
      fc.property(fc.integer({ min: -10_000, max: 319 }), (width) => {
        const project = {
          schemaVersion: 1,
          name: 'Bounds',
          target: { url: 'http://localhost:3000' },
          presentation: { width, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
          steps: [{ id: 's1', action: 'wait', durationMs: 1 }],
        };
        expect(safeParseProject(project).success).toBe(false);
      }),
      { seed: 0xdead, numRuns: 40 },
    );
  });

  it('rejects wait duration above schema maximum', () => {
    fc.assert(
      fc.property(fc.integer({ min: 30_001, max: 50_000 }), (durationMs) => {
        const project = {
          schemaVersion: 1,
          name: 'Bounds',
          target: { url: 'http://localhost:3000' },
          presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
          steps: [{ id: 's1', action: 'wait', durationMs }],
        };
        expect(safeParseProject(project).success).toBe(false);
      }),
      { seed: 0xbeef, numRuns: 40 },
    );
  });

  it('never accepts unknown action names in generated step objects', () => {
    const unknownAction = fc
      .string({ minLength: 3, maxLength: 24 })
      .filter((name) => !(ACTION_NAMES as readonly string[]).includes(name));

    fc.assert(
      fc.property(
        httpUrlArb,
        unknownAction,
        fc.integer({ min: 0, max: 9999 }),
        (url, action, n) => {
          const project = {
            schemaVersion: 1,
            name: 'Generated',
            target: { url },
            presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
            steps: [{ id: `step-${n}`, action, durationMs: 10 }],
          };
          expect(safeParseProject(project).success).toBe(false);
        },
      ),
      { seed: 0xbadac710, numRuns: 80 },
    );
  });
});

describe('packaging boundary', () => {
  it('excludes property tests from the published dist tree', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files).toEqual(['dist']);
    expect(() =>
      readFileSync(new URL('../dist/schema.property.test.js', import.meta.url)),
    ).toThrow();
  });
});
