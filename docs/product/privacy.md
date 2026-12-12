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
| Studio jobs and progress             | In the Studio process; nothing is persisted beyond the run   |
| Discovery and planning data          | In memory; written only when you write a project file        |

No telemetry, analytics, crash reporting or update checks are implemented. `artifacts/` is
gitignored so recorded media is not committed by accident, but the files are still on disk: a
recording of a signed-in app can contain personal data in its frames.

## What can leave the machine

| Path                   | What is sent                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI-assisted planning   | The discovered application map: page URLs, titles, headings, landmarks, control labels, roles and states. No typed values, cookies or screenshots. |
| The target application | Ordinary browser requests to the app you chose to demonstrate (and its subresources).                                                              |

Deterministic planning, manual planning, recording, presentation, export, Studio and the MCP
adapter send nothing to an AI provider. AI planning is opt-in through `JOURNEY_AI_*` and is
disclosed in the CLI and Studio before it runs. What the AI provider does with the request is
governed by that provider's terms; a local endpoint keeps it on your machine.

Discovery of a deployed site contacts that site. Nothing is uploaded to Journey's authors.

## Sessions

A session file is a Playwright storage state: cookies and local storage for an app you are
authorized to demonstrate. Journey never reads your personal browser profile and never writes
session state into a project file. Treat the file as a password:

- keep it local and out of version control;
- delete it with `journey session clear <file>` to revoke access;
- on POSIX systems `journey session save` sets owner-only permissions (`0600`); on Windows the file
  inherits your user profile's ACL.

## Network and containment

The Studio API binds to loopback and checks Host and Origin headers. The MCP adapter communicates
over stdio only. Recording and preview block service workers and contain top-level navigation to
approved origins; subresources and embedded frames are not restricted. See
[SECURITY.md](../../SECURITY.md) for the full containment model.

## Deleting your data

Journey writes only to the working directory (and to session or output paths you pass). To remove
everything, delete `artifacts/` and any saved session files, or delete the checkout. There is no
service to uninstall and no remote copy to request.
