# Blood Next Engine - benchmarks and findings (Phases 2-4)

Phase 2-4 evidence for [ADR 0011](../decisions/0011-blood-next-engine.md) and the
[delivery plan](blood-next-engine-plan.md). Every number below was measured on the development
workstation; in-process artifacts are gitignored under `artifacts/` and are not committed.

- Date: 2026-12-26 (UTC).
- Paired host (all Chromium/Blood comparisons): WSL2 Ubuntu, kernel
  `6.18.33.2-microsoft-standard-WSL2` x64, Node `v26.15.1`, Intel Core Ultra 7 256V (6 logical
  CPUs visible), 7942 MB RAM, ext4 for in-WSL files.
- Pins: Playwright **1.66.1** (bundled Chromium reports `161.0.8219.4`); Blood Browser **0.1.1**
  (reports `Chrome/151.0.0.0`, user agent `blood-browser/0.1`); Blood Lang **0.0.23**.
- Measurement rules: both engines run in the same environment for any comparison;
  `scripts/compare-engines.mjs` refuses reports whose `host` fields differ (verified with a
  modified copy: exit 2). Microbenchmarks name their run count and filesystem. Blood's server is
  an external process and is reported separately from the Node process tree.
- Fixtures are synthetic and local: `tests/fixtures/parity` (4 pages, views/disclosures/forms)
  and `tests/fixtures/heavy` (2D canvas, WebGL, video via `captureStream`, CSS animation, 120 DOM
  rows, one button).

## 1. Engine benchmark (`scripts/benchmark-engines.mjs`)

Reproduce in WSL2 after `pnpm build`:

```sh
node scripts/benchmark-engines.mjs --engine chromium --out artifacts/engine-benchmark/chromium.json
node scripts/benchmark-engines.mjs --engine blood --cdp http://127.0.0.1:9222 \
  --blood-browser-bin /path/to/blood-browser --out artifacts/engine-benchmark/blood.json
node scripts/compare-engines.mjs artifacts/engine-benchmark/chromium.json artifacts/engine-benchmark/blood.json
# four-way startup split, n = 10 each:
node scripts/benchmark-engines.mjs --engine chromium --modes startup --runs 10 \
  --out artifacts/engine-benchmark/chromium-startup10.json
node scripts/benchmark-engines.mjs --engine blood --modes startup --runs 10 \
  --cdp http://127.0.0.1:9222 --blood-browser-bin /path/to/blood-browser \
  --out artifacts/engine-benchmark/blood-startup10.json
```

### 1.1 Startup (WSL2; n = 10 per number; median, p95 / min / max)

Canonical artifacts: `chromium-startup10.json` and `blood-startup10.json`. Chromium cold launch
samples a launch in a fresh Node process each run (`--modes startup-single`); warm launch is
repeated in one process after one warm-up. Blood cold start spawns `blood-browser serve --cdp`,
waits for `/json/version`, then attaches.

| Number                                      | Chromium (ms)                               | Blood (ms)                                                                                                          |
| ------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Cold launch (fresh Node process per sample) | median 40.6, p95 278.9, min 33.6, max 278.9 | n/a (attach or cold start)                                                                                          |
| Warm launch (same process, after warm-up)   | median 28.2, p95 33.2, min 24.8, max 33.2   | n/a                                                                                                                 |
| CDP attach to running server                | n/a                                         | median 3.5, p95 4.5, min 2.6, max 4.5                                                                               |
| Cold start (spawn server + ready + attach)  | n/a                                         | median 35.3, p95 59.4, min 8.2, max 59.4 (server ready median 30.7, p95 56.6, min 3.7, max 56.6; attach median 4.0) |
| Close                                       | median 30.7 (cold sample close 35.8)        | median 1.1                                                                                                          |
| Peak Node process tree (median, max)        | 346.5 MB (385.9)                            | 127.9 MB (130.7)                                                                                                    |

Blood cold-start server ready is bimodal on this host: 4 samples took 3.7-7 ms and 6 took
54-57 ms; total cold start tracks that split. Attach is not a browser start; cold start is the
comparable number. The Blood server's own memory (about 13 MB during the leak run) is outside
the Node process tree shown above. The earlier paired run (`chromium.json` / `blood.json`, with
a different boundary and host load) recorded Chromium launch median 121.7 ms, attach 4.4 ms and
cold start 61.8 ms median (n = 3); those artifacts remain in gitignored `artifacts/`, but the
n = 10 table above is the canonical startup evidence. The earlier prototype's "37 ms vs 398 ms"
was attach versus launch and does not compare like for like.

Windows host, reported separately and **not paired** (Blood has no native Windows build):
Chromium launch median **433 ms** (p95 692.7, min 241.5, mean 456.5, n = 5), close median
147.6 ms, peak Node process tree 176.1 MB (max 233.6). Do not compare these with the WSL2 rows.

### 1.2 Discovery (`discover()`, default options except raised bounds, maxDepth 1, 50 ms settle, headless; 2 runs per size)

| Pages | Chromium median (p95) | Blood median (p95) | Blood / Chromium | Chromium peak tree | Blood peak tree |
| ----- | --------------------- | ------------------ | ---------------- | ------------------ | --------------- |
| 1     | 1449 ms (1776)        | 594.5 ms (630)     | x0.41            | 572.2 MB           | 152.4 MB        |
| 10    | 6274.5 ms (6415)      | 6251 ms (6624)     | x1.00            | 614.4 MB           | 167.9 MB        |
| 50    | 30383 ms (31466)      | 28734 ms (29930)   | x0.95            | 699.3 MB           | 202.2 MB        |
| 100   | 73164 ms (75397)      | 57250 ms (57485)   | x0.78            | 735.5 MB           | 213.3 MB        |

All runs visited every requested page with stop reason `queue-empty`. Discovery is dominated by
per-page navigation/settling (about 0.57-0.73 s per page), not by engine startup. Blood used about
one third of Chromium's Node process-tree memory and was faster at 1 and 100 pages (single-host
synthetic pages; not a claim about real applications).

### 1.3 Parallel discovery (1, 2 or 4 concurrent `discover()` calls on the 10-page scale fixture, one batch each)

| Concurrent jobs | Chromium wall / peak tree | Blood wall / peak tree |
| --------------- | ------------------------- | ---------------------- |
| 1               | 13165 ms / 612 MB         | 5417 ms / about 152 MB |
| 2               | 9246 ms / 1066.7 MB       | 5878 ms / 170.2 MB     |
| 4               | 7842 ms / 1987.2 MB       | 6218 ms / 188.2 MB     |

Chromium's extra processes grow memory roughly linearly with jobs; Blood stays under 200 MB for
the Node tree while the shared server handles pages. Single batch measurements: treat as
directional, not latencies.

### 1.4 Repeated cycles (50 cycles of open/attach, new context, landing page load, close)

| Metric                                | Chromium                        | Blood            |
| ------------------------------------- | ------------------------------- | ---------------- |
| Completed cycles / failures           | 50 / 0                          | 50 / 0           |
| Node process-tree memory first → last | 166.9 → 174.5 MB                | 188.2 → 184.1 MB |
| Slope (MB per 10 cycles)              | +1.6                            | -0.8             |
| Blood server memory first → last      | 11.4 → 11.4 MB (external, idle) | 13.5 → 13.7 MB   |

No leak signal over 50 cycles: Chromium's tree plateaus after the first few cycles (about 173 MB),
Blood's tree is flat and its long-lived server moved by 0.2 MB.

### 1.5 Frames and run-directory bytes

Measured with `du -sb` on WSL2 (benchmark frames on ext4; qualification run directories on
`/mnt/c`, 9p):

| Item                                                    | Files | Frames bytes | Run-directory bytes |
| ------------------------------------------------------- | ----- | ------------ | ------------------- |
| Benchmark frames (`~/journey-bench/frames`)             | 58    | 6,227,506    | n/a                 |
| Chromium qualification run (`...-engine-qualification`) | 54    | 6,058,918    | 6,066,364           |
| Blood qualification run (`...-engine-qualification`)    | 31    | 4,265,202    | 4,269,972           |

## 2. Screencast cadence diagnosis (`scripts/diagnose-screencast.mjs`)

Three scenarios recorded through the same Playwright screencast API capture uses, 30 fps setting
(33.3 ms interval), WSL2:

| Scenario    | Engine   | Frames | Median gap | Implied rate | Repeated consecutive images | Frames during action |
| ----------- | -------- | ------ | ---------- | ------------ | --------------------------- | -------------------- |
| Static      | Chromium | 1      | n/a        | n/a          | 0                           | 1                    |
| Static      | Blood    | 1      | n/a        | n/a          | 0                           | 1                    |
| Slow scroll | Chromium | 22     | 50 ms      | ~20 fps      | 0                           | 21                   |
| Slow scroll | Blood    | 52     | 40.7 ms    | ~24.6 fps    | 0                           | 51                   |
| Fast scroll | Chromium | 5      | 94.4 ms    | ~10.6 fps    | 0                           | 4                    |
| Fast scroll | Blood    | 17     | 40.6 ms    | ~24.6 fps    | 0                           | 16                   |

**Answer to the 28 vs 58 frame question:** it is a **Blood cadence limit**, not fewer paints or
coalesced duplicate images. Blood's median frame gap stays at 40.6-40.7 ms (~24.6 fps) on both a
2 s slow scroll and a 0.6 s fast scroll, with zero repeated frames; the cadence does not follow
the animation speed. Chromium's cadence in this diagnostic follows repaint/delivery cost (it was
slower than Blood under the fast scroll loop at 30 fps), while the qualification capture run
delivered 58 frames at a 17 ms median gap. Blood therefore cannot satisfy the ~30 fps recording
cadence rule in this configuration.

Actions taken:

- `scripts/engine-qualify.mjs` now enforces `record-blood-cadence-usable` as a median frame gap
  of at most 34 ms (about 30 fps) instead of only requiring 20 frames. On the existing
  qualification data (Blood median gap 40 ms) this check fails, which records the negative result;
  Blood recording remains explicit-only and unqualified.
- Blood's official scope is discovery and preview; recording stays on Chromium.

## 3. Frame-hashing kernel benchmark (`scripts/benchmark-kernels.mjs`)

58 captured frames (6,227,506 bytes), 10 runs after one warm-up, median (p95), includes reading
every file for every kernel. The Blood sidecar also includes one process spawn and stdout
parsing. Equivalent hashes verified across BigInt reference, optimized TypeScript and the
sidecar (`equivalent: true`).

| Kernel (filesystem: ext4 in WSL2)        | Median   | p95      | Throughput  |
| ---------------------------------------- | -------- | -------- | ----------- |
| BigInt FNV-1a 64 reference               | 224.0 ms | 286.9 ms | 26.5 MB/s   |
| TypeScript FNV-1a 64, 32-bit limbs       | 22.5 ms  | 23.6 ms  | 264.5 MB/s  |
| Blood sidecar (spawn + read + hash)      | 10.2 ms  | 11.4 ms  | 582.8 MB/s  |
| Node `crypto` SHA-256 (trusted baseline) | 3.5 ms   | 6.7 ms   | 1685.9 MB/s |
| Node `zlib.crc32` (checksum baseline)    | 2.5 ms   | 20.3 ms  | 2348.7 MB/s |

Same frames read through `/mnt/c` (9p, slower I/O):

| Kernel                             | Median   | p95      |
| ---------------------------------- | -------- | -------- |
| BigInt FNV-1a 64 reference         | 405.1 ms | 452.7 ms |
| TypeScript FNV-1a 64, 32-bit limbs | 189.5 ms | 288.3 ms |
| Blood sidecar                      | 101.8 ms | 117.4 ms |
| Node `crypto` SHA-256              | 192.2 ms | 301.8 ms |
| Node `zlib.crc32`                  | 187.9 ms | 234.8 ms |

An earlier run of the same ext4 benchmark produced 286.8 / 37.6 / 13.4 / 5.7 / 2.8 ms for the
same rows; the ordering and equivalence were the same.

**Decision (Phase 3):** the frame index and its sidecar were **not adopted** and were removed
from `@journey/core`. Reasons: (1) no product consumer exists - capture is damage-driven and
run inspection/export already hash frames with SHA-256 for cache keys, which must not move to an
unaudited checksum; (2) even on ext4 the sidecar's 10.2 ms is slower than Node's built-in
SHA-256 and CRC-32 over the same bytes, so it does not earn a pinned Blood toolchain; (3) the
optimized TypeScript baseline alone is 10x faster than the old BigInt loop but still only saves
20-30 ms over a multi-second capture. The sidecar source and the self-contained benchmark stay
in `experiments/blood/frame-index/` as research; nothing in Journey starts it.

## 4. CPU profile of Journey's JavaScript (`scripts/profile-journey.mjs`)

Run on the Windows 11 host (win32 `10.0.26300`, Node `v22.23.5`, Intel Core Ultra 7 256V, 8 logical CPUs, 15915 MB) with Playwright Chromium and FFmpeg as child processes outside the Node CPU profile. These Windows-host numbers are reported separately from the WSL2 paired comparisons. Command: `node scripts/profile-journey.mjs --out artifacts/profile-summary.json` (landing fixture, automatic planner). The plan fixture had 3 pages; `record --no-export` produced a run that `export` rendered to MP4.

| Command  | Exit | Wall ms | JS profile ms | Samples | Top buckets (self samples)                                                                                                | Top functions (self samples)                                                                                                                    |
| -------- | ---- | ------- | ------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| plan     | 0    | 5885.7  | 5791.8        | 3808    | v8-idle/program 75.3%, node-internal 9.8%, v8-other 6.1%, `@napi-rs/canvas` 4.5%, playwright-core 3.7%, journey-core 0.2% | (idle) 75% (~4342 ms), canvas module init 4.5% (~262 ms), spawn 2.2%, open 1.8%, wrapSafe 1.6%                                                  |
| validate | 0    | 938.7   | 825.8         | 526     | node-internal 34.8%, `@napi-rs/canvas` 27.9%, v8-other 22.6%, playwright-core 11%, zod 2.3%                               | canvas module init 27.8% (~229 ms), wrapSafe 10.1%, open 6.3%, compileSourceTextModule 5.1%, parseCJS 4.8%                                      |
| record   | 0    | 9833.7  | 9719.1        | 6325    | v8-idle/program 88.2%, node-internal 4.8%, playwright-core 3.2%, v8-other 3%                                              | (idle) 87.9% (~8542 ms), open 1.1%, wrapSafe 1.0%, playwright-core anonymous 0.6%                                                               |
| export   | 0    | 11334.9 | 11124.3       | 7053    | journey-core 71.9%, v8-other 8.3%, node-internal 7.8%, v8-idle/program 7.4%, `@napi-rs/canvas` 3.3%, playwright-core 1%   | renderFrame (`core/capture/compositor.js`) 70.5% (~7842 ms), (idle) 6.5%, spawn 4.6%, writeBuffer 2.8%, canvas module init 2.1%, drawStage 0.9% |

Reading the profile:

- `plan` and `record` are mostly Node waiting on Chromium (75% and 88% idle); their wall time is browser work, not JavaScript glue. Journey's own code is at most 0.2% of self samples in those commands.
- `validate` (0.94 s) is dominated by process and module startup, including loading `@napi-rs/canvas` (27.8%) and Playwright: about 1 s of fixed CLI cost.
- `export` is the only CPU-heavy Node command: journey-core takes 71.9% of self samples, almost all in `renderFrame` (70.5%, about 7.8 s of the 11.3 s wall) drawing frames through native `@napi-rs/canvas`. Frame hashing does not appear in the top functions; the dominant export cost is canvas composition, not hashing or protocol logic.

## 5. Discovery parity and persistent cache (`scripts/check-discovery-parity.mjs`)

Paired run on `tests/fixtures/parity` (4 pages: tabs/views, disclosures, forms, password field;
maxPages 10, maxDepth 2, probes 4, 90 s timeout), WSL2:

| Page     | Elements | Views | Transitions | Probes attempted/observed/restored | Disagreements |
| -------- | -------- | ----- | ----------- | ---------------------------------- | ------------- |
| Overview | 13       | 2     | 2           | 10 / 10 / 10 (both engines)        | 0             |
| Features | 18       | 6     | 5           |                                    | 0             |
| Pricing  | 15       | 3     | 2           |                                    | 0             |
| Account  | 16       | 2     | 2           |                                    | 0             |

The semantic page maps are identical (same page order, titles, headings, heading details,
landmarks, elements, links, sections, views, transitions, feature groups, dynamic flags and
viewport; 0 disagreements over 4 pages). Only `settleMs` timing differs (3 pages). Discovery wall
times with probing: Chromium 12408.2 ms, Blood 11465.5 ms (rerun after the cache version change;
an earlier run recorded 13080.2 and 11703.6 ms). `engine` is reported on both results
(`chromium / default qualified engine`, `blood / explicitly requested` with loopback CDP URL).

Discovery cache, fresh cache directory per engine (discover cold, then two warm runs; plan cold,
then two warm runs):

| Engine   | Discovery cold → warm | Warm cache stats           | Cache pages equal | Plan cold → warm   | Plan steps equal |
| -------- | --------------------- | -------------------------- | ----------------- | ------------------ | ---------------- |
| Chromium | 11761.3 ms → 0.6 ms   | 4 hits, 0 misses, 0 writes | yes               | 3696.8 ms → 2.3 ms | yes (12)         |
| Blood    | 11658.8 ms → 0.4 ms   | 4 hits, 0 misses, 0 writes | yes               | 3336.3 ms → 1.0 ms | yes (12)         |

A warm discovery now returns from disk without launching or attaching a browser (the engine is
resolved but the browser starts lazily on the first cache miss), and a warm plan reuses all four
page maps, returns identical steps and cuts wall time for the plan stage on this fixture. Cache
version 2 keys entries by URL, engine, probe budget, settle budget, guarded mode and the sorted
request allowlist, so a change in any of them is a miss. Entries are parsed field by field into
fresh objects; a corrupt or malformed nested page is removed and treated as a miss. Cached link
diagnostics (`linkStats`) restore the discovered/filtered link counts so warm runs report the
same diagnostics as cold ones. `--clear-discovery-cache` deletes the configured directory
before a run (it requires `--discovery-cache <dir>`). Real third-party applications are not
installed here, so parity beyond the synthetic fixture is unmeasured.

CLI smoke on the Windows host (`discover` against a Windows-loopback fixture server with
`--engine chromium --discovery-cache`): cold 6006 ms, warm 2220 ms, refresh 5020 ms, with the
same 4 pages on all three runs and 4 cache files written. With
`JOURNEY_BLOOD_CDP_URL=http://192.0.2.10:9222`, `--engine auto` discovered with Chromium and
recorded the loopback refusal as the reason; explicit
`--engine blood --blood-cdp-url http://192.0.2.10:9222` exited 1 with the same error.

## 6. Live capability matrix (`scripts/probe-capabilities.mjs`)

Generated by live probes of both engines, cached per engine version
(`JOURNEY_CAPABILITY_CACHE_DIR`, default temp directory `journey-engine-capabilities`), WSL2:

| Check              | Chromium 161.0.8219.4                                   | Blood 0.1.1 (Chrome/151.0.0.0) |
| ------------------ | ------------------------------------------------------- | ------------------------------ |
| navigation         | pass: title "Journey capability probe"                  | pass: same title               |
| accessibility-role | pass: 1 button, 1 heading                               | pass: same counts              |
| interaction        | pass: click changed text to "clicked"                   | pass: same result              |
| route-containment  | pass: rejected, 1 guard callback, 0 disallowed requests | pass: same                     |
| screencast         | pass: frame 5883 bytes                                  | pass: frame 11281 bytes        |
| storage-state      | pass: cookies 0, origins 0                              | pass: cookies 0, origins 0     |
| Result             | 6/6 passed, `supported: true`                           | 6/6 passed, `supported: true`  |

`journey doctor --engines` runs the same probe (cached after the first run per version), adds a
`Chromium capability probe` and `Blood capability probe` check, lists both engine versions, and
reports the Blood CDP URL, version and user agent. Engine policy data (which operations each
engine may run) remains in `ENGINE_CAPABILITIES`; probe results are facts and do not widen it.
Each recorded run now persists the probe in `run.json` (`browserEngineProbe`;
`browserEngineProbeError` when the probe fails), and record/preview `--ci` results include it.
On a fresh cache a capture-only Chromium record wrote `source: "live"` with 6/6 checks passed,
and the next preview reused that entry (`source: "cache"`, 6/6).

## 7. Heavy-page compatibility (`scripts/check-heavy-pages.mjs`)

`tests/fixtures/heavy` in WSL2, 2.5 s screencast sample while the 2D canvas, WebGL canvas and CSS
ticker animate:

| Capability                              | Chromium                                                                  | Blood                                                    |
| --------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| 2D canvas animation                     | ok (pixels present)                                                       | ok (pixels present)                                      |
| WebGL                                   | available: WebGL 1.0 (OpenGL ES 2.0 Chromium)                             | available: WebGL 1.0 (Blood Browser)                     |
| `<video>` from `canvas.captureStream()` | playing, readyState 4, 320x180                                            | **captureStream unavailable**, readyState 0, 0x0, paused |
| Animation frames (1.5 s)                | 93                                                                        | 91                                                       |
| Live screencast (2.5 s, 30 fps API)     | 145 frames, 145 distinct, 16.7 ms median gap (max 50.3), avg 50,275 bytes | **1 frame**, 1 distinct, 25,827 bytes                    |
| Discovery                               | 1 page, 5 headings, 1 element, 3270 ms                                    | 1 page, 5 headings, 1 element, 3102 ms                   |

Finding: on this paint-heavy, continuously animating page Blood renders the 2D and WebGL canvases
and runs the animation loop, but does not expose `canvas.captureStream()` for `<video>` and its
screencast delivered only one frame during 2.5 s of continuous animation (Chromium delivered 145
distinct frames). This is a second, independent reason recording stays unqualified on Blood;
audio/video playback is unsupported upstream and was not exercised.

## 8. Adversarial checks (`scripts/check-blood-adversarial.mjs`, WSL2 against live Blood)

| Case                          | Result | Observed                                                                                                                                                                                                                           |
| ----------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Non-loopback CDP URL          | PASS   | explicit blood refused with "must be a loopback address"; `auto` selected Chromium with the same reason; probe returned unreachable with loopback error                                                                            |
| Context isolation             | PASS   | cookie and localStorage set in context A were absent in context B (cookie `""`, storage `null`)                                                                                                                                    |
| Route containment (guard)     | PASS   | navigation to a second loopback origin rejected, 1 guard callback, that origin's server received 0 requests                                                                                                                        |
| Route containment (discovery) | PASS   | page script immediately assigning `location.href` to a disallowed origin: 0 requests to that origin, only the allowed page in the map                                                                                              |
| CDP drop mid-run              | PASS   | killed a private Blood server while discovery waited on the second page: settled in 863 ms with 1 page completed and 5 pages skipped (links queued 5), no hang; `stopReason` stayed `queue-empty` even though 5 pages were skipped |

Related unit tests: non-loopback refusal (`browser-engine.test.ts`), hostile `frames.json`
shapes/paths/timestamps and unbounded timeline rejection (`replay/index.test.ts`). The frame-index
sidecar no longer ships, so oversized sidecar output and abort-mid-hash cases do not apply to
core; its spawn contract lived only in the removed module.

## 9. Ranked bottlenecks (what actually costs time)

1. **Browser and page work dominates wall time.** Discovery costs about 0.57-0.73 s per page (73 s for 100 pages on Chromium); `plan` spent 75% of Node samples idle and `record` 88% idle waiting on Chromium. Chromium's costs are cold launch (40.6 ms median, p95 278.9; warm 28.2 ms), memory (~346 MB idle, 2.0 GB at 4 parallel jobs) and per-page work; Blood attaches in 3.5 ms, cold-starts in 35.3 ms median, uses ~128 MB idle and 188 MB at 4 jobs, and matched Chromium's discovery maps. This justifies the engine seam and makes repeat discovery caching (warm plans in 1-2.3 ms, no browser start) the largest single win.
2. **Frame composition in `export`.** `renderFrame` in `packages/core/dist/capture/compositor.js` is 70.5% of Node self samples in export (about 7.8 s of 11.3 s wall; native canvas drawing). It is the only significant Node CPU cost in the pipeline and sits in canvas/FFmpeg composition, not in JavaScript logic that a Blood Lang rewrite would replace.
3. **Screencast delivery and cadence.** Chromium delivered 145 distinct frames in 2.5 s on the heavy animating page (16.7 ms median gap); Blood is capped near 40.6 ms (~24.6 fps) on scroll, delivered 1 frame on the same heavy page, and lacks `canvas.captureStream()` video. Recording stays on Chromium.
4. **Frame hashing.** 58 frames hash in 2.5-22.5 ms in-process on ext4 (10.2 ms through the Blood sidecar including spawn); the slower `/mnt/c` run is 101.8-405.1 ms. Against multi-second capture, export and browser work this is small, and Node's built-in SHA-256 (3.5 ms) and CRC-32 (2.5 ms) beat the sidecar. With no product consumer, the sidecar was dropped.
5. **CLI startup and module loading.** `validate` takes 938.7 ms, mostly Node startup plus loading Playwright and native canvas (~0.9 s fixed cost). Nothing beyond normal startup stood out.

## 10. Decisions recorded

- ADR 0011 moves from proposed to accepted with scope: **discovery and preview only**, opt-in
  and still experimental; Chromium remains the default. Recording stays Chromium; explicit Blood
  recording remains an unqualified escape hatch and fails the tightened cadence check.
- Loopback-only CDP URLs are enforced in code for `--blood-cdp-url`, `JOURNEY_BLOOD_CDP_URL`,
  `auto` fallback and `doctor` probes.
- Discovery cache adopted (opt-in, local, bounded, bypassed with stored sessions; cache
  version 2 with strict per-field validation, keyed by settle budget and allowlist too, link
  diagnostics preserved, and `--clear-discovery-cache`; a fully cached discovery does not start
  a browser).
- Pins recorded with checked checksums: `blood-browser-linux-x64.gz` SHA-256
  `0456b8a9be60a4f03fc6be2628e568885d238a7a9d7c631fa8f5a024e8e0bf03` and
  `blood-0.0.23-linux-x86_64.tar.gz` SHA-256
  `22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a`; binaries stay
  uncommitted.
- Cross-engine check added (`scripts/check-cross-engine.mjs`): Blood plans 6 steps on the
  landing fixture; Chromium previews them headless (5 events, 0 recoveries).
- Frame-index sidecar dropped from the product; experiment kept as research.
- Not verified here: real third-party applications from
  [compatibility](../product/compatibility.md), independent security review (Phase 6 critical
  change review), and WSL2 mirrored networking.
- Persisted: each recorded run stores the live capability probe in `run.json`
  (`browserEngineProbe`: engine, version, user agent, CDP URL, probe version, `probedAt`,
  `source`, checks, `supported`), or `browserEngineProbeError` if the probe fails (the run
  continues). Record and preview `--ci` results include the same fields; `scripts/inspect-run.mjs`
  shows a probe summary. Verified 2026-12-26 on the Windows host: a capture-only Chromium
  161.0.8219.4 record wrote a live 6/6 probe, and the next preview read the cached 6/6 result
  from `JOURNEY_CAPABILITY_CACHE_DIR`.
