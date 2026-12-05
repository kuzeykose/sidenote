import * as vscode from 'vscode';
import {
  buildLineSvg,
  buildLineUnicode,
  planLineDrawings,
  svgDataUri,
  type SpikeVisual,
} from './bracketSvg';
import {
  SPIKE_COPY_COMMAND,
  SPIKE_REGENERATE_COMMAND,
  buildHoverMarkdown,
} from './hover';
import type { SpikeLayoutResult } from './spikeLayout';
import { locateSpikeBlocks, type LocatedSpikeBlock } from './spikeFixture';

let marginType: vscode.TextEditorDecorationType | undefined;
let washType: vscode.TextEditorDecorationType | undefined;
let inlayProvider: vscode.Disposable | undefined;

/** Architecture stub from #1. The shipping renderer is #11. */
export function renderDecorations(_editor: unknown, _blocks: unknown[]): void {}

export function clearSpikeDecorations(editor?: vscode.TextEditor): void {
  inlayProvider?.dispose();
  inlayProvider = undefined;
  if (!editor) {
    return;
  }
  if (marginType) {
    editor.setDecorations(marginType, []);
  }
  if (washType) {
    editor.setDecorations(washType, []);
  }
}

export function applySvgDecorations(
  editor: vscode.TextEditor,
  layout: SpikeLayoutResult,
  blocks: readonly LocatedSpikeBlock[],
  visual: SpikeVisual,
  characterWidthPx: number,
  lineHeightPx: number,
  activeBlockId: string | undefined,
  tabSize: number,
): number {
  ensureTypes();
  clearInlays();

  const lineChars = charsFor(editor.document, tabSize);
  const models = planLineDrawings(
    layout,
    lineChars,
    characterWidthPx,
    lineHeightPx,
    visual,
    activeBlockId,
  );

  const byId = new Map(blocks.map((block) => [block.id, block]));
  const options: vscode.DecorationOptions[] = models.map((model) => {
    const svg = buildLineSvg(model, activeBlockId);
    const hoverBlock = model.hoverBlockId ? byId.get(model.hoverBlockId) : undefined;
    return {
      range: endOfLineRange(editor.document, model.line),
      hoverMessage: hoverBlock
        ? decorationHover(hoverBlock, layout.stage !== 'bracket-only')
        : undefined,
      renderOptions: {
        after: {
          contentIconPath: vscode.Uri.parse(svgDataUri(svg)),
          width: `${model.width}px`,
          height: `${model.height}px`,
          margin: '0 0 0 0',
        },
      },
    };
  });

  editor.setDecorations(marginType!, options);
  applyWash(editor, layout, activeBlockId);
  return options.length;
}

export function applyUnicodeDecorations(
  editor: vscode.TextEditor,
  layout: SpikeLayoutResult,
  blocks: readonly LocatedSpikeBlock[],
  characterWidthPx: number,
  lineHeightPx: number,
  tabSize: number,
): number {
  ensureTypes();
  clearInlays();

  const lineChars = charsFor(editor.document, tabSize);
  const models = planLineDrawings(
    layout,
    lineChars,
    characterWidthPx,
    lineHeightPx,
    'fresh',
    undefined,
  );
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const options: vscode.DecorationOptions[] = models.map((model) => {
    const hoverBlock = model.hoverBlockId ? byId.get(model.hoverBlockId) : undefined;
    return {
      range: endOfLineRange(editor.document, model.line),
      hoverMessage: hoverBlock
        ? decorationHover(hoverBlock, layout.stage !== 'bracket-only')
        : undefined,
      renderOptions: {
        after: {
          contentText: buildLineUnicode(model, characterWidthPx, layout.stage !== 'bracket-only'),
          color: '#707070',
          fontStyle: 'italic',
          margin: '0 0 0 10px',
        },
      },
    };
  });

  editor.setDecorations(marginType!, options);
  if (washType) {
    editor.setDecorations(washType, []);
  }
  return options.length;
}

export function applyInlayHints(
  editor: vscode.TextEditor,
  blocks: readonly LocatedSpikeBlock[],
): number {
  ensureTypes();
  if (marginType) {
    editor.setDecorations(marginType, []);
  }
  if (washType) {
    editor.setDecorations(washType, []);
  }
  clearInlays();

  const uri = editor.document.uri.toString();
  inlayProvider = vscode.languages.registerInlayHintsProvider(
    { scheme: editor.document.uri.scheme },
    {
      provideInlayHints(document) {
        if (document.uri.toString() !== uri) {
          return [];
        }
        return blocks.map((block) => {
          const line = document.lineAt(block.startLine);
          const hint = new vscode.InlayHint(
            new vscode.Position(block.startLine, line.text.length),
            ` ${block.summary}`,
            vscode.InlayHintKind.Type,
          );
          hint.paddingLeft = true;
          hint.tooltip = block.detail;
          return hint;
        });
      },
    },
  );
  return blocks.length;
}

export function blocksFromDocument(
  document: vscode.TextDocument,
  tabSize: number,
): LocatedSpikeBlock[] {
  return locateSpikeBlocks(document.getText(), undefined, tabSize);
}

function ensureTypes(): void {
  marginType ??= vscode.window.createTextEditorDecorationType({
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  washType ??= vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(255, 255, 255, 0.02)',
  });
}

function applyWash(
  editor: vscode.TextEditor,
  layout: SpikeLayoutResult,
  activeBlockId: string | undefined,
): void {
  if (!washType) {
    return;
  }
  const active = layout.blocks.find((block) => block.id === activeBlockId);
  if (!active) {
    editor.setDecorations(washType, []);
    return;
  }
  editor.setDecorations(washType, [
    {
      range: new vscode.Range(active.startLine, 0, active.endLine, Number.MAX_SAFE_INTEGER),
    },
  ]);
}

function decorationHover(
  block: LocatedSpikeBlock,
  showActions: boolean,
): vscode.MarkdownString {
  const md = new vscode.MarkdownString(
    buildHoverMarkdown({
      summary: block.summary,
      detail: block.detail,
      showActions,
      blockId: block.id,
    }),
    true,
  );
  md.isTrusted = {
    enabledCommands: [SPIKE_COPY_COMMAND, SPIKE_REGENERATE_COMMAND],
  };
  return md;
}

function endOfLineRange(document: vscode.TextDocument, line: number): vscode.Range {
  const textLine = document.lineAt(line);
  const end = textLine.range.end;
  if (end.character === 0) {
    return new vscode.Range(end, end);
  }
  return new vscode.Range(end.translate(0, -1), end);
}

function charsFor(document: vscode.TextDocument, tabSize: number): number[] {
  const counts: number[] = [];
  for (let line = 0; line < document.lineCount; line++) {
    const text = document.lineAt(line).text;
    let count = 0;
    for (const char of text) {
      count += char === '\t' ? tabSize - (count % tabSize) : 1;
    }
    counts.push(count);
  }
  return counts;
}

function clearInlays(): void {
  inlayProvider?.dispose();
  inlayProvider = undefined;
}
