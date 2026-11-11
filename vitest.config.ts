import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // AC10: запрет сети действует на все тесты, а не на те, где о нём вспомнили.
    setupFiles: ['src/test/setup.ts'],
  },
});
