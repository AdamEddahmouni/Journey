/**
 * Format a Vitest V8 coverage summary for CI logs and the GitHub job summary.
 *
 * Reads `coverage/coverage-summary.json` (json-summary reporter) and prints a
 * small Markdown table. When `GITHUB_STEP_SUMMARY` is set, the same Markdown is
 * appended to the job summary and `coverage/summary.md` is written next to the
 * report so the uploaded artifact carries the human-readable numbers too.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const METRICS = [
  ['statements', 'Statements'],
  ['branches', 'Branches'],
  ['functions', 'Functions'],
  ['lines', 'Lines'],
];

function metricCell(metric) {
  if (!metric || typeof metric !== 'object') return 'n/a';
  const pct = typeof metric.pct === 'number' ? metric.pct : 0;
  const covered = typeof metric.covered === 'number' ? metric.covered : 0;
  const total = typeof metric.total === 'number' ? metric.total : 0;
  return `${pct.toFixed(2)}% (${covered}/${total})`;
}

/** Build a Markdown summary table from a parsed coverage-summary document. */
export function buildCoverageSummary(summary) {
  const total = summary && typeof summary === 'object' ? summary.total : undefined;
  if (!total || typeof total !== 'object') {
    throw new Error('Coverage summary is missing the "total" object.');
  }
  const lines = ['## Test coverage', '', '| Metric | Coverage |', '| --- | --- |'];
  for (const [key, label] of METRICS) {
    lines.push(`| ${label} | ${metricCell(total[key])} |`);
  }
  lines.push('', 'V8 coverage report uploaded as the `coverage-report` workflow artifact.');
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  let input = 'coverage/coverage-summary.json';
  let output;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--input' || arg === '-i') input = argv[++index] ?? input;
    else if (arg === '--output' || arg === '-o') output = argv[++index];
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/coverage-summary.mjs [--input coverage/coverage-summary.json] [--output file.md]',
      );
      process.exit(0);
    }
  }
  return { input, output };
}

function main() {
  const { input, output } = parseArgs(process.argv.slice(2));
  const inputPath = resolve(input);
  if (!existsSync(inputPath)) {
    throw new Error(`Coverage summary not found at ${inputPath}. Run "pnpm test:coverage" first.`);
  }
  const summary = JSON.parse(readFileSync(inputPath, 'utf8'));
  const markdown = buildCoverageSummary(summary);
  process.stdout.write(markdown);
  const outputPath = output ? resolve(output) : resolve(dirname(inputPath), 'summary.md');
  writeFileSync(outputPath, markdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${markdown}`);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
