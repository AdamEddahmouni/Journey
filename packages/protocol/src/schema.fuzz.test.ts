import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  parseAnyProject,
  parseProject,
  safeParseAnyProject,
  safeParseProject,
  type AnyJourneyProject,
} from './index.js';

/**
 * Deterministic protocol-schema fuzzing.
 *
 * The edge corpus covers hand-written boundary cases. This suite replays those
 * cases plus a seed corpus of valid v1 browser and v2 desktop documents, then
 * mutates them with a fixed fast-check seed. The invariants are: parsing never
 * throws on untrusted JSON, accepted documents round-trip through JSON
 * deterministically, and schema-version dispatch never widens a reader.
 */

interface FuzzSeed {
  id: string;
  expected: 'browser-v1' | 'desktop-v2' | 'reject';
  document: unknown;
}

interface EdgeCorpus {
  accept: { id: string; document: unknown }[];
  reject: { id: string; document: unknown }[];
}

const SEED_PATH = new URL('../fixtures/schema-fuzz-seeds.json', import.meta.url);
const CORPUS_PATH = new URL('../fixtures/schema-edge-corpus.json', import.meta.url);

const seedFixture = JSON.parse(readFileSync(SEED_PATH, 'utf8')) as {
  schemaVersion: number;
  seeds: FuzzSeed[];
};
const seeds = seedFixture.seeds;
const corpus = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as EdgeCorpus;

type JsonPath = (string | number)[];

interface Mutation {
  pick: number;
  op: number;
  key: string;
  value: unknown;
}

const mutationArb: fc.Arbitrary<Mutation> = fc.record({
  pick: fc.integer({ min: 0, max: 2_147_483_647 }),
  op: fc.integer({ min: 0, max: 3 }),
  key: fc.constantFrom(
    'extra',
    'schemaVersion',
    'steps',
    'presentation',
    'target',
    'name',
    'kind',
    '__proto__',
    'constructor',
  ),
  value: fc.jsonValue(),
});

/** Every existing node path in a JSON document, including the root. */
function pathsOf(value: unknown): JsonPath[] {
  const paths: JsonPath[] = [[]];
  const walk = (node: unknown, path: JsonPath): void => {
    if (Array.isArray(node)) {
      for (const [index, child] of node.entries()) {
        const next = [...path, index];
        paths.push(next);
        walk(child, next);
      }
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        const next = [...path, key];
        paths.push(next);
        walk(child, next);
      }
    }
  };
  walk(value, []);
  return paths;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Define an own enumerable property, including keys like `__proto__`. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function applyMutation(input: unknown, mutation: Mutation): unknown {
  const clone = structuredClone(input);
  const paths = pathsOf(clone);
  const path = paths[mutation.pick % paths.length] ?? [];

  if (path.length === 0) {
    if (mutation.op === 0) return mutation.value;
    if (mutation.op === 1) return null;
    if (isRecord(clone)) {
      const next = { ...clone };
      setOwn(next, mutation.key, mutation.value);
      return next;
    }
    if (Array.isArray(clone)) return [...clone, mutation.value];
    return [mutation.value];
  }

  let parent: unknown = clone;
  for (const key of path.slice(0, -1)) {
    parent = isRecord(parent)
      ? parent[String(key)]
      : Array.isArray(parent)
        ? parent[Number(key)]
        : undefined;
  }
  const last = path[path.length - 1];
  if (last === undefined) return clone;

  if (Array.isArray(parent)) {
    const index = Number(last);
    if (mutation.op === 0) {
      parent[index] = mutation.value;
    } else if (mutation.op === 1) {
      parent.splice(index, 1);
    } else if (mutation.op === 2) {
      parent.push(mutation.value);
    } else {
      parent[index] = { value: mutation.value, key: mutation.key };
    }
    return clone;
  }

  if (isRecord(parent)) {
    const key = String(last);
    if (mutation.op === 0) {
      setOwn(parent, key, mutation.value);
    } else if (mutation.op === 1) {
      delete parent[key];
    } else if (mutation.op === 2) {
      setOwn(parent, key, mutation.value);
    } else {
      setOwn(parent, key, { value: mutation.value, key: mutation.key });
    }
  }
  return clone;
}

function expectDeterministicRoundTrip(parsed: AnyJourneyProject): void {
  const serialized = JSON.parse(JSON.stringify(parsed)) as unknown;
  expect(parseAnyProject(serialized)).toEqual(parsed);
  if (parsed.schemaVersion === 1) {
    expect(parseProject(serialized)).toEqual(parsed);
  } else {
    expect(safeParseProject(serialized).success).toBe(false);
  }
}

describe('protocol schema fuzz corpus', () => {
  it('replays every fixture seed with the expected reader', () => {
    for (const seed of seeds) {
      const document = cloneJson(seed.document);
      expect(cloneJson(document), seed.id).toEqual(seed.document);
      expect(() => safeParseProject(document), seed.id).not.toThrow();
      expect(() => safeParseAnyProject(document), seed.id).not.toThrow();
      const anyResult = safeParseAnyProject(document);

      if (seed.expected === 'browser-v1') {
        expect(anyResult.success, seed.id).toBe(true);
        const parsed = parseProject(document);
        expect(parsed.schemaVersion, seed.id).toBe(1);
        expectDeterministicRoundTrip(parsed);
      } else if (seed.expected === 'desktop-v2') {
        expect(anyResult.success, seed.id).toBe(true);
        const parsed = parseAnyProject(document);
        expect(parsed.schemaVersion, seed.id).toBe(2);
        expect(safeParseProject(document).success, seed.id).toBe(false);
        expectDeterministicRoundTrip(parsed);
      } else {
        expect(anyResult.success, seed.id).toBe(false);
        expect(safeParseProject(document).success, seed.id).toBe(false);
      }
    }
  });

  it('does not mutate parsed inputs while replaying the seed and edge corpus', () => {
    for (const document of [
      ...seeds.map((seed) => seed.document),
      ...corpus.accept.map((entry) => entry.document),
      ...corpus.reject.map((entry) => entry.document),
    ]) {
      const before = JSON.stringify(document);
      safeParseProject(document);
      safeParseAnyProject(document);
      expect(JSON.stringify(document)).toBe(before);
    }
  });

  it('accepts every edge corpus seed through the union reader and rejects rejects', () => {
    for (const entry of corpus.accept) {
      expect(safeParseAnyProject(entry.document).success, entry.id).toBe(true);
    }
    for (const entry of corpus.reject) {
      expect(safeParseAnyProject(entry.document).success, entry.id).toBe(false);
    }
  });
});

describe('protocol schema seeded fuzzing', () => {
  it('never throws on arbitrary JSON and accepted values round-trip', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(() => safeParseProject(value)).not.toThrow();
        expect(() => safeParseAnyProject(value)).not.toThrow();
        const result = safeParseAnyProject(value);
        if (result.success) expectDeterministicRoundTrip(result.data);
      }),
      { seed: 0x51a_7e5, numRuns: 300 },
    );
  });

  it('never throws on mutated seeds and keeps accepted documents deterministic', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: seeds.length - 1 }),
        fc.array(mutationArb, { minLength: 1, maxLength: 4 }),
        (seedIndex, mutations) => {
          let mutant: unknown = cloneJson(seeds[seedIndex]?.document);
          for (const mutation of mutations) mutant = applyMutation(mutant, mutation);

          expect(() => safeParseProject(mutant)).not.toThrow();
          expect(() => safeParseAnyProject(mutant)).not.toThrow();

          const anyResult = safeParseAnyProject(mutant);
          if (anyResult.success) expectDeterministicRoundTrip(anyResult.data);

          const browserResult = safeParseProject(mutant);
          if (browserResult.success) {
            expectDeterministicRoundTrip(browserResult.data);
            expect(safeParseAnyProject(mutant).success).toBe(true);
          }
          if (anyResult.success && anyResult.data.schemaVersion === 2) {
            expect(browserResult.success).toBe(false);
          }
        },
      ),
      { seed: 0x5c4e_4f23, numRuns: 300 },
    );
  });

  it('mutates only seed copies so later runs keep the original corpus', () => {
    const first = seeds[0];
    if (first === undefined) throw new Error('seed corpus is empty');
    const original = JSON.stringify(first.document);
    const mutant = applyMutation(first.document, {
      pick: 4294967294,
      op: 0,
      key: 'mutated',
      value: true,
    });
    expect(JSON.stringify(first.document)).toBe(original);
    expect(mutant).not.toBe(first.document);
  });

  it('keeps schema-version dispatch closed for every generated version value', () => {
    const browserSeed = seeds.find((seed) => seed.expected === 'browser-v1');
    const desktopSeed = seeds.find((seed) => seed.expected === 'desktop-v2');
    if (!browserSeed || !desktopSeed) throw new Error('seed corpus is missing required seeds');
    const versionArb = fc.oneof(
      fc.integer({ min: -2, max: 6 }),
      fc.constantFrom('1', '2', null, true),
    );

    fc.assert(
      fc.property(versionArb, (version) => {
        const browserDoc = {
          ...(browserSeed.document as Record<string, unknown>),
          schemaVersion: version,
        };
        const desktopDoc = {
          ...(desktopSeed.document as Record<string, unknown>),
          schemaVersion: version,
        };
        expect(safeParseAnyProject(browserDoc).success).toBe(version === 1);
        expect(safeParseAnyProject(desktopDoc).success).toBe(version === 2);
        expect(() => safeParseAnyProject(browserDoc)).not.toThrow();
        expect(() => safeParseAnyProject(desktopDoc)).not.toThrow();
      }),
      { seed: 0x5c_4e_4a, numRuns: 120 },
    );
  });
});
