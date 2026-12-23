# M0 spike results (partial)

Executed 2026-12-22 on Windows 11 x64, 1440x900 display. Electron 45.8.2, Rust 1.100.1.

## Task 0 - portfolio reuse

- 131 GitHub repositories (2 forks) plus 33 local repository roots found under Desktop and
  Documents.
- Top reuse candidates: `PersonalCopilot` (Tauri overlay HUD, capture, VAD/Whisper, multi-provider
  routing) and `Lumen` (Electron video editor, native modules, MCP). Full ranking in
  [reuse-shortlist.md](reuse-shortlist.md).

## Task 1 - overlay shell

- The transparent, always-on-top, click-through overlay runs.
- Startup: 735 ms cold, then 255 ms and 219 ms warm.
- Idle working set of the overlay alone (no engine): **338.7 MB**.

## Task 2 - capture exclusion

| Capture method                   | Protection off  | Protection on |
| -------------------------------- | --------------- | ------------- |
| GDI `CopyFromScreen` (BitBlt)    | 0 red pixels    | 0 red pixels  |
| Electron `desktopCapturer` (DWM) | 1292 red pixels | 0 red pixels  |

- The overlay renders: a self-capture of its own contents is 2880x1704 with 3852 red sampled
  pixels.
- **Verdict:** `setContentProtection` excludes the overlay from DWM-based capture. GDI BitBlt
  cannot see the layered window at all, so GDI is not a valid desktop capture method.
- Note: the exclusion applies from the next composition, matching the Electron documentation.

## Task 3 - Tauri comparison

- Scaffolded with `create-tauri-app` (vanilla, pnpm).
- Build failed: `error calling dlltool 'dlltool.exe': program not found` while compiling
  `parking_lot_core`. The Rust toolchain is present but missing the binutils/mingw component.
- No memory or startup comparison was measured. Installing a toolchain component is a system
  change that was not requested.

## Task 4 - capture loop

- GDI capture + PNG save, 20 frames: average **38.85 ms**, maximum **75 ms** per frame.
- Includes process startup and PNG encoding, so it is an upper bound, not a capture-only cost.

## Task 5 - UI Automation

| App             | Elements | Query time |
| --------------- | -------- | ---------- |
| File Explorer   | 142      | 121 ms     |
| Journey overlay | 9        | 9 ms       |
| ChatGPT         | 7        | 13 ms      |
| Editor window   | 13       | 8 ms       |
| Freebuff        | 13       | 12 ms      |
| Program Manager | 3        | 2 ms       |

- One slow app already costs 121 ms per full tree walk; a hung provider is the real risk, which
  is why the production reader needs an out-of-process timeout.

## Task 6 - input injection

- Attempted twice with a foreground guard: the script refuses to type unless its own Notepad window
  is in front. Both runs aborted, the second with the user's active window in front.
- **Finding:** Windows' foreground lock prevents a background process from activating another
  window, so synthetic input cannot be aimed reliably without a focus mechanism.
- The reuse deep read found the mechanism: Lumen's capture helper has a `focus` command that
  retries with `AttachThreadInput` (see [reuse-shortlist.md](reuse-shortlist.md)).
- The user-priority check (move the real mouse while the agent moves it) still needs a human and
  was not run.
- No text was typed and no window was changed in either attempt.

## Blocked tasks

| Task                        | Blocked by                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------ |
| Input injection (Task 6)    | Needs a human at the machine; it moves the real cursor and types into a focused app. |
| Model round trip (Task 7)   | No local model runtime installed (no llama.cpp, Ollama or vLLM).                     |
| Model shortlist (Task 8)    | Same, plus the GGUFs on disk are text-only Qwen 2.5 models with no vision input.     |
| End-to-end latency (Task 9) | Depends on Tasks 6-8.                                                                |
| Spike report (Task 10)      | Depends on the model experiments; this file is the interim record.                   |

## Plan corrections found while executing

- Commit messages in the plan use `spike(agent): ...`, but the repository's commitlint allows only
  `build, chore, ci, docs, feat, fix, perf, refactor, revert, style, test`. Use `chore(agent): ...`.
- `package.json` needs `"main": "main.js"` for `pnpm exec electron .` to launch the app.
