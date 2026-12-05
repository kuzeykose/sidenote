import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  launchArgs: ['--disable-gpu', '--disable-workspace-trust'],
  mocha: {
    ui: 'tdd',
    timeout: 60000,
  },
});
