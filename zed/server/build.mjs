import * as esbuild from 'esbuild';
import { chmodSync } from 'node:fs';

// One self-contained file, so the Zed extension only has to run `node sidenote-lsp.js --stdio`.
const outfile = 'dist/sidenote-lsp.js';

await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  outfile,
  banner: { js: '#!/usr/bin/env node' },
  sourcemap: true,
  sourcesContent: false,
  logLevel: 'info',
});

chmodSync(outfile, 0o755);
