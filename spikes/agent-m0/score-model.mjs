import { readFileSync, writeFileSync } from 'node:fs';
import { askModel } from './model-client.mjs';

const fixtureDir = process.env.FIXTURE_DIR ?? 'fixtures';
const manifest = JSON.parse(
  readFileSync(process.env.MANIFEST_PATH ?? 'fixtures/manifest.json', 'utf8'),
);
const results = [];

for (const row of manifest) {
  const reply = await askModel({
    imagePath: `${fixtureDir}/${row.file}`,
    instruction: row.instruction,
  });
  const match = reply.text.match(/\{[\s\S]*?\}/);
  let point = {};
  try {
    point = JSON.parse(match?.[0] ?? '{}');
  } catch {
    point = {};
  }
  const t = row.target;
  const slack = 10;
  const hit =
    Number.isFinite(point.x) &&
    point.x >= t.x - slack &&
    point.x <= t.x + t.w + slack &&
    point.y >= t.y - slack &&
    point.y <= t.y + t.h + slack;
  results.push({
    ...row,
    point,
    hit,
    firstTokenMs: reply.firstTokenMs,
    totalMs: reply.totalMs,
  });
  console.log(
    `${hit ? 'HIT ' : 'MISS'} ${row.file} ${row.label} -> ${point.x},${point.y} (target ${t.x},${t.y},${t.w},${t.h})`,
  );
}

const accuracy = results.filter((r) => r.hit).length / results.length;
const firstTokens = results.map((r) => r.firstTokenMs).sort((a, b) => a - b);
const summary = {
  model: process.env.JOURNEY_AI_MODEL ?? 'local',
  fixtures: results.length,
  accuracy,
  firstTokenP50: firstTokens[Math.floor(firstTokens.length / 2)] ?? 0,
};
writeFileSync('model-scores.json', JSON.stringify({ ...summary, results }, null, 2));
console.log(summary);
