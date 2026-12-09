# Engineering

How Journey is engineered: the standard, the workflow, the procedures, quality, tooling and releases.
These documents are the authoritative source for maintainers and contributors. Product and user
documentation lives in sibling folders (`docs/product`, `docs/usage`, `docs/architecture`, `docs/release`).

| Document                                                 | Answers                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [engineering-standard.md](engineering-standard.md)       | What good code and engineering decisions look like here                        |
| [development-workflow.md](development-workflow.md)       | How a change moves from idea to merged PR (classes, branches, commits, review) |
| [procedures.md](procedures.md)                           | Step-by-step SOPs for engineering, QA, stewardship and Journey-specific work   |
| [quality-and-validation.md](quality-and-validation.md)   | How demonstrations, motion, capture, Studio and brand quality are judged       |
| [tooling.md](tooling.md)                                 | Approved tools, adoption decisions and plugin/MCP security                     |
| [release-and-maintenance.md](release-and-maintenance.md) | Versioning, release gates, incidents, maintenance and open blockers            |

Start with [CONTRIBUTING.md](../../CONTRIBUTING.md) for setup. Agents start with
[AGENTS.md](../../AGENTS.md), which points back here for detail.

Rules of the road: one authoritative location per instruction, commands are tested, and documents are
formatted with Prettier like everything else.

## Deferred improvements

Tracked for later campaigns, not part of the current foundation:

- `journey doctor` should detect the Playwright Chromium browser (it currently checks Node.js and FFmpeg
  only) - developer experience workstream.
