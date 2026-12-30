# Journey SDK consumer example

This directory is an independent package that consumes the packed `@journey/sdk`.
It has its own `package.json` and pnpm workspace settings so it can be installed
and run outside the Journey monorepo. It uses no model provider, credentials or
paid services.

- `index.mjs` runs model-free capability discovery, project validation,
  structured failure diagnostics and a pure repair preview.
- `headless.mjs` validates a project, records it through real Chromium and
  exports MP4 through FFmpeg. It needs Playwright Chromium and FFmpeg installed.

## Run the verified isolated flow

From the repository root:

```sh
node scripts/check-sdk-consumer.mjs           # static example in a temp consumer
node scripts/check-sdk-consumer.mjs --record  # also records and exports MP4
```

The script builds the workspace packages, packs `@journey/protocol`,
`@journey/core` and `@journey/sdk` into a temporary directory under the OS temp
root, installs those tarballs, and runs both examples outside the monorepo. It
removes the temporary directory afterwards unless `--keep` is passed.

## Run this package directly

Nothing is published to a registry yet. Pack the workspace tarballs into the
gitignored `vendor/` directory first:

```sh
# from the repository root
pnpm --filter @journey/protocol --filter @journey/core --filter @journey/sdk run build
mkdir -p "$PWD/examples/sdk-consumer/vendor"
pnpm --filter @journey/protocol pack --pack-destination "$PWD/examples/sdk-consumer/vendor"
pnpm --filter @journey/core pack --pack-destination "$PWD/examples/sdk-consumer/vendor"
pnpm --filter @journey/sdk pack --pack-destination "$PWD/examples/sdk-consumer/vendor"

cd examples/sdk-consumer
pnpm install --prefer-offline --ignore-scripts
node index.mjs
node headless.mjs
```

`pnpm-workspace.yaml` maps the packed SDK's workspace dependencies to those
local tarballs, and `package.json` carries the matching `file:` dependency.
The `package.json` dependency and `pnpm-workspace.yaml` overrides use the current workspace version (`0.5.0`); update those tarball names when the version changes. `@journey/sdk` stays `private: true` as a publish guard; packing a local tarball does not publish it. See the [SDK and automation guide](../../docs/usage/sdk.md#distribution-strategy) for the distribution strategy.

## Expected output

`index.mjs` prints one JSON document with `ok: true`, the API and core
versions, `modelFree: true`, `aiProviders: false`, closed raw-browser, shell and
credentials flags, validation results, failure diagnostics, a repair-preview
diff and structured error checks (`SdkValidationError`, `SdkCancelledError`,
`SdkConfirmationError`, `isSdkError`). `headless.mjs` prints `ok: true` with the completed run status, captured
frame count and MP4 byte size markers; its video is written under `runs/`
(gitignored).

See the [SDK and automation guide](../../docs/usage/sdk.md) for the full API
and safety contract.
