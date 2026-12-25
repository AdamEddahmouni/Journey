# Roadmap

Journey is pre-1.0. This page states direction without dates or promises: what is qualified today,
what is known to be limited, and which directions are actively tracked in the issue tracker.

## Implemented and platform-qualified (v0.2.0)

- Bounded, stateful discovery of running web applications, with sections, views, transitions and
  control prerequisites.
- Goal-focused deterministic planning with no model, optional AI-assisted planning over an
  OpenAI-compatible endpoint, and fully manual step authoring.
- Real-browser execution of the closed action protocol with origin containment and consequential
  action blocking.
- Cinematic camera direction, cursor easing, scroll shaping, click emphasis, and dark or light stage.
- MP4 (H.264) output at the project's presentation size, plus WebM (VP9) and GIF re-export.
- Replay recovery for delayed or renamed targets, reported in every run manifest.
- Authorized sessions for signed-in apps: local, revocable, never embedded in projects.
- Studio: plan, edit, scene grouping, presentation presets, undo/redo, preview, record, playback,
  re-export and project import/export.
- Live presentation (`journey present`), an optional MCP adapter, and a diagnostic `journey doctor`.

## Known limitations

- macOS is not qualified; Linux media export depends on a system FFmpeg.
- Chromium only.
- Compatibility with third-party applications is established case by case - Grafana OSS and
  TodoMVC are two independent examples, not a compatibility matrix.
- Replay is not pixel-identical to the original recording.
- Discovery is deliberately bounded (10 pages, depth 2, 60 seconds by default).
- Consequential action blocking is a heuristic, not a sandbox guarantee.
- The desktop agent is experimental: the scripted Windows input path is qualified on one
  Windows 11 desktop; local model grounding and model-driven tasks are not qualified, and the
  policy is a mitigation, not a sandbox. The CLI desktop recording/projection/export path and the
  Electron shell's live recording with embedded Studio Open in Studio, edit, save into the source
  run and re-export passed fixture runs (the shell run used a scripted local endpoint; saving
  rebuilds the run's stored timeline and frame timing, so re-export renders the saved edits from
  the stored frames).

## v0.2.1 - patch release

Confirmed defects and accepted review follow-ups only; no new features ride along:

- Capture visual artifacts accepted in the media review (initial blank frame, pre-wait click
  coordinates, cursor opacity between moves).
- Studio planning cancellation and aborting running jobs on shutdown.
- The shared identity/naming helper cleanup recorded as the first post-release refactor.
- Defects confirmed by users after the public source transition.

The patch procedure is in the launch package; a v0.2.1 milestone tracks the confirmed items.

## v0.3.0 - instrumented demonstrations (released 2026-12-18)

See the [v0.3.0 release notes](../release/v0.3.0.md).

- Multi-page narrative planning with value scoring, clause order, prerequisites, duration
  targeting and explanations.
- Application map, exclusions, discovery budgets and grounded step insertion in Studio.
- Timeline with draggable/snapped/keyboard-operated keyframes and a motion inspector.
- Structured presentation elements, brand configuration and templates.
- Export quality profiles, two-pass GIF palette, export cache and qualified hardware encoding.
- Browser-level Studio interaction and accessibility qualification.
- Independent application evidence for documentation, admin, project-management and
  e-commerce shapes, with the failures recorded.

Follow-up fixes and evidence merged after the release: capture visual artifacts (#55), Studio
planning cancellation and job shutdown (#56), shared naming helpers (#57), hidden-control label
activation (#62), state-dependent plan targets (#63), CI mode (#12), capture budgets (#30),
replay fidelity (#48), and the opt-in no-side-effects mode (#64). Vikunja and Django Oscar were
requalified on 2026-12-24; see [compatibility.md](../product/compatibility.md).

## v0.3.1 and later - hardening and depth

Dependency-ordered, tracked in the issue tracker (no duplicate backlog here):

1. Cross-run export caching and incremental compositing.
2. Multi-clip composition (#9): experimental `journey compose` exists, ADR 0006 is proposed and
   Studio has no composition surface.
3. More application categories as disposable environments allow (#49), and the remaining
   safety probes (#50).
4. Advanced timeline controls (#6, #7) and reusable presentation components.
5. Longer-duration optimization and further cinematic quality (#7).

The application-compatibility fixes (`sr-only` activation, state-dependent plan targets) and
CI/capture/replay/safety follow-ups (#12, #30, #48, #55, #56, #57, #62, #63, #64) are delivered
or recorded on the current branch; the remaining items above stay tracked in the issue tracker.

## v0.4.0 and later - the desktop agent program (main line)

Since December 2026 the main development line is the desktop agent program: Journey gains a
cross-platform desktop agent (voice or text, any application) while keeping the demonstration
pipeline as its differentiator. The program is planned in
[agent-master-plan.md](../engineering/agent-master-plan.md) and sequenced task by task in
[agent-implementation-roadmap.md](../engineering/agent-implementation-roadmap.md).

Proposed release mapping (the milestones are named in the plan):

| Release | Milestone | Outcome                                                            |
| ------- | --------- | ------------------------------------------------------------------ |
| v0.4.0  | M1        | Desktop foundation: protocol, policy, loop, Windows surface, shell |
| v0.5.0  | M2        | Real-time loop and voice                                           |
| v0.6.0  | M3        | One application: Studio inside the shell, session to demo          |
| v0.7.0  | M4        | All operating systems qualified as hardware allows                 |
| v0.8.0  | M5        | Automations, skill packs, agent-native integrations                |
| v0.9.0+ | M6        | Multi-session sharing and an optional hosted tier                  |

The v0.3 line (including its patch releases) stays its own release train. Directions already
tracked as issues move into the program instead of being duplicated: repository awareness for
routes and features (#20) and changelog-aware demonstrations (#21) feed planning and discovery;
SDK (#11), CI mode (#12), MCP expansion (#10) and the GitHub Action (#13) are A13; semantic change
detection remains a director/explorer direction.

Agent program status (2026-12-25): M1 reached its gate on one Windows 11 desktop (five scripted
tasks, policy table, kill switch). M3 is implemented: a live Windows fixture session was
recorded, projected to a schemaVersion 2 project, exported to MP4/WebM/GIF and cache-hit
re-exported; a live Electron shell run recorded the fixture from the control window's record
toggle, loaded the projected project through the embedded Studio window's Open in Studio, edited
it and saved it into the source run, and re-exported the projected run to a 1280x720 H.264 MP4 of
the saved edits (scripted local endpoint); other Studio paths have fake-desktop and
synthetic-frame evidence.
Real-model grounding is not qualified: both local models tested failed the production prompt and
five-task gate. Dual-display mixed-DPI capture and overlay monitor-follow are unqualified (one
display only), and WGC is deferred. See [Agent M1 progress](../engineering/agent-m1-progress.md).

## Possible future directions

These are ideas tracked in the issue tracker, not commitments. Nothing below is scheduled, and
items may change or disappear.

- Platform breadth beyond the agent program's tiers (native Linux capture details, arm64,
  32-bit).
- Richer discovery for forms, dialogs, tabs and page hierarchy; multi-page planning.
- Additional export targets (interactive HTML walkthrough) and audio (music, narration, captions).
- Editor depth: timeline keyframes, per-step motion editing, and a discovered site map in Studio.
- Real-model AI planning qualification (optional post-launch): constrain structured output, use a
  capable local model, and qualify successful planning, grounding and execution. The provider
  integration, validation, repair, fallback and privacy are already qualified; plan quality with
  the small CPU models tried so far is not.

The v0.1.0 MVP scope with the full post-release list is in the
[MVP specification](mvp-spec.md). Current work is discussed in the issue tracker.
