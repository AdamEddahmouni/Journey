# Decision records

Why Journey is built the way it is. Each record states the context, the decision and its
consequences. An accepted record is not rewritten: a changed decision gets a new record that
supersedes the old one.

- Status values: `proposed`, `accepted`, `superseded`, `rejected`.
- New records: copy [template.md](template.md), number it with the next four-digit sequence, and
  link it in the index below.
- File names: `docs/decisions/NNNN-short-title.md`.

<!-- decisions-index:begin -->

| ADR                                             | Title                                                      | Status                                                                                                | Date       |
| ----------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------- |
| [0001](0001-initial-stack.md)                   | Monorepo workspaces and the initial stack                  | accepted                                                                                              | 2026-12-08 |
| [0002](0002-capture-method.md)                  | Capture method for the MVP                                 | accepted                                                                                              | 2026-12-09 |
| [0003](0003-presentation-stage-and-manifest.md) | Presentation stage and run manifest semantics              | accepted                                                                                              | 2026-12-11 |
| [0004](0004-motion-keyframes.md)                | Motion keyframes as an additive, bounded protocol field    | accepted in principle (2026-12-17); the vertical slice is implemented and awaiting independent review | 2026-12-17 |
| [0005](0005-keyboard-actions.md)                | Semantic keyboard actions for common application workflows | proposed (research only; no protocol change is made until it is accepted)                             | 2026-12-17 |
| [0006](0006-multi-clip-composition.md)          | Multi-clip presentation composition                        | proposed (design recorded; a prototype stays isolated until accepted)                                 | 2026-12-17 |
| [0007](0007-desktop-agent-os-automation.md)     | Desktop agent OS automation                                | accepted                                                                                              | 2026-12-22 |
| [0008](0008-desktop-capture-method.md)          | Second capture method for desktop perception               | accepted                                                                                              | 2026-12-22 |
| [0009](0009-desktop-project-schema.md)          | Desktop project schema version 2                           | accepted                                                                                              | 2026-12-24 |

<!-- decisions-index:end -->
