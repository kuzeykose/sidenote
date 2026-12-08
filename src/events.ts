/**
 * Fires when something the Overview shows may have changed outside the
 * editor's own events: Explain started or ended, an Explain failure, or the
 * cache was cleared. vscode-free so unit tests can import `commands.ts`.
 */
const listeners = new Set<() => void>();

export function onDidChangeSidenote(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

export function notifySidenoteChanged(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}
