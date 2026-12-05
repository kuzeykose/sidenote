import { createHash, type Hash } from 'node:crypto';
import type { Block } from './types';

/**
 * Fields of {@link Block} that participate in the cache / stale-check hash.
 *
 * `fileKey` is not on {@link Block} (extraction in #6 is document-local).
 * Pass the document URI when the cache is workspace-scoped (#8) so two
 * identical blocks in different files do not share an entry.
 */
export type HashableBlock = Pick<Block, 'source' | 'languageId' | 'path'> & {
  /**
   * Stable document identity, typically `uri.toString()` or `fsPath`.
   * Empty / omitted means content identity only.
   */
  fileKey?: string;
};

/**
 * SHA-256 hex digest of a block for cache lookup (#8) and stale checks (#15).
 *
 * **Hashed (length-prefixed UTF-8 fields, in order):**
 * 1. `languageId` — the same text in another language is a different block
 * 2. `path` — structural identity for this pass (`resource.aws_s3_bucket.deploys`)
 * 3. `fileKey` — document identity; see cache keying below
 * 4. `source` — raw extracted text (no whitespace folding)
 *
 * **Not hashed:**
 * - `startLine` / `endLine` — a line inserted *above* a block must not
 *   invalidate its cache entry. In S6 the bucket goes stale because a line
 *   was **added inside** the block, not because it moved.
 * - `children` — a parent's `source` already contains nested text, so a
 *   child edit changes the parent hash. Siblings have disjoint sources, so
 *   an edit to one sibling leaves the others unchanged (#15).
 * - `name` / `kind` / `depth` — recoverable from `path` + `source`
 *
 * **Cache keying:** #8 persists `hash → description` in workspace storage,
 * not per-file storage. Callers should set `fileKey` so identical source in
 * two files can be distinguished. Without `fileKey`, those blocks share a
 * hash (content identity only).
 *
 * **Parent vs child:** hashing the full `source` means a parent goes stale
 * when a child changes. That matches “this extent’s text changed.” Issue #7
 * does not specify this; the choice is the one that keeps sibling hashes
 * independent for #15.
 *
 * **Whitespace:** hashed as-is. Whether whitespace-only edits should count
 * as stale is out of scope (#7 open questions).
 *
 * Pure Node `crypto`. No VS Code APIs.
 */
export function hashBlock(block: HashableBlock): string {
  const hash = createHash('sha256');
  writeField(hash, block.languageId);
  writeField(hash, block.path);
  writeField(hash, block.fileKey ?? '');
  writeField(hash, block.source);
  return hash.digest('hex');
}

function writeField(hash: Hash, value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  hash.update(`${bytes.byteLength}:`);
  hash.update(bytes);
}
