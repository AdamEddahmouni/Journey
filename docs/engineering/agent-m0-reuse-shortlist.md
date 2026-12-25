# Portfolio reuse shortlist (M0)

<!-- docs-status:historical -->

> **Historical record.** First-pass shortlist written on 2026-12-22 while running the M0 spike.
> Recovered from the unmerged `spike/agent-m0` branch (`f79a122`). Not current status or policy.

First pass over the founder's portfolio, 2026-12-22. Sources: `gh repo list` metadata for 131
GitHub repositories (2 forks) plus a bounded scan of local project roots under Desktop and
Documents. No repository was cloned or fully read; this pass ranks candidates for the deep read
(R-05). Licenses below are only recorded when they were actually seen.

## Highest value

| Rank | Candidate                                           | Where  | Why it matters                                                                                                                                                                                                                                         | Workstreams                      |
| ---- | --------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| 1    | `PersonalCopilot`                                   | local  | Tauri v2 + Rust + Svelte overlay HUD with screen-share stealth, global shortcuts, screen/region capture, Windows OCR, dual audio capture, Silero VAD, local Whisper STT and multi-provider AI routing with failover. Derived from OpenCluely V2 (MIT). | A1, A2, A5, A6, A7               |
| 2    | `Lumen` (lumen-ai-video-editor-main)                | local  | Electron 44 + React 19 + TypeScript video editor with native modules, a timeline, an MCP server and client, and a typed AI-tool command pattern. MIT (upstream Lumen, MIT).                                                                            | A7, A9, A13, M0 shell comparison |
| 3    | `mayjent`                                           | GitHub | "Execution and interoperability layer for AI agents, models, tools and runtimes", routing across heterogeneous AI systems.                                                                                                                             | A5                               |
| 4    | `multi-model-adaptive-agent`                        | GitHub | Multi-model adaptive agent, TypeScript.                                                                                                                                                                                                                | A5                               |
| 5    | `AdaptiveStudio` / `StudioSense` / `agentic-design` | GitHub | Studio and agentic UI candidates, TypeScript.                                                                                                                                                                                                          | A7, A9                           |
| 6    | `agent-capability-os`                               | GitHub | Capability model for agents, Python.                                                                                                                                                                                                                   | A3, A11                          |
| 7    | `agent-ready`                                       | GitHub | The contract between repositories and coding agents: instructions, restrictions, verification.                                                                                                                                                         | A13, docs                        |
| 8    | `dsh-commonplace`                                   | GitHub | JavaScript desktop bundle of capture and recall tools (inbox, snippets, journal, macros).                                                                                                                                                              | A7                               |

## Excluded from code reuse

| Candidate                           | Reason                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `onlook`, `pdd`                     | Forks: upstream code until proven otherwise; license and authorship need their own audit.                                             |
| `journey-pro`                       | Commercial planning documents only (campaigns, decision register, commercial plan). No code. Useful as product context, not as reuse. |
| `archive0`, game and research repos | Unrelated domain.                                                                                                                     |

## Deep read (first pass)

Both top candidates are MIT-licensed, so their code can enter Apache-2.0 Journey with attribution in
the third-party notices (a provenance entry is still required).

### Lumen - Electron desktop layer

Paths inspected: `package.json`, `electron/`, `native/capture-helper/`.

- Electron main-process architecture (`electron/main.ts`) with a typed preload and IPC modules.
- `electron/capture.ts`: screen and window capture through `desktopCapturer`, hotkeys, recording
  files and a helper that watches the cursor and hears one app. Uses `mediabunny` for MP4 output.
- `native/capture-helper/`: a Windows C# helper - `ProcessLoopback.cs` (per-app audio),
  `Cursor.cs`, `Focus.cs`, `Windows.cs`, `Interop.cs`, `Output.cs`, `Timers.cs`, plus a manifest
  and a detailed README.
  - C# 5 against .NET Framework 4.8 (ships with Windows), compiled by the built-in `csc.exe` in
    under a second, x64, no admin, no third-party code, per-monitor-v2 DPI aware.
  - Provides what Chromium cannot: WASAPI process-loopback audio, cursor position/buttons/shape,
    top-level window facts, `focus` (with `AttachThreadInput` when the foreground lock refuses),
    and timer resolution.
  - This is the direct answer to the M0 finding that a background process cannot steal focus on
    Windows: the helper's `focus` command is the documented mechanism.
- `electron/ocr.ts`: local OCR through Windows' built-in OCR via PowerShell - no model download,
  cancelable, bounded input.
- `electron/offscreen.ts`, `trusted-url.ts`, `profile-paths.ts`: reusable Electron patterns.
- Directly serves A1 (capture), A2 (cursor/focus), A6 (loopback audio), A7 (shell/IPC).

### PersonalCopilot - Tauri and Rust layers

Paths inspected: `app/package.json`, `app/src-tauri/Cargo.toml`, `app/src-tauri/src/`.

- Tauri v2 + Svelte 5, MIT (`Cargo.toml` and `package.json` both declare it).
- Rust modules: `agents`, `ai`, `config`, `intelligence`, `mcp`, `memory`, `platform`, `security`,
  `server`, `skills`, `stt`.
- `pipeline.rs` (~97 KB) is the agent pipeline; `window_coordinator.rs` (~36 KB) manages overlay and
  window placement; `projects.rs`, `devgrid.rs`, `conversations.rs` round it out.
- Dependencies of note: `whisper-rs` (local STT), `axum` (local server), `rusqlite`, streaming
  `reqwest` + `eventsource-stream`, `image`.
- Directly serves A5 (routing), A6 (STT), A7 (overlay coordination), A11 (skills), A12 (server).

### What this changes

- The Electron-vs-Tauri comparison is no longer abstract: Lumen is a working Electron desktop app
  and PersonalCopilot a working Tauri one, both on this machine.
- Lumen's C# capture helper is the strongest argument for Electron on Windows: capture, cursor and
  process-loopback audio already exist in a form Journey can adapt.
- PersonalCopilot's Rust side is the strongest argument for Tauri, and its STT and routing modules
  are portable regardless of the shell choice.

## Notes and limits

- 110 of 131 repositories have no description, so metadata-only triage cannot rank them. The deep
  read (R-05) should pull READMEs and topics for the remainder before ruling them out.
- `PersonalCopilot` is Tauri and `Lumen` is Electron: they are evidence for both shell candidates
  in D1, not a verdict.
- Local roots scanned: Desktop and Documents at depth 3. Roots outside those (other drives,
  synced folders) need to be named by the user.
- Nothing was copied in this pass. Any reuse goes through the provenance audit (R-06) and the
  extraction protocol (R-07).
