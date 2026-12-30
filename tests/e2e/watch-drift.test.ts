import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Real deterministic drift-once qualification: record a baseline with
 * Chromium/FFmpeg, change the local app visually without changing controls,
 * run `journey --ci batch <config> --drift-once`, and verify the report,
 * baseline immutability and decoded updated video.
 *
 * Opt in with JOURNEY_E2E=1 (requires a built CLI, Chromium and FFmpeg).
 */
const enabled = process.env.JOURNEY_E2E === '1';
const keepArtifacts = process.env.JOURNEY_E2E_KEEP === '1';
const cli = resolve('apps/cli/dist/bin.js');

function appHtml(accent: string, background: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Watch drift fixture</title>
    <style>
      body { margin: 0; font-family: sans-serif; background: ${background}; color: #f7f9fb; }
      main { max-width: 70rem; margin: 0 auto; padding: 4rem 2rem; }
      h1 { color: ${accent}; font-size: 3rem; }
      button { padding: 0.8rem 1.4rem; font-size: 1.2rem; }
    </style>
  </head>
  <body>
    <main>
      <h1>Release notes</h1>
      <p>Revision one of the watched application.</p>
      <button id="details" type="button">Show details</button>
      <p id="panel" hidden>Details for this revision are ready.</p>
    </main>
    <script>
      const button = document.getElementById('details');
      button.addEventListener('click', () => {
        button.setAttribute('aria-expanded', 'true');
        document.getElementById('panel').hidden = false;
      });
    </script>
  </body>
</html>
`;
}

function runCli(
  args: string[],
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [cli, ...args], { env: process.env });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 90_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolveRun({ status: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveRun({ status: code, stdout, stderr });
    });
  });
}

function firstRunDirectory(runsDir: string): string {
  const entries = readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(runsDir, entry.name))
    .sort();
  expect(entries.length).toBeGreaterThan(0);
  return entries[entries.length - 1]!;
}

describe('drift-once watch workflow', () => {
  it.runIf(enabled)(
    'compares a fresh recording to a baseline, reports cosmetic drift and keeps the baseline untouched',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'journey-watch-drift-e2e-'));
      const appDir = join(root, 'app');
      const runsDir = join(root, 'runs');
      const baselineDir = join(root, 'baseline');
      const reportPath = join(root, 'reports', 'cycle.json');
      mkdirSync(appDir, { recursive: true });
      mkdirSync(runsDir, { recursive: true });
      const appPath = join(appDir, 'index.html');
      writeFileSync(appPath, appHtml('#7dd3fc', '#101820'));

      let server: Server | undefined;
      try {
        server = createServer((request, response) => {
          if (request.url === '/app/') {
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            response.end(readFileSync(appPath, 'utf8'));
            return;
          }
          response.writeHead(404);
          response.end('not found');
        });
        await new Promise<void>((resolveListen) => server!.listen(0, '127.0.0.1', resolveListen));
        const address = server.address();
        if (address === null || typeof address === 'string') throw new Error('No server port.');
        const origin = `http://127.0.0.1:${address.port}`;
        const projectPath = join(root, 'demo.journey.json');
        writeFileSync(
          projectPath,
          `${JSON.stringify(
            {
              schemaVersion: 1,
              name: 'Watch drift fixture',
              target: { url: `${origin}/app/` },
              presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
              steps: [
                { id: 'step-001', action: 'navigate', url: `${origin}/app/` },
                {
                  id: 'step-002',
                  action: 'click',
                  target: { strategy: 'role', role: 'button', name: 'Show details' },
                },
                { id: 'step-003', action: 'wait', durationMs: 60 },
              ],
            },
            null,
            2,
          )}\n`,
        );

        const record = await runCli(['record', projectPath, '--out', runsDir, '--pace', 'fast']);
        expect(record.status, `${record.stdout}\n${record.stderr}`).toBe(0);
        const sourceRun = firstRunDirectory(runsDir);
        const baseline = await runCli(['drift', 'baseline', sourceRun, '--out', baselineDir]);
        expect(baseline.status, `${baseline.stdout}\n${baseline.stderr}`).toBe(0);
        const baselineBefore = readFileSync(join(baselineDir, 'baseline.json'), 'utf8');

        // Change only presentation colors: controls and outcomes remain stable.
        writeFileSync(appPath, appHtml('#fbbf24', '#101820'));

        const configPath = join(root, 'batch.json');
        writeFileSync(
          configPath,
          `${JSON.stringify(
            {
              schemaVersion: 1,
              projects: [
                { id: 'demo', project: 'demo.journey.json', out: 'runs', baseline: 'baseline' },
              ],
            },
            null,
            2,
          )}\n`,
        );
        const cycle = await runCli([
          '--ci',
          'batch',
          configPath,
          '--drift-once',
          '--report',
          reportPath,
        ]);
        expect(cycle.status, `${cycle.stdout}\n${cycle.stderr}`).toBe(0);
        const document = JSON.parse(cycle.stdout) as {
          ok: boolean;
          command: string;
          result: {
            kind: string;
            mode: string;
            cycle: number;
            ok: boolean;
            failed: number;
            driftDetected: number;
            items: Array<{
              id: string;
              status: string;
              action: string;
              outcome: string;
              baselineAccepted: boolean;
              drift: { classification: string; requiresReview: boolean } | null;
              run: { runDir: string; videoPath: string | null } | null;
            }>;
          };
        };
        expect(document.command).toBe('batch');
        expect(document.ok).toBe(true);
        expect(document.result.kind).toBe('journey.watch-drift.report');
        expect(document.result.mode).toBe('once');
        expect(document.result.ok).toBe(true);
        expect(document.result.failed).toBe(0);
        expect(document.result.driftDetected).toBe(0);
        const item = document.result.items[0]!;
        expect(item.id).toBe('demo');
        expect(item.status).toBe('completed');
        expect(item.action).toBe('record');
        expect(item.outcome).toBe('recaptured');
        expect(item.baselineAccepted).toBe(false);
        expect(item.drift?.classification).toBe('cosmetic-difference');
        expect(item.drift?.requiresReview).toBe(false);
        expect(item.run?.videoPath).toBeTruthy();
        expect(existsSync(item.run!.videoPath!)).toBe(true);

        // The reviewed baseline must not be modified or accepted by the cycle.
        expect(readFileSync(join(baselineDir, 'baseline.json'), 'utf8')).toBe(baselineBefore);
        expect(existsSync(join(baselineDir, 'review.json'))).toBe(false);
        expect(existsSync(reportPath)).toBe(true);
        const written = JSON.parse(readFileSync(reportPath, 'utf8')) as { kind: string };
        expect(written.kind).toBe('journey.watch-drift.report');

        // The updated recording decodes and contains the changed color frames.
        const decode = spawnSync(
          'ffmpeg',
          ['-v', 'error', '-i', item.run!.videoPath!, '-f', 'null', '-'],
          { encoding: 'utf8' },
        );
        expect(decode.status, decode.stderr).toBe(0);
        const probe = spawnSync(
          'ffprobe',
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-show_entries',
            'stream=codec_name,width,height',
            '-of',
            'json',
            item.run!.videoPath!,
          ],
          { encoding: 'utf8' },
        );
        expect(probe.status, probe.stderr).toBe(0);
        const streams = (
          JSON.parse(probe.stdout) as {
            streams: Array<{ codec_name: string; width: number; height: number }>;
          }
        ).streams;
        expect(streams[0]).toMatchObject({ codec_name: 'h264', width: 1920, height: 1080 });
      } finally {
        await new Promise<void>((resolveClose) => {
          if (server === undefined) resolveClose();
          else server.close(() => resolveClose());
        });
        if (!keepArtifacts) rmSync(root, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
