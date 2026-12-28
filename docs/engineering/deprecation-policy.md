# Deprecation policy

How Journey marks, documents and removes capabilities while the product is pre-1.0. Versioning and
release mechanics live in [release-and-maintenance.md](release-and-maintenance.md); user-facing
compatibility and migration notes live in [compatibility.md](../product/compatibility.md).

## What deprecation means

A **deprecated** capability still works in the release where it is marked deprecated, but maintainers
intend to remove or replace it in a future version. Deprecated items must be documented before removal
so users and contributors can plan upgrades.

## Surfaces and version lines

| Surface             | Versioning                             | Breaking change handling                                                                |
| ------------------- | -------------------------------------- | --------------------------------------------------------------------------------------- |
| Product (CLI, apps) | SemVer `0.MINOR.PATCH` (pre-1.0)       | Document in `CHANGELOG.md`; migration note when users must act                          |
| Project file format | `schemaVersion` in `packages/protocol` | New schema version; backward read where feasible; migration in compatibility docs       |
| Browser action set  | Closed protocol in `packages/protocol` | New fields additive within a schema; breaking browser changes need a new schema version |
| Engine package API  | `@journey/core` exports (pre-1.0)      | May change on minor releases; document in changelog when intentional                    |
| Studio HTTP API     | Internal to bundled UI                 | Not a compatibility promise                                                             |

While `0.y.z` applies, a **minor** release may include breaking changes according to
[Semantic Versioning](https://semver.org/#spec-item-4). Journey still documents them clearly and
prefers additive, backward-compatible evolution for the project format and CLI where possible.

## How to deprecate

1. **Announce** — add an entry under `Deprecated` in [CHANGELOG.md](../../CHANGELOG.md) at the same
   time the deprecation lands on `main`, stating what is deprecated, the preferred replacement (if any),
   and the earliest version where removal is planned when that is known.
2. **Document** — update usage or compatibility docs when users must change behavior, commands or
   project files. Significant direction changes also get an ADR in `docs/decisions/`.
3. **Signal in code** — when practical, emit a clear runtime or CLI warning for deprecated options or
   fields; keep warnings accurate and test-covered.
4. **Wait** — allow at least one minor release with the deprecation documented before removal unless the
   change is security-related; security fixes follow [SECURITY.md](../../SECURITY.md) and may shorten
   the window.
5. **Remove** — delete the deprecated capability in a later release; move the changelog note from
   `Deprecated` to `Removed` and update migration guidance.

## What not to do

- Remove a CLI command, protocol action or schema field without a prior `Deprecated` changelog entry
  except for urgent security containment (document the exception in the changelog and release notes).
- Silently drop optional project fields on read; older readers strip unknown fields by design, but
  maintainers document new fields and avoid re-save data loss surprises in compatibility docs.
- Treat internal Studio or experimental flags as stable public API without an explicit stability note.

## Questions

Open an issue or discussion, or see [SUPPORT.md](../../SUPPORT.md).
