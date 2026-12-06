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
  staleBlockIds: readonly string[];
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

type LlmSendRequest = { prompt: string; signal?: AbortSignal };

type LlmProvider = {
  id: string;
  send(request: LlmSendRequest): Promise<{ text: string }>;
};

type SidenoteExtensionApi = {
  lastMarginRender: () => RenderDecorationsResult | undefined;
  lastExplain: () => ExplainCommandResult | undefined;
  setTestProvider: (provider: LlmProvider | undefined) => void;
  getFileState: (uri: string) => Map<string, 'loading' | 'fresh' | 'stale'>;
};

type CountingProvider = LlmProvider & { calls: number };

const BUCKET = 'resource.aws_s3_bucket.deploys';
const VARIABLE = 'variable.environments';
const OWNERSHIP = 'resource.aws_s3_bucket_ownership_controls.deploys';
const STALE_MESSAGE = 'Code changed since this was explained.';

function fixtureText(...parts: string[]): string {
  return readFileSync(join(__dirname, '..', '..', '..', 'fixtures', ...parts), 'utf8');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countingProvider(): CountingProvider {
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
            label: `Label ${this.calls} for ${block.path}`,
            detail: `Detail ${this.calls} for ${block.path}`,
          })),
        }),
      };
    },
  };
}

async function openMainTf(): Promise<vscode.TextEditor> {
  const dir = mkdtempSync(join(tmpdir(), 'sidenote-stale-'));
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

async function waitFor<T>(
  read: () => T,
  match: (value: T) => boolean,
  timeoutMs = 2500,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = read();
    if (match(value)) {
      return value;
    }
    await sleep(25);
  }
  const last = read();
  assert.ok(match(last), `timed out waiting for condition, last=${JSON.stringify(last)}`);
  return last;
}

async function insertForceDestroy(editor: vscode.TextEditor): Promise<void> {
  const line = editor.document
    .getText()
    .split('\n')
    .findIndex((text) => text.includes('bucket = "acme-deploys"'));
  assert.ok(line >= 0, 'expected the S3 bucket assignment line');
  const edited = await editor.edit((builder) => {
    builder.insert(new vscode.Position(line + 1, 0), '  force_destroy = true\n');
  });
  assert.equal(edited, true);
}

suite('Stale explanations (real host)', () => {
  let api: SidenoteExtensionApi;
  let provider: CountingProvider;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    api = (await extension.activate()) as SidenoteExtensionApi;
    assert.ok(extension.isActive);
  });

  setup(async () => {
    provider = countingProvider();
    api.setTestProvider(provider);
    await vscode.commands.executeCommand('sidenote.clearCache');
  });

  teardown(async () => {
    api.setTestProvider(undefined);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('editing one resource dims only that block until Re-explain', async () => {
    const editor = await openMainTf();
    const blocks = await blocksFor(editor);
    assert.equal(flattenBlocks(blocks).length, 3);

    const explained = (await vscode.commands.executeCommand('sidenote.explainFile')) as
      | ExplainCommandResult
      | undefined;
    assert.ok(explained);
    assert.equal(explained.explainedCount, 3);
    assert.equal(provider.calls, 1);

    const uri = editor.document.uri.toString();
    assert.equal(api.getFileState(uri).get(BUCKET), 'fresh');
    assert.equal(api.getFileState(uri).get(VARIABLE), 'fresh');
    assert.equal(api.getFileState(uri).get(OWNERSHIP), 'fresh');

    await insertForceDestroy(editor);
    await waitFor(
      () => api.getFileState(uri).get(BUCKET),
      (status) => status === 'stale',
    );

    assert.equal(api.getFileState(uri).get(VARIABLE), 'fresh');
    assert.equal(api.getFileState(uri).get(OWNERSHIP), 'fresh');
    assert.equal(provider.calls, 1, 'typing must not call the provider');

    const rendered = await waitFor(
      () => api.lastMarginRender(),
      (value) => (value?.staleBlockIds.includes(BUCKET) ?? false) && value?.visual === 'fresh',
    );
    assert.deepEqual([...rendered!.staleBlockIds], [BUCKET]);
    const staleHover = rendered!.hovers[BUCKET];
    assert.ok(staleHover?.includes(STALE_MESSAGE));
    assert.ok(staleHover?.includes('[Re-explain](command:sidenote.regenerate'));
    assert.equal(staleHover?.includes('Copy'), false);
    assert.equal(staleHover?.includes('Detail 1 for'), false);
    assert.equal(staleHover?.includes('Label 1 for'), false);
    assert.equal(rendered!.hovers[VARIABLE]?.includes(STALE_MESSAGE), false);
    assert.ok(
      /Label 1 for|Detail 1 for/.test(rendered!.hovers[VARIABLE] ?? ''),
      `expected fresh sibling hover, got ${rendered!.hovers[VARIABLE]}`,
    );
    assert.ok(/Label 1 for|Detail 1 for/.test(rendered!.hovers[OWNERSHIP] ?? ''));

    const regenerated = (await vscode.commands.executeCommand('sidenote.regenerate', {
      id: BUCKET,
    })) as string | undefined;
    assert.equal(regenerated, BUCKET);
    assert.equal(provider.calls, 2);

    await waitFor(
      () => api.getFileState(uri).get(BUCKET),
      (status) => status === 'fresh',
    );
    assert.equal(api.getFileState(uri).get(VARIABLE), 'fresh');
    assert.equal(api.getFileState(uri).get(OWNERSHIP), 'fresh');

    const fresh = api.lastMarginRender();
    assert.ok(fresh);
    assert.deepEqual([...fresh.staleBlockIds], []);
    assert.ok(
      /Label 2 for|Detail 2 for/.test(fresh.hovers[BUCKET] ?? ''),
      `expected re-explained hover, got ${fresh.hovers[BUCKET]}`,
    );
    assert.equal(fresh.hovers[BUCKET]?.includes(STALE_MESSAGE), false);
    assert.ok(/Label 1 for|Detail 1 for/.test(fresh.hovers[VARIABLE] ?? ''));
    assert.ok(/Label 1 for|Detail 1 for/.test(fresh.hovers[OWNERSHIP] ?? ''));

    const after = editor.document.getText();
    const extra = await editor.edit((builder) => {
      const line = after.split('\n').findIndex((text) => text.includes('force_destroy'));
      assert.ok(line >= 0);
      builder.insert(new vscode.Position(line + 1, 0), '  # still stale later\n');
    });
    assert.equal(extra, true);

    await waitFor(
      () => api.getFileState(uri).get(BUCKET),
      (status) => status === 'stale',
    );
    await sleep(150);
    assert.equal(provider.calls, 2, 'further typing must not auto-call the provider');
    assert.equal(api.getFileState(uri).get(VARIABLE), 'fresh');
    assert.equal(api.getFileState(uri).get(OWNERSHIP), 'fresh');
  });
});
