import { describe, expect, it } from 'vitest';
import {
  buildLineSvg,
  buildLineUnicode,
  lineSliceCss,
  planLineDrawings,
  svgDataUri,
} from '../src/render/bracketSvg';
import { LAYOUT } from '../src/render/layout';
import { layoutSpike } from '../src/render/spikeLayout';
import { COPY_COMMAND, REGENERATE_COMMAND, buildHoverMarkdown } from '../src/render/hover';
import { SPIKE_FIXTURE_SOURCE, locateSpikeBlocks } from '../src/render/spikeFixture';

describe('bracket SVG / unicode planners', () => {
  const located = locateSpikeBlocks(SPIKE_FIXTURE_SOURCE);
  const lineChars = SPIKE_FIXTURE_SOURCE.split('\n').map((line) => line.length);
  const layout = layoutSpike({
    editorWidthPx: 1400,
    longestLineChars: Math.max(...lineChars),
    characterWidthPx: LAYOUT.characterWidthPx,
    lineCharCounts: lineChars,
    blocks: located.map((block) => ({
      id: block.id,
      startLine: block.startLine,
      endLine: block.endLine,
      depth: block.depth,
      description: block.label,
      firstLineChars: block.firstLineChars,
      lastLineChars: block.lastLineChars,
    })),
  });

  it('composites nested lanes onto shared lines (one model per line)', () => {
    const models = planLineDrawings(layout, lineChars, LAYOUT.characterWidthPx, 19, 'fresh', 'applyDiscount');
    const inner = layout.blocks.find((block) => block.id === 'applyDiscount');
    expect(inner).toBeDefined();
    const first = models.find((model) => model.line === inner!.startLine);
    const last = models.find((model) => model.line === inner!.endLine);
    const mid = models.find((model) => model.line === inner!.startLine + 1);
    expect(first?.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'first')).toBe(true);
    expect(last?.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'last')).toBe(true);
    expect(mid?.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'middle')).toBe(true);
    expect(first?.segments.some((segment) => segment.id === 'processOrder')).toBe(true);
  });

  it('draws italic SVG text; loading uses dashed strokes and skeleton rects', () => {
    const models = planLineDrawings(layout, lineChars, LAYOUT.characterWidthPx, 19, 'fresh', 'applyDiscount');
    const first = models.find((model) =>
      model.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'first'),
    );
    expect(first).toBeDefined();
    expect(buildLineSvg(first!, 'applyDiscount')).toContain('stroke-width="1.25"');
    expect(buildLineSvg(first!, 'applyDiscount')).toContain('<rect');
    const labeled = models.find((model) => model.labels.length > 0);
    expect(labeled).toBeDefined();
    const svg = buildLineSvg(labeled!, 'applyDiscount');
    expect(svg).toContain('font-style="italic"');
    expect(svgDataUri(svg).startsWith('data:image/svg+xml;utf8,')).toBe(true);

    const loading = planLineDrawings(layout, lineChars, LAYOUT.characterWidthPx, 19, 'loading', undefined);
    const loadingLabeled = loading.find((model) => model.labels.length > 0);
    expect(loadingLabeled).toBeDefined();
    const loadingSvg = buildLineSvg(loadingLabeled!);
    expect(loadingSvg).toContain('stroke-dasharray="3.5 3"');
    expect(loadingSvg).toContain('<rect');
    expect(loadingSvg).not.toContain('<text');
  });

  it('draws middle verticals as edge-to-edge filled rects (not stroked lines)', () => {
    const models = planLineDrawings(layout, lineChars, LAYOUT.characterWidthPx, 19, 'fresh', 'applyDiscount');
    const mid = models.find((model) =>
      model.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'middle'),
    );
    expect(mid).toBeDefined();
    const svg = buildLineSvg(mid!);
    expect(svg).toContain(`viewBox="0 0 ${mid!.slice.widthPx} ${mid!.height}"`);
    expect(svg).toContain('preserveAspectRatio="none"');
    expect(svg).toContain(`height="${mid!.height}" fill="#`);
    expect(svg).not.toContain('stroke-dasharray');
    expect(svg).not.toMatch(/<line[^>]*y1="0"[^>]*y2="19"/);

    // The SVG is a background stretched to the host row (`1lh`), not a
    // content image (Chromium ignores the box size for those).
    const css = lineSliceCss(mid!, 'data:x');
    expect(css.contentText).toBe('');
    expect(css.height).toBe('1lh');
    expect(css.textDecoration).toContain('vertical-align: top');
    expect(css.textDecoration).toContain(`url("data:x") right top / ${mid!.slice.widthPx}px 100% no-repeat`);
  });

  it('puts each bar and label at the same real column on every line, whatever the real char width', () => {
    const estimated = LAYOUT.characterWidthPx;
    const models = planLineDrawings(layout, lineChars, estimated, 19, 'fresh', undefined);
    expect(new Set(models.map((model) => model.lineEndPx)).size).toBeGreaterThan(1);

    for (const realCh of [estimated * 0.85, estimated, estimated * 1.15]) {
      // Lay the slice out the way CSS does: box starts at the real text end +
      // margin, width from the calc(), SVG right-aligned inside it.
      const placed = models.map((model) => {
        const css = lineSliceCss(model, 'data:x');
        const match = /^max\(([\d.]+)px, calc\((-?[\d.]+)ch \+ (-?[\d.]+)px\)\)$/.exec(css.width);
        expect(match).not.toBeNull();
        const [minPx, ch, px] = match!.slice(1).map(Number) as [number, number, number];
        const boxLeft = (lineChars[model.line] ?? 0) * realCh + LAYOUT.armInsetPx;
        const boxRight = boxLeft + Math.max(minPx, ch * realCh + px);
        const svgLeft = boxRight - model.slice.widthPx;
        const local = (abs: number) => svgLeft + model.slice.leftRunPx + abs - model.slice.anchorPx;
        return { model, boxLeft, local };
      });

      for (const block of layout.blocks) {
        const bars = placed.flatMap(({ model, local }) =>
          model.segments.filter((s) => s.id === block.id).map((s) => local(s.barAbsPx)),
        );
        expect(bars.length).toBe(block.endLine - block.startLine + 1);
        for (const x of bars) {
          expect(x).toBeCloseTo(bars[0]!, 6);
        }
      }
      const labelXs = placed.flatMap(({ model, local }) =>
        model.labels.filter((l) => l.xAbsPx === layout.blocks[0]!.labelXPx).map((l) => local(l.xAbsPx)),
      );
      for (const x of labelXs) {
        expect(x).toBeCloseTo(labelXs[0]!, 6);
      }
      // Arms are drawn from x = 0, so they always reach the clipped box edge.
      for (const { model, boxLeft, local } of placed) {
        if (model.segments.some((s) => s.role !== 'middle')) {
          expect(local(model.slice.anchorPx) - model.slice.leftRunPx).toBeLessThanOrEqual(boxLeft + 1e-6);
        }
      }
    }
  });

  it('dims a stale sibling independently and draws a stale dot on its label', () => {
    const mixed = {
      ...layout,
      blocks: layout.blocks.map((block) =>
        block.id === 'applyDiscount' ? { ...block, visual: 'stale' as const } : block,
      ),
    };
    const models = planLineDrawings(mixed, lineChars, LAYOUT.characterWidthPx, 19, 'fresh', undefined);
    const staleFirst = models.find((model) =>
      model.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'first'),
    );
    const staleLabeled = models.find((model) =>
      model.labels.some((label) => label.stale && label.text.length > 0),
    );
    const parentOnly = models.find(
      (model) =>
        model.segments.some((segment) => segment.id === 'processOrder') &&
        !model.segments.some((segment) => segment.id === 'applyDiscount'),
    );
    expect(staleFirst).toBeDefined();
    expect(staleFirst?.segments.find((segment) => segment.id === 'applyDiscount')?.stale).toBe(true);
    expect(staleLabeled).toBeDefined();
    expect(staleLabeled?.labels.some((label) => label.stale)).toBe(true);

    const staleSvg = buildLineSvg(staleLabeled!);
    expect(staleSvg).toContain('<circle');
    expect(staleSvg).toContain('opacity="0.5"');
    expect(staleSvg).toContain('fill="#707070"');

    expect(parentOnly).toBeDefined();
    const parentSvg = buildLineSvg(parentOnly!);
    expect(parentSvg).not.toContain('<circle');
    expect(parentSvg).toContain('opacity="1"');
  });

  it('unicode mode emits box-drawing in a single after-string per line', () => {
    const models = planLineDrawings(layout, lineChars, LAYOUT.characterWidthPx, 19, 'fresh', undefined);
    const firstInner = models.find((model) =>
      model.segments.some((segment) => segment.id === 'applyDiscount' && segment.role === 'first'),
    );
    const labeled = models.find((model) =>
      model.labels.some((label) => label.text.includes('Applies the coupon')),
    );
    const text = buildLineUnicode(firstInner!, LAYOUT.characterWidthPx, true);
    expect(text).toMatch(/[┐│┤]/);
    expect(labeled).toBeDefined();
    expect(buildLineUnicode(labeled!, LAYOUT.characterWidthPx, true)).toContain('Applies the coupon');
  });
});

describe('hover markdown', () => {
  it('includes command URIs for Full/Truncate and the one-line label in Bracket-only', () => {
    const withActions = buildHoverMarkdown({
      label: 'one-liner',
      detail: 'longer detail\npercent is 0–100.\nInputs: total.',
      showActions: true,
      blockId: 'applyDiscount',
    });
    expect(withActions).toContain('longer detail\n\npercent is 0–100.\n\nInputs: total.');
    expect(withActions).toContain(`command:${REGENERATE_COMMAND}?`);
    expect(withActions).toContain(`command:${COPY_COMMAND}?`);

    const compact = buildHoverMarkdown({
      label: 'one-liner',
      detail: 'longer detail',
      showActions: false,
      blockId: 'applyDiscount',
    });
    expect(compact).toBe('one-liner');
    expect(compact).not.toContain('command:');
  });
});
