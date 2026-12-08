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
import { LAYOUT, bracketColumnChars } from '../src/render/layout';
import {
  MAX_LABEL_LINES,
  explainedExtents,
  innermostBlockId,
  labelSlot,
  layoutMargin,
  type MarginBlock,
} from '../src/render/margin';
import { labelCharWidthPx, wrapLabel } from '../src/render/labels';

function expectNoSharedLabelLines(blocks: readonly MarginBlock[]): void {
  const seen = new Map<string, string>();
  for (const block of blocks) {
    for (let index = 0; index < block.labelLines.length; index += 1) {
      const key = `${Math.round(block.labelXPx)}:${block.labelStartLine + index}`;
      expect(seen.get(key), `${block.id} and ${seen.get(key)} share ${key}`).toBeUndefined();
      seen.set(key, block.id);
    }
  }
}

describe('labelSlot', () => {
  it('centers on the middle line when it is free', () => {
    expect(labelSlot(0, 22, 11, 3, new Set())).toEqual({ start: 10, count: 3 });
  });

  it('moves to the nearest free run when the middle is taken', () => {
    // 13–14 would touch the label on 12, so it leaves a blank line: 14–15.
    expect(labelSlot(0, 22, 11, 2, new Set([10, 11, 12]))).toEqual({ start: 14, count: 2 });
  });

  it('leaves a blank line between two labels when the block has room', () => {
    // A nested child's label sits on 43–44; the parent goes above with a gap.
    expect(labelSlot(36, 50, 43, 2, new Set([43, 44]))).toEqual({ start: 40, count: 2 });
  });

  it('touches another label only when there is no other room', () => {
    expect(labelSlot(4, 6, 4, 2, new Set([6]))).toEqual({ start: 4, count: 2 });
  });

  it('never uses blocked lines', () => {
    expect(labelSlot(0, 4, 2, 1, new Set(), new Set([1, 2, 3]))).toEqual({ start: 0, count: 1 });
    expect(labelSlot(2, 2, 2, 1, new Set(), new Set([2]))).toBeUndefined();
  });

  it('uses fewer lines when the block is short or crowded, and none when full', () => {
    expect(labelSlot(4, 5, 4, 3, new Set())).toEqual({ start: 4, count: 2 });
    expect(labelSlot(4, 6, 5, 3, new Set([5]))).toEqual({ start: 4, count: 1 });
    expect(labelSlot(4, 4, 4, 2, new Set([4]))).toBeUndefined();
  });
});

describe('wrapLabel', () => {
  it('wraps to three lines and only cuts what still does not fit', () => {
    const text = 'Stores or overwrites a description for a hash, leaving other cached hashes alone.';
    const lines = wrapLabel(text, 214, 6.2, 3);
    expect(lines).toHaveLength(3);
    expect(lines.join(' ')).toBe(text);
    expect(wrapLabel(text, 214, 6.2, 2).at(-1)).toMatch(/…$/);
  });
});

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

  it('Truncate wraps labels inside the block instead of cutting them; Bracket-only hides labels', async () => {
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
    for (const block of truncated.blocks) {
      const span = block.endLine - block.startLine + 1;
      expect(block.labelLines.length).toBeGreaterThanOrEqual(1);
      expect(block.labelLines.length).toBeLessThanOrEqual(Math.min(MAX_LABEL_LINES, span));
      expect(block.labelStartLine).toBeGreaterThanOrEqual(block.startLine);
      expect(block.labelStartLine + block.labelLines.length - 1).toBeLessThanOrEqual(block.endLine);
      // Fixture labels fit in three lines, so nothing is cut.
      expect(block.labelLines.join(' ')).toBe(block.description);
    }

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

  it('falls back to Truncate with compact lanes on the 830px mock', async () => {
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
    expect(layout.nestedLanes).toBe(true);
    expect(layout.labelMaxLines).toBe(1);
    expect(layout.blocks).toHaveLength(4);
    const inner = layout.blocks.find((block) => block.depth === 1)!;
    const outer = layout.blocks.find((block) => block.depth === 0)!;
    expect(outer.barXPx - inner.barXPx).toBe(LAYOUT.truncateLaneStridePx);
    expect(new Set(layout.blocks.map((block) => block.labelXPx)).size).toBe(1);
    expect(inner.labelXPx).toBe(outer.barXPx + LAYOUT.labelInsetPx);
    expect(layout.blocks.every((block) => block.labelLines.length >= 1)).toBe(true);
    expectNoSharedLabelLines(layout.blocks);
  });

  it('never draws a nested label on its parent’s label line in the shared column', () => {
    // parseDescription (lines 0–22) and its `const label =` (9–14): both
    // middles land on line 11, which drew the two labels over each other.
    const layout = layoutMargin({
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: [],
      blocks: [
        {
          id: 'parse',
          startLine: 0,
          endLine: 22,
          depth: 0,
          children: [{ id: 'label', startLine: 9, endLine: 14, depth: 1 }],
        },
      ],
      explanations: {
        parse: 'Normalizes a stored cache value into a CachedDescription, accepting legacy strings.',
        label: 'Picks label, falling back to the legacy summary field.',
      },
    });
    expect(layout.stage).toBe('truncate');
    expect(layout.nestedLanes).toBe(true);
    expectNoSharedLabelLines(layout.blocks);
    for (const block of layout.blocks) {
      expect(block.labelLines.join(' ')).toBe(block.description);
    }
    // The parent's label stays off the child's lines (9–14), so it is not
    // read as the child's.
    const parse = layout.blocks.find((block) => block.id === 'parse')!;
    const end = parse.labelStartLine + parse.labelLines.length - 1;
    expect(end < 9 || parse.labelStartLine > 14).toBe(true);
  });

  it('ends each nested bracket on its own x, innermost closest to the code', () => {
    const layout = layoutMargin({
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: [],
      blocks: [
        {
          id: 'component',
          startLine: 0,
          endLine: 40,
          depth: 0,
          children: [
            {
              id: 'handler',
              startLine: 6,
              endLine: 20,
              depth: 1,
              children: [{ id: 'onKeyDown', startLine: 12, endLine: 14, depth: 2 }],
            },
          ],
        },
      ],
      explanations: { component: 'Slide-over.', handler: 'Wires Escape.', onKeyDown: 'Closes on Escape.' },
    });
    const bar = (id: string) => layout.blocks.find((block) => block.id === id)!.barXPx;
    expect(bar('handler') - bar('onKeyDown')).toBe(LAYOUT.truncateLaneStridePx);
    expect(bar('component') - bar('handler')).toBe(LAYOUT.truncateLaneStridePx);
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

describe('one very long line in a file', () => {
  // A component whose body holds one ~210-char JSX line (line 6), with a
  // nested handler (2–4). Before, every bar sat past that line.
  const lines = [
    'export const Slider = ({ open }) => {',
    '  const ref = useRef(null);',
    '  const onLoad = (event) => {',
    '    attach(event.currentTarget);',
    '  };',
    '  return (',
    `    <div className="${'x'.repeat(200)}" />`,
    '  );',
    '};',
  ];
  const lineChars = lines.map((line) => line.length);
  const blocks = [
    {
      id: 'Slider',
      startLine: 0,
      endLine: 8,
      depth: 0,
      children: [{ id: 'onLoad', startLine: 2, endLine: 4, depth: 1 }],
    },
  ];
  const explanations = {
    Slider: 'Slide-over that hosts the add-card iframe.',
    onLoad: 'Wires Escape inside the frame to close the slider.',
  };

  it('measures the bar column from block first and last lines only', () => {
    expect(bracketColumnChars(explainedExtents(blocks, explanations), lineChars)).toBe(
      lines[0]!.length,
    );
  });

  it('keeps bars beside the code and breaks the bracket at the long line', () => {
    const column = bracketColumnChars(explainedExtents(blocks, explanations), lineChars);
    const layout = layoutMargin({
      editorWidthPx: 1600,
      characterWidthPx: CH,
      longestLineChars: column,
      lineCharCounts: lineChars,
      blocks,
      explanations,
    });
    for (const block of layout.blocks) {
      expect(block.barXPx).toBeLessThan(lineChars[6]! * CH);
      expect(block.labelStartLine === 6 && block.labelLines.length > 0).toBe(false);
    }
    expect(Math.min(...layout.blocks.map((block) => block.barXPx))).toBe(
      column * CH + LAYOUT.fullGapPx,
    );
    const models = planLineDrawings(layout, lineChars, CH, 19, 'fresh', undefined);
    expect(models.map((model) => model.line)).not.toContain(6);
    expect(models.map((model) => model.line)).toContain(7);
    expectNoSharedLabelLines(layout.blocks);
  });
});

describe('labelCharWidthPx', () => {
  it('never assumes label glyphs narrower than the 12px font they are drawn in', () => {
    expect(labelCharWidthPx(CH * (12 / 14))).toBe(6.2);
    expect(labelCharWidthPx(CH * (18 / 14))).toBeGreaterThan(6.2);
  });
});
