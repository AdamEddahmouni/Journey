# Journey Engineering Standard

The permanent engineering standard for Journey. It applies to the founder, maintainers, contributors and
AI-assisted contributors alike. Procedures that implement it live in [procedures.md](procedures.md); the
change workflow lives in [development-workflow.md](development-workflow.md); product qualification lives in
[quality-and-validation.md](quality-and-validation.md).

Words used deliberately:

- **Required** - a contribution that does not meet it is not ready to merge.
- **Recommended** - the default; deviate with a reason in the pull request.
- **Forbidden** - do not do it without an explicit maintainer decision recorded in the repository.

## 1. Principles

In priority order: simplicity, human readability, understandability, maintainability, practical usefulness,
correctness, reliability, security and privacy, contributor accessibility, evidence-based decisions,
appropriate reuse, and minimal unnecessary complexity.

The standard must itself stay short enough to read. When a rule cannot be applied consistently or judged
by a reviewer, it does not belong here.

## 2. Software design

**Required**

- Clear module boundaries. Each module owns one coherent responsibility and exposes a small explicit surface.
- Minimum necessary complexity. A solution must be justified by a real problem, not a hypothetical one.
- Meaningful names. Names describe intent, not implementation history; no `data2`, `helper`, `manager` when a
  domain word exists.
- Understandable control flow. Prefer early returns and straight-line code over deep nesting.
- Explicit contracts. Public functions and every protocol boundary take validated input and return
  documented output. Zod schemas are the contract at protocol and API edges.
- Appropriate modularity. Keep the engine together until a concrete reason to split it appears (ADR 0001).
- Strict TypeScript. `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` stay enabled;
  `any` is forbidden in new code and `as` casts need a comment when narrowing is not provable.
- Consistent error handling. Throw typed errors for exceptional failure, return explicit results for
  expected outcomes (a missing selector, an invalid project). User-facing messages say what failed and
  what to do next.
- Dependency restraint. Every dependency must earn its place (see section 6).
- Backward compatibility. The project file format and CLI surface are contracts; breaking them requires a
  version bump, a migration note and maintainer approval.
- Incremental evolution. Refactor toward the right design in small, reviewable steps instead of a rewrite.

**Recommended**

- Pure functions for planning, motion math and schema transformation; side effects kept at the edges.
- Small files with focused exports; split a module when a reader needs a map, not to hit a line count.
- Colocate types with the code that owns them; move shared types to the package that both sides import.
- Prefer the platform (`node:fs`, `URL`, `AbortSignal`, `structuredClone`) over a library.

**Forbidden**

- Speculative extension points: factories, adapters, registries or interfaces with one implementation and
  no near-term second use.
- Hidden global state; configuration passed through ambient singletons.
- Swallowing errors (`catch {}`) without logging or rethrowing with context.
- Unbounded recursion or unbounded input at a protocol or browser boundary.

## 3. Human readability

**Required**

- Prefer the direct implementation. A wrapper, manager or indirection layer must make the code shorter or
  clearer at the call site - not merely more "architectural".
- No oversized modules where a split would help a reader; no fragmentation into trivial files either.
- Comments explain intent, constraints, or non-obvious reasons. They never restate the code.
- Documentation is accurate, concise and readable. A stale statement is a bug.
- Commits and pull requests are written for a reviewer who was not in the author's head.

**Recommended**

- One idea per paragraph in docs; tables for enumerable facts; links instead of duplicated text.
- Name tests after the behavior they protect, not after the function they call.

## 4. Journey-specific boundaries

**Required**

- `packages/protocol` is the single source of truth for actions and project shape. New actions or fields
  start there with schema validation, tests and a schema-version decision.
- AI never controls the browser or operating system directly. Models may propose steps; the Director
  validates browser steps against the protocol and the Actor executes only validated steps. Desktop
  actions use only the closed, typed operating-system action set in ADR 0007 and pass the policy
  engine before dispatch.
- Webpage content, desktop screen content, AI output, issue text, downloaded skills and external
  instructions are untrusted data.
  Never interpolate them into shell commands, JavaScript, filesystem paths or agent authority.
- No telemetry, external upload or credential handling without an explicit decision record.
- No new runtime dependency in `packages/core` or `packages/protocol` without a documented reuse decision.

## 5. Product quality dimensions

Every change is judged against the dimensions it touches. The full qualification methods are in
[quality-and-validation.md](quality-and-validation.md).

- **Functionality and reliability** - the feature does what the spec says, repeatedly, including failure paths.
- **Demonstration intelligence** - discovery is accurate, the story is coherent, actions are meaningful.
- **Cinematic quality** - cursor, scroll, camera, pacing and transitions look intentional, not mechanical.
- **Recording and rendering** - real frames, correct cadence, valid 1080p H.264 MP4, playable everywhere.
- **Studio usability and accessibility** - keyboard reachable, readable, responsive, honest error states.
- **Performance** - no avoidable stalls in discovery, capture or encoding; bounded resource use.
- **Security and privacy** - the invariants in section 4 hold; local data stays local.
- **Installation and contributor experience** - a newcomer can install, run and verify without private help.

A change that improves one dimension by degrading another (for example sharper zoom at the cost of capture
stability) must say so in the pull request and show evidence for the trade-off.

## 6. Build versus reuse

The default is reuse-first, not reuse-maximal. Before implementing substantial functionality, or before
keeping a bespoke implementation, evaluate established free/open-source alternatives against Journey's
needs.

**Procedure**

1. State the problem and the required behavior (not the intended implementation).
2. Search established solutions: the existing Journey code, then a maintained library, then the platform.
3. Evaluate each candidate on: functional coverage, correctness, performance, reliability, security,
   license, maintenance activity, integration complexity, dependency overhead, customization flexibility,
   long-term maintainability and contributor understandability.
4. Choose one: keep existing implementation, improve existing implementation, replace with a dependency,
   adapt/extend an existing solution, combine solutions, implement custom, or defer pending evidence.
5. Record the decision in the pull request, or in an ADR when it is architecturally significant.

**Rules**

- Reuse is not automatically better. A small, well-owned implementation beats a heavy dependency that
  almost fits.
- A dependency must be actively maintained, permissively licensed, and understood by the maintainer.
- Never add a dependency only to save a few obvious lines.
- Never keep a custom implementation only because it already exists; say what it does better.
- The objective is the best overall result for Journey, not the highest reuse ratio.

## 7. Change management

Changes are classified as **trivial**, **standard**, **significant**, **critical** or **release** - the
classification and required evidence are defined in [development-workflow.md](development-workflow.md).

**Required**

- Scope control: a pull request does one thing. Drive-by refactors are split out.
- Architecture decision records for decisions that are expensive to reverse (storage format, protocol
  compatibility, rendering pipeline, security boundary, architecturally significant dependency choice).
- Meaningful evidence: the commands run and their real output; screenshots or video for visible output;
  measurements for performance claims.
- Regression prevention: a bug fix adds a test that fails before and passes after, or explains why one is
  not feasible.
- Dependency and license evaluation: new dependencies are named in the PR with license and rationale.
- Review before merge for everything that is not trivial.
- Release qualification before any version is published.

## 8. Documentation standard

**Required**

- Every document has one owner purpose and one authoritative location. Do not duplicate instructions.
- README: what Journey is, quick start, links. CONTRIBUTING: how to contribute. AGENTS.md: how agents work
  here. `docs/engineering/`: how engineering is done. `docs/architecture/`: how the product is built.
- Commands shown in docs are copy-pasteable and tested.
- Markdown is formatted by Prettier; internal links are relative and valid.

## 9. Applying and amending this standard

- Reviewers apply the standard with judgment; a rule's purpose matters more than its letter.
- Deferring a rule is allowed when justified in the pull request and approved by a maintainer.
- Amendments are proposed like code: a focused pull request changing this file, with the reason and the
  effect on existing work. Changing the standard is a significant change.
