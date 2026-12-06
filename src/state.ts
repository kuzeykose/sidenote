/**
 * Per-file block status for loading / fresh / stale.
 *
 * vscode-free. Explain writes loading while a request is in flight, then
 * fresh on success. Document edits compare the stored hash to the current
 * block hash and mark stale — they never call a provider. Cancelled
 * requests drop loading and restore the previous status when one exists.
 */

export type BlockStatus = 'loading' | 'fresh' | 'stale';

export type FreshBlock = {
  id: string;
  hash: string;
};

export type ReconcileResult = {
  stale: string[];
  fresh: string[];
  dropped: string[];
};

type BlockRecord = {
  status: BlockStatus;
  hash: string;
  /** Status from before the in-flight request; restored on cancel. */
  previous?: Exclude<BlockStatus, 'loading'>;
};

type FileRecord = {
  fileName: string;
  blocks: Map<string, BlockRecord>;
};

const files = new Map<string, FileRecord>();
let explainingUri: string | undefined;

export function getFileState(uri: string): Map<string, BlockStatus> {
  const record = files.get(uri);
  if (!record) {
    return new Map();
  }
  return new Map([...record.blocks].map(([id, block]) => [id, block.status]));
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

export function staleBlockIds(uri: string): string[] {
  return [...getFileState(uri)]
    .filter(([, status]) => status === 'stale')
    .map(([id]) => id);
}

/**
 * Mark `blockIds` loading. `merge` keeps sibling statuses (one-block
 * re-explain). Without `merge`, ids not in this request are dropped.
 */
export function beginExplain(
  uri: string,
  fileName: string,
  blockIds: readonly string[],
  options?: { merge?: boolean },
): void {
  const record = files.get(uri) ?? { fileName, blocks: new Map() };
  record.fileName = fileName;

  if (!options?.merge) {
    for (const id of [...record.blocks.keys()]) {
      if (!blockIds.includes(id)) {
        record.blocks.delete(id);
      }
    }
  }

  for (const id of blockIds) {
    const prev = record.blocks.get(id);
    const previous = prev !== undefined && prev.status !== 'loading' ? prev.status : prev?.previous;
    record.blocks.set(id, {
      status: 'loading',
      hash: prev?.hash ?? '',
      previous,
    });
  }

  files.set(uri, record);
  explainingUri = uri;
}

export function finishExplain(
  uri: string,
  fresh: readonly string[] | readonly FreshBlock[],
): void {
  const record = files.get(uri) ?? { fileName: '', blocks: new Map() };
  const entries = toFreshBlocks(fresh, record);
  const freshIds = new Set(entries.map((entry) => entry.id));

  for (const entry of entries) {
    record.blocks.set(entry.id, { status: 'fresh', hash: entry.hash });
  }
  for (const [id, block] of [...record.blocks]) {
    if (block.status === 'loading' && !freshIds.has(id)) {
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
    for (const [id, block] of [...record.blocks]) {
      if (block.status !== 'loading') {
        continue;
      }
      if (block.previous !== undefined) {
        record.blocks.set(id, { status: block.previous, hash: block.hash });
      } else {
        record.blocks.delete(id);
      }
    }
    files.set(uri, record);
  }
  if (explainingUri === uri) {
    explainingUri = undefined;
  }
}

/**
 * Compare stored explained hashes to current block hashes. Missing paths
 * are dropped. A changed hash becomes stale; a matching hash stays (or
 * becomes) fresh. Loading blocks are left alone. Never calls a provider.
 */
export function reconcileHashes(
  uri: string,
  current: ReadonlyMap<string, string>,
): ReconcileResult {
  const record = files.get(uri);
  if (!record) {
    return { stale: [], fresh: [], dropped: [] };
  }

  const stale: string[] = [];
  const fresh: string[] = [];
  const dropped: string[] = [];

  for (const [id, block] of [...record.blocks]) {
    if (block.status === 'loading') {
      continue;
    }
    const now = current.get(id);
    if (now === undefined) {
      record.blocks.delete(id);
      dropped.push(id);
      continue;
    }
    if (block.hash.length > 0 && now !== block.hash) {
      block.status = 'stale';
      stale.push(id);
    } else {
      block.status = 'fresh';
      fresh.push(id);
    }
  }

  return { stale, fresh, dropped };
}

/** Tests reset the in-memory map. Not used by the extension. */
export function resetFileState(): void {
  files.clear();
  explainingUri = undefined;
}

function toFreshBlocks(
  fresh: readonly string[] | readonly FreshBlock[],
  record: FileRecord,
): FreshBlock[] {
  return [...fresh].map((item) => {
    if (typeof item === 'string') {
      return { id: item, hash: record.blocks.get(item)?.hash ?? '' };
    }
    return item;
  });
}
