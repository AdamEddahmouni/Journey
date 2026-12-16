# Roadmap

Journey is pre-1.0. This page states direction without dates or promises: what is qualified today,
what is known to be limited, and which directions are actively tracked in the issue tracker.

## Implemented and platform-qualified (v0.2.0 candidate, not yet released)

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
- Compatibility with third-party applications is established case by case - the Grafana OSS
  showcase is one independent example, not a general claim.
- Replay is not pixel-identical to the original recording.
- Discovery is deliberately bounded (10 pages, depth 2, 60 seconds by default).
- Consequential action blocking is a heuristic, not a sandbox guarantee.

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
