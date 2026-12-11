import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from 'vscode-jsonrpc/node';

/**
 * Drives the built `dist/sidenote-lsp.js` the way an editor would: initialize,
 * open a file, ask for code actions, run the explain command, then read inlay
 * hints. The model is a fake OpenAI-compatible endpoint on localhost.
 */

const SERVER = join(__dirname, '..', 'dist', 'sidenote-lsp.js');
const URI = 'file:///project/cart.ts';
const SOURCE = [
  'export class Cart {',
  '  add(item: string) {',
  '    return item;',
  '  }',
  '}',
  '',
  'export function total(n: number) {',
  '  return n;',
  '}',
].join('\n');

let fake: Server;
let baseUrl = '';
let modelCalls = 0;
let child: ChildProcess;
let rpc: MessageConnection;
let cacheDir = '';
const refreshes: string[] = [];
const messages: string[] = [];

function labelFor(path: string): string {
  return `Note for ${path}`;
}

beforeAll(async () => {
  fake = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      modelCalls++;
      const prompt: string = JSON.parse(body).messages.at(-1).content;
      const payload = JSON.parse(prompt.slice(prompt.lastIndexOf('{"blocks"')));
      const blocks = payload.blocks.map((b: { id: string; path: string }) => ({
        id: b.id,
        label: labelFor(b.path),
        detail: `Detail for ${b.path}`,
      }));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ blocks }) } }] }));
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  if (typeof address !== 'object' || address === null) throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;

  cacheDir = mkdtempSync(join(tmpdir(), 'sidenote-lsp-test-'));
  child = spawn(process.execPath, [SERVER, '--stdio'], {
    env: { ...process.env, SIDENOTE_CACHE_DIR: cacheDir },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  rpc = createMessageConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
  rpc.onRequest('workspace/inlayHint/refresh', () => {
    refreshes.push('inlayHint');
    return null;
  });
  rpc.onRequest('workspace/codeLens/refresh', () => {
    refreshes.push('codeLens');
    return null;
  });
  rpc.onRequest('workspace/configuration', (params: { items: { section?: string }[] }) =>
    params.items.map((item) =>
      item.section === 'sidenote'
        ? { provider: 'openai-compatible', baseUrl, model: 'fake-model' }
        : { sidenote: { provider: 'openai-compatible', baseUrl, model: 'fake-model' } },
    ),
  );
  rpc.onRequest('window/workDoneProgress/create', () => null);
  rpc.onNotification('window/showMessage', (p: { message: string }) => messages.push(p.message));
  rpc.onNotification('window/logMessage', () => undefined);
  rpc.onNotification('$/progress', () => undefined);
  rpc.listen();

  await rpc.sendRequest('initialize', {
    processId: process.pid,
    rootUri: 'file:///project',
    workspaceFolders: [{ uri: 'file:///project', name: 'project' }],
    capabilities: {
      workspace: { configuration: true, inlayHint: { refreshSupport: true }, codeLens: { refreshSupport: true } },
      window: { workDoneProgress: true },
    },
    clientInfo: { name: 'test-client' },
  });
  await rpc.sendNotification('initialized', {});
  await rpc.sendNotification('textDocument/didOpen', {
    textDocument: { uri: URI, languageId: 'typescript', version: 1, text: SOURCE },
  });
});

afterAll(async () => {
  rpc?.dispose();
  child?.kill();
  await new Promise<void>((resolve) => fake?.close(() => resolve()));
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
});

const wholeFile = { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } };

type Hint = { position: { line: number; character: number }; label: string; tooltip?: { value: string } };

describe('sidenote-lsp over stdio', () => {
  it('shows nothing and calls no model before the user asks', async () => {
    const hints = await rpc.sendRequest<Hint[]>('textDocument/inlayHint', { textDocument: { uri: URI }, range: wholeFile });
    expect(hints).toEqual([]);
    expect(modelCalls).toBe(0);
  });

  it('offers the explain command as a code action', async () => {
    const actions = await rpc.sendRequest<{ title: string; command: { command: string; arguments: unknown[] } }[]>(
      'textDocument/codeAction',
      { textDocument: { uri: URI }, range: wholeFile, context: { diagnostics: [] } },
    );
    expect(actions.map((a) => a.title)).toContain('Sidenote: Add sidenotes to this file');
    expect(actions[0].command).toEqual({
      title: 'Sidenote: Add sidenotes to this file',
      command: 'sidenote.explainFile',
      arguments: [URI],
    });
  });

  it('explains on request, asks the editor to refresh, then returns end-of-line hints', async () => {
    await rpc.sendRequest('workspace/executeCommand', { command: 'sidenote.explainFile', arguments: [URI] });
    expect(modelCalls).toBe(1);
    expect(refreshes).toContain('inlayHint');
    expect(messages).toEqual([]);

    const hints = await rpc.sendRequest<Hint[]>('textDocument/inlayHint', { textDocument: { uri: URI }, range: wholeFile });
    expect(hints.map((h) => [h.position.line, h.position.character, h.label])).toEqual([
      [0, 'export class Cart {'.length, labelFor('Cart')],
      [1, '  add(item: string) {'.length, labelFor('Cart/add')],
      [6, 'export function total(n: number) {'.length, labelFor('total')],
    ]);
    expect(hints[0].tooltip?.value).toBe('Detail for Cart');
  });

  it('uses the cache on a second run instead of calling the model again', async () => {
    await rpc.sendRequest('workspace/executeCommand', { command: 'sidenote.explainFile', arguments: [URI] });
    expect(modelCalls).toBe(1);
  });

  it('marks a changed block as outdated without calling the model', async () => {
    await rpc.sendNotification('textDocument/didChange', {
      textDocument: { uri: URI, version: 2 },
      contentChanges: [{ range: { start: { line: 7, character: 9 }, end: { line: 7, character: 10 } }, text: 'n + 1' }],
    });
    const hints = await rpc.sendRequest<Hint[]>('textDocument/inlayHint', { textDocument: { uri: URI }, range: wholeFile });
    const total = hints.find((h) => h.position.line === 6);
    expect(total?.label).toBe(`${labelFor('total')} (outdated)`);
    expect(hints.find((h) => h.position.line === 0)?.label).toBe(labelFor('Cart'));
    expect(modelCalls).toBe(1);
  });
});
