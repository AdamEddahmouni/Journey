import { existsSync, readFileSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';

const root = resolve('.');
const fixtureExe = join(root, 'artifacts/agent-m1/fixture/journey-fixture.exe');
const dir = join(root, 'artifacts/agent-m1/manual-confirm');
rmSync(dir, { recursive: true, force: true });
import { mkdirSync } from 'node:fs';
mkdirSync(dir, { recursive: true });
const fixture = spawn(
  fixtureExe,
  ['--state', join(dir, 'fixture-state.json'), '--layout', join(dir, 'fixture-layout.json')],
  { stdio: 'ignore' },
);
for (let i = 0; i < 50 && !existsSync(join(dir, 'fixture-layout.json')); i += 1) {
  await new Promise((r) => setTimeout(r, 100));
}
const electron = spawn(
  resolve('apps/desktop/node_modules/electron/dist/electron.exe'),
  [
    resolve('apps/desktop'),
    '--qualify-script',
    resolve('artifacts/agent-m1/test-confirm.json'),
    '--qualify-out',
    dir,
    '--qualify-max-actions',
    '10',
    '--qualify-instruction',
    'Delete record',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
electron.stdout.on('data', (d) => process.stdout.write(d));
electron.stderr.on('data', (d) => process.stderr.write(d));
const waitFor = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};
const events = () =>
  existsSync(join(dir, 'events.jsonl'))
    ? readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
console.log(
  'waiting pending',
  await waitFor(() => events().some((e) => e.event === 'pending' && e.pending?.length > 0)),
);
await new Promise((r) => setTimeout(r, 1000));
const ps = (args) => {
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      resolve('scripts/lib/m1-ui.ps1'),
      ...args,
    ],
    { encoding: 'utf8' },
  );
  if (r.stderr) console.error('ps stderr', r.stderr);
  return r.stdout.trim();
};
const wins = JSON.parse(ps(['-Action', 'windows', '-ProcessId', String(electron.pid)]));
console.log('electron windows', wins);
const overlay = wins.windows.find((w) => w.title.includes('Journey Desktop'));
if (overlay) {
  console.log('overlay elements', ps(['-Action', 'elements', '-Hwnd', String(overlay.hwnd)]));
}
const probe = JSON.parse(ps(['-Action', 'tray-probe']));
console.log(
  'tray probe opened',
  probe.opened,
  'windows',
  JSON.stringify(probe.windows),
  'journey',
  JSON.stringify(probe.journey),
);
console.log(
  'events tail',
  events()
    .slice(-6)
    .map((e) => e.event + (e.state ? ':' + e.state : '') + (e.trigger ? ':' + e.trigger : ''))
    .join('\n'),
);
electron.kill();
fixture.kill();
await new Promise((r) => setTimeout(r, 400));
