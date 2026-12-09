import { CORE_VERSION } from '@journey/core';
import { Command } from 'commander';
import { registerCommands } from './commands.js';

export function createProgram(): Command {
  const program = new Command();

  program
    .name('journey')
    .description('Turn a website or local web application into a cinematic product demonstration.')
    .version(CORE_VERSION);

  registerCommands(program);

  return program;
}
