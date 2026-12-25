# Support

Journey is pre-1.0 and maintained by a small team. This page says where to ask and what to expect.

## Where to get help

| I need...                             | Go to                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| To install and run Journey            | [Quick start](docs/usage/quick-start.md) · [Troubleshooting](docs/usage/troubleshooting.md) |
| To look up a command or option        | [CLI reference](docs/usage/cli-reference.md)                                                |
| To use Studio                         | [Studio guide](docs/usage/studio.md)                                                        |
| To try the experimental desktop agent | [Desktop agent guide](docs/usage/agent.md)                                                  |
| What is supported on my platform      | [Compatibility and migration](docs/product/compatibility.md)                                |
| To ask a question or share a result   | [Discussions](https://github.com/AdamEddahmouni/Journey/discussions)                        |
| To report a bug or propose a feature  | [Issues](https://github.com/AdamEddahmouni/Journey/issues)                                  |
| To report a vulnerability             | [SECURITY.md](SECURITY.md) - privately, never a public issue                                |
| To understand the project's direction | [Roadmap](docs/product/roadmap.md)                                                          |

## What to expect

- Support is best effort: there is no SLA, paid support or guaranteed response time.
- A good report includes the Journey version (`journey --version`), the platform, the command, the
  full error, and a minimal project or URL that reproduces the problem.
- Bugs with a reproduction are fixed first. Feature requests are tracked as issues, not promises.
- Before filing, run `journey doctor` and check [Troubleshooting](docs/usage/troubleshooting.md).

## Scope

Journey supports browser demonstrations of web applications it can reach over HTTP(S). Platform
qualification is listed in [Compatibility](docs/product/compatibility.md). Mobile applications and
browsers other than Chromium are out of scope.

The **experimental desktop agent** is a separate pipeline. Its CLI adapter is Windows-only,
scripted input passed live qualification on one Windows 11 desktop, and model grounding is not
qualified. An experimental desktop agent report is welcome, but the agent is not covered by a
support guarantee. The macOS and Linux surface adapters exist in the engine, are not wired into the
CLI, and are not qualified.
