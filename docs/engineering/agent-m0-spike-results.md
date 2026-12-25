# Agent M0 spike results

<!-- docs-status:historical -->

> **Historical record.** Original results recorded on 2026-12-22 on one Windows 11 desktop.
> Recovered from the unmerged `spike/agent-m0` branch (`f79a122`). Not current status or policy.

Executed 2026-12-22 on Windows 11 x64. Electron 45.8.2, llama.cpp b13638 (Vulkan), Rust 1.100.1.

Environment: Intel Core Ultra 7 256V (8 cores), Intel Arc 140V iGPU (8 GB shared), 15.5 GB RAM,
1440x900 display at 200% scaling, 24.6 GB free disk.

## Task 0 - portfolio reuse

- 131 GitHub repositories (2 forks) plus 33 local repository roots found under Desktop and
  Documents.
- Top reuse candidates: `PersonalCopilot` (Tauri overlay HUD, capture, VAD/Whisper, multi-provider
  routing) and `Lumen` (Electron video editor, native modules, MCP). The full ranking and deep read
  remain in `spikes/agent-m0/reuse-shortlist.md` on the `spike/agent-m0` branch and are not merged.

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
- The exclusion applies from the next composition, matching the Electron documentation.

## Task 3 - Tauri comparison

- Scaffolded with `create-tauri-app` (vanilla, pnpm).
- Build failed: `error calling dlltool 'dlltool.exe': program not found` while compiling
  `parking_lot_core`. The Rust toolchain is present but missing the binutils/mingw component.
- No memory or startup comparison was measured. Installing a toolchain component is a system
  change that was not requested.

## Task 4 - capture and deltas

- GDI capture + PNG save, 20 frames: average **38.85 ms**, maximum **75 ms** per frame.
- `desktopCapturer` thumbnail (DWM): **220-305 ms per frame**, too slow for real-time; production
  needs a continuous WGC or native capture stream (Lumen's helper is the reuse candidate).
- Exact-match 32x32 tile diff on two DWM frames 800 ms apart: **1260/1260 tiles changed** - scaling
  noise marks everything, so the delta algorithm needs a perceptual threshold, not byte equality.
- The same diff on two GDI frames: 0 tiles changed even while a red window was shown - GDI sees
  only a stale or partial desktop in this session, which reinforces the Task 2 verdict.

## Task 5 - UI Automation

| App             | Elements | Query time |
| --------------- | -------- | ---------- |
| File Explorer   | 142      | 121 ms     |
| Journey overlay | 9        | 9 ms       |
| ChatGPT         | 7        | 13 ms      |
| Editor window   | 13       | 8 ms       |
| Freebuff        | 13       | 12 ms      |
| Program Manager | 3        | 2 ms       |

- One slow app already costs 121 ms per full tree walk; a hung provider is the real risk, which is
  why the production reader needs an out-of-process timeout.

## Task 6 - input injection

- Attempted twice with a foreground guard: the script refuses to type unless its own Notepad window
  is in front. Both runs aborted, the second with the user's active window in front.
- **Finding:** Windows' foreground lock prevents a background process from activating another
  window, so synthetic input cannot be aimed reliably without a focus mechanism.
- The reuse deep read found the mechanism: Lumen's capture helper has a `focus` command that
  retries with `AttachThreadInput` (see the reuse shortlist on the `spike/agent-m0` branch).
- The user-priority check (move the real mouse while the agent moves it) still needs a human and
  was not run.
- No text was typed and no window was changed in either attempt.

## Task 7 - model round trip

Runtime: llama.cpp b13638 Vulkan build. Models from `ggml-org` on Hugging Face, downloaded with
`curl` (the initial `Invoke-WebRequest` transfer stalled; curl reached about 30 MB/s):

- Qwen2.5-VL-3B-Instruct Q4_K_M (1840.5 MB) + mmproj Q8_0 (805.6 MB).
- SmolVLM-500M-Instruct Q8_0 (416.6 MB) + mmproj Q8_0 (103.7 MB).

| Image            | Model   | TTFT     | Total  |
| ---------------- | ------- | -------- | ------ |
| 2880x1730 window | Qwen 3B | 30.9 s   | 34.8 s |
| 720x432 window   | Qwen 3B | 1.48 s   | 2.9 s  |
| 1024x615 fixture | Qwen 3B | 2.46 s\* | -      |
| 1024x615 fixture | SmolVLM | 0.29 s\* | -      |

\* median across the fixture set.

**Resolution dominates latency** (about 21x TTFT difference between the two sizes of the same
window). A full-size window at 200% scaling is about 1700 image tokens.

## Task 8 - model shortlist

24 fixtures with UIA-derived ground truth across four real windows.

| Model            | Hits | Accuracy | TTFT p50 |
| ---------------- | ---- | -------- | -------- |
| Qwen2.5-VL-3B Q4 | 0/24 | 0%       | 2457 ms  |
| SmolVLM-500M Q8  | 0/24 | 0%       | 286 ms   |

- Qwen returns JSON but the coordinates are wrong or generic.
- SmolVLM does not follow the JSON instruction at all ("The screen shows a screen with a Captain
  button."), so it is not usable as a grounding model without a different prompt or fine-tune.
- Neither model is UI-grounded. The candidate class is UI-specialized models (UI-TARS-like), and
  the harness needs region crops and output normalization.

## Task 9 - end-to-end latency

- 9 of 10 runs completed before the server reset the connection on the last one
  (`ECONNRESET`, after a slot bookkeeping warning in the server log). No `latency.json` was written.
- Measured totals, full 1440x900 screen with Qwen 3B: 4084, 7803, 7963, 7990, 8010, 8265, 8281,
  10047, 15285 ms - median about 8 s, far from the 3 s target.

## Verdict against the provisional thresholds

| Threshold                       | Result                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Input dispatch p95 under 20 ms  | Not measured - focus lock blocked the experiment                                                       |
| Capture at least 10 fps         | GDI 38.85 ms per frame (yes); desktopCapturer 220-305 ms (no)                                          |
| Encoded deltas under 2 MB/s     | Not established - exact-match tiling is noisy; needs a perceptual diff                                 |
| Local model TTFT under 2 s      | SmolVLM 0.29 s (yes, but unusable output); Qwen 2.46 s at 1024 px (marginal), 30.9 s at full size (no) |
| Grounding accuracy at least 80% | No - 0% for both models                                                                                |
| End-to-end p50 under 3 s        | No - about 8 s on a full screen with Qwen                                                              |

## Blocked or not run

| Task                      | State                                                                 |
| ------------------------- | --------------------------------------------------------------------- |
| User-priority input check | Needs a human at the machine                                          |
| Tauri memory comparison   | Toolchain missing `dlltool.exe`                                       |
| Spike report (Task 10)    | Finalized here as a partial report; the go/no-go depends on the above |

## Plan corrections found while executing

- Commit messages in the plan use `spike(agent): ...`, but the repository's commitlint allows only
  `build, chore, ci, docs, feat, fix, perf, refactor, revert, style, test`. Use `chore(agent): ...`.
- `package.json` needs `"main": "main.js"` for `pnpm exec electron .` to launch the app.
- The spike install must use `pnpm --ignore-workspace` so it does not touch the repository
  workspace.
- `Invoke-WebRequest` is unusable for multi-GB downloads here; use `curl.exe`.
- GDI capture is not a candidate at all: use a WGC/native stream and a perceptual frame diff.
