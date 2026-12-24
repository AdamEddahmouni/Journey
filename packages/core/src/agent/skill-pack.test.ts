import { describe, expect, it } from 'vitest';
import type { AgentTask } from '@journey/protocol';
import {
  SKILL_PACK_VERSION,
  installSkillPack,
  loadSkillPack,
  resolvePackPolicy,
  skillPackManifestSchema,
  type PackInstaller,
  type SkillPackFiles,
  type SkillPackManifest,
} from './skill-pack.js';

const createdAt = '2026-12-22T10:00:00.000Z';

/** The smallest valid agent task document, named as the manifest entry is. */
function makeTask(name: string, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    schemaVersion: 1,
    kind: 'agent.task',
    id: 'task-1',
    name,
    createdAt,
    platform: 'windows',
    inputs: [],
    steps: [{ action: { kind: 'window', id: 'a1', operation: 'focus', app: 'notepad.exe' } }],
    ...overrides,
  };
}

/** A manifest as it would arrive from disk: unknown until validated. */
function makeManifest(overrides: Record<string, unknown> = {}): unknown {
  return {
    schemaVersion: SKILL_PACK_VERSION,
    name: 'form-filler',
    version: '1.2.0',
    description: 'Fills a form in any app',
    tasks: [{ name: 'fill-form', file: 'tasks/fill-form.json' }],
    ...overrides,
  };
}

function memoryFiles(entries: Record<string, string>): SkillPackFiles & {
  read(path: string): string;
} {
  const files = new Map(Object.entries(entries));
  return {
    has: (path) => files.has(path),
    read: (path) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`No such file: ${path}`);
      return content;
    },
  };
}

interface RecordingInstaller extends PackInstaller {
  writes: Array<{ path: string; content: string }>;
}

/** An in-memory installer that records every write it accepts. */
function memoryInstaller(existing: string[] = []): RecordingInstaller {
  const files = new Map(existing.map((path) => [path, 'existing'] as const));
  const writes: Array<{ path: string; content: string }> = [];
  return {
    writes,
    write(path, content) {
      files.set(path, content);
      writes.push({ path, content });
    },
    list: () => [...files.keys()],
  };
}

function parsedManifest(overrides: Record<string, unknown> = {}): SkillPackManifest {
  return skillPackManifestSchema.parse(makeManifest(overrides));
}

describe('skillPackManifestSchema', () => {
  it('round trips a manifest, keeping optional prompts and policy', () => {
    const source = makeManifest({
      prompts: ['Be careful with passwords.'],
      policy: [{ risk: 'consequential', decision: 'deny' }],
    });
    const manifest = skillPackManifestSchema.parse(source);
    expect(manifest).toMatchObject({
      schemaVersion: SKILL_PACK_VERSION,
      name: 'form-filler',
      version: '1.2.0',
      prompts: ['Be careful with passwords.'],
      policy: [{ risk: 'consequential', decision: 'deny' }],
    });
    expect(skillPackManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it('rejects a bad pack name', () => {
    for (const name of ['A', '9lives', 'has space', 'under_score', 'x'.repeat(41)]) {
      expect(() => skillPackManifestSchema.parse(makeManifest({ name }))).toThrow();
    }
  });

  it('rejects a bad version and an oversized description', () => {
    expect(() => skillPackManifestSchema.parse(makeManifest({ version: '1.2' }))).toThrow();
    expect(() =>
      skillPackManifestSchema.parse(makeManifest({ description: 'x'.repeat(201) })),
    ).toThrow();
  });

  it('rejects duplicate task names', () => {
    expect(() =>
      skillPackManifestSchema.parse(
        makeManifest({
          tasks: [
            { name: 'fill-form', file: 'a.json' },
            { name: 'fill-form', file: 'b.json' },
          ],
        }),
      ),
    ).toThrow(/Duplicate task name/);
  });

  it('rejects a task file path that climbs out with ".."', () => {
    for (const file of ['../escape.json', 'tasks/../../escape.json', '..\\escape.json']) {
      expect(() =>
        skillPackManifestSchema.parse(makeManifest({ tasks: [{ name: 'escape', file }] })),
      ).toThrow(/relative path/);
    }
  });

  it('rejects an absolute task file path', () => {
    for (const file of ['/etc/passwd', 'C:\\Windows\\evil.json']) {
      expect(() =>
        skillPackManifestSchema.parse(makeManifest({ tasks: [{ name: 'absolute', file }] })),
      ).toThrow(/relative path/);
    }
  });
});

describe('loadSkillPack', () => {
  it('loads and validates every task the manifest names', () => {
    const files = memoryFiles({
      'tasks/fill-form.json': JSON.stringify(makeTask('fill-form')),
      'tasks/submit-form.json': JSON.stringify(makeTask('submit-form')),
    });
    const result = loadSkillPack({
      manifest: makeManifest({
        tasks: [
          { name: 'fill-form', file: 'tasks/fill-form.json' },
          { name: 'submit-form', file: 'tasks/submit-form.json' },
        ],
      }),
      files,
      read: files.read,
    });
    expect(result.manifest.name).toBe('form-filler');
    expect(result.tasks.map((task) => task.name)).toEqual(['fill-form', 'submit-form']);
  });

  it('throws for a task file the pack does not ship', () => {
    const files = memoryFiles({});
    expect(() => loadSkillPack({ manifest: makeManifest(), files, read: files.read })).toThrow(
      /missing task file "tasks\/fill-form.json"/,
    );
  });

  it('throws when a task name does not match its manifest entry', () => {
    const files = memoryFiles({
      'tasks/fill-form.json': JSON.stringify(makeTask('some-other-task')),
    });
    expect(() => loadSkillPack({ manifest: makeManifest(), files, read: files.read })).toThrow(
      /named "some-other-task" but the manifest entry is "fill-form"/,
    );
  });

  it('throws when a task file is not valid JSON', () => {
    const files = memoryFiles({ 'tasks/fill-form.json': 'not json' });
    expect(() => loadSkillPack({ manifest: makeManifest(), files, read: files.read })).toThrow(
      /not valid JSON/,
    );
  });

  it('throws when a task document fails the protocol schema', () => {
    const files = memoryFiles({
      'tasks/fill-form.json': JSON.stringify({ ...makeTask('fill-form'), steps: [] }),
    });
    expect(() => loadSkillPack({ manifest: makeManifest(), files, read: files.read })).toThrow(
      /not a valid agent task/,
    );
  });

  it('throws for an invalid manifest before touching any file', () => {
    const files = memoryFiles({});
    expect(() =>
      loadSkillPack({ manifest: makeManifest({ name: 'Bad Name' }), files, read: files.read }),
    ).toThrow(/Invalid skill pack manifest/);
  });
});

describe('installSkillPack', () => {
  it('writes nothing when trust declines', async () => {
    const installer = memoryInstaller();
    const result = await installSkillPack({
      manifest: parsedManifest(),
      contents: new Map([['tasks/fill-form.json', '{}']]),
      installer,
      trust: async () => false,
    });
    expect(result).toEqual({ installed: [], declined: true });
    expect(installer.writes).toEqual([]);
    expect(installer.list()).toEqual([]);
  });

  it('writes the namespaced paths when trust accepts', async () => {
    const installer = memoryInstaller();
    const result = await installSkillPack({
      manifest: parsedManifest(),
      contents: new Map([
        ['tasks/fill-form.json', '{"schemaVersion":1}'],
        ['prompts/system.md', 'Be nice.'],
      ]),
      installer,
      trust: async () => true,
    });
    expect(result).toEqual({
      installed: [
        'skills/form-filler/1.2.0/tasks/fill-form.json',
        'skills/form-filler/1.2.0/prompts/system.md',
      ],
      declined: false,
    });
    expect(installer.writes).toEqual([
      { path: 'skills/form-filler/1.2.0/tasks/fill-form.json', content: '{"schemaVersion":1}' },
      { path: 'skills/form-filler/1.2.0/prompts/system.md', content: 'Be nice.' },
    ]);
  });

  it('honours a custom root', async () => {
    const installer = memoryInstaller();
    const result = await installSkillPack({
      manifest: parsedManifest(),
      contents: new Map([['tasks/fill-form.json', '{}']]),
      installer,
      trust: async () => true,
      root: 'packs',
    });
    expect(result.installed).toEqual(['packs/form-filler/1.2.0/tasks/fill-form.json']);
  });

  it('refuses when a target already exists, before writing anything', async () => {
    const taken = 'skills/form-filler/1.2.0/tasks/fill-form.json';
    const installer = memoryInstaller([taken]);
    await expect(
      installSkillPack({
        manifest: parsedManifest(),
        contents: new Map([
          ['prompts/system.md', 'Be nice.'],
          ['tasks/fill-form.json', '{}'],
        ]),
        installer,
        trust: async () => true,
      }),
    ).rejects.toThrow(/Refusing to overwrite existing file/);
    expect(installer.writes).toEqual([]);
  });

  it('refuses contents that would escape the pack directory', async () => {
    const installer = memoryInstaller();
    await expect(
      installSkillPack({
        manifest: parsedManifest(),
        contents: new Map([['../escape.json', '{}']]),
        installer,
        trust: async () => true,
      }),
    ).rejects.toThrow(/relative path/);
    expect(installer.writes).toEqual([]);
  });
});

describe('resolvePackPolicy', () => {
  it('keeps a deny and never invents a looser rule', () => {
    const decisions = [
      { risk: 'consequential', decision: 'deny' },
      { risk: 'reversible', decision: 'confirm' },
      { risk: 'navigate', decision: 'allow' },
    ] as const;
    expect(resolvePackPolicy([...decisions])).toEqual([
      { risk: 'consequential', decision: 'deny' },
      { risk: 'reversible', decision: 'confirm' },
      { risk: 'navigate', decision: 'allow' },
    ]);
  });

  it('keeps "allow" as the floor, because the runtime policy still confirms', () => {
    expect(resolvePackPolicy([{ risk: 'consequential', decision: 'allow' }])).toEqual([
      { risk: 'consequential', decision: 'allow' },
    ]);
  });

  it('keeps the strictest decision when a risk is repeated', () => {
    expect(
      resolvePackPolicy([
        { risk: 'consequential', decision: 'allow' },
        { risk: 'consequential', decision: 'deny' },
        { risk: 'consequential', decision: 'confirm' },
        { risk: 'observe', decision: 'allow' },
      ]),
    ).toEqual([
      { risk: 'consequential', decision: 'deny' },
      { risk: 'observe', decision: 'allow' },
    ]);
  });

  it('returns nothing for a pack with no policy fragments', () => {
    expect(resolvePackPolicy([])).toEqual([]);
  });
});
