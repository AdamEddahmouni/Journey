# 0011 - Blood browser engine (experimental, discovery and preview)

- Status: accepted
- Date: 2026-12-26
- Supersedes: none
- Superseded by: none
- Related: [0002 - Capture method for the MVP](0002-capture-method.md) ·
  [Benchmarks](../engineering/blood-next-engine-benchmarks.md) ·
  [Qualification report](../engineering/blood-next-engine.md) ·
  [Browser engines guide](../usage/browser-engines.md)

## Context

Blood Browser (a from-scratch browser written in the Blood language, attached
over the Chrome DevTools Protocol) and Blood Lang itself are both early:
Blood Browser 0.1.1 reports roughly 97-100% of Chrome-passing Playwright tests
over CDP, Blood Lang 0.0.23 is pre-alpha with no compatibility guarantee before
1.0, known ownership-checker gaps, and unaudited cryptography. Neither is
audited for sensitive data. Blood Browser has no native Windows build; on
Windows it runs in WSL2 or Docker. Both are MIT-licensed with third-party
notices upstream.

Journey's qualified surface is Playwright-launched Chromium
(`packages/core/src/browser.ts`, ADR 0002 screencast capture, single
route-chain safety guards, stored sessions, mutation guard). The question was
whether a second, CDP-attached engine could be added behind the existing
Playwright surface without weakening safety or the capture contract, whether
it improves discovery/plan cost, and whether a Blood kernel earns a place
beside the TypeScript engine.

Phases 2-4 measured it (paired WSL2 host; full tables in the
[benchmarks document](../engineering/blood-next-engine-benchmarks.md)):

- **Startup:** Chromium cold launch median 40.6 ms (p95 278.9) and warm launch
  28.2 ms versus Blood attach 3.5 ms and cold start (server ready + attach) 35.3 ms
  median (n = 10 each); Node process tree 346.5 MB versus 127.9 MB. Blood cold
  start is bimodal (4 samples 8-14 ms, 6 samples 57-59 ms). An earlier paired run
  measured 121.7 ms launch, 4.4 ms attach and 61.8 ms cold start (n = 3).
- **Discovery parity:** identical semantic page maps over the four-page parity
  fixture (0 disagreements); wall time 13.08 s (Chromium) versus 11.70 s
  (Blood) with probing; Blood used about one third of the memory. Real
  third-party applications were not available to test.
- **Discovery cache:** repeat plan time fell from 3696.8 ms to 2.3 ms (Chromium)
  and 3336.3 ms to 1.0 ms (Blood), with identical steps; discovery cache from
  11761.3 ms to 0.6 ms and 11658.8 ms to 0.4 ms (earlier run: 3645 ms to 100 ms
  and 3449 ms to 12 ms).
- **Screencast cadence:** Blood's median frame gap is a fixed 40.6-40.7 ms
  (~24.6 fps) on slow and fast scrolls with zero repeated frames: a cadence
  ceiling below the 30 fps recording rule. On a heavy animating page Blood
  delivered 1 screencast frame in 2.5 s versus Chromium's 145 distinct frames,
  and `canvas.captureStream()` video was unavailable.
- **Frame hashing:** optimized TypeScript FNV-1a 22.5 ms over 58 frames
  (ext4), Blood sidecar 10.2 ms including spawn, Node SHA-256 3.5 ms and
  CRC-32 2.5 ms. The sidecar is slower than built-in hashing and has no
  product consumer.
- **Live capability probe:** both engines pass all six checks (navigation,
  accessibility role, interaction, route containment, screencast,
  storage-state export).

## Decision

Add an experimental, opt-in browser-engine seam for **discovery and preview
only**; Chromium stays the default and the only qualified engine. Recording
with Blood is explicit-only and unqualified.

- **Engine selection lives in `packages/core/src/browser-engine.ts`.**
  `--engine chromium|blood|auto` (CLI `discover`, `plan`, `preview`, `record`,
  `generate`), optional `engine` on Studio `/api/discover` and `/api/plan`, and
  the MCP `journey_plan` tool select launched Chromium or a CDP-attached Blood
  Browser (`chromium.connectOverCDP`, never an executable-path swap). Default
  is Chromium. `auto` attaches Blood only for clean headless discovery/preview
  when the loopback endpoint answers; recording, presentation, headed and
  session work stay on Chromium under `auto`, resolved without contacting the
  Blood endpoint.
- **Loopback-only CDP URLs.** `normalizeBloodCdpUrl` accepts only
  `127.0.0.1`, `localhost` or `::1`, because the Blood CDP endpoint has no
  authentication. A non-loopback `--blood-cdp-url` or `JOURNEY_BLOOD_CDP_URL`
  is refused for explicit Blood, makes `auto` fall back to Chromium with the
  reason recorded, and makes the probe report unreachable with that error.
- **Explicit Blood is fail-closed.** It refuses headed use, stored session
  state, and the no-side-effects mutation guard (`--no-side-effects` /
  `--allow-request`), and refuses presentation and session surfaces outright.
  An explicit Blood request that cannot connect is an error, never a silent
  Chromium fallback.
- **Provenance is recorded.** `run.json` (and discovery/plan results, CI
  summaries, preview/record results, Studio plan results and MCP `journey_plan`)
  records `browserEngine`, `browserEngineRequested` and `browserEngineReason`. It
  stays out of the project protocol. `doctor --engines` reports versions, the CDP
  endpoint and a cached live capability probe (six checks, cached per engine
  version). Each recorded run persists that probe in `run.json` as
  `browserEngineProbe` (engine, version, user agent, CDP URL, probe version,
  `probedAt`, `source`, checks, `supported`), or `browserEngineProbeError` when the
  probe fails; a probe failure never fails the run. Record and preview results
  carry the same fields in `--ci` output. Discovery and plan results report
  selection only, so a fully cached discovery starts no browser and runs no
  probe. `scripts/inspect-run.mjs` shows engine fields and a probe summary, and
  `scripts/compare-runs.mjs` warns on engine mismatches. `ENGINE_CAPABILITIES`
  remains the policy table; probe results are facts and do not widen it.
- **Recording with Blood is explicit-only and unqualified.** The 30 fps
  cadence check in `scripts/engine-qualify.mjs` now requires a median frame
  gap of at most 34 ms, which Blood fails (~40.6 ms). Blood rasterization also
  differs byte-for-byte, heavy animating pages stall its screencast, and the
  Playwright-recorded Blood run fails the tightened qualification check.
  ADR 0002's Playwright-screencast method is unchanged; recording stays on
  Chromium.
- **Discovery cache is adopted.** An opt-in local cache (`discoveryCache`
  option, `--discovery-cache <dir>`, `--refresh-discovery`,
  `--clear-discovery-cache`) stores discovered page maps bounded and keyed (cache
  version 2) by URL, engine, probe budget, settle budget, guard mode and sorted
  request allowlist, with a TTL (default 15 minutes). Entries are parsed field by
  field into fresh objects (a malformed page is a miss) and cached link
  diagnostics restore identical counts. A fully cached discovery does not launch
  or attach a browser. The cache is bypassed whenever `storageState` is used so
  authenticated maps never reach disk.
- **The Blood Lang frame-index sidecar is rejected.** The frame-index module
  and sidecar were removed from `@journey/core` and from `doctor` because no
  product consumer exists and Node's built-in SHA-256/CRC-32 are faster on the
  same bytes than the sidecar including its spawn. The experiment stays in
  `experiments/blood/frame-index/` as research; nothing in Journey starts it,
  and SHA-256 remains the only trusted digest.

## Rejected alternatives

- **Replace Chromium.** Rejected: rendering fidelity, screencast cadence on
  heavy pages, headed/session surfaces, and native-Windows availability all
  favor Chromium, and upstream conformance is a single developer-run pass
  over a fast-moving 0.1.x browser.
- **Silent fallback from Blood to Chromium.** Rejected: a run that quietly
  switches engines invalidates its own manifest and any fidelity comparison.
  `auto` selects up front with a reason; explicit `blood` fails.
- **Qualify Blood recording with a lower cadence target.** Rejected: the
  product's 30 fps recording rule stays; an exception would weaken every
  comparison against Chromium recordings.
- **Ship the frame-index sidecar or rewrite the engine in Blood.** Rejected:
  profiling and kernel benchmarks show no hot spot where a pinned pre-alpha
  toolchain beats Node or the browser, and the sidecar lacks a consumer.

## Consequences

- Easier: discovery and preview can attach to an already running Blood server
  (3.5 ms attach vs 40.6 ms cold Chromium launch; 35.3 ms Blood cold start) with
  about one third of the Node memory and identical discovery maps on the parity
  fixture; the seam (`launchJourneyBrowser`) centralizes engine selection, so a
  future qualified engine plugs in at one point. Warm discovery caches make
  repeat plan runs near-instant (1-2 ms plan stage, no browser start). Each
  recorded run carries its engine's probe evidence (`browserEngineProbe`) and
  record/preview `--ci` results include it; the per-version cache keeps this to
  one probe run per engine build.
- Harder: a second engine to pin and re-qualify per upstream release (Blood
  Browser 0.1.1 and Blood Lang 0.0.23 are the pins), a WSL2/Docker
  deployment constraint on Windows (the target must be reachable from the
  Blood process; a Windows-loopback dev server is not), and an explicit guard
  exclusion: the mutation guard's long request holds are refused on Blood
  because upstream documents auto-release of held requests after about 500 ms,
  even though our 900 ms/1200 ms holds stayed held on this machine and
  version.
- Unqualified and open: real third-party applications from
  [compatibility](../product/compatibility.md), independent security review
  of the Blood/CDP boundary (Phase 6 critical-change review), WSL2 mirrored
  networking, video playback (`captureStream` unavailable), and Blood
  recording. Revisit
  when upstream ships a Windows build and a 30 fps-capable screencast, when
  real-application parity is measured, or when a profiled hot spot larger than
  hashing justifies another kernel.
