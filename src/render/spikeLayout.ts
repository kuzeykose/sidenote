/**
 * Spike-only helpers that the #3 prototype used to hang off layout.ts:
 * label wrapping, font estimates, and attaching wrapped text to geometry.
 *
 * Canonical stage/lane math lives in layout.ts (issue #10). This file must
 * not become the product renderer (#11).
 */
import {
  LAYOUT,
  computeLayout,
  type LaidOutBlock,
  type LayoutResult,
  type LayoutStage,
} from './layout';

/** 12px italic sans, matched to Host overflow vs a 200px label box. */
export const SPIKE_LAYOUT = {
  labelFontCharWidthPx: 6.2,
} as const;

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
  const labelCharWidthPx = Math.max(
    5,
    SPIKE_LAYOUT.labelFontCharWidthPx * (characterWidthPx / LAYOUT.characterWidthPx),
  );
  const maxLabelLines: 1 | 2 = geometry.labelMaxLines === 2 ? 2 : 1;

  const blocks: SpikeLaidOutBlock[] = geometry.blocks.map((block, index) => {
    const source = (block.id ? byId.get(block.id) : undefined) ?? input.blocks[index];
    const description = source?.description ?? '';
    const width = block.labelWidthPx;
    const labelLines =
      geometry.stage === 'bracket-only' || width === 0
        ? []
        : wrapLabel(description, width, labelCharWidthPx, maxLabelLines);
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

function lastBreak(text: string, maxChars: number): number {
  const window = text.slice(0, maxChars);
  const space = window.lastIndexOf(' ');
  if (space >= Math.floor(maxChars * 0.4)) {
    return space;
  }
  return maxChars;
}
