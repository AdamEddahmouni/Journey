# Journey Desktop

The Electron shell for Journey's agent overlay. It is deliberately thin: the main process wires
windows and IPC together, and the decision logic lives in one pure module.

## What is here

- `src/confirm.ts` - `ConfirmationQueue`, the only path a confirmation can take. An action is
  enqueued with `ask()`, surfaced with `pending()`, answered with `resolve(id, allowed)` or denied in
  bulk with `denyAll()`.
- `src/main.ts` - Electron main process. Creates the overlay and control windows, the tray, and the
  global shortcut, and registers the `agent:*` IPC handlers.
- `src/preload.ts` - the context bridge that exposes `window.journey` (`onStatus`, `onConfirm`,
  `respond`, `stop`). The renderer gets no Node access.
- `src/preload.mts` - the preload entry point Electron actually loads (see the ESM note below).
- `src/renderer/` - the overlay UI: status caption, confirmation cards with Allow/Deny, and a stop
  button. Plain DOM, no framework.

## Run

```sh
pnpm --filter @journey/desktop build
pnpm --filter @journey/desktop dev
```

`build` must run before `dev`: the renderer HTML in `src/renderer` loads the compiled classic script
from `dist/renderer/renderer.js`.

Tests (the confirmation queue is pure and needs no display):

```sh
pnpm exec vitest run apps/desktop/src/confirm.test.ts
```

## Behaviour notes

- **Overlay window**: transparent, frameless, always on top, skipped from the taskbar, not
  focusable, no shadow, and excluded from screen capture with `setContentProtection(true)` (Windows
  and macOS). It is click-through (`setIgnoreMouseEvents(true, { forward: true })`) except while a
  confirmation is pending, when it accepts clicks so Allow/Deny work.
- **Control window**: an ordinary focusable window that shows the same status, cards and stop
  button.
- **Tray and shortcut**: the tray icon is a 16x16 PNG embedded as a data URL, so no asset file is
  needed. `CommandOrControl+Shift+Space` toggles the overlay; the tray menu can toggle it too, stop
  the run, or quit.
- **IPC**: `agent:status` updates the caption, `agent:confirm:request` enqueues a confirmation and
  returns the answer, `agent:confirm:respond` resolves one by id, and `agent:stop` denies everything
  pending, hides the overlay and emits `stop` on the main-process `agentEvents` emitter.
- **ESM preload**: Electron ignores `"type": "module"` for preload scripts and only loads ESM
  preloads from `.mjs` files, and sandboxed preloads cannot use ESM at all. `src/preload.mts` is the
  tiny entry that imports the compiled `preload.js`; the renderer runs with `sandbox: false`,
  `contextIsolation: true` and `nodeIntegration: false`.
- **Renderer script**: `renderer.ts` intentionally emits no module syntax, so `index.html` loads it
  as a classic script. Chromium blocks `file://` module scripts.
- Electron itself is not started in tests or CI because it needs a display.
