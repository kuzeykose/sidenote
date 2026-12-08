import * as assert from 'node:assert/strict';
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

type LlmSendRequest = { prompt: string; signal?: AbortSignal };

type LlmProvider = {
  id: string;
  send(request: LlmSendRequest): Promise<{ text: string }>;
};

type SidenoteExtensionApi = {
  lastMarginRender: () => RenderDecorationsResult | undefined;
  lastExplain: () => ExplainCommandResult | undefined;
  setTestProvider: (provider: LlmProvider | undefined) => void;
  isExplaining: (uri?: string) => boolean;
  loadingMessage: () => string | undefined;
  getFileState: (uri: string) => Map<string, 'loading' | 'fresh' | 'stale'>;
  statusBar: () => { visible: boolean; text: string } | undefined;
};

type DelayedProvider = LlmProvider & {
  calls: number;
  release: () => void;
};

function fixture(...parts: string[]): vscode.Uri {
  return vscode.Uri.file(join(__dirname, '..', '..', '..', 'fixtures', ...parts));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function delayedProvider(): DelayedProvider {
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });

  return {
    id: 'claude-code',
    calls: 0,
    release: () => releaseGate(),
    async send(request) {
      this.calls += 1;
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          const error = new Error('The request was cancelled.');
          error.name = 'AbortError';
          reject(error);
        };
        if (request.signal?.aborted) {
          abort();
          return;
        }
        request.signal?.addEventListener('abort', abort, { once: true });
        void gate.then(() => {
          if (request.signal?.aborted) {
            abort();
            return;
          }
          resolve();
        });
      });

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

async function openFixture(...parts: string[]): Promise<vscode.TextEditor> {
  const document = await vscode.workspace.openTextDocument(fixture(...parts));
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
  timeoutMs = 2000,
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

suite('Loading state (real host)', () => {
  let api: SidenoteExtensionApi;
  let provider: DelayedProvider;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    api = (await extension.activate()) as SidenoteExtensionApi;
    assert.ok(extension.isActive);
  });

  setup(async () => {
    provider = delayedProvider();
    api.setTestProvider(provider);
    await vscode.commands.executeCommand('sidenote.clearCache');
  });

  teardown(() => {
    provider.release();
    api.setTestProvider(undefined);
  });

  test('title button swaps to a spinner and busy command is hidden from the palette', () => {
    const pkg = vscode.extensions.getExtension('kuzeykose.sidenote')?.packageJSON as {
      contributes: {
        commands: Array<{ command: string; icon?: string }>;
        menus: {
          'editor/title': Array<{ command: string; when?: string }>;
          'editor/context': Array<{ command: string; when?: string }>;
          commandPalette: Array<{ command: string; when?: string }>;
        };
      };
    };
    const busy = pkg.contributes.commands.find((command) => command.command === 'sidenote.explainBusy');
    assert.equal(busy?.icon, '$(loading~spin)');
    assert.ok(
      pkg.contributes.menus['editor/title'].some(
        (item) =>
          item.command === 'sidenote.explainFile' &&
          item.when?.includes('!sidenote.explaining') &&
          item.when.includes('resourceScheme == file'),
      ),
    );
    assert.ok(
      pkg.contributes.menus['editor/title'].some(
        (item) =>
          item.command === 'sidenote.explainBusy' &&
          item.when?.includes('sidenote.explaining') &&
          item.when.includes('resourceScheme == file'),
      ),
    );
    assert.ok(
      pkg.contributes.menus['editor/context']?.some(
        (item) => item.command === 'sidenote.explainFile' && item.when === 'editorTextFocus',
      ),
    );
    assert.ok(
      pkg.contributes.menus.commandPalette.some(
        (item) => item.command === 'sidenote.explainBusy' && item.when === 'false',
      ),
    );
  });

  test('Explain this file shows loading placeholders, then real labels', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const blocks = await blocksFor(editor);
    assert.equal(flattenBlocks(blocks).length, 3);

    const pending = vscode.commands.executeCommand('sidenote.explainFile') as Thenable<
      ExplainCommandResult | undefined
    >;

    const loading = await waitFor(
      () => api.lastMarginRender(),
      (value) => value?.visual === 'loading' && (value.decorationCount ?? 0) > 0,
    );
    assert.equal(loading?.explainedCount, 3);
    assert.deepEqual(loading?.hovers, {});
    assert.equal(api.isExplaining(), true);
    assert.equal(api.loadingMessage(), 'Explaining main.tf…');
    await waitFor(
      () => api.statusBar()?.text ?? '',
      (text) => /Adding sidenotes/.test(text),
    );
    const uri = editor.document.uri.toString();
    assert.equal(api.getFileState(uri).get('resource.aws_s3_bucket.deploys'), 'loading');
    assert.equal(provider.calls, 1);

    provider.release();
    const result = await pending;
    assert.ok(result);
    assert.equal(result.explainedCount, 3);
    assert.equal(api.isExplaining(), false);
    assert.equal(api.loadingMessage(), undefined);

    const rendered = api.lastMarginRender();
    assert.equal(rendered?.visual, 'fresh');
    assert.ok((rendered?.decorationCount ?? 0) > 0);
    assert.ok(/Label for|Detail for/.test(rendered?.hovers['resource.aws_s3_bucket.deploys'] ?? ''));
    assert.equal(api.getFileState(uri).get('resource.aws_s3_bucket.deploys'), 'fresh');
  });

  test('closing the editor mid-request cancels and does not paint another file', async () => {
    const editor = await openFixture('terraform', 'main.tf');
    const pending = vscode.commands.executeCommand('sidenote.explainFile') as Thenable<
      ExplainCommandResult | undefined
    >;

    await waitFor(
      () => api.lastMarginRender(),
      (value) => value?.visual === 'loading',
    );
    const loadingCount = api.lastMarginRender()?.decorationCount ?? 0;
    assert.ok(loadingCount > 0);
    assert.equal(api.isExplaining(), true);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const result = await pending;
    assert.equal(result, undefined);
    assert.equal(api.isExplaining(), false);
    assert.equal(api.loadingMessage(), undefined);

    const other = await openFixture('terraform', 'sg.tf');
    assert.ok(other.document.uri.toString().endsWith('sg.tf'));
    const last = api.lastMarginRender();
    assert.equal(last, undefined);
    assert.notEqual(other.document.uri.toString(), editor.document.uri.toString());
  });
});
