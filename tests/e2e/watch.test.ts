import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Real multi-cycle watch-mode qualification: a local application changes on
 * disk, the CLI watcher records the new revision with Chromium and FFmpeg,
 * recovers after a failed recording and a temporarily invalid project, and
 * exits cleanly on SIGINT without leaving browser or encoder processes.
 *
 * Opt in with JOURNEY_E2E=1 (requires a built CLI, Chromium and FFmpeg).
 */
const enabled = process.env.JOURNEY_E2E === '1';
const keepArtifacts = process.env.JOURNEY_E2E_KEEP === '1';

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function writeAtomic(path: string, content: string): void {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function appHtml(
  revision: string,
  heading: string,
  accent: string,
  includeButton: boolean,
): string {
  const control = includeButton
    ? '<button id="details" type="button">Show details</button><p id="panel" hidden>Details for this revision are ready.</p>'
    : '<p id="unavailable">Details are temporarily unavailable.</p>';
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Watch fixture ${revision}</title>
    <style>
      body { margin: 0; font-family: sans-serif; background: #101820; color: #f7f9fb; }
      main { max-width: 70rem; margin: 0 auto; padding: 4rem 2rem; }
      h1 { color: ${accent}; font-size: 3rem; }
      button { padding: 0.8rem 1.4rem; font-size: 1.2rem; }
    </style>
  </head>
  <body data-revision="${revision}">
    <main>
      <h1>${heading}</h1>
      <p>Revision ${revision} of the watched application.</p>
      ${control}
    </main>
    <script>
      const button = document.getElementById('details');
      if (button) {
        button.addEventListener('click', () => {
          button.setAttribute('aria-expanded', 'true');
          document.getElementById('panel').hidden = false;
        });
      }
    </script>
  </body>
</html>
`;
}

function projectDocument(origin: string, waitMs: number): unknown {
  return {
    schemaVersion: 1,
    name: 'Watch fixture demo',
    target: { url: `${origin}/app/` },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      { id: 'step-001', action: 'navigate', url: `${origin}/app/` },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Show details' },
      },
      { id: 'step-003', action: 'wait', durationMs: waitMs },
    ],
  };
}

interface RunSummary {
  directory: string;
  manifest: {
    id: string;
    status: string;
    video: string | null;
    createdAt: string;
    failure?: { message?: string };
  };
}

function readRuns(runsDir: string): RunSummary[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const manifestPath = join(runsDir, entry.name, 'run.json');
      if (!existsSync(manifestPath)) return undefined;
      try {
        return {
          directory: join(runsDir, entry.name),
          manifest: JSON.parse(readFileSync(manifestPath, 'utf8')) as RunSummary['manifest'],
        };
      } catch {
        return undefined;
      }
    })
    .filter((entry): entry is RunSummary => entry !== undefined)
    .sort(
      (left, right) =>
        left.manifest.createdAt.localeCompare(right.manifest.createdAt) ||
        left.directory.localeCompare(right.directory),
    );
}

interface VideoProbe {
  codec: string | undefined;
  width: number | undefined;
  height: number | undefined;
  fps: number;
  hasAudio: boolean;
  duration: number;
}

function probeVideo(path: string): VideoProbe {
  const probe = JSON.parse(
    spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_type,width,height,r_frame_rate:format=duration',
        '-of',
        'json',
        path,
      ],
      { encoding: 'utf8' },
    ).stdout,
  ) as {
    streams?: Array<{
      codec_name?: string;
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
    }>;
    format?: { duration?: string };
  };
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const [numerator, denominator] = (video?.r_frame_rate ?? '0/1').split('/').map(Number);
  return {
    codec: video?.codec_name,
    width: video?.width,
    height: video?.height,
    fps: (numerator ?? 0) / (denominator ?? 1),
    hasAudio: probe.streams?.some((stream) => stream.codec_type === 'audio') ?? false,
    duration: Number(probe.format?.duration),
  };
}

function verifyVideo(path: string): string {
  expect(existsSync(path)).toBe(true);
  const probe = probeVideo(path);
  expect(probe.codec).toBe('h264');
  expect(probe.width).toBe(1920);
  expect(probe.height).toBe(1080);
  expect(probe.fps).toBeCloseTo(30, 0);
  expect(probe.hasAudio).toBe(false);
  expect(probe.duration).toBeGreaterThan(1);
  const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  expect(decode.status, decode.stderr).toBe(0);
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * On Linux, return processes whose process group is `pgid`. The CLI child is
 * started as a process-group leader, so Chromium and FFmpeg descendants keep
 * the same group even if they are re-parented after the CLI exits.
 */
function processesInGroup(pgid: number): number[] {
  if (process.platform !== 'linux' || !existsSync('/proc')) return [];
  const members: number[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const closing = stat.lastIndexOf(')');
      if (closing < 0) continue;
      const fields = stat
        .slice(closing + 2)
        .trim()
        .split(/\s+/);
      // state, ppid, pgrp
      if (Number(fields[2]) === pgid) members.push(Number(entry));
    } catch {
      // A process can exit while /proc is scanned.
    }
  }
  return members;
}

describe.skipIf(!enabled)('watch mode end-to-end', () => {
  it('re-records real application changes, recovers from failures and cleans up on cancel', async () => {
    const cliPath = resolve('apps/cli/dist/bin.js');
    expect(existsSync(cliPath), `missing built CLI at ${cliPath}`).toBe(true);

    if (keepArtifacts) mkdirSync(join(resolve('artifacts/e2e')), { recursive: true });
    const root = keepArtifacts
      ? mkdtempSync(join(resolve('artifacts/e2e'), 'watch-'))
      : mkdtempSync(join(tmpdir(), 'journey-watch-e2e-'));
    const appDir = join(root, 'app');
    const runsDir = join(root, 'runs');
    const projectPath = join(root, 'demo.journey.json');
    const configPath = join(root, 'batch.json');
    const reportPath = join(root, 'batch-report.json');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'index.html'), appHtml('01', 'Watch Demo One', '#7ad7ff', true));

    const server: Server = createServer((request, response) => {
      try {
        const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
        if (pathname !== '/app/' && pathname !== '/app/index.html') {
          response.writeHead(404).end('Not found');
          return;
        }
        const data = readFileSync(join(appDir, 'index.html'));
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(data);
      } catch {
        response.writeHead(500).end('Temporarily broken');
      }
    });
    await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('No server address.');
    const origin = `http://127.0.0.1:${address.port}`;
    let child: ChildProcess | undefined;

    try {
      writeAtomic(projectPath, `${JSON.stringify(projectDocument(origin, 500), null, 2)}\n`);
      writeAtomic(
        configPath,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            concurrency: 1,
            out: 'runs',
            watchPaths: ['app'],
            projects: [{ id: 'watched', project: 'demo.journey.json' }],
          },
          null,
          2,
        )}\n`,
      );

      const cli = spawn(
        process.execPath,
        [cliPath, 'batch', configPath, '--watch', '--report', reportPath],
        {
          cwd: root,
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
        },
      );
      child = cli;
      let output = '';
      cli.stdout!.setEncoding('utf8');
      cli.stderr!.setEncoding('utf8');
      cli.stdout!.on('data', (chunk: string) => {
        output += chunk;
      });
      cli.stderr!.on('data', (chunk: string) => {
        output += chunk;
      });
      const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolveExit, rejectExit) => {
          cli.once('error', rejectExit);
          cli.once('exit', (code, signal) => resolveExit({ code, signal }));
        },
      );

      const waitFor = async <T>(
        condition: () => T | undefined | false | null,
        description: string,
        timeoutMs = 90_000,
      ): Promise<T> => {
        const deadline = Date.now() + timeoutMs;
        let lastError: unknown;
        while (Date.now() < deadline) {
          try {
            const value = condition();
            if (value) return value;
          } catch (error) {
            lastError = error;
          }
          if (cli.exitCode !== null || cli.signalCode !== null) {
            throw new Error(
              `CLI exited (${String(cli.exitCode ?? cli.signalCode)}) while waiting for ${description}.\n${output}`,
            );
          }
          await delay(50);
        }
        throw new Error(
          `Timed out waiting for ${description}${lastError instanceof Error ? `: ${lastError.message}` : ''}.\n${output}`,
        );
      };

      const completed = (): RunSummary[] =>
        readRuns(runsDir).filter((run) => run.manifest.status === 'completed');
      const completedVideoHashes = (): string[] =>
        completed().map((run) => {
          const video = join(run.directory, run.manifest.video ?? 'demo.mp4');
          return verifyVideo(video);
        });

      await waitFor(() => output.includes('[watch] Watching'), 'watcher startup');
      await waitFor(() => completed().length === 1, 'initial recording');
      const firstHash = completedVideoHashes()[0]!;
      const firstRunIds = completed().map((run) => run.manifest.id);
      expect(new Set(firstRunIds).size).toBe(1);

      // A real application revision triggers a second automatic recording.
      writeAtomic(join(appDir, 'index.html'), appHtml('02', 'Watch Demo Two', '#ffb86b', true));
      await waitFor(() => completed().length === 2, 'recording after the first app change');
      const secondHash = completedVideoHashes()[1]!;
      expect(secondHash).not.toBe(firstHash);
      expect(new Set(completed().map((run) => run.manifest.id)).size).toBe(2);

      // A broken application revision fails the recording, then a fixed
      // revision recovers without restarting the watcher.
      writeAtomic(join(appDir, 'index.html'), appHtml('03', 'Watch Demo Broken', '#ff6b6b', false));
      await waitFor(
        () => readRuns(runsDir).some((run) => run.manifest.status === 'failed'),
        'failed recording for broken app revision',
      );
      const failedRun = readRuns(runsDir).find((run) => run.manifest.status === 'failed')!;
      expect(existsSync(join(failedRun.directory, 'demo.mp4'))).toBe(false);

      writeAtomic(join(appDir, 'index.html'), appHtml('04', 'Watch Demo Four', '#9dff8a', true));
      await waitFor(() => completed().length === 3, 'recovery after the failed recording');
      const thirdHash = completedVideoHashes()[2]!;
      expect(thirdHash).not.toBe(firstHash);
      expect(thirdHash).not.toBe(secondHash);

      // A temporarily incomplete project file fails the batch cycle and is
      // recorded as a normal failure; restoring it starts the next cycle.
      const validProject = `${JSON.stringify(projectDocument(origin, 500), null, 2)}\n`;
      const reportBeforeInvalid = existsSync(reportPath)
        ? (JSON.parse(readFileSync(reportPath, 'utf8')) as { finishedAt?: string })
        : {};
      writeAtomic(projectPath, '{ "schemaVersion": 1, "projects": [');
      await waitFor(() => {
        if (!existsSync(reportPath)) return false;
        const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
          failed?: number;
          finishedAt?: string;
          items?: Array<{ error?: string }>;
        };
        if (
          report.failed === 1 &&
          report.finishedAt !== reportBeforeInvalid.finishedAt &&
          report.items?.[0]?.error !== undefined
        ) {
          return report;
        }
        return false;
      }, 'failed cycle for the temporarily incomplete project file');
      writeAtomic(projectPath, validProject);
      await waitFor(() => completed().length === 4, 'recovery after the invalid project edit');
      verifyVideo(join(completed()[3]!.directory, completed()[3]!.manifest.video ?? 'demo.mp4'));

      // Cancel an in-flight recording with SIGINT. The cycle starts after a
      // project edit that adds a long wait so the interrupt lands mid-capture.
      const runDirectoryCount = (): number =>
        existsSync(runsDir)
          ? readdirSync(runsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
              .length
          : 0;
      const runCountBeforeCancel = runDirectoryCount();
      const logLengthBeforeCancel = output.length;
      writeAtomic(projectPath, `${JSON.stringify(projectDocument(origin, 8_000), null, 2)}\n`);
      await waitFor(() => {
        const runs = runDirectoryCount() > runCountBeforeCancel;
        const started = output.slice(logLengthBeforeCancel).includes('Starting capture');
        return runs && started;
      }, 'in-flight recording before SIGINT');
      if (process.platform === 'linux') {
        expect(processesInGroup(cli.pid!).length).toBeGreaterThan(0);
      }
      cli.kill('SIGINT');
      const exit = await Promise.race([
        exitPromise,
        delay(20_000).then(() => {
          throw new Error(`CLI did not exit after SIGINT.\n${output}`);
        }),
      ]);
      expect(exit.code === null || typeof exit.code === 'number').toBe(true);

      await waitFor(
        () => readRuns(runsDir).some((run) => run.manifest.status === 'cancelled'),
        'cancelled run manifest after SIGINT',
      );
      const cancelledRun = readRuns(runsDir).find((run) => run.manifest.status === 'cancelled')!;
      expect(existsSync(join(cancelledRun.directory, 'demo.mp4'))).toBe(false);

      // Browser and encoder descendants must not outlive the CLI.
      if (process.platform === 'linux') {
        const deadline = Date.now() + 10_000;
        while (processesInGroup(cli.pid!).length > 0 && Date.now() < deadline) {
          await delay(100);
        }
        expect(processesInGroup(cli.pid!)).toEqual([]);
      }

      // Watchers are gone after exit: a later app edit cannot create a run.
      const runsAtExit = readRuns(runsDir).length;
      writeAtomic(join(appDir, 'index.html'), appHtml('05', 'After Stop', '#ffffff', true));
      await delay(700);
      expect(readRuns(runsDir).length).toBe(runsAtExit);
    } finally {
      if (child !== undefined && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGINT');
        await Promise.race([
          new Promise<void>((resolveExit) => child?.once('exit', () => resolveExit())),
          delay(10_000),
        ]);
        if (child.exitCode === null && child.signalCode === null && process.platform !== 'win32') {
          try {
            process.kill(-child.pid!, 'SIGKILL');
          } catch {
            // The process group already exited.
          }
        }
      }
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      if (keepArtifacts) {
        console.log(`Watch qualification artifacts kept in ${root}`);
      } else {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 300_000);
});
