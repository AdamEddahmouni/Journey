/**
 * Generate the engine capability matrix from live probes (Phase 4/6).
 *
 * Runs the built capability probe against Playwright-launched Chromium and a
 * CDP-attached Blood Browser with identical checks, and writes the result to
 * JSON. The probe results are cached per engine version in a temporary
 * directory local to this run unless `--cache-dir` is passed.
 *
 * Usage:
 *   node scripts/probe-capabilities.mjs [--cdp http://127.0.0.1:9222]
 *     [--out artifacts/engine-capabilities.json] [--cache-dir <dir>] [--refresh]
 *
 * Requires a prior `pnpm build`. Exit 0 when both probes completed; differences
 * between engines are findings, not script failures.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform as osPlatform, release, totalmem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const cdpUrl = argValue('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222');
const outFile = argValue('--out', join(root, 'artifacts', 'engine-capabilities.json'));
const cacheDir = argValue('--cache-dir', join(tmpdir(), 'journey-capabilities-matrix'));
const refresh = args.includes('--refresh');
const probePath = join(root, 'packages', 'core', 'dist', 'engine-capabilities.js');
if (!existsSync(probePath)) {
  console.error('Missing packages/core/dist. Run "pnpm build" first.');
  process.exit(2);
}
const { probeEngineCapabilities } = await import(pathToFileURL(probePath).href);

const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: {
    platform: osPlatform(),
    release: release(),
    arch: arch(),
    node: process.version,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    totalMemMB: Math.round(totalmem() / 1024 / 1024),
  },
  checks: null,
  engines: {},
  errors: [],
};

for (const engine of ['chromium', 'blood']) {
  try {
    const report = await probeEngineCapabilities({
      engine,
      ...(engine === 'blood' ? { cdpUrl } : {}),
      cacheDir,
      refresh,
      timeoutMs: 8_000,
    });
    result.engines[engine] = report;
    if (result.checks === null) result.checks = report.checks.map((check) => check.name);
  } catch (error) {
    result.errors.push(`${engine}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

for (const engine of ['chromium', 'blood']) {
  const report = result.engines[engine];
  if (!report) continue;
  console.log(
    `${engine} ${report.version ?? 'unknown'} (${report.source}): ${report.supported ? 'all checks passed' : 'capability checks failed'}`,
  );
  for (const check of report.checks) {
    console.log(`  ${check.ok ? 'PASS' : 'FAIL'}  ${check.name}: ${check.detail ?? ''}`);
  }
}
for (const error of result.errors) console.error(`error: ${error}`);
if (result.errors.length > 0) process.exit(1);
console.log(`Wrote ${outFile}`);
