import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  launchArgs: ['--disable-workspace-trust'],
  mocha: {
    ui: 'tdd',
    timeout: 20000,
  },
});
