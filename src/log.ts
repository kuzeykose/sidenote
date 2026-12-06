import * as vscode from 'vscode';

const CHANNEL_NAME = 'Sidenote';

let channel: vscode.OutputChannel | undefined;

export function registerOutputChannel(context: vscode.ExtensionContext): vscode.OutputChannel {
  channel = vscode.window.createOutputChannel(CHANNEL_NAME);
  context.subscriptions.push(channel);
  return channel;
}

export function appendSidenoteLog(line: string): void {
  channel?.appendLine(line);
}

export function showSidenoteLog(): void {
  channel?.show(true);
}
