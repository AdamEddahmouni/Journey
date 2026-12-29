# Third-party notices

Journey reuses mature third-party technology. This file records what is shipped,
under which license family, and what must be audited before any redistribution.

## Distribution policy

- Journey's own code is licensed under Apache-2.0 (see `LICENSE` and `NOTICE`).
  The repository is public. The qualified npm package `journey-demo@0.3.0` is
  published on the public registry (see [`docs/releases.json`](docs/releases.json));
  GitHub Releases and redistributable binaries remain gated by maintainer publication policy.
- FFmpeg and Chromium are **external executables the user installs**. Journey does
  not bundle them. FFmpeg builds can be LGPL or GPL depending on configuration and
  codecs, and Playwright's Chromium has its own notices; both must be audited
  before any binary is redistributed.
- `scripts/package-local.mjs` builds local packaging candidates. It writes a
  CycloneDX SBOM for the CLI deployment graph to `artifacts/packaging/sbom.cdx.json`
  and copies it to `artifacts/sbom.cdx.json`, plus `SHA256SUMS`, `inventory.json`,
  and `provenance.json` (git commit and build environment). Both paths are
  gitignored and are not committed; regenerate packaging from the release revision
  and run `pnpm package:verify` before attaching artifacts to a release record.

## License inventory (production tree, 2026-12-25)

`pnpm licenses list --prod --json` reports 80 packages in the workspace
production dependency graph:

| License family | Packages | Assessment                                    |
| -------------- | -------- | --------------------------------------------- |
| MIT            | 64       | Permissive; keep copyright notices            |
| Apache-2.0     | 2        | Permissive; keep NOTICE material (Playwright) |
| ISC            | 5        | Permissive                                    |
| BlueOak-1.0.0  | 6        | Permissive, OSI-approved                      |
| BSD-3-Clause   | 3        | Permissive                                    |

No GPL, AGPL, SSPL or commercial-only dependency is in that production graph.
Development-only tooling includes MPL-2.0 packages (`lightningcss` and its Windows
binary) and Electron; these are not part of the CLI production deployment graph.

## Primary dependencies

| Dependency            | Role                                                                                             | License family (verify the exact package at release)                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Playwright / Chromium | Browser automation                                                                               | Apache-2.0 (Chromium external, own notices)                                                                         |
| Zod                   | Schema validation                                                                                | MIT                                                                                                                 |
| Fastify               | Local Studio API                                                                                 | MIT                                                                                                                 |
| React / Vite          | Studio interface and build                                                                       | MIT                                                                                                                 |
| Tailwind CSS          | Studio styling (development tooling)                                                             | MIT                                                                                                                 |
| Commander.js          | CLI                                                                                              | MIT                                                                                                                 |
| @napi-rs/canvas       | Frame composition                                                                                | MIT                                                                                                                 |
| Liberation Sans fonts | Bundled text face for deterministic captions, titles and chapters (`packages/core/assets/fonts`) | SIL OFL 1.1; full license and copyright text in `packages/core/assets/fonts/LICENSE.txt` and `LICENSES/OFL-1.1.txt` |
| Pino                  | Logging (Fastify dependency)                                                                     | MIT                                                                                                                 |
| Electron 45.8.2       | Experimental desktop shell runtime (`apps/desktop` devDependency; not in the CLI SBOM)           | MIT                                                                                                                 |
| FFmpeg (external)     | Video encoding                                                                                   | LGPL/GPL depending on the build                                                                                     |

## Before publishing binary or package releases

1. Generate the SBOM and notices from the lockfile at the release revision.
2. Include the full license texts of every shipped dependency.
3. Audit FFmpeg and Playwright/Chromium redistribution.
4. If the desktop shell is shipped, extend the package and SBOM to include the
   Electron runtime and its notices; the current CLI SBOM does not cover it.
