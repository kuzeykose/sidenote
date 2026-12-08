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

const VIEW_TYPE = 'sidenote.settings';

let current: SettingsPanel | undefined;

/** Opens the settings page, or focuses it if it is already open. */
export function openSettingsPanel(context: vscode.ExtensionContext): SettingsPanel {
  if (current) {
    current.reveal();
    return current;
  }
  current = new SettingsPanel(context);
  return current;
}

/** Test hook: the state last sent to the page. */
export function settingsPanelSnapshot(): SettingsPageState | undefined {
  return current?.lastState;
}

export class SettingsPanel {
  readonly panel: vscode.WebviewPanel;
  lastState: SettingsPageState | undefined;
  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {
    this.panel = vscode.window.createWebviewPanel(VIEW_TYPE, 'Sidenote settings', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [],
      retainContextWhenHidden: false,
    });
    this.panel.webview.html = renderSettingsHtml({
      cspSource: this.panel.webview.cspSource,
      nonce: createNonce(),
    });

    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((raw: unknown) => {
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
    );
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
  }

  reveal(): void {
    this.panel.reveal(vscode.ViewColumn.Active);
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
    await this.post({ type: 'state', state });
  }

  private notice(text: string, level: 'info' | 'error' = 'info'): void {
    void this.post({ type: 'notice', text, level });
  }

  /** Posts unless the tab closed while a key or setting was being read. */
  private async post(message: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      await this.panel.webview.postMessage(message);
    } catch {
      // Closed between the check and the post.
    }
  }

  private dispose(): void {
    this.disposed = true;
    if (current === this) {
      current = undefined;
    }
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
  }
}
