import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { askModel } from './model-client.mjs';

const runs = [];
for (let i = 0; i < 10; i++) {
  const t0 = performance.now();
  execFileSync('powershell', ['-NoProfile', '-File', 'capture-gdi.ps1']);
  const captured = performance.now();
  const reply = await askModel({
    imagePath: 'capture-gdi.png',
    instruction: 'Click the OK button.',
  });
  const done = performance.now();
  runs.push({
    captureMs: captured - t0,
    modelMs: done - captured,
    totalMs: done - t0,
    firstTokenMs: reply.firstTokenMs,
  });
  console.log(`run ${i + 1}: total ${Math.round(done - t0)} ms`);
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};
const summary = {
  runs,
  p50: {
    captureMs: percentile(
      runs.map((r) => r.captureMs),
      0.5,
    ),
    modelMs: percentile(
      runs.map((r) => r.modelMs),
      0.5,
    ),
    totalMs: percentile(
      runs.map((r) => r.totalMs),
      0.5,
    ),
  },
  p95: {
    captureMs: percentile(
      runs.map((r) => r.captureMs),
      0.95,
    ),
    modelMs: percentile(
      runs.map((r) => r.modelMs),
      0.95,
    ),
    totalMs: percentile(
      runs.map((r) => r.totalMs),
      0.95,
    ),
  },
};
writeFileSync('latency.json', JSON.stringify(summary, null, 2));
console.log(summary.p50, summary.p95);
