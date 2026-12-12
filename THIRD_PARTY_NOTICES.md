# Third-party notices

Journey reuses mature third-party technology. This file records what is shipped,
under which license family, and what must be audited before any redistribution.

## Distribution policy

- Journey's own code has no selected public license yet; the repository is private
  during development. See `docs/release/licensing-recommendation.md`.
- FFmpeg and Chromium are **external executables the user installs**. Journey does
  not bundle them. FFmpeg builds can be LGPL or GPL depending on configuration and
  codecs, and Playwright's Chromium has its own notices; both must be audited
  before any binary is redistributed.
- A machine-readable inventory is in the SBOM and the security review
  (`docs/engineering/v0.2.0-security-review.md`).

## License inventory (production tree, 2026-12-12)

| License family | Packages | Assessment                                    |
| -------------- | -------- | --------------------------------------------- |
| MIT            | 64       | Permissive; keep copyright notices            |
| Apache-2.0     | 2        | Permissive; keep NOTICE material (Playwright) |
| ISC            | 5        | Permissive                                    |
| BlueOak-1.0.0  | 6        | Permissive, OSI-approved                      |
| BSD-3-Clause   | 3        | Permissive                                    |

No GPL, AGPL, SSPL or commercial-only dependency is shipped. The only MPL-2.0
packages (`lightningcss`) are development-only build tooling and are not part of
the shipped runtime.

## Primary dependencies

| Dependency            | Role               | License family (see SBOM for the exact package) |
| --------------------- | ------------------ | ----------------------------------------------- |
| Playwright / Chromium | Browser automation | Apache-2.0 (Chromium external, own notices)     |
| Zod                   | Schema validation  | MIT                                             |
| Fastify               | Local Studio API   | MIT                                             |
| React / Vite          | Studio interface   | MIT                                             |
| Tailwind CSS          | Styling            | MIT                                             |
| Commander.js          | CLI                | MIT                                             |
| @napi-rs/canvas       | Frame composition  | MIT                                             |
| Pino                  | Logging            | MIT                                             |
| FFmpeg (external)     | Video encoding     | LGPL/GPL depending on the build                 |

## Before public distribution

1. Generate the notice file from the lockfile at the release revision.
2. Include the full license texts of every shipped dependency.
3. Audit FFmpeg and Playwright/Chromium redistribution.
