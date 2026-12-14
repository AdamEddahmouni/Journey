import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@journey/protocol': fileURLToPath(
        new URL('./packages/protocol/src/index.ts', import.meta.url),
      ),
      '@journey/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
    },
  },
  test: {
    // Browser, media and canvas tests can be slow on a loaded machine; these
    // are still bounded ceilings, not unbounded waits.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    include: [
      'packages/**/src/**/*.test.ts',
      'apps/**/src/**/*.test.ts',
      'apps/**/server/**/*.test.ts',
      'tests/**/*.test.ts',
    ],
  },
});
