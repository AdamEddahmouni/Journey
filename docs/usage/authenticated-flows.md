# Authenticated and OAuth flows

Journey records applications that need a signed-in user. It never asks for or stores your
password, OAuth token or two-factor code in a project file. Instead, a dedicated browser window
is opened for you to sign in yourself, including OAuth consent, manual 2FA and admin approval.
Journey then saves that browser context's local session state to a separate secret file.

## Save a session

```sh
journey auth save https://app.example.com -o artifacts/sessions/app.json
```

`journey session save <url>` is the earlier spelling of the same flow and remains supported.

1. Journey opens a visible, dedicated Chromium window at the URL. It does not read your personal
   browser profile.
2. Sign in in that window. Complete the whole flow, including an OAuth redirect, a one-time code,
   a passkey prompt or an admin approval. Journey stays paused until you finish.
3. Press Enter in the terminal once the application shows the signed-in state. Journey saves the
   context's cookies and local storage to the output file and closes the window.

The URL must use `http` or `https`. The default output is `artifacts/sessions/session.json`;
parent directories are created. On POSIX the file is written atomically with owner-only `0600`
permissions. Logs include only the origin, never paths, query strings or tokens.

`auth save` needs a human. Under `--ci` it is refused with exit code 2; save the session locally
or in a setup step, then pass the file to CI. Treat the file as a password: keep it out of git and
never upload it as a build artifact.

## Record with the saved session

Pass the file with `--storage-state`. It works with `discover`, `plan`, `preview`, `record`,
`generate` and `present`.

```sh
journey auth save https://app.example.com -o artifacts/sessions/app.json
journey record demo.journey.json --storage-state artifacts/sessions/app.json
```

The project file stays portable and contains only the target URL and steps. The session file is
used only by the local engine and is never sent to an AI provider. A recording that shows private
data can still contain it in frames and video; review before sharing.

For `journey drift`, capture the signed-in run separately and compare it with `--run`. `record`
creates a timestamped directory under `--out` and prints its run directory; pass that printed
path to `drift`:

```sh
journey record demo.journey.json --storage-state artifacts/sessions/app.json -o artifacts/current
# Use the run directory printed by record (for example artifacts/current/<timestamp>-<name>):
journey drift --run artifacts/current/<run-dir> --baseline artifacts/baseline
```

## Check expiry before a run

Cookies expire. `journey auth status` inspects the session file's metadata and warns before a
run fails on a login screen.

```sh
journey auth status artifacts/sessions/app.json
journey auth status artifacts/sessions/app.json --within-hours 48 --domain app.example.com
journey --ci auth status artifacts/sessions/app.json --json
```

| Option               | Default | Meaning                                                    |
| -------------------- | ------- | ---------------------------------------------------------- |
| `--within-hours <h>` | `24`    | Warn when a cookie expires within this many hours (0-8784) |
| `--domain <host>`    | all     | Limit cookies and origins to this host or its subdomains   |
| `--json`             | off     | Print the complete inspection report as JSON               |

The report includes a status (`fresh`, `expiring-soon`, `expired` or `empty`), cookie counts
(total, expired, expiring soon and session cookies without a fixed expiry), the earliest expiry,
per-domain summaries and origin/localStorage entry counts. It deliberately excludes cookie names
and values, localStorage keys and values, and sets `secretsIncluded: false`.

An expired or expiring-soon status is diagnostic: the command exits 0 so a pipeline can decide
whether to refresh. A missing or malformed file exits 2 and never echoes file contents.

## Revoke access

Deleting the session file, or `journey session clear <file>`, removes Journey's local copy. It
does not sign out the application or invalidate the credentials the file holds. To revoke access,
sign out in the application, or end the session in its account settings, then delete the file.

## CI

CI cannot complete an interactive sign-in. Reuse a locally saved storage-state file supplied as a
secret environment variable or CI secret file, pass `--storage-state <file>`, and check expiry
first:

```yaml
- name: Check saved session expiry
  run: journey --ci auth status "$SESSION_FILE" --json

- name: Record signed-in demo
  run: journey record demos/app.journey.json --storage-state "$SESSION_FILE"
```

Never commit the session file, print its contents, or upload it as an artifact. See
[Privacy and data handling](../product/privacy.md) and the
[CLI reference](cli-reference.md).
