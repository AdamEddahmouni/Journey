# Agent M0 spike implementation plan

<!-- docs-status:historical -->

> **Historical record (M0 closed).** This is the original implementation plan. Unchecked boxes show
> the original planning state, not pending work. M0 closed through the retrospective in
> [agent-m0-spike-report.md](agent-m0-spike-report.md); this document is not current status or
> policy.

> **For agentic workers:** This is the first executable slice of the desktop agent program
> ([agent-master-plan.md](agent-master-plan.md)). Work through it task by task. Steps use checkbox
> (`- [ ]`) syntax. The spike code is disposable: only the report and the decision updates merge.

**Goal:** Measure, on Windows, whether the desktop approach is viable, and decide the shell (D1)
and the first local model (D8) with evidence instead of opinion.

**Architecture:** A throwaway shell with a transparent overlay, PowerShell Win32 probes for
capture, accessibility and input, and a Node script that sends one frame to a local
OpenAI-compatible model endpoint. A final orchestrator measures the full
capture -> encode -> model -> parse -> act chain and writes a latency report.

**Tech Stack:** Node 22, Electron (candidate shell), Tauri (candidate shell), PowerShell 5.1 with
.NET Framework for Win32 probes, llama.cpp server or vLLM served over an OpenAI-compatible HTTP API.

## Global Constraints

- Windows 11 x64 reference machine. Record CPU, GPU, RAM and screen resolution in the report
  before any measurement.
- Local only: no telemetry, no external network. The model endpoint is localhost.
- Never attempt to bypass UAC, the secure desktop, or any OS permission prompt. A refusal is a
  recorded result.
- The spike code lives in `spikes/agent-m0/` and is deleted before merge. The merged artifacts are
  `docs/engineering/agent-m0-spike-report.md` and the resolved decisions in the master plan.
- Provisional thresholds are findings, not promises: input p95 under 20 ms, capture at least
  10 fps at 1920x1080 with encoded deltas under 2 MB/s, local model TTFT under 2 s, grounding
  accuracy at least 80% on 20 fixtures, end-to-end p50 under 3 s per action.
- Every task ends with a commit on the spike branch, even when the result is negative.
- Before writing any prototype, check the portfolio reuse shortlist (Task 0). Reused code keeps a
  provenance note.
- Commit messages must use a type the repository's commitlint allows (`build`, `chore`, `ci`,
  `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`). The spike tasks use
  `chore(agent): ...`.

---

### Task 0: Portfolio reuse check

**Files:**

- Create: `spikes/agent-m0/portfolio.json` (not committed; reproducible from the command)
- Create: `spikes/agent-m0/reuse-shortlist.md`

**Interfaces:**

- Produces: a shortlist of existing repositories or folders that may already contain overlay,
  capture, input, voice or model-client code. Every later task checks it before writing a
  prototype.

- [ ] **Step 1: Enumerate the GitHub repositories**

Run:

```powershell
New-Item -ItemType Directory -Force spikes/agent-m0 | Out-Null
gh repo list AdamEddahmouni --limit 200 --json name,description,isFork,primaryLanguage,updatedAt,url |
  Out-File spikes/agent-m0/portfolio.json -Encoding utf8
```

Expected: a JSON array with every repository, more than 130 entries.

- [ ] **Step 2: Enumerate local projects**

Run with the roots the user names (default shown):

```powershell
$roots = @('C:\Users\adame\Desktop', 'C:\Users\adame\Documents')
Get-ChildItem -Path $roots -Directory -Recurse -Depth 3 -Filter '.git' -Force -ErrorAction SilentlyContinue |
  ForEach-Object { $_.Parent.FullName } | Sort-Object -Unique
```

Expected: a list of local repository roots. The depth bound keeps the scan cheap.

- [ ] **Step 3: Triage by relevance**

Run:

```powershell
$repos = Get-Content spikes/agent-m0/portfolio.json -Raw | ConvertFrom-Json
$repos | Where-Object { "$($_.name) $($_.description)" -match 'overlay|capture|agent|voice|mcp|automation|electron|desktop|computer|browser|studio|ui|skill|prompt' } |
  Sort-Object updatedAt -Descending | Format-Table name, primaryLanguage, isFork, description -AutoSize
```

Expected: a candidate list. Write `reuse-shortlist.md` with one entry per candidate: why it
matters, which workstream it could serve, and whether it is a fork.

- [ ] **Step 4: Use the shortlist**

Before each prototype task, read the shortlist first. If a candidate has usable code, record
`reused: <repo>@<commit>` in the commit message or the report. If not, record why not (one line in
the report draft).

- [ ] **Step 5: Commit**

```powershell
git add spikes/agent-m0/reuse-shortlist.md
git commit -m "chore(agent): inventory the portfolio for reuse"
```

---

### Task 1: Spike scaffold and overlay shell

**Files:**

- Create: `spikes/agent-m0/package.json`
- Create: `spikes/agent-m0/main.js`
- Create: `spikes/agent-m0/overlay.html`
- Create: `spikes/agent-m0/.gitignore`

**Interfaces:**

- Produces: a running overlay window that later tasks capture, and a printed `startup-ms`.

- [ ] **Step 1: Create the package and install Electron**

Run:

```powershell
New-Item -ItemType Directory -Force spikes/agent-m0
Set-Location spikes/agent-m0
pnpm init
pnpm --ignore-workspace add -D electron
```

Expected: `electron` appears in `devDependencies` and `node_modules/.bin/electron` exists.
`--ignore-workspace` keeps the install out of the repository's workspace and lockfile. Set
`"main": "main.js"` in `package.json`: Electron launches the file named there.

- [ ] **Step 2: Write the overlay entry**

`spikes/agent-m0/main.js`:

```js
const { app, BrowserWindow, screen } = require('electron');

const startedAt = Date.now();

function createOverlay() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    x: 0,
    y: 0,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setContentProtection(true);
  win.once('ready-to-show', () => console.log('startup-ms', Date.now() - startedAt));
  win.loadFile('overlay.html');
}

app.whenReady().then(createOverlay);
app.on('window-all-closed', () => app.quit());
```

`spikes/agent-m0/overlay.html`:

```html
<!doctype html>
<html>
  <body style="margin: 0; background: transparent">
    <div
      id="badge"
      style="position: absolute; top: 24px; right: 24px; padding: 8px 12px;
      border-radius: 8px; background: #e5484d; color: white; font: 600 14px system-ui"
    >
      Journey overlay
    </div>
  </body>
</html>
```

`.gitignore`:

```
node_modules/
frames/
*.png
*.json
!package.json
```

- [ ] **Step 3: Run it**

Run:

```powershell
pnpm exec electron .
```

Expected: a red "Journey overlay" badge in the top-right corner, on top of every window, and a
`startup-ms <number>` line in the terminal. The badge does not steal clicks.

- [ ] **Step 4: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): add the overlay shell"
```

---

### Task 2: Overlay capture exclusion

**Files:**

- Create: `spikes/agent-m0/capture-gdi.ps1`
- Create: `spikes/agent-m0/capture-desktopcapturer.js`

**Interfaces:**

- Consumes: the running overlay from Task 1.
- Produces: `capture-gdi.png` and `capture-desktopcapturer.png`, and a recorded verdict per method.

- [ ] **Step 1: Capture with the GDI path**

`spikes/agent-m0/capture-gdi.ps1`:

```powershell
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save((Join-Path $PSScriptRoot 'capture-gdi.png'))
```

Run:

```powershell
powershell -NoProfile -File spikes/agent-m0/capture-gdi.ps1
```

Expected: `capture-gdi.png` exists. Open it and record whether the red badge appears.

- [ ] **Step 2: Capture with Electron's desktopCapturer (DWM-based)**

`spikes/agent-m0/capture-desktopcapturer.js`:

```js
const { app, desktopCapturer } = require('electron');
const fs = require('node:fs');

app.whenReady().then(async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1920, height: 1080 },
  });
  fs.writeFileSync('capture-desktopcapturer.png', sources[0].thumbnail.toPNG());
  app.quit();
});
```

Run (with the overlay from Task 1 still open):

```powershell
pnpm exec electron capture-desktopcapturer.js
```

Expected: `capture-desktopcapturer.png` exists. Record whether the badge appears.

- [ ] **Step 3: Record the verdict**

Write the result in the report draft: which capture methods honor
`WDA_EXCLUDEFROMCAPTURE` (the Electron docs say the exclusion applies from Windows 10 2004 for
DWM-based capture; GDI is the question being measured). Note that the exclusion takes effect on
the next composition, so a capture started immediately after `setContentProtection` can still
contain the window.

- [ ] **Step 4: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): measure overlay capture exclusion"
```

---

### Task 3: Tauri comparison

**Files:**

- Create: `spikes/agent-m0/tauri/` (generated project)

**Interfaces:**

- Consumes: nothing.
- Produces: a measurement row for startup and idle memory, and a note on the capture/input story.

- [ ] **Step 1: Scaffold a minimal Tauri app**

Run:

```powershell
Set-Location spikes/agent-m0
pnpm create tauri-app
```

Expected: answer the prompts with project name `tauri`, package manager `pnpm`, template
`vanilla`. A `spikes/agent-m0/tauri/` project is created.

- [ ] **Step 2: Run and measure**

Run (from `spikes/agent-m0/tauri`):

```powershell
pnpm tauri dev
```

Then, once the window is open and idle for 10 seconds:

```powershell
Get-Process | Where-Object { $_.ProcessName -like '*tauri*' } | Measure-Object -Property WorkingSet64 -Sum
```

Expected: the default Tauri window opens and a working-set sum is printed. For comparison, with the Electron overlay from Task 1 running:

```powershell
(Get-Process electron | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB
```

- [ ] **Step 3: Evaluate the engine story on paper**

Record: Tauri has no screen capture or input injection in core; it needs Rust crates or a Node
sidecar for this engine. Note what the measured memory difference would have to be to justify the
sidecar or a rewrite.

- [ ] **Step 4: Commit**

```powershell
git add spikes/agent-m0/tauri
git commit -m "chore(agent): scaffold the Tauri comparison"
```

---

### Task 3b: Decide the shell (D1)

- [ ] Compare the Task 1-3 measurements against the constraints: does Electron satisfy capture,
      input, overlay exclusion and a reasonable idle memory? Does Tauri offer a measured advantage
      large enough to pay for the sidecar?
- [ ] Record the decision and the numbers in the report, and update D1 in the master plan's
      decision register.

---

### Task 4: Capture prototype and frame deltas

**Files:**

- Create: `spikes/agent-m0/capture-loop.ps1`
- Create: `spikes/agent-m0/delta-encode.mjs`

**Interfaces:**

- Produces: `frames/frame-0001.png` ... `frames/frame-N.png` and `capture.json` with
  `{ frames, msP50, msP95, bytesRaw, bytesJpeg }`.

- [ ] **Step 1: Capture a burst**

`spikes/agent-m0/capture-loop.ps1`:

```powershell
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
New-Item -ItemType Directory -Force frames | Out-Null
$times = @()
for ($i = 1; $i -le 20; $i++) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bmp.Save((Join-Path 'frames' ('frame-{0:d4}.png' -f $i)))
  $g.Dispose(); $bmp.Dispose()
  $sw.Stop()
  $times += $sw.ElapsedMilliseconds
  Start-Sleep -Milliseconds 100
}
$times | Measure-Object -Average -Maximum
```

Run:

```powershell
powershell -NoProfile -File spikes/agent-m0/capture-loop.ps1
```

Expected: 20 PNG files and an average/maximum capture time. Record them: the GDI path spawns a
process and saves PNGs, so it is expected to be slow - that is a finding, not a failure.

- [ ] **Step 2: Measure delta encoding**

`spikes/agent-m0/delta-encode.mjs` reads two consecutive frames, splits them into 64x64 tiles,
marks a tile changed when its bytes differ, and prints changed tiles and the encoded size of the
changed region as JPEG:

```js
import { readFileSync } from 'node:fs';

const [a, b] = process.argv.slice(2).map((f) => readFileSync(f));
const tile = 64 * 64 * 4; // RGBA bytes per tile
let changed = 0;
for (let offset = 0; offset + tile <= a.length; offset += tile) {
  if (!a.subarray(offset, offset + tile).equals(b.subarray(offset, offset + tile))) changed++;
}
console.log(JSON.stringify({ tiles: Math.floor(a.length / tile), changed }));
```

Run:

```powershell
node spikes/agent-m0/delta-encode.mjs spikes/agent-m0/frames/frame-0001.png spikes/agent-m0/frames/frame-0002.png
```

Expected: a JSON line with the tile count and changed tiles. Record it. (The PNG files are
compressed, so this only proves the pipeline shape; the report notes that a raw BGRA source is
what the production path will hash.)

- [ ] **Step 3: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): measure capture and frame deltas"
```

---

### Task 5: UI Automation probe

**Files:**

- Create: `spikes/agent-m0/uia-probe.ps1`

**Interfaces:**

- Produces: `uia.json` with `{ app, elements, ms }` per application.

- [ ] **Step 1: Read a real tree**

`spikes/agent-m0/uia-probe.ps1`:

```powershell
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children,
  [System.Windows.Automation.Condition]::TrueCondition)
foreach ($win in $wins) {
  $name = $win.Current.Name
  if (-not $name) { continue }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $elements = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition)
  $sw.Stop()
  [pscustomobject]@{ app = $name; elements = $elements.Count; ms = $sw.ElapsedMilliseconds }
}
```

Run with Notepad, Calculator and a browser open:

```powershell
powershell -NoProfile -File spikes/agent-m0/uia-probe.ps1
```

Expected: one row per top-level window with element counts and query times. Record the slowest
app. This is the evidence for the production rule "the tree is queried out of process with a
timeout".

- [ ] **Step 2: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): probe UI Automation cost"
```

---

### Task 6: Input injection

**Files:**

- Create: `spikes/agent-m0/input-probe.ps1`

**Interfaces:**

- Produces: a click and typed text in Notepad, and a dispatch latency number.

- [ ] **Step 1: Click and type**

`spikes/agent-m0/input-probe.ps1`:

```powershell
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
}
"@
Add-Type -AssemblyName System.Windows.Forms
$wshell = New-Object -ComObject wscript.shell
$wshell.AppActivate('Notepad') | Out-Null
Start-Sleep -Milliseconds 300
[Win32]::SetCursorPos(400, 300)
$sw = [System.Diagnostics.Stopwatch]::StartNew()
[Win32]::mouse_event([Win32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
[Win32]::mouse_event([Win32]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
$sw.Stop()
"click-ms $($sw.Elapsed.TotalMilliseconds)"
[System.Windows.Forms.SendKeys]::SendWait('hello from journey')
```

Run:

```powershell
powershell -NoProfile -File spikes/agent-m0/input-probe.ps1
```

Expected: Notepad focused, a click at (400,300), the text typed, and `click-ms <number>` printed.

- [ ] **Step 2: User priority check**

Run a loop that moves the cursor in a small circle for 20 seconds, and while it runs, move the real
mouse. Expected: the real mouse movement wins (the OS applies real input after synthetic input),
recorded as a manual observation. This is the evidence for the input-arbitration invariant.

- [ ] **Step 3: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): probe input injection"
```

---

### Task 7: Model round trip

**Files:**

- Create: `spikes/agent-m0/model-roundtrip.mjs`

**Interfaces:**

- Consumes: one PNG frame.
- Produces: `model-result.json` with `{ firstTokenMs, totalMs, text }`.

- [ ] **Step 1: Start a local model server**

Run (with the chosen runtime and model file - record the exact filename and quantization in the
report):

```powershell
llama-server -m <model.gguf> --port 8080 -c 8192
```

Expected: an OpenAI-compatible endpoint at `http://127.0.0.1:8080/v1`. If vLLM is used instead,
`vllm serve <model> --port 8080`. No model is downloaded by this plan; use what the machine has.

- [ ] **Step 2: Send one frame and measure streaming latency**

`spikes/agent-m0/model-roundtrip.mjs`:

```js
import { readFileSync, writeFileSync } from 'node:fs';

const endpoint = process.env.JOURNEY_AI_ENDPOINT ?? 'http://127.0.0.1:8080/v1';
const image = readFileSync(process.argv[2]).toString('base64');
const instruction = process.argv[3] ?? 'Click the OK button.';

const body = {
  model: process.env.JOURNEY_AI_MODEL ?? 'local',
  stream: true,
  messages: [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `${instruction}\nAnswer with JSON: {"action":"click","x":0,"y":0,"reason":"..."}`,
        },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${image}` } },
      ],
    },
  ],
};

const started = performance.now();
let firstTokenAt = 0;
let text = '';
const res = await fetch(`${endpoint}/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const decoder = new TextDecoder();
let buffer = '';
for await (const chunk of res.body) {
  buffer += decoder.decode(chunk, { stream: true });
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.startsWith('data: ')) continue;
    const data = line.slice(6).trim();
    if (data === '[DONE]') continue;
    const delta = JSON.parse(data).choices?.[0]?.delta?.content ?? '';
    if (delta && !firstTokenAt) firstTokenAt = performance.now() - started;
    text += delta;
  }
}
const result = { firstTokenMs: firstTokenAt, totalMs: performance.now() - started, text };
writeFileSync('model-result.json', JSON.stringify(result, null, 2));
console.log(result);
```

Run:

```powershell
node spikes/agent-m0/model-roundtrip.mjs spikes/agent-m0/frames/frame-0001.png
```

Expected: `model-result.json` with `firstTokenMs`, `totalMs` and the model's JSON text. If the
model does not return parseable JSON, record it - that is the evidence that the production adapter
needs a repair step.

- [ ] **Step 3: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): measure a local model round trip"
```

---

### Task 8: Model shortlist scoring

**Files:**

- Create: `spikes/agent-m0/fixtures/manifest.json`
- Create: `spikes/agent-m0/score-model.mjs`
- Create: `spikes/agent-m0/fixtures/*.png` (20 real screenshots)

**Interfaces:**

- Consumes: `model-roundtrip.mjs` behavior (reused as a function or duplicated inline).
- Produces: `model-scores.json` with `{ model, accuracy, firstTokenMsP50 }` per model.

- [ ] **Step 1: Build the fixture set**

Take 20 real screenshots of applications on the reference machine (not the overlay). Save them as
`fixtures/01.png` ... `fixtures/20.png`. For each, write a manifest row:

```json
{
  "file": "01.png",
  "instruction": "Click the Save button.",
  "target": { "x": 520, "y": 140, "w": 90, "h": 30 },
  "label": "Save"
}
```

- [ ] **Step 2: Score**

`spikes/agent-m0/score-model.mjs` runs the model round trip for each fixture, extracts the first JSON object from the reply, and counts a hit when the returned point is inside the target rectangle:

```js
const point = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
const hit = point.x >= t.x && point.x <= t.x + t.w && point.y >= t.y && point.y <= t.y + t.h;
```

Run once per candidate model (restart the server with each model, record the name):

```powershell
$env:JOURNEY_AI_MODEL = '<model>'
node spikes/agent-m0/score-model.mjs
```

Expected: an accuracy percentage and a median TTFT per model. At least two current open
vision-language models are scored; the report records the exact releases and versions used
because the field changes quickly.

- [ ] **Step 3: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): score the model shortlist"
```

---

### Task 9: End-to-end latency baseline

**Files:**

- Create: `spikes/agent-m0/e2e-latency.mjs`

**Interfaces:**

- Consumes: `capture-gdi.ps1`, `model-roundtrip.mjs` (as a child process), the policy stub.
- Produces: `latency.json` with per-stage p50/p95 and a success count.

- [ ] **Step 1: Orchestrate ten runs**

`spikes/agent-m0/e2e-latency.mjs`:

```js
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const runs = [];
for (let i = 0; i < 10; i++) {
  const t0 = performance.now();
  execFileSync('powershell', ['-NoProfile', '-File', 'spikes/agent-m0/capture-gdi.ps1']);
  const captured = performance.now();
  execFileSync('node', ['spikes/agent-m0/model-roundtrip.mjs', 'spikes/agent-m0/capture-gdi.png']);
  const model = JSON.parse(readFileSync('spikes/agent-m0/model-result.json', 'utf8'));
  const done = performance.now();
  runs.push({
    captureMs: captured - t0,
    modelMs: done - captured,
    totalMs: done - t0,
    firstTokenMs: model.firstTokenMs,
  });
}
const percentile = (values, p) =>
  values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];
const summary = {
  runs,
  p50: {
    captureMs: percentile(
      runs.map((r) => r.captureMs),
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
    totalMs: percentile(
      runs.map((r) => r.totalMs),
      0.95,
    ),
  },
};
writeFileSync('latency.json', JSON.stringify(summary, null, 2));
console.log(summary.p50, summary.p95);
```

Run:

```powershell
node spikes/agent-m0/e2e-latency.mjs
```

Expected: `latency.json` with ten runs and p50/p95 per stage. The GDI capture includes process startup, so the report separates "capture cost" from "process cost" and states which one dominates.

- [ ] **Step 2: Commit**

```powershell
git add spikes/agent-m0
git commit -m "chore(agent): measure end-to-end latency"
```

---

### Task 10: Spike report and decisions

**Files:**

- Create: `docs/engineering/agent-m0-spike-report.md`
- Modify: `docs/engineering/agent-master-plan.md` (decision register D1, D8)
- Delete: `spikes/agent-m0/`

**Interfaces:**

- Consumes: every measurement above.
- Produces: the report, the resolved decisions and the M1 go/no-go.

- [ ] **Step 1: Write the report**

Include, with the raw numbers: the hardware, one section per experiment, a verdict table against the provisional thresholds, the shell recommendation with its measurements, the model recommendation with its accuracy and speed, and the top latency bottleneck. Negative results are recorded, not deleted.

- [ ] **Step 2: Update the decision register**

Edit D1 and D8 in `docs/engineering/agent-master-plan.md` with the decision and its evidence, and change the header status if needed.

- [ ] **Step 3: Remove the spike code**

```powershell
Remove-Item -Recurse -Force spikes
```

- [ ] **Step 4: Validate and commit**

```powershell
pnpm docs:sync
pnpm check:docs
git add docs
git commit -m "docs(engineering): record the agent M0 spike"
```

Expected: `pnpm check:docs` passes and the commit contains only documentation.

---

## Self-review

- Every experiment answers a question the master plan needs: shell (D1), model (D8), latency and
  viability (M1 go/no-go).
- The portfolio reuse check (Task 0) precedes every prototype, so the plan never rewrites
  something that already exists.
- The tasks that depend on unverified library APIs are limited to Electron's content protection,
  which was checked against Context7, and the Win32 probes, which are standard .NET Framework
  members.
- No task requires a model download, a paid service or a permission bypass.
- The report is the only merged artifact; the code is explicitly disposable, consistent with the
  repository's rule that generated media and throwaway artifacts are not committed.
