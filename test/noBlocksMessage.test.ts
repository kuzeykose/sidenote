import { describe, expect, it } from 'vitest';
import { noBlocksMessage } from '../src/blocks/noBlocksMessage';

const doc = (languageId: string) => ({ getText: () => '', languageId });

describe('noBlocksMessage', () => {
  it.each(['file', 'selection'])('names the language when no blocks are found (%s)', (scope) => {
    expect(noBlocksMessage(scope, 0, doc('ocaml'))).toContain('language server for "ocaml"');
  });

  it.each(['plaintext', 'terraform'])('gives no language server hint for %s', (languageId) => {
    expect(noBlocksMessage('file', 0, doc(languageId))).toBe(
      'Sidenote: no explainable blocks in this file.',
    );
  });

  it('keeps the selection message when the file has blocks', () => {
    expect(noBlocksMessage('selection', 2, doc('ocaml'))).toBe(
      'Sidenote: no blocks intersect the selection.',
    );
  });
});
