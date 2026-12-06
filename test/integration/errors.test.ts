import * as assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { type Block, findBlocks, flattenBlocks } from '../../src/blocks/findBlocks';

type RenderDecorationsResult = {
  stage: 'full' | 'truncate' | 'bracket-only';
  decorationCount: number;
  explainedCount: number;
  visual: 'fresh' | 'loading' | 'stale';
  hovers: Readonly<Record<string, string>>;
};

type ExplainCommandResult = {
  requested: string[];
  cached: unknown[];
  accepted: unknown[];
  paths: string[];
  decorationCount: number;
  explainedCount: number;
  stage: RenderDecorationsResult['stage'];
};

type ExplainFailureNotice = {
  message: string;
  offerSetApiKey: boolean;
  offerShowLog?: boolean;
};

type LlmSendRequest = { prompt: string; signal?: AbortSignal };

type LlmProvider = {
  id: string;
  send(request: LlmSendRequest): Promise<{ text: string }>;
};

type SidenoteExtensionApi = {
  lastMarginRender: () => RenderDecorationsResult | undefined;
  lastExplain: () => ExplainCommandResult | undefined;
  lastExplainFailure: () => ExplainFailureNotice | undefined;
  setTestProvider: (provider: LlmProvider | undefined) => void;
  isExplaining: (uri?: string) => boolean;
  getFileState: (uri: string) => Map<string, 'loading' | 'fresh' | 'stale'>;
  getApiKey: (provider: 'openai' | 'anthropic' | 'openai-compatible' | 'claude-code') => Promise<string | undefined>;
  writeApiKey: (
    provider: 'openai' | 'anthropic' | 'openai-compatible' | 'claude-code',
    apiKey: string,
  ) => Promise<void>;
  mementoSnapshot: () => {
    workspaceState: Record<string, unknown>;
    globalState: Record<string, unknown>;
  };
};

type CountingProvider = LlmProvider & { calls: number };

const BUCKET = 'resource.aws_s3_bucket.deploys';
const SECRET = 'sk-keep-this-integration-key';

class LlmError extends Error {
  readonly name = 'LlmError';
  constructor(
    readonly kind: string,
    message: string,
    readonly provider: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

function fixtureText(...parts: string[]): string {
  return readFileSync(join(__dirname, '..', '..', '..', 'fixtures', ...parts), 'utf8');
}

function throwingProvider(error: LlmError): CountingProvider {
  return {
    id: error.provider,
    calls: 0,
    async send() {
      this.calls += 1;
      throw error;
    },
  };
}

function okProvider(): CountingProvider {
  return {
    id: 'claude-code',
    calls: 0,
    async send(request) {
      this.calls += 1;
      const marker = 'Blocks to explain:';
      const index = request.prompt.indexOf(marker);
      assert.ok(index >= 0, 'expected a batched explain prompt');
      const payload = JSON.parse(request.prompt.slice(index + marker.length).trim()) as {
        blocks: Array<{ id: string; path: string }>;
      };
      return {
        text: JSON.stringify({
          blocks: payload.blocks.map((block) => ({
            id: block.id,
            label: `Label for ${block.path}`,
            detail: `Detail for ${block.path}`,
          })),
        }),
      };
    },
  };
}

function malformedProvider(): CountingProvider {
  return {
    id: 'claude-code',
    calls: 0,
    async send() {
      this.calls += 1;
      return { text: 'not-json Creates the S3 bucket that stores deploy artifacts.' };
    },
  };
}

async function openMainTf(): Promise<vscode.TextEditor> {
  const dir = mkdtempSync(join(tmpdir(), 'sidenote-errors-'));
  const path = join(dir, 'main.tf');
  writeFileSync(path, fixtureText('terraform', 'main.tf'));
  const document = await vscode.workspace.openTextDocument(path);
  return vscode.window.showTextDocument(document);
}

async function blocksFor(editor: vscode.TextEditor): Promise<Block[]> {
  return findBlocks(editor.document, {
    executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
  });
}

suite('Explain error handling (real host)', () => {
  let api: SidenoteExtensionApi;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    api = (await extension.activate()) as SidenoteExtensionApi;
    assert.ok(extension.isActive);
  });

  setup(async () => {
    await vscode.commands.executeCommand('sidenote.clearCache');
  });

  teardown(async () => {
    api.setTestProvider(undefined);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('401 during Explain this file clears loading and does not wipe the stored key', async () => {
    await api.writeApiKey('openai', SECRET);
    const editor = await openMainTf();
    const blocks = await blocksFor(editor);
    assert.equal(flattenBlocks(blocks).length, 3);

    const provider = throwingProvider(
      new LlmError('auth', 'Authentication failed. Check the API key.', 'openai', 401),
    );
    api.setTestProvider(provider);

    const result = (await vscode.commands.executeCommand('sidenote.explainFile')) as
      | ExplainCommandResult
      | undefined;
    assert.equal(result, undefined);
    assert.equal(provider.calls, 1);
    assert.equal(api.isExplaining(), false);
    assert.equal(api.lastMarginRender(), undefined);
    assert.equal(api.getFileState(editor.document.uri.toString()).size, 0);

    const failure = api.lastExplainFailure();
    assert.ok(failure);
    assert.equal(failure.offerSetApiKey, true);
    assert.match(failure.message, /API key/);
    assert.equal(await api.getApiKey('openai'), SECRET);
    assert.equal(api.mementoSnapshot().globalState['sidenote.apiKey.openai'], undefined);
  });

  test('429 leaves existing labels and does not retry', async () => {
    await openMainTf();
    const ok = okProvider();
    api.setTestProvider(ok);
    const first = (await vscode.commands.executeCommand('sidenote.explainFile')) as
      | ExplainCommandResult
      | undefined;
    assert.ok(first);
    assert.equal(first.explainedCount, 3);
    assert.equal(ok.calls, 1);
    assert.ok((api.lastMarginRender()?.decorationCount ?? 0) > 0);

    await vscode.commands.executeCommand('sidenote.clearCache');
    const limited = throwingProvider(
      new LlmError('rate_limit', 'The provider rate-limited this request.', 'openai', 429),
    );
    api.setTestProvider(limited);

    const second = (await vscode.commands.executeCommand('sidenote.explainFile')) as
      | ExplainCommandResult
      | undefined;
    assert.equal(second, undefined);
    assert.equal(limited.calls, 1);
    assert.equal(api.isExplaining(), false);
    assert.equal(api.lastMarginRender()?.explainedCount, 3);
    assert.equal(api.lastMarginRender()?.visual, 'fresh');
    assert.ok(/Label for|Detail for/.test(api.lastMarginRender()?.hovers[BUCKET] ?? ''));
    assert.match(api.lastExplainFailure()?.message ?? '', /rate-limited/i);
  });

  test('malformed JSON is not cached or drawn', async () => {
    const editor = await openMainTf();
    const provider = malformedProvider();
    api.setTestProvider(provider);

    const result = (await vscode.commands.executeCommand('sidenote.explainFile')) as
      | ExplainCommandResult
      | undefined;
    assert.equal(result, undefined);
    assert.equal(provider.calls, 1);
    assert.equal(api.lastMarginRender(), undefined);
    assert.match(api.lastExplainFailure()?.message ?? '', /could not use the provider response/i);
    const snapshot = api.mementoSnapshot().workspaceState;
    assert.equal(JSON.stringify(snapshot).includes('Creates the S3 bucket'), false);
  });

  test('timeout during Explain selection does not retry', async () => {
    const editor = await openMainTf();
    const blocks = await blocksFor(editor);
    const bucket = flattenBlocks(blocks).find((block) => block.path === BUCKET);
    assert.ok(bucket);
    editor.selection = new vscode.Selection(bucket.startLine + 1, 0, bucket.startLine + 1, 0);

    const provider = throwingProvider(new LlmError('timeout', 'The request timed out.', 'openai'));
    api.setTestProvider(provider);

    const result = (await vscode.commands.executeCommand('sidenote.explainSelection')) as
      | ExplainCommandResult
      | undefined;
    assert.equal(result, undefined);
    assert.equal(provider.calls, 1);
    assert.equal(api.isExplaining(), false);
    assert.match(api.lastExplainFailure()?.message ?? '', /timed out/i);
    assert.equal(api.lastExplainFailure()?.offerShowLog, true);
  });

  test('Re-explain keeps sibling labels when the provider fails', async () => {
    const editor = await openMainTf();
    const ok = okProvider();
    api.setTestProvider(ok);
    const first = (await vscode.commands.executeCommand('sidenote.explainFile')) as
      | ExplainCommandResult
      | undefined;
    assert.ok(first);
    assert.equal(first.explainedCount, 3);

    const parse = malformedProvider();
    api.setTestProvider(parse);
    const regenerated = (await vscode.commands.executeCommand('sidenote.regenerate', {
      id: BUCKET,
    })) as string | undefined;
    assert.equal(regenerated, BUCKET);
    assert.equal(parse.calls, 1);
    assert.equal(api.lastMarginRender()?.explainedCount, 3);
    assert.ok(/Label for|Detail for/.test(api.lastMarginRender()?.hovers[BUCKET] ?? ''));
    assert.match(api.lastExplainFailure()?.message ?? '', /could not use the provider response/i);
  });
});
