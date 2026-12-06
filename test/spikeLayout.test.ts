import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LAYOUT, availableSpacePx, stageForSpace } from '../src/render/layout';
import {
  editorLineHeightPx,
  goldenLineHeightRatio,
  ellipsis,
  estimatedCharWidthPx,
  layoutSpike,
  visibleCharCount,
  wrapLabel,
} from '../src/render/spikeLayout';
import {
  SPIKE_BLOCK_SPECS,
  SPIKE_FIXTURE_SOURCE,
  locateSpikeBlocks,
} from '../src/render/spikeFixture';

const root = fileURLToPath(new URL('..', import.meta.url));

const unnested = [
  {
    id: 'a',
    startLine: 0,
    endLine: 10,
    depth: 0,
    description: 'Creates the VPC and public subnets for the load balancer.',
    firstLineChars: 40,
    lastLineChars: 1,
  },
];

describe('spike label wrapping and measurements', () => {
  it('wraps Full labels onto two lines and ellipsizes Truncate', () => {
    const text = 'Creates the VPC and public subnets for the load balancer.';
    const two = wrapLabel(text, 200, 6, 2);
    expect(two.length).toBe(2);
    expect(two.join(' ')).toContain('VPC');
    const one = wrapLabel(text, 104, 6, 1);
    expect(one).toHaveLength(1);
    expect(one[0]?.endsWith('…')).toBe(true);
  });

  it('ellipsis and tab-aware widths', () => {
    expect(ellipsis('abcd', 4)).toBe('abcd');
    expect(ellipsis('abcde', 4)).toBe('abc…');
    expect(visibleCharCount('\tfoo', 4)).toBe(7);
    expect(estimatedCharWidthPx(14)).toBeCloseTo(8.4);
    expect(goldenLineHeightRatio('linux')).toBe(1.35);
    expect(goldenLineHeightRatio('darwin')).toBe(1.5);
    expect(editorLineHeightPx(14, 0, 'linux')).toBe(Math.ceil(14 * 1.35));
    expect(editorLineHeightPx(14, 0, 'darwin')).toBe(Math.ceil(14 * 1.5));
    expect(editorLineHeightPx(14, 1.5)).toBe(Math.ceil(14 * 1.5));
    expect(editorLineHeightPx(14, 20)).toBe(20);
  });
});

describe('layoutSpike', () => {
  it('attaches wrapped label lines on top of #10 geometry', () => {
    const layout = layoutSpike({
      editorWidthPx: LAYOUT.mockFullEditorWidthPx,
      longestLineChars: LAYOUT.mockLongestLineChars,
      characterWidthPx: LAYOUT.characterWidthPx,
      blocks: unnested,
    });
    expect(layout.stage).toBe('full');
    expect(layout.gapPx).toBe(36);
    expect(layout.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(200);
    expect(layout.blocks[0]?.labelLines.length).toBeGreaterThanOrEqual(1);
    expect(layout.blocks[0]?.id).toBe('a');
  });

  it('Truncate: one ellipsis line; Bracket-only: no label lines', () => {
    const truncated = layoutSpike({
      editorWidthPx: LAYOUT.mockTruncateEditorWidthPx,
      longestLineChars: LAYOUT.mockLongestLineChars,
      characterWidthPx: LAYOUT.characterWidthPx,
      blocks: unnested,
    });
    expect(truncated.stage).toBe('truncate');
    expect(truncated.blocks[0]?.labelLines).toHaveLength(1);
    expect(truncated.blocks[0]?.labelLines[0]).toMatch(/…$/);

    const brackets = layoutSpike({
      editorWidthPx: LAYOUT.mockBracketOnlyEditorWidthPx,
      longestLineChars: LAYOUT.mockLongestLineChars,
      characterWidthPx: LAYOUT.characterWidthPx,
      blocks: unnested,
    });
    expect(brackets.stage).toBe('bracket-only');
    expect(brackets.blocks[0]?.labelLines).toEqual([]);
  });

  it('stageOverride draws Full labels even when space is negative', () => {
    const layout = layoutSpike({
      editorWidthPx: LAYOUT.mockFullEditorWidthPx,
      longestLineChars: 96,
      characterWidthPx: LAYOUT.characterWidthPx,
      stageOverride: 'full',
      blocks: unnested,
    });
    expect(layout.stage).toBe('full');
    expect(layout.spacePx).toBeLessThan(0);
    expect(layout.blocks[0]?.labelLines.length).toBeGreaterThan(0);
    expect(layout.gapPx).toBe(36);
  });
});

describe('spike fixture', () => {
  it('keeps fixtures/spike-nested.ts in sync with the embedded source', () => {
    const onDisk = readFileSync(join(root, 'fixtures/spike-nested.ts'), 'utf8');
    expect(onDisk).toBe(SPIKE_FIXTURE_SOURCE);
  });

  it('keeps the longest line short enough that mock 830px is Full', () => {
    const longest = Math.max(...SPIKE_FIXTURE_SOURCE.split('\n').map((line) => line.length));
    expect(longest).toBeLessThanOrEqual(LAYOUT.mockLongestLineChars);
    expect(
      stageForSpace(
        availableSpacePx({
          editorWidthPx: LAYOUT.mockFullEditorWidthPx,
          characterWidthPx: LAYOUT.characterWidthPx,
          longestLineChars: longest,
        }),
      ),
    ).toBe('full');
  });

  it('locates nested processOrder / applyDiscount / charge plus sibling listOrders', () => {
    const blocks = locateSpikeBlocks(SPIKE_FIXTURE_SOURCE);
    expect(blocks.map((block) => block.id)).toEqual(SPIKE_BLOCK_SPECS.map((spec) => spec.id));
    const byId = Object.fromEntries(blocks.map((block) => [block.id, block]));
    expect(byId.processOrder?.depth).toBe(0);
    expect(byId.listOrders?.depth).toBe(0);
    expect(byId.applyDiscount?.depth).toBe(1);
    expect(byId.charge?.depth).toBe(1);
    expect(byId.applyDiscount?.startLine).toBeGreaterThan(byId.processOrder!.startLine);
    expect(byId.applyDiscount?.endLine).toBeLessThan(byId.processOrder!.endLine);
    expect(byId.charge?.startLine).toBeGreaterThan(byId.applyDiscount!.endLine);
  });
});
