/**
 * Benchmark complete batch exports from one captured workload.
 *
 * Each case runs the built CLI through scripts/measure-memory.mjs so peak
 * process-tree memory (Node + FFmpeg) and CPU are measured alongside wall
 * time. Jobs use two copies of the same run to compare scheduler concurrency,
 * software and QSV encoders. Raw manifests and videos stay under the output
 * directory.
 *
 * Usage: node scripts/benchmark-batch.mjs --run <captured-run> [--out <dir>] [--reps <n>]
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, hostname, totalmem } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value) {
    console.error(`Missing value for ${name}`);
    process.exit(2);
  }
  return value;
}

const runDir = resolve(option('--run', ''));
if (!args.includes('--run') || !existsSync(join(runDir, 'run.json'))) {
  console.error(
    'Usage: node scripts/benchmark-batch.mjs --run <captured-run> [--out <dir>] [--reps <n>]',
  );
  process.exit(2);
}
const reps = Math.max(1, Number(option('--reps', '1')));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outRoot = resolve(option('--out', join('artifacts', 'velocity', 'batch')));
const baseDir = join(outRoot, stamp);
const runsDir = join(baseDir, 'runs');
const cli = resolve('apps/cli/dist/bin.js');
if (!existsSync(cli)) {
  console.error(`Built CLI not found at ${cli}; run pnpm build first.`);
  process.exit(2);
}
mkdirSync(runsDir, { recursive: true });

const cases = [
  { name: 'software-j1', encoder: 'software', jobs: 1 },
  { name: 'software-j2-auto', encoder: 'software', jobs: 2 },
  { name: 'software-j2-budget4g', encoder: 'software', jobs: 2, memoryBudgetMiB: 4096 },
  { name: 'qsv-j1', encoder: 'qsv', jobs: 1 },
  { name: 'qsv-j2-auto', encoder: 'qsv', jobs: 2 },
  { name: 'qsv-j2-budget4g', encoder: 'qsv', jobs: 2, memoryBudgetMiB: 4096 },
];

const results = [];
for (const testCase of cases) {
  for (let rep = 1; rep <= reps; rep += 1) {
    const caseName = `${testCase.name}-r${rep}`;
    const caseDir = join(baseDir, 'out', caseName);
    mkdirSync(caseDir, { recursive: true });
    // Fresh copies per case keep the per-run export cache cold.
    const caseRuns = `runs/${caseName}`;
    cpSync(runDir, join(baseDir, caseRuns, 'run-a'), { recursive: true });
    cpSync(runDir, join(baseDir, caseRuns, 'run-b'), { recursive: true });
    const specPath = join(baseDir, `batch-${caseName}.json`);
    const spec = {
      schemaVersion: 1,
      outputDir: `out/${caseName}`,
      defaults: { encoder: testCase.encoder, quality: 'balanced' },
      jobs: [
        { id: 'run-a', runDir: `${caseRuns}/run-a`, outputs: [{ name: 'main', format: 'mp4' }] },
        { id: 'run-b', runDir: `${caseRuns}/run-b`, outputs: [{ name: 'main', format: 'mp4' }] },
      ],
    };
    writeFileSync(specPath, JSON.stringify(spec, null, 2));
    const startedAt = Date.now();
    const cliArgs = [
      resolve('scripts/measure-memory.mjs'),
      '--',
      process.execPath,
      cli,
      'batch',
      specPath,
    ];
    cliArgs.push('--jobs', String(testCase.jobs));
    if (testCase.memoryBudgetMiB !== undefined) {
      cliArgs.push('--memory-budget', String(testCase.memoryBudgetMiB));
    }
    cliArgs.push('--json');
    const child = spawnSync(process.execPath, cliArgs, {
      cwd: resolve('.'),
      encoding: 'utf8',
      env: { ...process.env, JOURNEY_MEMORY_INTERVAL_MS: '150' },
      maxBuffer: 32 * 1024 * 1024,
    });
    const stdout = child.stdout ?? '';
    const marker = stdout.lastIndexOf('\n{\n  "command":');
    let measurement = null;
    if (marker >= 0) {
      try {
        measurement = JSON.parse(stdout.slice(marker + 1));
      } catch {
        measurement = null;
      }
    }
    const manifestPath = join(caseDir, 'manifest.json');
    const manifest = existsSync(manifestPath)
      ? JSON.parse(readFileSync(manifestPath, 'utf8'))
      : null;
    results.push({
      case: testCase.name,
      rep,
      requestedJobs: testCase.jobs,
      memoryBudgetMiBRequested: testCase.memoryBudgetMiB ?? null,
      encoder: testCase.encoder,
      exitCode: child.status,
      wallMs: Date.now() - startedAt,
      peakTreeMB: measurement?.peakTreeMB ?? null,
      peakTreeCpuMs: measurement?.peakTreeCpuMs ?? null,
      samples: measurement?.samples ?? null,
      status: manifest?.status ?? null,
      effectiveConcurrency: manifest?.effectiveConcurrency ?? null,
      memoryLimited: manifest?.scheduling?.memoryLimited ?? null,
      memoryBudgetMiB: manifest?.scheduling?.memoryBudgetMiB ?? null,
      estimatedJobMemoryMiB: manifest?.scheduling?.estimatedJobMemoryMiB ?? null,
      freeMemoryMiB: manifest?.scheduling?.freeMemoryMiB ?? null,
      reason: manifest?.scheduling?.reason ?? null,
      jobs:
        manifest?.jobs?.map((job) => ({
          id: job.id,
          status: job.status,
          elapsedMs: job.elapsedMs,
          outputs: job.outputs.map((output) => ({
            name: output.name,
            status: output.status,
            elapsedMs: output.elapsedMs,
            bytes: output.bytes ?? null,
            cacheHit: output.cacheHit ?? null,
          })),
        })) ?? [],
    });
    console.log(
      `${testCase.name} r${rep}: exit=${child.status} wall=${results.at(-1).wallMs}ms peak=${results.at(-1).peakTreeMB}MB effective=${results.at(-1).effectiveConcurrency} budget=${results.at(-1).memoryBudgetMiB} jobs=${testCase.jobs}`,
    );
    if (child.stderr) console.error(child.stderr.trim());
  }
}

const report = {
  schemaVersion: 1,
  createdAt: new Date().toISOString(),
  host: {
    hostname: hostname(),
    platform: process.platform,
    arch: process.arch,
    cpus: availableParallelism(),
    totalMemoryMiB: Math.round(totalmem() / (1024 * 1024)),
    freeMemoryMiBAtStart: Math.round(freemem() / (1024 * 1024)),
  },
  sourceRun: runDir,
  methodology:
    'Each case exports two copies of one captured workload through the built CLI batch command, wrapped by scripts/measure-memory.mjs (150 ms process-tree sampling). effectiveConcurrency comes from the batch manifest memory-aware scheduler.',
  results,
};
const reportPath = join(baseDir, 'benchmark.json');
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Report: ${reportPath}`);
if (results.some((result) => result.exitCode !== 0)) {
  console.error('One or more batch benchmark cases failed.');
  process.exitCode = 1;
}
