# Engineering

How Journey is engineered: the standard, the workflow, the procedures, quality, tooling and releases.
These documents are the authoritative source for maintainers and contributors. Product and user
documentation lives in sibling folders (`docs/product`, `docs/usage`, `docs/architecture`, `docs/release`).

| Document                                                       | Answers                                                                          |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [engineering-standard.md](engineering-standard.md)             | What good code and engineering decisions look like here                          |
| [development-workflow.md](development-workflow.md)             | How a change moves from idea to merged PR (classes, branches, commits, review)   |
| [procedures.md](procedures.md)                                 | Step-by-step SOPs for engineering, QA, stewardship and Journey-specific work     |
| [quality-and-validation.md](quality-and-validation.md)         | How demonstrations, motion, capture, Studio and brand quality are judged         |
| [capture-benchmark.md](capture-benchmark.md)                   | Capture cadence benchmark: workload, metrics, budgets and CI enforcement         |
| [resource-profiles.md](resource-profiles.md)                   | Which checks to run when, and how to keep development light on a laptop          |
| [v0.3.0-model-free-research.md](v0.3.0-model-free-research.md) | What was investigated without AI, what is proven, and what is not                |
| [v0.3.0-checkpoint-2.md](v0.3.0-checkpoint-2.md)               | The second v0.3.0 checkpoint: functionality, measurements and limits             |
| [v0.3.0-checkpoint-3.md](v0.3.0-checkpoint-3.md)               | The third v0.3.0 checkpoint: creative production and real-world qualification    |
| [v0.3.0-checkpoint-4.md](v0.3.0-checkpoint-4.md)               | The fourth v0.3.0 checkpoint: product completion and release convergence         |
| [tooling.md](tooling.md)                                       | Approved tools, adoption decisions and plugin/MCP security                       |
| [release-and-maintenance.md](release-and-maintenance.md)       | Versioning, release gates, incidents, maintenance and open blockers              |
| [status.md](status.md)                                         | Generated snapshot: version, license, latest changelog entry and document counts |
| [templates/](templates/README.md)                              | Reusable formats for requirements registers, postmortems and decision records    |

### v0.2.0 campaign evidence

| Document                                                             | Answers                                                                    |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [v0.2.0-requirements-register.md](v0.2.0-requirements-register.md)   | Requirement by requirement: what exists, how it is qualified, what remains |
| [v0.2.0-progress.md](v0.2.0-progress.md)                             | The campaign's current checkpoint state                                    |
| [v0.2.0-security-review.md](v0.2.0-security-review.md)               | Attack surfaces, findings, tool outputs and supply-chain assessment        |
| [v0.2.0-performance.md](v0.2.0-performance.md)                       | Reproducible timings, process-tree memory and reliability evidence         |
| [v0.2.0-platform-qualification.md](v0.2.0-platform-qualification.md) | What was actually exercised on Windows, Linux and macOS                    |
| [v0.2.0-final-review.md](v0.2.0-final-review.md)                     | Independent multi-perspective review and how findings were resolved        |
| [showcases.md](showcases.md)                                         | The flagship real-application demonstrations and how to play them          |

Start with [CONTRIBUTING.md](../../CONTRIBUTING.md) for setup. Agents start with
[AGENTS.md](../../AGENTS.md), which points back here for detail.

Rules of the road: one authoritative location per instruction, commands are tested, and documents are
formatted with Prettier like everything else.

## Deferred improvements

`journey doctor` now checks Node.js, FFmpeg, `ffprobe`, Chromium and the optional AI endpoint, and it can validate a project file. Remaining platform qualification and release blockers are tracked in [release-and-maintenance.md](release-and-maintenance.md).
