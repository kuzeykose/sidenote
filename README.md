# Sidenote

VS Code / Cursor extension that draws a bracket beside each code block in a right margin with a one-line LLM description.

By default Sidenote uses your **Claude subscription** through the locally installed [Claude Code](https://code.claude.com/docs/en/quickstart) CLI (`claude-code` provider). No API key is required. OpenAI, Anthropic, and OpenAI-compatible endpoints are optional: store a key with **Sidenote: Set API key** if you switch to one of those providers.

If the editor cannot find `claude` on PATH (common for GUI-launched apps on macOS), set `sidenote.claudeCodePath` or rely on the built-in fallbacks: `~/.claude/local/claude`, `/opt/homebrew/bin/claude`, `/usr/local/bin/claude`, `~/.npm-global/bin/claude`.

This repository is in early scaffolding. Product docs, rendering, and explain-file wiring land in later issues.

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
