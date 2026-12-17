import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['services/test/**/*.test.ts', 'infra/test/**/*.test.ts', 'web/test/**/*.test.ts'],
    environment: 'node',
    env: { POWERTOOLS_LOG_LEVEL: 'SILENT' },
  },
});
