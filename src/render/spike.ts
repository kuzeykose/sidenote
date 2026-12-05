import * as vscode from 'vscode';
import {
  applyInlayHints,
  applySvgDecorations,
  applyUnicodeDecorations,
  blocksFromDocument,
  clearSpikeDecorations,
} from './decorations';
import { LAYOUT, type LayoutStage } from './layout';
import {
  editorLineHeightPx,
  estimatedCharWidthPx,
  layoutSpike,
} from './spikeLayout';
import {
  SPIKE_FIXTURE_MARK,
  SPIKE_FIXTURE_SOURCE,
  type LocatedSpikeBlock,
} from './spikeFixture';
import type { SpikeVisual } from './bracketSvg';

export type SpikeMode =
  | 'full'
  | 'truncate'
  | 'bracket-only'
  | 'loading'
  | 'stale'
  | 'unicode'
  | 'inlays';

const MODE_ITEMS: Array<vscode.QuickPickItem & { mode: SpikeMode }> = [
  {
    label: 'Full stage',
    description: '830px mock pane, two-line labels, nested lanes',
    mode: 'full',
  },
  {
    label: 'Truncate stage',
    description: '760px mock pane, one ellipsis line',
    mode: 'truncate',
  },
  {
    label: 'Bracket-only stage',
    description: '626px mock pane, no labels',
    mode: 'bracket-only',
  },
  {
    label: 'Loading skeletons',
    description: 'dotted brackets and placeholder bars (#14)',
    mode: 'loading',
  },
  {
    label: 'Stale dimming',
    description: 'same geometry at reduced opacity (#15)',
    mode: 'stale',
  },
  {
    label: 'Unicode after-text',
    description: 'box-drawing comparison — not pixel Layout A',
    mode: 'unicode',
  },
  {
    label: 'Inlay hints',
    description: 'wrong primitive, for comparison',
    mode: 'inlays',
  },
];

export async function promptAndRenderSpike(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
): Promise<void> {
  const picked = await vscode.window.showQuickPick(MODE_ITEMS, {
    title: 'Sidenote #3 — right-margin rendering spike',
    placeHolder: 'Choose a prototype mode',
  });
  if (!picked) {
    return;
  }
  const editor = await openFixture(context);
  await runSpike(editor, picked.mode, output);
}

export async function runSpike(
  editor: vscode.TextEditor,
  mode: SpikeMode,
  output?: vscode.OutputChannel,
): Promise<{ decorations: number; stage: LayoutStage | 'inlays' }> {
  const tabSize = numericTabSize(editor);
  const blocks = blocksFromDocument(editor.document, tabSize);
  if (blocks.length === 0) {
    void vscode.window.showWarningMessage(
      'Sidenote spike: no fixture blocks found. Open fixtures/spike-nested.ts and run the command again.',
    );
    return { decorations: 0, stage: 'full' };
  }

  if (mode === 'inlays') {
    const count = applyInlayHints(editor, blocks);
    logMeasurements(editor, blocks, undefined, mode, count, output);
    void vscode.window.showInformationMessage(
      `Sidenote spike: ${count} inlay hints at end-of-line (not a right-margin column).`,
    );
    return { decorations: count, stage: 'inlays' };
  }

  const metrics = editorMetrics(editor);
  const editorWidthPx = widthForMode(mode);
  const stageOverride = stageForMode(mode);
  const layout = layoutSpike({
    editorWidthPx,
    longestLineChars: Math.max(...metrics.lineChars, 1),
    characterWidthPx: metrics.characterWidthPx,
    lineCharCounts: metrics.lineChars,
    stageOverride,
    blocks: toLayoutBlocks(blocks),
  });

  const activeBlockId = blocks.find((block) => block.id === 'applyDiscount')?.id;
  const visual: SpikeVisual =
    mode === 'loading' ? 'loading' : mode === 'stale' ? 'stale' : 'fresh';

  const decorations =
    mode === 'unicode'
      ? applyUnicodeDecorations(
          editor,
          layout,
          blocks,
          metrics.characterWidthPx,
          metrics.lineHeightPx,
          tabSize,
        )
      : applySvgDecorations(
          editor,
          layout,
          blocks,
          visual,
          metrics.characterWidthPx,
          metrics.lineHeightPx,
          activeBlockId,
          tabSize,
        );

  logMeasurements(editor, blocks, layout.stage, mode, decorations, output);
  void vscode.window.showInformationMessage(
    `Sidenote spike: ${layout.stage} · ${decorations} line decorations · assumed width ${editorWidthPx}px (API cannot read editor px).`,
  );
  return { decorations, stage: layout.stage };
}

export async function copySpikeDescription(payload: { text?: string } | undefined): Promise<void> {
  const text = payload?.text;
  if (!text) {
    return;
  }
  await vscode.env.clipboard.writeText(text);
  void vscode.window.showInformationMessage('Sidenote spike: copied description.');
}

export async function regenerateSpikeBlock(payload: { id?: string } | undefined): Promise<void> {
  void vscode.window.showInformationMessage(
    `Sidenote spike: regenerate is a stub (${payload?.id ?? 'unknown block'}). Wired for #12 / #13.`,
  );
}

export function clearSpike(editor?: vscode.TextEditor): void {
  clearSpikeDecorations(editor ?? vscode.window.activeTextEditor ?? undefined);
}

async function openFixture(context: vscode.ExtensionContext): Promise<vscode.TextEditor> {
  const active = vscode.window.activeTextEditor;
  if (active?.document.getText().includes(SPIKE_FIXTURE_MARK)) {
    return active;
  }

  const candidates: vscode.Uri[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    candidates.push(vscode.Uri.joinPath(folder.uri, 'fixtures', 'spike-nested.ts'));
  }
  candidates.push(vscode.Uri.joinPath(context.extensionUri, 'fixtures', 'spike-nested.ts'));

  for (const uri of candidates) {
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      return vscode.window.showTextDocument(document);
    } catch {
      // Try the next location, then fall back to an untitled buffer.
    }
  }

  const document = await vscode.workspace.openTextDocument({
    language: 'typescript',
    content: SPIKE_FIXTURE_SOURCE,
  });
  return vscode.window.showTextDocument(document);
}

function stageForMode(mode: SpikeMode): LayoutStage {
  switch (mode) {
    case 'truncate':
      return 'truncate';
    case 'bracket-only':
      return 'bracket-only';
    default:
      return 'full';
  }
}

function widthForMode(mode: SpikeMode): number {
  switch (mode) {
    case 'truncate':
      return LAYOUT.mockTruncateEditorWidthPx;
    case 'bracket-only':
      return LAYOUT.mockBracketOnlyEditorWidthPx;
    default:
      return LAYOUT.mockFullEditorWidthPx;
  }
}

function toLayoutBlocks(blocks: readonly LocatedSpikeBlock[]) {
  return blocks.map((block) => ({
    id: block.id,
    startLine: block.startLine,
    endLine: block.endLine,
    depth: block.depth,
    description: block.summary,
    firstLineChars: block.firstLineChars,
    lastLineChars: block.lastLineChars,
  }));
}

function editorMetrics(editor: vscode.TextEditor): {
  fontSize: number;
  fontFamily: string;
  lineHeightPx: number;
  characterWidthPx: number;
  lineChars: number[];
  visibleRanges: string;
} {
  const config = vscode.workspace.getConfiguration('editor', editor.document);
  const fontSize = config.get<number>('fontSize', 14);
  const fontFamily = config.get<string>('fontFamily', 'monospace');
  const lineHeightSetting = config.get<number>('lineHeight', 0);
  const tabSize = numericTabSize(editor);
  const lineChars: number[] = [];
  for (let line = 0; line < editor.document.lineCount; line++) {
    const text = editor.document.lineAt(line).text;
    let count = 0;
    for (const char of text) {
      count += char === '\t' ? tabSize - (count % tabSize) : 1;
    }
    lineChars.push(count);
  }
  return {
    fontSize,
    fontFamily,
    lineHeightPx: editorLineHeightPx(fontSize, lineHeightSetting),
    characterWidthPx: estimatedCharWidthPx(fontSize),
    lineChars,
    visibleRanges: editor.visibleRanges
      .map((range) => `${range.start.line}-${range.end.line}`)
      .join(','),
  };
}

function numericTabSize(editor: vscode.TextEditor): number {
  const tabSize = editor.options.tabSize;
  return typeof tabSize === 'number' && tabSize > 0 ? tabSize : 4;
}

function logMeasurements(
  editor: vscode.TextEditor,
  blocks: readonly LocatedSpikeBlock[],
  stage: LayoutStage | undefined,
  mode: SpikeMode,
  decorations: number,
  output?: vscode.OutputChannel,
): void {
  if (!output) {
    return;
  }
  const metrics = editorMetrics(editor);
  const layout = vscode.commands.executeCommand('vscode.getEditorLayout');
  output.appendLine(`--- spike ${new Date().toISOString()} mode=${mode} ---`);
  output.appendLine(`file: ${editor.document.uri.toString()}`);
  output.appendLine(`fontSize=${metrics.fontSize} fontFamily=${metrics.fontFamily}`);
  output.appendLine(
    `lineHeightPx=${metrics.lineHeightPx} estimatedCharWidthPx=${metrics.characterWidthPx.toFixed(2)}`,
  );
  output.appendLine(`longestLineChars=${Math.max(...metrics.lineChars, 0)}`);
  output.appendLine(`visibleRanges=${metrics.visibleRanges || '(none)'}`);
  output.appendLine(`viewColumn=${editor.viewColumn ?? 'undefined'}`);
  output.appendLine(`blocks=${blocks.map((block) => `${block.id}@${block.startLine}-${block.endLine} d${block.depth}`).join(', ')}`);
  output.appendLine(`stage=${stage ?? 'n/a'} decorations=${decorations}`);
  output.appendLine(
    'editor pixel width: NOT AVAILABLE (microsoft/vscode#211579). Spike assumes mock pane widths.',
  );
  void layout.then(
    (value) => {
      output.appendLine(`vscode.getEditorLayout=${JSON.stringify(value)}`);
      output.show(true);
    },
    (error: unknown) => {
      output.appendLine(`vscode.getEditorLayout failed: ${String(error)}`);
      output.show(true);
    },
  );
}
