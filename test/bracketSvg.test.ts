import { describe, expect, it } from 'vitest';
import {
  buildLineSvg,
  buildLineUnicode,
  lineSvgAttachmentSize,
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
    expect(svg).toContain(`viewBox="0 0 ${mid!.width} ${mid!.height}"`);
    expect(svg).toContain('preserveAspectRatio="none"');
    expect(svg).toContain(`height="${mid!.height}" fill="#`);
    expect(svg).not.toContain('stroke-dasharray');
    expect(svg).not.toMatch(/<line[^>]*y1="0"[^>]*y2="19"/);

    // Slice CSS height follows the host line box — not the px guess.
    expect(lineSvgAttachmentSize(mid!)).toEqual({
      width: `${mid!.width}px`,
      height: '1lh',
      margin: '0 0 0 0',
    });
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
