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
- Webpage content and AI output are untrusted input and are validated before execution.
- No telemetry or uploads by default; AI mode discloses what is sent to the configured provider.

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
- Discovery is read-only and same-origin: it never submits forms and never follows links labelled as
  consequential or pointing at a URL that looks consequential (for example `/delete` or `/checkout`).
  Both checks are heuristics: a route that performs a destructive GET with an innocent label and path
  could still be visited.
- AI planning sends the discovered application map - page URLs, titles, headings, landmarks and control
  labels, roles and states - to the configured OpenAI-compatible endpoint. Typed field values, cookies
  and screenshots are not sent. Deterministic planning sends nothing.
- Service workers are blocked during recording and preview so that routing remains authoritative.

See section 9 of the [MVP specification](docs/product/mvp-spec.md) for the full risk table.

## Supported versions

Journey is pre-1.0. Only the latest `main` and the newest tagged release are supported. No public package is
distributed yet, so releases are installed from source.
