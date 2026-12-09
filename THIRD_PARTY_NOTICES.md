# Third-party notices

Journey reuses mature third-party technology. This file records licensing considerations that matter before any distribution. It will be completed from the lockfile before a release.

## Distribution policy

- Journey's original code currently has no public license; the repository is private during initial development.
- Every dependency's license must be audited before Journey is distributed outside authorized private testing.
- FFmpeg is consumed as an explicitly installed external executable for now. FFmpeg builds can be LGPL or GPL depending on configuration and codecs; redistribution must be audited before binaries are bundled.
- Playwright auditors should verify its notice requirements alongside the bundled browser distribution.

## Primary dependencies

| Dependency          | Role                  |
| ------------------- | --------------------- |
| Playwright/Chromium | Browser automation    |
| Zod                 | Schema validation     |
| Fastify             | Local Studio API      |
| React / Vite        | Studio Lite interface |
| Tailwind CSS        | Styling               |
| Commander.js        | CLI                   |
| Pino                | Logging               |
| FFmpeg (external)   | Video encoding        |

A generated, version-pinned notice file is required before v0.1.0.
