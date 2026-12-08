import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findBlocks, flattenBlocks, type Block } from '../src/blocks/findBlocks';
import { copyDescription, regenerateBlock } from '../src/commands';
import { planLineDrawings } from '../src/render/bracketSvg';
import { renderDecorations } from '../src/render/decorations';
import {
  COPY_COMMAND,
  REGENERATE_COMMAND,
  SPIKE_COPY_COMMAND,
  SPIKE_REGENERATE_COMMAND,
  STALE_HOVER_MESSAGE,
  buildHoverMarkdown,
  hoverCommandPayload,
} from '../src/render/hover';
import { LAYOUT } from '../src/render/layout';
import { layoutMargin } from '../src/render/margin';
import * as vscode from 'vscode';

const root = fileURLToPath(new URL('..', import.meta.url));
const CH = LAYOUT.characterWidthPx;

const BUCKET = 'resource.aws_s3_bucket.deploys';

const MAIN_TF_HOVER_EXPLANATIONS: Readonly<
  Record<string, { label: string; detail: string }>
> = {
  'variable.environments': {
    label: 'Lists the environments that share this deploy bucket.',
    detail:
      'Names the deploy stages that share one bucket.\nTags follow the env list.\nInputs: the environments variable.',
  },
  [BUCKET]: {
    label: 'Creates the S3 bucket that stores deploy artifacts.',
    detail:
      'Creates the S3 bucket that stores deploy artifacts.\nBucket naming follows the deploy vocabulary.\nInputs: the bucket resource body.',
  },
  'resource.aws_s3_bucket_ownership_controls.deploys': {
    label: 'Prefers bucket-owner object ownership on the deploys bucket.',
    detail:
      'Prefers bucket-owner object ownership on the deploys bucket.\nKeeps ACLs from fighting the owner.\nInputs: the deploys bucket.',
  },
};

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

async function loadBlocks(file: 'main.tf' | 'sg.tf'): Promise<{ text: string; blocks: Block[] }> {
  const text = loadFixture('terraform', file);
  const blocks = await findBlocks({ getText: () => text, languageId: 'terraform' }, { symbols: [] });
  return { text, blocks };
}

function fakeEditor(source: string, caretLine = 0) {
  const lines = source.split('\n');
  const captured: vscode.DecorationOptions[][] = [];
  const editor = {
    document: {
      uri: { toString: () => `file:///tmp/hover-${source.length}.tf` },
      lineCount: lines.length,
      lineAt(line: number) {
        const text = lines[line] ?? '';
        const end = new vscode.Position(line, text.length);
        return {
          text,
          range: new vscode.Range(new vscode.Position(line, 0), end),
        };
      },
    },
    selection: { active: new vscode.Position(caretLine, 0) },
    options: { tabSize: 2 },
    setDecorations(_type: unknown, options: readonly vscode.DecorationOptions[]) {
      captured.push([...options]);
    },
  };
  return { editor: editor as unknown as vscode.TextEditor, captured };
}

describe('buildHoverMarkdown', () => {
  it('shows 2–3 line detail plus Regenerate and Copy in Full / Truncate', () => {
    const markdown = buildHoverMarkdown({
      label: 'Applies the coupon percent when one is present.',
      detail:
        'Multiplies the running total by (1 − percent/100) when a coupon exists.\npercent is a 0–100 figure, not a fraction.\nInputs: the pre-discount total.',
      showActions: true,
      blockId: 'applyDiscount',
    });

    expect(markdown).toContain(
      'Multiplies the running total by (1 − percent/100) when a coupon exists.\n\npercent is a 0–100 figure, not a fraction.\n\nInputs: the pre-discount total.',
    );
    expect(markdown).not.toContain('Applies the coupon percent when one is present.');
    expect(markdown).toContain(`command:${REGENERATE_COMMAND}?`);
    expect(markdown).toContain(`command:${COPY_COMMAND}?`);
    expect(markdown).toMatch(/\[Regenerate\]\(command:sidenote\.regenerate\?/);
    expect(markdown).toMatch(/\[Copy\]\(command:sidenote\.copy\?/);
  });

  it('stale hover shows Re-explain instead of detail or Copy', () => {
    const markdown = buildHoverMarkdown({
      label: 'Creates the S3 bucket that stores deploy artifacts.',
      detail:
        'Creates the S3 bucket that stores deploy artifacts.\nBucket naming follows the deploy vocabulary.',
      showActions: true,
      blockId: BUCKET,
      stale: true,
    });
    expect(markdown).toContain(STALE_HOVER_MESSAGE);
    expect(markdown).toMatch(/\[Re-explain\]\(command:sidenote\.regenerate\?/);
    expect(markdown).not.toContain('Copy');
    expect(markdown).not.toContain('Bucket naming follows');
    expect(markdown).not.toContain('Regenerate');
  });

  it('shows only the one-line label in Bracket-only, with no actions', () => {
    const markdown = buildHoverMarkdown({
      label: 'Applies the coupon percent when one is present.',
      detail: 'longer 2–3 line detail that must not appear',
      showActions: false,
      blockId: 'applyDiscount',
    });
    expect(markdown).toBe('Applies the coupon percent when one is present.');
    expect(markdown).not.toContain('longer');
    expect(markdown).not.toContain('command:');
    expect(markdown).not.toContain('Regenerate');
    expect(markdown).not.toContain('Copy');
  });

  it('falls back to the margin label when cached detail is empty', () => {
    const markdown = buildHoverMarkdown({
      label: 'Creates the S3 bucket that stores deploy artifacts.',
      detail: '  ',
      showActions: true,
      blockId: BUCKET,
    });
    expect(markdown).toContain('Creates the S3 bucket that stores deploy artifacts.');
    expect(markdown).toContain(`command:${COPY_COMMAND}?`);
  });
});

describe('hoverCommandPayload', () => {
  it('copies cached detail, not the markdown footer', () => {
    expect(
      hoverCommandPayload({
        blockId: 'applyDiscount',
        label: 'one-liner',
        detail: 'line one\nline two',
      }),
    ).toEqual({
      id: 'applyDiscount',
      text: 'line one\nline two',
    });
  });
});

describe('Copy and Regenerate commands', () => {
  it('Copy writes the description to the clipboard and does not throw', async () => {
    await vscode.env.clipboard.writeText('sentinel');
    const written = await copyDescription({
      text: 'Creates the S3 bucket that stores deploy artifacts.',
    });
    expect(written).toBe('Creates the S3 bucket that stores deploy artifacts.');
    expect(await vscode.env.clipboard.readText()).toBe(
      'Creates the S3 bucket that stores deploy artifacts.',
    );
    expect(await copyDescription(undefined)).toBeUndefined();
  });

  it('Regenerate without an explained block is a no-op and does not fetch', async () => {
    const fetch = (): never => {
      throw new Error('hover must not call a provider');
    };
    const previous = globalThis.fetch;
    globalThis.fetch = fetch as typeof globalThis.fetch;
    try {
      await expect(regenerateBlock({ id: BUCKET })).resolves.toBe(BUCKET);
      await expect(regenerateBlock(undefined)).resolves.toBeUndefined();
    } finally {
      globalThis.fetch = previous;
    }
  });
});

describe('renderDecorations hoverMessage', () => {
  it('attaches trusted Full-stage hover from cached detail, never covering the label', async () => {
    const { text, blocks } = await loadBlocks('main.tf');
    const { editor, captured } = fakeEditor(text);
    const result = renderDecorations(editor, {
      blocks,
      explanations: MAIN_TF_HOVER_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });

    expect(result.stage).toBe('full');
    expect(result.explainedCount).toBe(3);
    expect(result.decorationCount).toBeGreaterThan(0);
    const hover = result.hovers[BUCKET];
    expect(hover).toContain('Bucket naming follows the deploy vocabulary.');
    expect(hover).toContain(`command:${COPY_COMMAND}?`);
    expect(hover).toContain(`command:${REGENERATE_COMMAND}?`);

    const marginOptions = captured.find((options) =>
      options.some((option) => option.hoverMessage !== undefined),
    );
    expect(marginOptions).toBeDefined();
    expect(marginOptions!.length).toBe(result.decorationCount);
    const withHover = marginOptions!.filter((option) => option.hoverMessage);
    expect(withHover.length).toBeGreaterThan(0);
    const md = withHover[0]!.hoverMessage as vscode.MarkdownString;
    expect(md.value).toContain('command:sidenote.copy');
    expect(md.isTrusted).toEqual({
      enabledCommands: [COPY_COMMAND, REGENERATE_COMMAND],
    });
    expect(
      marginOptions!.every((option) =>
        option.renderOptions?.after?.textDecoration?.includes('url("data:image/svg+xml'),
      ),
    ).toBe(true);
  });

  it('assumes a wide enough pane so long files still draw margin text', async () => {
    // The long line is a block's first line, so the bars must clear it.
    const long = `  function inner() { // ${'x'.repeat(90)}`;
    const source = ['export function outer() {', '  const a = 1;', long, '    return 1;', '  }', '}', ''].join(
      '\n',
    );
    const blocks = [
      {
        path: 'outer',
        kind: 'function',
        name: 'outer',
        languageId: 'typescript',
        startLine: 0,
        endLine: 5,
        startCharacter: 0,
        endCharacter: 1,
        depth: 0,
        source: source,
        children: [
          {
            path: 'outer/inner',
            kind: 'function',
            name: 'inner',
            languageId: 'typescript',
            startLine: 2,
            endLine: 4,
            startCharacter: 0,
            endCharacter: 1,
            depth: 1,
            source: 'function inner() {\n    return 1;\n  }',
            children: [],
          },
        ],
      },
    ];
    const { editor, captured } = fakeEditor(source);
    const forcedNarrow = renderDecorations(editor, {
      blocks,
      explanations: {
        outer: { label: 'Outer wrapper.', detail: 'Outer detail.' },
        'outer/inner': { label: 'Inner helper.', detail: 'Inner detail.' },
      },
      editorWidthPx: 830,
      characterWidthPx: CH,
    });
    expect(forcedNarrow.stage).toBe('bracket-only');

    const assumed = renderDecorations(editor, {
      blocks,
      explanations: {
        outer: { label: 'Outer wrapper.', detail: 'Outer detail.' },
        'outer/inner': { label: 'Inner helper.', detail: 'Inner detail.' },
      },
      characterWidthPx: CH,
    });
    expect(assumed.stage).not.toBe('bracket-only');
    expect(assumed.explainedCount).toBe(2);
    const svg = captured
      .filter((options) => options.some((option) => option.renderOptions?.after))
      .at(-1)
      ?.map((option) => {
        const decoration = option.renderOptions?.after?.textDecoration ?? '';
        return decodeURIComponent(/url\("([^"]+)"\)/.exec(decoration)?.[1] ?? '');
      })
      .join('\n');
    expect(svg).toMatch(/Outer|Inner|wrapper|helper/);
  });

  it('Bracket-only hover is the one-line label without command URIs', async () => {
    const { text, blocks } = await loadBlocks('main.tf');
    const { editor, captured } = fakeEditor(text);
    const result = renderDecorations(editor, {
      blocks,
      explanations: MAIN_TF_HOVER_EXPLANATIONS,
      editorWidthPx: 626,
      characterWidthPx: CH,
      longestLineChars: 57,
    });

    expect(result.stage).toBe('bracket-only');
    const hover = result.hovers[BUCKET];
    expect(hover).toBe('Creates the S3 bucket that stores deploy artifacts.');
    expect(hover).not.toContain('command:');
    expect(hover).not.toContain('Regenerate');
    expect(Object.values(result.hovers).every((value) => !value.includes('command:'))).toBe(true);

    const marginOptions = captured.find((options) =>
      options.some((option) => option.hoverMessage !== undefined),
    );
    expect(marginOptions).toBeDefined();
    const messages = marginOptions!
      .map((option) => option.hoverMessage as vscode.MarkdownString | undefined)
      .filter((md): md is vscode.MarkdownString => md !== undefined);
    expect(messages.some((md) => md.value === hover)).toBe(true);
    expect(messages.every((md) => md.isTrusted === false)).toBe(true);
    expect(messages.every((md) => !md.value.includes('command:'))).toBe(true);
  });

  it('Truncate hover still includes Regenerate and Copy', async () => {
    const { text, blocks } = await loadBlocks('main.tf');
    const { editor } = fakeEditor(text);
    const result = renderDecorations(editor, {
      blocks,
      explanations: MAIN_TF_HOVER_EXPLANATIONS,
      editorWidthPx: 760,
      characterWidthPx: CH,
      longestLineChars: 57,
    });
    expect(result.stage).toBe('truncate');
    expect(result.hovers[BUCKET]).toContain('Bucket naming follows the deploy vocabulary.');
    expect(result.hovers[BUCKET]).toContain(`command:${COPY_COMMAND}?`);
    expect(result.hovers[BUCKET]).toContain(`command:${REGENERATE_COMMAND}?`);
  });

  it('still hovers a legacy plain-string explanation as the label', async () => {
    const { text, blocks } = await loadBlocks('main.tf');
    const { editor } = fakeEditor(text);
    const result = renderDecorations(editor, {
      blocks,
      explanations: { [BUCKET]: 'Creates the S3 bucket that stores deploy artifacts.' },
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });
    expect(result.explainedCount).toBe(1);
    expect(result.hovers[BUCKET]).toContain('Creates the S3 bucket that stores deploy artifacts.');
    expect(result.hovers[BUCKET]).toContain(`command:${COPY_COMMAND}?`);
  });
});

describe('hoverBlockId', () => {
  it('uses the innermost covering block on a nested line', async () => {
    const { text, blocks } = await loadBlocks('sg.tf');
    const layout = layoutMargin({
      editorWidthPx: 1400,
      characterWidthPx: CH,
      longestLineChars: LAYOUT.mockLongestLineChars,
      lineCharCounts: text.split('\n').map((line) => line.length),
      blocks,
      explanations: {
        'module.vpc': { label: 'VPC', detail: 'vpc detail' },
        'resource.aws_security_group.web': { label: 'SG', detail: 'sg detail' },
        'resource.aws_security_group.web/dynamic.ingress': {
          label: 'ingress',
          detail: 'ingress detail',
        },
        'resource.aws_security_group.web/dynamic.egress': {
          label: 'egress',
          detail: 'egress detail',
        },
      },
    });
    const ingress = layout.blocks.find((block) => block.id.endsWith('dynamic.ingress'));
    expect(ingress).toBeDefined();
    const models = planLineDrawings(
      layout,
      text.split('\n').map((line) => line.length),
      CH,
      19,
      'fresh',
      ingress!.id,
    );
    const mid = models.find((model) => model.line === ingress!.startLine + 1);
    expect(mid?.hoverBlockId).toBe('resource.aws_security_group.web/dynamic.ingress');
  });
});

describe('hover.ts isolation', () => {
  it('does not import vscode; spike command ids alias the product ids', () => {
    const source = readFileSync(join(root, 'src/render/hover.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
    expect(source).not.toMatch(/require\(['"]vscode['"]\)/);
    expect(COPY_COMMAND).toBe('sidenote.copy');
    expect(REGENERATE_COMMAND).toBe('sidenote.regenerate');
    expect(SPIKE_COPY_COMMAND).toBe(COPY_COMMAND);
    expect(SPIKE_REGENERATE_COMMAND).toBe(REGENERATE_COMMAND);
  });
});

describe('flatten sanity', () => {
  it('keeps main.tf paths used by hover fixtures', async () => {
    const { blocks } = await loadBlocks('main.tf');
    expect(flattenBlocks(blocks).map((block) => block.path)).toEqual(Object.keys(MAIN_TF_HOVER_EXPLANATIONS));
  });
});
