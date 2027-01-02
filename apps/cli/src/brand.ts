import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  BRAND_RIGHTS_REMINDER,
  importBrand,
  mergeBrandIntoProject,
  type BrandImportInput,
  type BrandImportResult,
} from '@journey/core';
import {
  BRAND_LOGO_IMAGE_LIMITS,
  detectBrandLogoImageMimeType,
  parseProject,
  validateBrandLogoImage,
  type JourneyProject,
} from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

interface BrandImportCommandOptions {
  project: string;
  out?: string | undefined;
  name?: string | undefined;
  accent?: string | undefined;
  font?: string | undefined;
  logoText?: string | undefined;
  logoImage?: string | undefined;
  rightsHolder?: string | undefined;
  rightsConfirmed?: boolean | undefined;
  json?: boolean | undefined;
}

interface BrandImportReport {
  project: string;
  source: BrandImportResult['source'];
  brand: BrandImportResult['brand'];
  rights: BrandImportResult['rights'];
  warnings: string[];
  rightsReminder: string | null;
}

function formatError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'issues' in error) {
    const issues = (error as { issues: Array<{ path: Array<string | number>; message: string }> })
      .issues;
    return issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

function readProjectFile(file: string): JourneyProject {
  const path = resolve(file);
  if (!existsSync(path)) throw new CliUsageError(`Project file not found: ${path}.`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    throw new CliUsageError(`Project file ${path} is not valid JSON.`);
  }
  try {
    return parseProject(raw);
  } catch (error) {
    throw new CliUsageError(`Invalid project ${path}: ${formatError(error)}`);
  }
}

function readLogoImageDataUrl(file: string): string {
  const path = resolve(file);
  if (!existsSync(path)) throw new CliUsageError(`Logo image not found: ${path}.`);
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new CliUsageError('Logo image could not be read.');
  }
  if (size > BRAND_LOGO_IMAGE_LIMITS.maxBytes) {
    throw new CliUsageError(
      `Logo image is larger than ${Math.round(BRAND_LOGO_IMAGE_LIMITS.maxBytes / 1024)} KiB.`,
    );
  }
  const bytes = readFileSync(path);
  // Use the protocol's byte-signature detector before encoding so SVG, GIF
  // and unknown files are rejected even when the extension looks valid.
  const mime = detectBrandLogoImageMimeType(new Uint8Array(bytes));
  if (!mime) {
    throw new CliUsageError('Logo image must be a complete PNG, JPEG or WebP file.');
  }
  const dataUrl = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
  const validation = validateBrandLogoImage(dataUrl);
  if (!validation.ok) throw new CliUsageError(validation.error);
  return dataUrl;
}

function overridesFromOptions(options: BrandImportCommandOptions): BrandImportInput {
  return {
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.accent === undefined ? {} : { accent: options.accent }),
    ...(options.font === undefined ? {} : { font: options.font }),
    ...(options.logoText === undefined ? {} : { logoText: options.logoText }),
    ...(options.logoImage === undefined
      ? {}
      : { logoImage: readLogoImageDataUrl(options.logoImage) }),
  };
}

function describeLogo(brand: BrandImportResult['brand']): string {
  if (!brand.logo) return 'none';
  const parts = [
    brand.logo.text === undefined ? null : `text "${brand.logo.text}"`,
    brand.logo.image === undefined ? null : 'embedded image',
  ].filter((part): part is string => part !== null);
  const position = brand.logo.position === undefined ? '' : ` (${brand.logo.position})`;
  return `${parts.join(' + ')}${position}`;
}

function formatBrandSummary(report: BrandImportReport): string[] {
  const lines = [
    `Imported brand from ${report.source.label} into ${report.project}`,
    `  Name:   ${report.brand.name ?? 'not set'}`,
    `  Accent: ${report.brand.accent ?? 'not set'}`,
    `  Font:   ${report.brand.font ?? 'not set'}`,
    `  Logo:   ${describeLogo(report.brand)}`,
  ];
  for (const warning of report.warnings) {
    if (warning === BRAND_RIGHTS_REMINDER) continue;
    lines.push(`  Warning: ${warning}`);
  }
  if (report.rightsReminder !== null) lines.push(`  Note: ${report.rightsReminder}`);
  return lines;
}

async function runBrandImport(
  runtime: CliRuntime,
  source: string,
  options: BrandImportCommandOptions,
): Promise<BrandImportReport> {
  const projectFile = resolve(options.project);
  const project = readProjectFile(projectFile);
  let overrides: BrandImportInput;
  try {
    overrides = overridesFromOptions(options);
  } catch (error) {
    throw error instanceof CliUsageError
      ? error
      : new CliUsageError(error instanceof Error ? error.message : String(error));
  }

  let imported: BrandImportResult;
  try {
    imported = await importBrand(source === 'manual' ? 'manual' : source, {
      overrides,
      ...(options.rightsHolder === undefined ? {} : { rightsHolder: options.rightsHolder }),
      ...(options.rightsConfirmed === undefined
        ? {}
        : { rightsConfirmed: options.rightsConfirmed }),
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }

  let updated: JourneyProject;
  try {
    updated = mergeBrandIntoProject(project, imported.brand);
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const output = resolve(options.out ?? options.project);
  try {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(updated, null, 2)}\n`);
  } catch (error) {
    throw new CliUsageError(
      `Could not write project ${output}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const report: BrandImportReport = {
    project: output,
    source: imported.source,
    brand: imported.brand,
    rights: imported.rights,
    warnings: imported.warnings,
    rightsReminder: imported.rights.confirmed ? null : BRAND_RIGHTS_REMINDER,
  };

  if (options.json && !runtime.ci) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const line of formatBrandSummary(report)) runtime.info(line);
  }
  runtime.report('brand import', { ok: true, result: report });
  return report;
}

/**
 * Register the `journey brand` command group. The import command merges a
 * validated brand kit into a browser v1 project; existing rendering paths
 * (Studio and CLI exports) read `presentation.brand` from the project.
 */
export function registerBrandCommands(program: Command, runtime: CliRuntime): void {
  const brand = program
    .command('brand')
    .description('Import and manage project brand kits (name, colors, fonts, logo)');

  brand
    .command('import <source>')
    .description(
      'Import a brand from an http(s) URL, a JSON brand/profile/token file, or "manual" flags into a project',
    )
    .requiredOption('--project <file>', 'Journey project file to update')
    .option(
      '-o, --out <file>',
      'write the updated project to this file (default: overwrite --project)',
    )
    .option('--name <name>', 'override brand name')
    .option('--accent <hex>', 'override accent colour (six-digit hex, for example #38bdf8)')
    .option('--font <font>', 'override font: system | serif | mono')
    .option('--logo-text <text>', 'override logo text')
    .option('--logo-image <file>', 'override logo image file (PNG, JPEG or WebP)')
    .option('--rights-holder <text>', 'name the rights holder')
    .option('--rights-confirmed', 'confirm you have the right to use the brand mark')
    .option('--json', 'print the import report as JSON')
    .action(async (source: string, options: BrandImportCommandOptions) => {
      await runBrandImport(runtime, source, options);
    });
}
