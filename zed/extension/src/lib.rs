//! Zed wrapper for the Sidenote language server (prototype).
//!
//! Zed extensions can't draw in the editor, so this extension only starts
//! `sidenote-lsp`, a Node language server that returns each note as an inlay
//! hint. It runs the server with Zed's own Node, so a GUI-launched Zed with a
//! short PATH still works.
//!
//! Where the server comes from, in order:
//! 1. `lsp.sidenote.binary.path` (+ `arguments`) in Zed settings, used as is.
//! 2. `sidenote-lsp` on the worktree's PATH (for example after `npm link`
//!    in `zed/server`), run with Zed's Node.

use std::collections::HashMap;

use zed_extension_api::{self as zed, settings::LspSettings, serde_json, LanguageServerId, Result};

struct SidenoteExtension;

impl zed::Extension for SidenoteExtension {
    fn new() -> Self {
        SidenoteExtension
    }

    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let binary = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.binary);

        // Shell environment first (API keys from the user's profile), then
        // anything set in `lsp.sidenote.binary.env` on top.
        let mut env: HashMap<String, String> = worktree.shell_env().into_iter().collect();
        if let Some(extra) = binary.as_ref().and_then(|b| b.env.clone()) {
            env.extend(extra);
        }
        let env: Vec<(String, String)> = env.into_iter().collect();

        if let Some(path) = binary.as_ref().and_then(|b| b.path.clone()) {
            let args = binary
                .as_ref()
                .and_then(|b| b.arguments.clone())
                .unwrap_or_else(|| vec!["--stdio".to_string()]);
            return Ok(zed::Command { command: path, args, env });
        }

        if let Some(script) = worktree.which("sidenote-lsp") {
            return Ok(zed::Command {
                command: zed::node_binary_path()?,
                args: vec![script, "--stdio".to_string()],
                env,
            });
        }

        Err("Sidenote: sidenote-lsp was not found. Build it in zed/server and run `npm link`, \
             or set lsp.sidenote.binary.path in your Zed settings."
            .to_string())
    }

    fn language_server_initialization_options(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        Ok(LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.initialization_options))
    }

    /// Answers the server's `workspace/configuration` request with
    /// `lsp.sidenote.settings` (provider, model, baseUrl, display, …).
    fn language_server_workspace_configuration(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        let settings = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.settings);
        Ok(settings.map(|value| serde_json::json!({ "sidenote": value })))
    }
}

zed::register_extension!(SidenoteExtension);
