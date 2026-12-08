import * as vscode from 'vscode';
import {
  CONFIG_SECTION,
  PROVIDER_IDS,
  PROVIDER_LABELS,
  deleteApiKey,
  getConfig,
  readApiKey,
  writeApiKey,
  type ProviderId,
} from '../config';
import { createNonce, renderSettingsHtml } from './html';
import {
  buildSettingsPageState,
  parseSettingsPageMessage,
  settingsTargetFor,
  settingsUpdates,
  type SettingsPageMessage,
  type SettingsPageState,
} from './model';

/** View id in `package.json` (`contributes.views.sidenote`). */
export const SETTINGS_VIEW_ID = 'sidenote.settingsView';

let current: SettingsView | undefined;

/** Registers the settings page as a view in Sidenote's sidebar container. */
export function registerSettingsView(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      SETTINGS_VIEW_ID,
      {
        resolveWebviewView(view) {
          current?.dispose();
          current = new SettingsView(context, view);
        },
      },
      { webviewOptions: { retainContextWhenHidden: false } },
    ),
  );
}

/** Shows the Sidenote sidebar with the settings page, or focuses it if it is already open. */
export async function openSettingsView(): Promise<void> {
  await vscode.commands.executeCommand(`${SETTINGS_VIEW_ID}.focus`);
}

/** Test hook: the state last sent to the page. */
export function settingsPanelSnapshot(): SettingsPageState | undefined {
  return current?.lastState;
}

class SettingsView {
  lastState: SettingsPageState | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly view: vscode.WebviewView,
  ) {
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = renderSettingsHtml({
      cspSource: view.webview.cspSource,
      nonce: createNonce(),
    });

    this.disposables.push(
      view.webview.onDidReceiveMessage((raw: unknown) => {
        void this.handle(parseSettingsPageMessage(raw));
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(CONFIG_SECTION)) {
          void this.pushState();
        }
      }),
      context.secrets.onDidChange((event) => {
        if (event.key.startsWith('sidenote.apiKey.')) {
          void this.pushState();
        }
      }),
      view.onDidDispose(() => this.dispose()),
    );
  }

  private async handle(message: SettingsPageMessage | undefined): Promise<void> {
    if (message === undefined) {
      return;
    }
    try {
      switch (message.type) {
        case 'ready':
          await this.pushState();
          return;
        case 'save':
          await this.save(message);
          return;
        case 'storeKey':
          await writeApiKey(this.context.secrets, message.provider, message.key);
          this.notice(`Saved the ${PROVIDER_LABELS[message.provider]} key on this machine.`);
          await this.pushState();
          return;
        case 'clearKey': {
          const label = PROVIDER_LABELS[message.provider];
          const choice = await vscode.window.showWarningMessage(
            `Remove the saved ${label} API key from this machine?`,
            { modal: true },
            'Remove key',
          );
          if (choice !== 'Remove key') {
            return;
          }
          await deleteApiKey(this.context.secrets, message.provider);
          this.notice(`Removed the ${label} key.`);
          await this.pushState();
          return;
        }
      }
    } catch (error) {
      this.notice(error instanceof Error ? `Could not save: ${error.message}` : 'Could not save.', 'error');
    }
  }

  private async save(message: Extract<SettingsPageMessage, { type: 'save' }>): Promise<void> {
    const section = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const updates = settingsUpdates(getConfig(), message);
    for (const update of updates) {
      const target =
        settingsTargetFor(section.inspect(update.key)) === 'workspace'
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
      await section.update(update.key, update.value, target);
    }
    this.notice(updates.length === 0 ? 'Nothing changed.' : 'Settings saved.');
    await this.pushState();
  }

  private async pushState(): Promise<void> {
    const stored = new Set<ProviderId>();
    for (const provider of PROVIDER_IDS) {
      if ((await readApiKey(this.context.secrets, provider)) !== undefined) {
        stored.add(provider);
      }
    }
    const state = buildSettingsPageState({ settings: getConfig(), storedKeys: stored });
    this.lastState = state;
    await this.view.webview.postMessage({ type: 'state', state });
  }

  private notice(text: string, level: 'info' | 'error' = 'info'): void {
    void this.view.webview.postMessage({ type: 'notice', text, level });
  }

  dispose(): void {
    if (current === this) {
      current = undefined;
    }
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
  }
}
