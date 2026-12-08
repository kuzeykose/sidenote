/**
 * Layout A geometry. Pure functions — no `vscode` imports.
 *
 * Locked rules from issue #10 / the notes table:
 *
 *   space = editorWidth − gutter − longestLine (chars × characterWidth) − rightPad
 *
 * | Stage         | When                    | Geometry                                      |
 * | ------------- | ----------------------- | --------------------------------------------- |
 * | Full          | space ≥ 250px           | 36px gap; labels 200–280px (2 lines)          |
 * | Truncate      | 155px ≤ space < 250px   | 36px gap; labels shrink, 104px min            |
 * | Bracket-only  | space < 155px           | no labels; 16px gap, or bar at right − 20px   |
 *
 * Nested Full: innermost bar 36px after the longest line, 200px inner
 * label lane, 236px outer labels. Same-depth bars share an x.
 *
 * Nested Full needs gap + inner lane(s) + outer label (36+200+236px for
 * two lanes) and does not fit the 830px mock (~251px space). Decision
 * (Kuzey, Dec 4): when nested Full does not fit, fall back to Truncate
 * instead of drawing every Full lane past the pane. Since Dec 8 nested
 * Truncate keeps compact 10px lanes (innermost closest to the code) and
 * puts every label in one column after the outermost bar; one shared lane
 * ended every nested bracket on the same x, so a function's bracket could
 * not be told from its inner blocks'. Bracket-only keeps 8px lanes.
 *
 * `labelMaxLines` is the stage's nominal line count (loading skeletons).
 * Since Dec 7 margin.ts wraps every label over up to 3 of its block's own
 * lines and keeps labels in one lane off each other's lines, because
 * one-line Truncate cut most labels and stacked nested ones.
 *
 * Character width and gutter are inputs so a real editor font can be
 * passed in later. This module does not measure the editor.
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
  fullGapPx: 36,
  bracketOnlyGapPx: 16,
  labelInsetPx: 14,
  armInsetPx: 10,
  washClipPastLinePx: 20,
  bracketOnlyLaneStridePx: 8,
  truncateLaneStridePx: 10,
  mockFullEditorWidthPx: 830,
  mockTruncateEditorWidthPx: 760,
  mockBracketOnlyEditorWidthPx: 626,
  mockLongestLineChars: 57,
} as const;

export type LayoutStage = 'full' | 'truncate' | 'bracket-only';

/**
 * Minimal extent shape for layout. Compatible with PR #22's `Block`
 * (0-based inclusive `startLine` / `endLine`, `depth`, `children`)
 * without importing that module.
 */
export interface BlockExtent {
  startLine: number;
  endLine: number;
  depth: number;
  children?: readonly BlockExtent[];
  /** Optional identity; passed through so callers (the spike, later renderer) can join results. */
  id?: string;
}

export interface LayoutInput {
  /** Editor pane width in CSS pixels. Not measured here. */
  editorWidthPx: number;
  /** Glyph width in CSS pixels (notes mock: 8.4 for JetBrains Mono 14). */
  characterWidthPx: number;
  /** Longest line in the pane, in characters. Shared bar x uses this. */
  longestLineChars: number;
  /** 0-based inclusive extents; a forest or a flat list both work. */
  blocks: readonly BlockExtent[];
  gutterPx?: number;
  rightPadPx?: number;
  /**
   * Character counts per 0-based line, for horizontal arm starts.
   * Missing entries are treated as 0.
   */
  lineCharCounts?: readonly number[];
  /**
   * Skip the space-based stage table. The spike Host uses this because the
   * editor pixel width cannot be measured; the product path must not.
   */
  stageOverride?: LayoutStage;
}

export interface LaidOutBlock {
  id?: string;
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
  /** Midpoint of the bracket in 0-based line space (may be fractional). */
  labelCenterLine: number;
}

export interface LayoutResult {
  stage: LayoutStage;
  spacePx: number;
  longestLinePx: number;
  gapPx: number;
  laneStridePx: number;
  washClipPx: number;
  maxDepth: number;
  /**
   * True when nested brackets occupy offset columns: Full nested lanes, or
   * compact Truncate / Bracket-only lanes. False for unnested files.
   */
  nestedLanes: boolean;
  /** Space nested Full would need: gap + 200px × maxDepth + 236px outer. */
  nestedFullNeedPx: number;
  /** 2 in Full, 1 in Truncate, 0 when labels are hidden. */
  labelMaxLines: 0 | 1 | 2;
  blocks: LaidOutBlock[];
}

export function availableSpacePx(input: {
  editorWidthPx: number;
  characterWidthPx: number;
  longestLineChars: number;
  gutterPx?: number;
  rightPadPx?: number;
}): number {
  const gutterPx = input.gutterPx ?? LAYOUT.gutterPx;
  const rightPadPx = input.rightPadPx ?? LAYOUT.rightPadPx;
  return (
    input.editorWidthPx -
    gutterPx -
    input.longestLineChars * input.characterWidthPx -
    rightPadPx
  );
}

/**
 * Pane width used when the host cannot measure editor pixels
 * (microsoft/vscode#211579). The 830px mock is sized for a 57-character
 * line; real files are often longer, which would leave negative "space"
 * and silently demote to Bracket-only (no margin text). Grow the assumed
 * pane so Full still has its minimum budget for this file's longest line.
 * Callers that pass an explicit `editorWidthPx` (tests, spike) skip this.
 */
export function assumedEditorWidthPx(input: {
  longestLineChars: number;
  characterWidthPx: number;
  gutterPx?: number;
  rightPadPx?: number;
}): number {
  const gutterPx = input.gutterPx ?? LAYOUT.gutterPx;
  const rightPadPx = input.rightPadPx ?? LAYOUT.rightPadPx;
  const needed =
    gutterPx +
    Math.max(1, input.longestLineChars) * input.characterWidthPx +
    rightPadPx +
    LAYOUT.fullMinSpacePx;
  return Math.max(LAYOUT.mockFullEditorWidthPx, needed);
}

/**
 * Column the bars are measured from, in characters: the longest first or
 * last line of any block. Arms are drawn on those lines, so they must fit.
 *
 * Middle lines do not count. One long line (a JSX className, a URL) would
 * otherwise push every bracket in the file far right, stretch every arm
 * across the editor and push labels off-screen. A middle line longer than
 * this column gets no bar or label; the bracket resumes on the next line.
 */
export function bracketColumnChars(
  blocks: readonly Pick<BlockExtent, 'startLine' | 'endLine'>[],
  lineCharCounts: readonly number[],
): number {
  let column = 1;
  for (const block of blocks) {
    column = Math.max(
      column,
      lineChars(lineCharCounts, block.startLine),
      lineChars(lineCharCounts, block.endLine),
    );
  }
  return column;
}

/**
 * True when `line` runs past the bars' anchor column, so nothing can be
 * drawn after it without shifting off the shared column.
 */
export function lineOverrunsAnchor(
  chars: number,
  characterWidthPx: number,
  anchorPx: number,
): boolean {
  return chars * characterWidthPx + LAYOUT.armInsetPx > anchorPx;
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

/**
 * Horizontal budget nested Full needs after the longest line: 36px gap,
 * a 200px inner label lane per nesting level, and a 236px outer label.
 * Two lanes (maxDepth 1) need 472px; the 830px mock only has ~251px.
 */
export function nestedFullNeedPx(maxDepth: number): number {
  if (maxDepth <= 0) {
    return LAYOUT.fullGapPx + LAYOUT.innerLabelWidthPx;
  }
  return LAYOUT.fullGapPx + maxDepth * LAYOUT.innerLabelWidthPx + LAYOUT.outerLabelWidthPx;
}

export function flattenExtents(blocks: readonly BlockExtent[]): BlockExtent[] {
  const out: BlockExtent[] = [];
  const walk = (block: BlockExtent): void => {
    out.push(block);
    for (const child of block.children ?? []) {
      walk(child);
    }
  };
  for (const block of blocks) {
    walk(block);
  }
  return out;
}

export function computeLayout(input: LayoutInput): LayoutResult {
  const gutterPx = input.gutterPx ?? LAYOUT.gutterPx;
  const rightPadPx = input.rightPadPx ?? LAYOUT.rightPadPx;
  const characterWidthPx = input.characterWidthPx;
  const longestLinePx = input.longestLineChars * characterWidthPx;
  const spacePx = availableSpacePx({
    editorWidthPx: input.editorWidthPx,
    characterWidthPx,
    longestLineChars: input.longestLineChars,
    gutterPx,
    rightPadPx,
  });
  const extents = flattenExtents(input.blocks);
  const maxDepth = extents.reduce((max, block) => Math.max(max, block.depth), 0);
  const nested = maxDepth > 0;
  const nestedNeedPx = nestedFullNeedPx(maxDepth);

  let stage = input.stageOverride ?? stageForSpace(spacePx);
  if (input.stageOverride === undefined && stage === 'full' && nested && spacePx < nestedNeedPx) {
    stage = 'truncate';
  }

  const nestedLanes = nested;

  const gapPx =
    stage === 'bracket-only'
      ? bracketOnlyGap(spacePx, longestLinePx, input.editorWidthPx, gutterPx, rightPadPx)
      : LAYOUT.fullGapPx;

  // Truncate lanes are compact, and all labels share one column after the
  // outermost bar. Label width is unchanged; the column just moves right.
  const compactLanesPx = stage === 'truncate' && nestedLanes ? maxDepth * LAYOUT.truncateLaneStridePx : 0;
  const unnestedLabelWidthPx = labelWidthFor(stage, spacePx, gapPx);
  const laneStridePx = nestedLanes
    ? laneStrideFor(stage, true, unnestedLabelWidthPx)
    : unnestedLabelWidthPx + LAYOUT.labelInsetPx;
  const sharedLabelXPx =
    stage === 'truncate'
      ? longestLinePx + gapPx + compactLanesPx + LAYOUT.labelInsetPx
      : undefined;

  const labelMaxLines: 0 | 1 | 2 =
    stage === 'full' ? 2 : stage === 'truncate' ? 1 : 0;

  const blocks = extents.map((block) => {
    const lane = nestedLanes ? maxDepth - block.depth : 0;
    const barXPx = longestLinePx + gapPx + lane * laneStridePx;
    const labelWidthPx =
      stage === 'bracket-only'
        ? 0
        : nestedLanes && stage === 'full'
          ? lane === 0
            ? LAYOUT.innerLabelWidthPx
            : LAYOUT.outerLabelWidthPx
          : unnestedLabelWidthPx;

    return {
      id: block.id,
      startLine: block.startLine,
      endLine: block.endLine,
      depth: block.depth,
      lane,
      barXPx,
      labelXPx: sharedLabelXPx ?? barXPx + LAYOUT.labelInsetPx,
      labelWidthPx,
      armStartFirstPx:
        lineChars(input.lineCharCounts, block.startLine) * characterWidthPx + LAYOUT.armInsetPx,
      armStartLastPx:
        lineChars(input.lineCharCounts, block.endLine) * characterWidthPx + LAYOUT.armInsetPx,
      labelCenterLine: (block.startLine + block.endLine) / 2,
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
    nestedLanes,
    nestedFullNeedPx: nestedNeedPx,
    labelMaxLines,
    blocks,
  };
}

function lineChars(lineCharCounts: readonly number[] | undefined, line: number): number {
  if (!lineCharCounts || line < 0 || line >= lineCharCounts.length) {
    return 0;
  }
  return lineCharCounts[line] ?? 0;
}

function laneStrideFor(
  stage: LayoutStage,
  nested: boolean,
  unnestedLabelWidthPx: number,
): number {
  if (!nested) {
    return unnestedLabelWidthPx + LAYOUT.labelInsetPx;
  }
  if (stage === 'bracket-only') {
    return LAYOUT.bracketOnlyLaneStridePx;
  }
  if (stage === 'truncate') {
    return LAYOUT.truncateLaneStridePx;
  }
  return LAYOUT.innerLabelWidthPx;
}

function labelWidthFor(stage: LayoutStage, spacePx: number, gapPx: number): number {
  if (stage === 'bracket-only') {
    return 0;
  }
  const budget = Math.max(0, spacePx - gapPx);
  if (stage === 'full') {
    return clamp(budget, LAYOUT.innerLabelWidthPx, LAYOUT.maxLabelWidthPx);
  }
  return clamp(budget, LAYOUT.minLabelWidthPx, LAYOUT.innerLabelWidthPx);
}

function bracketOnlyGap(
  spacePx: number,
  longestLinePx: number,
  editorWidthPx: number,
  gutterPx: number,
  rightPadPx: number,
): number {
  if (spacePx >= LAYOUT.bracketOnlyGapPx) {
    return LAYOUT.bracketOnlyGapPx;
  }
  const flushRightX = editorWidthPx - gutterPx - rightPadPx;
  return Math.max(0, flushRightX - longestLinePx);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
