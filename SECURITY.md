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
- Navigation limited to approved origins; loopback-only Studio API.
- Fresh, temporary browser context per run - never the user's browser profile.
- Webpage content and AI output are untrusted input and are validated before execution.
- No telemetry or uploads by default; AI mode discloses what is sent to the configured provider.

See section 9 of the [MVP specification](docs/product/mvp-spec.md) for the full risk table.

## Supported versions

Journey is pre-1.0. Only the latest `main` and the newest tagged release are supported. No public package is
distributed yet, so releases are installed from source.
