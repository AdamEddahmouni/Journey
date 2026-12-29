import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  desktopProjectSchema,
  migrateProjectDocument,
  parseProject,
  ProjectMigrationError,
  UnsupportedProjectVersionError,
} from './index.js';

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

describe('deterministic project migration (Q3)', () => {
  it('treats current browser v1 projects as a validated no-op', () => {
    for (const file of ['browser-v1-minimal.journey.json', 'browser-v1-full.journey.json']) {
      const input = fixture(file);
      const snapshot = JSON.stringify(input);
      const result = migrateProjectDocument(input);
      expect(result.kind, file).toBe('browser');
      expect(result.format, file).toBe('journey-project-v1');
      expect(result.fromVersion, file).toBe(1);
      expect(result.toVersion, file).toBe(1);
      expect(result.changed, file).toBe(false);
      expect(result.dryRun, file).toBe(false);
      expect(result.steps, file).toEqual([]);
      expect(result.document, file).toEqual(parseProject(input));
      // Source preservation: the input was not mutated.
      expect(JSON.stringify(input), file).toBe(snapshot);
    }
  });

  it('treats current desktop v2 projects as a validated no-op of their own kind', () => {
    for (const file of ['desktop-v2-minimal.journey.json', 'desktop-v2-full.journey.json']) {
      const input = fixture(file);
      const result = migrateProjectDocument(input);
      expect(result.kind, file).toBe('desktop');
      expect(result.format, file).toBe('journey-project-v2');
      expect(result.fromVersion, file).toBe(2);
      expect(result.toVersion, file).toBe(2);
      expect(result.changed, file).toBe(false);
      expect(result.steps, file).toEqual([]);
      expect(result.document, file).toEqual(desktopProjectSchema.parse(input));
    }
  });

  it('reports dry runs and repeats deterministically without mutating input', () => {
    const input = deepFreeze(fixture('browser-v1-full.journey.json'));
    const snapshot = JSON.stringify(input);
    const first = migrateProjectDocument(input, { dryRun: true });
    const second = migrateProjectDocument(input, { dryRun: true });
    expect(first.dryRun).toBe(true);
    expect(first.changed).toBe(false);
    expect(second).toEqual(first);
    expect(JSON.stringify(first.document)).toBe(JSON.stringify(second.document));
    expect(JSON.stringify(input)).toBe(snapshot);

    // Migrating a saved result again produces identical output (idempotent chain).
    const saved = JSON.parse(JSON.stringify(first.document)) as unknown;
    const reopened = migrateProjectDocument(saved, { dryRun: true });
    expect(reopened.document).toEqual(first.document);
    expect(JSON.stringify(reopened.document)).toBe(JSON.stringify(first.document));
  });

  it('refuses composition documents as outside the project migrator', () => {
    const input = fixture('composition-v2.json');
    const snapshot = JSON.stringify(input);
    let caught: unknown;
    try {
      migrateProjectDocument(input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProjectMigrationError);
    expect(caught).not.toBeInstanceOf(UnsupportedProjectVersionError);
    expect(caught).toMatchObject({ name: 'ProjectMigrationError', code: 'not-a-project' });
    expect((caught as Error).message).toMatch(
      /Composition documents are a separate experimental format/,
    );
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('rejects unknown and future schema versions with UnsupportedProjectVersionError', () => {
    for (const version of [0, -1, 3, 4, 999, 1e300]) {
      const input = { schemaVersion: version, name: 'Future' };
      const snapshot = JSON.stringify(input);
      let caught: unknown;
      try {
        migrateProjectDocument(input);
      } catch (error) {
        caught = error;
      }
      expect(caught, String(version)).toBeInstanceOf(UnsupportedProjectVersionError);
      expect(caught).toBeInstanceOf(ProjectMigrationError);
      expect(caught, String(version)).toMatchObject({
        name: 'UnsupportedProjectVersionError',
        code: 'unsupported-version',
        schemaVersion: version,
        documentKind: 'unknown',
      });
      const message = (caught as Error).message;
      expect(message, String(version)).toContain(`Unsupported schemaVersion ${version}`);
      expect(message, String(version)).toContain('browser projects (schemaVersion 1)');
      expect(message, String(version)).toContain('original document was left unchanged');
      expect(JSON.stringify(input), String(version)).toBe(snapshot);
    }
  });

  it('rejects malformed schemaVersion values as invalid documents, not version errors', () => {
    const inputs: unknown[] = [
      {},
      { schemaVersion: '1' },
      { schemaVersion: null },
      { schemaVersion: Number.NaN },
      { schemaVersion: Number.POSITIVE_INFINITY },
      { schemaVersion: Number.NEGATIVE_INFINITY },
      { schemaVersion: 1.5 },
      null,
      'project',
      ['project'],
    ];
    for (const input of inputs) {
      let caught: unknown;
      try {
        migrateProjectDocument(input);
      } catch (error) {
        caught = error;
      }
      expect(caught, JSON.stringify(input)).toBeInstanceOf(ProjectMigrationError);
      expect(caught, JSON.stringify(input)).not.toBeInstanceOf(UnsupportedProjectVersionError);
      expect(caught, JSON.stringify(input)).toMatchObject({
        name: 'ProjectMigrationError',
        code: 'invalid-document',
      });
    }
  });

  it('rejects conflicting or incomplete document markers before migration', () => {
    const markers: unknown[] = [
      { schemaVersion: 1, kind: 'desktop' },
      { schemaVersion: 2, kind: 'browser' },
      { schemaVersion: 2, kind: 'desktop', clips: [] },
      { schemaVersion: 2, clips: [], steps: [] },
      { schemaVersion: 2 },
    ];
    for (const input of markers) {
      expect(() => migrateProjectDocument(input), JSON.stringify(input)).toThrow(
        ProjectMigrationError,
      );
      try {
        migrateProjectDocument(input);
      } catch (error) {
        expect(error).toMatchObject({ code: 'invalid-document' });
      }
    }
  });

  it('fails malformed v1 and v2 projects without touching the source', () => {
    const badBrowser = deepFreeze({
      schemaVersion: 1,
      name: 'Malformed browser',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [],
    });
    const browserSnapshot = JSON.stringify(badBrowser);
    let browserError: unknown;
    try {
      migrateProjectDocument(badBrowser);
    } catch (error) {
      browserError = error;
    }
    expect(browserError).toBeInstanceOf(ProjectMigrationError);
    expect(browserError).toMatchObject({ code: 'invalid-document' });
    expect((browserError as Error).message).toMatch(
      /Invalid browser project \(schemaVersion 1\):.*steps/,
    );
    expect((browserError as ProjectMigrationError).cause).toBeDefined();
    expect(JSON.stringify(badBrowser)).toBe(browserSnapshot);

    const desktop = fixture('desktop-v2-minimal.journey.json');
    const steps = desktop.steps as Array<Record<string, unknown>>;
    const badDesktop = deepFreeze({
      ...desktop,
      steps: [{ ...steps[0], focus: { x: 1.2, y: 0, width: 0.4, height: 0.2 } }],
    });
    const desktopSnapshot = JSON.stringify(badDesktop);
    let desktopError: unknown;
    try {
      migrateProjectDocument(badDesktop);
    } catch (error) {
      desktopError = error;
    }
    expect(desktopError).toBeInstanceOf(ProjectMigrationError);
    expect(desktopError).toMatchObject({ code: 'invalid-document' });
    expect((desktopError as Error).message).toMatch(
      /Invalid desktop project \(schemaVersion 2\):.*focus/,
    );
    expect((desktopError as ProjectMigrationError).cause).toBeDefined();
    expect(JSON.stringify(badDesktop)).toBe(desktopSnapshot);

    // Repeating the failing call returns the same message (deterministic failure).
    expect(() => migrateProjectDocument(badDesktop)).toThrow((desktopError as Error).message);
  });

  it('exposes typed error codes for callers', () => {
    const plain = new ProjectMigrationError('invalid-document', 'bad');
    expect(plain).toBeInstanceOf(Error);
    expect(plain.name).toBe('ProjectMigrationError');
    expect(plain.code).toBe('invalid-document');

    const version = new UnsupportedProjectVersionError(7, 'unknown', 'future');
    expect(version).toBeInstanceOf(ProjectMigrationError);
    expect(version.name).toBe('UnsupportedProjectVersionError');
    expect(version.code).toBe('unsupported-version');
    expect(version.schemaVersion).toBe(7);
    expect(version.documentKind).toBe('unknown');
  });
});
