import * as vscode from 'vscode';
import {
  PROVIDER_LABELS,
  getConfig,
  setOrClearApiKey,
  type ApiKeyCommandResult,
  type ApiKeyCommandUi,
  type ProviderId,
} from './config';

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
    vscode.commands.registerCommand(COMMANDS.setApiKey, () => setApiKey(context)),
    vscode.commands.registerCommand(COMMANDS.clearCache, clearCache),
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
