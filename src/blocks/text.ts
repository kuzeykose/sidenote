import type { BlockDocument, RangeLike } from './types';

/** Convert a VS Code Range (end exclusive) into inclusive 0-based line numbers. */
export function inclusiveLineRange(range: RangeLike): { startLine: number; endLine: number } {
  const startLine = range.start.line;
  const endCharacter = range.end.character ?? 0;
  const endLine =
    endCharacter === 0 && range.end.line > startLine ? range.end.line - 1 : range.end.line;
  return { startLine, endLine: Math.max(startLine, endLine) };
}

export function sliceSource(text: string, startLine: number, endLine: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length === 0) {
    return '';
  }
  const from = Math.max(0, startLine);
  const to = Math.min(lines.length - 1, endLine);
  if (from > to) {
    return '';
  }
  return lines.slice(from, to + 1).join('\n');
}

export function fileNameOf(document: BlockDocument): string | undefined {
  const uri = document.uri;
  if (uri === undefined || uri === null) {
    return undefined;
  }
  if (typeof uri === 'string') {
    return uri;
  }
  if (typeof uri === 'object') {
    const rec = uri as { fsPath?: unknown; path?: unknown; toString?: () => string };
    if (typeof rec.fsPath === 'string') {
      return rec.fsPath;
    }
    if (typeof rec.path === 'string') {
      return rec.path;
    }
    if (typeof rec.toString === 'function') {
      return rec.toString();
    }
  }
  return undefined;
}
