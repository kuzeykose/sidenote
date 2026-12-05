import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { type Block, blocksFromSymbols, findBlocks, flattenBlocks } from '../../src/blocks/findBlocks';

function fixture(...parts: string[]): vscode.Uri {
  return vscode.Uri.file(join(__dirname, '..', '..', '..', 'fixtures', ...parts));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeSymbols(symbols: readonly vscode.DocumentSymbol[], indent = 0): string {
  return symbols
    .map((symbol) => {
      const kind = vscode.SymbolKind[symbol.kind] ?? String(symbol.kind);
      const range = `${symbol.range.start.line}:${symbol.range.start.character}-${symbol.range.end.line}:${symbol.range.end.character}`;
      const line = `${'  '.repeat(indent)}${symbol.name} [${kind}] ${range}`;
      const children = summarizeSymbols(symbol.children ?? [], indent + 1);
      return children ? `${line}\n${children}` : line;
    })
    .join('\n');
}

function summarizeBlocks(blocks: readonly Block[], indent = 0): string {
  return blocks
    .map((block) => {
      const line = `${'  '.repeat(indent)}${block.path} [${block.kind} d${block.depth}] ${block.startLine}-${block.endLine}`;
      const children = summarizeBlocks(block.children, indent + 1);
      return children ? `${line}\n${children}` : line;
    })
    .join('\n');
}

async function openFixture(...parts: string[]): Promise<vscode.TextDocument> {
  const uri = fixture(...parts);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  return document;
}

async function waitForSymbols(
  uri: vscode.Uri,
  timeoutMs: number,
): Promise<vscode.DocumentSymbol[]> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = [];
  while (Date.now() < deadline) {
    last = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
    if (Array.isArray(last) && last.length > 0) {
      return last as vscode.DocumentSymbol[];
    }
    await sleep(250);
  }
  throw new Error(`No document symbols for ${uri.fsPath}; last=${JSON.stringify(last)}`);
}

suite('findBlocks vs real language servers', () => {
  test('TypeScript language server: nested class/method/function/arrow extents', async () => {
    const tsExt = vscode.extensions.getExtension('vscode.typescript-language-features');
    assert.ok(tsExt, 'built-in TypeScript language features should be present');
    await tsExt.activate();

    const document = await openFixture('typescript', 'language-server.ts');
    assert.equal(document.languageId, 'typescript');

    const symbols = await waitForSymbols(document.uri, 30000);
    console.log('TS document symbols:\n' + summarizeSymbols(symbols));

    const blocks = await findBlocks(document, {
      executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
    });
    console.log('TS findBlocks:\n' + summarizeBlocks(blocks));
    assert.deepEqual(
      flattenBlocks(blocksFromSymbols(symbols, document.getText(), document.languageId)).map((block) => block.path),
      flattenBlocks(blocks).map((block) => block.path),
    );

    const flat = flattenBlocks(blocks);
    const byName = new Map(flat.map((block) => [block.name, block]));

    const orderService = byName.get('OrderService');
    assert.ok(orderService, 'class OrderService');
    assert.equal(orderService.kind, 'class');
    assert.equal(orderService.depth, 0);
    assert.equal(orderService.startLine, 6);
    assert.equal(orderService.endLine, 25);
    assert.ok(orderService.source.includes('class OrderService'));
    assert.equal(
      orderService.children.map((child) => child.name).sort().join(','),
      'listOrders,processOrder',
    );

    const processOrder = byName.get('processOrder');
    assert.ok(processOrder, 'method processOrder');
    assert.equal(processOrder.kind, 'method');
    assert.equal(processOrder.depth, 1);
    assert.equal(processOrder.path, 'OrderService/processOrder');
    assert.equal(processOrder.startLine, 7);
    assert.equal(processOrder.endLine, 20);

    const applyDiscount = byName.get('applyDiscount');
    assert.ok(applyDiscount, 'nested function applyDiscount');
    assert.equal(applyDiscount.kind, 'function');
    assert.equal(applyDiscount.depth, 2);
    assert.equal(applyDiscount.path, 'OrderService/processOrder/applyDiscount');
    assert.equal(applyDiscount.startLine, 8);
    assert.equal(applyDiscount.endLine, 13);

    const charge = byName.get('charge');
    assert.ok(charge, 'nested const arrow charge');
    assert.equal(charge.kind, 'variable');
    assert.equal(charge.path, 'OrderService/processOrder/charge');
    assert.equal(charge.depth, 2);
    assert.equal(charge.startLine, 15);
    assert.equal(charge.endLine, 17);

    const standalone = byName.get('standalone');
    assert.ok(standalone, 'function standalone');
    assert.equal(standalone.depth, 0);
    assert.equal(standalone.startLine, 27);
    assert.equal(standalone.endLine, 33);
    const nested = byName.get('nestedInStandalone');
    assert.ok(nested, 'nested function nestedInStandalone');
    assert.equal(nested.path, 'standalone/nestedInStandalone');
    assert.equal(nested.depth, 1);
    assert.equal(nested.startLine, 28);
    assert.equal(nested.endLine, 30);

    const arrowRoot = byName.get('arrowRoot');
    assert.ok(arrowRoot, 'const arrow arrowRoot');
    assert.equal(arrowRoot.kind, 'variable');
    assert.equal(arrowRoot.depth, 0);
    assert.equal(arrowRoot.startLine, 35);
    assert.equal(arrowRoot.endLine, 40);
    const innerArrow = byName.get('innerArrow');
    assert.ok(innerArrow, 'nested const arrow innerArrow');
    assert.equal(innerArrow.path, 'arrowRoot/innerArrow');
    assert.equal(innerArrow.depth, 1);
    assert.equal(innerArrow.startLine, 36);
    assert.equal(innerArrow.endLine, 38);
  });

  test('Terraform fixture uses HCL in the host even without a Terraform language server', async () => {
    const document = await openFixture('terraform', 'sg.tf');
    const blocks = await findBlocks(document, {
      executeCommand: vscode.commands.executeCommand,
    });
    console.log(`sg.tf languageId=${document.languageId}`);
    console.log('Terraform findBlocks:\n' + summarizeBlocks(blocks));

    const flat = flattenBlocks(blocks);
    assert.deepEqual(
      flat.map((block) => block.path),
      [
        'module.vpc',
        'resource.aws_security_group.web',
        'resource.aws_security_group.web/dynamic.ingress',
        'resource.aws_security_group.web/dynamic.egress',
      ],
    );
    assert.equal(flat[2].depth, 1);
    assert.equal(flat[3].depth, 1);
    assert.equal(blocks[1].children.length, 2);
    assert.ok(flat.every((block) => block.languageId === 'terraform'));
  });

  test('Python language server nested class/method if the extension is installed', async function () {
    const pythonExt = vscode.extensions.getExtension('ms-python.python');
    const pylanceExt = vscode.extensions.getExtension('ms-python.vscode-pylance');
    if (!pythonExt && !pylanceExt) {
      console.log('Python extension not installed; skipping live Python language-server check');
      this.skip();
      return;
    }

    const pythonConfig = vscode.workspace.getConfiguration('python');
    await pythonConfig.update('defaultInterpreterPath', '/usr/bin/python3', vscode.ConfigurationTarget.Global);
    await pythonConfig.update('languageServer', 'Jedi', vscode.ConfigurationTarget.Global);

    if (pythonExt && !pythonExt.isActive) {
      await pythonExt.activate();
    }
    if (pylanceExt && !pylanceExt.isActive) {
      try {
        await pylanceExt.activate();
      } catch (error) {
        console.log('Pylance activate failed: ' + String(error));
      }
    }

    const document = await openFixture('python', 'nested.py');
    let symbols: vscode.DocumentSymbol[] = [];
    try {
      symbols = await waitForSymbols(document.uri, 20000);
    } catch (error) {
      console.log(String(error));
      console.log(
        'Python LS did not produce document symbols in this host (interpreter/Jedi/Pylance). Leaving as skip.',
      );
      this.skip();
      return;
    }
    console.log('Python document symbols:\n' + summarizeSymbols(symbols));

    const blocks = await findBlocks(document, {
      executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
    });
    console.log('Python findBlocks:\n' + summarizeBlocks(blocks));

    const flat = flattenBlocks(blocks);
    const byName = new Map(flat.map((block) => [block.name, block]));
    const cls = byName.get('OrderService');
    assert.ok(cls, 'class OrderService');
    assert.equal(cls.kind, 'class');
    assert.equal(cls.depth, 0);
    assert.equal(cls.startLine, 0);
    assert.equal(cls.endLine, 10);

    const processOrder = byName.get('process_order');
    assert.ok(processOrder, 'process_order');
    assert.equal(processOrder.kind, 'method');
    assert.equal(processOrder.depth, 1);
    assert.equal(processOrder.path, 'OrderService/process_order');
    assert.equal(processOrder.startLine, 1);
    assert.equal(processOrder.endLine, 7);

    const applyDiscount = byName.get('apply_discount');
    assert.ok(applyDiscount, 'nested function apply_discount');
    assert.equal(applyDiscount.depth, 2);
    assert.equal(applyDiscount.path, 'OrderService/process_order/apply_discount');
    assert.equal(applyDiscount.startLine, 2);
    assert.equal(applyDiscount.endLine, 5);

    const listOrders = byName.get('list_orders');
    assert.ok(listOrders, 'list_orders');
    assert.equal(listOrders.depth, 1);
    assert.equal(listOrders.startLine, 9);
    assert.equal(listOrders.endLine, 10);
  });
});
