# Changelog

## Unreleased

### Added

- **`sidenote.maxNestingDepth` setting.** Limits how many levels of nested blocks get a sidenote, so deeply nested code doesn't get chaotic. `1` shows top-level blocks only, `2` adds one nested level, and so on; `0` (default) keeps every level. Also on the Sidenote settings page. Changing it redraws open sidenotes right away. Thanks to GfxJG for the suggestion.

## 0.0.15

### Fixed

- **Descriptions cut off with "…".** Margin labels now show their full text. A label wraps over as many of its block's free lines as it needs (no more 3-line limit); when the block has too few, the last line runs past `sidenote.labelWidth`.

## 0.0.14

### Added

- **`sidenote.labelWidth` setting.** Width of the margin descriptions in pixels, default 320 (was effectively 200). Sidenote cannot measure the editor width and assumed a narrow pane, so descriptions wrapped after about 30 characters even on wide screens. Changing the setting redraws open sidenotes.

### Fixed

- **Labels running into each other.** Labels of nested blocks sat on adjacent lines and read as one paragraph. A label now leaves a blank line above and below when its block has room, even if that costs it one wrapped line.
- **Nested brackets ending on the same line.** When there was no room for wide nested columns (always, since the editor width cannot be measured), a function and every block inside it shared one vertical bar, so you could not tell which bracket was which. Each nesting level now gets its own bar 10px further right, innermost closest to the code, and labels sit in one column after the outermost bar. A label also stays off the lines of blocks nested inside it when its block has room, so it is not read as the inner block's.
- **Labels spilling out of their box with small editor fonts.** Labels are drawn at 12px, but wrapping assumed narrower text when the editor font was below 14px. Wrapping now never assumes glyphs narrower than the 12px label font.

## 0.0.13

- Simpler install steps and better search tags on the listing page. No code changes.

## 0.0.12

- Renamed the listing to **Sidenote – AI Code Descriptions**.
- New icon with transparent corners.

## 0.0.11

First release on the Visual Studio Marketplace and Open VSX, as **Sidenote – AI Code Notes**. The plain name "Sidenote" is already used by another Marketplace extension; the extension ID stays `kuzeykose.sidenote`. The listing links to https://kuzeykose.com/sidenote.

## 0.0.10

Sidenote is now MIT licensed and has a marketplace icon. (Not published: the Marketplace rejected the display name.)

### Changed

- **The Sidenote sidebar is now an Overview.** It shows whether Explain is ready (provider and model, or what is missing), the active file's blocks with their sidenote labels and line numbers (click one to jump to it), which blocks are explained, outdated or not explained yet, how many descriptions are cached, and the last Explain error. Buttons: **Explain this file**, **Settings**, **Clear cache**, **Show log**. It reads only the cache and never calls a provider.
- **"Explain this file" is now "Add sidenotes to this file"** in the title-bar hover, Command Palette, context menu, status bar tooltip and Overview. While it runs, the buttons say **Adding sidenotes…**. The command id (`sidenote.explainFile`) is unchanged, so keybindings and `cursor.general.pinnedTitleActions` keep working.
- **Explain button uses the Sidenote icon.** The editor title-bar button now shows the same mark as the Sidenote sidebar instead of a generic sparkle, with light and dark variants. The status bar item keeps `$(sparkle) Sidenote`, since the status bar only shows built-in icons.
- **Settings open in an editor tab again**, from the Overview's **Settings** button, **Sidenote: Open settings**, or **Open settings** on a warning.

### Fixed

- **Cut-off sidenote labels.** When a file had nested blocks, every label was cut to one line of about 34 characters. Labels now wrap over up to three lines inside their own block and are only cut if they still do not fit; the hover still has the full text.
- **Overlapping labels.** A nested block whose middle line matched its parent's drew both labels on the same line. Labels in the same column now never share a line: inner blocks are placed first and outer labels move to the nearest free lines of their block.
- The settings page no longer logs "Webview is disposed" when it is closed while it is loading a key.

## 0.0.9

### Fixed

- **No Explain button in Cursor.** 0.0.8 removed the **$(sparkle) Sidenote** status bar item, and Cursor hides the editor title sparkle, so there was no button left. The status bar item is back; it shows **Explaining…** while a request runs.
- **Sparkle missing from Cursor's editor title bar.** Cursor hides extension title actions unless they are in `cursor.general.pinnedTitleActions`. Sidenote now sets that setting's default (`configurationDefaults`) to pin **Explain this file**. If you set that setting yourself, add `sidenote.explainFile` to your list.
- **Sidenote in the sidebar.** Sidenote has its own icon in the activity bar / sidebar view list, and the settings page now lives there. **Sidenote: Open settings** and the **Open settings** button on warnings open that view instead of an editor tab.

### Added

- **Sidenote: Open settings.** A settings page to pick the provider and model, save or remove API keys, and see whether Explain is ready. Keys stay in SecretStorage; the page only learns whether one is saved. Saving writes just the values you changed, to the workspace when the workspace already overrides them and to user settings otherwise. Misconfiguration warnings for key-based providers now offer **Open settings**.
- **Gemini provider** (`gemini`): Gemini API `generateContent` with an `x-goog-api-key` key and JSON output mode. A bad key (400 `API_KEY_INVALID` or 403) is reported as an auth failure, an unknown model (404) as a settings problem, and a blocked prompt names Gemini's reason.
- **Grok provider** (`grok`): xAI's OpenAI-compatible chat completions at `https://api.x.ai/v1` with a bearer key.
- The `openai` provider is now labelled **ChatGPT (OpenAI)**. It is the same OpenAI API provider as before.

## 0.0.8

### Fixed

- **Wiggly vertical bracket and misaligned label lines.** Each line’s slice was placed after that line’s real text, but the bar inside it was offset by a *guessed* character width, so the error grew with line length and stems on short and long lines landed a few px apart. Every slice is now pinned to one shared anchor column that CSS resolves in `ch` (the editor font’s real width): `calc(<columns>ch + <px>)`. Bars and labels sit fixed px right of it on every line; arms are drawn long and clipped at the text end.
- **`1lh` height from 0.0.7 never applied.** Chromium draws a `content: url()` (`contentIconPath`) image at its intrinsic size and ignores the box’s width/height. The SVG is now a right-aligned CSS `background` stretched to `1lh`, so stems meet edge-to-edge whatever the real line height. VS Code has no `background` option, so it is passed through `textDecoration` (written verbatim into the rule).

## 0.0.7

### Fixed

- **Dashed vertical bracket (real fix).** There is no public API for the editor’s computed line height in px, so guessing `fontSize × 1.35/1.5` kept missing Cursor’s real row and left gaps between per-line SVGs. Each slice’s CSS height is now `1lh` (the host line box) with `preserveAspectRatio="none"` so the stem fills the row; the px estimate is only for internal label coordinates.

## 0.0.6

### Fixed

- **Empty-box regression from 0.0.5.** Reverted SVG negative-margin overlap. Filled-rect stems and golden-ratio px guesses were not enough alone (see 0.0.7).

## 0.0.5

### Fixed

- **Dashed / gapped vertical bracket (partial).** Matched macOS `fontSize × 1.5` line-height estimation. The overlap/negative-margin approach in this build was reverted in 0.0.6 after it broke rendering.

## 0.0.4

### Fixed

- **Margin labels missing on long files.** With no API for editor pixel width, Sidenote assumed an 830px pane sized for a 57-character mock line. Real files (e.g. ~90+ character TypeScript lines) left negative layout “space” and silently used **Bracket-only**, so Claude’s descriptions only appeared on hover. The assumed pane now grows with the file’s longest line so Full/Truncate margin text stays visible. Explicit narrow widths (tests / spike) still select Bracket-only.

## 0.0.3

### Added

- **Sidenote: Show log** opens the **Sidenote** Output channel. Every Explain now logs the prompt sent to Claude Code, the raw CLI stdout, the extracted result text, and which labels were drawn. Parse failures offer **Show log** the same way timeouts do.

## 0.0.2

### Fixed

- **Explain entry point missing in Cursor.** The sparkle title-bar action is easy for Cursor to hide (`workbench.editor.editorActionsLocation`, compact tabs). Sidenote now also puts `$(sparkle) Sidenote` on the right of the status bar (click runs Explain this file; while running it shows `$(loading~spin) Explaining…`) and adds **Explain this file** / **Explain selection** to the editor context menu. The extension activates on `onStartupFinished` so the status bar exists without running a command first. The editor/title `when` clause now uses `resourceScheme` / `editorTextFocus` instead of the global `editorIsOpen` key.
- **Claude Code timed out on Explain.** The previous 60s cap is shorter than CLI startup plus whole-file generation (often 30–90s+). The default wait is now 180s (`sidenote.timeoutSeconds`). Spawns use the workspace folder (or `os.tmpdir()`) as cwd, augment PATH for GUI-launched macOS editors, skip user MCP servers (`--strict-mcp-config` without `--mcp-config`) and session persistence (`--no-session-persistence`), and log the command, cwd, elapsed time, and stderr to the **Sidenote** output channel. Timeout warnings include captured stderr and offer **Show log**.

## 0.0.1

Unreleased work before 0.0.2 is tracked in GitHub issues.
