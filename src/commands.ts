import * as vscode from 'vscode';

export const COMMANDS = {
  explainFile: 'sidenote.explainFile',
  explainSelection: 'sidenote.explainSelection',
  setApiKey: 'sidenote.setApiKey',
  clearCache: 'sidenote.clearCache',
} as const;

export function registerCommands(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMANDS.explainFile, explainFile),
    vscode.commands.registerCommand(COMMANDS.explainSelection, explainSelection),
    vscode.commands.registerCommand(COMMANDS.setApiKey, setApiKey),
    vscode.commands.registerCommand(COMMANDS.clearCache, clearCache),
  );
}

export async function explainFile(): Promise<void> {}

export async function explainSelection(): Promise<void> {}

export async function setApiKey(): Promise<void> {}

export async function clearCache(): Promise<void> {}
