import * as vscode from 'vscode';
import { COMMANDS } from './commandIds';
import { isExplaining } from './state';

const ITEM_ID = 'sidenote.explain';
const RIGHT_PRIORITY = 100;

export type StatusBarPresentation = {
  visible: boolean;
  text: string;
  tooltip: string;
  command: string;
};

let statusBarItem: vscode.StatusBarItem | undefined;
let visible = false;

/** Pure presentation so Cursor-hidden title actions still have a stable entry point. */
export function statusBarPresentation(input: {
  hasActiveTextEditor: boolean;
  explaining: boolean;
}): StatusBarPresentation {
  if (!input.hasActiveTextEditor) {
    return {
      visible: false,
      text: '',
      tooltip: '',
      command: COMMANDS.explainFile,
    };
  }
  if (input.explaining) {
    return {
      visible: true,
      text: '$(loading~spin) Adding sidenotes…',
      tooltip: 'Sidenote is explaining the current file',
      command: COMMANDS.explainFile,
    };
  }
  return {
    visible: true,
    text: '$(sparkle) Sidenote',
    tooltip: 'Sidenote: Add sidenotes to this file',
    command: COMMANDS.explainFile,
  };
}

export function registerStatusBar(context: vscode.ExtensionContext): vscode.StatusBarItem {
  const item = vscode.window.createStatusBarItem(ITEM_ID, vscode.StatusBarAlignment.Right, RIGHT_PRIORITY);
  item.name = 'Sidenote';
  statusBarItem = item;
  context.subscriptions.push(
    item,
    vscode.window.onDidChangeActiveTextEditor(() => refreshSidenoteStatusBar()),
    vscode.window.onDidChangeVisibleTextEditors(() => refreshSidenoteStatusBar()),
  );
  refreshSidenoteStatusBar();
  return item;
}

export function refreshSidenoteStatusBar(): void {
  if (statusBarItem === undefined) {
    return;
  }
  const presentation = statusBarPresentation({
    hasActiveTextEditor: vscode.window.activeTextEditor !== undefined,
    explaining: isExplaining(),
  });
  statusBarItem.text = presentation.text;
  statusBarItem.tooltip = presentation.tooltip;
  statusBarItem.command = presentation.command;
  if (presentation.visible) {
    statusBarItem.show();
    visible = true;
  } else {
    statusBarItem.hide();
    visible = false;
  }
}

export function sidenoteStatusBarSnapshot(): StatusBarPresentation | undefined {
  if (statusBarItem === undefined) {
    return undefined;
  }
  return {
    visible,
    text: statusBarItem.text,
    tooltip: String(statusBarItem.tooltip ?? ''),
    command: typeof statusBarItem.command === 'string' ? statusBarItem.command : COMMANDS.explainFile,
  };
}
