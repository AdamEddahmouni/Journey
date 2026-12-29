import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  anyProjectSchema,
  desktopProjectSchema,
  inspectProjectDocument,
  projectSchema,
  safeParseAnyProject,
} from './index.js';

interface EdgeCase {
  id: string;
  file: string;
  document: 'browser' | 'desktop';
  category: string;
  expect: 'accept' | 'reject';
  note?: string;
}

interface EdgeManifest {
  schemaVersion: number;
  description: string;
  cases: EdgeCase[];
}

const edgesDir = new URL('../fixtures/edge-cases/', import.meta.url);

function readJson(path: URL | string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

const manifest = readJson(new URL('manifest.json', edgesDir)) as EdgeManifest;

function baseBrowser(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: 'Programmatic edge project',
    target: { url: 'http://localhost:3000' },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
      { id: 'step-002', action: 'wait', durationMs: 100 },
    ],
    ...over,
  };
}

function baseDesktop(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    kind: 'desktop',
    name: 'Programmatic desktop edge project',
    target: { platform: 'windows', app: 'notepad.exe', viewport: { width: 1280, height: 720 } },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      {
        id: 'a1',
        action: 'desktop',
        desktop: { kind: 'window', id: 'a1', operation: 'launch', app: 'notepad.exe' },
        atMs: 0,
        holdMs: 800,
      },
    ],
    ...over,
  };
}

describe('persisted schema edge-case corpus (Q4)', () => {
  it('has a versioned manifest and lists every fixture file exactly once', () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.cases.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    const files = readdirSync(edgesDir).filter(
      (name) => name.endsWith('.json') && name !== 'manifest.json',
    );
    for (const entry of manifest.cases) {
      expect(ids.has(entry.id), `duplicate id ${entry.id}`).toBe(false);
      ids.add(entry.id);
      expect(entry.file, entry.id).toBe(`${entry.id}.json`);
      expect(['accept', 'reject'], entry.id).toContain(entry.expect);
      expect(['browser', 'desktop'], entry.id).toContain(entry.document);
    }
    expect([...files].sort()).toEqual(manifest.cases.map((entry) => entry.file).sort());
  });

  it.each(manifest.cases.map((entry) => [entry.id, entry] as const))(
    '%s (%s, %s)',
    (_id, entry) => {
      const raw = readFileSync(new URL(entry.file, edgesDir), 'utf8');
      const document = JSON.parse(raw) as unknown;
      const schema = entry.document === 'browser' ? projectSchema : desktopProjectSchema;

      const result = schema.safeParse(document);
      expect(result.success, `${entry.id}: expected schema ${entry.expect}`).toBe(
        entry.expect === 'accept',
      );

      // `anyProjectSchema` is a union of the same two schemas, so it agrees.
      expect(anyProjectSchema.safeParse(document).success, entry.id).toBe(result.success);

      if (entry.expect === 'reject') {
        expect(result.success, entry.id).toBe(false);
        if (!result.success) {
          expect(result.error.issues.length, entry.id).toBeGreaterThan(0);
          for (const issue of result.error.issues) {
            expect(issue.message.trim().length, entry.id).toBeGreaterThan(0);
          }
        }
      } else if (result.success) {
        // Accepted documents survive save, reopen and re-save without drift.
        const saved = `${JSON.stringify(result.data, null, 2)}\n`;
        const reopened = schema.safeParse(JSON.parse(saved) as unknown);
        expect(reopened.success, entry.id).toBe(true);
        if (reopened.success) {
          expect(reopened.data, entry.id).toEqual(result.data);
          expect(`${JSON.stringify(reopened.data, null, 2)}\n`, entry.id).toBe(saved);
        }
      }
    },
  );

  it('records duplicate step ids as a semantic, not structural, conflict', () => {
    const browser = readJson(new URL('duplicate-step-ids.json', edgesDir)) as {
      steps: Array<{ id: string }>;
    };
    const parsedBrowser = projectSchema.parse(browser);
    const browserIds = parsedBrowser.steps.map((step) => step.id);
    expect(new Set(browserIds).size).toBeLessThan(browserIds.length);
    // The matching semantic rule is covered in packages/core/src/validation.
    expect(new Set(browserIds).size).toBe(2);

    const desktop = readJson(new URL('duplicate-desktop-step-ids.json', edgesDir)) as {
      steps: Array<{ id: string }>;
    };
    const parsedDesktop = desktopProjectSchema.parse(desktop);
    const desktopIds = parsedDesktop.steps.map((step) => step.id);
    expect(new Set(desktopIds).size).toBe(1);
  });

  it('rejects conflicting desktop and composition markers before schema parsing', () => {
    const document = readJson(
      new URL('conflicting-desktop-and-composition-markers.json', edgesDir),
    ) as unknown;
    // The desktop schema strips unknown fields, so structural parsing alone would accept it.
    expect(desktopProjectSchema.safeParse(document).success).toBe(true);
    // Inspection is the boundary that catches the conflict.
    const inspection = inspectProjectDocument(document);
    expect(inspection).toMatchObject({ kind: 'unknown', supported: false, project: false });
    expect(inspection.reason).toMatch(/Conflicting document markers/);
  });
});

describe('non-finite values and hostile inputs (Q4)', () => {
  const nonFinite = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

  it.each(nonFinite)('rejects %s in every numeric field', (value) => {
    const wait = baseBrowser({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
        { id: 'step-002', action: 'wait', durationMs: value },
      ],
    });
    expect(projectSchema.safeParse(wait).success).toBe(false);

    const width = baseBrowser({
      presentation: { width: value, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    });
    expect(projectSchema.safeParse(width).success).toBe(false);

    const fps = baseBrowser({
      presentation: { width: 1920, height: 1080, fps: value, theme: 'dark', motion: 'smooth' },
    });
    expect(projectSchema.safeParse(fps).success).toBe(false);

    const keyframe = baseBrowser({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Go' },
          motion: { keyframes: [{ atMs: 0, zoom: value }] },
        },
      ],
    });
    expect(projectSchema.safeParse(keyframe).success).toBe(false);

    const desktopAt = baseDesktop({
      steps: [{ ...(baseDesktop().steps as Array<Record<string, unknown>>)[0], atMs: value }],
    });
    expect(desktopProjectSchema.safeParse(desktopAt).success).toBe(false);

    const scrollOffset = baseBrowser({
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
        {
          id: 'step-002',
          action: 'scroll',
          target: { strategy: 'heading', name: 'Features' },
          offsetY: value,
        },
      ],
    });
    expect(projectSchema.safeParse(scrollOffset).success).toBe(false);
  });

  it('rejects wrong JS types without throwing', () => {
    const cases: unknown[] = [
      BigInt(10),
      Number.MAX_SAFE_INTEGER * 1000,
      null,
      undefined,
      {},
      [],
      true,
      '100',
    ];
    for (const value of cases) {
      const document = baseBrowser({
        steps: [
          { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
          { id: 'step-002', action: 'wait', durationMs: value },
        ],
      });
      let result: ReturnType<typeof safeParseAnyProject> | undefined;
      expect(() => {
        result = safeParseAnyProject(document);
      }, String(value)).not.toThrow();
      expect(result?.success, String(value)).toBe(false);
    }
  });

  it('bounds oversized inputs without throwing', () => {
    const oversizedName = baseBrowser({ name: 'x'.repeat(1_000_000) });
    expect(projectSchema.safeParse(oversizedName).success).toBe(false);

    const hugePayload = {
      ...baseBrowser(),
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
        {
          id: 'step-002',
          action: 'type',
          target: { strategy: 'label', name: 'Note' },
          text: 'y'.repeat(200_000),
        },
      ],
    };
    expect(projectSchema.safeParse(hugePayload).success).toBe(false);
  });

  it('accepts and preserves Unicode text without normalizing it', () => {
    const composed = baseBrowser({
      name: 'Café 🚀 演示',
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
        {
          id: 'step-002',
          action: 'type',
          target: { strategy: 'label', name: 'الاسم الكامل' },
          text: 'Zoë 𐍈 日本語',
        },
      ],
    });
    const decomposed = baseBrowser({ name: 'Cafe\u0301 🚀 演示' });
    const parsedComposed = projectSchema.parse(composed);
    const parsedDecomposed = projectSchema.parse(decomposed);
    expect(parsedComposed.name).toBe('Café 🚀 演示');
    expect(parsedDecomposed.name).toBe('Cafe\u0301 🚀 演示');
    // The schema validates but never rewrites text (NFC and NFD stay distinct).
    expect(parsedComposed.name).not.toBe(parsedDecomposed.name);
    expect(parsedComposed.name.normalize('NFC')).toBe(parsedDecomposed.name.normalize('NFC'));
    const normalized = projectSchema.parse(JSON.parse(JSON.stringify(parsedComposed)) as unknown);
    expect(normalized).toEqual(parsedComposed);
  });

  it('keeps the schema module free of Node-only imports for browser bundles', () => {
    // Source-level guard: the protocol entry point bundled by Studio must not reach node:*.
    const indexSource = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    const documentsSource = readFileSync(new URL('./documents.ts', import.meta.url), 'utf8');
    const migrationsSource = readFileSync(new URL('./migrations.ts', import.meta.url), 'utf8');
    for (const source of [indexSource, documentsSource, migrationsSource]) {
      expect(source).not.toMatch(/from ['"]node:/);
    }
  });
});
