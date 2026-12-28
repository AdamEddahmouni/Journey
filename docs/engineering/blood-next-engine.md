# Blood Next Engine - qualification report

Experimental record for [ADR 0011](../decisions/0011-blood-next-engine.md). Everything below was
measured on the development workstation (Windows 11 host, WSL2 Ubuntu for Blood) against
synthetic local fixtures only - no credentialed or external application was pointed at Blood.
Upstream numbers (developer benchmarks, one conformance run of Blood Browser 0.1.1) were treated
as claims to reproduce, not as evidence. Phase 2-6 benchmark tables, parity, profiles and the
frame-hash benchmark live in
[blood-next-engine-benchmarks.md](blood-next-engine-benchmarks.md); setup and rollback are in
the [browser engines guide](../usage/browser-engines.md).

Pinned versions under test: Blood Browser **0.1.1** (`Chrome/151.0.0.0`, `blood-browser/0.1`;
`blood-browser-linux-x64.gz` SHA-256
`0456b8a9be60a4f03fc6be2628e568885d238a7a9d7c631fa8f5a024e8e0bf03`), Blood Lang **0.0.23**
(`blood-0.0.23-linux-x86_64.tar.gz` SHA-256
`22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a`), Playwright **1.66.1**
(the version Journey already declares; bundled Chromium `161.0.8219.4`). Both checksums were
verified in WSL2 after download. Journey's Chromium baseline is the Playwright-bundled build.

## Capability probe (Phase 1, `scripts/engine-probe.mjs`)

Both engines pass all 11 checks driven through Journey's actual surface: connect/launch,
Journey's shared context options, navigation, DOM `evaluate`, locator `ariaSnapshot`, actor
fill, a 900 ms route-handler hold (fetch), a 1200 ms navigation hold (the redirect-inspection
shape), screenshot, screencast, and storage-state read.

| Check                          | Chromium         | Blood              |
| ------------------------------ | ---------------- | ------------------ |
| Connect                        | 398 ms (launch)  | 37 ms (CDP attach) |
| `ariaSnapshot` lines / ms      | 50 / 54 ms       | 50 / 128 ms        |
| Screencast frames / timestamps | 9, all monotonic | 9, all monotonic   |

The holds stayed held on both engines at these durations. This does not retire the documented
upstream auto-release of held requests (about 500 ms in their CDP notes); it is one fixture, one
version, one machine. That is why ADR 0011 refuses Blood for the mutation guard whose decisions
hold requests the longest, while allowing the origin-containment guard that decides
synchronously.

Deployment finding: the probe first failed from the Windows host because Blood inside WSL2
cannot reach a fixture server listening on the Windows host (loopback does not forward that way,
and the host IP was refused). The probe therefore runs beside the target: fixture server and
Blood in WSL2, Journey's Node client attaching over CDP (verified reachable). The same constraint
applies to real use - a Windows-loopback dev server is not browsable by a WSL2 Blood Browser.
The Phase 2 startup comparison (WSL2, n = 10 per number) is in the benchmarks document:
Chromium cold launch median 40.6 ms (warm 28.2 ms), Blood attach median 3.5 ms, and Blood cold
start (server ready + attach) median 35.3 ms. An earlier paired run recorded 121.7 ms launch,
4.4 ms attach and 61.8 ms cold start (n = 3) under different load.

## Pair qualification (`scripts/engine-qualify.mjs`)

Discovery, headless preview and capture-only recording of the landing fixture through both
engines (Phase 1 run; single run on a light fixture):

| Operation                            | Chromium             | Blood                                | Verdict                                                                                             |
| ------------------------------------ | -------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Discover (3 pages, wall)             | 4554 ms              | 3592 ms                              | Identical shape: titles, heading counts/names, element and targetable counts, link counts all match |
| Preview (headless)                   | 4103 ms              | 3863 ms                              | Same step log, completes                                                                            |
| Record frames                        | 58                   | 28                                   | Blood captures fewer frames                                                                         |
| Frame gap median / max               | 17 ms / 733 ms       | 40 ms / 43 ms                        | Blood steadier, about half the cadence                                                              |
| First frame (SHA-256 prefix / bytes) | `f1b85e68…` / 121067 | `2a6dad26…` / 175368                 | Rendering differs byte-for-byte                                                                     |
| Export of the Blood run              | -                    | H.264 1920x1080@30, ffprobe-verified | Playable                                                                                            |

Wall times include CLI spawn overhead and are single runs on a light fixture; they do not
reproduce upstream's crawl benchmarks and should not be quoted as pipeline speedups.

For scale, the Chromium capture baseline on this branch (`pnpm benchmark:capture`, landing
fixture scroll workload) measured 53.79 captured fps over 5 segments (252 frames, 0 dropped, max
gap 34 ms) - the cadence Blood's 28-frame qualification capture is compared against above, on a
shorter workload.

The Phase 2 screencast diagnosis answered the 28-vs-58 question: Blood's median frame gap is a
fixed 40.6-40.7 ms (~24.6 fps) on slow and fast scrolls with zero repeated frames, so it is a
cadence ceiling, not dropped duplicate paints. `scripts/engine-qualify.mjs` now requires a
median frame gap of at most 34 ms for `record-blood-cadence-usable`. Re-running it in WSL2 on
2026-12-26 (output `artifacts/engine-qualify/qualify-cadence-check.json`) passed
`discovery-blood-runs` (identical discovery shape; 7408 ms Blood vs 10952 ms Chromium),
preview (6711 ms vs 7558 ms), `record-blood-runs`, and engine stamping in both manifests. Blood
recorded 27 frames vs Chromium's 50 (median gap 41 ms vs 17 ms, max 43 ms) and
`record-blood-cadence-usable` **failed** against the 34 ms rule. The MP4 export check in that
rerun failed only because the WSL environment's `ffmpeg` on PATH was an unrunnable Windows
launcher; the Phase 1 export check above passed with a working FFmpeg. Blood recording stays
explicit-only and unqualified.

## Phase 2-6 update (2026-12-26)

- **Live capability matrix (`scripts/probe-capabilities.mjs`):** both engines passed all six
  live checks (navigation, accessibility role, interaction, route containment, screencast,
  storage-state export); Chromium 6/6, Blood 6/6. `journey doctor --engines` runs the same probe
  (cached per engine version), reports both versions and the loopback CDP endpoint. See
  benchmarks section 6.
- **Startup and resources (`scripts/benchmark-engines.mjs --modes startup --runs 10`):**
  four-way WSL2 measurement with median / p95 / min / max in benchmarks section 1.1: Chromium
  cold launch (fresh Node process per sample) 40.6 ms, warm launch 28.2 ms, close 30.7 ms, peak
  Node tree 346.5 MB; Blood attach 3.5 ms, cold start (spawn server + ready + attach) 35.3 ms
  (bimodal server ready), close 1.1 ms, peak tree 127.9 MB. Sizes: benchmark frames 58 files /
  6,227,506 bytes; qualification run directories 6,066,364 bytes (Chromium, frames 6,058,918)
  and 4,269,972 bytes (Blood, frames 4,265,202).
- **Engine selection and provenance:** `--engine chromium|blood|auto` and `--blood-cdp-url` on
  `discover`, `plan`, `preview`, `record` and `generate`; optional `engine` on Studio
  `/api/discover` and `/api/plan` and the MCP `journey_plan` tool. `run.json`, discovery/plan
  outputs, CI summaries and preview/record results record `browserEngine`,
  `browserEngineRequested` and `browserEngineReason`; Studio plan results and MCP
  `journey_plan` expose the same `browserEngine*` fields. `run.json` also persists the cached
  live capability probe for the engine that ran as `browserEngineProbe` (or
  `browserEngineProbeError` when the probe fails, which never fails the run); record and preview
  results carry the same fields in `--ci` output, and `scripts/inspect-run.mjs` prints a probe
  summary. Evidence (2026-12-26, Windows host, fresh cache): a capture-only `record` wrote
  `browserEngineProbe` for Chromium 161.0.8219.4 with all 6 checks passed (`source: "live"`);
  the next `preview --ci` in the same cache directory reported 6/6 with `source: "cache"`.
  Discovery and plan results report selection only, so a fully cached discovery still starts no
  browser. Non-loopback CDP URLs are refused
  for explicit `blood`, make `auto` select Chromium with the reason recorded, and make the probe
  report unreachable. `auto` resolves ineligible operations (record, present, session, headed,
  stored sessions, mutation guard) to Chromium without contacting the Blood endpoint; a fully
  cached discovery needs no browser launch or attach.
- **Discovery parity (`scripts/check-discovery-parity.mjs`):** identical semantic page maps over
  the four-page parity fixture (0 disagreements); wall time 12408.2 ms Chromium vs 11465.5 ms
  Blood with probing (rerun after the cache version change). Real third-party applications were
  not available.
- **Discovery cache:** opt-in `--discovery-cache <dir>` / `--refresh-discovery` /
  `--clear-discovery-cache` (200 entries, 8 MiB, 15-minute TTL, bypassed with `--storage-state`,
  cache version 2 keyed by URL, engine, probe/settle budgets and sorted allowlist, entries parsed
  field by field into fresh objects, cached link diagnostics preserved). Warm plan time fell
  from 3696.8 ms to 2.3 ms (Chromium) and 3336.3 ms to 1.0 ms (Blood) with identical 12-step
  plans; discovery cache went from 11761.3 ms to 0.6 ms and 11658.8 ms to 0.4 ms, 4 hits without
  starting a browser.
- **Heavy pages (`scripts/check-heavy-pages.mjs`, `tests/fixtures/heavy`):** both engines render
  2D canvas and WebGL 1.0 and run the animation loop (~93/91 rAF in 1.5 s). Chromium delivered
  145 distinct screencast frames in 2.5 s (16.7 ms median gap); Blood delivered 1 frame.
  Chromium plays `canvas.captureStream()` video (320x180); Blood reports `captureStream`
  unavailable. Discovery found the same page/heading/element counts on both.
- **Adversarial checks (`scripts/check-blood-adversarial.mjs`):** all five pass - non-loopback
  refusal and `auto` fallback, cross-context cookie/storage isolation, route containment under
  the guard and under page-script navigation, and killing a private Blood server mid-discovery
  (settled in 863 ms, 1 page resolved, 5 skipped, no hang; `stopReason` remained `queue-empty`).
- **Cross-engine check (`scripts/check-cross-engine.mjs`):** on the landing fixture, Blood
  planned 6 steps (6712.5 ms) and Chromium previewed the same plan headless in 8069.4 ms with 5
  events and 0 recoveries.
- **Frame-hash kernel (see below):** the Blood sidecar was rejected and removed from the
  product; the experiment stays in `experiments/blood/frame-index/`.
- **CPU profile (`scripts/profile-journey.mjs`, Windows host):** discovery/plan and record are
  mostly Node waiting on Chromium (75% and 88% idle); export is dominated by canvas frame
  composition (`renderFrame` 70.5% of self samples); hashing is not a hot spot.
- **Decision:** ADR 0011 is accepted with scope **discovery and preview only**, opt-in and
  experimental; Chromium stays the default and only qualified engine.

## Blood frame-index kernel (rejected; kept as research in `experiments/blood/frame-index/`)

The Phase 1 prototype: a Blood program computing FNV-1a 64 over frame files, cross-checked
against the TypeScript twin that once lived in `packages/core/src/capture/frame-index.ts`:

- `blood test`: 3/3 pass (native; the MemFs test needs native execution). `blood check` and
  `blood lint`: clean.
- `blood build`: a 157 KB native binary (Clang 21 + LLD, user-local in WSL2; no sudo was
  available or needed).
- Equivalence over the 28 real frames of the Blood qualification run: every hash, size and
  duplicate mark matched. Single WSL run through `/mnt/c`: Blood 58 ms, TypeScript 480 ms.

Phase 2 measured it properly (`scripts/benchmark-kernels.mjs`, 58 frames, 6,227,506 bytes, 10
runs; tables in the benchmarks document): on ext4 the sidecar took 10.2 ms median including
process spawn, optimized TypeScript 22.5 ms, shared BigInt reference 224 ms, Node SHA-256 3.5 ms
and CRC-32 2.5 ms. The sidecar is faster than the optimized TypeScript twin, still slower than
Node's built-in hashing, has no product consumer (frame index and sidecar were removed from
`@journey/core`, exports, `doctor` and the old cross-check script), and cannot replace the
SHA-256 used for cache keys. The source, tests and README remain in `experiments/blood/frame-index/`
as research; nothing in Journey builds, starts or ships it.

## Reproduce

```sh
pnpm install --frozen-lockfile && pnpm build
node scripts/engine-probe.mjs --engine chromium          # Phase 1 probe
# Blood Browser in WSL2 or Docker, loopback only:
blood-browser serve --cdp --port=9222
node scripts/probe-capabilities.mjs --refresh            # live six-check capability matrix
node scripts/engine-qualify.mjs                          # pair qualification; fails the 34 ms cadence check on Blood
python3 -m http.server 4199 --bind 127.0.0.1 --directory tests/fixtures   # in WSL2
JOURNEY_FIXTURE_URL=http://127.0.0.1:4199 node scripts/engine-qualify.mjs
# paired benchmarks in WSL2 (same host for both engines; compare-engines refuses cross-host pairs):
node scripts/benchmark-engines.mjs --engine chromium --out artifacts/engine-benchmark/chromium.json
node scripts/benchmark-engines.mjs --engine blood --cdp http://127.0.0.1:9222 \
  --blood-browser-bin /path/to/blood-browser --out artifacts/engine-benchmark/blood.json
node scripts/compare-engines.mjs artifacts/engine-benchmark/{chromium,blood}.json
node scripts/diagnose-screencast.mjs --out artifacts/engine-diagnose
node scripts/benchmark-kernels.mjs --dir <dir-of-frames> --out artifacts/engine-kernels/ext4.json
node scripts/check-discovery-parity.mjs --out artifacts/engine-parity.json
node scripts/check-heavy-pages.mjs --out artifacts/engine-heavy.json
node scripts/check-blood-adversarial.mjs --out artifacts/blood-adversarial.json
node scripts/check-cross-engine.mjs --out artifacts/engine-cross.json
journey doctor --engines
# four-way startup benchmark, n = 10, and warm-cache / clear-cache checks:
node scripts/benchmark-engines.mjs --engine chromium --modes startup --runs 10 \
  --out artifacts/engine-benchmark/chromium-startup10.json
node scripts/benchmark-engines.mjs --engine blood --modes startup --runs 10 \
  --cdp http://127.0.0.1:9222 --blood-browser-bin /path/to/blood-browser \
  --out artifacts/engine-benchmark/blood-startup10.json
journey plan <fixture-url> --discovery-cache /tmp/journey-cache --clear-discovery-cache
# Windows host (Chromium only; Blood has no native Windows build):
node scripts/profile-journey.mjs --out artifacts/profile-summary.json
```

## Open gaps

- No native Windows Blood Browser; WSL2/Docker only. This workstation runs WSL2 in NAT mode
  (WSL could not reach a Windows-loopback dev server: `curl` returned 000); **mirrored
  networking** remains unverified.
- Real third-party applications from [compatibility](../product/compatibility.md) are not
  installed here; parity, heavy-page and adversarial evidence uses synthetic local fixtures.
- Blood recording stays unqualified: cadence ceiling ~24.6 fps, heavy animating pages stall its
  screencast and `canvas.captureStream()` video is unavailable; rendering differs byte-for-byte
  from Chromium. Audio/video playback is unsupported upstream.
- Independent human security review of the Blood/CDP boundary (Phase 6 critical-change review)
  was not available in-session; loopback-only URLs, fail-closed refusals, route containment,
  context isolation and hostile `frames.json` tests are in place, but upstream Blood Browser is
  unaudited and pre-1.0.
- Mutation-guard holds longer than the probed shapes untested; `--no-side-effects` stays refused
  on Blood.
- Upstream is pre-alpha/0.1.x: re-pin and re-run the scripts per upgrade before moving any
  capability from experimental to qualified.
