import * as vscode from 'vscode';
import { SPIKE_COPY_COMMAND, SPIKE_REGENERATE_COMMAND } from './render/hover';
import {
  clearSpike,
  copySpikeDescription,
  promptAndRenderSpike,
  regenerateSpikeBlock,
} from './render/spike';

export const COMMANDS = {
  explainFile: 'sidenote.explainFile',
  explainSelection: 'sidenote.explainSelection',
  setApiKey: 'sidenote.setApiKey',
  clearCache: 'sidenote.clearCache',
  spikeRender: 'sidenote.spikeRender',
  spikeClear: 'sidenote.spikeClear',
} as const;

export function registerCommands(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Sidenote Spike');

  context.subscriptions.push(
    output,
    vscode.commands.registerCommand(COMMANDS.explainFile, explainFile),
    vscode.commands.registerCommand(COMMANDS.explainSelection, explainSelection),
    vscode.commands.registerCommand(COMMANDS.setApiKey, setApiKey),
    vscode.commands.registerCommand(COMMANDS.clearCache, clearCache),
    vscode.commands.registerCommand(COMMANDS.spikeRender, () => promptAndRenderSpike(context, output)),
    vscode.commands.registerCommand(COMMANDS.spikeClear, () => clearSpike()),
    vscode.commands.registerCommand(SPIKE_COPY_COMMAND, copySpikeDescription),
    vscode.commands.registerCommand(SPIKE_REGENERATE_COMMAND, regenerateSpikeBlock),
  );
}

export async function explainFile(): Promise<void> {}

export async function explainSelection(): Promise<void> {}

export async function setApiKey(): Promise<void> {}

export async function clearCache(): Promise<void> {}
