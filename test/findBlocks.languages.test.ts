import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type DocumentSymbolLike,
  SymbolKind as K,
  findBlocks,
  flattenBlocks,
} from '../src/blocks/findBlocks';

// Symbols are hand-written to resemble each language server, not captured from one.
// [name, kind, first line, last line, children], lines counted from 1.
type Spec = [string, number, number, number, Spec[]?];

function symbol([name, kind, first, last, children = []]: Spec): DocumentSymbolLike {
  return {
    name,
    kind,
    range: { start: { line: first - 1, character: 0 }, end: { line: last - 1, character: 1 } },
    children: children.map(symbol),
  };
}

const cases: { languageId: string; file: string; symbols: Spec[]; expected: string[] }[] = [
  {
    languageId: 'haskell',
    file: 'haskell/Inventory.hs',
    symbols: [
      ['Item', K.Struct, 3, 6],
      ['restock', K.Function, 8, 11],
      ['totalQty', K.Function, 13, 14],
    ],
    expected: ['Item', 'restock', 'totalQty'],
  },
  {
    languageId: 'ocaml',
    file: 'ocaml/stack.ml',
    symbols: [
      ['Stack', K.Module, 1, 12, [
        ['empty', K.Variable, 4, 4], // one-line values are skipped
        ['push', K.Function, 6, 7],
        ['pop', K.Function, 9, 11],
      ]],
    ],
    expected: ['Stack', 'Stack/push', 'Stack/pop'],
  },
  {
    languageId: 'elixir',
    file: 'elixir/counter.ex',
    symbols: [
      ['Counter', K.Module, 1, 16, [
        ['start_link/1', K.Function, 4, 6],
        ['init/1', K.Function, 9, 9],
        ['handle_call/3', K.Function, 12, 14],
      ]],
    ],
    expected: ['Counter', 'Counter/start_link/1', 'Counter/init/1', 'Counter/handle_call/3'],
  },
  {
    languageId: 'rust',
    file: 'rust/shapes.rs',
    symbols: [
      ['Area', K.Interface, 1, 3, [['area', K.Method, 2, 2]]],
      ['Rect', K.Struct, 5, 8, [['w', K.Field, 6, 6], ['h', K.Field, 7, 7]]],
      ['impl Area for Rect', K.Object, 10, 14, [['area', K.Method, 11, 13]]],
      ['largest', K.Function, 16, 18],
    ],
    expected: ['Area', 'Area/area', 'Rect', 'impl Area for Rect', 'impl Area for Rect/area', 'largest'],
  },
  {
    languageId: 'go',
    file: 'go/queue.go',
    symbols: [
      ['Queue', K.Struct, 3, 5, [['items', K.Field, 4, 4]]],
      ['(*Queue).Push', K.Method, 7, 9],
      ['(*Queue).Pop', K.Method, 11, 18],
    ],
    expected: ['Queue', '(*Queue).Push', '(*Queue).Pop'],
  },
];

describe('findBlocks across languages', () => {
  it.each(cases)('$languageId', async ({ languageId, file, symbols, expected }) => {
    const text = readFileSync(fileURLToPath(new URL(`../fixtures/${file}`, import.meta.url)), 'utf8');
    const blocks = flattenBlocks(
      await findBlocks({ getText: () => text, languageId }, { symbols: symbols.map(symbol) }),
    );

    expect(blocks.map((block) => block.path)).toEqual(expected);
    for (const block of blocks) {
      // Catches wrong line numbers: each block must contain its own name.
      const name = block.name.replace(/\/\d+$|^\(\*\w+\)\./g, '');
      expect(block.source).toContain(name);
    }
  });

  it.each(cases)('$languageId without a symbol provider finds nothing', async ({ languageId }) => {
    expect(await findBlocks({ getText: () => 'x', languageId }, { symbols: [] })).toEqual([]);
  });
});
