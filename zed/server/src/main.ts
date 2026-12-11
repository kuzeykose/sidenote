import { fileURLToPath } from 'node:url';
import {
  CodeActionKind,
  createConnection,
  InlayHint,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  type CodeAction,
  type CodeLens,
  type InitializeParams,
  type InitializeResult,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { clear as clearCache, initializeCache, lookup } from '../../../src/cache/store';
import { getConfig, initializeConfig, PROVIDER_LABELS } from '../../../src/config';
import { describeUncachedBlocks } from '../../../src/llm/batch';
import { explainFailureNotice, getProvider } from '../../../src/llm/provider';
import { flattenBlocks } from '../../../src/blocks/findBlocks';
import { cacheFilePath, envSecrets, fileState, settingsReader, sidenoteSection, API_KEY_ENV } from './environment';
import { blockHash, blocksFor, computeNotes, hintLabel, hintTooltip, type LastKnown } from './notes';

/**
 * Sidenote language server (prototype).
 *
 * - Nothing runs on its own. The code action "Sidenote: Add sidenotes to this
 *   file" runs `sidenote.explainFile`, which calls the provider once for the
 *   file's uncached blocks, exactly like the VS Code command.
 * - Notes come back as inlay hints at the end of each block's first line
 *   (default), or as code lenses above it (`"display": "codelens"`).
 * - After an explain the server asks the editor to refresh hints and lenses.
 *   Whether the editor honours that is logged at startup.
 */

export const COMMAND_EXPLAIN_FILE = 'sidenote.explainFile';
export const COMMAND_CLEAR_CACHE = 'sidenote.clearCache';
export const COMMAND_SHOW_NOTE = 'sidenote.showNote';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

let settings: Record<string, unknown> = {};
let initializationSection: Record<string, unknown> = {};
let workspaceRoot: string | undefined;
let canAskConfiguration = false;
let canRefreshInlayHints = false;
let canRefreshCodeLens = false;
let canReportProgress = false;
const lastKnown = new Map<string, LastKnown>();
const explaining = new Set<string>();

const log = (line: string): void => connection.console.log(`[sidenote] ${line}`);

connection.onInitialize((params: InitializeParams): InitializeResult => {
  const caps = params.capabilities;
  canAskConfiguration = caps.workspace?.configuration === true;
  canRefreshInlayHints = caps.workspace?.inlayHint?.refreshSupport === true;
  canRefreshCodeLens = caps.workspace?.codeLens?.refreshSupport === true;
  canReportProgress = caps.window?.workDoneProgress === true;
  initializationSection = sidenoteSection(params.initializationOptions);
  settings = { ...initializationSection };

  const rootUri = params.workspaceFolders?.[0]?.uri ?? params.rootUri ?? undefined;
  workspaceRoot = rootUri?.startsWith('file:') ? fileURLToPath(rootUri) : undefined;

  const reader = settingsReader(() => settings);
  initializeConfig({ getSection: () => reader, secrets: envSecrets() });
  initializeCache(fileState(cacheFilePath(rootUri ?? 'no-workspace')));

  log(
    `client=${params.clientInfo?.name ?? 'unknown'} ${params.clientInfo?.version ?? ''} ` +
      `inlayHintRefresh=${canRefreshInlayHints} codeLensRefresh=${canRefreshCodeLens} ` +
      `configuration=${canAskConfiguration} progress=${canReportProgress}`,
  );

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      inlayHintProvider: { resolveProvider: false },
      codeLensProvider: { resolveProvider: false },
      codeActionProvider: { codeActionKinds: [CodeActionKind.Empty, CodeActionKind.Source] },
      executeCommandProvider: { commands: [COMMAND_EXPLAIN_FILE, COMMAND_CLEAR_CACHE, COMMAND_SHOW_NOTE] },
    },
    serverInfo: { name: 'sidenote-lsp', version: '0.0.1' },
  };
});

connection.onInitialized(() => {
  void refreshSettings();
});

connection.onDidChangeConfiguration((change) => {
  const section = sidenoteSection(change.settings);
  if (Object.keys(section).length > 0) {
    settings = { ...initializationSection, ...section };
  } else {
    void refreshSettings();
  }
  void refreshViews();
});

async function refreshSettings(): Promise<void> {
  if (!canAskConfiguration) return;
  try {
    const [section, whole] = await connection.workspace.getConfiguration([
      { section: 'sidenote' },
      {},
    ]);
    const picked = isNonEmpty(section) ? sidenoteSection(section) : sidenoteSection(whole);
    settings = { ...initializationSection, ...picked };
  } catch (error) {
    log(`could not read settings: ${String(error)}`);
  }
}

function isNonEmpty(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

function display(): 'inlay' | 'codelens' {
  return settings.display === 'codelens' ? 'codelens' : 'inlay';
}

async function notesFor(uri: string) {
  const document = documents.get(uri);
  if (!document) return [];
  return computeNotes({
    doc: { uri, languageId: document.languageId, text: document.getText() },
    maxDepth: getConfig().maxNestingDepth,
    lookup: (hash) => lookup(hash),
    lastKnown: lastKnown.get(uri),
  });
}

connection.languages.inlayHint.on(async (params) => {
  if (display() !== 'inlay') return [];
  const notes = await notesFor(params.textDocument.uri);
  return notes
    .filter((note) => note.line >= params.range.start.line && note.line <= params.range.end.line)
    .map((note) => {
      const hint = InlayHint.create({ line: note.line, character: note.character }, hintLabel(note));
      hint.paddingLeft = true;
      hint.tooltip = { kind: 'markdown', value: hintTooltip(note) };
      return hint;
    });
});

connection.onCodeLens(async (params): Promise<CodeLens[]> => {
  if (display() !== 'codelens') return [];
  const notes = await notesFor(params.textDocument.uri);
  return notes.map((note) => ({
    range: { start: { line: note.line, character: 0 }, end: { line: note.line, character: note.character } },
    command: { title: hintLabel(note), command: COMMAND_SHOW_NOTE, arguments: [hintTooltip(note)] },
  }));
});

connection.onCodeAction((params): CodeAction[] => {
  const uri = params.textDocument.uri;
  return [
    {
      title: 'Sidenote: Add sidenotes to this file',
      kind: CodeActionKind.Source,
      command: { title: 'Sidenote: Add sidenotes to this file', command: COMMAND_EXPLAIN_FILE, arguments: [uri] },
    },
    {
      title: 'Sidenote: Clear cache',
      kind: CodeActionKind.Source,
      command: { title: 'Sidenote: Clear cache', command: COMMAND_CLEAR_CACHE, arguments: [] },
    },
  ];
});

connection.onExecuteCommand(async (params) => {
  if (params.command === COMMAND_EXPLAIN_FILE) {
    const uri = typeof params.arguments?.[0] === 'string' ? params.arguments[0] : undefined;
    if (uri) await explainFile(uri);
    return null;
  }
  if (params.command === COMMAND_CLEAR_CACHE) {
    await clearCache();
    lastKnown.clear();
    await refreshViews();
    void connection.window.showInformationMessage('Sidenote: cache cleared.');
    return null;
  }
  if (params.command === COMMAND_SHOW_NOTE) {
    const text = params.arguments?.[0];
    if (typeof text === 'string') void connection.window.showInformationMessage(text);
    return null;
  }
  return null;
});

async function explainFile(uri: string): Promise<void> {
  const document = documents.get(uri);
  if (!document) {
    void connection.window.showWarningMessage('Sidenote: open the file first.');
    return;
  }
  if (explaining.has(uri)) {
    void connection.window.showInformationMessage('Sidenote is already adding sidenotes to this file.');
    return;
  }
  await refreshSettings();
  const config = getConfig();
  const doc = { uri, languageId: document.languageId, text: document.getText() };
  const blocks = await blocksFor(doc, config.maxNestingDepth);
  if (blocks.length === 0) {
    void connection.window.showInformationMessage(
      `Sidenote: no explainable blocks found in this file (language "${document.languageId}").`,
    );
    return;
  }

  const fileName = uri.split('/').pop() ?? uri;
  const progress = canReportProgress ? await connection.window.createWorkDoneProgress() : undefined;
  progress?.begin(`Sidenote: explaining ${fileName}`, undefined, PROVIDER_LABELS[config.provider], false);
  explaining.add(uri);
  try {
    const result = await describeUncachedBlocks({
      blocks,
      provider: getProvider({ cwd: workspaceRoot, log }),
      fileKey: uri,
    });
    log(
      `${fileName}: ${result.cached.length} cached, ${result.requested.length} requested, ` +
        `${result.accepted.length} accepted, ${result.rejected.length} rejected`,
    );

    const known: LastKnown = new Map();
    for (const block of flattenBlocks(blocks)) {
      const hit = lookup(blockHash(block, uri));
      if (hit) known.set(block.path, hit);
    }
    lastKnown.set(uri, known);
  } catch (error) {
    const notice = explainFailureNotice(error);
    log(`explain failed: ${error instanceof Error ? error.message : String(error)}`);
    if (notice) {
      const hint = notice.offerSetApiKey
        ? ` Set ${API_KEY_ENV[config.provider].join(' or ')} in your environment or in lsp.sidenote.binary.env.`
        : '';
      void connection.window.showWarningMessage(`${notice.message}${hint}`);
    }
  } finally {
    explaining.delete(uri);
    progress?.done();
  }
  await refreshViews();
}

async function refreshViews(): Promise<void> {
  if (canRefreshInlayHints) {
    await connection.languages.inlayHint.refresh().catch((error) => log(`inlay hint refresh failed: ${String(error)}`));
  }
  if (canRefreshCodeLens) {
    await connection.sendRequest('workspace/codeLens/refresh').catch((error) => log(`code lens refresh failed: ${String(error)}`));
  }
  if (!canRefreshInlayHints && !canRefreshCodeLens) {
    log('editor did not offer hint or lens refresh; notes appear on the next edit or scroll');
  }
}

documents.listen(connection);
connection.listen();
