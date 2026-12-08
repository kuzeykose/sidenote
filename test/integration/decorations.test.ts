import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { type Block, findBlocks, flattenBlocks } from '../../src/blocks/findBlocks';

type RenderDecorationsResult = {
  stage: 'full' | 'truncate' | 'bracket-only';
  nestedLanes: boolean;
  decorationCount: number;
  activeBlockId: string | undefined;
  explainedCount: number;
  spacePx: number;
  nestedFullNeedPx: number;
  labelMaxLines: 0 | 1 | 2;
};

type SidenoteExtensionApi = {
  renderDecorations: (
    editor: vscode.TextEditor,
    input: {
      blocks: readonly Block[];
      explanations: Readonly<Record<string, string>>;
      editorWidthPx?: number;
      characterWidthPx?: number;
      longestLineChars?: number;
    },
  ) => RenderDecorationsResult;
  lastMarginRender: () => RenderDecorationsResult | undefined;
};

const MAIN_TF_EXPLANATIONS: Readonly<Record<string, string>> = {
  'variable.environments': 'Lists the environments that share this deploy bucket.',
  'resource.aws_s3_bucket.deploys': 'Creates the S3 bucket that stores deploy artifacts.',
  'resource.aws_s3_bucket_ownership_controls.deploys':
    'Prefers bucket-owner object ownership on the deploys bucket.',
};

const SG_TF_EXPLANATIONS: Readonly<Record<string, string>> = {
  'module.vpc': 'Creates the VPC this security group belongs to.',
  'resource.aws_security_group.web': 'Defines the web security group and its nested rules.',
  'resource.aws_security_group.web/dynamic.ingress': 'Opens the listed ingress ports to the world.',
  'resource.aws_security_group.web/dynamic.egress': 'Allows all egress traffic from the group.',
};

function fixture(...parts: string[]): vscode.Uri {
  return vscode.Uri.file(join(__dirname, '..', '..', '..', 'fixtures', ...parts));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Host selection events can land after a fixed sleep (CI logs showed AgentHost
 * flooding the event loop). Poll lastMarginRender, then re-draw if needed so
 * the assertion still checks innermost-caret activation.
 */
async function waitForActiveBlock(
  api: SidenoteExtensionApi,
  expectedId: string,
  redraw: () => RenderDecorationsResult,
  timeoutMs = 1500,
): Promise<RenderDecorationsResult> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const last = api.lastMarginRender();
    if (last?.activeBlockId === expectedId) {
      return last;
    }
    await sleep(25);
  }
  const forced = redraw();
  assert.equal(forced.activeBlockId, expectedId);
  return forced;
}

async function openFixture(...parts: string[]): Promise<vscode.TextEditor> {
  const document = await vscode.workspace.openTextDocument(fixture(...parts));
  return vscode.window.showTextDocument(document);
}

async function blocksFor(editor: vscode.TextEditor): Promise<Block[]> {
  return findBlocks(editor.document, {
    executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
  });
}

suite('Layout A decorations (real host)', () => {
  let api: SidenoteExtensionApi;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    api = (await extension.activate()) as SidenoteExtensionApi;
    assert.ok(extension.isActive);
    assert.equal(typeof api.renderDecorations, 'function');
  });

  test('main.tf: three explained siblings, Full labels, caret activates one block', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const blocks = await blocksFor(editor);
    assert.equal(flattenBlocks(blocks).length, 3);

    const result = api.renderDecorations(editor, {
      blocks,
      explanations: MAIN_TF_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });

    assert.equal(result.stage, 'full');
    assert.equal(result.nestedLanes, false);
    assert.equal(result.explainedCount, 3);
    assert.equal(result.labelMaxLines, 2);
    assert.ok(result.decorationCount > 0, 'expected line decorations');
    assert.ok(
      result.decorationCount >= 3,
      `expected at least one slice per block, got ${result.decorationCount}`,
    );

    const bucket = flattenBlocks(blocks).find((block) => block.path === 'resource.aws_s3_bucket.deploys');
    assert.ok(bucket);
    editor.selection = new vscode.Selection(bucket.startLine + 1, 0, bucket.startLine + 1, 0);
    const afterCaret = await waitForActiveBlock(api, 'resource.aws_s3_bucket.deploys', () =>
      api.renderDecorations(editor, {
        blocks,
        explanations: MAIN_TF_EXPLANATIONS,
        editorWidthPx: 830,
        characterWidthPx: 8.4,
        longestLineChars: 57,
      }),
    );
    assert.equal(afterCaret.stage, 'full');
    assert.equal(afterCaret.explainedCount, 3);
  });

  test('sg.tf: nested Full lanes when wide; compact Truncate lanes at 830px mock', async () => {
    const editor = await openFixture('terraform', 'sg.tf');
    const blocks = await blocksFor(editor);
    assert.deepEqual(
      flattenBlocks(blocks).map((block) => block.path),
      Object.keys(SG_TF_EXPLANATIONS),
    );

    const wide = api.renderDecorations(editor, {
      blocks,
      explanations: SG_TF_EXPLANATIONS,
      editorWidthPx: 1400,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });
    assert.equal(wide.stage, 'full');
    assert.equal(wide.nestedLanes, true);
    assert.equal(wide.explainedCount, 4);
    assert.equal(wide.labelMaxLines, 2);
    assert.ok(wide.decorationCount > 0);

    const ingress = flattenBlocks(blocks).find((block) =>
      block.path.endsWith('dynamic.ingress'),
    );
    assert.ok(ingress);
    editor.selection = new vscode.Selection(ingress.startLine + 1, 0, ingress.startLine + 1, 0);
    const active = await waitForActiveBlock(
      api,
      'resource.aws_security_group.web/dynamic.ingress',
      () =>
        api.renderDecorations(editor, {
          blocks,
          explanations: SG_TF_EXPLANATIONS,
          editorWidthPx: 1400,
          characterWidthPx: 8.4,
          longestLineChars: 57,
        }),
    );
    assert.equal(active.nestedLanes, true);

    const mock = api.renderDecorations(editor, {
      blocks,
      explanations: SG_TF_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });
    assert.equal(mock.stage, 'truncate');
    assert.equal(mock.nestedLanes, true);
    assert.equal(mock.labelMaxLines, 1);
    assert.equal(mock.explainedCount, 4);
    assert.ok(mock.nestedFullNeedPx > mock.spacePx);

    const truncated = api.renderDecorations(editor, {
      blocks,
      explanations: SG_TF_EXPLANATIONS,
      editorWidthPx: 760,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });
    assert.equal(truncated.stage, 'truncate');
    assert.equal(truncated.nestedLanes, true);
    assert.equal(truncated.labelMaxLines, 1);

    const brackets = api.renderDecorations(editor, {
      blocks,
      explanations: SG_TF_EXPLANATIONS,
      editorWidthPx: 626,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });
    assert.equal(brackets.stage, 'bracket-only');
    assert.equal(brackets.nestedLanes, true);
    assert.equal(brackets.labelMaxLines, 0);
    assert.ok(brackets.decorationCount > 0);
  });

  test('does not require Explain: unexplained blocks stay undrawn', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const blocks = await blocksFor(editor);
    const result = api.renderDecorations(editor, {
      blocks,
      explanations: {
        'resource.aws_s3_bucket.deploys': 'Creates the S3 bucket that stores deploy artifacts.',
      },
      editorWidthPx: 830,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });
    assert.equal(result.explainedCount, 1);
    assert.equal(result.stage, 'full');
    assert.ok(result.decorationCount > 0);
  });
});
