import * as vscode from 'vscode';
import { findBlocks } from './blocks/findBlocks';
import { hashBlock } from './blocks/hash';
import { clear, lookup, write } from './cache/store';
import { registerCommands } from './commands';
import { CONFIG_SECTION, getConfig, initializeConfig } from './config';
import { createAnthropicProvider } from './llm/anthropic';
import { createOpenAIProvider } from './llm/openai';
import { buildPrompt } from './llm/prompt';
import { getProvider } from './llm/provider';
import { renderDecorations } from './render/decorations';
import { registerHover } from './render/hover';
import { computeLayout } from './render/layout';
import { getFileState } from './state';

/** Architecture stubs from #1. Later issues replace these with real wiring. */
export const architectureModules = {
  findBlocks,
  hashBlock,
  lookup,
  write,
  clear,
  getConfig,
  createAnthropicProvider,
  createOpenAIProvider,
  buildPrompt,
  getProvider,
  renderDecorations,
  registerHover,
  computeLayout,
  getFileState,
} as const;

export function activate(context: vscode.ExtensionContext): void {
  initializeConfig({
    getSection: () => vscode.workspace.getConfiguration(CONFIG_SECTION),
    secrets: context.secrets,
  });
  registerCommands(context);
}

export function deactivate(): void {}
