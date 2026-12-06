/**
 * Spike-only helpers that the #3 prototype used to hang off layout.ts:
 * attaching wrapped text to geometry.
 *
 * Canonical stage/lane math lives in layout.ts (issue #10). Label wrapping
 * lives in labels.ts. This file must not become the product renderer (#11).
 */
import {
  LAYOUT,
  computeLayout,
  type LaidOutBlock,
  type LayoutResult,
  type LayoutStage,
} from './layout';
import {
  LABEL,
  editorLineHeightPx,
  ellipsis,
  estimatedCharWidthPx,
  goldenLineHeightRatio,
  labelCharWidthPx,
  visibleCharCount,
  wrapLabel,
} from './labels';

/** @deprecated Use LABEL from labels.ts. Kept so spike imports stay stable. */
export const SPIKE_LAYOUT = {
  labelFontCharWidthPx: LABEL.fontCharWidthPx,
} as const;

export {
  LABEL,
  editorLineHeightPx,
  ellipsis,
  estimatedCharWidthPx,
  goldenLineHeightRatio,
  visibleCharCount,
  wrapLabel,
};

export interface SpikeBlockInput {
  id: string;
  startLine: number;
  endLine: number;
  depth: number;
  description: string;
  firstLineChars?: number;
  lastLineChars?: number;
}

export interface SpikeLaidOutBlock extends LaidOutBlock {
  id: string;
  description: string;
  labelLines: string[];
  labelStartLine: number;
}

export interface SpikeLayoutResult extends Omit<LayoutResult, 'blocks'> {
  blocks: SpikeLaidOutBlock[];
}

export function layoutSpike(input: {
  editorWidthPx: number;
  longestLineChars: number;
  blocks: readonly SpikeBlockInput[];
  characterWidthPx?: number;
  gutterPx?: number;
  rightPadPx?: number;
  lineCharCounts?: readonly number[];
  stageOverride?: LayoutStage;
}): SpikeLayoutResult {
  const characterWidthPx = input.characterWidthPx ?? LAYOUT.characterWidthPx;
  const lineCharCounts = mergeLineChars(input.lineCharCounts, input.blocks);
  const geometry = computeLayout({
    editorWidthPx: input.editorWidthPx,
    characterWidthPx,
    longestLineChars: input.longestLineChars,
    gutterPx: input.gutterPx,
    rightPadPx: input.rightPadPx,
    lineCharCounts,
    stageOverride: input.stageOverride,
    blocks: input.blocks.map((block) => ({
      id: block.id,
      startLine: block.startLine,
      endLine: block.endLine,
      depth: block.depth,
    })),
  });

  const byId = new Map(input.blocks.map((block) => [block.id, block]));
  const charWidthPx = labelCharWidthPx(characterWidthPx);
  const maxLabelLines: 1 | 2 = geometry.labelMaxLines === 2 ? 2 : 1;

  const blocks: SpikeLaidOutBlock[] = geometry.blocks.map((block, index) => {
    const source = (block.id ? byId.get(block.id) : undefined) ?? input.blocks[index];
    const description = source?.description ?? '';
    const width = block.labelWidthPx;
    const labelLines =
      geometry.stage === 'bracket-only' || width === 0
        ? []
        : wrapLabel(description, width, charWidthPx, maxLabelLines);
    const span = block.endLine - block.startLine;
    return {
      ...block,
      id: source?.id ?? block.id ?? `block-${index}`,
      description,
      labelLines,
      labelStartLine: block.startLine + Math.floor(span / 2),
    };
  });

  return { ...geometry, blocks };
}

function mergeLineChars(
  lineCharCounts: readonly number[] | undefined,
  blocks: readonly SpikeBlockInput[],
): number[] {
  const fromBlocks = blocks.flatMap((block) => [block.startLine, block.endLine]);
  const maxLine = Math.max(
    lineCharCounts && lineCharCounts.length > 0 ? lineCharCounts.length - 1 : 0,
    ...fromBlocks,
    0,
  );
  const counts = Array.from({ length: maxLine + 1 }, (_, line) => lineCharCounts?.[line] ?? 0);
  for (const block of blocks) {
    if (block.firstLineChars !== undefined) {
      counts[block.startLine] = block.firstLineChars;
    }
    if (block.lastLineChars !== undefined) {
      counts[block.endLine] = block.lastLineChars;
    }
  }
  return counts;
}
