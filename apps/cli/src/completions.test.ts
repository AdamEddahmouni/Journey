import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCompletionModel, generateCompletion, parseCompletionShell } from './completions.js';
import { createProgram } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-completions-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

const hasBash = spawnSync('bash', ['-c', 'true'], { stdio: 'ignore' }).status === 0;

describe('shell completion scripts', () => {
  it('parses supported shells and rejects others', () => {
    expect(parseCompletionShell('BASH')).toBe('bash');
    expect(parseCompletionShell(' zsh ')).toBe('zsh');
    expect(() => parseCompletionShell('powershell')).toThrow(/Use bash, zsh or fish/);
  });

  it('builds a model from the live command tree with flags and subcommands', () => {
    const model = buildCompletionModel(createProgram());
    const names = model.commands.map((command) => command.name);
    expect(names).toEqual(
      expect.arrayContaining(['record', 'compose', 'session', 'completions', 'demo']),
    );
    const demo = model.commands.find((command) => command.name === 'demo');
    expect(demo?.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(['--port', '--no-open']),
    );
    const record = model.commands.find((command) => command.name === 'record');
    expect(record?.options.some((option) => option.long === '--out' && option.takesValue)).toBe(
      true,
    );
    const session = model.commands.find((command) => command.name === 'session');
    expect(session?.subcommands.map((command) => command.name)).toEqual(
      expect.arrayContaining(['save', 'project', 'clear']),
    );
  });

  it('generates syntactically valid bash completion', () => {
    const script = generateCompletion('bash', buildCompletionModel(createProgram()));
    expect(script).toContain('complete -F _journey_completions journey');
    expect(script).toContain('session)');
    expect(script).toContain('project)');
    expect(script).toContain('--out');
    expect(script).toContain('completions)');
    if (hasBash) {
      const check = spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' });
      expect(check.stderr).toBe('');
      expect(check.status).toBe(0);
    }
  });

  it('generates zsh completion with commands, subcommands and options', () => {
    const script = generateCompletion('zsh', buildCompletionModel(createProgram()));
    expect(script.startsWith('#compdef journey\n')).toBe(true);
    expect(script).toContain("_describe 'command' commands");
    expect(script).toContain("'save' 'project' 'clear'");
    expect(script).toContain("'--out' '-o'");
  });

  it('generates fish completion with scoped conditions', () => {
    const script = generateCompletion('fish', buildCompletionModel(createProgram()));
    expect(script).toContain(
      'complete -c journey -n "__fish_seen_subcommand_from record" -l theme -r',
    );
    expect(script).toContain(
      '__fish_seen_subcommand_from session; and not __fish_seen_subcommand_from save project clear',
    );
    expect(script).toContain(
      'complete -c journey -n "__fish_seen_subcommand_from session; and __fish_seen_subcommand_from project" -l recording',
    );
    expect(script).not.toContain('complete -c journey -n "__fish_use_subcommand" -f\n');
    const rootCompletions = script
      .split('\n')
      .filter((line) => line.startsWith('complete -c journey -n "__fish_use_subcommand" -f -a '));
    expect(rootCompletions).toHaveLength(buildCompletionModel(createProgram()).commands.length);
    expect(new Set(rootCompletions).size).toBe(rootCompletions.length);
  });
});

describe('journey completions CLI', () => {
  it('prints a script to stdout', async () => {
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    await createProgram().parseAsync(['node', 'journey', 'completions', 'fish']);
    expect(writes.join('')).toContain('# fish completion for journey');
  });

  it('writes a script to a file and reports the output', async () => {
    const root = tempDir();
    const output = join(root, 'nested', 'journey.bash');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'journey', 'completions', 'bash', '--out', output]);
    expect(readFileSync(output, 'utf8')).toContain('complete -F _journey_completions journey');
    expect(log.mock.calls.flat().join('\n')).toContain(`Wrote bash completion script to ${output}`);
  });

  it('rejects an unknown shell', async () => {
    await expect(
      createProgram().parseAsync(['node', 'journey', 'completions', 'tcsh']),
    ).rejects.toThrow(/Unsupported shell "tcsh"/);
  });

  it('requires --out in CI mode so stdout stays one JSON document', async () => {
    await expect(
      createProgram().parseAsync(['node', 'journey', 'completions', 'bash', '--ci']),
    ).rejects.toThrow(/Use --out <file>/);
  });
});
