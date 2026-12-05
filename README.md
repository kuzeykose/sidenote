# Sidenote

VS Code / Cursor extension that draws a bracket beside each code block in a right margin with a one-line LLM description.

This repository is in early scaffolding. Product docs, settings, rendering, and LLM calls land in later issues.

## Develop

```bash
npm install
npm run compile
npm run lint
npm test
npm run test:integration
```

`npm run test:integration` launches a real VS Code via `@vscode/test-electron` (use `xvfb-run -a` on Linux) and runs `findBlocks` against the built-in TypeScript language server.

Press **F5** (`Run Extension`) to open the Extension Development Host. Package a `.vsix` with:

```bash
npm run vsix
```
