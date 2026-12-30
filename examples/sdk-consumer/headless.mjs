/**
 * Headless automation example: validate, record through real Chromium and
 * export MP4 through FFmpeg, all through @journey/sdk. It needs Playwright
 * Chromium and FFmpeg on PATH (or PLAYWRIGHT_BROWSERS_PATH), but no model
 * provider, credentials or network access outside loopback.
 */
import { createServer } from 'node:http';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJourney } from '@journey/sdk';

const here = dirname(fileURLToPath(import.meta.url));
const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Journey SDK consumer</title>
    <style>
      body { font-family: sans-serif; margin: 4rem; background: #101418; color: #f5f7fa; }
      button { font: inherit; padding: 0.75rem 1.25rem; }
      #result { margin-top: 1.5rem; font-size: 1.5rem; color: #8fe3a8; }
    </style>
  </head>
  <body>
    <main>
      <h1>Journey SDK headless consumer</h1>
      <button id="show" type="button">Show message</button>
      <p id="result" hidden>Hello from Journey SDK</p>
      <script>
        document.getElementById('show').addEventListener('click', () => {
          const result = document.getElementById('result');
          result.hidden = false;
        });
      </script>
    </main>
  </body>
</html>`;

const server = createServer((request, response) => {
  if (request.url === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(html);
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

try {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Could not resolve the local example server address.');
  }
  const url = `http://127.0.0.1:${address.port}/`;
  const journey = createJourney({ runsDir: join(here, 'runs') });
  const project = {
    schemaVersion: 1,
    name: 'SDK headless consumer',
    target: { url },
    presentation: {
      width: 1280,
      height: 720,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
    },
    steps: [
      { id: 'step-001', action: 'navigate', url },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Show message' },
      },
      {
        id: 'step-003',
        action: 'assert',
        target: { strategy: 'css', selector: '#result' },
        text: 'Hello from Journey SDK',
      },
      { id: 'step-004', action: 'wait', durationMs: 300 },
    ],
  };

  const validation = journey.validateProject(project);
  if (!validation.valid) {
    throw new Error(
      `The example project did not validate: ${validation.issues.map((issue) => issue.message).join('; ')}`,
    );
  }

  const progress = [];
  const recording = await journey.record(project, {
    skipExport: true,
    headed: false,
    pace: 'fast',
    theme: 'dark',
    deviceScaleFactor: 1,
    onEvent: (event) => {
      if (event.type === 'progress') progress.push(event.message);
    },
  });

  const exported = await journey.exportRun(recording.runDir, {
    outputPath: join(recording.runDir, 'sdk-consumer.mp4'),
    format: 'mp4',
    quality: 'draft',
  });
  const videoBytes = statSync(exported.outputPath).size;
  const manifest = journey
    .listRuns(join(here, 'runs'))
    .find((run) => run.id === recording.runDir.split(/[\\/]/).pop());
  if (videoBytes <= 0 || exported.format !== 'mp4' || manifest?.status !== 'completed') {
    throw new Error('The exported SDK recording did not produce a completed MP4.');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        source: 'packed @journey/sdk',
        recording: {
          frames: recording.frameCount,
          capturedBytes: manifest.framesBytes ?? null,
          manifestStatus: manifest.status,
        },
        export: {
          format: exported.format,
          videoBytes,
          progressEvents: progress.length,
        },
      },
      null,
      2,
    ),
  );
} finally {
  await new Promise((resolve) => server.close(resolve));
}
