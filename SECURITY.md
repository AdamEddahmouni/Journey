# Security

Journey operates real applications, so an accidental click can have real consequences.

## Reporting a vulnerability

Do not open a public issue for a security problem. Report it privately to the maintainer, including:

- Affected component and version.
- Reproduction steps or a proof of concept.
- Impact and any suggested mitigation.

Until a private reporting address is published, contact the maintainer through the GitHub profile at
<https://github.com/AdamEddahmouni>. GitHub private vulnerability reporting will be enabled before the
project is public.

You should receive an acknowledgement, and coordinated disclosure can be arranged after a fix is available.

## Security model (initial)

- Restricted, versioned action protocol: no arbitrary JavaScript, shell or OS automation.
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
known today.

- Only top-level (main-frame) navigation is contained. Redirect hops are inspected before the browser
  follows them, and a redirect leaving the approved origins is refused. Subresources, embedded frames and
  WebSockets are not restricted. Chromium's Local Network Access policy still applies to them: because an
  intercepted document has no address space, cross-origin requests from a recorded page to loopback or
  private hosts may be refused by the browser, and Journey deliberately does not work around that.
- A 307/308 redirect of a non-GET request is refused rather than replayed with a different method or
  without its body; 301/302/303 redirects keep ordinary browser semantics. Cookies set on a redirect are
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
- AI planning sends the discovered application map - page URLs, titles, headings, landmarks and control
  labels, roles and states - to the configured OpenAI-compatible endpoint. Typed field values, cookies
  and screenshots are not sent. Deterministic planning sends nothing.
- Service workers are blocked during recording and preview so that routing remains authoritative.
- Live presentation (`journey present`) installs the same navigation guard and safety policy as a
  recording, but captures no frames. It is not a sandbox either.
- The MCP adapter (`journey mcp`) speaks stdio only and exposes four bounded tools: inspect and validate
  a project file, plan from an http(s) URL, and re-export a run directory. It has no raw browser
  control, arbitrary shell or filesystem access, or credential handling. Anyone able to spawn the
  process already has local access; the adapter adds no network listener.
- A saved session file grants access like a password. It is validated before use (shape, size), kept
  out of logs and projects, and is revocable by deleting it. On POSIX systems it is created with
  owner-only permissions; on Windows it inherits the user profile's ACL.

See section 9 of the [MVP specification](docs/product/mvp-spec.md) for the full risk table.

## Supported versions

Journey is pre-1.0. Only the latest `main` and the newest tagged release are supported. No public package is
distributed yet, so releases are installed from source.
