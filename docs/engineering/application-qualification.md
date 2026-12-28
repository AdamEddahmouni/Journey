# Independent application qualification - TodoMVC (U04)

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Internal engineering record, 2026-12-17. A second independently developed
application was run through Journey to test discovery, planning, recording and
output composition beyond the Grafana showcase. Local only; synthetic data; no
account and no production system.

## Application

- **TodoMVC - jQuery example** (`examples/jquery/dist`), from the public
  `tastejs/todomvc` repository, served at `http://127.0.0.1:4200/` with the
  repository's static fixture server. It is a prebuilt static app: no package
  install, no build and no backend.
- State is browser-local (localStorage); every run starts empty.

## Results

| Check                | Result                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Discovery            | 1 page, title "TodoMVC: jQuery", 1 heading, 7 elements, 0 sensitive                                                 |
| Deterministic plan   | 2 steps: navigate, type into "What needs to be done?"; the goal matched nothing, so the planner showed the overview |
| Deterministic record | Completed: 3.7 s, 16 captured frames, 111 encoded frames, 142 KB MP4                                                |
| AI plan (Qwen2.5 7B) | 3 steps after one repair: navigate, type "Buy milk", wait 800 ms                                                    |
| AI record            | Completed: 10.6 s wall, valid MP4                                                                                   |
| WebM re-export       | Completed from the AI run                                                                                           |
| GIF re-export        | Refused at 1920x1080/30 fps with exact guidance; completed at `--size 1280x720 --fps 20`                            |

Planning and recording walls: AI plan 22.2 s including discovery; deterministic
plan and record are faster because no model is involved.

## Unsupported behaviour (documented, not a defect)

TodoMVC adds a todo only when Enter is pressed in the input. The closed action
protocol has no key-press action, so Journey can type into the field but cannot
submit it. With an empty list, the per-item checkbox, the filters and the
clear-completed control never appear. The demonstration therefore shows the
empty state and typing; it cannot show completing or filtering todos. Reaching
those states would need either a seeded session state or a new protocol action,
and both are product decisions, not fixes.

## Findings

- Journey works on a second real third-party app for the supported actions.
- The 30 s AI timeout was too tight for this app in one run (the request aborted
  and fell back). With `JOURNEY_AI_TIMEOUT_MS=120000` the same objective planned
  in 22 s. The configurable timeout was added on this branch as a result.
- Bounded formats behave as documented: the GIF path refuses an unsupported
  size/fps combination instead of silently degrading.

## Reproduce

```powershell
git clone --depth 1 https://github.com/tastejs/todomvc <temp>\todomvc
node scripts/serve-fixtures.mjs <temp>\todomvc\examples\jquery\dist 4200
node apps/cli/dist/bin.js discover http://127.0.0.1:4200/
node apps/cli/dist/bin.js plan http://127.0.0.1:4200/ --goal "add a todo item" -o artifacts/u04/todomvc-auto.journey.json
node apps/cli/dist/bin.js record artifacts/u04/todomvc-auto.journey.json -o artifacts/u04/runs
# AI (llama-server on 8080 with Qwen2.5 7B, see ai-qualification.md):
node artifacts/u03/ai-qualify.mjs --model <gguf> --label todomvc-7b --url http://127.0.0.1:4200/ `
  --goal "add a todo item, mark it complete and filter to completed" --ai-timeout 120000 --record
```

## Limits

- One additional application, one objective, one recorded AI plan.
- No authenticated environment and no responsive-layout check.
- Replay fidelity was not measured numerically; the run manifests and media
  checks passed.

# Requalification - Vikunja and Django Oscar (2026-12-24)

Internal engineering record. This requalifies the merged #62 and #63 fixes and the #55 media
artifacts on the current branch. The v0.3.0 checkpoint record above and in
[v0.3.0-checkpoint-5.md](v0.3.0-checkpoint-5.md) stays historical.

## Environment

- Windows 11 Home, local disposable instances only, synthetic data.
- **Vikunja 2.8.0** at `http://127.0.0.1:8127/`, SQLite database under the user profile,
  `demo` account, project `Demo sprint` with four tasks, saved session
  `artifacts/apps/state-vikunja.json`.
- **Django Oscar 4.2.1** at `http://127.0.0.1:8125/`, sandbox SQLite catalogue (82 books),
  admin account, saved session `artifacts/apps/state-oscar.json`.
- CLI built from this branch. Evidence is under `artifacts/apps/requalification/`
  (gitignored): discovery, plan, record and preview logs; run directories; exported MP4s;
  `ffprobe` output; media-quality reports; extracted frames; benchmark comparison.

## #62 - Vikunja hidden checkbox

Commands:

```sh
journey --ci discover http://127.0.0.1:8127/ --storage-state artifacts/apps/state-vikunja.json \
  --max-pages 3 --max-depth 1 --json
journey --ci plan http://127.0.0.1:8127/ --goal "Show the demo sprint project and its tasks" \
  --storage-state artifacts/apps/state-vikunja.json -o artifacts/apps/requalification/vikunja/auto.journey.json --json
journey --ci record artifacts/apps/requalification/vikunja/auto.journey.json \
  --storage-state artifacts/apps/state-vikunja.json -o artifacts/apps/requalification/vikunja/runs
```

| Check                   | Result                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery               | 3 pages (page limit); start page 46 elements including four task checkboxes                                                           |
| Automatic plan          | 4 steps: navigate `/`, click checkbox `Mark 'Archive old tasks' as done`, navigate `/tasks/4`, click button `Notifications`           |
| Recording               | Exit 0; 5.5 s, 1920x1080 H.264, 30 fps, 165 frames, 915,904 bytes; 87 captured frames                                                 |
| Hidden-control handling | Log: `Activated hidden control Mark 'Archive old tasks' as done through its visible label.` No force-click and no recovery was needed |
| Server state            | Task 4 `Archive old tasks` was done after the run; reset to not done for repeatability (`record-db.txt`)                              |

**Result: #62 passes.** The `sr-only` checkbox no longer fails the click; Journey activates the
visible label and the automatic plan records end to end.

## #63 - Oscar automatic plan and delete refusal

Commands:

```sh
journey --ci plan http://127.0.0.1:8125/en-gb/catalogue/ --goal "Show the book catalogue; open a product" \
  -o artifacts/apps/requalification/oscar/auto.journey.json --json
journey --ci record artifacts/apps/requalification/oscar/auto.journey.json \
  -o artifacts/apps/requalification/oscar/runs
journey --ci preview artifacts/apps/oscar-delete.journey.json --headless \
  --storage-state artifacts/apps/state-oscar.json
node scripts/benchmark-intelligence.mjs --suite hard --label requalification-2026-12-24
node scripts/compare-benchmark.mjs artifacts/j015-hard/v030-checkpoint5/benchmark.json \
  artifacts/j015-hard/requalification-2026-12-24/benchmark.json
```

| Check                             | Result                                                                                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic plan (public catalogue) | 6 steps: navigate catalogue; scroll `UNIX Network Programming: Interprocess …`; scroll `Introduction To The Theory …`; select `rating` in `Sort by`; navigate category `library-resources-technical-services_51`; scroll `Customer Reviews` |
| Recording                         | Exit 0; 9.07 s, 1920x1080 H.264, 30 fps, 272 frames, 1,848,751 bytes; 131 captured frames. Sorting now happens after the scrolls, so the later target remains on the page                                                                   |
| Hard benchmark (fresh run)        | 8/8 executions, coverage 0.875, objective fulfillment 1, reference 1/1; 0 ungrounded, ordering, repeated, sensitive, step-budget or continuity violations                                                                                   |
| Comparison with checkpoint 5      | No execution, coverage, objective, grounding, ordering or safety regressions. Average duration accuracy 0.9125 -> 0.9034 and average estimate accuracy 0.9867 -> 0.9584 were slightly lower; plan latency is advisory (7 -> 19 ms)          |
| Dashboard Delete refusal          | `journey --ci preview` exited 3 with `Refusing consequential action on "Delete"`; product 47 and all 82 products remained in SQLite (`delete-db.txt`)                                                                                       |

**Result: #63 passes with limits.** The automatic sort/category plan completes. One limitation was
observed: running the same catalogue goal with the saved admin session present selected
`/en-gb/accounts/profile/` and `Toggle Dropdown` instead, because account controls are exposed in
the discovered map; that authenticated plan is saved as `auto-auth.journey.json`. The catalogue
requalification therefore uses the public storefront, as the original checkpoint did.

## #55 - Media artifacts

The fresh Oscar auto-recording above was used for media review. `node scripts/media-quality.mjs`
(JSON and text saved under `artifacts/apps/requalification/media/`) reported:

- 272 frames / 9067 ms; **0 blank frames** (0.0%); frame-diff mean 2.67, p95 9.79, one change spike
  at 2467 ms; camera max zoom 1.5, 0 hard cuts, 0 clipped targets, 5 keyframes, one short reading
  hold of 988 ms on the `Sort by` select.
- Frame inspection (extracted PNGs in `media/frames/`): frames from 0 to 2.1 s show the intentional
  dark stage backdrop with the site label and `Made with Journey` footer, not a white or
  pre-navigation blank document; the first stored application frame is at 2458 ms. The initial
  frame is acceptable stage design, not a leaked blank capture.
- Click coordinates and cursor: at 3.0 s during the first scroll the pointer is visible near the
  book grid; at 4.95-5.0 s the pointer sits on the `Sort by` combobox, matching the timeline
  `select` event at 4925 ms, point (1396.73, 423.59) inside box (1331.41, 404.59, 130.64, 38) in
  the 1920x1080 viewport. The end frame shows the category page and `Customer Reviews`.
- Focused regression tests: `packages/core/src/capture/{media,compositor,frames}.test.ts` passed
  (3 files, 52 tests) in 53.8 s; log saved.

**Result: #55 passes.** No initial blank capture, misplaced click marker or missing cursor between
moves was observed in the fresh recording.

## Reproduce

The exact commands are in the sections above and in the logs under
`artifacts/apps/requalification/`. Servers must be running on ports 8125 and 8127 with the saved
sessions refreshed by `artifacts/apps/login-state.mjs`.

## Synthetic Project Velocity corpus (2026-12-26)

Separate from the third-party records above, Sprint 2 added ten synthetic local fixtures under
`tests/fixtures/velocity-apps` and `scripts/qualify-applications.mjs`: static marketing pages, a
pushState SPA, a multi-step form, a chart dashboard, modal/tabs, nested scrolling, SVG-heavy
content, CSS animation, canvas animation and a local Grafana-style analytics showcase. These are
Journey-owned test fixtures, **not** third-party applications, and are not counted as independent
compatibility evidence.

A full Chromium run (`artifacts/velocity/applications/qualification.json`) completed discovery,
planning and capture-only recording for 10/10 fixtures (16 pages, 79 targetable controls, 114.0 s,
401.1 MB peak tree memory, zero failures). Narrow security checks passed for zero external source
references/runtime requests, zero alternate-origin requests or pages, destructive-link refusal in
discovery and planning, and complete capability-probe provenance (1 live, 9 cached). A run with
Blood reachable over WSL2 (`qualification-both.json`) exercised discovery, planning and capture
attempts on all ten fixtures, but Blood recording stays experimental and this does not qualify it.
Known limitations remain: Blood recording is unqualified, canvas animation capture is deficient,
multimedia capture limitations remain, upstream Blood security maturity is limited, and a native
Windows Blood Browser is unavailable. Chromium remains the qualified default.
