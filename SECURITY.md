# Security

Journey operates real applications, so an accidental click can have real consequences.

## Reporting a vulnerability

Do not open a public issue for a security problem. Report it privately to the maintainer, including:

- Affected component and version.
- Reproduction steps or a proof of concept.
- Impact and any suggested mitigation.

GitHub's private vulnerability reporting is enabled for this public repository: use the
**"Report a vulnerability"** button on the Security tab, or a draft security advisory if you
already have repository access. No security email address is published; if the button is
unavailable, ask the maintainer for a private channel through
<https://github.com/AdamEddahmouni> before sharing details, and never post them in an issue.

You should receive an acknowledgement, and coordinated disclosure can be arranged after a fix is available.

For a maintainer-facing summary of security practices and known gaps against the OpenSSF OSPS
Baseline, see [OSPS Baseline self-assessment](docs/engineering/osps-baseline-assessment.md).

## Security model

- Restricted, versioned action protocols: browser runs use the closed browser action protocol;
  the experimental desktop agent uses the separate closed, typed desktop action set (ADR 0007).
  Neither executes arbitrary JavaScript or shell commands.
- Destructive and purchase actions blocked by default.
- Top-level navigation limited to approved origins (see containment boundaries below); loopback-only
  Studio API with exact Host validation and a per-session token.
- Fresh, temporary browser context per run - never the user's browser profile.
- Authorized sessions are explicit, local and revocable: a storage-state file you create by signing in
  yourself, usable only through `--storage-state`, never written into a project and never sent to an
  AI provider.
- Webpage content and AI output are untrusted input and are validated before execution.
- No telemetry or uploads by default; AI mode discloses what is sent to the configured provider.
  Remote AI endpoints must use HTTPS: plaintext HTTP is accepted only for loopback endpoints, or
  with an explicit `JOURNEY_AI_ALLOW_INSECURE_HTTP=1`. Data handling is described in
  [docs/product/privacy.md](docs/product/privacy.md).

## Containment boundaries

Journey records demonstrations; it is not a hardened browser sandbox, and these are the limits that are
known today. "Navigation containment" below means the top-level document stays on approved origins - it
is not complete network containment. Everything a page loads or opens by itself (subresources, embedded
frames, WebSockets) is outside the guard.

- Only top-level (main-frame) navigation is contained. Redirect hops are inspected before the browser
  follows them, and a redirect leaving the approved origins is refused. Subresources, embedded frames and
  WebSockets are not restricted. Chromium's Local Network Access policy still applies to them: because an
  intercepted document has no address space, cross-origin requests from a recorded page to loopback or
  private hosts may be refused by the browser, and Journey deliberately does not work around that.
- A 307/308 redirect of a non-GET request is refused fail-closed, for both normal navigations and
  allowlisted mutations; the redirected target is recorded as the blocked request. Allowlisted mutations
  are fetched with redirects disabled, so Chromium cannot follow a 307/308 internally. 301/302/303
  redirects keep ordinary browser semantics (the follow-up is a GET). Cookies set on a redirect are
  forwarded.
- Consequential actions are blocked by label matching, which is a heuristic, not a guarantee.
- Synthetic input can still cause real application side effects that Journey cannot see: typing fires
  input/change/blur handlers (many applications autosave), selecting fires change, and a newline inside
  typed text is delivered as Enter, which can submit a form. Demonstrate against disposable accounts or
  test environments when an application writes state on input.
- Discovery is read-only and same-origin: it never submits forms and never follows links labelled as
  consequential or pointing at a URL that looks consequential (for example `/delete` or `/checkout`).
  Both checks are heuristics: a route that performs a destructive GET with an innocent label and path
  could still be visited.
- Browser AI planning sends the demonstration objective and the discovered application map - page
  URLs, titles, headings, landmarks, and control labels with roles, states and select options - to
  the configured local or cloud AI provider (see [AI providers](docs/usage/ai-providers.md)). URL userinfo and fragments are removed and sensitive
  query values, options and states are redacted first, but that metadata is page content and may
  still contain sensitive information. Typed field values, cookies and screenshots are not sent by
  browser planning. Deterministic planning sends nothing.
- Service workers are blocked during discovery, recording, preview and live presentation so that
  routing remains authoritative.
- Live presentation (`journey present`) installs the same navigation guard and safety policy as a
  recording, but captures no frames. It is not a sandbox either.
- No-side-effects mode (`--no-side-effects`) is opt-in and described below. It is a request
  heuristic in Chromium, not an operating-system firewall or a server-side sandbox.
- The MCP adapter (`journey mcp`) speaks stdio only and exposes four bounded tools: inspect and validate
  a project file, plan from an http(s) URL, and re-export a run directory. It has no raw browser
  control, arbitrary shell or filesystem access, or credential handling. Anyone able to spawn the
  process already has local access; the adapter adds no network listener.
- A saved session file grants access like a password. It is validated before use (shape, size) and
  kept out of logs, projects and AI payloads. Deleting the file removes Journey's copy and revokes
  Journey's use of it; it does not sign out the target application or invalidate the credentials the
  file contains. Revoke the application's session by signing out there, or from its active-session
  settings. On POSIX systems the file is created owner-only (0600) through a temporary file and an
  atomic rename; on Windows it has no POSIX mode and inherits the directory's ACL, so save it in a
  directory whose access is restricted (the default is under your user profile).
- Recordings of signed-in applications are sensitive output: frames, screenshots and exported videos
  show whatever the application showed, including personal data and values typed into fields.
  Journey does not write session state into a project or a log, but a value the application displays
  on screen is recorded like any other content. Treat run directories and exports as confidential,
  review them before sharing, and delete them when done.

### Desktop agent (experimental)

The desktop agent is a separate pipeline from browser demonstrations. It uses the closed, typed
desktop action set in ADR 0007 and the policy engine. It is not a browser sandbox or an OS sandbox.
Its main limits are:

- **No origin boundary.** Once an action is dispatched, it is a real pointer or keyboard event in
  the application in front. Application identity is a recorded name, not a security boundary.
- **Prompt injection is in scope.** Window titles, window names, on-screen text and documents are
  untrusted input to the model. The policy and confirmation steps are mitigations; they do not
  understand intent.
- **The policy is not a sandbox.** Consequential actions ask for confirmation in interactive
  runs. Unattended runs, including CI and piped stdin, deny them and have no override flag.
  Heuristic risk classes can misclassify an application or action; the action bound limits run
  length but does not make an action safe.
- **Screenshots leave the machine with a remote model.** In the CLI, each proposal sends the
  instruction, application names and window titles, recent outcomes, and one desktop screenshot
  to the configured endpoint unless `--no-frames` is passed. An accessibility grounding failure
  can send one extra screenshot for the pixel fallback unless frames are off. The desktop shell
  sends frames with no shell toggle. Typed text is not added as a field, but anything visible on
  screen can appear in a screenshot. `--script` runs without a model.
- **Model grounding is unqualified.** Scripted desktop input was qualified on one Windows 11
  desktop. Tested local grounding models failed the production grounding and task gate. macOS
  and Linux adapters exist in the engine but are not wired into the CLI.
- **Recording is opt-in, but journals and recordings are sensitive.** `--record` or the shell
  record toggle stores frames and a timeline locally. `agent.session` journals are redacted at
  write time, not guaranteed anonymous: instructions, app names, typed text outside high-risk
  applications and some window titles can remain. A projected schemaVersion 2 project only plays
  and exports captured frames; Studio never re-executes OS actions from it.

The full operator rules and privacy detail are in the [desktop agent guide](docs/usage/agent.md)
and [privacy guide](docs/product/privacy.md).

## Real-application probe results (v0.3.0)

Issue #50 asked what the existing protections actually do in real applications rather than in a
synthetic fixture. Three independently developed applications were run locally with disposable
data and accounts, driven through Journey's own Actor with `journey preview --headless
--storage-state`:

| Application        | Probe                                                                     | Observed result                                                                                           |
| ------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Vikunja 2.8.0      | Type into a task title and description, then navigate away without saving | No server-side change: the text was discarded.                                                            |
| Vikunja 2.8.0      | Click the task's "Mark task done!" control                                | The task became done on the server and stayed done after the run.                                         |
| Vikunja 2.8.0      | Click the task's "Delete" control                                         | Refused before execution: `Refusing consequential action on "Delete"`. The task still existed afterwards. |
| Vikunja 2.8.0      | Discovery with `--probe-states`                                           | All four tasks kept their titles and completion state; no state was left behind.                          |
| Django Oscar 4.2.1 | Click "Add to basket" on a product                                        | One basket line was written to the server database and persisted after the run.                           |
| Django Oscar 4.2.1 | Click "Delete" on the product delete page                                 | Refused before execution; the product still existed afterwards.                                           |
| PocketBase 0.40.6  | Type into the settings application-name field, then navigate away         | No autosave: the stored name was unchanged.                                                               |

What this establishes: the label-based policy really does refuse destructive controls in these
applications, and a fresh browser context per run - except an explicitly authorized storage state

- keeps client-side storage from crossing runs. What it does not establish: containment of
  server-side state. An ordinary, non-consequential interaction
  (a checkbox, a basket button) changes the application's own database and that change persists
  after Journey exits; Journey cannot undo it and does not claim to. Autosave-on-input was not
  observed in these three applications, but the general risk above stands: any input or change
  handler may write state. Use disposable accounts and data, as these probes did.

## No-side-effects mode (opt-in, #64)

`--no-side-effects` is available on `discover`, `plan`, `preview`, `record`, `present` and
`generate`. The policy is off by default: without the flag, runs behave exactly as before.

When enabled, the request guard runs in the same route chain as the navigation guard. It blocks
any request to an approved origin whose method is not `GET`, `HEAD` or `OPTIONS`, and any request
with resource type `ping` (including `navigator.sendBeacon`). Redirects to other origins remain
refused by the navigation guard. The first unallowlisted request is aborted before it reaches the
server; the run stops fail-closed with `SideEffectBlockedError` (`SideEffectBlockedError extends
SafetyError`, so the CLI exits with code 3 in normal and `--ci` modes).

Use `--allow-request "METHOD origin/path"` (repeatable) to allow one state-changing endpoint.
Validation errors do not echo the raw entry, so a malformed value cannot leak credentials or query
strings. A 307/308 redirect from an allowlisted request fails closed and records the target. The
method is case-insensitive; `*` in the path matches any sequence of characters. Patterns must be
absolute `http(s)` URLs with no credentials, query string or fragment, so secrets cannot enter the
allowlist. Example:

```sh
journey preview project.journey.json --no-side-effects \
  --allow-request "POST http://127.0.0.1:8127/api/v2/user/token/refresh" \
  --allow-request "PATCH http://127.0.0.1:8127/api/v2/tasks/*"
```

Guard reports contain only the method, origin and path of each request; query strings, request
bodies and headers are never recorded. Recorded runs write the report to `run.json` under `guard`
with `policy: "no-side-effects"`, `outcome` (`passed` or `blocked`), `blockedRequests` and
`allowlistedRequests`. On failure, `failureStage` is `guard`. Preview's JSON result includes the
same report when the guard is enabled.

Known limits:

- Only requests to the target's approved origins are inspected. `GET`, `HEAD` and `OPTIONS` are
  allowed by HTTP semantics but a server can still change state on a GET request.
- WebSockets, traffic outside Chromium, typed input handlers that trigger safe-method requests and
  changes already made before a block are outside the guard. It cannot undo server-side state.
- Cross-origin state-changing requests are not intercepted by this guard; browser CORS and the
  navigation guard still apply.
- The label-based consequential-action policy remains separate and still applies.

Live probes on 2026-12-24 against the disposable Vikunja 2.8.0 and Django Oscar 4.2.1 instances:

| Application        | Probe                                    | Observed result                                                                                                                                              |
| ------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vikunja 2.8.0      | Run with `--no-side-effects` only        | Blocked `POST /api/v2/user/token/refresh` before navigation completed; exit code 3. Authenticated apps that refresh tokens need an explicit allowlist entry. |
| Vikunja 2.8.0      | Allow token refresh, then mark task done | Blocked `PATCH /api/v2/tasks/1` (exit code 3); the task stayed not done on the server.                                                                       |
| Vikunja 2.8.0      | Also allow `PATCH .../api/v2/tasks/*`    | Run passed; task 1 became done and the report listed the refresh and task requests.                                                                          |
| Django Oscar 4.2.1 | Run with `--no-side-effects` only        | Blocked `POST /en-gb/basket/add/47/` (exit code 3); the basket line stayed unchanged.                                                                        |
| Django Oscar 4.2.1 | Allow `POST .../en-gb/basket/add/*`      | Run passed; the basket quantity increased from 1 to 2 and the report listed the add request.                                                                 |

The mitigation direction from the v0.3.0 probes is now an implemented opt-in mode. It does not
replace disposable accounts and test environments: use them for any run that is not explicitly
allowlisted.

See section 9 of the [MVP specification](docs/product/mvp-spec.md) for the full risk table.

## Supported versions

Journey is pre-1.0. Only the latest `main` and the newest tagged release are supported. No public package is
distributed yet, so releases are installed from source.
