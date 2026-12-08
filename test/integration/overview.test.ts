import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';

type OverviewState = {
  ready: boolean;
  file: {
    name: string;
    explained: number;
    total: number;
    blocks: Array<{ path: string; label: string | undefined; state: string; line: number }>;
  } | undefined;
  cachedCount: number;
};

type LlmProvider = {
  id: string;
  send(request: { prompt: string }): Promise<{ text: string }>;
};

type SidenoteExtensionApi = {
  setTestProvider: (provider: LlmProvider | undefined) => void;
  overview: () => OverviewState | undefined;
  refreshOverview: () => Promise<OverviewState | undefined>;
};

function fakeProvider(): LlmProvider {
  return {
    id: 'claude-code',
    async send(request) {
      const marker = 'Blocks to explain:';
      const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf(marker) + marker.length).trim()) as {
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

suite('Sidenote Overview', () => {
  let api: SidenoteExtensionApi;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    api = (await extension.activate()) as SidenoteExtensionApi;
  });

  setup(async () => {
    api.setTestProvider(fakeProvider());
    await vscode.commands.executeCommand('sidenote.clearCache');
  });

  teardown(async () => {
    api.setTestProvider(undefined);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('lists the active file’s blocks, then their labels after Explain', async () => {
    const uri = vscode.Uri.file(join(__dirname, '..', '..', '..', 'fixtures', 'terraform', 'main.tf'));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    await vscode.commands.executeCommand('sidenote.overview.focus');

    const before = await waitFor(async () => {
      const state = await api.refreshOverview();
      return state?.file?.name === 'main.tf' && state.file.total > 0 ? state : undefined;
    });
    assert.equal(before.file?.explained, 0);
    assert.ok(before.file?.blocks.every((block) => block.state === 'not-explained'));

    // The sidebar is focused now; Explain still targets the editor.
    await vscode.commands.executeCommand('sidenote.explainFile');
    const after = await waitFor(async () => {
      const state = await api.refreshOverview();
      return state?.file?.explained === state?.file?.total ? state : undefined;
    });
    assert.ok(after.cachedCount >= after.file!.total);
    for (const block of after.file!.blocks) {
      assert.equal(block.label, `Label for ${block.path}`);
      assert.ok(block.line >= 1);
    }
  });
});

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error('timed out waiting for the Overview');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
