# Decision records

Why Journey is built the way it is. Each record states the context, the decision and its
consequences. An accepted record is not rewritten: a changed decision gets a new record that
supersedes the old one.

- Status values: `proposed`, `accepted`, `superseded`, `rejected`.
- New records: copy [template.md](template.md), number it with the next four-digit sequence, and
  link it in the index below.
- File names: `docs/decisions/NNNN-short-title.md`.

<!-- decisions-index:begin -->

| ADR                                             | Title                                         | Status   | Date       |
| ----------------------------------------------- | --------------------------------------------- | -------- | ---------- |
| [0001](0001-initial-stack.md)                   | Monorepo workspaces and the initial stack     | accepted | 2026-12-08 |
| [0002](0002-capture-method.md)                  | Capture method for the MVP                    | accepted | 2026-12-09 |
| [0003](0003-presentation-stage-and-manifest.md) | Presentation stage and run manifest semantics | accepted | 2026-12-11 |
| [0007](0007-desktop-agent-os-automation.md)     | Desktop agent OS automation                   | accepted | 2026-12-22 |
| [0008](0008-desktop-capture-method.md)          | Second capture method for desktop perception  | accepted | 2026-12-22 |

<!-- decisions-index:end -->
