import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findBlocks, flattenBlocks } from '../src/blocks/findBlocks';
import {
  COLORS,
  planLineDrawings,
  buildLineSvg,
} from '../src/render/bracketSvg';
import { MAIN_TF_EXPLANATIONS, SG_TF_EXPLANATIONS } from '../src/render/fixtureExplanations';
import { LAYOUT } from '../src/render/layout';
import {
  explainedExtents,
  innermostBlockId,
  layoutMargin,
} from '../src/render/margin';

const root = fileURLToPath(new URL('..', import.meta.url));

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

const CH = LAYOUT.characterWidthPx;

async function terraformBlocks(file: 'main.tf' | 'sg.tf') {
  const text = loadFixture('terraform', file);
  const blocks = await findBlocks(
    { getText: () => text, languageId: 'terraform', uri: { fsPath: `/tmp/${file}` } },
    { symbols: [] },
  );
  return { text, blocks, lineChars: text.split('\n').map((line) => line.length) };
}

describe('explainedExtents', () => {
  it('drops unexplained blocks and recomputes depth among the rest', () => {
    const extents = explainedExtents(
      [
        {
          id: 'outer',
          startLine: 0,
          endLine: 20,
          depth: 0,
          children: [
            { id: 'inner', startLine: 4, endLine: 10, depth: 1 },
            { id: 'other', startLine: 12, endLine: 16, depth: 1 },
          ],
        },
      ],
      { inner: 'only the inner child is explained' },
    );
    expect(extents).toEqual([{ id: 'inner', startLine: 4, endLine: 10, depth: 0 }]);
  });

  it('does not duplicate nested children when given a flattenBlocks-style list', async () => {
    const { blocks } = await terraformBlocks('sg.tf');
    const flat = flattenBlocks(blocks);
    expect(flat.some((block) => block.children.length > 0)).toBe(true);
    const extents = explainedExtents(flat, SG_TF_EXPLANATIONS);
    expect(extents.map((block) => block.id)).toEqual([
      'module.vpc',
      'resource.aws_security_group.web',
      'resource.aws_security_group.web/dynamic.ingress',
      'resource.aws_security_group.web/dynamic.egress',
    ]);
  });

  it('joins on Block.path when id is omitted', () => {
    const extents = explainedExtents(
      [{ path: 'module.vpc', startLine: 3, endLine: 6, depth: 0 }],
      { 'module.vpc': 'Creates the VPC.' },
    );
    expect(extents[0]?.id).toBe('module.vpc');
  });
});

describe('innermostBlockId', () => {
  const blocks = [
    { id: 'sg', startLine: 8, endLine: 31, depth: 0 },
    { id: 'ingress', startLine: 12, endLine: 20, depth: 1 },
    { id: 'egress', startLine: 22, endLine: 30, depth: 1 },
    { id: 'vpc', startLine: 3, endLine: 6, depth: 0 },
  ];

  it('activates only the innermost covering block', () => {
    expect(innermostBlockId(blocks, 14)).toBe('ingress');
    expect(innermostBlockId(blocks, 9)).toBe('sg');
    expect(innermostBlockId(blocks, 4)).toBe('vpc');
    expect(innermostBlockId(blocks, 0)).toBeUndefined();
  });
});

describe('layoutMargin — main.tf unnested', () => {
  it('lays out three sibling brackets and two-line Full labels', async () => {
    const { blocks, lineChars } = await terraformBlocks('main.tf');
    expect(flattenBlocks(blocks).map((block) => block.path)).toEqual(Object.keys(MAIN_TF_EXPLANATIONS));

    const layout = layoutMargin({
      editorWidthPx: LAYOUT.mockFullEditorWidthPx,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: MAIN_TF_EXPLANATIONS,
    });

    expect(layout.stage).toBe('full');
    expect(layout.nestedLanes).toBe(false);
    expect(layout.labelMaxLines).toBe(2);
    expect(layout.blocks).toHaveLength(3);
    expect(layout.blocks.every((block) => block.lane === 0)).toBe(true);
    expect(layout.blocks.every((block) => block.labelLines.length >= 1)).toBe(true);
    expect(layout.blocks.map((block) => block.id)).toEqual([
      'variable.environments',
      'resource.aws_s3_bucket.deploys',
      'resource.aws_s3_bucket_ownership_controls.deploys',
    ]);
    expect(layout.blocks[1]?.description).toContain('S3 bucket');
  });

  it('Truncate is one ellipsis line; Bracket-only hides labels', async () => {
    const { blocks, lineChars } = await terraformBlocks('main.tf');
    const truncated = layoutMargin({
      editorWidthPx: LAYOUT.mockTruncateEditorWidthPx,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: MAIN_TF_EXPLANATIONS,
    });
    expect(truncated.stage).toBe('truncate');
    expect(truncated.labelMaxLines).toBe(1);
    expect(truncated.blocks.every((block) => block.labelLines.length === 1)).toBe(true);
    expect(truncated.blocks.every((block) => block.labelLines[0]?.endsWith('…'))).toBe(true);

    const brackets = layoutMargin({
      editorWidthPx: LAYOUT.mockBracketOnlyEditorWidthPx,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: MAIN_TF_EXPLANATIONS,
    });
    expect(brackets.stage).toBe('bracket-only');
    expect(brackets.blocks.every((block) => block.labelLines.length === 0)).toBe(true);
    expect(brackets.blocks.every((block) => block.labelWidthPx === 0)).toBe(true);
  });
});

describe('layoutMargin — sg.tf nested', () => {
  it('uses two Full lanes when the pane is wide enough', async () => {
    const { blocks, lineChars } = await terraformBlocks('sg.tf');
    const layout = layoutMargin({
      editorWidthPx: 1400,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: SG_TF_EXPLANATIONS,
    });
    expect(layout.stage).toBe('full');
    expect(layout.nestedLanes).toBe(true);
    expect(layout.blocks).toHaveLength(4);
    const inner = layout.blocks.filter((block) => block.depth === 1);
    const outer = layout.blocks.filter((block) => block.depth === 0);
    expect(inner.map((block) => block.id)).toEqual([
      'resource.aws_security_group.web/dynamic.ingress',
      'resource.aws_security_group.web/dynamic.egress',
    ]);
    expect(inner[0]?.lane).toBe(0);
    expect(outer[0]?.lane).toBe(1);
    expect(inner[0]?.labelWidthPx).toBe(200);
    expect(outer[0]?.labelWidthPx).toBe(236);
    expect(layout.blocks.every((block) => block.labelLines.length >= 1)).toBe(true);
  });

  it('falls back to Truncate one-lane on the 830px mock', async () => {
    const { blocks, lineChars } = await terraformBlocks('sg.tf');
    const layout = layoutMargin({
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: SG_TF_EXPLANATIONS,
    });
    expect(layout.stage).toBe('truncate');
    expect(layout.nestedLanes).toBe(false);
    expect(layout.labelMaxLines).toBe(1);
    expect(layout.blocks).toHaveLength(4);
    expect(layout.blocks.every((block) => block.lane === 0)).toBe(true);
    expect(layout.blocks.every((block) => block.labelLines.length === 1)).toBe(true);
  });

  it('omits unexplained nested children without leaving an empty outer lane', async () => {
    const { blocks, lineChars } = await terraformBlocks('sg.tf');
    const layout = layoutMargin({
      editorWidthPx: 1400,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: {
        'module.vpc': SG_TF_EXPLANATIONS['module.vpc'],
        'resource.aws_security_group.web': SG_TF_EXPLANATIONS['resource.aws_security_group.web'],
      },
    });
    expect(layout.blocks).toHaveLength(2);
    expect(layout.maxDepth).toBe(0);
    expect(layout.nestedLanes).toBe(false);
    expect(layout.stage).toBe('full');
  });
});

describe('margin.ts isolation', () => {
  it('does not import vscode', () => {
    for (const file of ['src/render/margin.ts', 'src/render/labels.ts', 'src/render/layout.ts']) {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source, file).not.toMatch(/from ['"]vscode['"]/);
      expect(source, file).not.toMatch(/require\(['"]vscode['"]\)/);
    }
  });
});

describe('active SVG treatment', () => {
  it('brightens only the innermost bracket and label', async () => {
    const { blocks, lineChars } = await terraformBlocks('sg.tf');
    const layout = layoutMargin({
      editorWidthPx: 1400,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: lineChars,
      blocks,
      explanations: SG_TF_EXPLANATIONS,
    });
    const ingress = layout.blocks.find(
      (block) => block.id === 'resource.aws_security_group.web/dynamic.ingress',
    )!;
    const models = planLineDrawings(layout, lineChars, CH, 19, 'fresh', ingress.id);
    const mid = models.find((model) => model.line === ingress.startLine + 1)!;
    const active = mid.segments.find((segment) => segment.id === ingress.id)!;
    const ancestor = mid.segments.find((segment) => segment.id === 'resource.aws_security_group.web')!;
    expect(active.color).toBe(COLORS.bracketActive);
    expect(active.strokeWidth).toBe(1.25);
    expect(ancestor.color).toBe(COLORS.bracketInactive);
    expect(ancestor.strokeWidth).toBe(1);

    const labeled = models.find(
      (model) =>
        model.labels.length > 0 && model.segments.some((segment) => segment.id === ingress.id),
    )!;
    const svg = buildLineSvg(labeled, ingress.id);
    expect(svg).toContain(COLORS.labelActive);
    expect(svg).toContain('font-style="italic"');
    expect(svg).toContain(COLORS.bracketInactive);
  });
});
