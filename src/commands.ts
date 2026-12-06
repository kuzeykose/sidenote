import * as vscode from 'vscode';
import { findBlocks } from './blocks/findBlocks';
import { clear } from './cache/store';
import {
  CLAUDE_CODE_NO_API_KEY_MESSAGE,
  KEY_BASED_PROVIDER_IDS,
  PROVIDER_LABELS,
  getApiKey,
  getConfig,
  providerNeedsApiKey,
  setOrClearApiKey,
  type ApiKeyCommandResult,
  type ApiKeyCommandUi,
  type ProviderId,
} from './config';
import {
  canSendExplain,
  explainBlocks,
  resolveExplainProvider,
  selectBlocksForExplain,
  type ExplainBlocksResult,
  type ExplainScope,
} from './explain';
import { abortSignalFromCancellationToken, isLlmError } from './llm/provider';
import { renderDecorations, type RenderDecorationsResult } from './render/decorations';
import { COPY_COMMAND, REGENERATE_COMMAND } from './render/hover';

export const COMMANDS = {
  explainFile: 'sidenote.explainFile',
  explainSelection: 'sidenote.explainSelection',
  setApiKey: 'sidenote.setApiKey',
  clearCache: 'sidenote.clearCache',
} as const;

export type ExplainCommandResult = ExplainBlocksResult & {
  decorationCount: number;
  explainedCount: number;
  stage: RenderDecorationsResult['stage'];
};

let extensionContext: vscode.ExtensionContext | undefined;
let lastExplain: ExplainCommandResult | undefined;

export function lastExplainCommand(): ExplainCommandResult | undefined {
  return lastExplain;
}

export function registerCommands(context: vscode.ExtensionContext): void {
  extensionContext = context;
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMANDS.explainFile, () => explainFile()),
    vscode.commands.registerCommand(COMMANDS.explainSelection, () => explainSelection()),
    vscode.commands.registerCommand(COMMANDS.setApiKey, () => setApiKey(context)),
    vscode.commands.registerCommand(COMMANDS.clearCache, clearCache),
    vscode.commands.registerCommand(COPY_COMMAND, copyDescription),
    vscode.commands.registerCommand(REGENERATE_COMMAND, regenerateBlock),
  );
}

/**
 * Hover **Copy**. Writes the cached description. Does not call a provider.
 */
export async function copyDescription(
  payload: { text?: string } | undefined,
): Promise<string | undefined> {
  const text = payload?.text;
  if (!text) {
    return undefined;
  }
  await vscode.env.clipboard.writeText(text);
  return text;
}

/**
 * Hover **Regenerate**. Stub until a later issue re-explains one block.
 * Invoking this from hover must not call a provider.
 */
export async function regenerateBlock(
  payload: { id?: string } | undefined,
): Promise<string | undefined> {
  const id = payload?.id;
  void vscode.window.showInformationMessage(
    `Sidenote: regenerate is a stub (${id ?? 'unknown block'}).`,
  );
  return id;
}

export async function explainFile(): Promise<ExplainCommandResult | undefined> {
  return runExplain('file');
}

export async function explainSelection(): Promise<ExplainCommandResult | undefined> {
  return runExplain('selection');
}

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
  void vscode.window.showInformationMessage(
    'Sidenote cleared cached descriptions for this workspace.',
  );
}

async function runExplain(scope: ExplainScope): Promise<ExplainCommandResult | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showWarningMessage('Sidenote: open a file to explain.');
    return undefined;
  }

  const { provider } = getConfig();
  const apiKey = await getApiKey(provider);
  if (!canSendExplain(provider, apiKey)) {
    const choice = await vscode.window.showWarningMessage(
      `Sidenote needs an API key for ${PROVIDER_LABELS[provider]} before it can explain.`,
      'Set API key',
    );
    if (choice === 'Set API key' && extensionContext) {
      await setApiKey(extensionContext);
    }
    return undefined;
  }

  const blocks = await findBlocks(editor.document, {
    executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
  });
  const selected = selectBlocksForExplain(blocks, scope, {
    startLine: editor.selection.start.line,
    endLine: editor.selection.end.line,
  });

  if (selected.length === 0) {
    void vscode.window.showInformationMessage(
      scope === 'selection'
        ? 'Sidenote: no blocks intersect the selection.'
        : 'Sidenote: no explainable blocks in this file.',
    );
    return undefined;
  }

  const fileName = fileNameOf(editor.document);
  const fileKey = editor.document.uri.toString();

  try {
    const explained = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: `Sidenote: Explaining ${fileName}…`,
        cancellable: true,
      },
      async (_progress, token) =>
        explainBlocks({
          blocks: selected,
          fileKey,
          provider: resolveExplainProvider(),
          signal: abortSignalFromCancellationToken(token),
        }),
    );

    const rendered = renderDecorations(editor, {
      blocks: selected,
      explanations: explained.explanations,
    });

    lastExplain = {
      ...explained,
      decorationCount: rendered.decorationCount,
      explainedCount: rendered.explainedCount,
      stage: rendered.stage,
    };
    return lastExplain;
  } catch (error) {
    if (isLlmError(error) && error.kind === 'cancelled') {
      return undefined;
    }
    const message = isLlmError(error)
      ? error.message
      : 'Sidenote could not explain this file.';
    void vscode.window.showWarningMessage(message);
    return undefined;
  }
}

function fileNameOf(document: vscode.TextDocument): string {
  const path = document.fileName || document.uri.path;
  return path.replace(/\\/g, '/').split('/').pop() || 'file';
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
