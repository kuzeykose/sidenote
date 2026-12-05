import type { Block } from './types';
import { sliceSource } from './text';

/**
 * Top-level Terraform/HCL constructs that get a margin bracket.
 * Inner attribute objects (`tags = { ... }`) are not HCL blocks.
 */
const TOP_LEVEL_TYPES = new Set([
  'resource',
  'data',
  'module',
  'variable',
  'output',
  'locals',
  'terraform',
  'provider',
  'moved',
  'import',
  'check',
  'ephemeral',
]);

/**
 * Nested blocks worth a lane of their own. Matches Screen 2 (`dynamic
 * "ingress"` / `egress`) and skips noise like `rule { }` / `content { }`.
 */
const NESTED_TYPES = new Set(['dynamic', 'ingress', 'egress']);

interface HclBlock {
  type: string;
  labels: string[];
  startLine: number;
  endLine: number;
  children: HclBlock[];
}

export function isHclLanguage(languageId: string, fileName?: string): boolean {
  const id = languageId.toLowerCase();
  if (id === 'terraform' || id === 'terraform-vars' || id === 'hcl' || id === 'tf') {
    return true;
  }
  if (fileName && /\.(tf|tfvars|hcl)$/i.test(fileName)) {
    return true;
  }
  return false;
}

export function isHclNestedName(name: string, detail?: string): boolean {
  const hay = `${name} ${detail ?? ''}`.toLowerCase();
  if (/\bdynamic\b/.test(hay)) {
    return true;
  }
  const bare = name.replace(/['"]/g, '').trim().toLowerCase();
  return bare === 'ingress' || bare === 'egress' || bare.startsWith('ingress.') || bare.startsWith('egress.');
}

export function blocksFromHcl(text: string, languageId: string): Block[] {
  return toBlocks(parseHcl(text), text, languageId, '', 0);
}

function parseHcl(text: string): HclBlock[] {
  const scanner = createScanner(text);
  return scanner.parseBlockList(false);
}

function toBlocks(
  nodes: readonly HclBlock[],
  text: string,
  languageId: string,
  parentPath: string,
  depth: number,
): Block[] {
  const allowed = depth === 0 ? TOP_LEVEL_TYPES : NESTED_TYPES;
  const out: Block[] = [];

  for (const node of nodes) {
    if (!allowed.has(node.type)) {
      continue;
    }
    const name = [node.type, ...node.labels].join('.');
    const path = parentPath ? `${parentPath}/${name}` : name;
    const children = toBlocks(node.children, text, languageId, path, depth + 1);
    out.push({
      startLine: node.startLine,
      endLine: node.endLine,
      path,
      name,
      kind: node.type,
      languageId,
      source: sliceSource(text, node.startLine, node.endLine),
      depth,
      children,
    });
  }

  return out;
}

interface Snapshot {
  i: number;
  line: number;
}

function createScanner(text: string) {
  let i = 0;
  let line = 0;
  const n = text.length;

  function peek(offset = 0): string {
    const at = i + offset;
    return at < n ? text[at] : '';
  }

  function advance(count = 1): void {
    for (let step = 0; step < count && i < n; step++) {
      const ch = text[i];
      if (ch === '\n') {
        line += 1;
      } else if (ch === '\r' && text[i + 1] !== '\n') {
        line += 1;
      }
      i += 1;
    }
  }

  function snapshot(): Snapshot {
    return { i, line };
  }

  function restore(saved: Snapshot): void {
    i = saved.i;
    line = saved.line;
  }

  function skipTrivia(): void {
    while (i < n) {
      const ch = peek();
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        advance();
        continue;
      }
      if (ch === '#') {
        skipLineComment();
        continue;
      }
      if (ch === '/' && peek(1) === '/') {
        skipLineComment();
        continue;
      }
      if (ch === '/' && peek(1) === '*') {
        skipBlockComment();
        continue;
      }
      break;
    }
  }

  function skipLineComment(): void {
    while (i < n && peek() !== '\n' && peek() !== '\r') {
      advance();
    }
  }

  function skipBlockComment(): void {
    advance(2);
    while (i < n && !(peek() === '*' && peek(1) === '/')) {
      advance();
    }
    if (i < n) {
      advance(2);
    }
  }

  function skipString(): void {
    const quote = peek();
    advance();
    while (i < n) {
      const ch = peek();
      if (ch === '\\') {
        advance(2);
        continue;
      }
      if (ch === quote) {
        advance();
        return;
      }
      if (ch === '\n' || ch === '\r') {
        return;
      }
      advance();
    }
  }

  function parseString(): string {
    const start = i;
    skipString();
    const raw = text.slice(start, i);
    if (raw.length >= 2) {
      return raw.slice(1, -1);
    }
    return raw;
  }

  function isIdentStart(ch: string): boolean {
    return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
  }

  function isIdentPart(ch: string): boolean {
    return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '_' || ch === '-';
  }

  function tryParseIdent(): string | undefined {
    if (!isIdentStart(peek())) {
      return undefined;
    }
    const start = i;
    advance();
    while (isIdentPart(peek())) {
      advance();
    }
    return text.slice(start, i);
  }

  function skipBalancedBrace(): void {
    if (peek() !== '{') {
      return;
    }
    let depth = 0;
    while (i < n) {
      skipTrivia();
      const ch = peek();
      if (ch === '') {
        return;
      }
      if (ch === '"' || ch === "'") {
        skipString();
        continue;
      }
      if (ch === '{') {
        depth += 1;
        advance();
        continue;
      }
      if (ch === '}') {
        depth -= 1;
        advance();
        if (depth === 0) {
          return;
        }
        continue;
      }
      advance();
    }
  }

  function tryParseBlock(): HclBlock | undefined {
    skipTrivia();
    const start = snapshot();
    const typeLine = line;
    const type = tryParseIdent();
    if (!type) {
      return undefined;
    }

    skipTrivia();
    const labels: string[] = [];
    while (peek() === '"') {
      labels.push(parseString());
      skipTrivia();
    }

    if (peek() === '{') {
      advance();
      const children = parseBlockList(true);
      skipTrivia();
      const endLine = line;
      if (peek() === '}') {
        advance();
      }
      return { type, labels, startLine: typeLine, endLine, children };
    }

    restore(start);
    return undefined;
  }

  function parseBlockList(inside: boolean): HclBlock[] {
    const blocks: HclBlock[] = [];
    while (i < n) {
      skipTrivia();
      if (i >= n) {
        break;
      }
      if (inside && peek() === '}') {
        break;
      }

      const block = tryParseBlock();
      if (block) {
        blocks.push(block);
        continue;
      }

      const ch = peek();
      if (ch === '}') {
        if (inside) {
          break;
        }
        advance();
        continue;
      }
      if (ch === '"' || ch === "'") {
        skipString();
        continue;
      }
      if (ch === '{') {
        skipBalancedBrace();
        continue;
      }
      if (tryParseIdent()) {
        continue;
      }
      advance();
    }
    return blocks;
  }

  return { parseBlockList };
}
