/**
 * Layout A geometry. Pure functions — no `vscode` imports.
 *
 * Pixel numbers come from the locked notes cited in issues #3 and #10
 * (JetBrains Mono 14 → 8.4px/ch, 80px gutter, 20px right pad). Callers
 * pass real font/gutter measurements when they have them. This module
 * does not try to read the editor.
 */

export const LAYOUT = {
  gutterPx: 80,
  characterWidthPx: 8.4,
  rightPadPx: 20,
  fullMinSpacePx: 250,
  truncateMinSpacePx: 155,
  minLabelWidthPx: 104,
  maxLabelWidthPx: 280,
  innerLabelWidthPx: 200,
  outerLabelWidthPx: 236,
  /** 12px italic sans, matched to Host overflow vs a 200px label box. */
  labelFontCharWidthPx: 6.2,
  fullGapPx: 36,
  bracketOnlyGapPx: 16,
  labelInsetPx: 14,
  armInsetPx: 10,
  washClipPastLinePx: 20,
  mockFullEditorWidthPx: 830,
  mockTruncateEditorWidthPx: 760,
  mockBracketOnlyEditorWidthPx: 626,
  mockLongestLineChars: 57,
} as const;

export type LayoutStage = 'full' | 'truncate' | 'bracket-only';

export interface LayoutBlockInput {
  id: string;
  startLine: number;
  endLine: number;
  depth: number;
  description: string;
  firstLineChars: number;
  lastLineChars: number;
}

export interface LayoutInput {
  editorWidthPx: number;
  gutterPx?: number;
  longestLineChars: number;
  characterWidthPx?: number;
  rightPadPx?: number;
  /** When set, skip the space-based Full/Truncate/Bracket-only table. */
  stageOverride?: LayoutStage;
  blocks: LayoutBlockInput[];
}

export interface LaidOutBlock {
  id: string;
  startLine: number;
  endLine: number;
  depth: number;
  /** 0 = closest to the code (innermost). Same-depth blocks share a lane. */
  lane: number;
  barXPx: number;
  labelXPx: number;
  labelWidthPx: number;
  armStartFirstPx: number;
  armStartLastPx: number;
  description: string;
  labelLines: string[];
  /** First source line that should carry a label (vertical center of the bracket). */
  labelStartLine: number;
}

export interface LayoutResult {
  stage: LayoutStage;
  spacePx: number;
  longestLinePx: number;
  gapPx: number;
  laneStridePx: number;
  washClipPx: number;
  maxDepth: number;
  blocks: LaidOutBlock[];
}

export function availableSpacePx(input: {
  editorWidthPx: number;
  gutterPx?: number;
  longestLineChars: number;
  characterWidthPx?: number;
  rightPadPx?: number;
}): number {
  const gutterPx = input.gutterPx ?? LAYOUT.gutterPx;
  const characterWidthPx = input.characterWidthPx ?? LAYOUT.characterWidthPx;
  const rightPadPx = input.rightPadPx ?? LAYOUT.rightPadPx;
  return (
    input.editorWidthPx -
    gutterPx -
    input.longestLineChars * characterWidthPx -
    rightPadPx
  );
}

export function stageForSpace(spacePx: number): LayoutStage {
  if (spacePx >= LAYOUT.fullMinSpacePx) {
    return 'full';
  }
  if (spacePx >= LAYOUT.truncateMinSpacePx) {
    return 'truncate';
  }
  return 'bracket-only';
}

export function visibleCharCount(text: string, tabSize = 4): number {
  let count = 0;
  for (const char of text) {
    if (char === '\t') {
      count += tabSize - (count % tabSize);
    } else {
      count += 1;
    }
  }
  return count;
}

export function editorLineHeightPx(fontSize: number, lineHeightSetting: number): number {
  if (lineHeightSetting === 0) {
    return Math.round(fontSize * 1.35);
  }
  if (lineHeightSetting < 8) {
    return fontSize * lineHeightSetting;
  }
  return lineHeightSetting;
}

/** Scale the mock 8.4px/ch (JetBrains Mono 14) to the running editor font size. */
export function estimatedCharWidthPx(fontSize: number): number {
  return LAYOUT.characterWidthPx * (fontSize / 14);
}

export function ellipsis(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return '';
  }
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars === 1) {
    return '…';
  }
  return `${text.slice(0, maxChars - 1)}…`;
}

export function wrapLabel(
  text: string,
  maxWidthPx: number,
  fontCharWidthPx: number,
  maxLines: 1 | 2,
): string[] {
  const maxChars = Math.max(1, Math.floor(maxWidthPx / fontCharWidthPx));
  if (maxLines === 1) {
    return [ellipsis(text, maxChars)];
  }
  if (text.length <= maxChars) {
    return [text];
  }

  const breakAt = lastBreak(text, maxChars);
  const first = text.slice(0, breakAt).trimEnd();
  const rest = text.slice(breakAt).trimStart();
  return [first, ellipsis(rest, maxChars)];
}

export function computeLayout(input: LayoutInput): LayoutResult {
  const gutterPx = input.gutterPx ?? LAYOUT.gutterPx;
  const characterWidthPx = input.characterWidthPx ?? LAYOUT.characterWidthPx;
  const rightPadPx = input.rightPadPx ?? LAYOUT.rightPadPx;
  const longestLinePx = input.longestLineChars * characterWidthPx;
  const spacePx = availableSpacePx({
    editorWidthPx: input.editorWidthPx,
    gutterPx,
    longestLineChars: input.longestLineChars,
    characterWidthPx,
    rightPadPx,
  });
  const stage = input.stageOverride ?? stageForSpace(spacePx);
  const maxDepth = input.blocks.reduce((max, block) => Math.max(max, block.depth), 0);

  const gapPx =
    stage === 'bracket-only'
      ? bracketOnlyGap(spacePx, longestLinePx, input.editorWidthPx, gutterPx)
      : LAYOUT.fullGapPx;

  const labelWidthPx = labelWidthFor(stage, spacePx, gapPx, maxDepth);
  const laneStridePx =
    stage === 'bracket-only'
      ? 8
      : maxDepth > 0
        ? LAYOUT.innerLabelWidthPx + LAYOUT.labelInsetPx
        : labelWidthPx + LAYOUT.labelInsetPx;

  const labelCharWidthPx = Math.max(
    5,
    LAYOUT.labelFontCharWidthPx * (characterWidthPx / LAYOUT.characterWidthPx),
  );
  const maxLabelLines: 1 | 2 = stage === 'full' ? 2 : 1;

  const blocks = input.blocks.map((block) => {
    const lane = maxDepth - block.depth;
    const barXPx = longestLinePx + gapPx + lane * laneStridePx;
    const nested = maxDepth > 0;
    const width =
      stage === 'bracket-only'
        ? 0
        : nested
          ? lane === 0
            ? LAYOUT.innerLabelWidthPx
            : LAYOUT.outerLabelWidthPx
          : labelWidthPx;
    const labelLines =
      stage === 'bracket-only' || width === 0
        ? []
        : wrapLabel(block.description, width, labelCharWidthPx, maxLabelLines);
    const span = block.endLine - block.startLine;
    const labelStartLine = block.startLine + Math.floor(span / 2);

    return {
      id: block.id,
      startLine: block.startLine,
      endLine: block.endLine,
      depth: block.depth,
      lane,
      barXPx,
      labelXPx: barXPx + LAYOUT.labelInsetPx,
      labelWidthPx: width,
      armStartFirstPx: block.firstLineChars * characterWidthPx + LAYOUT.armInsetPx,
      armStartLastPx: block.lastLineChars * characterWidthPx + LAYOUT.armInsetPx,
      description: block.description,
      labelLines,
      labelStartLine,
    };
  });

  return {
    stage,
    spacePx,
    longestLinePx,
    gapPx,
    laneStridePx,
    washClipPx: longestLinePx + LAYOUT.washClipPastLinePx,
    maxDepth,
    blocks,
  };
}

function labelWidthFor(
  stage: LayoutStage,
  spacePx: number,
  gapPx: number,
  maxDepth: number,
): number {
  if (stage === 'bracket-only') {
    return 0;
  }
  const budget = Math.max(0, spacePx - gapPx);
  if (stage === 'full') {
    if (maxDepth > 0) {
      return LAYOUT.innerLabelWidthPx;
    }
    return clamp(budget, LAYOUT.innerLabelWidthPx, LAYOUT.maxLabelWidthPx);
  }
  return clamp(budget, LAYOUT.minLabelWidthPx, LAYOUT.innerLabelWidthPx);
}

function bracketOnlyGap(
  spacePx: number,
  longestLinePx: number,
  editorWidthPx: number,
  gutterPx: number,
): number {
  if (spacePx >= LAYOUT.bracketOnlyGapPx) {
    return LAYOUT.bracketOnlyGapPx;
  }
  const flushRightX = editorWidthPx - gutterPx - LAYOUT.rightPadPx;
  return Math.max(0, flushRightX - longestLinePx);
}

function lastBreak(text: string, maxChars: number): number {
  const window = text.slice(0, maxChars);
  const space = window.lastIndexOf(' ');
  if (space >= Math.floor(maxChars * 0.4)) {
    return space;
  }
  return maxChars;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
