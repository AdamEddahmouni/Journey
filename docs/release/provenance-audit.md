# Provenance and ownership audit

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

A record of where Journey's content comes from, for the open-source readiness gate
(J026/R20). Evidence-based: each row states what was inspected and what it supports.

| Area                        | Finding                                                             | Evidence                                                     |
| --------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------ |
| Repository source           | Original code written for Journey                                   | Single-author history, 65 commits, no vendored source trees  |
| Historical contributions    | One author: AdamEddahmouni                                          | `git log --format='%an <%ae>'` returns exactly one identity  |
| Third-party implementations | None vendored; libraries are consumed as dependencies               | Source tree contains no copied vendor directories            |
| Dependencies                | Permissive family (MIT/ISC/BSD/Apache-2.0); see the security review | Lockfile inventory in `v0.2.0-security-review.md`            |
| Fonts                       | None bundled; system UI stack only                                  | `brand/brand.md`, site CSS, Studio CSS                       |
| Artwork                     | Original SVG/HTML built in this repository                          | `brand/`, `docs/engineering/v0.2.0-requirements-register.md` |
| Icons                       | Original geometry or text glyphs; no icon pack                      | `brand/`, `apps/studio/src/components`                       |
| Audio                       | None produced or shipped                                            | Compositor encodes video only                                |
| Examples                    | Original projects and fixture recordings                            | `examples/`                                                  |
| Showcase application assets | Journey's own Studio and website                                    | `docs/engineering/showcases.md`                              |
| Generated content           | No generated media is committed; `artifacts/` is ignored            | `.gitignore`                                                 |
| Confidential information    | No credentials, sessions or personal data tracked                   | Security review secret scan                                  |

## Conclusion

Journey's tracked content is original or permissively licensed as a dependency. The
only open question is the license choice itself, which is a founder decision
(see `docs/release/licensing-recommendation.md`).

## Repeat this audit

```sh
git log --format='%an <%ae>' | sort -u
git ls-files | wc -l
# dependency licenses: see the security review's inventory
```
