/**
 * Short landscape recording for navigation whip-zoom qualification (local fixture).
 */
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const corePath = join(root, 'packages', 'core', 'dist', 'index.js');
const core = await import(pathToFileURL(corePath).href);
const { recordProject } = core;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
<html><body style="margin:0;font-family:sans-serif;background:#0f172a;color:#e2e8f0">
<header style="padding:16px;border-bottom:1px solid #334155">
  <button type="button" id="reports">Reports</button>
</header>
<main style="padding:24px"><h1>Overview</h1><p>Navigation whip fixture.</p></main>
<script>
document.getElementById('reports').addEventListener('click', () => {
  history.pushState({}, '', '/reports');
  document.querySelector('h1').textContent = 'Reports';
});
</script></body></html>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const outDir = join(root, 'artifacts', 'velocity', 'motion-nav-whip');
mkdirSync(outDir, { recursive: true });
const recorded = await recordProject(
  {
    schemaVersion: 1,
    name: 'Nav whip',
    target: { url: base },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      { id: 'step-001', action: 'navigate', url: base },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Reports' },
      },
      { id: 'step-003', action: 'navigate', url: `${base}/reports` },
      { id: 'step-004', action: 'wait', durationMs: 600 },
    ],
  },
  { outputDir: outDir, pace: 'fast' },
);
const video = recorded.videoPath;
if (!video) throw new Error('no video');
const stamped = join(outDir, 'nav-whip.mp4');
spawnSync('ffmpeg', ['-y', '-i', video, '-c', 'copy', stamped], { stdio: 'inherit' });
const timeline = JSON.parse(
  await import('node:fs').then((fs) =>
    fs.readFileSync(join(recorded.runDir, 'timeline.json'), 'utf8'),
  ),
);
const navAt = (timeline.events ?? []).find(
  (e) => e.type === 'navigate' && e.url?.includes('reports'),
);
const clickAt = (timeline.events ?? []).find((e) => e.type === 'click');
for (const [label, event] of [
  ['click', clickAt],
  ['navigate', navAt],
]) {
  if (!event) continue;
  const t = Math.max(0.05, event.tMs / 1000 + 0.2);
  spawnSync(
    'ffmpeg',
    [
      '-y',
      '-ss',
      String(t),
      '-i',
      stamped,
      '-frames:v',
      '1',
      '-update',
      '1',
      join(outDir, `frame-${label}.jpg`),
    ],
    { stdio: 'inherit' },
  );
}
writeFileSync(
  join(outDir, 'meta.json'),
  `${JSON.stringify({ video: stamped, timeline }, null, 2)}\n`,
);
server.close();
console.log(`nav whip evidence -> ${stamped}`);
