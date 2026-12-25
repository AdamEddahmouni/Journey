# Linux x64 CLI archive qualification (U07)

<!-- docs-status:historical -->

> **Historical record.** Written at this point in time; not current status or policy.

Internal engineering record, 2026-12-17. A Linux x64 CLI archive was built,
packaged and exercised inside WSL2 Ubuntu. Local only; nothing was published.

## Environment

- WSL2 Ubuntu on the same machine (kernel 6.18.33.2-microsoft-standard-WSL2), x64.
- Node.js 22.23.5, pnpm 11.9.0, installed under `$HOME/node`.
- FFmpeg 7.0.2 static build (johnvansickle.com) with ffprobe, downloaded for the
  test because the distribution has none and `sudo` needs a password.
- Chromium from the existing Playwright cache (`chromium-1255`).

## Candidate

`release/v0.2.0` at `8197f85` (the merged candidate), exported with
`git archive` into `$HOME/journey-u07`. Steps: `pnpm install --frozen-lockfile`,
`pnpm build`, `pnpm --filter @journey/cli deploy --prod --node-linker=hoisted
--frozen-lockfile`, then the manifest rewrite, license collection, README and
`tar -czf`.

## Results

| Check                 | Result                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| Deployed packages     | 84, all reused from the lockfile store                                                                   |
| Archive               | `journey-cli-0.2.0-linux-x64.tar.gz`, 25,192,133 bytes, 4,670 entries                                    |
| SHA-256               | `5d94b2504e9d7e081b02b650b7ad6f53e8132bfaf4db450cc331d3bab8deda01`, re-verified independently on Windows |
| Extraction            | Outside the workspace (`$HOME/u07-extract`), no errors                                                   |
| Executable permission | `dist/bin.js` -rwxr-xr-x                                                                                 |
| License files         | `licenses/` with 79 package directories, `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`                   |
| Version               | `node dist/bin.js --version` -> `0.2.0`                                                                  |
| Doctor                | 4/4 PASS: Node 22.23.5, FFmpeg, ffprobe, Chromium                                                        |
| Project validation    | `validate` PASS on `examples/fixture-demo/demo.journey.json`                                             |
| Recording             | Completed: 6 steps executed, MP4 composed                                                                |
| Re-export             | WebM and GIF completed from the recorded run                                                             |

## Findings

- The Linux deployment, extraction and execution work with the same `pnpm
deploy` invocation as Windows.
- `scripts/package-local.mjs` is Windows-specific in two places: the foreign
  optional-binary check hard-codes `@napi-rs/canvas-win32-x64-msvc`, and one
  license fallback is keyed to that Windows binary. The Linux rehearsal used a
  portable license collector (`artifacts/u07/collect-licenses.mjs`) instead.
  Making the script platform-generic is the prerequisite for a supported Linux
  archive channel.
- No native Linux qualification is claimed: this ran under WSL2 only.

## Reproduce

The script is `artifacts/u07/u07-linux-archive.sh`; it expects the source copy in
`$HOME/journey-u07` and writes the archive to `$HOME/journey-u07-package`.
The full log is `artifacts/packaging/u07.log`.

## Limits

- WSL2, not native Linux.
- The archive is a private candidate: no installation documentation is published
  and no release includes it. It does carry its own `README.txt`.
- The license collection is the rehearsal collector, not the production script.
