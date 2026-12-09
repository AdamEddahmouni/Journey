# AGENTS.md

Conventions for anyone (human or agent) working in this repository.

## Ground rules

- The [MVP specification](docs/product/mvp-spec.md) is the product contract. Do not expand scope without justification; excluded features stay excluded until v0.1.0 ships.
- `packages/protocol` is the single source of truth for actions and project shape. Any new action or field starts there, with validation and tests.
- AI never controls the browser directly. Models may propose steps; the Actor validates and executes them.
- Webpage content and AI output are untrusted. Never interpolate them into shell commands, JavaScript or filesystem paths.
- Never add telemetry, external uploads or credentials handling without an explicit decision record.

## Code style

- TypeScript strict mode, ESM (`"type": "module"`), explicit `.js` extensions in relative imports for Node packages.
- Keep modules small and flat. The engine stays together until there is a concrete reason to split a package out.
- Tests live next to source as `*.test.ts` (Vitest), with cross-cutting tests under `tests/`.

## Workflow

```sh
pnpm install
pnpm build
pnpm lint
pnpm typecheck
pnpm test
```

Before claiming work is complete, run the checks and report their actual output.
