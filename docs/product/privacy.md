# Privacy and data handling

Journey is local-first. It runs on your machine, records a browser you control, and has no
account, telemetry or cloud rendering. This page describes what is stored, what can leave the
machine, and how to delete it.

## What stays local

| Data                                 | Where it lives                                               |
| ------------------------------------ | ------------------------------------------------------------ |
| Recorded frames, timeline and videos | `artifacts/runs/<timestamp>-<name>/`                         |
| Executed and saved projects          | Run directory, `artifacts/projects/`, or any path you choose |
| Authorized session state             | `artifacts/sessions/session.json` by default                 |
| Desktop agent session journal        | `--out <file>`, or printed with `--json`; stored locally     |
| Opt-in desktop recording             | The directory passed to `journey agent --record <dir>`       |
| Projected desktop project and run    | `artifacts/projects/` (or `--out`) and `artifacts/runs/`     |
| Studio jobs and progress             | In the Studio process; nothing is persisted beyond the run   |
| Discovery and planning data          | In memory; written only when you write a project file        |

No telemetry, analytics, crash reporting or update checks are implemented. `artifacts/` is
gitignored so recorded media is not committed by accident, but the files are still on disk: a
recording of a signed-in app can contain personal data in its frames.

### Desktop agent journals and recordings

- **Journals are redacted at write time, not read time.** Typed text in high-risk applications and
  matched window titles are redacted, but the instruction, application names, typed text in
  ordinary applications and some window content can remain. A journal is sensitive even without
  frames.
- **Recordings are opt-in.** Without `--record`, screenshots are captured for a model proposal or
  the vision fallback and discarded; they never enter the journal or a run directory. With
  `--record`, frames, `frames.json`, `timeline.json`, `recording.json` and a copy of `session.json`
  are saved in the chosen run directory.
- **Projection copies local media.** `journey session project` writes a schemaVersion 2 desktop
  project under `artifacts/projects/` (or `--out`) and a run under `artifacts/runs/` with copied
  frames, a compacted timeline, the redacted session and a manifest. It keeps executed actions
  only and carries the redaction report (ADR 0009). Studio saving into that run keeps the link.
- **Screenshots and recordings can show anything on screen.** Desktop screenshots sent to a
  configured model are covered under [What the desktop agent sends](#what-the-desktop-agent-sends).
  Opt-in frames and exported videos can contain credentials, personal data and values typed into
  fields. Review journals, frames, projects and exports before sharing them, and delete them when
  done.

## What can leave the machine

| Path                    | What is sent                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI-assisted planning    | The demonstration objective and the discovered application map (details below).                                                                                                                    |
| Desktop agent (AI mode) | The instruction, window names and titles, action outcomes, and desktop screenshots: one per proposal, plus one when an element falls back to pixels; `--no-frames` turns both off (details below). |
| The target application  | Ordinary browser requests to the app you chose to demonstrate and its subresources, as a browser would make them.                                                                                  |
| Studio                  | Nothing: the UI and API are served on loopback only.                                                                                                                                               |
| MCP adapter             | Nothing: it speaks stdio only and opens no network listener.                                                                                                                                       |

### What AI-assisted planning sends

AI planning is opt-in (`JOURNEY_AI_*` plus `--planner ai`, or the Studio AI mode). It sends one
request to the OpenAI-compatible endpoint you configure, containing:

- the demonstration objective, as you typed it (up to 500 characters), with URLs inside it
  redacted like the map below;
- the start URL;
- for up to 8 discovered pages: the page URL, page title, landmarks, and heading text with level;
- for up to 30 targetable controls per page: role, accessible name, section context, control state
  (for example checked, expanded or the selected value) and select options (up to 8).

Before sending, Journey redacts what it can identify:

- URL usernames, passwords and fragments are removed;
- query parameters whose name or value looks sensitive - credentials, tokens, session ids, emails,
  phone or account numbers, search terms, card-like or token-like values - are replaced with
  `[redacted]`, as are token-like path segments;
- select options and string control states that look like credentials, contacts or identifiers are
  replaced with `[redacted]`;
- controls whose accessible name itself looks like an email, card number or token are omitted
  entirely, as are controls already flagged sensitive (password, payment and identity fields).

Redaction is best-effort, not a guarantee. Page titles, headings, landmark names and section
context lose only high-confidence substrings (emails, JWTs, card-like numbers, hex tokens);
everything else is sent as the page presents it. Ordinary control names are sent as-is once the
whole-value filter passes. A page can put personal names, account identifiers or internal URLs in
any of those fields, and no pattern recognizes all of them. The objective is sent exactly as
typed except for URL redaction, so do not paste credentials or private data into it. Treat the
endpoint you configure with the same care as the application being demonstrated.

Typed field values, cookies, local storage, session files, screenshots and recorded frames are not
sent by AI-assisted planning. If the first plan is rejected, the single repair request repeats the
model's own output plus Journey's validation messages; it adds no new application data.

### What the desktop agent sends

`journey agent` is experimental. Without `--script`, its planner requests go to the same configured
endpoint and carry the instruction, the front and open window application names and titles, recent
action outcomes, and the current element target on a repair. Unless `--no-frames` is passed, each
proposal also includes a PNG screenshot of the desktop. When accessibility grounding cannot resolve
an element target (and frames are enabled), one extra request sends a screenshot to locate the
point; it runs only for `not-found` refusals, and a click no accessibility tree verifies needs
confirmation and is denied when unattended. `--no-frames` stops every screenshot, including that
fallback. A screenshot shows whatever is on screen, so treat a remote provider with the same care
as a recording. Typed text is not added to the request, but it can be visible in a screenshot.

### Who receives it

Journey has no AI service of its own. The endpoint is whichever provider you configure:

- **Local inference** - a loopback endpoint (`localhost`, `127.0.0.0/8`, `::1`), such as a local
  model server: the request is sent only to a service on your machine. What that service does with
  it (for example forwarding it to a cloud model) is outside Journey's control. The CLI reports
  "local model endpoint".
- **External inference** - any other host: the request leaves your machine over HTTPS. The CLI
  reports "remote AI provider". That provider processes the request under its own terms and may
  log or retain it; Journey can neither inspect nor delete what the provider keeps.

The API key is sent only in the `Authorization` header of each AI request. It is not written to
logs, project files, run artifacts or Studio health output.

Remote endpoints must use HTTPS. Plaintext HTTP is accepted only for loopback endpoints, or when
`JOURNEY_AI_ALLOW_INSECURE_HTTP=1` is set explicitly - then the objective, the application map
**and the API key** travel unencrypted, and the CLI prints a warning. The desktop agent prints the
same warning: its context, the screenshot when one is sent, and the API key travel unencrypted.

Deterministic planning, manual planning, recording, presentation, export, Studio and the MCP
adapter make no AI-provider request at all. AI is optional: without a configured provider,
`--planner ai` falls back to deterministic planning and says so.

Discovery of a deployed site contacts that site, and recording or previewing an application makes
ordinary browser requests to it - including its analytics and third-party subresources. That is
the application's traffic, not Journey telemetry. Nothing is uploaded to Journey's authors.

## Sessions

A session file is a Playwright storage state: cookies and local storage for an app you are
authorized to demonstrate. Journey never reads your personal browser profile and never writes
session state into a project file. Treat the file as a password:

- keep it local and out of version control;
- delete it with `journey session clear <file>` to remove Journey's copy. This does not sign out
  the application or invalidate its cookies: sign out there, or end the session in its account
  settings, to revoke the credentials the file contains;
- on POSIX systems `journey session save` creates the file owner-only (`0600`) via a temporary file
  and an atomic rename; on Windows there is no per-file POSIX mode, so it inherits the ACL of its
  directory - the default `artifacts/sessions/` sits under your user profile, but a shared directory
  would grant its users access.

### Privacy posture for authenticated applications

Using a session file means Journey sees the application as a signed-in user. The posture is:

- **Credentials stay in the browser.** Cookies and local storage go only to the Playwright
  context: never to a project, a frame, a log or an AI request.
- **The map is more sensitive than in a logged-out run.** AI planning receives the redacted map
  of pages behind the login, and their titles, headings and control names can identify the account
  or the person. Use deterministic planning or a local AI endpoint when the application shows
  personal data.
- **Use a demonstration account.** Prefer a dedicated account with the least privilege the
  demonstration needs over a personal one.
- **Review before recording and sharing.** Read the generated plan and watch the video before it
  leaves your machine.
- **Clean up.** Sign out in the application to revoke its session, delete the session file, and
  delete run artifacts you no longer need.

## Session metadata and leakage checks

Saved session files stay local. Journey writes a non-secret sidecar next to a saved session
(`<file>.meta.json`) with the origin, creation and expiry times and counts only. Cookie values and
localStorage values never enter the sidecar, a report or a project. `listSessions` and
`pruneExpiredSessions` in `@journey/core` list and clean expired sessions from that metadata.

Before sharing an export, run the leakage scanner (`scanArtifacts` / `verifyRedaction` in
`@journey/core`). It looks for synthetic canary tokens, bearer tokens, JWTs, credential URLs,
sensitive URL parameters, private keys and e-mail-shaped values in run JSON, logs, captions, HTML
and file names, and reports file, line and kind without echoing the secret. Frame and screenshot
pixels are not OCR-scanned in this build, so redaction of screenshots stays a manual review; a
required screenshot surface fails closed. The [MCP decision record](../decisions/0011-mcp-tool-scope.md)
keeps the four read/plan/export tools as the baseline and gates any record tool.

## Authenticated recordings

A recording made with a session file shows whatever the signed-in application showed: names,
email addresses, account details, order or health data, and anything else on screen - including
text typed into fields. Screenshots and exported videos can therefore contain sensitive
information. Journey does not write session state into a project or a log, but if the application
itself displays a cookie, token or account value on screen, it appears in the recording like any
other content. The project file is sensitive too when a `type` step contains private text.

- Keep run directories, screenshots and exports local (`artifacts/` is gitignored) and delete them
  when done.
- Review the video before sharing it, and re-record or crop rather than publish a frame with
  private data.
- Never commit a run directory, a screenshot or a project containing typed secrets.

## Network and containment

The Studio API binds to loopback and checks Host and Origin headers. The MCP adapter communicates
over stdio only. Recording and preview block service workers and contain top-level navigation to
approved origins; subresources and embedded frames are not restricted. See
[SECURITY.md](../../SECURITY.md) for the full containment model.

## Deleting your data

Journey writes only to the working directory (and to session or output paths you pass). Everything it stores is an ordinary file:

- run directories (`artifacts/runs/<id>/`): captured frames, timeline, manifest, the executed
  project and the exported video;
- saved projects (`artifacts/projects/` or paths you choose, including desktop v2 projects) and
  re-exports;
- session files (`artifacts/sessions/` by default);
- desktop agent journals written with `--out` (or printed only, when no path is given), opt-in
  recording directories, and projected desktop runs under `artifacts/runs/`;
- Studio jobs and progress, which live in the Studio process and vanish when it exits.

Delete those files, or the whole `artifacts/` directory, to remove them. There is no service to
uninstall and no remote copy that Journey can request - but deleting locally is not the whole story:

- Videos, screenshots or project files you already shared, uploaded or copied elsewhere are not
  recalled by deleting the originals.
- An external AI provider may retain the requests it received under its own policy; ask that
  provider to delete them. Journey cannot.
- The demonstrated application keeps its own logs, analytics and session data. Deleting a session
  file does not sign you out there; sign out in the application.
- If a file was committed to a Git repository, a later deletion leaves it in the history until the
  history is rewritten.
- Filesystem snapshots, backups and cloud-sync copies may keep a copy after the original is gone.
