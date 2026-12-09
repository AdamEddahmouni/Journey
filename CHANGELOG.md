# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project intends to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-09

First qualified MVP release. See [docs/release/v0.1.0.md](docs/release/v0.1.0.md) for installation, platform support, known limitations and troubleshooting.

### Added

- pnpm workspace scaffold: `apps/cli`, `apps/studio`, `packages/core`, `packages/protocol`.
- Versioned Journey project schema with Zod, including the closed action protocol.
- Explorer: bounded, read-only, same-origin application discovery.
- Director: deterministic planner plus optional OpenAI-compatible AI planning with schema validation, prompt-injection delimiting and deterministic fallback.
- Actor: all nine protocol actions, semantic element resolution, smooth scrolling, interaction timeline, pacing, cancellation and the 180 s recording bound.
- Motion: camera planning, cursor easing, click ripples and pace profiles.
- Capture: Playwright screencast frames, canvas compositor (zoom, cursor, highlight, dark/light stage), FFmpeg H.264 export at 1080p30.
- Replay/orchestration: full runs, previews, re-exports and run manifests.
- CLI: `init`, `discover`, `plan`, `validate`, `preview`, `record`, `export`, `generate`, `studio`, `doctor`.
- Studio Lite: React workflow (plan, edit steps, preview, record, cancel, playback, export, saved projects) with a loopback Fastify API, SSE progress, session-token and Host/Origin checks, and ranged video streaming.
- Fixture site and integration test (real browser discovery + planning), safety and planner unit tests, Studio API tests.
- Repository docs, example project, decision records and GitHub Actions CI.

### Changed

- TypeScript pinned to 6.x because typescript-eslint does not support TypeScript 7 yet.
- Capture viewport raised to 1920x1080 for maximum screencast resolution.

### Fixed

- Scroll steps now target a deterministic position instead of relying on `scrollIntoView`, which suppressed smooth-scroll capture.
- URL validation accepts localhost/private hosts while rejecting non-http(s) schemes.
