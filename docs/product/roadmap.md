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

## v0.2.1 - patch release

Confirmed defects and accepted review follow-ups only; no new features ride along:

- Capture visual artifacts accepted in the media review (initial blank frame, pre-wait click
  coordinates, cursor opacity between moves).
- Studio planning cancellation and aborting running jobs on shutdown.
- The shared identity/naming helper cleanup recorded as the first post-release refactor.
- Defects confirmed by users after the public source transition.

The patch procedure is in the launch package; a v0.2.1 milestone tracks the confirmed items.

## v0.3.0 - instrumented demonstrations

Prepared as a release candidate on its own branch; not published. See the
[v0.3.0 release notes](../release/v0.3.0.md).

- Multi-page narrative planning with value scoring, clause order, prerequisites, duration
  targeting and explanations.
- Application map, exclusions, discovery budgets and grounded step insertion in Studio.
- Timeline with draggable/snapped/keyboard-operated keyframes and a motion inspector.
- Structured presentation elements, brand configuration and templates.
- Export quality profiles, two-pass GIF palette, export cache and qualified hardware encoding.
- Browser-level Studio interaction and accessibility qualification.
- Independent application evidence for documentation, admin, project-management and
  e-commerce shapes, with the failures recorded.

## v0.3.1 and later - hardening and depth

Dependency-ordered, tracked in the issue tracker (no duplicate backlog here):

1. Fix the application-compatibility findings from v0.3.0: `sr-only` checkbox activation,
   state-dependent plan targets, and overridden heading names.
2. Cross-run export caching and incremental compositing.
3. Keyboard action integration after ADR 0005 acceptance.
4. Multi-clip composition after ADR 0006 acceptance (#9).
5. Replay visual-fidelity measurement (#48) and frame-cadence budgets (#30).
6. More application categories as disposable environments allow (#49), and the remaining
   safety probes (#50).
7. Advanced timeline controls (#6, #7) and reusable presentation components.
8. Longer-duration optimization and further cinematic quality (#7).

## v0.4.0 - repository-aware and agent-native

Directions already tracked as issues, reconciled with the v0.4 milestone rather than
re-filed:

- Repository awareness for routes and features (#20).
- Changelog-aware demonstration planning and automatic release demonstrations (#21).
- Agent-native workflows: SDK (#11), CI mode (#12), MCP expansion (#10), GitHub Action (#13).
- Semantic application-change detection and living, incrementally regenerated demonstrations.
- Enhanced MCP and SDK integration for reproducible automation workflows.

## Possible future directions

These are ideas tracked in the issue tracker, not commitments. Nothing below is scheduled, and
items may change or disappear.

- Broader platform qualification (macOS, native Linux capture).
- Richer discovery for forms, dialogs, tabs and page hierarchy; multi-page planning.
- Additional export targets (interactive HTML walkthrough) and audio (music, narration, captions).
- Editor depth: timeline keyframes, per-step motion editing, and a discovered site map in Studio.
- Integration surfaces: a CI mode, a GitHub Action, and a public SDK.
- Real-model AI planning qualification (optional post-launch): constrain structured output, use a
  capable local model, and qualify successful planning, grounding and execution. The provider
  integration, validation, repair, fallback and privacy are already qualified; plan quality with
  the small CPU models tried so far is not.

The v0.1.0 MVP scope with the full post-release list is in the
[MVP specification](mvp-spec.md). Current work is discussed in the issue tracker.
