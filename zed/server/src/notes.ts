import { findBlocks, flattenBlocks, type Block } from '../../../src/blocks/findBlocks';
import { hashBlock } from '../../../src/blocks/hash';
import type { CachedDescription } from '../../../src/cache/store';
import { outlineSymbols } from './outline';

/** One sidenote to draw: where it goes and what it says. */
export type Note = {
  /** 0-based line of the block's first line. */
  line: number;
  /** UTF-16 length of that line: the hint sits at its end. */
  character: number;
  /** Last line of the block (for code lens ranges). */
  endLine: number;
  path: string;
  label: string;
  detail: string;
  /** The block changed since it was explained; label is the last known one. */
  stale: boolean;
};

export type LastKnown = Map<string, CachedDescription>;

export type DocumentInput = {
  uri: string;
  languageId: string;
  text: string;
};

/** Same block finding as the VS Code extension, with the outline heuristic in place of document symbols. */
export async function blocksFor(doc: DocumentInput, maxDepth: number): Promise<Block[]> {
  return findBlocks(
    { getText: () => doc.text, languageId: doc.languageId, uri: doc.uri },
    { symbols: outlineSymbols(doc.text, doc.languageId, doc.uri), maxDepth },
  );
}

/** The cache hash for a block. Must match `describeUncachedBlocks` (fileKey = document URI). */
export function blockHash(block: Block, uri: string): string {
  return hashBlock({ source: block.source, languageId: block.languageId, path: block.path, fileKey: uri });
}

/**
 * Notes for the document as it reads now. Never calls a provider: a block
 * whose source still hashes to a cached entry is fresh; a block that was
 * explained before but has since changed shows its last label as stale; any
 * other block shows nothing until the user asks again.
 */
export async function computeNotes(input: {
  doc: DocumentInput;
  maxDepth: number;
  lookup: (hash: string) => CachedDescription | undefined;
  lastKnown?: LastKnown;
}): Promise<Note[]> {
  const lines = input.doc.text.split(/\r?\n/);
  const blocks = flattenBlocks(await blocksFor(input.doc, input.maxDepth));
  const notes: Note[] = [];
  for (const block of blocks) {
    const cached = input.lookup(blockHash(block, input.doc.uri));
    const previous = cached ? undefined : input.lastKnown?.get(block.path);
    const description = cached ?? previous;
    if (!description || description.label.trim().length === 0) continue;
    notes.push({
      line: block.startLine,
      character: lines[block.startLine]?.length ?? 0,
      endLine: block.endLine,
      path: block.path,
      label: description.label.trim(),
      detail: description.detail.trim(),
      stale: cached === undefined,
    });
  }
  return notes;
}

export function hintLabel(note: Note): string {
  return note.stale ? `${note.label} (outdated)` : note.label;
}

export function hintTooltip(note: Note): string {
  if (note.stale) {
    return 'Code changed since this was explained. Run "Sidenote: Add sidenotes to this file" to refresh it.';
  }
  return note.detail.length > 0 ? note.detail : note.label;
}
