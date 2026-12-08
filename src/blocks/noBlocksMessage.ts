import { isHclLanguage } from './hcl';
import { fileNameOf } from './text';
import type { BlockDocument } from './types';

/**
 * What to tell the user when there is nothing to explain. A file with no blocks
 * at all usually means the editor has no symbol provider for its language.
 */
export function noBlocksMessage(
  scope: string,
  blockCount: number,
  document: BlockDocument,
): string {
  if (scope === 'selection' && blockCount > 0) {
    return 'Sidenote: no blocks intersect the selection.';
  }
  const message = 'Sidenote: no explainable blocks in this file.';
  const languageId = document.languageId ?? '';
  // HCL is parsed by Sidenote, and plain text has no language server to install.
  if (
    blockCount > 0 ||
    languageId === '' ||
    languageId === 'plaintext' ||
    isHclLanguage(languageId, fileNameOf(document))
  ) {
    return message;
  }
  return `${message} Check that the language extension and language server for "${languageId}" are installed and running. The Outline view should list this file's symbols.`;
}
