/**
 * Product Layout A pipeline: explanations in, labelled geometry out.
 *
 * vscode-free. decorations.ts draws this. Does not call an LLM, read the
 * cache, or run Explain — callers inject `block id → text`.
 */
import {
  computeLayout,
  flattenExtents,
  lineOverrunsAnchor,
  type BlockExtent,
  type LaidOutBlock,
  type LayoutInput,
  type LayoutResult,
} from './layout';
import { labelCharWidthPx, wrapLabel } from './labels';

/** Canonical margin + hover text. `label` is the SVG line; `detail` is hover. */
export type BlockExplanation = {
  label: string;
  detail: string;
};

/**
 * Injected explanations keyed by `Block.path` or `BlockExtent.id`.
 * A plain string is the label (legacy fixture maps). `{ summary }` is the
 * spike-era alias for `label`.
 */
export type ExplanationInput = string | { label?: string; summary?: string; detail?: string };

export type ExplanationMap =
  | ReadonlyMap<string, ExplanationInput>
  | Readonly<Record<string, ExplanationInput>>;

/** Extent plus the identities findBlocks uses (`path`) or tests inject (`id`). */
export type RenderBlock = BlockExtent & { path?: string };

export interface MarginBlock extends LaidOutBlock {
  id: string;
  description: string;
  detail: string;
  labelLines: string[];
  labelStartLine: number;
  visual?: 'fresh' | 'loading' | 'stale';
}

export interface MarginLayout extends Omit<LayoutResult, 'blocks'> {
  blocks: MarginBlock[];
}

export interface LayoutMarginInput extends Omit<LayoutInput, 'blocks'> {
  blocks: readonly RenderBlock[];
  explanations: ExplanationMap;
}

export function readExplanation(value: ExplanationInput): BlockExplanation | undefined {
  if (typeof value === 'string') {
    const label = value.trim();
    return label.length > 0 ? { label, detail: '' } : undefined;
  }
  const label = (value.label ?? value.summary ?? '').trim();
  if (label.length === 0) {
    return undefined;
  }
  return {
    label,
    detail: typeof value.detail === 'string' ? value.detail : '',
  };
}

export function asExplanationMap(explanations: ExplanationMap): Map<string, BlockExplanation> {
  const entries = explanations instanceof Map ? [...explanations] : Object.entries(explanations);
  const map = new Map<string, BlockExplanation>();
  for (const [id, value] of entries) {
    const parsed = readExplanation(value);
    if (parsed !== undefined) {
      map.set(id, parsed);
    }
  }
  return map;
}

export function blockId(block: RenderBlock): string | undefined {
  return block.id ?? block.path;
}

/**
 * Keep only explained extents and recompute depth among those. An inner
 * block whose parent was not explained becomes depth 0 (unnested).
 */
export function explainedExtents(
  blocks: readonly RenderBlock[],
  explanations: ExplanationMap,
): BlockExtent[] {
  const map = asExplanationMap(explanations);
  const seen = new Set<string>();
  const flat: RenderBlock[] = [];
  for (const block of flattenExtents(blocks)) {
    const id = blockId(block);
    if (id === undefined || !map.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    flat.push(block);
  }

  return flat.map((block) => {
    const id = blockId(block)!;
    const depth = flat.filter(
      (other) =>
        other !== block &&
        other.startLine <= block.startLine &&
        other.endLine >= block.endLine &&
        !(other.startLine === block.startLine && other.endLine === block.endLine),
    ).length;
    return {
      id,
      startLine: block.startLine,
      endLine: block.endLine,
      depth,
    };
  });
}

/** Innermost explained block that covers the caret. Ancestors stay inactive. */
export function innermostBlockId(
  blocks: readonly Pick<LaidOutBlock, 'id' | 'startLine' | 'endLine' | 'depth'>[],
  caretLine: number,
): string | undefined {
  let best: (typeof blocks)[number] | undefined;
  for (const block of blocks) {
    if (caretLine < block.startLine || caretLine > block.endLine) {
      continue;
    }
    if (!best || block.depth > best.depth) {
      best = block;
    }
  }
  return best?.id;
}

/**
 * Most editor lines one label may wrap over. Labels stay inside their own
 * block's lines, so a short block gets fewer.
 */
export const MAX_LABEL_LINES = 3;

export function layoutMargin(input: LayoutMarginInput): MarginLayout {
  const explanations = asExplanationMap(input.explanations);
  const explained = explainedExtents(input.blocks, explanations);
  const geometry = computeLayout({
    ...input,
    blocks: explained,
  });
  const charWidthPx = labelCharWidthPx(input.characterWidthPx);
  const blocked = overrunLines(geometry.blocks, input.lineCharCounts, input.characterWidthPx);

  // Labels with the same x (one Full lane, or the shared Truncate label
  // column) would be drawn on top of each other on the same editor line.
  // Place inner, shorter blocks first; outer blocks have more lines to move to.
  const takenByColumn = new Map<number, Set<number>>();
  const order = geometry.blocks
    .map((block, index) => ({ block, index }))
    .sort(
      (a, b) =>
        b.block.depth - a.block.depth ||
        a.block.endLine - a.block.startLine - (b.block.endLine - b.block.startLine) ||
        a.block.startLine - b.block.startLine,
    );

  const blocks: MarginBlock[] = new Array(geometry.blocks.length);
  for (const { block, index } of order) {
    const id = block.id ?? explained[index]?.id ?? `block-${index}`;
    const explanation = explanations.get(id);
    const description = explanation?.label ?? '';
    const width = block.labelWidthPx;
    const middle = block.startLine + Math.floor((block.endLine - block.startLine) / 2);

    let labelLines: string[] = [];
    let labelStartLine = middle;
    if (geometry.stage !== 'bracket-only' && width > 0) {
      const column = Math.round(block.labelXPx);
      const taken = takenByColumn.get(column) ?? new Set<number>();
      takenByColumn.set(column, taken);
      const wanted = wrapLabel(description, width, charWidthPx, MAX_LABEL_LINES).length;
      const slot = labelSlot(
        block.startLine,
        block.endLine,
        middle,
        wanted,
        taken,
        blocked,
        innerBlockLines(block, geometry.blocks),
      );
      if (slot !== undefined) {
        labelStartLine = slot.start;
        labelLines = wrapLabel(description, width, charWidthPx, slot.count);
        for (let line = slot.start; line < slot.start + labelLines.length; line += 1) {
          taken.add(line);
        }
      }
      // No free line in this block: the bracket stays and the hover still
      // shows the description.
    }

    blocks[index] = {
      ...block,
      id,
      description,
      detail: explanation?.detail ?? '',
      labelLines,
      labelStartLine,
    };
  }

  return { ...geometry, blocks };
}

/**
 * Lines of `block` that a block nested inside it also covers. A label there
 * sits beside the inner bracket and reads as the inner block's.
 */
function innerBlockLines(
  block: Pick<LaidOutBlock, 'startLine' | 'endLine'>,
  blocks: readonly Pick<LaidOutBlock, 'startLine' | 'endLine'>[],
): Set<number> {
  const lines = new Set<number>();
  for (const other of blocks) {
    const inside =
      other.startLine >= block.startLine &&
      other.endLine <= block.endLine &&
      !(other.startLine === block.startLine && other.endLine === block.endLine);
    if (!inside) {
      continue;
    }
    for (let line = other.startLine; line <= other.endLine; line += 1) {
      lines.add(line);
    }
  }
  return lines;
}

/**
 * Lines too long for the shared bar column (see `bracketColumnChars`). The
 * renderer draws nothing after them, so no label may go there.
 */
function overrunLines(
  blocks: readonly LaidOutBlock[],
  lineCharCounts: readonly number[] | undefined,
  characterWidthPx: number,
): Set<number> {
  const blocked = new Set<number>();
  if (!lineCharCounts || blocks.length === 0) {
    return blocked;
  }
  const anchorPx = Math.min(...blocks.map((block) => block.barXPx));
  for (const block of blocks) {
    for (let line = block.startLine; line <= block.endLine; line += 1) {
      if (lineOverrunsAnchor(lineCharCounts[line] ?? 0, characterWidthPx, anchorPx)) {
        blocked.add(line);
      }
    }
  }
  return blocked;
}

/**
 * Free run of up to `wanted` lines inside [startLine, endLine], as close to
 * the block's middle as possible. Fewer lines when the full run does not fit.
 *
 * `taken` holds lines other labels in this column use. A run with a free
 * line above and below it wins over one that touches another label, so two
 * blocks' labels do not read as one paragraph; it may give up one wrapped
 * line for that. `blocked` lines (too long to draw after) are never used.
 * `inner` lines belong to a nested block; the label avoids them when the
 * block has room elsewhere, so it is read as this block's, not the inner one's.
 */
export function labelSlot(
  startLine: number,
  endLine: number,
  middle: number,
  wanted: number,
  taken: ReadonlySet<number>,
  blocked: ReadonlySet<number> = new Set(),
  inner: ReadonlySet<number> = new Set(),
): { start: number; count: number } | undefined {
  const most = Math.min(wanted, endLine - startLine + 1);
  const fuller = Math.min(most, 2);
  const none = new Set<number>();
  const passes = [
    { separated: true, avoid: inner, least: fuller },
    { separated: false, avoid: inner, least: fuller },
    { separated: true, avoid: none, least: fuller },
    { separated: false, avoid: none, least: 1 },
  ];
  for (const { separated, avoid, least } of passes) {
    for (let count = most; count >= least; count -= 1) {
      const start = closestRun(startLine, endLine, middle, count, taken, blocked, avoid, separated);
      if (start !== undefined) {
        return { start, count };
      }
    }
  }
  return undefined;
}

function closestRun(
  startLine: number,
  endLine: number,
  middle: number,
  count: number,
  taken: ReadonlySet<number>,
  blocked: ReadonlySet<number>,
  avoid: ReadonlySet<number>,
  separated: boolean,
): number | undefined {
  const ideal = middle - Math.floor((count - 1) / 2);
  let best: number | undefined;
  for (let start = startLine; start + count - 1 <= endLine; start += 1) {
    let free = !separated || (!taken.has(start - 1) && !taken.has(start + count));
    for (let line = start; free && line < start + count; line += 1) {
      if (taken.has(line) || blocked.has(line) || avoid.has(line)) {
        free = false;
      }
    }
    if (free && (best === undefined || Math.abs(start - ideal) < Math.abs(best - ideal))) {
      best = start;
    }
  }
  return best;
}
