# Journey Desktop

The Electron shell for Journey's experimental desktop agent. It is deliberately thin: the main
process wires windows, IPC, the agent engine and an embedded Studio window together, and the
decision logic lives in small testable modules.

The shell is experimental and Windows-only today. Scripted desktop input passed live qualification
on one Windows 11 desktop; model grounding is not qualified. Read the
[desktop agent guide](../../docs/usage/agent.md) for operator rules and the
[privacy guide](../../docs/product/privacy.md) for data handling. Architecture decisions are in
[ADR 0007](../../docs/decisions/0007-desktop-agent-os-automation.md),
[ADR 0008](../../docs/decisions/0008-desktop-capture-method.md),
[ADR 0009](../../docs/decisions/0009-desktop-project-schema.md) and
[ADR 0010](../../docs/decisions/0010-electron-desktop-shell.md).

## What is here

- `src/confirm.ts` - `ConfirmationQueue`, the only path a confirmation can take. An action is
  enqueued with `ask()`, surfaced with `pending()`, answered with `resolve(id, allowed)` or denied in
  bulk with `denyAll()`.
- `src/session.ts` - `runDesktopSession(deps, instruction, options)`, the glue between the shell and
  `runAgentSession` from `@journey/core`. It wraps the surface and planner to emit overlay statuses
  (`planning`, `acting`, `waiting`, `stopped`), routes confirmations through the
  `ConfirmationQueue`, and honours an `AbortSignal`. `createShellSurface(platform)` builds the
  desktop surface through the same platform factory as the CLI, so non-Windows platforms fail
  before any helper process starts; the caller disposes the returned handle.
- `src/main.ts` - Electron main process. It creates the overlay and control windows, the tray and
  the global shortcuts. It handles `agent:start`, `agent:confirm:request`,
  `agent:confirm:respond`, `agent:stop` and `studio:open`. `agent:start` builds the desktop surface
  through `createShellSurface()`, requires the configured AI endpoint, creates a vision-capable
  provider and model planner, and can opt in to `DesktopRecorder`. The Studio window starts a
  loopback Studio server on first use, with an ephemeral port and its per-process session token.
- `src/overlay-geometry.ts` - overlay size, margin and placement at the bottom-right of the primary
  work area.
- `src/overlay-window.ts` - the overlay window flags, web preferences and setup, shared by the
  desktop shell and the capture exclusion check's unprotected control overlay.
- `src/input-monitor.ts` - `startInputMonitor`, `parseInputMonitorLine`, `DoubleEscapeDetector`
  and `SyntheticInputGate`. It reports Windows hook input so the shell can tell the user's input
  from its own injected actions and stop on a double Escape; the hooks never swallow input.
- `src/preload.ts` / `src/preload.mts` - the context bridge exposing `window.journey`: `start`
  (with an optional `record` flag), `onStatus`, `onConfirm`, `respond`, `stop` and `openStudio`.
  The renderer gets no Node access.
- `src/renderer/` - the renderer UI. The overlay shows status, confirmation cards, a stop button
  and no start or studio controls. The control window adds the instruction field, Start button,
  **Record this session** checkbox and **Studio** button. Confirmation cards show the action
  summary, reasons, a bounded JSON payload, and Allow/Deny. Plain DOM, no framework.

## Configuration

The shell's model planner needs a configured AI provider. Use `JOURNEY_AI_PROVIDER`, its standard
key variable (or `JOURNEY_AI_API_KEY`) and `JOURNEY_AI_MODEL`, or the legacy OpenAI-compatible
variables:

```sh
JOURNEY_AI_BASE_URL=https://api.example.com/v1
JOURNEY_AI_API_KEY=...
JOURNEY_AI_MODEL=...
```

See [AI providers and API keys](../../docs/usage/ai-providers.md) for cloud provider presets and
environment variables. Optional: `JOURNEY_AI_TIMEOUT_MS`, `JOURNEY_AI_MAX_TOKENS`, and
`JOURNEY_AI_ALLOW_INSECURE_HTTP=1` for non-loopback plaintext HTTP. HTTPS (or a loopback endpoint)
is required for anything else. Without a valid provider configuration, Start reports an error
status instead of running.

The shell creates a provider with vision enabled and passes the surface capture to the planner.
Each proposal sends a desktop screenshot to the configured endpoint. The desktop shell has no
`--no-frames` toggle; use `pnpm journey agent --no-frames` from the CLI when screenshots must be
off. Model grounding remains unqualified.

## Data locations

- Session recordings and Studio runs: `artifacts/runs` under the working directory, or
  `JOURNEY_RUNS_DIR`.
- Saved Studio projects: `artifacts/projects` under the working directory, or
  `JOURNEY_PROJECTS_DIR`.
- Agent journals and recorded frames are sensitive. Review them before sharing. Without the
  record option, proposal screenshots are not saved as session frames, but they are still sent to
  the model endpoint.

## Run

From the repository root:

```sh
pnpm install
pnpm build
pnpm --filter @journey/desktop dev
```

`pnpm build` builds the workspace, including the Studio UI served in the embedded window and the
renderer entry points the shell loads. `apps/desktop` alone is not enough for the embedded Studio
window.

Tests (no display or Electron needed for the pure modules):

```sh
pnpm exec vitest run apps/desktop/src
```

Overlay capture exclusion check (Windows, real overlay, needs FFmpeg with `ddagrab` on `PATH`):

```sh
pnpm check:overlay-capture
```

Keep the pointer away from the overlay area while the check runs.

## Behaviour notes

- **Starting a run**: the control window's instruction form calls `agent:start` with the
  instruction and the record checkbox value. Only one run can be active at a time. The main
  process replies `{ ok: true }` or `{ ok: false, error }`; a missing endpoint is reported as a
  stopped status.
- **Stopping**: the Stop button, the tray's "Stop agent" item, `CommandOrControl+Alt+Shift+S`, a
  double Escape while a run is active, and real keyboard or mouse input from the user stop the
  active run. A stop aborts the controller and denies every pending confirmation. An abort takes
  effect at the next action boundary; an already-aborted run never reaches the planner. A click
  on a pending confirmation card answers the prompt and does not count as a take-over.
- **Shortcuts**: `CommandOrControl+Shift+Space` toggles the overlay. The tray menu can show or hide
  the overlay, open Studio, stop the agent or quit Journey Desktop.
- **Statuses**: `agent:status` carries `{ state, caption }`. The renderer shows the caption and
  styles the status by state. A `waiting` status also publishes the pending confirmation list.
- **Confirmations**: the session enqueues a confirmation, then announces `waiting`; the overlay
  gets the pending list on `agent:confirm` and answers with `agent:confirm:respond`.
  `agent:confirm:request` remains the inbound path for other agent runtimes that ask the shell
  directly. Pending cards make the overlay clickable; otherwise it is click-through.
- **Overlay window**: transparent, frameless, always on top, skipped from the taskbar, not
  focusable, no shadow, and excluded from screen capture with `setContentProtection(true)` (Windows
  and macOS).
- **Control window**: an ordinary focusable window with status, cards, Stop, the instruction field
  and Start button, the **Record this session** checkbox and the **Studio** button.
- **Embedded Studio**: the Studio button or tray item opens a Studio window served from a loopback
  server on an ephemeral port with a per-process token. Closing the window keeps the server for a
  quick reopen; quitting stops it. Studio's sessions panel lists recorded sessions and **Open in
  Studio** projects a raw session into a schemaVersion 2 desktop project in the runs directory,
  copying its frames and writing the edited run data. Editing and saving updates the source run,
  and export re-renders from stored frames. Studio never dispatches desktop actions to the
  operating system.
- **Recording**: checking **Record this session** wraps the run in `DesktopRecorder`, saving frames
  at action boundaries plus the timeline and session copy under the runs directory. Recording is
  opt-in. The session journal itself never stores media.
- **ESM preload and sandbox**: Electron ignores `"type": "module"` for preload scripts and only
  loads ESM preloads from `.mjs` files, and sandboxed preloads cannot use ESM at all.
  `src/preload.mts` is the tiny entry that imports the compiled preload; the control and overlay
  renderers run with `sandbox: false`, `contextIsolation: true` and `nodeIntegration: false`. The
  embedded Studio window is a separate sandboxed renderer with no Node access.
- **Renderer script**: `renderer.ts` intentionally emits no module syntax, so `index.html` loads it
  as a classic script. Chromium blocks `file://` module scripts.

## Experimental limits

- The CLI constructs a Windows desktop adapter. macOS and Linux adapters exist in the engine but
  are not wired into the shell or CLI and are not qualified.
- Scripted input passed live qualification on one Windows 11 desktop. Model-driven grounding and
  tasks are not qualified; both local models tested failed the production grounding and task gate.
- Overlay capture exclusion is verified on one Windows 11 configuration only.
- Electron itself is not started by the automated test suite or CI. The shell's pure modules are
  unit-tested; the overlay capture check is an on-demand Windows check and live shell runs are
  qualification evidence, not regular CI coverage.
- No packaged desktop build is published. Run the shell from source.
