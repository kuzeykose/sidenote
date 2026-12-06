/**
 * Product Layout A pipeline: explanations in, labelled geometry out.
 *
 * vscode-free. decorations.ts draws this. Does not call an LLM, read the
 * cache, or run Explain — callers inject `block id → text`.
 */
import {
  computeLayout,
  flattenExtents,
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

export function layoutMargin(input: LayoutMarginInput): MarginLayout {
  const explanations = asExplanationMap(input.explanations);
  const explained = explainedExtents(input.blocks, explanations);
  const geometry = computeLayout({
    ...input,
    blocks: explained,
  });
  const charWidthPx = labelCharWidthPx(input.characterWidthPx);
  const maxLabelLines: 1 | 2 = geometry.labelMaxLines === 2 ? 2 : 1;

  const blocks: MarginBlock[] = geometry.blocks.map((block, index) => {
    const id = block.id ?? explained[index]?.id ?? `block-${index}`;
    const explanation = explanations.get(id);
    const description = explanation?.label ?? '';
    const width = block.labelWidthPx;
    const labelLines =
      geometry.stage === 'bracket-only' || width === 0
        ? []
        : wrapLabel(description, width, charWidthPx, maxLabelLines);
    const span = block.endLine - block.startLine;
    return {
      ...block,
      id,
      description,
      detail: explanation?.detail ?? '',
      labelLines,
      labelStartLine: block.startLine + Math.floor(span / 2),
    };
  });

  return { ...geometry, blocks };
}
