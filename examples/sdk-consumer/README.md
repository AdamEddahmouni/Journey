# SDK consumer example

`main.ts` typechecks against the built `@journey/core` entry point and shows the smallest
validation flow with `createJourneyClient()`. It is compiled as a standalone TypeScript project,
not as a workspace package, so it catches accidental breakage of the public exports, option names
and result shapes.

```sh
pnpm --filter @journey/core build
pnpm exec tsc -p examples/sdk-consumer/tsconfig.json
node --experimental-strip-types examples/sdk-consumer/main.ts examples/fixture-demo/demo.journey.json
```

The package's exported surface is listed in [the SDK guide](../../docs/usage/sdk.md).
