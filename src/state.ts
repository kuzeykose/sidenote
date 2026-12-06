/**
 * Per-file block status for loading / fresh / stale.
 *
 * vscode-free. Explain writes loading while a request is in flight, then
 * fresh on success. Cancelled requests drop loading and do not mark fresh.
 * This module never calls a provider.
 */

export type BlockStatus = 'loading' | 'fresh' | 'stale';

type FileRecord = {
  fileName: string;
  blocks: Map<string, BlockStatus>;
};

const files = new Map<string, FileRecord>();
let explainingUri: string | undefined;

export function getFileState(uri: string): Map<string, BlockStatus> {
  const record = files.get(uri);
  return record ? new Map(record.blocks) : new Map();
}

export function isExplaining(uri?: string): boolean {
  if (uri === undefined) {
    return explainingUri !== undefined;
  }
  return explainingUri === uri;
}

export function explainingFileName(): string | undefined {
  if (explainingUri === undefined) {
    return undefined;
  }
  return files.get(explainingUri)?.fileName;
}

/** Status-bar copy: `Explaining main.tf…`. Undefined when idle. */
export function loadingMessage(): string | undefined {
  const fileName = explainingFileName();
  return fileName === undefined ? undefined : `Explaining ${fileName}…`;
}

export function beginExplain(uri: string, fileName: string, blockIds: readonly string[]): void {
  const blocks = new Map<string, BlockStatus>();
  for (const id of blockIds) {
    blocks.set(id, 'loading');
  }
  files.set(uri, { fileName, blocks });
  explainingUri = uri;
}

export function finishExplain(uri: string, freshIds: readonly string[]): void {
  const record = files.get(uri) ?? { fileName: '', blocks: new Map() };
  const fresh = new Set(freshIds);
  for (const id of freshIds) {
    record.blocks.set(id, 'fresh');
  }
  for (const [id, status] of [...record.blocks]) {
    if (status === 'loading' && !fresh.has(id)) {
      record.blocks.delete(id);
    }
  }
  files.set(uri, record);
  if (explainingUri === uri) {
    explainingUri = undefined;
  }
}

export function cancelExplain(uri: string): void {
  const record = files.get(uri);
  if (record) {
    for (const [id, status] of [...record.blocks]) {
      if (status === 'loading') {
        record.blocks.delete(id);
      }
    }
    files.set(uri, record);
  }
  if (explainingUri === uri) {
    explainingUri = undefined;
  }
}

/** Tests reset the in-memory map. Not used by the extension. */
export function resetFileState(): void {
  files.clear();
  explainingUri = undefined;
}
