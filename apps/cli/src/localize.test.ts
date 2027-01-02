import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime } from './ci.js';
import {
  parseCaptionMapping,
  parseCaptionMappings,
  readLocalizationProject,
  registerLocalizeCommand,
} from './localize.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-localize-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function commandProgram(): Command {
  const program = new Command().name('journey').exitOverride();
  registerLocalizeCommand(
    program,
    createRuntime(() => true),
  );
  return program;
}

describe('localize option parsing', () => {
  it('normalizes caption mappings and rejects malformed or unknown locales', () => {
    expect(parseCaptionMapping('fr_fr=translations/fr.json')).toEqual({
      locale: 'fr-FR',
      file: 'translations/fr.json',
    });
    expect(() => parseCaptionMapping('fr')).toThrow(/<locale>=<file>/);
    expect(() => parseCaptionMapping('=fr.json')).toThrow(/<locale>=<file>/);
    expect(() => parseCaptionMapping('bad locale=fr.json')).toThrow(/Invalid locale/);
    expect(parseCaptionMappings(['fr_fr=fr.json'], ['en', 'fr-FR'])).toEqual(
      new Map([['fr-FR', 'fr.json']]),
    );
    expect(() => parseCaptionMappings(['de=de.json'], ['en'])).toThrow(
      /not in the requested locale list/,
    );
    expect(() => parseCaptionMappings(['fr_fr=a.json', 'fr-FR=b.json'], ['fr-FR'])).toThrow(
      /Duplicate caption mapping/,
    );
  });

  it('reads only valid browser v1 projects', () => {
    const root = tempDir();
    const valid = join(root, 'valid.json');
    writeFileSync(
      valid,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Valid',
        target: { url: 'https://example.test/' },
        presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [{ id: 's1', action: 'navigate', url: 'https://example.test/' }],
      }),
    );
    expect(readLocalizationProject(valid).name).toBe('Valid');
    expect(() => readLocalizationProject(join(root, 'missing.json'))).toThrow(/not found/);
    const invalidJson = join(root, 'invalid.json');
    writeFileSync(invalidJson, '{');
    expect(() => readLocalizationProject(invalidJson)).toThrow(/not valid JSON/);
    const invalid = join(root, 'invalid-project.json');
    writeFileSync(invalid, JSON.stringify({ schemaVersion: 1, name: 'Missing fields' }));
    expect(() => readLocalizationProject(invalid)).toThrow(/Invalid project/);
  });

  it('fails validation before starting a browser', async () => {
    const root = tempDir();
    const program = commandProgram();
    await expect(
      program.parseAsync([
        'node',
        'journey',
        'localize',
        join(root, 'missing.json'),
        '--locales',
        'en',
      ]),
    ).rejects.toThrow(/Project file not found/);
    await expect(
      commandProgram().parseAsync([
        'node',
        'journey',
        'localize',
        join(root, 'missing.json'),
        '--locales',
        'en',
        '--captions',
        'fr=fr.json',
      ]),
    ).rejects.toThrow(/not in the requested locale list/);
    await expect(
      commandProgram().parseAsync([
        'node',
        'journey',
        'localize',
        join(root, 'missing.json'),
        '--locales',
        'en,EN',
      ]),
    ).rejects.toThrow(/Duplicate locale/);
    await expect(
      commandProgram().parseAsync([
        'node',
        'journey',
        'localize',
        join(root, 'missing.json'),
        '--locales',
        'en',
        '--captions',
        'en=missing-fr.json',
      ]),
    ).rejects.toThrow(/Caption translation file not found/);
  });
});
