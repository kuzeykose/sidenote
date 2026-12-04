import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
  resolve: {
    alias: {
      vscode: fileURLToPath(new URL('./test/vscode-stub.ts', import.meta.url)),
    },
  },
});
