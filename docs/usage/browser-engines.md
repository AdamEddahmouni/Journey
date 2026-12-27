# Browser engines: Chromium and Blood (experimental)

Journey runs on Playwright-launched **Chromium** by default. It can also attach to a
**Blood Browser** CDP server for headless discovery and preview. Blood is an early
upstream project (0.1.x) and stays opt-in: Chromium remains the default and the
reference engine on every surface.

The evidence behind this page is in
[Blood Next Engine benchmarks](../engineering/blood-next-engine-benchmarks.md) and the
[qualification report](../engineering/blood-next-engine.md). The decision is
[ADR 0011](../decisions/0011-blood-next-engine.md).

## Selecting an engine

`discover`, `plan`, `preview`, `record` and `generate` accept:

| Option                  | Meaning                                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `--engine chromium`     | Default. Playwright launches Chromium.                                                              |
| `--engine blood`        | Headless CDP attach to Blood Browser. Never falls back silently; refuses combinations below.        |
| `--engine auto`         | Blood for clean headless discovery/preview when the endpoint answers, Chromium otherwise.           |
| `--blood-cdp-url <url>` | Blood CDP discovery URL. Default `JOURNEY_BLOOD_CDP_URL` or `http://127.0.0.1:9222`. Loopback only. |

The engine is a run-time choice. It is never written into a project file. Run manifests and
preview/CI results record `browserEngine`, `browserEngineRequested` and `browserEngineReason`;
discovery and plan results carry the same three values in an `engine` object, and Studio planning
and MCP `journey_plan` results expose the three `browserEngine*` fields.

Each recorded run also persists the cached live capability probe for the engine that ran in
`run.json` as `browserEngineProbe` (engine, version, user agent, CDP URL, probe version,
`probedAt`, `source: "live" | "cache"`, the six checks with a `status` and `attempts` count,
`supported`, `outcome: "supported" | "unsupported" | "inconclusive"` and `cacheable`), or
`browserEngineProbeError` when the probe fails; a probe failure never fails the run. Record and
preview results carry the same fields in `--ci` output. Discovery and planning results report
selection only, so a fully cached discovery still starts no browser.

The probe distinguishes a passed check from a confirmed unsupported capability, a timeout, a
disconnected page, a browser initialization failure, a transient execution error, a skipped
dependent check and an unknown failure. Timeout, disconnect, initialization, transient and
unknown failures get one bounded retry; settled passes and confirmed unsupported results do not.
Only settled outcomes are cached: a supported result is reused for seven days, a confirmed
unsupported result for 24 hours, and an `inconclusive` result is never persisted, so the next run
probes live and can recover. Every failed check still fails closed (`supported: false`). The
cache lives in `JOURNEY_CAPABILITY_CACHE_DIR` or the OS temp directory; probe version 2
invalidates older entries. `doctor --engines`, `scripts/inspect-run.mjs` and
`scripts/compare-runs.mjs` show or warn about the engine and probe.

### What Blood is used for

| Surface / option                                        | `--engine blood`                                                                                            | `--engine auto`                     |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Discovery and planning (headless)                       | Allowed (experimental, opt-in; not qualified)                                                               | Blood when reachable, else Chromium |
| Preview (headless)                                      | Allowed (experimental, opt-in; not qualified)                                                               | Blood when reachable, else Chromium |
| Recording                                               | Explicit only; unqualified (~25 fps cadence ceiling, heavy animating pages stall, no `captureStream` video) | Chromium                            |
| Headed runs (`--headed`, Studio preview, `present`)     | Refused                                                                                                     | Chromium                            |
| Stored sessions (`--storage-state`)                     | Refused                                                                                                     | Chromium                            |
| Mutation guard (`--no-side-effects`, `--allow-request`) | Refused                                                                                                     | Chromium                            |
| Session sign-in (`journey session save`)                | Refused                                                                                                     | Chromium                            |

Refusals are errors, not silent fallbacks. `auto` only falls back before a run starts and
records why; a non-loopback `--blood-cdp-url` or `JOURNEY_BLOOD_CDP_URL` is refused for explicit
`blood` and makes `auto` select Chromium with that reason. `auto` resolves ineligible operations
(recording, presentation, session, headed, stored sessions, mutation guard) to Chromium without
contacting the Blood endpoint. Studio's `/api/discover` and
`/api/plan` endpoints and the MCP `journey_plan` tool accept an optional `engine` (`chromium`,
`blood` or `auto`). `doctor --engines` shows the live capability probe (navigation, role
queries, input dispatch, route containment, screencast frames and storage-state export; six
checks, cached per engine version).

### Discovery cache

`discover`, `plan` and `generate` accept `--discovery-cache <dir>` to reuse fresh discovered
page maps from a local directory, and `--refresh-discovery` to ignore cached pages for one
run. Cache format version 4 stores complete, normalized, label-bearing same-origin links and
page/view fingerprints, independent of the crawl that produced them; traversal seen-filtering and
objective ranking are applied after a cache hit so cold and warm runs produce the same graph,
ordering and accounting. Entries are keyed by URL, engine, probe budget, settle budget, guard and
allowlist settings. The objective is not part of the key: changing `--goal` reuses cached page
observations and only changes frontier ordering and coverage reporting. Entries are parsed field
by field when read, including nested link details and fingerprints; old versions, stale entries
and malformed data are rejected as misses. The cache is bounded to 200 entries and 8 MiB with a
15-minute TTL by default. A fully cached page map needs no browser start. The cache is local only
and bypassed whenever `--storage-state` is used, because a map of an authenticated application is
not written to disk. `--clear-discovery-cache` deletes the `--discovery-cache` directory before
the run (it requires `--discovery-cache <dir>`).

## Windows + WSL2 setup (verified path)

Blood Browser has no native Windows build. On Windows, Journey attaches from Windows to a
Blood server running in WSL2 Ubuntu over loopback. Journey never installs, downloads or
starts Blood for you.

1. Install WSL2 Ubuntu and the pinned tools from the table below inside it. Verify the
   checksums from the upstream release.
2. Start the Blood CDP server **on loopback** in a WSL2 terminal:

   ```sh
   blood-browser serve --cdp --port=9222
   ```

   Leave the terminal open while you work. Stop it with `Ctrl+C`. Journey refuses any
   `--blood-cdp-url` or `JOURNEY_BLOOD_CDP_URL` that is not `127.0.0.1`, `localhost` or
   `::1`, because the endpoint has no authentication.

3. Check health from Windows (WSL2 forwards loopback by default):

   ```sh
   journey doctor --engines
   ```

   A reachable server reports its version and user agent plus the capability probe result.

4. Run a command with Blood:

   ```sh
   journey discover http://127.0.0.1:4173/ --engine blood
   journey plan http://127.0.0.1:4173/ --engine auto
   ```

### Target reachability

The application Journey opens must be reachable **from the Blood process**, which lives in
the WSL2 network namespace. A dev server listening on Windows `127.0.0.1` is not reachable
from WSL2 by default. Two supported options:

- Serve or expose the application inside WSL2 (for example
  `python3 -m http.server 4199 --bind 127.0.0.1 --directory tests/fixtures` from the WSL2
  checkout path), then point Journey at `http://127.0.0.1:4199/`.
- Use an address the WSL2 namespace can reach.

WSL2 **mirrored networking** (`networkingMode=mirrored` in `.wslconfig`, Windows 11 22H2+)
was evaluated as a way to reach Windows-loopback dev servers, but was not verified on this
workstation; treat it as an unverified option and test it from WSL2 with `curl` before
relying on it.

### Pinned versions

| Component     | Pin                                             | License                            |
| ------------- | ----------------------------------------------- | ---------------------------------- |
| Blood Browser | 0.1.1 (`Chrome/151.0.0.0`, `blood-browser/0.1`) | MIT (third-party notices upstream) |
| Blood Lang    | 0.0.23                                          | MIT (third-party notices upstream) |
| Playwright    | 1.66.1 (bundled Chromium 161.0.8219.4)          | Apache-2.0                         |

Checksums (SHA-256 of the downloaded archives, verified against the upstream `SHA256SUMS` and
`SHA256SUMS.txt` on 2026-12-26):

- `blood-browser-linux-x64.gz`: `0456b8a9be60a4f03fc6be2628e568885d238a7a9d7c631fa8f5a024e8e0bf03`
- `blood-0.0.23-linux-x86_64.tar.gz`: `22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a`

Verify the archives against the upstream release checksum file before use. Blood binaries are
external tools: Journey does not bundle, download or commit them. The Blood frame-index sidecar
in `experiments/blood/frame-index/` is not part of Journey and was not adopted (see the
benchmarks document).

## Rollback

Nothing is installed or persisted by using Blood:

1. Drop `--engine blood` / `--engine auto` (or set `--engine chromium`).
2. Stop the Blood server in WSL2 (`Ctrl+C`).
3. Optionally unset `JOURNEY_BLOOD_CDP_URL` and delete the local caches:
   `--discovery-cache` directory and the capability cache
   (`JOURNEY_CAPABILITY_CACHE_DIR`, default `journey-engine-capabilities` in the OS temp
   directory).

Chromium remains the default, so commands without engine options behave as before.
