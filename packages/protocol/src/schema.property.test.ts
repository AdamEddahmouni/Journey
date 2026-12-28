import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ACTION_NAMES, parseProject, safeParseProject } from './index.js';

const FIXTURE_PATH = new URL('../fixtures/schema-edge-corpus.json', import.meta.url);

const presentation = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark' as const,
  motion: 'smooth' as const,
};

const httpUrlArb = fc.constantFrom(
  'http://localhost:3000',
  'http://127.0.0.1:8080',
  'https://example.com',
);

const waitStepArb = fc.record({
  id: fc.stringMatching(/^step-[0-9]{3}$/),
  action: fc.constant('wait' as const),
  durationMs: fc.integer({ min: 1, max: 30_000 }),
});

const navigateStepArb = httpUrlArb.chain((url) =>
  fc.record({
    id: fc.constant('step-001'),
    action: fc.constant('navigate' as const),
    url: fc.constant(url),
  }),
);

const projectArb = httpUrlArb.chain((url) =>
  fc.record({
    schemaVersion: fc.constant(1),
    name: fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/),
    target: fc.constant({ url }),
    presentation: fc.constant(presentation),
    steps: fc.tuple(navigateStepArb, waitStepArb).map(([nav, wait]) => [nav, wait]),
  }),
);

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
});

describe('browser v1 schema properties', () => {
  it('round-trips valid generated projects (fixed seed)', () => {
    fc.assert(
      fc.property(projectArb, (project) => {
        const parsed = parseProject(project);
        const roundTripped = parseProject(JSON.parse(JSON.stringify(parsed)) as unknown);
        expect(roundTripped).toEqual(parsed);
      }),
      { seed: 0x5e4_7a_1e, numRuns: 80 },
    );
  });

  it('never accepts unknown action names in generated step objects', () => {
    const unknownAction = fc
      .string({ minLength: 3, maxLength: 24 })
      .filter((name) => !(ACTION_NAMES as readonly string[]).includes(name));

    fc.assert(
      fc.property(httpUrlArb, unknownAction, (url, action) => {
        const project = {
          schemaVersion: 1,
          name: 'Generated',
          target: { url },
          presentation,
          steps: [{ id: 'step-001', action, durationMs: 10 }],
        };
        expect(safeParseProject(project).success).toBe(false);
      }),
      { seed: 0xbadac710, numRuns: 60 },
    );
  });
});
