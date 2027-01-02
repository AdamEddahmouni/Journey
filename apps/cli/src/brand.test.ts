import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProject } from '@journey/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerBrandCommands } from './brand.js';
import { CliUsageError, createRuntime, type CliRuntime } from './ci.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC';
const PNG_URL = `data:image/png;base64,${PNG_BASE64}`;

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-brand-'));
  dirs.push(dir);
  return dir;
}

function writeProject(root: string): string {
  const path = join(root, 'demo.journey.json');
  writeFileSync(
    path,
    JSON.stringify(
      {
        schemaVersion: 1,
        name: 'Atlas walkthrough',
        target: { url: 'http://localhost:3000' },
        presentation: {
          width: 1920,
          height: 1080,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
        },
        steps: [
          { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
          { id: 'step-002', action: 'wait', durationMs: 100 },
        ],
      },
      null,
      2,
    ),
  );
  return path;
}

function testProgram(runtime: CliRuntime = createRuntime(() => false)): Command {
  const program = new Command();
  registerBrandCommands(program, runtime);
  return program;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe('journey brand import', () => {
  it('imports manual values into a project and preserves its steps', async () => {
    const root = tempDir();
    const projectFile = writeProject(root);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await testProgram().parseAsync([
      'node',
      'journey',
      'brand',
      'import',
      'manual',
      '--project',
      projectFile,
      '--name',
      'Atlas Studio',
      '--accent',
      '#38BDF8',
      '--font',
      'serif',
      '--logo-text',
      'Atlas',
      '--rights-holder',
      'Atlas Studio',
      '--rights-confirmed',
    ]);
    const updated = parseProject(JSON.parse(readFileSync(projectFile, 'utf8')));
    expect(updated.presentation.brand).toEqual({
      name: 'Atlas Studio',
      accent: '#38bdf8',
      font: 'serif',
      logo: { text: 'Atlas' },
    });
    expect(updated.steps).toHaveLength(2);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('Imported brand from manual');
    expect(output).toContain('Accent: #38bdf8');
    expect(output).not.toContain('Confirm that you have the right');
  });

  it('imports a JSON profile to a separate output file and reports the rights reminder', async () => {
    const root = tempDir();
    const projectFile = writeProject(root);
    const profileFile = join(root, 'profile.json');
    writeFileSync(
      profileFile,
      JSON.stringify({
        schemaVersion: 1,
        name: 'Atlas',
        accent: '#123456',
        font: 'mono',
        logo: { image: PNG_URL },
      }),
    );
    const outFile = join(root, 'nested', 'branded.journey.json');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await testProgram().parseAsync([
      'node',
      'journey',
      'brand',
      'import',
      profileFile,
      '--project',
      projectFile,
      '--out',
      outFile,
    ]);
    const updated = parseProject(JSON.parse(readFileSync(outFile, 'utf8')));
    expect(updated.presentation.brand).toEqual({
      name: 'Atlas',
      accent: '#123456',
      font: 'mono',
      logo: { image: PNG_URL },
    });
    expect(
      parseProject(JSON.parse(readFileSync(projectFile, 'utf8'))).presentation.brand,
    ).toBeUndefined();
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('Confirm that you have the right to use this brand mark');
    expect(output).toContain('embedded image');
  });

  it('reads logo image files and applies overrides over imported values', async () => {
    const root = tempDir();
    const projectFile = writeProject(root);
    const logoFile = join(root, 'logo.png');
    writeFileSync(logoFile, Buffer.from(PNG_BASE64, 'base64'));
    const profileFile = join(root, 'profile.json');
    writeFileSync(
      profileFile,
      JSON.stringify({
        name: 'Base',
        accent: '#111111',
        font: 'system',
        rights: { confirmed: true, holder: 'Base' },
      }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await testProgram().parseAsync([
      'node',
      'journey',
      'brand',
      'import',
      profileFile,
      '--project',
      projectFile,
      '--logo-image',
      logoFile,
      '--accent',
      '#ff8800',
      '--rights-confirmed',
    ]);
    const updated = parseProject(JSON.parse(readFileSync(projectFile, 'utf8')));
    expect(updated.presentation.brand).toEqual({
      name: 'Base',
      accent: '#ff8800',
      font: 'system',
      logo: { image: PNG_URL },
    });
    expect(log.mock.calls.flat().join('\n')).not.toContain('rights holder');
  });

  it('prints a machine-readable report with --json', async () => {
    const root = tempDir();
    const projectFile = writeProject(root);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await testProgram().parseAsync([
      'node',
      'journey',
      'brand',
      'import',
      'manual',
      '--project',
      projectFile,
      '--name',
      'JSON Brand',
      '--accent',
      '#abcdef',
      '--json',
    ]);
    const report = JSON.parse(log.mock.calls.flat().join('\n')) as {
      project: string;
      source: { kind: string; label: string };
      brand: { name: string; accent: string };
      rights: { confirmed: boolean; holder: string | null };
      warnings: string[];
      rightsReminder: string;
    };
    expect(report.project).toBe(projectFile);
    expect(report.source).toEqual({ kind: 'manual', label: 'manual' });
    expect(report.brand).toEqual({ name: 'JSON Brand', accent: '#abcdef' });
    expect(report.rights).toEqual({ confirmed: false, holder: null });
    expect(report.warnings).toContain(
      'Confirm that you have the right to use this brand mark before recording or publishing.',
    );
    expect(report.rightsReminder).toContain('Confirm that you have the right');
  });

  it('writes one JSON envelope in CI mode', async () => {
    const root = tempDir();
    const projectFile = writeProject(root);
    const writes: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    await testProgram(createRuntime(() => true)).parseAsync([
      'node',
      'journey',
      'brand',
      'import',
      'manual',
      '--project',
      projectFile,
      '--name',
      'CI Brand',
    ]);
    const document = JSON.parse(writes.join('')) as {
      command: string;
      ok: boolean;
      result: { brand: { name: string } };
    };
    expect(document.command).toBe('brand import');
    expect(document.ok).toBe(true);
    expect(document.result.brand.name).toBe('CI Brand');
    expect(stdout).toBeDefined();
    expect(stderr).toBeDefined();
  });

  it('rejects missing projects, manual imports without values, bad sources and invalid logos', async () => {
    const root = tempDir();
    const projectFile = writeProject(root);
    await expect(
      testProgram().parseAsync([
        'node',
        'journey',
        'brand',
        'import',
        'manual',
        '--project',
        join(root, 'missing.journey.json'),
        '--name',
        'Atlas',
      ]),
    ).rejects.toThrow(/Project file not found/);

    await expect(
      testProgram().parseAsync([
        'node',
        'journey',
        'brand',
        'import',
        'manual',
        '--project',
        projectFile,
      ]),
    ).rejects.toThrow(CliUsageError);

    await expect(
      testProgram().parseAsync([
        'node',
        'journey',
        'brand',
        'import',
        'ftp://example.test/brand',
        '--project',
        projectFile,
      ]),
    ).rejects.toThrow(/http\(s\)/);

    const svgFile = join(root, 'logo.svg');
    writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await expect(
      testProgram().parseAsync([
        'node',
        'journey',
        'brand',
        'import',
        'manual',
        '--project',
        projectFile,
        '--logo-image',
        svgFile,
      ]),
    ).rejects.toThrow(/PNG, JPEG or WebP/);

    await expect(
      testProgram().parseAsync([
        'node',
        'journey',
        'brand',
        'import',
        'manual',
        '--project',
        projectFile,
        '--accent',
        'blue',
      ]),
    ).rejects.toThrow(/six-digit hex/);
  });
});
