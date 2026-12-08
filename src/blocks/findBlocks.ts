import { blocksFromHcl, isHclLanguage, isHclNestedName } from './hcl';
import { fileNameOf, inclusiveLineRange, sliceSource } from './text';
import {
  type Block,
  type BlockDocument,
  type DocumentSymbolLike,
  type FindBlocksOptions,
  type SymbolInformationLike,
  type SymbolLike,
  SymbolKind,
} from './types';

export type {
  Block,
  BlockDocument,
  DocumentSymbolLike,
  FindBlocksOptions,
  PositionLike,
  RangeLike,
  SymbolInformationLike,
  SymbolLike,
} from './types';
export { SymbolKind } from './types';
export { blocksFromHcl, isHclLanguage } from './hcl';

const BLOCK_KINDS = new Set<number>([
  SymbolKind.Module,
  SymbolKind.Namespace,
  SymbolKind.Package,
  SymbolKind.Class,
  SymbolKind.Method,
  SymbolKind.Constructor,
  SymbolKind.Enum,
  SymbolKind.Interface,
  SymbolKind.Function,
  SymbolKind.Struct,
  SymbolKind.Object,
]);

const MULTILINE_KINDS = new Set<number>([
  SymbolKind.Variable,
  SymbolKind.Constant,
  SymbolKind.Field,
  SymbolKind.Property,
]);

const KIND_NAMES: Record<number, string> = {
  [SymbolKind.File]: 'file',
  [SymbolKind.Module]: 'module',
  [SymbolKind.Namespace]: 'namespace',
  [SymbolKind.Package]: 'package',
  [SymbolKind.Class]: 'class',
  [SymbolKind.Method]: 'method',
  [SymbolKind.Property]: 'property',
  [SymbolKind.Field]: 'field',
  [SymbolKind.Constructor]: 'constructor',
  [SymbolKind.Enum]: 'enum',
  [SymbolKind.Interface]: 'interface',
  [SymbolKind.Function]: 'function',
  [SymbolKind.Variable]: 'variable',
  [SymbolKind.Constant]: 'constant',
  [SymbolKind.Object]: 'object',
  [SymbolKind.EnumMember]: 'enum-member',
  [SymbolKind.Struct]: 'struct',
};

interface InternalSymbol {
  name: string;
  detail?: string;
  kind: number;
  startLine: number;
  endLine: number;
  children: InternalSymbol[];
}

const DOCUMENT_SYMBOL_COMMAND = 'vscode.executeDocumentSymbolProvider';

/**
 * Find explainable code blocks without calling an LLM.
 *
 * Approach (see PR for the tradeoff):
 * 1. Terraform/HCL is parsed locally. VS Code does not ship a Terraform
 *    symbol provider, and Screen 2 needs nested `dynamic` extents even when
 *    HashiCorp's language server is missing or too coarse.
 * 2. Other languages use VS Code document symbols (`executeCommand` or a
 *    precomputed tree). Coverage then follows whatever language extensions
 *    the user has installed (TypeScript, Python, Go, …).
 * 3. No tree-sitter. ARCHITECTURE.md does not name that dependency, and
 *    shipping WASM grammars is more complexity than v1 needs.
 *
 * Empty provider results do not throw: Terraform still uses HCL, other
 * languages return `[]`.
 */
export async function findBlocks(
  document: BlockDocument,
  options: FindBlocksOptions = {},
): Promise<Block[]> {
  const text = document.getText();
  const languageId = document.languageId ?? '';
  const fileName = fileNameOf(document);

  if (isHclLanguage(languageId, fileName)) {
    const hclLanguageId =
      languageId === '' || languageId === 'plaintext' ? 'terraform' : languageId;
    const hclBlocks = blocksFromHcl(text, hclLanguageId);
    if (hclBlocks.length > 0) {
      return limitBlockDepth(hclBlocks, options.maxDepth);
    }
  }

  let symbols: readonly SymbolLike[] = [];
  if (Object.prototype.hasOwnProperty.call(options, 'symbols')) {
    symbols = options.symbols ?? [];
  } else if (options.executeCommand && document.uri !== undefined) {
    symbols = await loadDocumentSymbols(options.executeCommand, document.uri);
  }

  if (symbols.length > 0) {
    return limitBlockDepth(blocksFromSymbols(symbols, text, languageId), options.maxDepth);
  }

  return [];
}

/**
 * Drop blocks nested deeper than `maxDepth` levels (1 = top level only).
 * Depth is counted from the kept tree, not `block.depth`, so a skipped
 * wrapper symbol never costs a level. 0, negative or undefined = no limit.
 * Returns new arrays; the input tree is not mutated.
 */
export function limitBlockDepth(blocks: readonly Block[], maxDepth: number | undefined): Block[] {
  if (maxDepth === undefined || !Number.isFinite(maxDepth) || maxDepth <= 0) {
    return [...blocks];
  }
  const prune = (list: readonly Block[], level: number): Block[] =>
    list.map((block) => ({
      ...block,
      children: level >= maxDepth ? [] : prune(block.children, level + 1),
    }));
  return prune(blocks, 1);
}

export async function loadDocumentSymbols(
  executeCommand: (command: string, ...args: unknown[]) => PromiseLike<unknown>,
  uri: unknown,
): Promise<SymbolLike[]> {
  try {
    const result = await executeCommand(DOCUMENT_SYMBOL_COMMAND, uri);
    if (!Array.isArray(result)) {
      return [];
    }
    return result as SymbolLike[];
  } catch {
    return [];
  }
}

export function blocksFromSymbols(
  symbols: readonly SymbolLike[],
  text: string,
  languageId: string,
): Block[] {
  const tree = normalizeSymbols(symbols);
  return convertList(tree, text, languageId, '', 0);
}

export function flattenBlocks(blocks: readonly Block[]): Block[] {
  const out: Block[] = [];
  const walk = (block: Block): void => {
    out.push(block);
    for (const child of block.children) {
      walk(child);
    }
  };
  for (const block of blocks) {
    walk(block);
  }
  return out;
}

function normalizeSymbols(symbols: readonly SymbolLike[]): InternalSymbol[] {
  if (symbols.length === 0) {
    return [];
  }
  // Live `DocumentSymbol` instances also carry `location` (VS Code 1.149).
  // Prefer the hierarchical `children` tree whenever it is present.
  if (symbols.some(isDocumentSymbol)) {
    return (symbols as DocumentSymbolLike[]).map(fromDocumentSymbol);
  }
  if (symbols.every(isSymbolInformation)) {
    return nestFlatSymbols(symbols);
  }
  return (symbols as DocumentSymbolLike[]).map(fromDocumentSymbol);
}

function isDocumentSymbol(symbol: SymbolLike): symbol is DocumentSymbolLike {
  return Array.isArray((symbol as DocumentSymbolLike).children) && 'range' in symbol;
}

function isSymbolInformation(symbol: SymbolLike): symbol is SymbolInformationLike {
  return 'location' in symbol && !isDocumentSymbol(symbol);
}

function fromDocumentSymbol(symbol: DocumentSymbolLike): InternalSymbol {
  const { startLine, endLine } = inclusiveLineRange(symbol.range);
  const children = (symbol.children ?? []).map(fromDocumentSymbol);
  return {
    name: symbol.name,
    detail: symbol.detail,
    kind: symbol.kind,
    startLine,
    endLine,
    children,
  };
}

function nestFlatSymbols(symbols: readonly SymbolInformationLike[]): InternalSymbol[] {
  const items: InternalSymbol[] = symbols.map((symbol) => {
    const { startLine, endLine } = inclusiveLineRange(symbol.location.range);
    return {
      name: symbol.name,
      kind: symbol.kind,
      startLine,
      endLine,
      children: [],
    };
  });

  items.sort((a, b) => {
    if (a.startLine !== b.startLine) {
      return a.startLine - b.startLine;
    }
    return b.endLine - b.startLine - (a.endLine - a.startLine);
  });

  const roots: InternalSymbol[] = [];
  for (const item of items) {
    let parent: InternalSymbol | undefined;
    const visit = (nodes: InternalSymbol[]): void => {
      for (const node of nodes) {
        if (strictlyContains(node, item)) {
          parent = node;
          visit(node.children);
        }
      }
    };
    visit(roots);
    if (parent) {
      parent.children.push(item);
    } else {
      roots.push(item);
    }
  }

  sortTree(roots);
  return roots;
}

function strictlyContains(a: InternalSymbol, b: InternalSymbol): boolean {
  if (a.startLine === b.startLine && a.endLine === b.endLine) {
    return false;
  }
  return a.startLine <= b.startLine && a.endLine >= b.endLine;
}

function sortTree(nodes: InternalSymbol[]): void {
  nodes.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  for (const node of nodes) {
    sortTree(node.children);
  }
}

function convertList(
  nodes: readonly InternalSymbol[],
  text: string,
  languageId: string,
  parentPath: string,
  depth: number,
): Block[] {
  const out: Block[] = [];
  for (const node of nodes) {
    const converted = convertNode(node, text, languageId, parentPath, depth);
    out.push(...converted);
  }
  return out;
}

function convertNode(
  node: InternalSymbol,
  text: string,
  languageId: string,
  parentPath: string,
  depth: number,
): Block[] {
  const skipSelf = node.kind === SymbolKind.File || !keepSymbol(node, languageId, depth);

  if (skipSelf) {
    return convertList(node.children, text, languageId, parentPath, depth);
  }

  const path = parentPath ? `${parentPath}/${node.name}` : node.name;
  const children = convertList(node.children, text, languageId, path, depth + 1);
  const block: Block = {
    startLine: node.startLine,
    endLine: node.endLine,
    path,
    name: node.name,
    kind: KIND_NAMES[node.kind] ?? `kind-${node.kind}`,
    languageId,
    source: sliceSource(text, node.startLine, node.endLine),
    depth,
    children,
  };
  return [block];
}

function keepSymbol(node: InternalSymbol, languageId: string, depth: number): boolean {
  if (isHclLanguage(languageId) && depth > 0) {
    return isHclNestedName(node.name, node.detail);
  }
  if (BLOCK_KINDS.has(node.kind)) {
    return true;
  }
  if (MULTILINE_KINDS.has(node.kind)) {
    return node.endLine > node.startLine;
  }
  return false;
}
