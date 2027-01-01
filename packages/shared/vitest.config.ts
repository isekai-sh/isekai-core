import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./src/test-helpers/setup.ts'],
    include: ['src/**/*.{test,spec}.{js,ts}'],
    exclude: ['node_modules', 'dist'],
    onConsoleLog(log) {
      // Suppress all console logs during tests for cleaner output
      return false;
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      include: ['src/**/*.{js,ts}'],
      exclude: [
        'src/**/*.test.{js,ts}',
        'src/test-helpers/**',
        'src/db/index.ts',
        'src/index.ts',
        'src/publisher/types.ts',
        'src/generation/types.ts',
        'src/api/**', // The types of the API and a few constants
        // Mostly SQL: the Postgres tests of the backend and the publisher run these
        'src/automations/{explain,forecast,next-runs,runs,select-images}.ts',
        'src/publisher/pause.ts',
        'dist/**',
        'prisma.config.ts',
      ],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 70,
        statements: 70,
      },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
});
