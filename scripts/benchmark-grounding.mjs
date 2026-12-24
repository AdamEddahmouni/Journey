#!/usr/bin/env node
/**
 * Grounding benchmark for vision-language models served by an
 * OpenAI-compatible endpoint (llama-server with an mmproj, for example).
 *
 * Usage:
 *   node scripts/benchmark-grounding.mjs \
 *     --endpoint http://127.0.0.1:8081/v1 \
 *     --model qwen2.5-vl-3b \
 *     --fixtures spikes/agent-m0/fixtures-small \
 *     --out artifacts/grounding-qwen2.5-vl-3b.json
 *
 * Each manifest row carries an instruction and a target rectangle in the
 * pixel space of the fixture image (images are already downscaled). The
 * script sends the image plus the instruction once, extracts the first JSON
 * object from the streamed reply, and counts a hit when the returned point
 * falls inside the target rectangle expanded by 10 px on every side.
 *
 * No dependencies: Node 22's global fetch and the built-in fs/path modules.
 * A non-JSON reply, a missing point or an HTTP error is a miss with a reason,
 * never a crash.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const DEFAULTS = {
  endpoint: 'http://127.0.0.1:8081/v1',
  fixtures: 'spikes/agent-m0/fixtures-small',
  slack: 10,
  timeoutMs: 180_000,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS, model: '', out: '', limit: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[i];
    };
    if (arg === '--endpoint') options.endpoint = next();
    else if (arg === '--model') options.model = next();
    else if (arg === '--fixtures') options.fixtures = next();
    else if (arg === '--out') options.out = next();
    else if (arg === '--slack') options.slack = Number(next());
    else if (arg === '--timeout-ms') options.timeoutMs = Number(next());
    else if (arg === '--limit') options.limit = Number(next());
    else if (arg === '--repair') options.repair = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/benchmark-grounding.mjs [--endpoint URL] [--model ID] [--fixtures DIR] [--out FILE] [--slack PX] [--timeout-ms MS] [--limit N] [--repair]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  options.endpoint = options.endpoint.replace(/\/+$/, '');
  options.fixtures = resolve(options.fixtures);
  return options;
}

/** Width and height from a PNG IHDR chunk; null for anything else. */
function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** First complete JSON object in a reply, or null. Strings and escapes are respected. */
function extractFirstJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function toNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

/** Accepts {x,y}, {point:[x,y]}, {point:{x,y}} and {coordinates:[x,y]}. */
function pointFrom(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const direct = { x: toNumber(value.x), y: toNumber(value.y) };
  if (direct.x !== null && direct.y !== null) return direct;
  for (const key of ['point', 'coordinates', 'coordinate', 'center']) {
    const candidate = value[key];
    if (Array.isArray(candidate) && candidate.length >= 2) {
      const x = toNumber(candidate[0]);
      const y = toNumber(candidate[1]);
      if (x !== null && y !== null) return { x, y };
    }
    if (candidate && typeof candidate === 'object') {
      const x = toNumber(candidate.x);
      const y = toNumber(candidate.y);
      if (x !== null && y !== null) return { x, y };
    }
  }
  return null;
}

function inside(point, target, slack) {
  return (
    point.x >= target.x - slack &&
    point.x <= target.x + target.w + slack &&
    point.y >= target.y - slack &&
    point.y <= target.y + target.h + slack
  );
}

/** Turn one model reply into a point, a reason and a hit. */
function evaluate(response, target, slack) {
  let reason = response.httpError;
  let point = null;
  if (!reason) {
    const json = extractFirstJsonObject(response.text);
    if (!json) reason = 'non-json';
    else {
      point = pointFrom(json);
      if (!point) reason = 'missing-point';
    }
  }
  const hit = point !== null && inside(point, target, slack);
  return { point, reason: hit ? null : (reason ?? 'outside-target'), hit };
}

function promptFor(row, size) {
  const dimensions = size ? `The image is ${size.width} by ${size.height} pixels.` : '';
  return [
    'You are looking at a screenshot of a desktop application window.',
    dimensions,
    `Instruction: ${row.instruction}`,
    'Locate the UI element the instruction refers to and give its center point in image pixel coordinates.',
    'Answer with exactly one JSON object and nothing else: {"x": <number>, "y": <number>}',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Streams one chat completion; returns text, timings and any server error. */
async function complete({ endpoint, model, prompt, imageBase64, timeoutMs }) {
  const started = performance.now();
  let firstTokenMs = null;
  let text = '';
  let httpError = null;
  let response;
  try {
    response = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        stream: true,
        temperature: 0,
        max_tokens: 256,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } },
            ],
          },
        ],
      }),
    });
  } catch (error) {
    return {
      text,
      firstTokenMs,
      totalMs: performance.now() - started,
      httpError: `request-error: ${error.message}`,
    };
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    httpError = `http-${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`;
    return { text, firstTokenMs, totalMs: performance.now() - started, httpError };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return false;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') return true;
    let event;
    try {
      event = JSON.parse(payload);
    } catch {
      return false;
    }
    const delta = event.choices?.[0]?.delta?.content;
    const content =
      typeof delta === 'string'
        ? delta
        : Array.isArray(delta)
          ? delta.map((part) => part?.text ?? '').join('')
          : '';
    if (content) {
      if (firstTokenMs === null) firstTokenMs = performance.now() - started;
      text += content;
    }
    return false;
  };

  try {
    let done = false;
    while (!done) {
      const { value, done: ended } = await reader.read();
      if (ended) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (consume(line)) {
          done = true;
          break;
        }
      }
    }
    if (!done && buffer) consume(buffer);
  } catch (error) {
    return {
      text,
      firstTokenMs,
      totalMs: performance.now() - started,
      httpError: `stream-error: ${error.message}`,
    };
  }

  return { text, firstTokenMs, totalMs: performance.now() - started, httpError };
}

async function resolveModel(endpoint, model) {
  if (model) return model;
  try {
    const response = await fetch(`${endpoint}/models`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return 'unknown';
    const body = await response.json();
    return body?.data?.[0]?.id ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[index];
}

function round(value) {
  return value === null ? null : Math.round(value * 100) / 100;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const manifestPath = join(options.fixtures, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let rows = Array.isArray(manifest) ? manifest : (manifest.fixtures ?? manifest.rows ?? []);
  if (options.limit > 0) rows = rows.slice(0, options.limit);
  if (rows.length === 0) throw new Error(`No fixtures in ${manifestPath}`);

  const model = await resolveModel(options.endpoint, options.model);
  const out = options.out
    ? resolve(options.out)
    : join(
        process.cwd(),
        'artifacts',
        'grounding',
        `${model.replace(/[^a-zA-Z0-9._-]+/g, '-')}.json`,
      );

  const results = [];
  for (const [index, row] of rows.entries()) {
    const file = join(options.fixtures, row.file);
    let imageBase64;
    let size;
    try {
      const image = readFileSync(file);
      imageBase64 = image.toString('base64');
      size = pngSize(image);
    } catch (error) {
      results.push({
        ...row,
        point: null,
        hit: false,
        reason: `image-error: ${error.message}`,
        firstTokenMs: null,
        totalMs: 0,
      });
      console.log(
        `MISS  ${String(index + 1).padStart(2)}/${rows.length}  ${row.file}  ${JSON.stringify(row.instruction)}  image-error`,
      );
      continue;
    }

    const prompt = promptFor(row, size);
    let response = await complete({
      endpoint: options.endpoint,
      model,
      prompt,
      imageBase64,
      timeoutMs: options.timeoutMs,
    });
    let outcome = evaluate(response, row.target, options.slack);

    if (options.repair && !outcome.hit) {
      const repairPrompt = `${prompt}\n\nYour previous answer was rejected: ${outcome.reason}. Reply again with exactly one JSON object: {"x": <number>, "y": <number>}.`;
      const retry = await complete({
        endpoint: options.endpoint,
        model,
        prompt: repairPrompt,
        imageBase64,
        timeoutMs: options.timeoutMs,
      });
      const retried = evaluate(retry, row.target, options.slack);
      if (retried.hit || retried.point !== null) {
        response = retry;
        outcome = retried;
      }
    }
    const { point, reason, hit } = outcome;

    results.push({
      file: row.file,
      instruction: row.instruction,
      label: row.label,
      window: row.window,
      target: row.target,
      point: point ?? {},
      hit,
      reason: hit ? null : (reason ?? 'outside-target'),
      reply: response.text.slice(0, 500),
      firstTokenMs: round(response.firstTokenMs),
      totalMs: round(response.totalMs),
    });

    const where = point ? `(${Math.round(point.x)}, ${Math.round(point.y)})` : '-';
    const detail = hit ? '' : `  ${reason ?? 'outside-target'}`;
    console.log(
      `${hit ? 'HIT ' : 'MISS'}  ${String(index + 1).padStart(2)}/${rows.length}  ${row.file}  ${JSON.stringify(row.instruction)}  ${where}${detail}`,
    );
  }

  const hits = results.filter((result) => result.hit).length;
  const firstTokens = results.map((result) => result.firstTokenMs);
  const totals = results.map((result) => result.totalMs);
  const summary = {
    model,
    fixtures: results.length,
    accuracy: hits / results.length,
    firstTokenP50: round(percentile(firstTokens, 0.5)),
    totalP50: round(percentile(totals, 0.5)),
  };

  const report = {
    ...summary,
    hits,
    endpoint: options.endpoint,
    fixturesPath: options.fixtures,
    slack: options.slack,
    generatedAt: new Date().toISOString(),
    results,
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);

  console.log('');
  console.log(JSON.stringify(summary, null, 2));
  console.log(`Report written to ${out}`);
}

main().catch((error) => {
  console.error(`benchmark-grounding: ${error.message}`);
  process.exitCode = 1;
});
