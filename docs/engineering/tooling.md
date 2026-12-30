# Tooling

Journey's approved engineering toolchain. The rule is the same as for code: every tool must solve a real
problem, come from a trusted source, and cost less than it gives. This is a registry, not an installation
checklist.

Classifications: **Required** (the project cannot be developed, built or shipped without it),
**Recommended** (default for maintainers or for certain work), **Optional** (personal preference),
**Deferred** (revisit later), **Rejected** (decided against, with a reason), **Covered** (an existing
tool already does this).

## 1. Baseline toolchain

| Tool                  | Version seen at baseline                                        | Classification              | Purpose                                                     |
| --------------------- | --------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------- |
| Git                   | 2.55                                                            | Required                    | Version control                                             |
| Node.js               | 22.13+ LTS (26 recommended; engines `^22.13 \|\| ^24 \|\| ^26`) | Required                    | Runtime for every package and script                        |
| pnpm                  | 11.9 (`packageManager`)                                         | Required                    | Workspace install, scripts, lockfile                        |
| TypeScript            | 6.x                                                             | Required                    | Language and type checking                                  |
| ESLint                | 10.x                                                            | Required                    | Static analysis                                             |
| Prettier              | 3.x                                                             | Required                    | Formatting (`pnpm format:check` in CI)                      |
| commitlint            | 21.x                                                            | Required                    | Conventional Commits in the `commit-msg` hook               |
| Vitest                | 5.x                                                             | Required                    | Unit, integration and E2E tests                             |
| Playwright + Chromium | 1.66.1                                                          | Required                    | Real-browser automation, capture and tests                  |
| Electron              | 45.8.2                                                          | Required for `apps/desktop` | Desktop agent shell and overlay                             |
| FFmpeg / ffprobe      | 9.0                                                             | Required                    | Encoding and media qualification                            |
| GitHub Actions        | n/a                                                             | Required                    | CI                                                          |
| GitHub CLI (`gh`)     | 2.92                                                            | Recommended                 | Maintainer operations: issues, PRs, labels, settings checks |

FFmpeg is a system dependency, not an npm package. `journey doctor` reports whether it is on `PATH`.
Versions in this table are what the baseline machine observed; only `engines` in `package.json` and the
lockfile are strict requirements. CI uses the runner image's versions.

### Environment preflight and user-local setup

Run `pnpm preflight` before a long test or recording run. It checks Node.js, pnpm, FFmpeg, ffprobe, a
launchable Playwright Chromium and a canvas that can measure text with real fonts, and prints the
operating system, architecture and memory. `pnpm preflight --json` emits the same report for tools
and coding agents. A failure names the command or package that fixes it.

On a minimal Linux container or fresh VM, Chromium may be missing shared libraries and the canvas
font database may be empty. Stage everything in user-local paths without sudo:

```sh
bash scripts/setup-user-env.sh
source artifacts/sysroot/env.sh
pnpm preflight
```

The script downloads the Ubuntu packages that Chromium links against with `apt-get download`,
extracts them under gitignored `artifacts/sysroot/root`, copies the Liberation fonts into
`$HOME/.fonts`, installs Playwright Chromium into its user cache, writes `artifacts/sysroot/env.sh`
for `LD_LIBRARY_PATH`, `XKB_BASE` and `FONTCONFIG_PATH`, and runs the preflight. It never calls
sudo, edits system directories or changes the repository. Source `env.sh` in each new shell before
running tests or recordings on that machine. On macOS or Windows, use
`pnpm exec playwright install chromium` and system fonts instead.

When memory is limited (under 8 GiB), the unit test project runs one worker instead of two so two
Chromium instances cannot exhaust memory. The browser project always runs one file at a time.

## 2. Candidate evaluation

| Candidate                        | Purpose                      | Availability / source                     | License             | Cost                  | Decision             | Reason                                                                                                                                                                                                                        |
| -------------------------------- | ---------------------------- | ----------------------------------------- | ------------------- | --------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependabot                       | Dependency + Actions updates | GitHub built-in, `.github/dependabot.yml` | GitHub terms        | Free                  | **Adopted**          | Zero-install, reduces stale/vulnerable deps; configured weekly for npm and Actions.                                                                                                                                           |
| release-please                   | Automated release PRs        | Google-maintained npm package             | Apache-2.0          | Free                  | **Deferred**         | Actively maintained (17.12.x, December 2026), but it automates release PRs and tags that are maintainer-gated. `scripts/release.mjs` covers version and changelog locally; revisit after a publication mechanism is approved. |
| CodeQL                           | Static security analysis     | GitHub code scanning (default setup)      | GitHub terms        | Free for public repos | **Deferred**         | Best enabled as GitHub default setup on the public repository rather than committed as a workflow. Revisit at the next security review.                                                                                       |
| Gitleaks                         | Secret scanning              | Local binary / action                     | MIT                 | Free                  | **Deferred**         | GitHub secret scanning and push protection are available on the public repository. A local hook is optional; no secrets are committed today.                                                                                  |
| actionlint                       | Workflow linting             | Go binary / third-party action            | MIT                 | Free                  | **Deferred**         | Useful once workflows grow; today the workflows are small and reviewed by hand.                                                                                                                                               |
| Knip                             | Unused deps/exports          | npm package                               | ISC                 | Free                  | **Deferred**         | Nice for a grown monorepo; current codebase is small and clean. Re-evaluate when packages multiply.                                                                                                                           |
| markdownlint                     | Markdown style               | npm package                               | MIT                 | Free                  | **Rejected for now** | Prettier already formats Markdown; remaining rules would be style opinions, not defects.                                                                                                                                      |
| axe-core                         | Accessibility testing        | npm package                               | MPL-2.0             | Free                  | **Deferred**         | Belongs to the Studio UX campaign, where real UI exists to test.                                                                                                                                                              |
| Lighthouse                       | Web performance/quality      | npm package                               | Apache-2.0          | Free                  | **Deferred**         | The site is static; measure during the branding/site campaign.                                                                                                                                                                |
| GitHub MCP                       | Agent access to GitHub       | GitHub-hosted MCP                         | GitHub terms        | Free                  | **Optional**         | Convenient for agents in harnesses that support it; never required.                                                                                                                                                           |
| Playwright MCP                   | Browser tools for agents     | Microsoft-maintained MCP                  | Apache-2.0          | Free                  | **Optional**         | Useful for browser-centric agent work; Playwright is already a project dependency, so no new runtime dependency is introduced for humans.                                                                                     |
| Context7                         | Current library docs         | Upstash-hosted MCP                        | Proprietary service | Free tier             | **Optional**         | Helps agents avoid stale API knowledge. Not required to contribute; do not make docs depend on it.                                                                                                                            |
| ReuseIQ                          | Reuse audits                 | Not available in this environment         | Unknown             | n/a                   | **Deferred**         | Could not be inspected here; revisit if it becomes available. The build-vs-reuse policy stands on its own.                                                                                                                    |
| Shadow/simulated benchmark tools | n/a                          | n/a                                       | n/a                 | n/a                   | **Rejected**         | No tool is adopted without evidence it improves Journey.                                                                                                                                                                      |

The final adoption test: does it remove a real class of mistake, or would it just add a badge?

## 3. What CI runs

This section is the reference for CI triggers, artifacts and required checks.

`pnpm verify` (build → lint → format check → docs check → typecheck → tests) on pushes to `main` and on
pull requests. The Windows helper tests (`packages/core/src/desktop/windows.test.ts`, including the live
GDI capture check) run on `windows-latest` on every pull request, on pushes to `main` and on dispatch,
because the embedded PowerShell helper only runs on Windows; the job fails if the live check cannot run.
Media qualification setup and commands live in one reusable workflow,
`.github/workflows/reusable-media-qualification.yml`: Chromium and FFmpeg setup, workspace build,
the projection test, `pnpm record:e2e:keep`, the capture benchmark and both artifact uploads. The
`recording` job in `.github/workflows/ci.yml` calls it on pushes to `main` and on demand with
`compare_runs: true`, which also installs the DejaVu label font and runs the compare-runs
end-to-end test (`pnpm exec vitest run scripts/compare-runs.e2e.test.mjs`); it uploads the
`recording-qualification` and `capture-benchmark` artifacts.

Media pull requests call the same reusable workflow from `.github/workflows/media-qualification.yml`
with `compare_runs: false` when changed paths affect media, projection or record/export code, the
qualification scripts, tests or fixtures, or the CI and qualification workflow files (selected by
`scripts/media-changes.mjs`). That
workflow starts on every pull request and a `Media qualification` gate job reports success when no
media path changed, so the required check is never left pending. It can also be dispatched manually
and uploads `media-recording-qualification` and `media-capture-benchmark`. The required checks on
`main` are `Media qualification`, `verify (22.13)`, `verify (24)`, `verify (26)`, `site` and
`windows-helper`; the `recording` job runs only on pushes to `main` and manual dispatch, so it is
not a pull-request required check. The website check (`pnpm check:site`) runs in its own job on
pushes to `main`, pull requests and dispatch; it checks layout, keyboard order, accessibility
invariants and local links at desktop, mobile, zoomed and narrow widths, and keeps the screenshots
as a short-lived CI artifact. The overlay capture exclusion check (`pnpm check:overlay-capture`)
starts Electron on a real desktop and is an on-demand Windows check, not part of CI. See
[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml),
[`.github/workflows/media-qualification.yml`](../../.github/workflows/media-qualification.yml) and
[`.github/workflows/reusable-media-qualification.yml`](../../.github/workflows/reusable-media-qualification.yml).
The `npm package` workflow builds the `journey-demo` tarball, pins its production graph in
`npm-shrinkwrap.json`, runs `scripts/npm-artifact.mjs` to scan the pinned and installed graphs with
OSV and write the SBOM, provenance, installed graph and checksums, and then runs
`scripts/smoke-npm.mjs` on Ubuntu, Windows and macOS for the fresh install, the existing consumer
project install and the installed CLI/Studio runtime. It never publishes unless dispatched on a
version tag with `confirm=publish`.
Commit messages are checked locally by the `commit-msg` hook, since a PR title becomes the squash
commit message.

## 4. Plugin and MCP security

Before an agent plugin, MCP server, skill or extension is activated in a contributor's environment:

1. **Provenance** - known publisher, public source, verified creator; not an anonymous fork.
2. **Permissions** - what files, shells, networks and credentials can it reach? Prefer read-only.
3. **Execution** - read the install script and what it downloads. No unreviewed remote execution.
4. **Network and data sharing** - what leaves the machine, to whom, and is it opt-in?
5. **Credentials** - least privilege, scoped tokens, never committed; rotate after exposure.
6. **Configuration** - least privilege, no unnecessary write access, no secrets in config files.

Contributors must never be required to install an agent-specific plugin, buy a subscription, or share
private agent conversations to contribute. Any integration that requires account authorization or
elevated privileges is documented as optional, never assumed.

## 5. Environment-dependent tools

Some capabilities exist only in the maintainer's environment (a given agent harness, a browser MCP, a
paid model). Documentation says what is optional and what the project actually depends on. If a tool is
unavailable, the procedure falls back to the plain CLI or a manual check - never to an invented result.
