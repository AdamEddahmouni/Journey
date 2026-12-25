# Journey Desktop

The Electron shell for Journey's agent overlay. It is deliberately thin: the main process wires
windows, IPC and the agent engine together, and the decision logic lives in small testable modules.

## What is here

- `src/confirm.ts` - `ConfirmationQueue`, the only path a confirmation can take. An action is
  enqueued with `ask()`, surfaced with `pending()`, answered with `resolve(id, allowed)` or denied in
  bulk with `denyAll()`.
- `src/session.ts` - `runDesktopSession(deps, instruction, options)`, the glue between the shell and
  `runAgentSession` from `@journey/core`. It wraps the surface and planner to emit overlay statuses
  (`planning`, `acting`, `waiting`, `stopped`), routes confirmations through the
  `ConfirmationQueue`, and honours an `AbortSignal`. `createShellSurface(platform)` builds the
  desktop surface through the same platform factory as the CLI, so non-Windows platforms fail
  before any helper process starts; the caller disposes the returned handle. No Electron imports,
  so it runs in tests.
- `src/main.ts` - Electron main process. Creates the overlay and control windows, the tray, and the
  global shortcut, and registers the `agent:*` IPC handlers. `agent:start` builds the desktop
  surface through `createShellSurface()` and a model planner (via `aiProviderFromEnv` and
  `createOpenAiCompatibleProvider`), runs one session under an `AbortController`, and disposes the
  helper runner when the run ends.
- `src/overlay-geometry.ts` - overlay size, margin and placement at the bottom-right of the primary
  work area.
- `src/overlay-window.ts` - the overlay window flags, web preferences and setup, shared by the
  desktop shell and the capture exclusion check's unprotected control overlay.
- `src/input-monitor.ts` - `startInputMonitor`, `parseInputMonitorLine`, `DoubleEscapeDetector`
  and `SyntheticInputGate`. It reports Windows hook input so the shell can tell the user's input
  from its own injected actions and stop on a double Escape; the hooks never swallow input.
- `src/preload.ts` - the context bridge that exposes `window.journey` (`start`, `onStatus`,
  `onConfirm`, `respond`, `stop`). The renderer gets no Node access.
- `src/preload.mts` - the preload entry point Electron actually loads (see the ESM note below).
- `src/renderer/` - the overlay UI: status caption, confirmation cards with the action summary,
  reasons and a bounded JSON payload, Allow/Deny, a stop button, and (control window only) an
  instruction field with a Start button. Plain DOM, no framework.

## Configuration

The agent needs an OpenAI-compatible endpoint. Set all three of:

```sh
JOURNEY_AI_BASE_URL=https://api.example.com/v1
JOURNEY_AI_API_KEY=...
JOURNEY_AI_MODEL=...
```

Optional: `JOURNEY_AI_TIMEOUT_MS`, `JOURNEY_AI_MAX_TOKENS`, and
`JOURNEY_AI_ALLOW_INSECURE_HTTP=1` for non-loopback plaintext HTTP. HTTPS (or a loopback endpoint)
is required for anything else. Without the three required values, Start reports an error status
instead of running.

## Run

```sh
pnpm --filter @journey/desktop build
pnpm --filter @journey/desktop dev
```

`build` must run before `dev`: the renderer HTML in `src/renderer` loads the compiled classic script
from `dist/renderer/renderer.js`.

Tests (no display or Electron needed):

```sh
pnpm exec vitest run apps/desktop/src
```

Overlay capture exclusion check (Windows, real overlay, needs FFmpeg with `ddagrab` on `PATH`):

```sh
pnpm check:overlay-capture
```

Keep the pointer away from the overlay area while the check runs.

## Behaviour notes

- **Starting a run**: the control window's instruction field calls `agent:start`. Only one run can be
  active at a time. The main process replies `{ ok: true }` or `{ ok: false, error }`.
- **Stopping**: the Stop button, the tray's "Stop agent" item and `agent:stop` all abort the active
  controller and deny every pending confirmation. An abort takes effect at the next action boundary
  (the core loop has no per-action cancellation in this version) and an already-aborted run never
  reaches the planner.
- **Statuses**: `agent:status` carries `{ state, caption }`. The renderer shows the caption and
  styles the status by state. A `waiting` status also publishes the pending confirmation list.
- **Confirmations**: the session enqueues a confirmation, then announces `waiting`; the overlay gets
  the pending list on `agent:confirm` and answers with `agent:confirm:respond`. `agent:confirm:request`
  remains the inbound path for other agent runtimes that ask the shell directly.
- **Overlay window**: transparent, frameless, always on top, skipped from the taskbar, not
  focusable, no shadow, and excluded from screen capture with `setContentProtection(true)` (Windows
  and macOS). It is click-through (`setIgnoreMouseEvents(true, { forward: true })`) except while a
  confirmation is pending, when it accepts clicks so Allow/Deny work.
- **Control window**: an ordinary focusable window that shows the same status, cards and stop
  button, plus the instruction field.
- **Tray and shortcut**: the tray icon is a 16x16 PNG embedded as a data URL, so no asset file is
  needed. `CommandOrControl+Shift+Space` toggles the overlay; the tray menu can toggle it too, stop
  the run, or quit.
- **ESM preload**: Electron ignores `"type": "module"` for preload scripts and only loads ESM
  preloads from `.mjs` files, and sandboxed preloads cannot use ESM at all. `src/preload.mts` is the
  tiny entry that imports the compiled `preload.js`; the renderer runs with `sandbox: false`,
  `contextIsolation: true` and `nodeIntegration: false`.
- **Renderer script**: `renderer.ts` intentionally emits no module syntax, so `index.html` loads it
  as a classic script. Chromium blocks `file://` module scripts.
- **Not wired yet**: screen frames are not sent to the model (the default OpenAI-compatible
  provider is text-only), so the planner works from the window list and journal history. Electron
  itself is not started in automated tests or CI because it needs a display; the overlay capture
  exclusion check above is an on-demand Windows check.
