/**
 * `journey localize <project>` - record one browser project across a locale
 * matrix and write localized caption sidecars. Each locale runs in its own
 * output directory with the browser context locale set and a validated clone
 * of the project whose caption texts come from an optional translation file.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  normalizeLocale,
  parseLocaleList,
  readCaptionTranslationFile,
  runLocaleMatrix,
  type CaptionTranslations,
  type LocaleMatrixSummary,
} from '@journey/core';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';
import { formatDocumentIssues, withInterruptCancellation } from './cli-helpers.js';

interface LocalizeOptions {
  locales: string;
  captions?: string[] | undefined;
  out: string;
  export?: boolean | undefined;
  report?: string | undefined;
  json?: boolean | undefined;
}

function collectRepeated(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function issuesOf(error: unknown): Array<{ path: readonly PropertyKey[]; message: string }> {
  if (typeof error === 'object' && error !== null && 'issues' in error) {
    const issues = (error as { issues?: unknown }).issues;
    if (Array.isArray(issues)) {
      return issues as Array<{ path: readonly PropertyKey[]; message: string }>;
    }
  }
  return [];
}

/** Parse one `--captions <locale>=<file>` mapping and normalize its locale. */
export function parseCaptionMapping(value: string): { locale: string; file: string } {
  const separator = value.indexOf('=');
  if (separator <= 0 || separator === value.length - 1) {
    throw new CliUsageError(
      `Caption mappings use <locale>=<file>, got "${value.length > 60 ? `${value.slice(0, 60)}...` : value}".`,
    );
  }
  const rawLocale = value.slice(0, separator);
  let locale: string;
  try {
    locale = normalizeLocale(rawLocale);
  } catch (error) {
    throw new CliUsageError(messageOf(error));
  }
  return { locale, file: value.slice(separator + 1) };
}

/**
 * Resolve repeatable caption mappings against the requested locale list.
 * Unknown locales, duplicate mappings and malformed mappings are usage errors.
 */
export function parseCaptionMappings(
  values: readonly string[],
  locales: readonly string[],
): Map<string, string> {
  const known = new Set(locales);
  const mappings = new Map<string, string>();
  for (const value of values) {
    const mapping = parseCaptionMapping(value);
    if (!known.has(mapping.locale)) {
      throw new CliUsageError(
        `Caption mapping locale "${mapping.locale}" is not in the requested locale list.`,
      );
    }
    if (mappings.has(mapping.locale)) {
      throw new CliUsageError(`Duplicate caption mapping for locale "${mapping.locale}".`);
    }
    mappings.set(mapping.locale, mapping.file);
  }
  return mappings;
}

/** Read a browser v1 project for localization; desktop v2 and invalid JSON are usage errors. */
export function readLocalizationProject(file: string): JourneyProject {
  const path = resolve(file);
  if (!existsSync(path)) {
    throw new CliUsageError(`Project file not found: ${path}.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new CliUsageError(`Project ${path} is not valid JSON.`);
  }
  try {
    return projectSchema.parse(raw);
  } catch (error) {
    const issues = issuesOf(error);
    const detail = issues.length > 0 ? formatDocumentIssues(issues) : messageOf(error);
    throw new CliUsageError(`Invalid project ${path}: ${detail}`);
  }
}

export function registerLocalizeCommand(program: Command, runtime: CliRuntime): void {
  program
    .command('localize <project>')
    .description('Record one project across locales and write localized caption sidecars')
    .requiredOption('--locales <list>', 'comma-separated locales, for example en,fr-FR')
    .option(
      '--captions <locale=file>',
      'caption translation JSON for one locale (repeatable)',
      collectRepeated,
      [],
    )
    .option('-o, --out <dir>', 'output directory, one subdirectory per locale', 'artifacts/locales')
    .option('--no-export', 'capture only; do not compose videos')
    .option(
      '--report <file>',
      'write the JSON summary here (default: <out>/localization-report.json)',
    )
    .option('--json', 'print the summary JSON to stdout outside --ci')
    .action(async (projectFile: string, options: LocalizeOptions) => {
      let locales: string[];
      try {
        locales = parseLocaleList(options.locales);
      } catch (error) {
        throw new CliUsageError(messageOf(error));
      }

      const mappingFiles = parseCaptionMappings(options.captions ?? [], locales);
      const translations: Record<string, CaptionTranslations> = {};
      for (const locale of locales) {
        const file = mappingFiles.get(locale);
        if (file === undefined) continue;
        try {
          translations[locale] = readCaptionTranslationFile(resolve(file));
        } catch (error) {
          throw new CliUsageError(messageOf(error));
        }
      }

      const project = readLocalizationProject(projectFile);
      const outDir = resolve(options.out);
      const reportPath = options.report
        ? resolve(options.report)
        : join(outDir, 'localization-report.json');

      const summary: LocaleMatrixSummary = await withInterruptCancellation((signal) =>
        runLocaleMatrix({
          project,
          locales,
          translations,
          outputDir: outDir,
          skipExport: options.export === false,
          signal,
          onProgress: (message, fraction) => runtime.progress(message, fraction),
        }),
      );

      mkdirSync(dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`);

      for (const entry of summary.locales) {
        if (entry.status === 'completed') {
          const captionCount = entry.captions.cues;
          runtime.info(
            `${entry.locale}: completed${entry.video ? ` -> ${entry.video}` : ''} (${captionCount} caption cue(s))`,
          );
        } else {
          runtime.info(`${entry.locale}: ${entry.status}${entry.error ? ` - ${entry.error}` : ''}`);
        }
        for (const warning of entry.warnings) runtime.info(`  warning: ${warning}`);
      }
      runtime.info(`Wrote locale summary to ${reportPath}`);
      if (options.json && !runtime.ci) {
        console.log(JSON.stringify(summary, null, 2));
      }

      const incomplete = summary.locales.filter((entry) => entry.status !== 'completed');
      if (incomplete.length > 0) {
        runtime.report('localize', {
          ok: false,
          error: new Error(
            `Localization did not complete for ${incomplete.length} locale(s): ${incomplete.map((entry) => entry.locale).join(', ')}.`,
          ),
          result: summary,
        });
      } else {
        runtime.report('localize', { ok: true, result: summary });
      }
    });
}
