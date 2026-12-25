# Launch materials (drafts)

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Status: **drafts, nothing published.** Every item is gated by F-06 in the
[approval register](v0.2.0-approval-register.md). Claims follow
[positioning](../product/positioning.md): no quality claims before human visual
acceptance, no universal-compatibility claims, and AI planning is labelled
experimental until it is qualified.

## GitHub release announcement (v0.2.0)

> **Journey v0.2.0 - Intelligent Demonstrations**
>
> Journey turns real websites and web applications into cinematic, repeatable
> product demonstrations. This release adds stateful discovery, goal-focused
> deterministic planning, conservative replay recovery, authorized sessions,
> scene grouping, WebM and GIF export, presentation stage presets, live local
> presentation, an optional MCP adapter and a substantially deeper Studio.
>
> Local-first: no account, no subscription and no cloud rendering. Apache-2.0.
>
> Install from source (Node 22.13+, pnpm 11+, Chromium via Playwright, FFmpeg):
>
> ```sh
> pnpm install --frozen-lockfile
> pnpm build
> pnpm --filter @journey/core exec playwright install chromium
> pnpm journey doctor
> ```
>
> Qualified on Windows 11 x64 and Linux x64 under WSL2 Ubuntu. The v0.2.0
> demonstrations, docs and known limits are in the release notes.

## Hacker News submission

Title: `Journey - local-first product demo videos from a real web app (OSS)`

First comment:

> I built Journey because demo videos go stale the moment the UI changes, and
> the usual fix is re-recording by hand. Journey takes a URL (and an optional
> objective), discovers the running app, plans an ordered set of interactions,
> drives a real Chromium browser, and composes the frames into video with
> camera moves and eased cursor motion. The plan is a versioned JSON project, so
> you can review it, edit it and re-export without recording again.
>
> It is local-first and Apache-2.0: no account, no upload, no cloud rendering.
> Deterministic planning needs no model; AI-assisted planning is optional and
> experimental (the provider integration, validation, repair and fallback are
> qualified; real-model plan quality is not yet). Grafana OSS and TodoMVC have
> been used as independent applications.
>
> Happy to hear where it breaks on your app.

## X / short introduction

> Demo videos that don't go stale.
>
> Journey is an open-source, local-first presentation engine: give it a URL,
> review the planned steps as JSON, record in a real browser, export
> MP4/WebM/GIF. No account. Apache-2.0.
>
> Experimental AI planning is optional. Deterministic planning needs no model.

## LinkedIn

> I'm publishing Journey, an open-source tool I built for a recurring problem:
> product demo videos rot faster than the products they show.
>
> Journey treats a demonstration as a versioned project, not a screen recording.
> It discovers a running web app, plans meaningful interactions, executes them
> in a real browser behind a closed action protocol, and composes the result
> into video with camera framing and cursor motion. The same project replays,
> re-exports and survives review like code.
>
> It runs entirely on your machine - no account, no upload, no cloud rendering -
> and is Apache-2.0. Deterministic planning works without any model; AI-assisted
> planning is optional and still experimental.
>
> Qualified today on Windows 11 and WSL2 Linux. If you maintain a web product
> and your README demo is out of date, I'd like your feedback.

## Reddit (r/webdev, r/opensource, r/SideProject - check each community's self-promotion rules)

Title: `Journey: open-source, local-first product demo videos from a web app`

> I got tired of re-recording demos by hand, so I built Journey. You give it a
> URL and optionally a goal; it discovers the app, plans a sequence of
> interactions, records them in real Chromium, and exports a video plus the
> reusable project file.
>
> Local-first and free (Apache-2.0), Windows/WSL2 qualified, CLI + Studio + a
> narrow MCP adapter. AI planning is optional and experimental. I'd especially
> like feedback from people with apps that are not simple static pages.

## Dev.to article outline

1. The problem: a demo video is a snapshot that decays.
2. Treating a demo as a project: the step model and the closed action protocol.
3. Planning: deterministic goal-focused planning, and where AI is bounded.
4. Performing: real Chromium, safety policy, approved origins.
5. Composing: frames, timeline, camera, stages, encoders.
6. Replaying and re-exporting: why stored frames plus a timeline matter.
7. What is not there yet, and how to try it.

## Founder introduction

> I'm Adam Eddahmouni. I build software and wanted product demos to be as
> reviewable and repeatable as the code they show. Journey is my answer: an
> open-source presentation engine that runs locally, keeps the demonstration as
> a project file, and never asks you to upload the application you are
> demonstrating.

## Known-limitations statement

> Journey is pre-1.0. Visual quality of the recordings has not yet been accepted
> by a human reviewer. Third-party application compatibility is demonstrated
> case by case (Grafana OSS, TodoMVC), not universally. AI-assisted planning is
> experimental: the integration, validation, one repair attempt and fallback are
> qualified, but successful planning with a real model is not. macOS, ARM64 and
> native Linux are not qualified. Consequential-action blocking is a heuristic,
> and recordings of signed-in applications can contain personal data - review
> them before sharing.

## FAQ / anticipated questions

**Is it free?** Yes - Apache-2.0, no account. There is no paid tier today.
**Does it upload my app?** No, not by default. Optional AI planning sends the
objective and the discovered application map to the provider you configure.
**Does it need an AI model?** No. Deterministic planning needs no model.
**Can I use it on any website?** It works best on reachable web apps; it has been
qualified on Grafana OSS and TodoMVC beyond its own fixtures. Canvas apps,
shadow DOM and multi-tab flows are not broadly qualified.
**Does it work on macOS?** Not qualified.
**Can I edit the plan?** Yes - the project is JSON, editable in Studio or by hand.
**Where does the video go?** `artifacts/runs/<timestamp>-<name>/demo.mp4`.
**How is this different from Screen Studio or Loom?** Those record a human
session; Journey executes a planned, reproducible project.
**How is this different from Storylane or Arcade?** Those are hosted
interactive-demo platforms; Journey produces a real video and a project file,
locally and free.
**Does the AI click things by itself?** No. It can only propose steps, which are
validated before a real browser executes them.

## Announcement schedule (proposal)

1. GitHub release: only after F-06, with the release notes.
2. Hacker News on a Tuesday-Thursday morning (US Eastern), then X and LinkedIn.
3. Dev.to article 2-3 days later, linking the release.
4. Reddit afterwards, one community at a time, adapted each time.
5. Follow-up post with the FAQ once the first questions are known.

## Still missing (needs assets or decisions)

- Launch video and short clips: depend on the pending visual acceptance (F-03).
- Screenshots and social graphics: the existing artwork is in `.github/assets/`
  and `brand/`; a launch-specific set is not prepared.
- Community list and dates: the schedule above is a proposal, not committed.

## Post-publication smoke test

Run in this order after the repository becomes public and the release is live:

- [ ] The release page loads and every attached asset downloads; checksums match the release record.
- [ ] On a clean machine: install from source as the release notes say, `journey doctor`, record the fixture demo, export MP4.
- [ ] The CLI archive extracts, `--version` and `doctor` pass, and a project validates.
- [ ] The website loads over HTTPS, the demo video plays, and the docs and release links resolve.
- [ ] Private vulnerability reporting is enabled and the SECURITY.md entry point resolves.
- [ ] Repository metadata (description, topics, homepage, social preview) matches the presentation manifest.
- [ ] `git ls-remote --tags` shows exactly the intended tags and nothing else.

## Issue triage at launch

Bug and compatibility reports first; security reports go to the private advisory,
never an issue; usage questions go to Discussions. The v0.2.0 milestone is
closed at release, and a v0.2.1 milestone is opened for confirmed defects.

## First patch release (v0.2.1) procedure

1. Branch from `release/v0.2.0` (or `main` after promotion) at `8197f85`.
2. Review and cherry-pick only the items the integration review recommends - never
   the whole development branch.
3. `pnpm release:set 0.2.1`, update the changelog and release notes, close the
   v0.2.1 milestone.
4. `pnpm verify`, and `pnpm record:e2e` if capture, motion, compositor or encoding changed.
5. Regenerate packaging at the new SHA and verify `SHA256SUMS`.
6. Tag and publish only with founder approval, then deploy the site if it changed.
