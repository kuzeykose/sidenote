import { SymbolKind, type SymbolInformationLike } from '../../../src/blocks/types';

/**
 * Editor-free block outline for the language server.
 *
 * The VS Code extension asks VS Code for document symbols, which come from
 * whatever language extensions are installed. A language server can't ask
 * the other servers for theirs, so this prototype finds blocks itself with
 * a small line-based heuristic:
 *
 * - Python-style files: `def` / `class`, ended by indentation.
 * - Brace languages (TS/JS, Go, Rust, Java, C/C++, C#, Kotlin, Swift, PHP…):
 *   a definition line followed by a `{ … }` body, matched by counting braces.
 * - Terraform/HCL never reaches this file: `findBlocks` parses it in-process.
 *
 * It returns flat `SymbolInformation`-style entries; `findBlocks` nests them
 * by range. A real version should use tree-sitter instead.
 */

type Family = 'python' | 'brace' | 'none';

const PYTHON_EXTENSIONS = new Set(['py', 'pyi', 'pyw']);
const BRACE_EXTENSIONS = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs',
  'go', 'rs', 'java', 'kt', 'kts', 'swift', 'scala', 'dart',
  'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx', 'cs', 'php',
]);
const PYTHON_LANGUAGE_IDS = new Set(['python']);
const BRACE_LANGUAGE_IDS = new Set([
  'typescript', 'typescriptreact', 'tsx', 'javascript', 'javascriptreact', 'jsx',
  'go', 'rust', 'java', 'kotlin', 'swift', 'scala', 'dart',
  'c', 'cpp', 'c++', 'csharp', 'c#', 'php',
]);

const CONTROL_WORDS = new Set([
  'if', 'else', 'for', 'foreach', 'while', 'do', 'switch', 'case', 'catch', 'try',
  'finally', 'return', 'new', 'await', 'yield', 'throw', 'typeof', 'sizeof', 'match',
  'loop', 'select', 'defer', 'go', 'with', 'using', 'lock', 'synchronized', 'unsafe',
  'function', 'constructor', 'super', 'this', 'else if',
]);

const CONTAINER_KINDS: Record<string, number> = {
  class: SymbolKind.Class,
  interface: SymbolKind.Interface,
  trait: SymbolKind.Interface,
  protocol: SymbolKind.Interface,
  enum: SymbolKind.Enum,
  struct: SymbolKind.Struct,
  record: SymbolKind.Struct,
  union: SymbolKind.Struct,
  impl: SymbolKind.Class,
  extension: SymbolKind.Class,
  object: SymbolKind.Object,
  namespace: SymbolKind.Namespace,
  module: SymbolKind.Module,
  mod: SymbolKind.Module,
};

const MODIFIERS =
  '(?:(?:export|default|declare|abstract|public|private|protected|internal|static|final|sealed|open|data|partial|inline|pub(?:\\([^)]*\\))?|async|unsafe|extern(?:\\s+"[^"]*")?|const|override|virtual|readonly|get|set|fileprivate|mutating)\\s+)*';

const CONTAINER_RE = new RegExp(
  `^${MODIFIERS}(class|interface|trait|protocol|enum|struct|record|union|impl|extension|object|namespace|module|mod)\\b\\s*(?:<[^>]*>\\s*)?([A-Za-z_$][\\w$.:]*)?`,
);
const FUNCTION_RE = new RegExp(
  `^${MODIFIERS}(?:function\\*?|fn|func|fun|def)\\s*(?:\\([^)]*\\)\\s*)?([A-Za-z_$][\\w$]*)`,
);
const ARROW_RE = new RegExp(
  `^${MODIFIERS}(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:function\\b|(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=>)`,
);
// `name(args) {`, `Type name(args) {`, `public async name(args): T {`, `fun x() = …` excluded.
const METHOD_RE = new RegExp(
  `^${MODIFIERS}(?:[\\w<>\\[\\],.?*&:]+\\s+)*?([A-Za-z_$~][\\w$]*)\\s*(?:<[^>]*>)?\\s*\\(([^;]*)\\)\\s*(?:const\\s*)?(?:->\\s*[^{]+|:\\s*[^{;=]+|throws\\s+[\\w.,\\s]+)?\\s*\\{?\\s*$`,
);
const PYTHON_DEF_RE = /^(\s*)(?:async\s+def|def|class)\s+([A-Za-z_]\w*)/;

export function outlineFamily(languageId: string, uri?: string): Family {
  const ext = extensionOf(uri);
  if (ext && PYTHON_EXTENSIONS.has(ext)) return 'python';
  if (ext && BRACE_EXTENSIONS.has(ext)) return 'brace';
  const id = languageId.toLowerCase();
  if (PYTHON_LANGUAGE_IDS.has(id)) return 'python';
  if (BRACE_LANGUAGE_IDS.has(id)) return 'brace';
  return 'none';
}

export function outlineSymbols(text: string, languageId: string, uri?: string): SymbolInformationLike[] {
  const family = outlineFamily(languageId, uri);
  const lines = text.split(/\r?\n/);
  if (family === 'python') return pythonOutline(lines);
  if (family === 'brace') return braceOutline(lines, extensionOf(uri) === 'rs' || languageId.toLowerCase() === 'rust');
  return [];
}

function extensionOf(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  const clean = uri.split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  const slash = clean.lastIndexOf('/');
  if (dot < 0 || dot < slash) return undefined;
  return clean.slice(dot + 1).toLowerCase();
}

function symbol(name: string, kind: number, startLine: number, endLine: number, lines: string[]): SymbolInformationLike {
  return {
    name,
    kind,
    location: {
      range: {
        start: { line: startLine, character: 0 },
        // Non-zero end character so `inclusiveLineRange` keeps `endLine`.
        end: { line: endLine, character: Math.max(1, lines[endLine]?.length ?? 1) },
      },
    },
  };
}

function pythonOutline(lines: string[]): SymbolInformationLike[] {
  const out: SymbolInformationLike[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = PYTHON_DEF_RE.exec(lines[i]);
    if (!match) continue;
    const indent = match[1].length;
    let end = i;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim().length === 0) continue;
      const lead = line.length - line.trimStart().length;
      if (lead <= indent) break;
      end = j;
    }
    if (end === i) continue;
    const isClass = /\bclass\s/.test(lines[i]);
    const kind = isClass ? SymbolKind.Class : indent > 0 ? SymbolKind.Method : SymbolKind.Function;
    out.push(symbol(match[2], kind, i, end, lines));
  }
  return out;
}

/**
 * `rust` turns off single-quote strings: `'a` is a lifetime there, and only a
 * short `'x'` / `'\n'` is a character literal.
 */
function braceOutline(lines: string[], rust: boolean): SymbolInformationLike[] {
  const out: SymbolInformationLike[] = [];
  for (let i = 0; i < lines.length; i++) {
    const def = matchDefinition(lines[i]);
    if (!def) continue;
    const open = findOpeningBrace(lines, i, rust);
    if (open === undefined) continue;
    const end = findClosingLine(lines, open.line, open.column, rust);
    if (end === undefined || end <= i) continue;
    out.push(symbol(def.name, def.kind, i, end, lines));
  }
  return out;
}

function matchDefinition(raw: string): { name: string; kind: number } | undefined {
  const line = raw.trim();
  if (line.length === 0 || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*') || line.startsWith('#')) {
    return undefined;
  }
  if (line.startsWith('@')) return undefined; // decorators / annotations

  const container = CONTAINER_RE.exec(line);
  if (container) {
    const keyword = container[1];
    const name = container[2] ?? keyword;
    return { name, kind: CONTAINER_KINDS[keyword] ?? SymbolKind.Class };
  }

  const fn = FUNCTION_RE.exec(line);
  if (fn) return { name: fn[1], kind: SymbolKind.Function };

  const arrow = ARROW_RE.exec(line);
  if (arrow) return { name: arrow[1], kind: SymbolKind.Function };

  const method = METHOD_RE.exec(line);
  if (method) {
    const name = method[1];
    if (CONTROL_WORDS.has(name)) return undefined;
    // A bare call like `foo(bar) {` with no modifier/type looks the same; keep it,
    // the brace body check below drops plain calls that never open a block.
    return { name, kind: SymbolKind.Method };
  }
  return undefined;
}

/** The `{` that opens the body: on the definition line or within the next two lines. */
function findOpeningBrace(
  lines: string[],
  start: number,
  rust: boolean,
): { line: number; column: number } | undefined {
  for (let i = start; i < Math.min(lines.length, start + 3); i++) {
    const code = stripLine(lines[i], false, rust).code;
    if (i > start && /;\s*$/.test(code)) return undefined;
    const column = code.indexOf('{');
    if (column >= 0) return { line: i, column };
    if (i === start && /;\s*$/.test(code)) return undefined;
  }
  return undefined;
}

function findClosingLine(lines: string[], line: number, column: number, rust: boolean): number | undefined {
  let depth = 0;
  let inBlockComment = false;
  for (let i = line; i < lines.length; i++) {
    const { code, blockComment } = stripLine(lines[i], inBlockComment, rust);
    inBlockComment = blockComment;
    const startAt = i === line ? column : 0;
    for (let c = startAt; c < code.length; c++) {
      const ch = code[c];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return undefined;
}

/** Blank out string contents and comments so braces inside them don't count. */
function stripLine(
  line: string,
  inBlockComment: boolean,
  rust = false,
): { code: string; blockComment: boolean } {
  let out = '';
  let quote: string | undefined;
  let block = inBlockComment;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (block) {
      if (ch === '*' && next === '/') {
        block = false;
        i++;
      }
      out += ' ';
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        out += '  ';
        i++;
        continue;
      }
      if (ch === quote) quote = undefined;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      block = true;
      out += ' ';
      i++;
      continue;
    }
    if (ch === "'" && rust) {
      const literal = /^'(?:\\.[^']{0,6}|[^'\\])'/.exec(line.slice(i));
      if (literal) {
        out += ' '.repeat(literal[0].length);
        i += literal[0].length - 1;
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return { code: out, blockComment: block };
}
