# Changelog

## 0.0.3

### Added

- **Sidenote: Show log** opens the **Sidenote** Output channel. Every Explain now logs the prompt sent to Claude Code, the raw CLI stdout, the extracted result text, and which labels were drawn. Parse failures offer **Show log** the same way timeouts do.

## 0.0.2

### Fixed

- **Explain entry point missing in Cursor.** The sparkle title-bar action is easy for Cursor to hide (`workbench.editor.editorActionsLocation`, compact tabs). Sidenote now also puts `$(sparkle) Sidenote` on the right of the status bar (click runs Explain this file; while running it shows `$(loading~spin) Explaining…`) and adds **Explain this file** / **Explain selection** to the editor context menu. The extension activates on `onStartupFinished` so the status bar exists without running a command first. The editor/title `when` clause now uses `resourceScheme` / `editorTextFocus` instead of the global `editorIsOpen` key.
- **Claude Code timed out on Explain.** The previous 60s cap is shorter than CLI startup plus whole-file generation (often 30–90s+). The default wait is now 180s (`sidenote.timeoutSeconds`). Spawns use the workspace folder (or `os.tmpdir()`) as cwd, augment PATH for GUI-launched macOS editors, skip user MCP servers (`--strict-mcp-config` without `--mcp-config`) and session persistence (`--no-session-persistence`), and log the command, cwd, elapsed time, and stderr to the **Sidenote** output channel. Timeout warnings include captured stderr and offer **Show log**.

## 0.0.1

Unreleased work before 0.0.2 is tracked in GitHub issues.
