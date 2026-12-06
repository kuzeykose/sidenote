import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { type Block, findBlocks, flattenBlocks } from '../../src/blocks/findBlocks';

type BlockExplanation = string | { label?: string; summary?: string; detail?: string };

type RenderDecorationsResult = {
  stage: 'full' | 'truncate' | 'bracket-only';
  nestedLanes: boolean;
  decorationCount: number;
  activeBlockId: string | undefined;
  explainedCount: number;
  labelMaxLines: 0 | 1 | 2;
  hovers: Readonly<Record<string, string>>;
};

type LlmProvider = {
  id: string;
  send(request: { prompt: string }): Promise<{ text: string }>;
};

type SidenoteExtensionApi = {
  renderDecorations: (
    editor: vscode.TextEditor,
    input: {
      blocks: readonly Block[];
      explanations: Readonly<Record<string, BlockExplanation>>;
      editorWidthPx?: number;
      characterWidthPx?: number;
      longestLineChars?: number;
    },
  ) => RenderDecorationsResult;
  lastMarginRender: () => RenderDecorationsResult | undefined;
  setTestProvider: (provider: LlmProvider | undefined) => void;
};

type FakeProvider = LlmProvider & { calls: number };

const BUCKET = 'resource.aws_s3_bucket.deploys';

const MAIN_TF_HOVER_EXPLANATIONS: Readonly<Record<string, { label: string; detail: string }>> = {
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

function fixture(...parts: string[]): vscode.Uri {
  return vscode.Uri.file(join(__dirname, '..', '..', '..', 'fixtures', ...parts));
}

function fakeProvider(): FakeProvider {
  return {
    id: 'claude-code',
    calls: 0,
    async send() {
      this.calls += 1;
      throw new Error('hover must not call a provider');
    },
  };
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

suite('Hover tooltip (real host)', () => {
  let api: SidenoteExtensionApi;
  let provider: FakeProvider;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    api = (await extension.activate()) as SidenoteExtensionApi;
    assert.ok(extension.isActive);
    assert.equal(typeof api.renderDecorations, 'function');
  });

  setup(() => {
    provider = fakeProvider();
    api.setTestProvider(provider);
  });

  teardown(() => {
    api.setTestProvider(undefined);
  });

  test('registers Copy and Regenerate without adding them to the palette', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('sidenote.copy'));
    assert.ok(commands.includes('sidenote.regenerate'));

    const pkg = vscode.extensions.getExtension('kuzeykose.sidenote')?.packageJSON as {
      contributes: { commands: Array<{ command: string }> };
    };
    const contributed = pkg.contributes.commands.map((command) => command.command);
    assert.equal(contributed.includes('sidenote.copy'), false);
    assert.equal(contributed.includes('sidenote.regenerate'), false);
  });

  test('Full-stage hover shows cached detail plus Regenerate and Copy', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const blocks = await blocksFor(editor);
    assert.equal(flattenBlocks(blocks).length, 3);

    const result = api.renderDecorations(editor, {
      blocks,
      explanations: MAIN_TF_HOVER_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });

    assert.equal(result.stage, 'full');
    assert.equal(result.explainedCount, 3);
    assert.ok(result.decorationCount > 0);

    const hover = result.hovers[BUCKET];
    assert.ok(hover, 'expected hover markdown for the bucket block');
    assert.ok(hover.includes('Creates the S3 bucket that stores deploy artifacts.'));
    assert.ok(hover.includes('Bucket naming follows the deploy vocabulary.'));
    assert.ok(hover.includes('Inputs: the bucket resource body.'));
    assert.ok(hover.includes('command:sidenote.regenerate'));
    assert.ok(hover.includes('command:sidenote.copy'));
    assert.equal(provider.calls, 0);

    const last = api.lastMarginRender();
    assert.equal(last?.hovers[BUCKET], hover);
    assert.equal(last?.decorationCount, result.decorationCount);
  });

  test('Copy writes the description; Regenerate is a no-op without an explained block', async () => {
    const document = await vscode.workspace.openTextDocument({
      language: 'plaintext',
      content: 'not explained',
    });
    await vscode.window.showTextDocument(document);

    await vscode.env.clipboard.writeText('sentinel');
    const copied = (await vscode.commands.executeCommand(
      'sidenote.copy',
      { text: 'Creates the S3 bucket that stores deploy artifacts.' },
    )) as string | undefined;
    assert.equal(copied, 'Creates the S3 bucket that stores deploy artifacts.');
    assert.equal(
      await vscode.env.clipboard.readText(),
      'Creates the S3 bucket that stores deploy artifacts.',
    );

    const regenerated = (await vscode.commands.executeCommand('sidenote.regenerate', {
      id: BUCKET,
    })) as string | undefined;
    assert.equal(regenerated, BUCKET);
    assert.equal(provider.calls, 0);
  });

  test('Bracket-only hover is the one-line label and omits Regenerate and Copy', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const blocks = await blocksFor(editor);
    const result = api.renderDecorations(editor, {
      blocks,
      explanations: MAIN_TF_HOVER_EXPLANATIONS,
      editorWidthPx: 626,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });

    assert.equal(result.stage, 'bracket-only');
    assert.equal(result.labelMaxLines, 0);
    const hover = result.hovers[BUCKET];
    assert.equal(hover, 'Creates the S3 bucket that stores deploy artifacts.');
    assert.equal(hover.includes('command:'), false);
    assert.equal(hover.includes('Regenerate'), false);
    assert.equal(hover.includes('Copy'), false);
    assert.ok(result.decorationCount > 0);
    assert.equal(provider.calls, 0);
  });

  test('legacy string explanations still hover; neighboring decorations stay drawn', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const blocks = await blocksFor(editor);
    const result = api.renderDecorations(editor, {
      blocks,
      explanations: {
        'variable.environments': 'Lists the environments that share this deploy bucket.',
        [BUCKET]: 'Creates the S3 bucket that stores deploy artifacts.',
        'resource.aws_s3_bucket_ownership_controls.deploys':
          'Prefers bucket-owner object ownership on the deploys bucket.',
      },
      editorWidthPx: 830,
      characterWidthPx: 8.4,
      longestLineChars: 57,
    });

    assert.equal(result.explainedCount, 3);
    assert.ok(result.decorationCount >= 3);
    assert.ok(result.hovers['variable.environments']?.includes('Lists the environments'));
    assert.ok(result.hovers[BUCKET]?.includes('Creates the S3 bucket'));
    assert.ok(
      result.hovers['resource.aws_s3_bucket_ownership_controls.deploys']?.includes(
        'Prefers bucket-owner',
      ),
    );
    assert.equal(provider.calls, 0);
  });
});
