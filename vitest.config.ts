import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/server/**/*.test.ts', 'apps/hub/src/**/*.test.ts', 'packages/protocol/**/*.test.ts', 'apps/web/src/**/*.test.ts'],
    environment: 'node',
  },
});
