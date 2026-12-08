import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findBlocks, flattenBlocks } from '../src/blocks/findBlocks';
import { hashBlock } from '../src/blocks/hash';
import { initializeCache, lookup, type WorkspaceStateLike } from '../src/cache/store';
import {
  explainFile,
  explainSelection,
  lastExplainFailure,
  regenerateBlock,
} from '../src/commands';
import {
  initializeConfig,
  writeApiKey,
  type SecretStorageLike,
  type SettingsReader,
} from '../src/config';
import { setTestProvider } from '../src/explain';
import {
  LlmError,
  SET_API_KEY_ACTION,
  SHOW_LOG_ACTION,
  explainFailureNotice,
  type LlmProvider,
} from '../src/llm/provider';
import { clearDecorations, lastMarginRender } from '../src/render/decorations';
import { getFileState, isExplaining, resetFileState } from '../src/state';
import * as vscode from 'vscode';

const root = fileURLToPath(new URL('..', import.meta.url));
const FILE = 'file:///tmp/errors-main.tf';
const BUCKET = 'resource.aws_s3_bucket.deploys';
const SECRET = 'sk-keep-this-key-please';

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

const MAIN = loadFixture('terraform', 'main.tf');

class MemoryMemento implements WorkspaceStateLike {
  readonly data = new Map<string, unknown>();

  get<T = unknown>(key: string): T | undefined {
    if (!this.data.has(key)) {
      return undefined;
    }
    return structuredClone(this.data.get(key)) as T;
  }

  update(key: string, value: unknown): Thenable<void> {
    if (value === undefined) {
      this.data.delete(key);
    } else {
      this.data.set(key, JSON.parse(JSON.stringify(value)) as unknown);
    }
    return Promise.resolve();
  }
}

class MemorySecretStorage implements SecretStorageLike {
  readonly data = new Map<string, string>();
  readonly ops: Array<{ op: 'get' | 'store' | 'delete'; key: string }> = [];

  get(key: string): Thenable<string | undefined> {
    this.ops.push({ op: 'get', key });
    return Promise.resolve(this.data.get(key));
  }

  store(key: string, value: string): Thenable<void> {
    this.ops.push({ op: 'store', key });
    this.data.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Thenable<void> {
    this.ops.push({ op: 'delete', key });
    this.data.delete(key);
    return Promise.resolve();
  }
}

class MemorySettings implements SettingsReader {
  constructor(private readonly values: Record<string, unknown>) {}
  get<T = unknown>(key: string): T | undefined {
    return this.values[key] as T | undefined;
  }
}

type ThrowingProvider = LlmProvider & { calls: number };

function throwingProvider(error: LlmError): ThrowingProvider {
  return {
    id: error.provider,
    calls: 0,
    async send() {
      this.calls += 1;
      throw error;
    },
  };
}

function okProvider(): ThrowingProvider {
  return {
    id: 'claude-code',
    calls: 0,
    async send(request) {
      this.calls += 1;
      const marker = 'Blocks to explain:';
      const index = request.prompt.indexOf(marker);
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

function fakeEditor(source: string) {
  const lines = source.split('\n');
  const captured: vscode.DecorationOptions[][] = [];
  const editor = {
    document: {
      uri: { toString: () => FILE },
      fileName: '/tmp/errors-main.tf',
      languageId: 'terraform',
      isClosed: false,
      getText: () => source,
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
    selection: {
      start: new vscode.Position(0, 0),
      end: new vscode.Position(0, 0),
      active: new vscode.Position(0, 0),
    },
    options: { tabSize: 2 },
    setDecorations(_type: unknown, options: readonly vscode.DecorationOptions[]) {
      captured.push([...options]);
    },
  };
  return { editor: editor as unknown as vscode.TextEditor, captured };
}

async function bindWorkspace(input: {
  provider: 'claude-code' | 'openai';
  apiKey?: string;
}): Promise<MemorySecretStorage> {
  const secrets = new MemorySecretStorage();
  initializeConfig({
    getSection: () =>
      new MemorySettings({
        provider: input.provider,
        model: '',
        baseUrl: '',
        claudeCodePath: 'claude',
      }),
    secrets,
  });
  initializeCache(new MemoryMemento());
  if (input.apiKey) {
    await writeApiKey(secrets, input.provider === 'claude-code' ? 'openai' : input.provider, input.apiKey);
  }
  return secrets;
}

let warnings: Array<{ message: string; items: unknown[] }>;

beforeEach(() => {
  resetFileState();
  warnings = [];
  vi.spyOn(vscode.window, 'showWarningMessage').mockImplementation(async (message: string, ...items: unknown[]) => {
    warnings.push({ message, items });
    return undefined;
  });
});

afterEach(() => {
  const editor = vscode.window.activeTextEditor as vscode.TextEditor | undefined;
  if (editor) {
    clearDecorations(editor);
  }
  setTestProvider(undefined);
  resetFileState();
  vscode.window.visibleTextEditors.length = 0;
  vscode.window.activeTextEditor = undefined;
  vi.restoreAllMocks();
});

describe('explainFailureNotice', () => {
  it('maps the three known failure classes and stays silent on cancel', () => {
    expect(
      explainFailureNotice(
        new LlmError({ kind: 'auth', message: 'Authentication failed. Check the API key.', provider: 'openai' }),
      ),
    ).toEqual({
      message: 'Sidenote could not authenticate with ChatGPT (OpenAI). Check the API key.',
      offerSetApiKey: true,
    });
    expect(
      explainFailureNotice(
        new LlmError({ kind: 'rate_limit', message: 'The provider rate-limited this request.', provider: 'anthropic' }),
      ),
    ).toEqual({
      message: 'Sidenote was rate-limited. Existing labels were left as they were.',
      offerSetApiKey: false,
    });
    expect(
      explainFailureNotice(
        new LlmError({
          kind: 'parse',
          message: 'The provider returned a response that could not be parsed.',
          provider: 'openai',
        }),
      ),
    ).toEqual({
      message: 'Sidenote could not use the provider response. Nothing from that reply was cached or drawn.',
      offerSetApiKey: false,
      offerShowLog: true,
    });
    expect(
      explainFailureNotice(new LlmError({ kind: 'cancelled', message: 'The request was cancelled.', provider: 'openai' })),
    ).toBeUndefined();
  });

  it('covers timeout, missing CLI, and unsigned-in Claude Code without offering Set API key', () => {
    expect(
      explainFailureNotice(new LlmError({ kind: 'timeout', message: 'The request timed out.', provider: 'anthropic' })),
    ).toEqual({
      message: 'Sidenote timed out waiting for Anthropic.',
      offerSetApiKey: false,
      offerShowLog: true,
    });
    expect(
      explainFailureNotice(
        new LlmError({
          kind: 'timeout',
          message: 'The request timed out. still loading MCP',
          provider: 'claude-code',
        }),
      ),
    ).toEqual({
      message: 'Sidenote timed out waiting for Claude Code. still loading MCP',
      offerSetApiKey: false,
      offerShowLog: true,
    });
    expect(
      explainFailureNotice(
        new LlmError({
          kind: 'config',
          message: 'Claude Code CLI was not found. Install Claude Code or set sidenote.claudeCodePath.',
          provider: 'claude-code',
        }),
      ),
    ).toMatchObject({ offerSetApiKey: false });
    expect(
      explainFailureNotice(
        new LlmError({
          kind: 'auth',
          message: 'Claude Code is not logged in. Run `claude` in a terminal and sign in with your Claude subscription.',
          provider: 'claude-code',
        }),
      )?.offerSetApiKey,
    ).toBe(false);
  });

  it('offers Open settings for a key-based provider misconfiguration, not for Claude Code', () => {
    expect(
      explainFailureNotice(
        new LlmError({
          kind: 'config',
          message: 'No model is configured. Pick a Gemini model in Sidenote: Open settings.',
          provider: 'gemini',
        }),
      ),
    ).toEqual({
      message: 'Sidenote: No model is configured. Pick a Gemini model in Sidenote: Open settings.',
      offerSetApiKey: false,
      offerOpenSettings: true,
    });
    expect(
      explainFailureNotice(
        new LlmError({ kind: 'config', message: 'Claude Code CLI was not found.', provider: 'claude-code' }),
      )?.offerOpenSettings,
    ).toBeUndefined();
    expect(
      explainFailureNotice(new LlmError({ kind: 'auth', message: 'Authentication failed.', provider: 'grok' })),
    ).toEqual({
      message: 'Sidenote could not authenticate with Grok (xAI). Check the API key.',
      offerSetApiKey: true,
    });
  });

  it('does not import vscode', () => {
    const source = readFileSync(join(root, 'src/llm/provider.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
    expect(source).toMatch(/explainFailureNotice/);
  });
});

describe('Explain command failures', () => {
  it('401: clears loading, draws no labels, points at Set API key, and does not wipe SecretStorage', async () => {
    const secrets = await bindWorkspace({ provider: 'openai', apiKey: SECRET });
    const { editor, captured } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const provider = throwingProvider(
      new LlmError({
        kind: 'auth',
        message: 'Authentication failed. Check the API key.',
        provider: 'openai',
        status: 401,
      }),
    );
    setTestProvider(provider);

    const result = await explainFile();
    expect(result).toBeUndefined();
    expect(provider.calls).toBe(1);
    expect(isExplaining()).toBe(false);
    expect(getFileState(FILE).size).toBe(0);
    expect(lastMarginRender()).toBeUndefined();
    expect(captured.at(-1)).toEqual([]);
    expect(lastExplainFailure()).toEqual({
      message: 'Sidenote could not authenticate with ChatGPT (OpenAI). Check the API key.',
      offerSetApiKey: true,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.items).toEqual([SET_API_KEY_ACTION]);
    expect(secrets.ops.some((op) => op.op === 'delete')).toBe(false);
    expect(secrets.data.get('sidenote.apiKey.openai')).toBe(SECRET);
  });

  it('429: clears loading, keeps existing fresh labels, one message, no retry', async () => {
    await bindWorkspace({ provider: 'claude-code' });
    const { editor } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const ok = okProvider();
    setTestProvider(ok);
    const first = await explainFile();
    expect(first?.explainedCount).toBe(3);
    expect(ok.calls).toBe(1);
    expect(lastMarginRender()?.explainedCount).toBe(3);

    const limited = throwingProvider(
      new LlmError({
        kind: 'rate_limit',
        message: 'The provider rate-limited this request.',
        provider: 'openai',
        status: 429,
      }),
    );
    setTestProvider(limited);
    const { clear } = await import('../src/cache/store');
    await clear();

    const second = await explainFile();
    expect(second).toBeUndefined();
    expect(limited.calls).toBe(1);
    expect(isExplaining()).toBe(false);
    expect(lastMarginRender()?.explainedCount).toBe(3);
    expect(lastMarginRender()?.visual).toBe('fresh');
    expect(lastMarginRender()?.hovers[BUCKET]).toMatch(/Label for|Detail for/);
    expect(lastExplainFailure()?.message).toMatch(/rate-limited/i);
    expect(warnings).toHaveLength(1);
  });

  it('malformed JSON: clears loading, caches nothing, and does not render the body', async () => {
    await bindWorkspace({ provider: 'claude-code' });
    const { editor } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const provider: ThrowingProvider = {
      id: 'claude-code',
      calls: 0,
      async send() {
        this.calls += 1;
        return { text: 'Here is some prose and not JSON: Creates the S3 bucket that stores deploy artifacts.' };
      },
    };
    setTestProvider(provider);

    const result = await explainFile();
    expect(result).toBeUndefined();
    expect(provider.calls).toBe(1);
    expect(lastMarginRender()).toBeUndefined();
    expect(lastExplainFailure()?.message).toMatch(/could not use the provider response/i);

    const blocks = await findBlocks({ getText: () => MAIN, languageId: 'terraform' }, { symbols: [] });
    for (const block of flattenBlocks(blocks)) {
      expect(
        lookup(
          hashBlock({
            source: block.source,
            languageId: block.languageId,
            path: block.path,
            fileKey: FILE,
          }),
        ),
      ).toBeUndefined();
    }
  });

  it('timeout and generic HTTP failures notify once and do not retry', async () => {
    await bindWorkspace({ provider: 'claude-code' });
    const { editor } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const timeout = throwingProvider(
      new LlmError({ kind: 'timeout', message: 'The request timed out.', provider: 'openai' }),
    );
    setTestProvider(timeout);
    await explainFile();
    expect(timeout.calls).toBe(1);
    expect(lastExplainFailure()?.message).toBe('Sidenote timed out waiting for ChatGPT (OpenAI).');
    expect(lastExplainFailure()?.offerShowLog).toBe(true);
    expect(warnings.at(-1)?.items).toEqual([SHOW_LOG_ACTION]);
    expect(isExplaining()).toBe(false);

    const http = throwingProvider(
      new LlmError({ kind: 'http', message: 'The provider returned HTTP 500.', provider: 'openai', status: 500 }),
    );
    setTestProvider(http);
    await explainFile();
    expect(http.calls).toBe(1);
    expect(lastExplainFailure()?.message).toBe('Sidenote could not explain this file.');
  });

  it('cancellation is silent and restores previous labels', async () => {
    await bindWorkspace({ provider: 'claude-code' });
    const { editor } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    setTestProvider(okProvider());
    await explainFile();
    expect(lastMarginRender()?.explainedCount).toBe(3);
    warnings = [];

    const cancelled = throwingProvider(
      new LlmError({ kind: 'cancelled', message: 'The request was cancelled.', provider: 'claude-code' }),
    );
    setTestProvider(cancelled);
    const { clear } = await import('../src/cache/store');
    await clear();
    const result = await explainFile();
    expect(result).toBeUndefined();
    expect(cancelled.calls).toBe(1);
    expect(lastExplainFailure()).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(lastMarginRender()?.explainedCount).toBe(3);
  });

  it('missing API key offers Set API key and never starts a request', async () => {
    await bindWorkspace({ provider: 'openai' });
    const { editor } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const provider = throwingProvider(
      new LlmError({ kind: 'http', message: 'should not run', provider: 'openai' }),
    );
    setTestProvider(provider);

    const result = await explainFile();
    expect(result).toBeUndefined();
    expect(provider.calls).toBe(0);
    expect(lastExplainFailure()?.offerSetApiKey).toBe(true);
    expect(warnings[0]?.items).toEqual([SET_API_KEY_ACTION]);
  });

  it('Claude Code missing or unsigned-in surfaces the CLI message without Set API key', async () => {
    await bindWorkspace({ provider: 'claude-code' });
    const { editor } = fakeEditor(MAIN);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const missing = throwingProvider(
      new LlmError({
        kind: 'config',
        message:
          'Claude Code CLI was not found. Install Claude Code or set sidenote.claudeCodePath to the claude binary.',
        provider: 'claude-code',
      }),
    );
    setTestProvider(missing);
    await explainFile();
    expect(missing.calls).toBe(1);
    expect(lastExplainFailure()?.message).toMatch(/Claude Code CLI was not found/);
    expect(lastExplainFailure()?.offerSetApiKey).toBe(false);

    const unsigned = throwingProvider(
      new LlmError({
        kind: 'auth',
        message: 'Claude Code is not logged in. Run `claude` in a terminal and sign in with your Claude subscription.',
        provider: 'claude-code',
      }),
    );
    setTestProvider(unsigned);
    await explainFile();
    expect(unsigned.calls).toBe(1);
    expect(lastExplainFailure()?.offerSetApiKey).toBe(false);
    expect(lastExplainFailure()?.message).toMatch(/not logged in/i);
  });

  it('Explain selection and Re-explain use the same failure path without retrying', async () => {
    await bindWorkspace({ provider: 'claude-code' });
    const { editor } = fakeEditor(MAIN);
    const bucket = (await findBlocks({ getText: () => MAIN, languageId: 'terraform' }, { symbols: [] })).find(
      (block) => block.path === BUCKET,
    );
    expect(bucket).toBeDefined();
    (editor.selection as { start: vscode.Position; end: vscode.Position; active: vscode.Position }).start =
      new vscode.Position(bucket!.startLine + 1, 0);
    (editor.selection as { start: vscode.Position; end: vscode.Position; active: vscode.Position }).end =
      new vscode.Position(bucket!.startLine + 1, 0);
    vscode.window.activeTextEditor = editor;
    vscode.window.visibleTextEditors.push(editor);

    const auth = throwingProvider(
      new LlmError({
        kind: 'auth',
        message: 'Authentication failed. Check the API key.',
        provider: 'openai',
        status: 401,
      }),
    );
    setTestProvider(auth);
    expect(await explainSelection()).toBeUndefined();
    expect(auth.calls).toBe(1);
    expect(lastExplainFailure()?.offerSetApiKey).toBe(true);

    setTestProvider(okProvider());
    editor.selection = {
      start: new vscode.Position(0, 0),
      end: new vscode.Position(0, 0),
      active: new vscode.Position(0, 0),
    } as vscode.Selection;
    await explainFile();
    expect(lastMarginRender()?.explainedCount).toBe(3);

    const parse = throwingProvider(
      new LlmError({
        kind: 'parse',
        message: 'The provider returned a response that could not be parsed.',
        provider: 'claude-code',
      }),
    );
    setTestProvider(parse);
    expect(await regenerateBlock({ id: BUCKET })).toBe(BUCKET);
    expect(parse.calls).toBe(1);
    expect(lastExplainFailure()?.message).toMatch(/could not use the provider response/i);
    expect(lastMarginRender()?.explainedCount).toBe(3);
    expect(lastMarginRender()?.hovers[BUCKET]).toMatch(/Label for|Detail for/);
  });
});
