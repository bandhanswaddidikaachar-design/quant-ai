import { defineConfig } from 'vitest/config';

// worker/tests and cli/test use node:test (run with `node --test` in those folders), so vitest only collects tests/.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
