/**
 * Shell completion scripts generated from the live Commander command tree.
 *
 * Generation reads the same command and option definitions that Commander
 * parses, so completions cannot drift into a separate hand-maintained list.
 * Only command names, option flags and descriptions are emitted; no runtime
 * state is touched.
 */

import type { Command } from 'commander';

export type CompletionShell = 'bash' | 'zsh' | 'fish';

export interface CompletionOption {
  long?: string;
  short?: string;
  takesValue: boolean;
  description: string;
}

export interface CompletionCommand {
  name: string;
  description: string;
  options: CompletionOption[];
  subcommands: CompletionCommand[];
}

export interface CompletionModel {
  options: CompletionOption[];
  commands: CompletionCommand[];
}

export function parseCompletionShell(value: string): CompletionShell {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'bash' || normalized === 'zsh' || normalized === 'fish') {
    return normalized;
  }
  throw new Error(`Unsupported shell "${value}". Use bash, zsh or fish.`);
}

function flagsOf(option: { flags: string }): { long?: string; short?: string } {
  const tokens = option.flags.split(/[ ,|]+/).filter((token) => token.startsWith('-'));
  const long = tokens.find((token) => token.startsWith('--'));
  const short = tokens.find(
    (token) => token.startsWith('-') && !token.startsWith('--') && token.length === 2,
  );
  return { ...(long ? { long } : {}), ...(short ? { short } : {}) };
}

/** Linear scan for `[...]` or `<...>` placeholders without a backtracking regex. */
function takesValue(flags: string): boolean {
  const angleOpen = flags.indexOf('<');
  if (angleOpen !== -1 && flags.indexOf('>', angleOpen + 1) !== -1) return true;
  const bracketOpen = flags.indexOf('[');
  return bracketOpen !== -1 && flags.indexOf(']', bracketOpen + 1) !== -1;
}

function toOption(option: { flags: string; description?: string }): CompletionOption {
  return {
    ...flagsOf(option),
    takesValue: takesValue(option.flags),
    description: option.description ?? '',
  };
}

function addHelp(options: CompletionOption[], includeVersion: boolean): CompletionOption[] {
  const merged = [...options];
  if (!merged.some((option) => option.long === '--help' || option.short === '-h')) {
    merged.push({ long: '--help', short: '-h', takesValue: false, description: 'Display help' });
  }
  if (
    includeVersion &&
    !merged.some((option) => option.long === '--version' || option.short === '-V')
  ) {
    merged.push({
      long: '--version',
      short: '-V',
      takesValue: false,
      description: 'Display version',
    });
  }
  return merged;
}

function commandModel(command: Command, inherited: CompletionOption[]): CompletionCommand {
  const own = command.options.map(toOption);
  const options = addHelp(
    [...inherited, ...own].filter(
      (option, index, all) =>
        all.findIndex(
          (candidate) =>
            (option.long !== undefined && candidate.long === option.long) ||
            (option.long === undefined &&
              option.short !== undefined &&
              candidate.short === option.short),
        ) === index,
    ),
    false,
  );
  return {
    name: command.name(),
    description: command.description() || '',
    options,
    subcommands: command.commands.map((child) => commandModel(child, inherited)),
  };
}

/** Build a completion model from a registered Commander program. */
export function buildCompletionModel(program: Command): CompletionModel {
  const allOptions = program.options.map(toOption);
  const rootOptions = addHelp(allOptions, true);
  // Help and version are added per command/root by addHelp; only real global
  // options (such as --ci) are inherited by subcommands.
  const globalOptions = allOptions.filter(
    (option) =>
      option.long !== '--help' &&
      option.long !== '--version' &&
      option.short !== '-h' &&
      option.short !== '-V',
  );
  return {
    options: rootOptions,
    commands: program.commands.map((command) => commandModel(command, globalOptions)),
  };
}

function allFlags(options: readonly CompletionOption[]): string[] {
  return options.flatMap((option) => [
    ...(option.long ? [option.long] : []),
    ...(option.short ? [option.short] : []),
  ]);
}

function bashCommandCase(command: CompletionCommand, depth: number): string[] {
  const indent = '    '.repeat(depth);
  const words = [...command.subcommands.map((child) => child.name), ...allFlags(command.options)];
  if (command.subcommands.length === 0) {
    return [
      `${indent}${command.name})`,
      `${indent}  COMPREPLY=( $(compgen -W "${words.join(' ')}" -- "$cur") $(compgen -f -- "$cur") )`,
      `${indent}  ;;`,
    ];
  }
  const lines = [
    `${indent}${command.name})`,
    `${indent}  if (( COMP_CWORD == ${depth} )); then`,
    `${indent}    COMPREPLY=( $(compgen -W "${words.join(' ')}" -- "$cur") )`,
    `${indent}    return 0`,
    `${indent}  fi`,
    `${indent}  case "\${COMP_WORDS[${depth}]}" in`,
  ];
  for (const child of command.subcommands) {
    lines.push(...bashCommandCase(child, depth + 1));
  }
  lines.push(
    `${indent}    *)`,
    `${indent}      COMPREPLY=( $(compgen -W "${words.join(' ')}" -- "$cur") )`,
    `${indent}      ;;`,
    `${indent}  esac`,
    `${indent}  ;;`,
  );
  return lines;
}

function generateBash(model: CompletionModel): string {
  const commands = model.commands.map((command) => command.name);
  const rootWords = [...commands, ...allFlags(model.options)];
  const lines = [
    '# bash completion for journey',
    '# Install: journey completions bash --out ~/.local/share/bash-completion/completions/journey',
    '_journey_completions() {',
    '  local cur',
    '  cur="${COMP_WORDS[COMP_CWORD]}"',
    '  if (( COMP_CWORD == 1 )); then',
    `    COMPREPLY=( $(compgen -W "${rootWords.join(' ')}" -- "$cur") )`,
    '    return 0',
    '  fi',
    '  case "${COMP_WORDS[1]}" in',
  ];
  for (const command of model.commands) {
    lines.push(...bashCommandCase(command, 2));
  }
  lines.push(
    '    *)',
    '      COMPREPLY=( $(compgen -f -- "$cur") )',
    '      ;;',
    '  esac',
    '}',
    'complete -F _journey_completions journey',
    '',
  );
  return lines.join('\n');
}

function zshQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`).replace(/\n/g, ' ')}'`;
}

function zshOptionBranch(options: readonly CompletionOption[], indent: string): string[] {
  const flags = allFlags(options).map(zshQuote).join(' ');
  return [
    `${indent}if [[ "$PREFIX" == -* ]]; then`,
    `${indent}  _values 'option' ${flags}`,
    `${indent}else`,
    `${indent}  _files`,
    `${indent}fi`,
  ];
}

function zshCommandCase(command: CompletionCommand, depth: number): string[] {
  const indent = '    '.repeat(depth);
  if (command.subcommands.length === 0) {
    return [
      `${indent}${command.name})`,
      ...zshOptionBranch(command.options, `${indent}  `),
      `${indent}  ;;`,
    ];
  }
  const subWords = [...command.subcommands.map((child) => zshQuote(child.name))].join(' ');
  const optionFlags = allFlags(command.options).map(zshQuote).join(' ');
  const index = depth + 1;
  const lines = [
    `${indent}${command.name})`,
    `${indent}  if (( CURRENT == ${index} )); then`,
    `${indent}    if [[ "$PREFIX" == -* ]]; then`,
    `${indent}      _values 'option' ${optionFlags}`,
    `${indent}    else`,
    `${indent}      _values 'subcommand' ${subWords}`,
    `${indent}    fi`,
    `${indent}    return`,
    `${indent}  fi`,
    `${indent}  case "$words[${index}]" in`,
  ];
  for (const child of command.subcommands) {
    lines.push(...zshCommandCase(child, depth + 1));
  }
  lines.push(
    `${indent}    *)`,
    ...zshOptionBranch(command.options, `${indent}      `),
    `${indent}      ;;`,
    `${indent}  esac`,
    `${indent}  ;;`,
  );
  return lines;
}

function generateZsh(model: CompletionModel): string {
  const commandEntries = model.commands
    .map((command) => `    ${zshQuote(`${command.name}:${command.description}`)}`)
    .join('\n');
  const rootFlags = allFlags(model.options).map(zshQuote).join(' ');
  const lines = [
    '#compdef journey',
    '',
    '_journey() {',
    '  local -a commands',
    '  commands=(',
    commandEntries,
    '  )',
    '  if (( CURRENT == 2 )); then',
    '    if [[ "$PREFIX" == -* ]]; then',
    `      _values 'option' ${rootFlags}`,
    '    else',
    "      _describe 'command' commands",
    '    fi',
    '    return',
    '  fi',
    '  case "$words[2]" in',
  ];
  for (const command of model.commands) {
    lines.push(...zshCommandCase(command, 2));
  }
  lines.push(
    '    *)',
    '      _files',
    '      ;;',
    '  esac',
    '}',
    '',
    'if [ "$funcstack[1]" = "_journey" ]; then',
    '  _journey "$@"',
    'else',
    '  compdef _journey journey',
    'fi',
    '',
  );
  return lines.join('\n');
}

function fishQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$')}"`;
}

function fishOptionLines(
  option: CompletionOption,
  condition: string | undefined,
  includeVersion: boolean,
): string[] {
  const parts = ['complete', '-c', 'journey'];
  if (condition !== undefined) parts.push('-n', fishQuote(condition));
  if (option.short !== undefined) parts.push('-s', option.short.slice(1));
  if (option.long !== undefined) parts.push('-l', option.long.slice(2));
  if (option.takesValue) parts.push('-r');
  if (includeVersion || option.description.length > 0) {
    parts.push('-d', fishQuote(option.description));
  }
  return [parts.join(' ')];
}

function fishCommandLines(
  command: CompletionCommand,
  parent: string | undefined,
  depth: number,
): string[] {
  const lines: string[] = [];
  const ownCondition =
    parent === undefined
      ? `__fish_seen_subcommand_from ${command.name}`
      : `__fish_seen_subcommand_from ${parent}; and __fish_seen_subcommand_from ${command.name}`;
  const siblingNames = command.subcommands.map((child) => child.name).join(' ');
  const excludeChildren =
    siblingNames.length > 0 ? `; and not __fish_seen_subcommand_from ${siblingNames}` : '';
  const optionCondition = `${ownCondition}${excludeChildren}`;
  for (const option of command.options) {
    if (option.long === '--ci' || option.long === '--version' || option.long === '--help') continue;
    lines.push(...fishOptionLines(option, optionCondition, false));
  }
  if (parent === undefined) {
    lines.push(`complete -c journey -n ${fishQuote('__fish_use_subcommand')} -f`);
  }
  for (const child of command.subcommands) {
    const childCondition =
      depth === 1
        ? `__fish_seen_subcommand_from ${command.name}; and not __fish_seen_subcommand_from ${command.subcommands.map((item) => item.name).join(' ')}`
        : `${ownCondition}; and not __fish_seen_subcommand_from ${command.subcommands.map((item) => item.name).join(' ')}`;
    lines.push(
      `complete -c journey -n ${fishQuote(childCondition)} -f -a ${fishQuote(child.name)} -d ${fishQuote(child.description)}`,
    );
    lines.push(...fishCommandLines(child, command.name, depth + 1));
  }
  return lines;
}

function generateFish(model: CompletionModel): string {
  const lines = ['# fish completion for journey'];
  for (const command of model.commands) {
    lines.push(
      `complete -c journey -n "__fish_use_subcommand" -f -a ${fishQuote(command.name)} -d ${fishQuote(command.description)}`,
    );
  }
  for (const option of model.options) {
    if (option.long === '--help' || option.short === '-h') continue;
    lines.push(...fishOptionLines(option, undefined, true));
  }
  lines.push('complete -c journey -s h -l help -d "Display help"');
  for (const command of model.commands) {
    lines.push(...fishCommandLines(command, undefined, 1));
  }
  lines.push('');
  return lines.join('\n');
}

export function generateCompletion(shell: CompletionShell, model: CompletionModel): string {
  if (shell === 'bash') return generateBash(model);
  if (shell === 'zsh') return generateZsh(model);
  return generateFish(model);
}
