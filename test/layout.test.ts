import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LAYOUT,
  availableSpacePx,
  computeLayout,
  editorLineHeightPx,
  ellipsis,
  estimatedCharWidthPx,
  stageForSpace,
  visibleCharCount,
  wrapLabel,
  type LayoutBlockInput,
} from '../src/render/layout';
import {
  SPIKE_BLOCK_SPECS,
  SPIKE_FIXTURE_SOURCE,
  locateSpikeBlocks,
} from '../src/render/spikeFixture';

const root = fileURLToPath(new URL('..', import.meta.url));

const mockSpace = (editorWidthPx: number) =>
  availableSpacePx({
    editorWidthPx,
    longestLineChars: LAYOUT.mockLongestLineChars,
  });

describe('Layout A space and stages', () => {
  it('matches the notes table for an 57-character line', () => {
    expect(LAYOUT.mockLongestLineChars * LAYOUT.characterWidthPx).toBeCloseTo(478.8);
    expect(mockSpace(LAYOUT.mockFullEditorWidthPx)).toBeCloseTo(251.2);
    expect(mockSpace(LAYOUT.mockTruncateEditorWidthPx)).toBeCloseTo(181.2);
    expect(mockSpace(LAYOUT.mockBracketOnlyEditorWidthPx)).toBeCloseTo(47.2);

    expect(stageForSpace(mockSpace(LAYOUT.mockFullEditorWidthPx))).toBe('full');
    expect(stageForSpace(mockSpace(LAYOUT.mockTruncateEditorWidthPx))).toBe('truncate');
    expect(stageForSpace(mockSpace(LAYOUT.mockBracketOnlyEditorWidthPx))).toBe('bracket-only');
  });

  it('uses the published thresholds', () => {
    expect(stageForSpace(250)).toBe('full');
    expect(stageForSpace(249)).toBe('truncate');
    expect(stageForSpace(155)).toBe('truncate');
    expect(stageForSpace(154)).toBe('bracket-only');
  });
});

describe('computeLayout', () => {
  const unnested: LayoutBlockInput[] = [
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

  it('Full: 36px gap and labels between 200 and 280px', () => {
    const layout = computeLayout({
      editorWidthPx: LAYOUT.mockFullEditorWidthPx,
      longestLineChars: LAYOUT.mockLongestLineChars,
      blocks: unnested,
    });
    expect(layout.stage).toBe('full');
    expect(layout.gapPx).toBe(36);
    expect(layout.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(200);
    expect(layout.blocks[0]?.labelWidthPx).toBeLessThanOrEqual(280);
    expect(layout.blocks[0]?.labelLines.length).toBeGreaterThanOrEqual(1);
    expect(layout.blocks[0]?.barXPx).toBeCloseTo(
      LAYOUT.mockLongestLineChars * LAYOUT.characterWidthPx + 36,
    );
  });

  it('Truncate: one ellipsis line, labels never below 104px', () => {
    const layout = computeLayout({
      editorWidthPx: LAYOUT.mockTruncateEditorWidthPx,
      longestLineChars: LAYOUT.mockLongestLineChars,
      blocks: unnested,
    });
    expect(layout.stage).toBe('truncate');
    expect(layout.gapPx).toBe(36);
    expect(layout.blocks[0]?.labelLines).toHaveLength(1);
    expect(layout.blocks[0]?.labelLines[0]).toMatch(/…$/);
    expect(layout.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(LAYOUT.minLabelWidthPx);
  });

  it('Bracket-only: no labels, 16px gap', () => {
    const layout = computeLayout({
      editorWidthPx: LAYOUT.mockBracketOnlyEditorWidthPx,
      longestLineChars: LAYOUT.mockLongestLineChars,
      blocks: unnested,
    });
    expect(layout.stage).toBe('bracket-only');
    expect(layout.gapPx).toBe(16);
    expect(layout.blocks[0]?.labelLines).toEqual([]);
    expect(layout.blocks[0]?.labelWidthPx).toBe(0);
  });

  it('nested geometry: inner 200px lane, outer 236px label, same-depth share x', () => {
    const layout = computeLayout({
      editorWidthPx: 1400,
      longestLineChars: LAYOUT.mockLongestLineChars,
      blocks: [
        {
          id: 'module',
          startLine: 0,
          endLine: 40,
          depth: 0,
          description: 'Wires the networking module.',
          firstLineChars: 24,
          lastLineChars: 1,
        },
        {
          id: 'sg',
          startLine: 10,
          endLine: 38,
          depth: 0,
          description: 'Security group for the load balancer.',
          firstLineChars: 40,
          lastLineChars: 1,
        },
        {
          id: 'ingress',
          startLine: 12,
          endLine: 20,
          depth: 1,
          description: 'Allow HTTP from anywhere.',
          firstLineChars: 18,
          lastLineChars: 1,
        },
        {
          id: 'egress',
          startLine: 22,
          endLine: 30,
          depth: 1,
          description: 'Allow all outbound traffic.',
          firstLineChars: 18,
          lastLineChars: 1,
        },
      ],
    });

    expect(layout.stage).toBe('full');
    expect(layout.maxDepth).toBe(1);

    const inner = layout.blocks.filter((block) => block.depth === 1);
    const outer = layout.blocks.filter((block) => block.depth === 0);
    expect(inner).toHaveLength(2);
    expect(outer).toHaveLength(2);
    expect(new Set(inner.map((block) => block.barXPx)).size).toBe(1);
    expect(new Set(outer.map((block) => block.barXPx)).size).toBe(1);
    expect(inner[0]?.lane).toBe(0);
    expect(outer[0]?.lane).toBe(1);
    expect(inner[0]?.labelWidthPx).toBe(LAYOUT.innerLabelWidthPx);
    expect(outer[0]?.labelWidthPx).toBe(LAYOUT.outerLabelWidthPx);
    expect(outer[0]?.barXPx - inner[0]!.barXPx).toBe(
      LAYOUT.innerLabelWidthPx + LAYOUT.labelInsetPx,
    );
    expect(inner[0]?.labelXPx - inner[0]!.barXPx).toBe(LAYOUT.labelInsetPx);
    expect(inner[0]!.labelXPx + inner[0]!.labelWidthPx).toBeLessThanOrEqual(
      outer[0]!.barXPx,
    );
  });

  it('stageOverride draws Full labels even when space is negative', () => {
    const layout = computeLayout({
      editorWidthPx: LAYOUT.mockFullEditorWidthPx,
      longestLineChars: 96,
      stageOverride: 'full',
      blocks: unnested,
    });
    expect(layout.stage).toBe('full');
    expect(layout.spacePx).toBeLessThan(0);
    expect(layout.blocks[0]?.labelLines.length).toBeGreaterThan(0);
    expect(layout.gapPx).toBe(36);
  });

  it('does not depend on vscode', () => {
    const source = readFileSync(join(root, 'src/render/layout.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
  });
});

describe('label wrapping and measurements', () => {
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
    expect(editorLineHeightPx(14, 0)).toBe(Math.round(14 * 1.35));
    expect(editorLineHeightPx(14, 1.5)).toBeCloseTo(21);
    expect(editorLineHeightPx(14, 20)).toBe(20);
  });
});

describe('spike fixture', () => {
  it('keeps fixtures/spike-nested.ts in sync with the embedded source', () => {
    const onDisk = readFileSync(join(root, 'fixtures/spike-nested.ts'), 'utf8');
    expect(onDisk).toBe(SPIKE_FIXTURE_SOURCE);
  });

  it('keeps the longest line short enough that mock 830px is Full', () => {
    const longest = Math.max(
      ...SPIKE_FIXTURE_SOURCE.split('\n').map((line) => line.length),
    );
    expect(longest).toBeLessThanOrEqual(LAYOUT.mockLongestLineChars);
    expect(
      stageForSpace(
        availableSpacePx({
          editorWidthPx: LAYOUT.mockFullEditorWidthPx,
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
