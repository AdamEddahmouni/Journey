import { totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const alias = {
  '@journey/protocol': fileURLToPath(new URL('./packages/protocol/src/index.ts', import.meta.url)),
  '@journey/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
  '@shared': fileURLToPath(new URL('./apps/studio/shared', import.meta.url)),
  '@': fileURLToPath(new URL('./apps/studio/src', import.meta.url)),
};

/**
 * Suites that drive a real Chromium (and, for media tests, FFmpeg). Several
 * Chromium instances plus encoders at once exhausted memory on the 16 GB
 * development laptop, so these run one file at a time. Everything else keeps
 * the normal parallel pool, capped at half the logical CPUs so the machine
 * stays usable while the suite runs.
 */
const browserSuites = [
  'apps/studio/server/ui.test.ts',
  'apps/studio/server/ui-interactions.test.ts',
  'apps/studio/server/ui-start-screen.test.ts',
  'apps/studio/server/ui-appearance.test.ts',
  'tests/integration/browser-context.test.ts',
  'tests/integration/navigation-containment.test.ts',
];

export default defineConfig({
  resolve: { alias },
  test: {
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      reporter: ['text-summary', 'json-summary', 'lcov', 'html'],
      include: [
        'packages/*/src/**/*.{ts,tsx}',
        'apps/cli/src/**/*.ts',
        'apps/studio/src/**/*.{ts,tsx}',
        'apps/studio/server/**/*.ts',
      ],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.d.ts',
        '**/dist/**',
        '**/fixtures/**',
        '**/node_modules/**',
      ],
    },
    // Browser, media and canvas tests can be slow on a loaded machine; these
    // are still bounded ceilings, not unbounded waits.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          include: [
            'packages/**/src/**/*.test.ts',
            'apps/**/src/**/*.test.ts',
            'apps/**/server/**/*.test.ts',
            'scripts/**/*.test.mjs',
            'tests/**/*.test.ts',
          ],
          exclude: ['**/node_modules/**', ...browserSuites],
          // Many integration tests launch a browser through the engine. Two
          // workers bound that to two Chromium instances without serializing
          // the whole (mostly fast) suite; on a machine with less than 8 GiB
          // of RAM, two Chromium instances can exhaust memory, so use one.
          maxWorkers: totalmem() < 8 * 1024 ** 3 ? 1 : 2,
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'browser',
          include: browserSuites,
          // One Chromium at a time: memory and stability over wall time.
          fileParallelism: false,
          maxWorkers: 1,
        },
      },
    ],
  },
});
