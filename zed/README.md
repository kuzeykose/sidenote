# Sidenote for Zed (prototype)

Zed extensions can't draw in the editor, so this prototype brings Sidenote to Zed as a **language server**. Each note shows as an inlay hint at the end of the block's first line, and the longer detail is the hint's hover. Nothing runs until you ask.

```
zed/
  server/      sidenote-lsp: Node language server (TypeScript), reuses ../src
  extension/   Zed extension (Rust → WebAssembly) that starts sidenote-lsp
```

## What it does

- **On request only:** the code action **Sidenote: Add sidenotes to this file** finds the file's blocks and sends the uncached ones to your provider in one call, the same as the VS Code command. Opening, typing and hovering never call a provider.
- **Notes:** an inlay hint at the end of each explained block's first line; hover shows the detail. Set `"display": "codelens"` to show them as code lenses above the block instead.
- **Outdated notes:** when a block changes after it was explained, its note gets ` (outdated)` until you run the action again.
- **Clear cache:** the code action **Sidenote: Clear cache**.
- **Providers:** all of them, from the shared `src/llm` code: Claude Code (default, no key), OpenAI, Anthropic, Gemini, Grok, and OpenAI-compatible endpoints such as Ollama.

### Reused from the VS Code extension

`src/llm` (providers, prompt, batching), `src/cache/store.ts`, `src/config.ts`, and `src/blocks` (block tree, hashing, the Terraform/HCL parser). The server injects LSP settings, environment-variable API keys and a JSON cache file where VS Code uses settings, SecretStorage and workspace state.

### New for Zed

- `server/src/outline.ts`: a line-based outline for brace languages (TS/JS, Go, Rust, Java, C/C++, C#, Kotlin, Swift, PHP…) and Python, because a language server can't ask the other servers for document symbols. A real version should use tree-sitter.
- `server/src/main.ts`: the LSP wiring (inlay hints, code lens, code actions, commands, progress, refresh).
- `extension/`: starts the server with Zed's Node and passes `lsp.sidenote` settings through.

## Not in this prototype

Bracket drawing and nested lanes, the Overview sidebar, the settings page, Explain selection, per-block Regenerate and Copy, and keychain storage for API keys.

## Try it in Zed

You need Node 20+, and Rust installed with `rustup` (Zed builds dev extensions with it).

1. Build the server and put `sidenote-lsp` on your PATH:

   ```sh
   cd zed/server
   npm install
   npm run build
   npm link
   ```

2. In Zed, run **zed: install dev extension** from the command palette and pick the `zed/extension` folder.

3. Add this to Zed's `settings.json`:

   ```json
   {
     "inlay_hints": { "enabled": true, "show_other_hints": true },
     "lsp": {
       "sidenote": {
         "settings": { "provider": "claude-code" }
       }
     }
   }
   ```

   Other settings under `"settings"`: `model`, `baseUrl` (OpenAI-compatible only), `claudeCodePath`, `timeoutSeconds`, `maxNestingDepth`, and `display` (`"inlay"` or `"codelens"`).

   Key-based providers read the key from your environment: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, or `SIDENOTE_OPENAI_COMPATIBLE_API_KEY` (each also has a `SIDENOTE_…` form). Zed passes the shell environment through. You can also set them in `lsp.sidenote.binary.env`, but that stores the key in plain text in your settings file.

4. Open a TypeScript, Python, Go or Rust file, open the code actions menu, and pick **Sidenote: Add sidenotes to this file**. Zed shows progress in the status bar while the provider works.

5. Check two things and note what you see:
   - Do the notes appear as soon as the provider finishes, or only after you type or scroll? The server asks Zed to refresh hints when the notes arrive.
   - Open **dev: open language server logs**, pick Sidenote, and find the `[sidenote] client=…` line. `inlayHintRefresh=true` means Zed said it supports the refresh.

6. To try code lenses instead, set `"display": "codelens"` under `lsp.sidenote.settings` and `"code_lens": "on"` at the top level.

## Develop

```sh
cd zed/server
npm test              # builds dist/sidenote-lsp.js, then runs the outline tests and an end-to-end LSP test
npm run check-types
cd ../extension
cargo build --release --target wasm32-wasip2
```

The end-to-end test runs the built server over stdio against a fake OpenAI-compatible endpoint. It checks that nothing is drawn or sent before the user asks, that the code action runs the explain, that the server asks the editor to refresh, that hints land at the end of each block's first line, that a second run uses the cache, and that an edited block shows as outdated.
