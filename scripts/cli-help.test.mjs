import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repository = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repository, 'apps/cli/dist/bin.js');
const reference = readFileSync(join(repository, 'docs/usage/cli-reference.md'), 'utf8');

function shape(flags) {
  const tokens = flags.trim().split(/\s+/);
  const names = tokens
    .filter((token) => /^--?[A-Za-z]/.test(token))
    .map((token) => token.replace(/,$/, ''))
    .sort();
  const arity = tokens.some((token) => token.startsWith('<'))
    ? 'required'
    : tokens.some((token) => token.startsWith('['))
      ? 'optional'
      : 'none';
  return `${names.join(' ')} (${arity})`;
}

function longName(flags) {
  return /--[A-Za-z0-9-]+/.exec(flags)?.[0] ?? flags.split(/\s+/)[0];
}

function sectionOptions(lines, start, level) {
  const options = new Map();
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = /^(#{2,3}) /.exec(line);
    if (heading && heading[1].length <= level) break;
    const row = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (row) options.set(longName(row[1]), shape(row[1]));
  }
  return options;
}

/** Options documented under the deepest heading that names this exact signature. */
function documentedOptions(signature) {
  const lines = reference.split(/\r?\n/);
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (
      /^(#{2,3}) /.test(line) &&
      [...line.matchAll(/`([^`]+)`/g)].some((match) => match[1].trim() === signature)
    ) {
      start = index;
    }
  }
  if (start < 0) return null;
  return sectionOptions(lines, start, /^(#{2,3})/.exec(lines[start])[1].length);
}

function documentedGlobalOptions() {
  const lines = reference.split(/\r?\n/);
  const start = lines.findIndex((line) => line === '## Global options');
  if (start < 0) return new Map();
  return sectionOptions(lines, start, 2);
}

function helpOptions(output, includeHelp = false) {
  const options = new Map();
  let inOptions = false;
  for (const line of output.split(/\r?\n/)) {
    if (/^Options:$/.test(line)) {
      inOptions = true;
      continue;
    }
    if (!inOptions) continue;
    if (/^\S/.test(line)) {
      inOptions = false;
      continue;
    }
    const match = /^\s{2}(\S.*?)\s{2,}\S/.exec(line);
    if (!match || !/^-\S/.test(match[1])) continue;
    const flags = match[1].trim();
    const name = longName(flags);
    if (!includeHelp && name === '--help') continue;
    options.set(name, shape(flags));
  }
  return options;
}

/** Commands listed in the built help, with [options] removed from their signatures. */
function listedCommands(output) {
  const commands = [];
  let inCommands = false;
  for (const line of output.split(/\r?\n/)) {
    if (/^Commands:$/.test(line)) {
      inCommands = true;
      continue;
    }
    if (!inCommands) continue;
    if (/^\S/.test(line)) {
      inCommands = false;
      continue;
    }
    const match = /^\s{2}(\S.*?)\s{2,}\S/.exec(line);
    if (!match) continue;
    const terms = match[1].trim().split(/\s+/);
    const name = terms[0];
    if (name === 'help') continue;
    commands.push({ name, args: terms.slice(1).filter((token) => token !== '[options]') });
  }
  return commands;
}

function runHelp(args) {
  return execFileSync(process.execPath, [bin, ...args, '--help'], { encoding: 'utf8' });
}

function discoverCommands(parentPath, output, found = []) {
  for (const { name, args } of listedCommands(output)) {
    const path = [...parentPath, name];
    const signature = [...path, ...args].join(' ');
    const help = runHelp(path);
    const children = listedCommands(help);
    found.push({
      signature,
      options: helpOptions(help),
      hasChildren: children.length > 0,
    });
    if (children.length > 0) discoverCommands(path, help, found);
  }
  return found;
}

describe('built CLI help coverage', () => {
  it('matches the built CLI help option list for global options and every command', () => {
    expect(existsSync(bin), 'run pnpm build before this test').toBe(true);
    const rootHelp = runHelp([]);
    expect(helpOptions(rootHelp, true)).toEqual(documentedGlobalOptions());
    const commands = discoverCommands([], rootHelp);
    expect(commands.length).toBeGreaterThan(10);
    for (const command of commands) {
      if (command.hasChildren) {
        expect(command.options, command.signature).toEqual(new Map());
        continue;
      }
      const documented = documentedOptions(command.signature);
      expect(documented, command.signature).not.toBeNull();
      expect(command.options, command.signature).toEqual(documented);
    }
  }, 120_000);
});
