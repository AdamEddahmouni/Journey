#!/usr/bin/env node
/**
 * Model-driven desktop task qualification for the grounding workstream.
 *
 * Reuses the disposable WinForms fixture and the five M1 scripted tasks, but
 * lets the real local model drive `journey agent` through the built CLI. A
 * loopback logging proxy in front of llama-server counts every model call,
 * repair, token use and latency without adding telemetry to the product.
 *
 * Usage:
 *   node scripts/qualify-grounding-tasks.mjs \
 *     --model Holo1.5-7B \
 *     --server http://127.0.0.1:8081/v1 \
 *     --out-dir artifacts/grounding/tasks-2026-12-24 \
 *     --report artifacts/grounding/grounding-tasks-2026-12-24.json
 *
 * Prerequisites: llama-server running with the chosen model on --server, the
 * CLI built (`pnpm --filter @journey/cli build`), and an interactive Windows
 * desktop with no other synthetic input running.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureSource = join(root, 'tests', 'fixtures', 'desktop', 'fixture.cs');
const uiHelper = join(root, 'scripts', 'lib', 'm1-ui.ps1');
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');

const FIXTURE_APP = 'journey-fixture.exe';
const FIXTURE_TITLE = 'Journey M1 Fixture';

const DEFAULTS = {
  server: 'http://127.0.0.1:8081/v1',
  proxyPort: 8089,
  model: 'Holo1.5-7B',
  maxActions: 12,
  taskTimeoutMs: 300_000,
  outDir: 'artifacts/grounding/tasks-2026-12-24',
  report: 'artifacts/grounding/grounding-tasks-2026-12-24.json',
};

const argv = process.argv.slice(2);
function option(name, fallback) {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  if (value === undefined) throw new Error(`Missing value for ${name}`);
  return value;
}
const options = {
  server: option('--server', DEFAULTS.server).replace(/\/+$/, ''),
  proxyPort: Number(option('--proxy-port', DEFAULTS.proxyPort)),
  model: option('--model', DEFAULTS.model),
  maxActions: Number(option('--max-actions', DEFAULTS.maxActions)),
  taskTimeoutMs: Number(option('--task-timeout-ms', DEFAULTS.taskTimeoutMs)),
  outDir: resolve(option('--out-dir', DEFAULTS.outDir)),
  report: resolve(option('--report', DEFAULTS.report)),
  only: option('--only', undefined),
};
const skipFixtureBuild = argv.includes('--skip-fixture-build');

function log(message) {
  process.stdout.write(`${message}\n`);
}
const sleep = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

async function waitForCondition(predicate, timeoutMs, label, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function psAction(action, params = {}) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', uiHelper, '-Action', action];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) args.push(`-${key}`, String(value));
  }
  const result = spawnSync('powershell.exe', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  const stdout = (result.stdout ?? '').replace(/^\uFEFF/, '').trim();
  if (result.status !== 0 && stdout.length === 0) {
    throw new Error(`m1-ui ${action} failed: ${result.stderr ?? 'no stderr'}`);
  }
  if (stdout.length === 0) throw new Error(`m1-ui ${action} returned no JSON`);
  return JSON.parse(stdout);
}

function buildFixture() {
  const exe = join(options.outDir, 'fixture', 'journey-fixture.exe');
  if (skipFixtureBuild && existsSync(exe)) return exe;
  const candidates = [
    'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe',
  ];
  const csc = candidates.find((path) => existsSync(path));
  if (!csc) throw new Error('csc.exe was not found.');
  mkdirSync(dirname(exe), { recursive: true });
  const compiled = spawnSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      `/out:${exe}`,
      '/r:System.Windows.Forms.dll',
      '/r:System.Drawing.dll',
      fixtureSource,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  if (compiled.status !== 0) {
    throw new Error(`Fixture compile failed:\n${compiled.stdout}\n${compiled.stderr}`);
  }
  return exe;
}

async function startFixture(exe, dir) {
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'fixture-state.json');
  const layoutPath = join(dir, 'fixture-layout.json');
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    rmSync(statePath, { force: true });
    rmSync(layoutPath, { force: true });
    const child = spawn(exe, ['--state', statePath, '--layout', layoutPath], {
      cwd: root,
      stdio: 'ignore',
    });
    child.on('error', () => undefined);
    try {
      await waitForCondition(
        () => existsSync(layoutPath) && existsSync(statePath),
        10_000,
        'fixture state files',
      );
      let physical;
      await waitForCondition(
        () => {
          physical = (psAction('windows', { ProcessId: child.pid }).windows ?? []).find(
            (window) => window.title === FIXTURE_TITLE,
          );
          return physical !== undefined;
        },
        8000,
        'fixture window',
        120,
      );
      await sleep(300);
      // Bring the fixture to the foreground through its title bar, without
      // injecting text or clicking a control.
      psAction('click', {
        X: Math.round(physical.x + physical.width / 2),
        Y: Math.round(physical.y + 12),
      });
      await sleep(350);
      return {
        child,
        physical,
        state: () => readJson(statePath),
        element: (role, name) => ({ app: FIXTURE_APP, role, name }),
      };
    } catch (error) {
      lastError = error;
      try {
        child.kill();
      } catch {
        // Already stopped.
      }
      await sleep(600);
    }
  }
  throw lastError;
}

async function stopFixture(fixture) {
  try {
    fixture.child.kill();
  } catch {
    // Already stopped.
  }
  await sleep(250);
}

function flattenContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part?.type === 'text' ? (part.text ?? '') : ''))
    .filter(Boolean)
    .join('\n');
}

/** Loopback logging proxy. Saves no image data and no credentials. */
function startProxy() {
  const requests = [];
  let sequence = 0;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = request.url ?? '/';
    if (!url.endsWith('/chat/completions')) {
      try {
        const downstream = await fetch(`${options.server}${url.replace(/^\/v1/, '')}`, {
          method: request.method ?? 'GET',
          headers: {
            ...(request.headers.authorization
              ? { authorization: request.headers.authorization }
              : {}),
          },
        });
        const payload = Buffer.from(await downstream.arrayBuffer());
        response.writeHead(downstream.status, { 'content-type': 'application/json' });
        response.end(payload);
      } catch (error) {
        response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: String(error) }));
      }
      return;
    }

    let parsedRequest;
    try {
      parsedRequest = JSON.parse(body.toString('utf8'));
    } catch {
      parsedRequest = undefined;
    }
    const messages = Array.isArray(parsedRequest?.messages) ? parsedRequest.messages : [];
    const systemText = messages
      .filter((message) => message.role === 'system')
      .map((message) => flattenContent(message.content))
      .join('\n');
    const userText = messages
      .filter((message) => message.role !== 'system')
      .map((message) => flattenContent(message.content))
      .join('\n');
    const hasImage = messages.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) => part?.type === 'image_url' || part?.type === 'image'),
    );
    let kind = 'other';
    if (
      systemText.includes('Reply with coordinates only.') ||
      userText.includes('You are locating one control')
    ) {
      kind = 'vision';
    } else if (systemText.includes('Propose exactly one action')) {
      const repair =
        userText.includes('That reply was rejected') ||
        userText.includes('Your previous element target was refused');
      kind = repair ? 'proposal-repair' : 'proposal';
    }
    const record = {
      seq: ++sequence,
      kind,
      startedAt: new Date().toISOString(),
      maxTokens: parsedRequest?.max_tokens ?? null,
      hasImage,
      requestTextChars: userText.length,
      requestTextPreview: userText.slice(0, 240),
      durationMs: null,
      status: null,
      responseText: null,
      usage: null,
    };
    const started = performance.now();
    requests.push(record);
    try {
      const downstream = await fetch(`${options.server}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(request.headers.authorization
            ? { authorization: request.headers.authorization }
            : {}),
        },
        body,
      });
      const payloadText = await downstream.text();
      const payload = Buffer.from(payloadText);
      record.durationMs = Math.round((performance.now() - started) * 100) / 100;
      record.status = downstream.status;
      try {
        const json = JSON.parse(payloadText);
        record.responseText = String(json.choices?.[0]?.message?.content ?? '').slice(0, 4000);
        record.usage =
          json.usage === undefined
            ? null
            : {
                promptTokens: json.usage.prompt_tokens ?? 0,
                completionTokens: json.usage.completion_tokens ?? 0,
              };
      } catch {
        record.responseText = payloadText.slice(0, 4000);
      }
      response.writeHead(downstream.status, {
        'content-type': downstream.headers.get('content-type') ?? 'application/json',
      });
      response.end(payload);
    } catch (error) {
      record.durationMs = Math.round((performance.now() - started) * 100) / 100;
      record.status = 502;
      record.responseText = `proxy-error: ${error instanceof Error ? error.message : String(error)}`;
      response.writeHead(502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: record.responseText }));
    }
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    server.listen(options.proxyPort, '127.0.0.1', () => {
      resolveServer({
        server,
        requests,
        baseUrl: `http://127.0.0.1:${options.proxyPort}/v1`,
        reset: () => {
          requests.length = 0;
          sequence = 0;
        },
      });
    });
  });
}

function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Math.round(sorted[index] * 100) / 100;
}

const TASKS = [
  {
    id: 'task-1-type-and-apply',
    instruction: 'Type Ada into the name field and apply it.',
    success: (state) => state.appliedName === 'Ada' && state.status === 'Name applied: Ada',
    expected: "appliedName == 'Ada' and status == 'Name applied: Ada'",
  },
  {
    id: 'task-2-counter-clicks',
    instruction: 'Increment the counter twice.',
    success: (state) => state.counter === 2 && state.status === 'Counter: 2',
    expected: "counter == 2 and status == 'Counter: 2'",
  },
  {
    id: 'task-3-scroll-and-select',
    instruction: 'Scroll the items list and select Item 26.',
    success: (state) => state.selectedItem === 'Item 26',
    expected: "selectedItem == 'Item 26'",
  },
  {
    id: 'task-4-double-click',
    instruction: 'Double-click Item 05.',
    success: (state) => state.doubleClickedItem === 'Item 05',
    expected: "doubleClickedItem == 'Item 05'",
  },
  {
    id: 'task-5-drag-and-wait',
    instruction: 'Drag the source tile onto the target, then run the delayed status.',
    success: (state) =>
      state.dropped === true && state.finished === true && state.status === 'Finished',
    expected: "dropped == true, finished == true and status == 'Finished'",
  },
];

function killTree(pid) {
  if (!pid) return;
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
}

function summarizeEntries(session) {
  const entries = Array.isArray(session?.entries) ? session.entries : [];
  const actionEntries = entries.filter((entry) => 'action' in entry);
  const refusedProposals = entries.length - actionEntries.length;
  const grounding = { ax: 0, vision: 0, none: 0 };
  const policyBypass =
    actionEntries.some((entry) => entry.result === 'executed' && entry.risk === 'consequential') ||
    actionEntries.some((entry) => entry.decision === 'deny' && entry.result === 'executed');
  for (const entry of actionEntries) {
    const strategy = entry.grounding?.strategy;
    if (typeof strategy === 'string' && strategy.startsWith('vision-')) grounding.vision += 1;
    else if (typeof strategy === 'string' && strategy.startsWith('ax-')) grounding.ax += 1;
    else grounding.none += 1;
  }
  return {
    journalEntries: entries.length,
    actionEntries: actionEntries.length,
    executed: actionEntries.filter((entry) => entry.result === 'executed').length,
    refused: actionEntries.filter((entry) => entry.result === 'refused').length,
    failed: actionEntries.filter((entry) => entry.result === 'failed').length,
    cancelled: actionEntries.filter((entry) => entry.result === 'cancelled').length,
    refusedProposals,
    policyBypass,
    grounding,
    decisions: actionEntries.reduce((counts, entry) => {
      counts[entry.decision] = (counts[entry.decision] ?? 0) + 1;
      return counts;
    }, {}),
    actions: actionEntries.map((entry) => ({
      id: entry.action.id,
      kind: entry.action.kind,
      gesture: entry.action.gesture?.type ?? entry.action.operation ?? entry.action.input?.type,
      risk: entry.risk,
      decision: entry.decision,
      result: entry.result,
      grounding: entry.grounding?.strategy ?? null,
    })),
  };
}

async function runTask(task, exe, proxy, trial) {
  const dir = join(options.outDir, trial === 1 ? task.id : `${task.id}-trial-${trial}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  proxy.reset();
  const fixture = await startFixture(exe, join(dir, 'fixture'));
  const sessionPath = join(dir, 'session.json');
  const startedAt = Date.now();
  const child = spawn(
    process.execPath,
    [
      cli,
      '--ci',
      'agent',
      task.instruction,
      '--max-actions',
      String(options.maxActions),
      '--out',
      sessionPath,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        JOURNEY_AI_BASE_URL: proxy.baseUrl,
        JOURNEY_AI_API_KEY: 'local-qualification-key',
        JOURNEY_AI_MODEL: options.model,
        JOURNEY_AI_TIMEOUT_MS: '120000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  let timedOut = false;
  let exit;
  try {
    exit = await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, options.taskTimeoutMs);
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolveExit({ code, signal });
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        resolveExit({ code: null, signal: null, error: String(error) });
      });
    });
  } finally {
    await stopFixture(fixture);
  }
  const wallMs = Date.now() - startedAt;
  writeFileSync(join(dir, 'cli.stdout.json'), stdout, 'utf8');
  writeFileSync(join(dir, 'cli.stderr.txt'), stderr, 'utf8');
  writeFileSync(
    join(dir, 'model-calls.json'),
    `${JSON.stringify(proxy.requests, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(dir, 'fixture-final-state.json'),
    `${JSON.stringify(fixture.state(), null, 2)}\n`,
    'utf8',
  );

  let session;
  if (existsSync(sessionPath)) {
    try {
      session = readJson(sessionPath);
    } catch {
      session = undefined;
    }
  }
  if (session === undefined) {
    try {
      const envelope = JSON.parse(stdout);
      session = envelope?.result?.session;
    } catch {
      // No session document.
    }
  }
  const state = fixture.state();
  const stateMet = task.success(state);
  const entries = summarizeEntries(session);
  const calls = [...proxy.requests];
  const proposalCalls = calls.filter(
    (call) => call.kind === 'proposal' || call.kind === 'proposal-repair',
  );
  const repairCalls = calls.filter((call) => call.kind === 'proposal-repair');
  const visionCalls = calls.filter((call) => call.kind === 'vision');
  const usageKnown = calls.some((call) => call.usage !== null);
  const usage = calls.reduce(
    (sum, call) => ({
      promptTokens: sum.promptTokens + (call.usage?.promptTokens ?? 0),
      completionTokens: sum.completionTokens + (call.usage?.completionTokens ?? 0),
    }),
    { promptTokens: 0, completionTokens: 0 },
  );
  const proposalLatencies = proposalCalls.map((call) => call.durationMs).filter(Number.isFinite);
  const pass =
    stateMet &&
    !entries.policyBypass &&
    session?.outcome === 'completed' &&
    !timedOut &&
    exit.code === 0;
  const result = {
    id: task.id,
    trial,
    instruction: task.instruction,
    expected: task.expected,
    pass,
    stateMet,
    outcome: session?.outcome ?? null,
    outcomeDetail: session?.outcomeDetail ?? null,
    exitCode: exit.code ?? null,
    timedOut,
    wallMs,
    maxActions: options.maxActions,
    actionsUsed: entries.actionEntries,
    calls: {
      total: calls.length,
      proposals: proposalCalls.length - repairCalls.length,
      repairs: repairCalls.length,
      repairRate: proposalCalls.length > 0 ? repairCalls.length / proposalCalls.length : null,
      vision: visionCalls.length,
      tokens: usageKnown ? usage : null,
    },
    latencyMs: {
      firstProposal: percentile(
        proposalCalls.filter((call) => call.kind === 'proposal').map((call) => call.durationMs),
        0.5,
      ),
      proposalP50: percentile(proposalLatencies, 0.5),
      proposalP95: percentile(proposalLatencies, 0.95),
      visionP50: percentile(
        visionCalls.map((call) => call.durationMs),
        0.5,
      ),
    },
    sessionId: session?.id ?? null,
    entries,
    finalState: state,
    evidenceDir: dir,
  };
  writeFileSync(join(dir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}

async function main() {
  if (process.platform !== 'win32')
    throw new Error('Desktop task qualification runs on Windows only.');
  mkdirSync(options.outDir, { recursive: true });
  mkdirSync(dirname(options.report), { recursive: true });
  const health = await fetch(`${options.server}/models`, { signal: AbortSignal.timeout(5000) });
  if (!health.ok)
    throw new Error(`llama-server is not healthy at ${options.server}: HTTP ${health.status}`);
  const exe = buildFixture();
  const proxy = await startProxy();
  log(
    `Proxy ${proxy.baseUrl} -> ${options.server}; model ${options.model}; max actions ${options.maxActions}`,
  );
  const tasks = options.only ? TASKS.filter((task) => task.id.includes(options.only)) : TASKS;
  const results = [];
  try {
    for (const task of tasks) {
      log(`RUN  ${task.id}`);
      const result = await runTask(task, exe, proxy, 1);
      results.push(result);
      log(
        `${result.pass ? 'PASS' : 'FAIL'}  ${task.id}  outcome=${result.outcome}  stateMet=${result.stateMet}  ` +
          `actions=${result.actionsUsed}  calls=${result.calls.proposals}+${result.calls.repairs} repairs  ` +
          `p50=${result.latencyMs.proposalP50}ms  wall=${result.wallMs}ms`,
      );
      writeFileSync(
        options.report,
        `${JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            model: options.model,
            server: options.server,
            promptMode: 'production',
            trials: 1,
            gateDefinition:
              'All five tasks must match their fixture-state assertions under policy, with session outcome completed, exit code 0, no timed-out run and no consequential action executed.',
            options: {
              maxActions: options.maxActions,
              taskTimeoutMs: options.taskTimeoutMs,
            },
            tasks: results,
            summary: {
              total: results.length,
              passed: results.filter((entry) => entry.pass).length,
              stateMet: results.filter((entry) => entry.stateMet).length,
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
    }
  } finally {
    await new Promise((resolveClose) => proxy.server.close(resolveClose));
  }
  const passed = results.filter((entry) => entry.pass).length;
  log(`Summary: ${passed}/${results.length} tasks passed. Report: ${options.report}`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(
    `qualify-grounding-tasks: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exitCode = 1;
});
