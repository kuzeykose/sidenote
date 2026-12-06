import * as vscode from 'vscode';
import { findBlocks } from './blocks/findBlocks';
import { clear } from './cache/store';
import {
  CLAUDE_CODE_NO_API_KEY_MESSAGE,
  KEY_BASED_PROVIDER_IDS,
  PROVIDER_LABELS,
  getConfig,
  providerNeedsApiKey,
  setOrClearApiKey,
  type ApiKeyCommandResult,
  type ApiKeyCommandUi,
  type ProviderId,
} from './config';
import { SPIKE_COPY_COMMAND, SPIKE_REGENERATE_COMMAND } from './render/hover';
import { explanationsForFileName } from './render/fixtureExplanations';
import { renderDecorations } from './render/decorations';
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
  previewMargin: 'sidenote.previewMargin',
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
    vscode.commands.registerCommand(COMMANDS.previewMargin, () => previewMargin()),
    vscode.commands.registerCommand(SPIKE_COPY_COMMAND, copySpikeDescription),
    vscode.commands.registerCommand(SPIKE_REGENERATE_COMMAND, regenerateSpikeBlock),
  );
}

export async function explainFile(): Promise<void> {}

export async function explainSelection(): Promise<void> {}

export async function setApiKey(context: vscode.ExtensionContext): Promise<void> {
  const { provider } = getConfig();
  if (!providerNeedsApiKey(provider)) {
    const choice = await vscode.window.showInformationMessage(
      CLAUDE_CODE_NO_API_KEY_MESSAGE,
      'Set key for another provider...',
    );
    if (choice !== 'Set key for another provider...') {
      return;
    }
    const picked = await vscode.window.showQuickPick(
      KEY_BASED_PROVIDER_IDS.map((id) => ({
        label: PROVIDER_LABELS[id],
        description: id,
        id,
      })),
      {
        title: 'Sidenote: Set API key',
        ignoreFocusOut: true,
        placeHolder: 'Claude Code needs no key. Choose a key-based provider',
      },
    );
    if (picked === undefined) {
      return;
    }
    const result = await setOrClearApiKey(context.secrets, picked.id, createVsCodeApiKeyUi());
    notifyApiKeyResult(result, picked.id);
    return;
  }

  const result = await setOrClearApiKey(context.secrets, provider, createVsCodeApiKeyUi());
  notifyApiKeyResult(result, provider);
}

export async function clearCache(): Promise<void> {
  await clear();
  await vscode.window.showInformationMessage(
    'Sidenote cleared cached descriptions for this workspace.',
  );
}

/**
 * Draw Layout A from canned fixture explanations. Does not call an LLM or
 * the Explain command — those are #13. Used so a Host can see #11 without
 * a cache (#8) or batching (#9).
 */
export async function previewMargin(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showWarningMessage('Sidenote: open a file to preview the margin.');
    return;
  }

  const fileName = editor.document.fileName || editor.document.uri.path;
  const explanations = explanationsForFileName(fileName);
  if (!explanations) {
    void vscode.window.showWarningMessage(
      'Sidenote: no injected explanations for this file. Open fixtures/terraform/main.tf, sg.tf, or fixtures/spike-nested.ts.',
    );
    return;
  }

  const blocks = await findBlocks(editor.document, {
    executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
  });
  if (blocks.length === 0) {
    void vscode.window.showWarningMessage('Sidenote: findBlocks returned no extents to draw.');
    return;
  }

  // 1400px is wide enough that nested Full (36+200+236) fits the fixtures.
  // The public API cannot read editor pixels (vscode#211579).
  const editorWidthPx = 1400;
  const result = renderDecorations(editor, {
    blocks,
    explanations,
    editorWidthPx,
  });
  void vscode.window.showInformationMessage(
    `Sidenote margin: ${result.stage}${result.nestedLanes ? ' nested-lanes' : ''} · ${result.explainedCount} explained · ${result.decorationCount} line decorations · assumed width ${editorWidthPx}px (API cannot read editor px).`,
  );
}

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
