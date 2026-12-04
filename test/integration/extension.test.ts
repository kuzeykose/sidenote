import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Extension', () => {
  test('activates', async () => {
    const extension = vscode.extensions.getExtension('kuzeykose.sidenote');
    assert.ok(extension, 'kuzeykose.sidenote should be present');
    await extension.activate();
    assert.strictEqual(extension.isActive, true);
  });
});
