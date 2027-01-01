import { defineConfig } from 'vitest/config';

// Not part of `pnpm test`: the tests start containers. See ops.containers.test.ts.
export default defineConfig({
  cacheDir: '../../node_modules/.vite/ops',
  test: { include: ['**/*.containers.test.ts'], testTimeout: 300_000, hookTimeout: 300_000 },
});
