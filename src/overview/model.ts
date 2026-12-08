/**
 * What the Sidenote Overview (sidebar) shows. vscode-free so it can be unit
 * tested; `view.ts` gathers the inputs from the editor.
 */

export type OverviewBlockInput = {
  path: string;
  name: string;
  kind: string;
  depth: number;
  startLine: number;
  /** Cached label for the block's current hash, if any. */
  label: string | undefined;
  /** Status from this session, if the block was explained here. */
  status: 'loading' | 'fresh' | 'stale' | undefined;
};

export type OverviewBlock = {
  path: string;
  name: string;
  kind: string;
  depth: number;
  /** 1-based, for display. */
  line: number;
  label: string | undefined;
  state: 'explained' | 'outdated' | 'explaining' | 'not-explained';
};

export type OverviewFile = {
  name: string;
  blocks: OverviewBlock[];
  explained: number;
  outdated: number;
  total: number;
};

export type OverviewState = {
  ready: boolean;
  /** "Claude Code" or "Gemini · gemini-3.8-flash". */
  providerLine: string;
  warnings: string[];
  explaining: string | undefined;
  /** Undefined when no text editor is active. */
  file: OverviewFile | undefined;
  /** Set when the active editor is a file Sidenote cannot read. */
  fileNote: string | undefined;
  cachedCount: number;
  lastError: string | undefined;
};

export function buildOverviewState(input: {
  providerLabel: string;
  model: string;
  warnings: readonly string[];
  explainingFile: string | undefined;
  file: { name: string; blocks: readonly OverviewBlockInput[] } | undefined;
  fileNote?: string;
  cachedCount: number;
  lastError: string | undefined;
}): OverviewState {
  return {
    ready: input.warnings.length === 0,
    providerLine: input.model ? `${input.providerLabel} · ${input.model}` : input.providerLabel,
    warnings: [...input.warnings],
    explaining: input.explainingFile,
    file: input.file === undefined ? undefined : overviewFile(input.file),
    fileNote: input.fileNote,
    cachedCount: input.cachedCount,
    lastError: input.lastError,
  };
}

function overviewFile(file: { name: string; blocks: readonly OverviewBlockInput[] }): OverviewFile {
  const blocks = file.blocks.map(overviewBlock);
  return {
    name: file.name,
    blocks,
    explained: blocks.filter((block) => block.state === 'explained').length,
    outdated: blocks.filter((block) => block.state === 'outdated').length,
    total: blocks.length,
  };
}

function overviewBlock(block: OverviewBlockInput): OverviewBlock {
  return {
    path: block.path,
    name: block.name,
    kind: block.kind,
    depth: block.depth,
    line: block.startLine + 1,
    label: block.label,
    state: blockState(block),
  };
}

function blockState(block: OverviewBlockInput): OverviewBlock['state'] {
  if (block.status === 'loading') {
    return 'explaining';
  }
  if (block.label !== undefined) {
    return 'explained';
  }
  // Explained earlier in this session, but the code changed since: the
  // cache has no entry for the new hash.
  if (block.status === 'stale' || block.status === 'fresh') {
    return 'outdated';
  }
  return 'not-explained';
}

/** Messages the Overview page sends to the extension. */
export type OverviewMessage =
  | { type: 'ready' }
  | { type: 'explainFile' }
  | { type: 'openSettings' }
  | { type: 'clearCache' }
  | { type: 'showLog' }
  | { type: 'reveal'; line: number };

export function parseOverviewMessage(raw: unknown): OverviewMessage | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined;
  }
  const message = raw as Record<string, unknown>;
  switch (message.type) {
    case 'ready':
    case 'explainFile':
    case 'openSettings':
    case 'clearCache':
    case 'showLog':
      return { type: message.type };
    case 'reveal':
      return typeof message.line === 'number' && Number.isInteger(message.line) && message.line >= 1
        ? { type: 'reveal', line: message.line }
        : undefined;
    default:
      return undefined;
  }
}
