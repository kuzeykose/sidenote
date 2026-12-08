import { LAYOUT, lineOverrunsAnchor, type LayoutStage } from './layout';
import { LABEL } from './labels';

export type SpikeVisual = 'fresh' | 'loading' | 'stale';

export interface LabelledLayoutBlock {
  id: string;
  startLine: number;
  endLine: number;
  barXPx: number;
  labelXPx: number;
  labelWidthPx: number;
  armStartFirstPx: number;
  armStartLastPx: number;
  labelLines: readonly string[];
  labelStartLine: number;
  /** Per-block visual; falls back to the file-level `planLineDrawings` visual. */
  visual?: SpikeVisual;
}

export interface LabelledLayout {
  stage: LayoutStage;
  blocks: readonly LabelledLayoutBlock[];
}

export type BracketRole = 'single' | 'first' | 'middle' | 'last';

export interface LineLabelDraw {
  text: string;
  /** Offset from this line's estimated text end (Unicode fallback). */
  x: number;
  /** Absolute estimated px; the SVG slice places it relative to the anchor. */
  xAbsPx: number;
  skeletonWidthPx: number;
  stale: boolean;
  opacity: number;
}

export interface LineSegmentDraw {
  id: string;
  role: BracketRole;
  /** Offset from this line's estimated text end (Unicode fallback). */
  barX: number;
  armStartX: number;
  /** Absolute estimated px; the SVG slice places it relative to the anchor. */
  barAbsPx: number;
  strokeWidth: number;
  color: string;
  stale: boolean;
  opacity: number;
}

export interface LineDrawModel {
  line: number;
  lineEndPx: number;
  width: number;
  height: number;
  opacity: number;
  visual: SpikeVisual;
  segments: LineSegmentDraw[];
  labels: LineLabelDraw[];
  hoverBlockId?: string;
  slice: LineSlice;
}

/**
 * Where a line's SVG sits on screen. VS Code tells extensions neither the
 * character width nor the line height, so `chars × characterWidthPx` is only
 * a guess at where a line's text ends, and the error grows with line length.
 *
 * So nothing is placed relative to the text end. Every line's slice is
 * pinned to one shared anchor column (the layout's leftmost bar), which CSS
 * resolves in `ch` — the editor font's real character width. Bars and labels
 * sit fixed px right of the anchor, so they line up on every line. Arms are
 * drawn from x = 0 and clipped by the slice box, which starts at the real
 * text end (+ arm inset).
 */
export interface LineSlice {
  /** Real columns from this line's text end to the anchor. */
  anchorOffsetColumns: number;
  /** SVG x of the anchor column. */
  leftRunPx: number;
  /** SVG width; the part right of the anchor is `widthPx - leftRunPx`. */
  widthPx: number;
  /** Estimated px of the anchor column, to map absolute px into the SVG. */
  anchorPx: number;
}

export const COLORS = {
  bracketInactive: '#4A4A4A',
  bracketActive: '#737373',
  bracketHover: '#8A8A8A',
  labelInactive: '#707070',
  labelActive: '#909090',
  labelHover: '#B0B0B0',
  skeleton: '#4A4A4A',
} as const;

export const ACTIVE_STROKE = 1.25;
export const INACTIVE_STROKE = 1;

export function planLineDrawings(
  layout: LabelledLayout,
  lineChars: readonly number[],
  characterWidthPx: number,
  lineHeightPx: number,
  visual: SpikeVisual,
  activeBlockId: string | undefined,
): LineDrawModel[] {
  const covered = new Set<number>();
  for (const block of layout.blocks) {
    for (let line = block.startLine; line <= block.endLine; line++) {
      covered.add(line);
    }
  }

  let anchorPx = Number.POSITIVE_INFINITY;
  for (const block of layout.blocks) {
    anchorPx = Math.min(anchorPx, block.barXPx);
  }
  const anchorColumns = anchorPx / Math.max(0.1, characterWidthPx);

  const models: LineDrawModel[] = [];
  for (const line of [...covered].sort((a, b) => a - b)) {
    const chars = lineChars[line] ?? 0;
    // A middle line longer than the bar column: the bracket breaks here
    // instead of jogging right past the text (see `bracketColumnChars`).
    if (lineOverrunsAnchor(chars, characterWidthPx, anchorPx)) {
      continue;
    }
    const lineEndPx = chars * characterWidthPx;
    const covering = layout.blocks.filter(
      (block) => line >= block.startLine && line <= block.endLine,
    );
    const segments = covering.map((block) =>
      segmentFor(block, line, lineEndPx, activeBlockId, visual),
    );
    const labels = covering.flatMap((block) =>
      labelsFor(block, line, lineEndPx, layout.stage, visual),
    );
    const lineVisual = visualForCovering(covering, visual);

    let contentRight = 1;
    for (const segment of segments) {
      contentRight = Math.max(contentRight, segment.barX + 2);
    }
    for (const label of labels) {
      contentRight = Math.max(
        contentRight,
        label.x + (visual === 'loading' ? label.skeletonWidthPx : estimateTextWidth(label.text)),
      );
    }

    const slice = sliceFor(segments, labels, visual, chars, lineEndPx, anchorPx, anchorColumns);

    models.push({
      line,
      lineEndPx,
      slice,
      width: Math.ceil(contentRight + 8),
      height: Math.max(1, Math.round(lineHeightPx)),
      opacity: lineVisual === 'stale' ? 0.5 : lineVisual === 'loading' ? 0.55 : 1,
      visual: lineVisual,
      segments,
      labels,
      hoverBlockId: innermostCoveringId(covering),
    });
  }
  return models;
}

export interface LineSliceCss {
  contentText: string;
  width: string;
  height: string;
  margin: string;
  textDecoration: string;
}

/**
 * `after` attachment CSS for a line slice (see `LineSlice`).
 *
 * The SVG is a `background`, not `contentIconPath`: Chromium draws a
 * `content: url()` image at its intrinsic size and ignores the box's
 * width/height, so it can be neither stretched to the row nor aligned to a
 * column. VS Code has no `background` option, so it rides on
 * `textDecoration` (VS Code writes it into the rule as `text-decoration:…;`,
 * a long-standing extension idiom).
 *
 * - The box starts at the real text end + arm inset and ends `R` px right of
 *   the anchor column: `calc(<columns>ch + <R − inset>px)`.
 * - The SVG is right-aligned, so its anchor lands on the real anchor column
 *   on every line. Arm overflow on the left is clipped by the box.
 * - Height is `1lh` and the SVG stretches to it (`100%`), so stems meet
 *   edge-to-edge whatever the real line height is.
 */
export function lineSliceCss(model: Pick<LineDrawModel, 'slice'>, svgUri: string): LineSliceCss {
  const { anchorOffsetColumns, leftRunPx, widthPx } = model.slice;
  const inset = LAYOUT.armInsetPx;
  const rightPx = widthPx - leftRunPx;
  const columns = Number(anchorOffsetColumns.toFixed(4));
  return {
    contentText: '',
    width: `max(${rightPx}px, calc(${columns}ch + ${rightPx - inset}px))`,
    height: '1lh',
    margin: `0 0 0 ${inset}px`,
    textDecoration: `none; vertical-align: top; background: url("${svgUri}") right top / ${widthPx}px 100% no-repeat`,
  };
}

export function buildLineSvg(model: LineDrawModel, activeBlockId?: string): string {
  const { widthPx, leftRunPx, anchorPx } = model.slice;
  const local = (absPx: number): number => leftRunPx + absPx - anchorPx;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${model.height}" viewBox="0 0 ${widthPx} ${model.height}" preserveAspectRatio="none">`,
    `<g opacity="${model.opacity}">`,
  ];

  for (const segment of model.segments) {
    // Arms run from the slice's left edge; the CSS box clips them at the text.
    const placed = { ...segment, barX: local(segment.barAbsPx), armStartX: 0 };
    const path = bracketPaths(placed, model.height, model.visual);
    parts.push(withOpacity(path, segment.opacity, model.opacity));
  }

  if (model.visual === 'loading') {
    for (const original of model.labels) {
      const label = { ...original, x: local(original.xAbsPx) };
      const y = Math.round(model.height / 2 - 3);
      parts.push(
        `<rect x="${label.x.toFixed(1)}" y="${y}" width="${label.skeletonWidthPx.toFixed(1)}" height="6" rx="1.5" fill="${COLORS.skeleton}"/>`,
      );
    }
  } else {
    for (const original of model.labels) {
      const label = { ...original, x: local(original.xAbsPx) };
      const fill =
        !label.stale && labelBelongsTo(model, original, activeBlockId)
          ? COLORS.labelActive
          : COLORS.labelInactive;
      const y = Math.round(model.height * 0.72);
      const pieces: string[] = [];
      if (label.stale) {
        const cx = Math.max(2, label.x - 6).toFixed(1);
        const cy = (y - 4).toFixed(1);
        pieces.push(`<circle cx="${cx}" cy="${cy}" r="2" fill="${COLORS.labelInactive}"/>`);
      }
      pieces.push(
        `<text x="${label.x.toFixed(1)}" y="${y}" fill="${fill}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-style="italic">${escapeXml(label.text)}</text>`,
      );
      parts.push(withOpacity(pieces.join(''), label.opacity, model.opacity));
    }
  }

  parts.push('</g></svg>');
  return parts.join('');
}

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function buildLineUnicode(
  model: LineDrawModel,
  characterWidthPx: number,
  showLabels: boolean,
): string {
  const widthChars = Math.max(8, Math.ceil(model.width / characterWidthPx) + 2);
  const cells = Array.from({ length: widthChars }, () => ' ');

  for (const segment of model.segments) {
    const barCol = clampIndex(Math.round(segment.barX / characterWidthPx), cells.length);
    const armCol = clampIndex(Math.round(segment.armStartX / characterWidthPx), cells.length);
    const barChar =
      segment.role === 'first' ? '┐' : segment.role === 'last' ? '┘' : segment.role === 'single' ? '┤' : '│';
    cells[barCol] = barChar;
    if (segment.role === 'first' || segment.role === 'last' || segment.role === 'single') {
      const from = Math.min(armCol, barCol);
      const to = Math.max(armCol, barCol);
      for (let col = from; col < to; col++) {
        if (cells[col] === ' ') {
          cells[col] = '─';
        }
      }
    }
  }

  let text = cells.join('').replace(/\s+$/, '');
  if (showLabels) {
    const label = model.labels.map((item) => item.text).join(' · ');
    if (label) {
      text = `${text} ${label}`;
    }
  }
  return text.length === 0 ? '│' : text;
}

function segmentFor(
  block: LabelledLayoutBlock,
  line: number,
  lineEndPx: number,
  activeBlockId: string | undefined,
  visual: SpikeVisual,
): LineSegmentDraw {
  const role = roleFor(block, line);
  const armStartAbsolute =
    role === 'last' ? block.armStartLastPx : block.armStartFirstPx;
  const blockVisual = block.visual ?? visual;
  const stale = blockVisual === 'stale';
  const loading = visual === 'loading' || blockVisual === 'loading';
  const active = !stale && !loading && visual === 'fresh' && block.id === activeBlockId;
  return {
    id: block.id,
    role,
    barX: Math.max(1, block.barXPx - lineEndPx),
    armStartX: Math.max(0, armStartAbsolute - lineEndPx),
    barAbsPx: block.barXPx,
    strokeWidth: active ? ACTIVE_STROKE : INACTIVE_STROKE,
    color: loading ? COLORS.bracketInactive : active ? COLORS.bracketActive : COLORS.bracketInactive,
    stale,
    opacity: stale && visual !== 'stale' ? 0.5 : 1,
  };
}

function labelsFor(
  block: LabelledLayoutBlock,
  line: number,
  lineEndPx: number,
  stage: LayoutStage,
  visual: SpikeVisual,
): LineLabelDraw[] {
  if (stage === 'bracket-only' || block.labelLines.length === 0) {
    return [];
  }
  const index = line - block.labelStartLine;
  if (index < 0 || index >= block.labelLines.length) {
    return [];
  }
  const widths = visual === 'loading' ? [0.88, 0.62] : [];
  const stale = (block.visual ?? visual) === 'stale';
  return [
    {
      text: block.labelLines[index] ?? '',
      x: Math.max(0, block.labelXPx - lineEndPx),
      xAbsPx: block.labelXPx,
      skeletonWidthPx: block.labelWidthPx * (widths[index] ?? 0.75),
      stale,
      opacity: stale && visual !== 'stale' ? 0.5 : 1,
    },
  ];
}

function sliceFor(
  segments: readonly LineSegmentDraw[],
  labels: readonly LineLabelDraw[],
  visual: SpikeVisual,
  chars: number,
  lineEndPx: number,
  anchorPx: number,
  anchorColumns: number,
): LineSlice {
  const hasArm = segments.some((segment) => segment.role !== 'middle');
  // Room left of the anchor for arms to reach the text. Generous, because the
  // real distance is in real columns; the box clips whatever is not needed.
  const leftRunPx = hasArm
    ? Math.ceil(Math.max(0, anchorPx - lineEndPx) * 1.5) + 64
    : 4;
  let rightPx = 2;
  for (const segment of segments) {
    rightPx = Math.max(rightPx, segment.barAbsPx - anchorPx + 2);
  }
  for (const label of labels) {
    rightPx = Math.max(
      rightPx,
      label.xAbsPx - anchorPx + (visual === 'loading' ? label.skeletonWidthPx : estimateTextWidth(label.text)),
    );
  }
  return {
    anchorOffsetColumns: anchorColumns - chars,
    leftRunPx,
    widthPx: Math.ceil(leftRunPx + rightPx + 8),
    anchorPx,
  };
}

function visualForCovering(
  covering: readonly LabelledLayoutBlock[],
  visual: SpikeVisual,
): SpikeVisual {
  if (visual === 'loading') {
    return 'loading';
  }
  if (covering.length > 0 && covering.every((block) => (block.visual ?? visual) === 'stale')) {
    return 'stale';
  }
  return 'fresh';
}

function withOpacity(markup: string, elementOpacity: number, lineOpacity: number): string {
  if (elementOpacity === 1 || lineOpacity !== 1) {
    return markup;
  }
  return `<g opacity="${elementOpacity}">${markup}</g>`;
}

function bracketPaths(segment: LineSegmentDraw, height: number, visual: SpikeVisual): string {
  const x = segment.barX.toFixed(1);
  const mid = height / 2;
  const armY = mid.toFixed(1);
  const armX = Math.min(segment.armStartX, segment.barX - 1).toFixed(1);
  const pieces: string[] = [];

  // Loading keeps stroked dashes. Fresh/stale verticals use filled rects so
  // adjacent per-line slices meet edge-to-edge (strokes are centered and clip
  // at y=0 / y=height, which reintroduces the dashed gaps).
  if (visual === 'loading') {
    const dash = ' stroke-dasharray="3.5 3"';
    const common = `fill="none" stroke="${segment.color}" stroke-width="${segment.strokeWidth}" stroke-linecap="square"${dash}`;
    if (segment.role === 'middle') {
      pieces.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" ${common}/>`);
    } else if (segment.role === 'first') {
      pieces.push(`<line x1="${armX}" y1="${armY}" x2="${x}" y2="${armY}" ${common}/>`);
      pieces.push(`<line x1="${x}" y1="${armY}" x2="${x}" y2="${height}" ${common}/>`);
    } else if (segment.role === 'last') {
      pieces.push(`<line x1="${x}" y1="0" x2="${x}" y2="${armY}" ${common}/>`);
      pieces.push(`<line x1="${armX}" y1="${armY}" x2="${x}" y2="${armY}" ${common}/>`);
    } else {
      pieces.push(`<line x1="${armX}" y1="2" x2="${x}" y2="2" ${common}/>`);
      pieces.push(`<line x1="${x}" y1="2" x2="${x}" y2="${height - 2}" ${common}/>`);
      pieces.push(`<line x1="${armX}" y1="${height - 2}" x2="${x}" y2="${height - 2}" ${common}/>`);
    }
    return pieces.join('');
  }

  const sw = segment.strokeWidth;
  const barLeft = (segment.barX - sw / 2).toFixed(1);
  const armStroke = `fill="none" stroke="${segment.color}" stroke-width="${sw}" stroke-linecap="square"`;
  if (segment.role === 'middle') {
    pieces.push(
      `<rect x="${barLeft}" y="0" width="${sw}" height="${height}" fill="${segment.color}"/>`,
    );
  } else if (segment.role === 'first') {
    pieces.push(`<line x1="${armX}" y1="${armY}" x2="${x}" y2="${armY}" ${armStroke}/>`);
    pieces.push(
      `<rect x="${barLeft}" y="${mid}" width="${sw}" height="${Math.max(0, height - mid)}" fill="${segment.color}"/>`,
    );
  } else if (segment.role === 'last') {
    pieces.push(
      `<rect x="${barLeft}" y="0" width="${sw}" height="${mid}" fill="${segment.color}"/>`,
    );
    pieces.push(`<line x1="${armX}" y1="${armY}" x2="${x}" y2="${armY}" ${armStroke}/>`);
  } else {
    pieces.push(`<line x1="${armX}" y1="2" x2="${x}" y2="2" ${armStroke}/>`);
    pieces.push(
      `<rect x="${barLeft}" y="2" width="${sw}" height="${Math.max(0, height - 4)}" fill="${segment.color}"/>`,
    );
    pieces.push(`<line x1="${armX}" y1="${height - 2}" x2="${x}" y2="${height - 2}" ${armStroke}/>`);
  }

  return pieces.join('');
}

function roleFor(block: LabelledLayoutBlock, line: number): BracketRole {
  if (block.startLine === block.endLine) {
    return 'single';
  }
  if (line === block.startLine) {
    return 'first';
  }
  if (line === block.endLine) {
    return 'last';
  }
  return 'middle';
}

function estimateTextWidth(text: string): number {
  return text.length * LABEL.fontCharWidthPx;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clampIndex(value: number, length: number): number {
  return Math.max(0, Math.min(length - 1, value));
}

/** Smallest span among blocks covering this line — the margin label under the pointer. */
function innermostCoveringId(
  covering: readonly Pick<LabelledLayoutBlock, 'id' | 'startLine' | 'endLine'>[],
): string | undefined {
  let best: (typeof covering)[number] | undefined;
  for (const block of covering) {
    if (!best) {
      best = block;
      continue;
    }
    const span = block.endLine - block.startLine;
    const bestSpan = best.endLine - best.startLine;
    if (span < bestSpan) {
      best = block;
    }
  }
  return best?.id;
}

function labelBelongsTo(
  model: LineDrawModel,
  label: LineLabelDraw,
  activeBlockId: string | undefined,
): boolean {
  if (!activeBlockId) {
    return false;
  }
  return model.segments.some(
    (segment) => segment.id === activeBlockId && Math.abs(segment.barX + LAYOUT.labelInsetPx - label.x) < 1,
  );
}
