import * as vscode from 'vscode';
import {
  buildLineSvg,
  buildLineUnicode,
  planLineDrawings,
  svgDataUri,
  type SpikeVisual,
} from './bracketSvg';
import {
  COPY_COMMAND,
  REGENERATE_COMMAND,
  buildHoverMarkdown,
} from './hover';
import { LAYOUT, type LayoutStage } from './layout';
import {
  editorLineHeightPx,
  estimatedCharWidthPx,
  visibleCharCount,
} from './labels';
import {
  asExplanationMap,
  innermostBlockId,
  layoutMargin,
  type ExplanationMap,
  type MarginLayout,
  type RenderBlock,
} from './margin';
import type { SpikeLayoutResult } from './spikeLayout';
import { locateSpikeBlocks, type LocatedSpikeBlock } from './spikeFixture';

export interface RenderDecorationsInput {
  /**
   * Extents to draw. Typically `findBlocks` output. Blocks without an
   * explanation are skipped. Nested depth is recomputed among explained
   * extents only.
   */
  blocks: readonly RenderBlock[];
  /** Margin text keyed by `Block.path` or `BlockExtent.id`. */
  explanations: ExplanationMap;
  /**
   * Editor pane width in CSS pixels. The public API cannot measure this
   * (microsoft/vscode#211579). Defaults to the 830px notes mock.
   */
  editorWidthPx?: number;
  characterWidthPx?: number;
  gutterPx?: number;
  rightPadPx?: number;
  /** Override the measured longest line (tests / notes-table fixtures). */
  longestLineChars?: number;
  /**
   * `loading` draws dotted brackets and skeleton bars (#14). Default `fresh`.
   * Cached / already-fresh blocks in a mixed file are an Open question;
   * Explain shows loading for the in-flight request as a whole.
   */
  visual?: SpikeVisual;
}

export interface RenderDecorationsResult {
  stage: LayoutStage;
  nestedLanes: boolean;
  decorationCount: number;
  activeBlockId: string | undefined;
  explainedCount: number;
  spacePx: number;
  nestedFullNeedPx: number;
  labelMaxLines: 0 | 1 | 2;
  /** Cached hover markdown keyed by block id / path. No provider calls. */
  hovers: Readonly<Record<string, string>>;
  visual: SpikeVisual;
}

interface MarginSession {
  input: RenderDecorationsInput;
}

let marginType: vscode.TextEditorDecorationType | undefined;
let washType: vscode.TextEditorDecorationType | undefined;
let inlayProvider: vscode.Disposable | undefined;
let rendererRegistered = false;
let redrawTimer: ReturnType<typeof setTimeout> | undefined;
let lastResult: RenderDecorationsResult | undefined;

const sessions = new Map<string, MarginSession>();

const REDRAW_DEBOUNCE_MS = 32;

/**
 * Draw Layout A for explained blocks. Re-render on later caret / visible /
 * config events does not call an LLM or Explain.
 */
export function renderDecorations(
  editor: vscode.TextEditor,
  input: RenderDecorationsInput,
): RenderDecorationsResult {
  sessions.set(editor.document.uri.toString(), { input: { ...input } });
  return drawMargin(editor, input);
}

export function clearDecorations(editor?: vscode.TextEditor): void {
  const target = editor ?? vscode.window.activeTextEditor;
  if (target) {
    sessions.delete(target.document.uri.toString());
    if (marginType) {
      target.setDecorations(marginType, []);
    }
    if (washType) {
      target.setDecorations(washType, []);
    }
  }
  lastResult = undefined;
}

export function lastMarginRender(): RenderDecorationsResult | undefined {
  return lastResult;
}

export function registerRenderer(context: vscode.ExtensionContext): void {
  if (rendererRegistered) {
    return;
  }
  rendererRegistered = true;
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((event) => {
      scheduleRedraw(event.textEditor);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      scheduleRedraw(event.textEditor);
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) {
        scheduleRedraw(editor);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        !event.affectsConfiguration('editor.fontSize') &&
        !event.affectsConfiguration('editor.fontFamily') &&
        !event.affectsConfiguration('editor.lineHeight') &&
        !event.affectsConfiguration('editor.tabSize')
      ) {
        return;
      }
      for (const editor of vscode.window.visibleTextEditors) {
        scheduleRedraw(editor);
      }
    }),
    {
      dispose() {
        if (redrawTimer !== undefined) {
          clearTimeout(redrawTimer);
          redrawTimer = undefined;
        }
        rendererRegistered = false;
      },
    },
  );
}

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
  const byId = new Map(blocks.map((block) => [block.id, block]));
  return applyMarginSvg(
    editor,
    layout,
    visual,
    characterWidthPx,
    lineHeightPx,
    activeBlockId,
    tabSize,
    (blockId) => {
      const hoverBlock = byId.get(blockId);
      if (!hoverBlock) {
        return undefined;
      }
      return decorationHover(hoverBlock, layout.stage !== 'bracket-only');
    },
  );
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
            ` ${block.label}`,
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

function drawMargin(editor: vscode.TextEditor, input: RenderDecorationsInput): RenderDecorationsResult {
  const tabSize = numericTabSize(editor);
  const metrics = editorMetrics(editor, tabSize);
  const characterWidthPx = input.characterWidthPx ?? metrics.characterWidthPx;
  const lineChars = metrics.lineChars;
  const longestLineChars =
    input.longestLineChars ?? Math.max(1, ...lineChars, 0);
  const editorWidthPx = input.editorWidthPx ?? LAYOUT.mockFullEditorWidthPx;

  const layout = layoutMargin({
    editorWidthPx,
    characterWidthPx,
    longestLineChars,
    gutterPx: input.gutterPx,
    rightPadPx: input.rightPadPx,
    lineCharCounts: lineChars,
    blocks: input.blocks,
    explanations: asExplanationMap(input.explanations),
  });

  const visual = input.visual ?? 'fresh';
  const labelled = visual === 'loading' ? withLoadingLabels(layout) : layout;
  const caretLine = editor.selection?.active?.line ?? 0;
  const activeBlockId =
    visual === 'loading' ? undefined : innermostBlockId(labelled.blocks, caretLine);
  const showActions = visual !== 'loading' && labelled.stage !== 'bracket-only';
  const hovers =
    visual === 'loading' ? {} : hoverMarkdownByBlock(labelled.blocks, showActions);
  const decorationCount = applyMarginSvg(
    editor,
    labelled,
    visual,
    characterWidthPx,
    metrics.lineHeightPx,
    activeBlockId,
    tabSize,
    visual === 'loading'
      ? undefined
      : (blockId) => {
          const markdown = hovers[blockId];
          if (markdown === undefined) {
            return undefined;
          }
          return hoverMarkdownString(markdown, showActions);
        },
  );

  lastResult = {
    stage: labelled.stage,
    nestedLanes: labelled.nestedLanes,
    decorationCount,
    activeBlockId,
    explainedCount: labelled.blocks.length,
    spacePx: labelled.spacePx,
    nestedFullNeedPx: labelled.nestedFullNeedPx,
    labelMaxLines: labelled.labelMaxLines,
    hovers,
    visual,
  };
  return lastResult;
}

/** Two skeleton bars in Full, one in Truncate, none in Bracket-only. */
function withLoadingLabels(layout: MarginLayout): MarginLayout {
  const lines: string[] =
    layout.labelMaxLines === 2 ? ['', ''] : layout.labelMaxLines === 1 ? [''] : [];
  return {
    ...layout,
    blocks: layout.blocks.map((block) => ({
      ...block,
      labelLines: lines,
    })),
  };
}

function applyMarginSvg(
  editor: vscode.TextEditor,
  layout: MarginLayout | SpikeLayoutResult,
  visual: SpikeVisual,
  characterWidthPx: number,
  lineHeightPx: number,
  activeBlockId: string | undefined,
  tabSize: number,
  hoverFor?: (blockId: string) => vscode.MarkdownString | undefined,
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

  const options: vscode.DecorationOptions[] = models.map((model) => {
    const svg = buildLineSvg(model, activeBlockId);
    const hover = model.hoverBlockId && hoverFor ? hoverFor(model.hoverBlockId) : undefined;
    return {
      range: endOfLineRange(editor.document, model.line),
      hoverMessage: hover,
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

function scheduleRedraw(editor: vscode.TextEditor): void {
  if (!sessions.has(editor.document.uri.toString())) {
    return;
  }
  if (redrawTimer !== undefined) {
    clearTimeout(redrawTimer);
  }
  redrawTimer = setTimeout(() => {
    redrawTimer = undefined;
    const session = sessions.get(editor.document.uri.toString());
    if (!session) {
      return;
    }
    drawMargin(editor, session.input);
  }, REDRAW_DEBOUNCE_MS);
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
  layout: { blocks: readonly { id?: string; startLine: number; endLine: number }[] },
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

function hoverMarkdownByBlock(
  blocks: readonly { id: string; description: string; detail: string }[],
  showActions: boolean,
): Record<string, string> {
  const hovers: Record<string, string> = {};
  for (const block of blocks) {
    hovers[block.id] = buildHoverMarkdown({
      label: block.description,
      detail: block.detail,
      showActions,
      blockId: block.id,
    });
  }
  return hovers;
}

function decorationHover(
  block: LocatedSpikeBlock,
  showActions: boolean,
): vscode.MarkdownString {
  return hoverMarkdownString(
    buildHoverMarkdown({
      label: block.label,
      detail: block.detail,
      showActions,
      blockId: block.id,
    }),
    showActions,
  );
}

function hoverMarkdownString(markdown: string, showActions: boolean): vscode.MarkdownString {
  const md = new vscode.MarkdownString(markdown, true);
  md.isTrusted = showActions
    ? { enabledCommands: [COPY_COMMAND, REGENERATE_COMMAND] }
    : false;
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
    counts.push(visibleCharCount(document.lineAt(line).text, tabSize));
  }
  return counts;
}

function editorMetrics(
  editor: vscode.TextEditor,
  tabSize: number,
): {
  fontSize: number;
  lineHeightPx: number;
  characterWidthPx: number;
  lineChars: number[];
} {
  const config = vscode.workspace.getConfiguration('editor', editor.document);
  const fontSize = config.get<number>('fontSize', 14);
  const lineHeightSetting = config.get<number>('lineHeight', 0);
  return {
    fontSize,
    lineHeightPx: editorLineHeightPx(fontSize, lineHeightSetting),
    characterWidthPx: estimatedCharWidthPx(fontSize),
    lineChars: charsFor(editor.document, tabSize),
  };
}

function numericTabSize(editor: vscode.TextEditor): number {
  const tabSize = editor.options.tabSize;
  return typeof tabSize === 'number' && tabSize > 0 ? tabSize : 4;
}

function clearInlays(): void {
  inlayProvider?.dispose();
  inlayProvider = undefined;
}
