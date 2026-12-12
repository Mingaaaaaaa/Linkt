import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    // tests/frame.test.ts is a standalone tsx script (custom runner, top-level awaits);
    // it is executed with `npm run test:frame`.
    exclude: ['**/node_modules/**', 'tests/frame.test.ts'],
    // DOM tests opt in per file with `// @vitest-environment jsdom`.
    // The store reads localStorage at import time, so the default environment is jsdom.
    // Pure modules still run fine under it.
    environment: 'jsdom',
    testTimeout: 20000,
  },
});
