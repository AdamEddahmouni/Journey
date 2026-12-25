# 0001 - Monorepo workspaces and the initial stack

- Status: accepted
- Date: 2026-12-08
- Supersedes: none
- Superseded by: none

## Context

Journey needs one engine shared by a CLI and a local graphical interface, a versioned project format, and a development environment that stays cheap and simple. The MVP specification already fixes the stack.

## Decision

- Use **pnpm workspaces** with `apps/cli`, `apps/studio`, `packages/core` and `packages/protocol`.
- Use **TypeScript** (strict, ESM) on **Node.js LTS**.
- Use **Playwright + Chromium** for browser automation and capture, **Zod** for the protocol, **Fastify** for the loopback Studio API, **React + Vite + Tailwind + shadcn/ui** for Studio Lite, **Commander.js** for the CLI, **Pino** for logging, and **FFmpeg** for encoding.
- Keep the engine together in one package until a concrete reason to split it appears.
- Pin exact dependency versions in the lockfile; no database, Docker, cloud workers or auth service in the MVP.

## Consequences

- One install and one build graph; simple local development.
- The protocol package is the compatibility boundary for future SDK/MCP integrations.
- Playwright and FFmpeg bring licensing considerations documented in `THIRD_PARTY_NOTICES.md`.
- Capture feasibility (J002) must be proven before motion, Studio or AI work expands.
