/**
 * `journey share <run>` - export a run as a static, self-hosted demo player.
 *
 * The shared folder is plain static files: an accessible HTML player, the
 * recorded video, an optional poster and captions, an iframe embed snippet and
 * a checksum manifest. Nothing is uploaded, no analytics or tracking is added
 * and the player makes no external network requests.
 */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { exportShareBundle } from '@journey/core';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

interface ShareOptions {
  out: string;
  title?: string | undefined;
  json?: boolean | undefined;
}

/** Register the `journey share <run>` command. */
export function registerShareCommand(program: Command, runtime: CliRuntime): void {
  program
    .command('share <run>')
    .description('Export a run as a static self-hosted demo player and embed snippet')
    .requiredOption('-o, --out <dir>', 'output directory for the static player')
    .option('--title <title>', 'player title (default: the project name)')
    .option('--json', 'print the share report as JSON')
    .action(async (run: string, options: ShareOptions) => {
      const runDir = resolve(run);
      if (!existsSync(runDir)) {
        throw new CliUsageError(`Run directory not found: ${runDir}.`);
      }
      if (!statSync(runDir).isDirectory()) {
        throw new CliUsageError(`"${runDir}" is not a directory.`);
      }
      let result;
      try {
        result = await exportShareBundle(runDir, {
          outputDir: resolve(options.out),
          ...(options.title === undefined ? {} : { title: options.title }),
        });
      } catch (error) {
        throw new CliUsageError(error instanceof Error ? error.message : String(error));
      }
      if (options.json === true && !runtime.ci) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        runtime.info(`Static player: ${result.playerPath}`);
        runtime.info(`Video: ${result.videoFile}`);
        if (result.posterFile !== undefined) runtime.info(`Poster: ${result.posterFile}`);
        if (result.captionsFile !== undefined) runtime.info(`Captions: ${result.captionsFile}`);
        runtime.info(`Manifest: ${result.manifestPath}`);
        runtime.info('Embed snippet:');
        runtime.info(result.embedSnippet);
        runtime.info('Host the folder as static files; nothing was uploaded.');
      }
      runtime.report('share', { ok: true, result });
    });
}
