import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LAYOUT,
  assumedEditorWidthPx,
  availableSpacePx,
  computeLayout,
  flattenExtents,
  nestedFullNeedPx,
  stageForSpace,
  type BlockExtent,
  type LayoutInput,
  type LayoutResult,
} from '../src/render/layout';

const root = fileURLToPath(new URL('..', import.meta.url));

const CH = LAYOUT.characterWidthPx;
const GUTTER = LAYOUT.gutterPx;
const PAD = LAYOUT.rightPadPx;
const LONGEST = LAYOUT.mockLongestLineChars;

/**
 * S2-nested.png extents, 0-based inclusive, matching PR #22's sg.tf
 * (`module.vpc`, `resource.aws_security_group.web`, nested
 * `dynamic.ingress` / `dynamic.egress`). `content { }` is not a block.
 */
const SG_TF_SOURCE = [
  '# Mirrors S2-nested.png: sibling module + security group, with nested',
  '# dynamic ingress/egress. Inner `content { }` is not an explainable block.',
  '',
  'module "vpc" {',
  '  source = "./modules/vpc"',
  '  cidr   = "10.0.0.0/16"',
  '}',
  '',
  'resource "aws_security_group" "web" {',
  '  name   = "web"',
  '  vpc_id = module.vpc.vpc_id',
  '',
  '  dynamic "ingress" {',
  '    for_each = var.ingress_ports',
  '    content {',
  '      from_port   = ingress.value',
  '      to_port     = ingress.value',
  '      protocol    = "tcp"',
  '      cidr_blocks = ["0.0.0.0/0"]',
  '    }',
  '  }',
  '',
  '  dynamic "egress" {',
  '    for_each = [true]',
  '    content {',
  '      from_port   = 0',
  '      to_port     = 0',
  '      protocol    = "-1"',
  '      cidr_blocks = ["0.0.0.0/0"]',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

const SG_LINE_CHARS = SG_TF_SOURCE.split('\n').map((line) => line.length);

const SG_TF_TREE: BlockExtent[] = [
  { startLine: 3, endLine: 6, depth: 0 },
  {
    startLine: 8,
    endLine: 31,
    depth: 0,
    children: [
      { startLine: 12, endLine: 20, depth: 1 },
      { startLine: 22, endLine: 30, depth: 1 },
    ],
  },
];

function mockSpace(editorWidthPx: number, longestLineChars = LONGEST): number {
  return availableSpacePx({
    editorWidthPx,
    characterWidthPx: CH,
    longestLineChars,
    gutterPx: GUTTER,
    rightPadPx: PAD,
  });
}

function editorWidthForSpace(spacePx: number, longestLineChars = LONGEST): number {
  return spacePx + GUTTER + longestLineChars * CH + PAD;
}

/** Integer pane widths on each side of a space threshold (57 × 8.4 is not binary-exact). */
const EDITOR_JUST_FULL = 829; // space ≈ 250.2
const EDITOR_JUST_TRUNCATE = 828; // space ≈ 249.2
const EDITOR_JUST_ABOVE_BRACKET = 734; // space ≈ 155.2
const EDITOR_JUST_BRACKET = 733; // space ≈ 154.2
const EDITOR_GAP16 = 595; // space ≈ 16.2
const EDITOR_GAP_TIGHT = 594; // space ≈ 15.2

function layout(overrides: Partial<LayoutInput> & Pick<LayoutInput, 'editorWidthPx'>): LayoutResult {
  return computeLayout({
    characterWidthPx: CH,
    longestLineChars: LONGEST,
    blocks: [{ startLine: 0, endLine: 10, depth: 0 }],
    gutterPx: GUTTER,
    rightPadPx: PAD,
    ...overrides,
  });
}

describe('availableSpacePx', () => {
  it('uses editorWidth − gutter − longestLine×ch − right pad', () => {
    expect(LONGEST * CH).toBeCloseTo(478.8);
    expect(mockSpace(LAYOUT.mockFullEditorWidthPx)).toBeCloseTo(251.2);
    expect(mockSpace(LAYOUT.mockTruncateEditorWidthPx)).toBeCloseTo(181.2);
    expect(mockSpace(LAYOUT.mockBracketOnlyEditorWidthPx)).toBeCloseTo(47.2);
  });

  it('takes character width and gutter as inputs', () => {
    expect(
      availableSpacePx({
        editorWidthPx: 830,
        characterWidthPx: 10,
        longestLineChars: 50,
        gutterPx: 100,
        rightPadPx: 20,
      }),
    ).toBe(830 - 100 - 500 - 20);
  });
});

describe('assumedEditorWidthPx', () => {
  it('keeps the 830px mock when the longest line matches the notes table', () => {
    expect(
      assumedEditorWidthPx({
        longestLineChars: LAYOUT.mockLongestLineChars,
        characterWidthPx: CH,
      }),
    ).toBe(LAYOUT.mockFullEditorWidthPx);
  });

  it('grows past 830 so a long real file still gets Full space, not Bracket-only', () => {
    const longestLineChars = 91;
    const width = assumedEditorWidthPx({
      longestLineChars,
      characterWidthPx: CH,
    });
    expect(width).toBeGreaterThan(LAYOUT.mockFullEditorWidthPx);
    const space = availableSpacePx({
      editorWidthPx: width,
      characterWidthPx: CH,
      longestLineChars,
    });
    expect(space).toBeCloseTo(LAYOUT.fullMinSpacePx);
    expect(stageForSpace(space)).toBe('full');
    expect(
      computeLayout({
        editorWidthPx: width,
        characterWidthPx: CH,
        longestLineChars,
        blocks: [{ startLine: 0, endLine: 2, depth: 0 }],
      }).stage,
    ).toBe('full');
  });
});

describe('stage thresholds', () => {
  it('reproduces the notes table: 830 Full, 760 Truncate, 626 Bracket-only', () => {
    expect(stageForSpace(mockSpace(LAYOUT.mockFullEditorWidthPx))).toBe('full');
    expect(stageForSpace(mockSpace(LAYOUT.mockTruncateEditorWidthPx))).toBe('truncate');
    expect(stageForSpace(mockSpace(LAYOUT.mockBracketOnlyEditorWidthPx))).toBe('bracket-only');

    expect(layout({ editorWidthPx: 830 }).stage).toBe('full');
    expect(layout({ editorWidthPx: 760 }).stage).toBe('truncate');
    expect(layout({ editorWidthPx: 626 }).stage).toBe('bracket-only');
  });

  it('treats 250 as Full and 249 as Truncate', () => {
    expect(stageForSpace(250)).toBe('full');
    expect(stageForSpace(249.999)).toBe('truncate');
    expect(mockSpace(EDITOR_JUST_FULL)).toBeGreaterThanOrEqual(250);
    expect(mockSpace(EDITOR_JUST_TRUNCATE)).toBeLessThan(250);
    expect(layout({ editorWidthPx: EDITOR_JUST_FULL }).stage).toBe('full');
    expect(layout({ editorWidthPx: EDITOR_JUST_TRUNCATE }).stage).toBe('truncate');
  });

  it('treats 155 as Truncate and 154 as Bracket-only', () => {
    expect(stageForSpace(155)).toBe('truncate');
    expect(stageForSpace(154.999)).toBe('bracket-only');
    expect(mockSpace(EDITOR_JUST_ABOVE_BRACKET)).toBeGreaterThanOrEqual(155);
    expect(mockSpace(EDITOR_JUST_BRACKET)).toBeLessThan(155);
    expect(layout({ editorWidthPx: EDITOR_JUST_ABOVE_BRACKET }).stage).toBe('truncate');
    expect(layout({ editorWidthPx: EDITOR_JUST_BRACKET }).stage).toBe('bracket-only');
  });

  it('is Bracket-only for zero, negative, and very small space', () => {
    expect(stageForSpace(0)).toBe('bracket-only');
    expect(stageForSpace(-40)).toBe('bracket-only');
    expect(layout({ editorWidthPx: 0 }).stage).toBe('bracket-only');
    expect(layout({ editorWidthPx: 100, longestLineChars: 200 }).stage).toBe('bracket-only');
  });
});

describe('Full stage geometry', () => {
  it('uses a 36px gap and labels between 200 and 280px', () => {
    const result = layout({ editorWidthPx: 830 });
    expect(result.stage).toBe('full');
    expect(result.gapPx).toBe(36);
    expect(result.labelMaxLines).toBe(2);
    expect(result.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(200);
    expect(result.blocks[0]?.labelWidthPx).toBeLessThanOrEqual(280);
    expect(result.blocks[0]?.barXPx).toBeCloseTo(LONGEST * CH + 36);
    expect(result.blocks[0]?.labelXPx).toBeCloseTo(result.blocks[0]!.barXPx + 14);
  });

  it('grows the unnested label with leftover space, capped at 280px', () => {
    const atThreshold = layout({ editorWidthPx: EDITOR_JUST_FULL });
    expect(atThreshold.stage).toBe('full');
    expect(atThreshold.blocks[0]?.labelWidthPx).toBeCloseTo(atThreshold.spacePx - 36);
    expect(atThreshold.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(200);

    const wide = layout({ editorWidthPx: 1000 });
    expect(wide.spacePx).toBeGreaterThan(36 + 280);
    expect(wide.blocks[0]?.labelWidthPx).toBe(280);

    const mock = layout({ editorWidthPx: 830 });
    expect(mock.blocks[0]?.labelWidthPx).toBeCloseTo(215.2);
  });
});

describe('Truncate stage geometry', () => {
  it('keeps the 36px gap, one line, and shrinks the label', () => {
    const result = layout({ editorWidthPx: 760 });
    expect(result.stage).toBe('truncate');
    expect(result.gapPx).toBe(36);
    expect(result.labelMaxLines).toBe(1);
    expect(result.blocks[0]?.labelWidthPx).toBeCloseTo(145.2);
    expect(result.blocks[0]?.labelWidthPx).toBeLessThan(200);
    expect(result.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(LAYOUT.minLabelWidthPx);
  });

  it('never returns a label width below 104px', () => {
    const atFloor = layout({ editorWidthPx: EDITOR_JUST_ABOVE_BRACKET });
    expect(atFloor.stage).toBe('truncate');
    expect(atFloor.blocks[0]?.labelWidthPx).toBeCloseTo(atFloor.spacePx - 36);
    expect(atFloor.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(104);

    const justBelowFull = layout({ editorWidthPx: EDITOR_JUST_TRUNCATE });
    expect(justBelowFull.stage).toBe('truncate');
    expect(justBelowFull.blocks[0]?.labelWidthPx).toBe(200);
  });

  it('becomes Bracket-only before a label would have to go below 104px', () => {
    const spaceThatWouldNeed103 = LAYOUT.minLabelWidthPx - 1 + LAYOUT.fullGapPx;
    expect(spaceThatWouldNeed103).toBe(139);
    expect(spaceThatWouldNeed103).toBeLessThan(LAYOUT.truncateMinSpacePx);
    expect(stageForSpace(spaceThatWouldNeed103)).toBe('bracket-only');
    const result = layout({ editorWidthPx: editorWidthForSpace(spaceThatWouldNeed103) });
    expect(result.stage).toBe('bracket-only');
    expect(result.blocks[0]?.labelWidthPx).toBe(0);
  });
});

describe('Bracket-only stage geometry', () => {
  it('hides labels and uses a 16px gap when that still fits', () => {
    const result = layout({ editorWidthPx: 626 });
    expect(result.stage).toBe('bracket-only');
    expect(result.gapPx).toBe(16);
    expect(result.labelMaxLines).toBe(0);
    expect(result.blocks[0]?.labelWidthPx).toBe(0);
    expect(result.blocks[0]?.barXPx).toBeCloseTo(LONGEST * CH + 16);
  });

  it('sits the bar at right − 20px when even a 16px gap is tight', () => {
    const editorWidthPx = editorWidthForSpace(10);
    const tight = layout({ editorWidthPx });
    expect(tight.stage).toBe('bracket-only');
    expect(tight.spacePx).toBeCloseTo(10);
    expect(tight.gapPx).toBeCloseTo(10);
    const contentRightPadX = editorWidthPx - GUTTER - PAD;
    expect(tight.blocks[0]?.barXPx).toBeCloseTo(contentRightPadX);
    expect(tight.blocks[0]?.barXPx).toBeCloseTo(LONGEST * CH + 10);
  });

  it('keeps the 16px gap at the 16px space boundary', () => {
    const result = layout({ editorWidthPx: EDITOR_GAP16 });
    expect(result.stage).toBe('bracket-only');
    expect(result.spacePx).toBeGreaterThanOrEqual(16);
    expect(result.gapPx).toBe(16);
    const justUnder = layout({ editorWidthPx: EDITOR_GAP_TIGHT });
    expect(justUnder.spacePx).toBeLessThan(16);
    expect(justUnder.gapPx).toBeCloseTo(justUnder.spacePx);
  });

  it('does not pull the bar left of the longest line when space is negative', () => {
    const result = layout({ editorWidthPx: editorWidthForSpace(-40) });
    expect(result.stage).toBe('bracket-only');
    expect(result.gapPx).toBe(0);
    expect(result.blocks[0]?.barXPx).toBeCloseTo(LONGEST * CH);
  });
});

describe('shared bar, arms, labels, and wash clip', () => {
  it('places every bar from the pane longest line, not each block line', () => {
    const lineCharCounts = Array.from({ length: 20 }, () => 10);
    lineCharCounts[0] = 40;
    lineCharCounts[5] = LONGEST;
    lineCharCounts[10] = 1;

    const result = layout({
      editorWidthPx: 830,
      lineCharCounts,
      blocks: [
        { startLine: 0, endLine: 4, depth: 0 },
        { startLine: 6, endLine: 10, depth: 0 },
      ],
    });

    expect(result.blocks[0]?.barXPx).toBe(result.blocks[1]?.barXPx);
    expect(result.blocks[0]?.barXPx).toBeCloseTo(LONGEST * CH + 36);
    expect(result.blocks[0]?.armStartFirstPx).not.toBe(result.blocks[0]?.barXPx);
  });

  it('starts horizontal arms 10px after the first and last lines’ last characters', () => {
    const lineCharCounts = Array.from({ length: 12 }, () => 0);
    lineCharCounts[2] = 40;
    lineCharCounts[8] = 1;
    const result = layout({
      editorWidthPx: 830,
      lineCharCounts,
      blocks: [{ startLine: 2, endLine: 8, depth: 0 }],
    });
    expect(result.blocks[0]?.armStartFirstPx).toBeCloseTo(40 * CH + 10);
    expect(result.blocks[0]?.armStartLastPx).toBeCloseTo(1 * CH + 10);
  });

  it('treats missing lineCharCounts as zero-width lines', () => {
    const result = layout({ editorWidthPx: 830 });
    expect(result.blocks[0]?.armStartFirstPx).toBe(10);
    expect(result.blocks[0]?.armStartLastPx).toBe(10);
  });

  it('clips active-block washes 20px past the longest code line', () => {
    const result = layout({ editorWidthPx: 830 });
    expect(result.washClipPx).toBeCloseTo(LONGEST * CH + 20);
    expect(result.washClipPx).toBeLessThan(result.blocks[0]!.barXPx);
  });

  it('centers the label on the bracket in line space', () => {
    const odd = layout({
      editorWidthPx: 830,
      blocks: [{ startLine: 0, endLine: 10, depth: 0 }],
    });
    expect(odd.blocks[0]?.labelCenterLine).toBe(5);

    const even = layout({
      editorWidthPx: 830,
      blocks: [{ startLine: 2, endLine: 5, depth: 0 }],
    });
    expect(even.blocks[0]?.labelCenterLine).toBe(3.5);

    const oneLine = layout({
      editorWidthPx: 830,
      blocks: [{ startLine: 7, endLine: 7, depth: 0 }],
    });
    expect(oneLine.blocks[0]?.labelCenterLine).toBe(7);
  });
});

describe('sg.tf nested lanes', () => {
  function nestedLayout(editorWidthPx: number) {
    return computeLayout({
      editorWidthPx,
      characterWidthPx: CH,
      longestLineChars: LONGEST,
      gutterPx: GUTTER,
      rightPadPx: PAD,
      lineCharCounts: SG_LINE_CHARS,
      blocks: SG_TF_TREE,
    });
  }

  it('flattens the forest into four extents in document order', () => {
    const flat = flattenExtents(SG_TF_TREE);
    expect(flat.map((block) => [block.startLine, block.endLine, block.depth])).toEqual([
      [3, 6, 0],
      [8, 31, 0],
      [12, 20, 1],
      [22, 30, 1],
    ]);
    expect(SG_LINE_CHARS[3]).toBe('module "vpc" {'.length);
    expect(SG_LINE_CHARS[8]).toBe('resource "aws_security_group" "web" {'.length);
  });

  it('matches inner 200px lane, outer 236px label, same-depth bars share x', () => {
    const result = nestedLayout(1400);
    expect(result.stage).toBe('full');
    expect(result.nestedLanes).toBe(true);
    expect(result.maxDepth).toBe(1);
    expect(result.blocks).toHaveLength(4);
    expect(result.laneStridePx).toBe(LAYOUT.innerLabelWidthPx);

    const inner = result.blocks.filter((block) => block.depth === 1);
    const outer = result.blocks.filter((block) => block.depth === 0);
    expect(inner).toHaveLength(2);
    expect(outer).toHaveLength(2);

    expect(new Set(inner.map((block) => block.barXPx)).size).toBe(1);
    expect(new Set(outer.map((block) => block.barXPx)).size).toBe(1);
    expect(inner[0]?.lane).toBe(0);
    expect(outer[0]?.lane).toBe(1);

    expect(inner[0]?.labelWidthPx).toBe(200);
    expect(outer[0]?.labelWidthPx).toBe(236);
    expect(outer[0]!.barXPx - inner[0]!.barXPx).toBe(200);
    expect(inner[0]!.barXPx).toBeCloseTo(LONGEST * CH + 36);
    expect(inner[0]!.labelXPx - inner[0]!.barXPx).toBe(14);
    expect(outer[0]!.labelXPx - outer[0]!.barXPx).toBe(14);
  });

  it('falls back to Truncate compact lanes when nested Full does not fit the 830px mock', () => {
    const result = nestedLayout(830);
    expect(result.spacePx).toBeCloseTo(251.2);
    expect(nestedFullNeedPx(1)).toBe(36 + 200 + 236);
    expect(result.nestedFullNeedPx).toBe(472);
    expect(result.nestedFullNeedPx).toBeGreaterThan(result.spacePx);
    expect(result.stage).toBe('truncate');
    expect(result.nestedLanes).toBe(true);
    expect(result.labelMaxLines).toBe(1);
    expect(result.blocks).toHaveLength(4);
    expect(result.laneStridePx).toBe(LAYOUT.truncateLaneStridePx);
    expect(new Set(result.blocks.map((block) => block.barXPx)).size).toBe(2);
    expect(result.blocks.filter((block) => block.depth === 1).every((block) => block.lane === 0)).toBe(true);
    expect(result.blocks.filter((block) => block.depth === 0).every((block) => block.lane === 1)).toBe(true);
    expect(new Set(result.blocks.map((block) => block.labelXPx)).size).toBe(1);
    expect(result.blocks.every((block) => block.labelWidthPx === 200)).toBe(true);
    expect(result.blocks.filter((block) => block.depth === 1)).toHaveLength(2);
    expect(result.blocks.filter((block) => block.depth === 0)).toHaveLength(2);
  });

  it('draws nested Full lanes once space covers 36+200+236', () => {
    const justShort = nestedLayout(editorWidthForSpace(471));
    expect(justShort.spacePx).toBeLessThan(472);
    expect(justShort.stage).toBe('truncate');
    expect(justShort.laneStridePx).toBe(LAYOUT.truncateLaneStridePx);

    const justFits = nestedLayout(editorWidthForSpace(473));
    expect(justFits.spacePx).toBeGreaterThanOrEqual(472);
    expect(justFits.stage).toBe('full');
    expect(justFits.nestedLanes).toBe(true);
    expect(justFits.labelMaxLines).toBe(2);
    const inner = justFits.blocks.filter((block) => block.depth === 1);
    const outer = justFits.blocks.filter((block) => block.depth === 0);
    expect(inner[0]?.labelWidthPx).toBe(200);
    expect(outer[0]?.labelWidthPx).toBe(236);
    expect(outer[0]!.barXPx - inner[0]!.barXPx).toBe(200);
  });

  it('keeps compact nested lanes in Truncate and Bracket-only', () => {
    const truncated = nestedLayout(760);
    expect(truncated.stage).toBe('truncate');
    expect(truncated.nestedLanes).toBe(true);
    expect(truncated.blocks).toHaveLength(4);
    expect(truncated.labelMaxLines).toBe(1);
    expect(new Set(truncated.blocks.map((block) => block.barXPx)).size).toBe(2);
    expect(truncated.blocks.every((block) => block.labelWidthPx === truncated.blocks[0]?.labelWidthPx)).toBe(
      true,
    );
    expect(truncated.blocks[0]?.labelWidthPx).toBeCloseTo(145.2);
    expect(truncated.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(LAYOUT.minLabelWidthPx);

    const brackets = nestedLayout(626);
    expect(brackets.stage).toBe('bracket-only');
    expect(brackets.nestedLanes).toBe(true);
    expect(brackets.blocks).toHaveLength(4);
    expect(brackets.laneStridePx).toBe(8);
    expect(brackets.blocks.every((block) => block.labelWidthPx === 0)).toBe(true);
    const inner = brackets.blocks.find((block) => block.depth === 1)!;
    const outer = brackets.blocks.find((block) => block.depth === 0)!;
    expect(outer.barXPx - inner.barXPx).toBe(8);
  });

  it('honors stageOverride Full nested lanes even when space is too small', () => {
    const forced = computeLayout({
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: LONGEST,
      gutterPx: GUTTER,
      rightPadPx: PAD,
      lineCharCounts: SG_LINE_CHARS,
      stageOverride: 'full',
      blocks: SG_TF_TREE,
    });
    expect(forced.spacePx).toBeCloseTo(251.2);
    expect(forced.stage).toBe('full');
    expect(forced.nestedLanes).toBe(true);
    expect(forced.labelMaxLines).toBe(2);
    expect(forced.blocks.filter((block) => block.depth === 1)[0]?.labelWidthPx).toBe(200);
    expect(forced.blocks.filter((block) => block.depth === 0)[0]?.labelWidthPx).toBe(236);
  });

  it('starts nested arms from each extent’s own first and last line', () => {
    const result = nestedLayout(1400);
    const vpc = result.blocks[0]!;
    const ingress = result.blocks[2]!;
    expect(vpc.armStartFirstPx).toBeCloseTo(SG_LINE_CHARS[3]! * CH + 10);
    expect(vpc.armStartLastPx).toBeCloseTo(SG_LINE_CHARS[6]! * CH + 10);
    expect(ingress.armStartFirstPx).toBeCloseTo(SG_LINE_CHARS[12]! * CH + 10);
    expect(ingress.armStartLastPx).toBeCloseTo(SG_LINE_CHARS[20]! * CH + 10);
  });
});

describe('nesting edge cases', () => {
  it('assigns the same x to every same-depth bar across three levels', () => {
    const result = layout({
      editorWidthPx: 1600,
      blocks: [
        {
          startLine: 0,
          endLine: 30,
          depth: 0,
          children: [
            {
              startLine: 2,
              endLine: 20,
              depth: 1,
              children: [{ startLine: 4, endLine: 10, depth: 2 }],
            },
            { startLine: 22, endLine: 28, depth: 1 },
          ],
        },
        { startLine: 32, endLine: 40, depth: 0 },
      ],
    });

    expect(result.maxDepth).toBe(2);
    expect(result.nestedLanes).toBe(true);
    expect(result.nestedFullNeedPx).toBe(36 + 200 * 2 + 236);
    expect(result.blocks).toHaveLength(5);
    const byDepth = (depth: number) => result.blocks.filter((block) => block.depth === depth);
    expect(new Set(byDepth(0).map((block) => block.barXPx)).size).toBe(1);
    expect(new Set(byDepth(1).map((block) => block.barXPx)).size).toBe(1);
    expect(new Set(byDepth(2).map((block) => block.barXPx)).size).toBe(1);
    expect(byDepth(2)[0]?.lane).toBe(0);
    expect(byDepth(1)[0]?.lane).toBe(1);
    expect(byDepth(0)[0]?.lane).toBe(2);
    expect(byDepth(2)[0]?.labelWidthPx).toBe(200);
    expect(byDepth(1)[0]?.labelWidthPx).toBe(236);
    expect(byDepth(0)[0]?.labelWidthPx).toBe(236);
    expect(byDepth(1)[0]!.barXPx - byDepth(2)[0]!.barXPx).toBe(200);
    expect(byDepth(0)[0]!.barXPx - byDepth(1)[0]!.barXPx).toBe(200);
  });

  it('lays out a forest the same as an equivalent flat list', () => {
    const tree = layout({ editorWidthPx: 1400, blocks: SG_TF_TREE });
    const flat = layout({
      editorWidthPx: 1400,
      blocks: flattenExtents(SG_TF_TREE).map(({ startLine, endLine, depth }) => ({
        startLine,
        endLine,
        depth,
      })),
    });
    expect(tree.blocks.map(geometry)).toEqual(flat.blocks.map(geometry));
  });

  it('accepts a PR #22-shaped Block with extra fields', () => {
    const block = {
      startLine: 0,
      endLine: 4,
      depth: 0,
      path: 'resource.aws_s3_bucket.deploys',
      name: 'aws_s3_bucket.deploys',
      kind: 'class',
      languageId: 'terraform',
      source: 'resource "aws_s3_bucket" "deploys" {\n}\n',
      children: [] as BlockExtent[],
    };
    const result = layout({ editorWidthPx: 830, blocks: [block] });
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]?.startLine).toBe(0);
    expect(result.blocks[0]?.endLine).toBe(4);
  });

  it('returns pane geometry and no blocks when the list is empty', () => {
    const result = layout({ editorWidthPx: 830, blocks: [] });
    expect(result.stage).toBe('full');
    expect(result.nestedLanes).toBe(false);
    expect(result.blocks).toEqual([]);
    expect(result.maxDepth).toBe(0);
    expect(result.washClipPx).toBeCloseTo(LONGEST * CH + 20);
  });

  it('demotes three-level Full to Truncate with one compact lane per level', () => {
    const result = layout({
      editorWidthPx: 830,
      blocks: [
        {
          startLine: 0,
          endLine: 30,
          depth: 0,
          children: [
            {
              startLine: 2,
              endLine: 20,
              depth: 1,
              children: [{ startLine: 4, endLine: 10, depth: 2 }],
            },
          ],
        },
      ],
    });
    expect(nestedFullNeedPx(2)).toBe(672);
    expect(result.spacePx).toBeLessThan(672);
    expect(result.stage).toBe('truncate');
    expect(result.nestedLanes).toBe(true);
    expect(result.blocks).toHaveLength(3);
    expect(result.blocks.map((block) => block.lane)).toEqual([2, 1, 0]);
    expect(result.blocks.map((block) => block.barXPx - result.blocks[2]!.barXPx)).toEqual([20, 10, 0]);
  });
});

describe('input measurements', () => {
  it('scales with a non-mock character width', () => {
    const result = computeLayout({
      editorWidthPx: 830,
      characterWidthPx: 10,
      longestLineChars: 40,
      gutterPx: 80,
      rightPadPx: 20,
      blocks: [{ startLine: 0, endLine: 1, depth: 0 }],
      lineCharCounts: [12, 3],
    });
    expect(result.longestLinePx).toBe(400);
    expect(result.spacePx).toBe(830 - 80 - 400 - 20);
    expect(result.stage).toBe('full');
    expect(result.blocks[0]?.armStartFirstPx).toBe(12 * 10 + 10);
    expect(result.blocks[0]?.armStartLastPx).toBe(3 * 10 + 10);
  });

  it('lets a wider gutter flip the stage without changing the longest line', () => {
    const wideGutter = computeLayout({
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: LONGEST,
      gutterPx: 180,
      rightPadPx: PAD,
      blocks: [{ startLine: 0, endLine: 1, depth: 0 }],
    });
    expect(wideGutter.spacePx).toBeCloseTo(151.2);
    expect(wideGutter.stage).toBe('bracket-only');
  });

  it('out-of-range lineCharCounts do not throw', () => {
    const result = layout({
      editorWidthPx: 830,
      lineCharCounts: [5],
      blocks: [{ startLine: 10, endLine: 20, depth: 0 }],
    });
    expect(result.blocks[0]?.armStartFirstPx).toBe(10);
    expect(result.blocks[0]?.armStartLastPx).toBe(10);
  });
});

describe('layout.ts isolation', () => {
  it('passes optional ids through and honors stageOverride', () => {
    const withId = layout({
      editorWidthPx: 830,
      blocks: [{ id: 'vpc', startLine: 0, endLine: 3, depth: 0 }],
    });
    expect(withId.blocks[0]?.id).toBe('vpc');

    const forced = layout({
      editorWidthPx: LAYOUT.mockFullEditorWidthPx,
      longestLineChars: 96,
      stageOverride: 'full',
      blocks: [{ startLine: 0, endLine: 4, depth: 0 }],
    });
    expect(forced.spacePx).toBeLessThan(0);
    expect(forced.stage).toBe('full');
    expect(forced.gapPx).toBe(36);
    expect(forced.blocks[0]?.labelWidthPx).toBeGreaterThanOrEqual(200);
  });

  it('does not import vscode', () => {
    const source = readFileSync(join(root, 'src/render/layout.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
    expect(source).not.toMatch(/require\(['"]vscode['"]\)/);
  });
});

function geometry(block: LayoutResult['blocks'][number]) {
  return {
    startLine: block.startLine,
    endLine: block.endLine,
    depth: block.depth,
    lane: block.lane,
    barXPx: block.barXPx,
    labelXPx: block.labelXPx,
    labelWidthPx: block.labelWidthPx,
  };
}

describe('labelWidthPx setting', () => {
  function sg(editorWidthPx: number, labelWidthPx?: number) {
    return computeLayout({
      editorWidthPx,
      characterWidthPx: CH,
      longestLineChars: LONGEST,
      gutterPx: GUTTER,
      rightPadPx: PAD,
      lineCharCounts: SG_LINE_CHARS,
      blocks: SG_TF_TREE,
      labelWidthPx,
    });
  }

  it('replaces the narrow computed width in nested Truncate', () => {
    expect(sg(830).blocks.every((block) => block.labelWidthPx === 200)).toBe(true);
    const wide = sg(830, 320);
    expect(wide.stage).toBe('truncate');
    expect(wide.blocks.every((block) => block.labelWidthPx === 320)).toBe(true);
  });

  it('spaces nested Full lanes so an inner label fits before the outer bar', () => {
    const wide = sg(1600, 320);
    expect(wide.stage).toBe('full');
    const inner = wide.blocks.find((block) => block.depth === 1)!;
    const outer = wide.blocks.find((block) => block.depth === 0)!;
    expect(outer.barXPx - inner.barXPx).toBe(320);
    expect(inner.labelWidthPx).toBe(320);
    expect(outer.labelWidthPx).toBe(320);
  });

  it('still hides labels in Bracket-only', () => {
    expect(sg(626, 320).blocks.every((block) => block.labelWidthPx === 0)).toBe(true);
  });
});
