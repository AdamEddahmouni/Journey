# Positioning

What Journey is, who it is for, and how it differs from the tools people compare
it with. Claims here must be supportable by the repository's evidence; the
[roadmap](roadmap.md) covers what does not exist yet.

## In one sentence

Journey is a local-first, open-source presentation engine that turns a real web
application into a cinematic, repeatable product demonstration from a versioned
project file.

## A longer description

Give it a URL and an optional objective. It discovers the running application,
plans an ordered set of meaningful interactions - deterministically, with an
optional experimental AI planner, or from your own step list - drives a real
Chromium browser behind a closed action protocol, and composes the result into
an MP4, WebM or GIF with camera framing, eased cursor motion and presentation
stages. Every run keeps its project, frames, timeline and manifest, so a demo
can be replayed, edited and re-exported without touching the browser again.

## Who it is for

**Primary**

- Developers and founders of web products who need demo videos for a README,
  docs, a launch post or a pitch - and who would rather version a project file
  than edit a recording by hand.
- Developer-relations, documentation and QA teams that want a demo to stay in
  sync with the product and be reproducible in review.

**Secondary**

- Open-source maintainers demonstrating their own project.
- Design and product teams that want a repeatable before/after recording.
- Anyone who wants a demo without uploading their application to a SaaS.

## Strongest use cases today

1. A README or docs demo that can be regenerated when the UI changes.
2. A reproducible walkthrough attached to a release or an issue.
3. A local, private demonstration of an application you cannot upload.
4. Re-exporting one recording at different presentation stage sizes. **16:9** at 1080p or 720p is
   the default qualified path. **1:1**, **4:5** and **9:16** presets exist, but only native **9:16**
   capture is experimentally qualified on named synthetic fixtures on the experimental integration candidate (see
   [Marketing claims](../engineering/marketing-claims.md) C10); portrait exports from landscape
   captures stay letterboxed and unreadable until recapture or reframing exists (C2, C3).

## The competitive landscape

| Category                    | Examples                                                          | Where Journey differs                                                                                                                    | Where they are stronger today                                                                                        |
| --------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Screen recorders            | Loom, OBS, Tella, Screen Studio                                   | Journey plans and executes the interactions from a project file instead of capturing a human session; it is scriptable and reproducible. | Instant capture and sharing (Loom), and far more polished automatic zoom and cursor post-production (Screen Studio). |
| Interactive demo platforms  | Storylane, Navattic, Arcade, Supademo, Guideflow, Walnut, Reprise | Journey produces a real video and keeps a reusable project; it is local and free, not a hosted GTM platform.                             | No-code editing, hosted links and embeds, analytics, CRM integration and team workflows.                             |
| AI demo generators          | Pose, Clueso, Guidde, Supademo AI                                 | The model never drives the browser: AI only proposes a plan that is validated first, and deterministic planning works with no model.     | Narration, captions, help-center output and a more consistent "good looking" result out of the box.                  |
| AI video generators         | Veo, Runway, Sora, Synthesia, HeyGen                              | Journey records the real application - every frame is actual browser rendering, not generated footage.                                   | Photoreal generated scenes, voice and avatars, production-grade editing.                                             |
| Scripted browser automation | Playwright, Puppeteer, Cypress                                    | Journey adds presentation: planning, motion, camera, stages and encoding on top of a closed action protocol.                             | General-purpose scripting and assertions for testing; Journey is deliberately not a test framework.                  |

## Differentiators

- **Reproducible by design.** The project file is the source of truth; replay and
  re-export work from stored frames and timeline.
- **Real, not reconstructed.** Frames come from the actual browser rendering of
  the actual application.
- **Local-first and free.** No account, no subscription, no cloud rendering, no
  upload to Journey's authors. Apache-2.0.
- **Developer-native.** CLI, Studio, MCP adapter and a typed engine API; project
  JSON instead of a proprietary editor.
- **Directed.** Deterministic goal-focused planning, with optional bounded and
  validated AI assistance.
- **Safe by default.** Approved origins for top-level navigation, blocked
  consequential actions, bounded discovery.

## Experimental desktop agent

A separate, experimental desktop path lives on `main` as Unreleased work after the v0.3.0 cut.
`journey agent` drives a Windows desktop through a closed, typed action set under a policy engine,
and opt-in recordings can be projected into schemaVersion 2 desktop projects for Studio editing and
export. Scripted input is qualified on one Windows 11 desktop; real-model grounding and
model-driven tasks are not qualified. Playback and export never re-execute desktop actions. It is
not part of the v0.3.0 qualified milestone, and the [roadmap](roadmap.md) describes its limits.

## What people will expect that does not exist

- Audio narration, music, automatic captions and audio mixing. Manual caption overlays exist as
  structured presentation elements.
- Sharing links, embeds, analytics and a hosted library.
- A Studio timeline for multi-clip trimming. A keyframe timeline and motion editor exist; `journey
compose` is an experimental CLI format for multi-clip composition, with no Studio surface.
- Browser-extension capture and in-app planning.
- Broader platform support (macOS, native Linux, Firefox/WebKit) and a qualified model-driven
  desktop agent on every platform.
- Reliable general AI planning. Browser planning integration is qualified and Qwen2.5 7B qualified
  on one fixture app; desktop model grounding is unqualified.

These are tracked in the [roadmap](roadmap.md), not promised here.

## Core and Pro

- **Journey Core** (this repository): the engine, protocol, CLI, Studio, MCP
  adapter, local exports and documentation. It is complete and usable offline.
- **Journey Pro** is a possible future commercial layer (hosted library, team
  workspaces, cloud rendering - see the v0.8-v0.9 issues) and does not exist in
  this repository. Core must stay fully usable without it.

## Claims discipline

Can say: real Chromium interactions; local-first with no telemetry; Apache-2.0; MP4, WebM and
GIF export (GIF is bounded to 1280x720, 20 fps and 30 seconds); configurable presentation stages
with **16:9** at 1080p or 720p as the default qualified path (**1:1**, **4:5** and **9:16**
presets exist; native **9:16** capture is experimentally qualified only on named synthetic fixtures
on the experimental integration candidate; portrait-social variant output from landscape sources is not a usable
social clip—see [Marketing claims](../engineering/marketing-claims.md) C2, C3, C10); Windows 11
and WSL2 Linux qualified on released milestones; on `main`, Grafana OSS, TodoMVC, MkDocs Material,
PocketBase, Vikunja and Django Oscar exercised with recorded limitations; on the experimental
integration branch, Grafana OSS 11.5.2 pass-2 evidence is discovery plus **manually authored**
objectives only—the **automatic** plan reports `outcome.status: blocked` and does not achieve the
last-24-hours objective (C5, C9); deterministic planning with no model.

Cannot say yet: that the demos look good (human visual acceptance is pending), that it works with
any application, that **automatic** planning reliably achieves objectives on real apps (Grafana
automatic is blocked with honest reporting, not success), that **Blood Browser** or **Bloodshot**
shipped or improved Journey output (C11; Chromium remains the default), that remote workstations boot unattended without qualification, that AI planning reliably produces good plans, that
the desktop agent is model-qualified, or any performance or quality claim beyond the recorded
evidence.
