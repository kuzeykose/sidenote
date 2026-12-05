import * as vscode from 'vscode';
import {
  PROVIDER_LABELS,
  getConfig,
  setOrClearApiKey,
  type ApiKeyCommandResult,
  type ApiKeyCommandUi,
  type ProviderId,
} from './config';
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
    vscode.commands.registerCommand(COMMANDS.setApiKey, () => setApiKey(context)),
    vscode.commands.registerCommand(COMMANDS.clearCache, clearCache),
    vscode.commands.registerCommand(COMMANDS.spikeRender, () => promptAndRenderSpike(context, output)),
    vscode.commands.registerCommand(COMMANDS.spikeClear, () => clearSpike()),
    vscode.commands.registerCommand(SPIKE_COPY_COMMAND, copySpikeDescription),
    vscode.commands.registerCommand(SPIKE_REGENERATE_COMMAND, regenerateSpikeBlock),
  );
}

export async function explainFile(): Promise<void> {}

export async function explainSelection(): Promise<void> {}

export async function setApiKey(context: vscode.ExtensionContext): Promise<void> {
  const { provider } = getConfig();
  const result = await setOrClearApiKey(context.secrets, provider, createVsCodeApiKeyUi());
  notifyApiKeyResult(result, provider);
}

export async function clearCache(): Promise<void> {}

function createVsCodeApiKeyUi(): ApiKeyCommandUi {
  return {
    async pickAction({ provider }) {
      const label = PROVIDER_LABELS[provider];
      const picked = await vscode.window.showQuickPick(
        [
          {
            label: 'Replace API key',
            description: label,
            action: 'set' as const,
          },
          {
            label: 'Clear stored API key',
            description: `Remove the ${label} key from SecretStorage`,
            action: 'clear' as const,
          },
        ],
        {
          title: `Sidenote: ${label} API key`,
          ignoreFocusOut: true,
          placeHolder: 'A key is already stored for this provider on this machine',
        },
      );
      return picked?.action;
    },
    async promptSecret(provider) {
      const label = PROVIDER_LABELS[provider];
      return vscode.window.showInputBox({
        title: `Sidenote: ${label} API key`,
        prompt: 'Stored in VS Code SecretStorage on this machine. Never written to settings.json.',
        password: true,
        ignoreFocusOut: true,
        placeHolder: `${label} API key`,
      });
    },
    async confirmClear(provider) {
      const label = PROVIDER_LABELS[provider];
      const choice = await vscode.window.showWarningMessage(
        `Clear the stored ${label} API key from SecretStorage? Provider settings are unchanged.`,
        { modal: true },
        'Clear key',
      );
      return choice === 'Clear key';
    },
  };
}

function notifyApiKeyResult(result: ApiKeyCommandResult, provider: ProviderId): void {
  const label = PROVIDER_LABELS[provider];
  if (result === 'stored') {
    void vscode.window.showInformationMessage(`Sidenote stored the ${label} API key in SecretStorage.`);
    return;
  }
  if (result === 'cleared') {
    void vscode.window.showInformationMessage(`Sidenote cleared the ${label} API key.`);
  }
}
