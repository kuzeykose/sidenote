import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  getApiKey,
  initializeConfig,
  writeApiKey,
  type SecretStorageLike,
  type SettingsReader,
} from '../src/config';
import {
  ANTHROPIC_DEFAULT_BASE_URL,
  ANTHROPIC_MAX_TOKENS,
  ANTHROPIC_VERSION,
  createAnthropicProvider,
} from '../src/llm/anthropic';
import {
  augmentClaudeCodeEnv,
  buildClaudeCodeArgs,
  claudeCodeCandidatePaths,
  createClaudeCodeProvider,
  nvmCurrentBinDir,
  resolveClaudeCodeCwd,
} from '../src/llm/claudeCode';
import {
  classifyGeminiHttpError,
  createGeminiProvider,
  GEMINI_DEFAULT_BASE_URL,
  geminiModelPath,
} from '../src/llm/gemini';
import { createGrokProvider, GROK_DEFAULT_BASE_URL } from '../src/llm/grok';
import { createOpenAIProvider, OPENAI_DEFAULT_BASE_URL } from '../src/llm/openai';
import {
  abortSignalFromCancellationToken,
  getProvider,
  isLlmError,
  JSON_OUTPUT_INSTRUCTION,
  LlmError,
  type FetchLike,
  type LlmErrorKind,
  type SpawnFn,
} from '../src/llm/provider';

const root = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_TEST_MODELS = {
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  gemini: 'gemini-3.8-flash',
  grok: 'grok-4.7',
  'openai-compatible': 'gpt-4.1',
  'claude-code': '',
} as const;
const SECRET_KEY = 'sk-test-secret-key-do-not-leak';
const ANTHROPIC_KEY = 'sk-ant-test-secret-key-leak';

class MemorySecretStorage implements SecretStorageLike {
  readonly data = new Map<string, string>();

  get(key: string): Thenable<string | undefined> {
    return Promise.resolve(this.data.get(key));
  }

  store(key: string, value: string): Thenable<void> {
    this.data.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Thenable<void> {
    this.data.delete(key);
    return Promise.resolve();
  }
}

class MemorySettings implements SettingsReader {
  constructor(private readonly values: Record<string, unknown> = {}) {}

  get<T = unknown>(key: string): T | undefined {
    return this.values[key] as T | undefined;
  }

  set(key: string, value: unknown): void {
    this.values[key] = value;
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(status: number, body: unknown): Mock<FetchLike> {
  return vi.fn<FetchLike>(async () => jsonResponse(status, body));
}

function hangingFetch(): Mock<FetchLike> {
  return vi.fn<FetchLike>((_url, init) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => {
        const reason = signal?.reason;
        if (reason instanceof Error) {
          reject(reason);
          return;
        }
        const name = reason !== undefined && typeof reason === 'object' && reason !== null && 'name' in reason
          ? String((reason as { name: unknown }).name)
          : 'AbortError';
        reject(new DOMException('This operation was aborted', name === 'TimeoutError' ? 'TimeoutError' : 'AbortError'));
      };
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
    });
  });
}

async function setup(input: {
  provider: 'openai' | 'anthropic' | 'gemini' | 'grok' | 'openai-compatible' | 'claude-code';
  model?: string;
  baseUrl?: string;
  claudeCodePath?: string;
  apiKey?: string | null;
}): Promise<void> {
  const secrets = new MemorySecretStorage();
  const settings = new MemorySettings({
    provider: input.provider,
    model: input.model ?? DEFAULT_TEST_MODELS[input.provider],
    baseUrl: input.baseUrl ?? '',
    claudeCodePath: input.claudeCodePath ?? 'claude',
  });
  initializeConfig({
    getSection: () => settings,
    secrets,
  });
  if (input.apiKey === null || (input.provider === 'claude-code' && input.apiKey === undefined)) {
    return;
  }
  await writeApiKey(
    secrets,
    input.provider === 'claude-code' ? 'openai' : input.provider,
    input.apiKey ?? (input.provider === 'anthropic' ? ANTHROPIC_KEY : SECRET_KEY),
  );
}

function claudeCodeEnvelope(result: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'result',
    subtype: extra.subtype ?? 'success',
    is_error: extra.is_error ?? false,
    result,
    session_id: 'test-session',
    ...extra,
  });
}

function enoent(command: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`spawn ${command} ENOENT`), {
    code: 'ENOENT',
    errno: -2,
    syscall: 'spawn',
    path: command,
  });
}

type FakeSpawnPlan = {
  stdout?: string;
  stderr?: string;
  code?: number | null;
  error?: NodeJS.ErrnoException;
  hang?: boolean;
};

type FakeChild = ChildProcess & { stdinData: string; killedWith: Array<NodeJS.Signals | number | undefined> };

function createFakeChild(plan: FakeSpawnPlan): FakeChild {
  const child = new EventEmitter() as FakeChild;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  child.stdin = stdin;
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdinData = '';
  child.killedWith = [];
  child.killed = false;
  stdin.on('data', (chunk: Buffer | string) => {
    child.stdinData += String(chunk);
  });
  stdin.resume();

  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killed = true;
    child.killedWith.push(signal);
    queueMicrotask(() => {
      stdout.end();
      stderr.end();
      child.emit('close', null, signal);
    });
    return true;
  }) as ChildProcess['kill'];

  queueMicrotask(() => {
    if (plan.error) {
      child.emit('error', plan.error);
      return;
    }
    if (plan.hang) {
      if (plan.stderr !== undefined) {
        stderr.write(plan.stderr);
      }
      return;
    }
    if (plan.stdout !== undefined) {
      stdout.write(plan.stdout);
    }
    if (plan.stderr !== undefined) {
      stderr.write(plan.stderr);
    }
    stdout.end();
    stderr.end();
    child.emit('close', plan.code ?? 0, null);
  });

  return child;
}

function mockSpawn(planFor: (command: string, args: readonly string[]) => FakeSpawnPlan): {
  spawn: Mock<SpawnFn>;
  calls: Array<{ command: string; args: readonly string[]; options: SpawnOptions | undefined; child: FakeChild }>;
} {
  const calls: Array<{
    command: string;
    args: readonly string[];
    options: SpawnOptions | undefined;
    child: FakeChild;
  }> = [];
  const spawn = vi.fn<SpawnFn>((command, args, options) => {
    const child = createFakeChild(planFor(command, args));
    calls.push({ command, args, options, child });
    return child;
  });
  return { spawn, calls };
}

function successfulClaudeSpawn(result = '{"blocks":[]}') {
  return mockSpawn(() => ({ stdout: claudeCodeEnvelope(result), code: 0 }));
}

function openaiBody(prompt = '{"blocks":[]}') {
  return {
    choices: [{ message: { content: prompt } }],
  };
}

function geminiBody(prompt = '{"blocks":[]}') {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text: prompt }] }, finishReason: 'STOP', index: 0 }],
  };
}

function anthropicBody(prompt = '{"blocks":[]}') {
  return {
    content: [{ type: 'text', text: prompt }],
  };
}

function expectNoSecret(value: unknown, secret: string): void {
  const serialized = JSON.stringify(value, Object.getOwnPropertyNames(value as object));
  expect(serialized).not.toContain(secret);
  if (value instanceof Error) {
    expect(value.message).not.toContain(secret);
    expect(value.stack ?? '').not.toContain(secret);
    expect(String(value)).not.toContain(secret);
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('unexpected network call: tests must inject a fake fetch');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('OpenAI request shape', () => {
  it('POSTs JSON-mode chat completions to the OpenAI URL with a bearer key', async () => {
    await setup({ provider: 'openai' });
    const fetch = mockFetch(200, openaiBody('{"ids":["a"]}'));
    const provider = createOpenAIProvider({ fetch });

    const result = await provider.send({ prompt: '{"ids":["a"]}' });

    expect(provider.id).toBe('openai');
    expect(result.text).toBe('{"ids":["a"]}');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${OPENAI_DEFAULT_BASE_URL}/chat/completions`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SECRET_KEY}`,
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'gpt-4.1',
      messages: [
        { role: 'system', content: JSON_OUTPUT_INSTRUCTION },
        { role: 'user', content: '{"ids":["a"]}' },
      ],
      response_format: { type: 'json_object' },
    });
  });

  it('ignores sidenote.baseUrl when the provider is OpenAI', async () => {
    await setup({ provider: 'openai', baseUrl: 'https://example.invalid/v1' });
    const fetch = mockFetch(200, openaiBody());
    await createOpenAIProvider({ fetch }).send({ prompt: '{}' });
    expect(fetch.mock.calls[0][0]).toBe(`${OPENAI_DEFAULT_BASE_URL}/chat/completions`);
  });
});

describe('OpenAI-compatible request shape', () => {
  it('uses the configured base URL and the same body as OpenAI', async () => {
    const baseUrl = 'http://localhost:11434/v1';
    await setup({ provider: 'openai-compatible', model: 'llama3.2', baseUrl, apiKey: 'local-key-value' });
    const fetch = mockFetch(200, openaiBody('{"ok":true}'));
    const provider = createOpenAIProvider({ fetch });

    const result = await provider.send({ prompt: 'explain' });

    expect(provider.id).toBe('openai-compatible');
    expect(result.text).toBe('{"ok":true}');
    expect(fetch.mock.calls[0][0]).toBe('http://localhost:11434/v1/chat/completions');
    expect(fetch.mock.calls[0][1]?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer local-key-value',
    });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model: 'llama3.2',
      messages: [
        { role: 'system', content: JSON_OUTPUT_INSTRUCTION },
        { role: 'user', content: 'explain' },
      ],
      response_format: { type: 'json_object' },
    });
  });

  it('omits Authorization when no key is stored (Ollama)', async () => {
    await setup({
      provider: 'openai-compatible',
      model: 'llama3.2',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: null,
    });
    const fetch = mockFetch(200, openaiBody());
    await createOpenAIProvider({ fetch }).send({ prompt: '{}' });
    expect(fetch.mock.calls[0][1]?.headers).toEqual({
      'Content-Type': 'application/json',
    });
  });
});

describe('Anthropic request shape', () => {
  it('POSTs Messages API JSON with x-api-key and a JSON system instruction', async () => {
    await setup({ provider: 'anthropic' });
    const fetch = mockFetch(200, anthropicBody('{"ids":["b"]}'));
    const provider = createAnthropicProvider({ fetch });

    const result = await provider.send({ prompt: '{"ids":["b"]}' });

    expect(provider.id).toBe('anthropic');
    expect(result.text).toBe('{"ids":["b"]}');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${ANTHROPIC_DEFAULT_BASE_URL}/v1/messages`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      'anthropic-version': ANTHROPIC_VERSION,
      'x-api-key': ANTHROPIC_KEY,
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'claude-sonnet-4-5',
      max_tokens: ANTHROPIC_MAX_TOKENS,
      system: JSON_OUTPUT_INSTRUCTION,
      messages: [{ role: 'user', content: '{"ids":["b"]}' }],
    });
  });

  it('ignores sidenote.baseUrl when the provider is Anthropic', async () => {
    await setup({ provider: 'anthropic', baseUrl: 'https://example.invalid/v1' });
    const fetch = mockFetch(200, anthropicBody());
    await createAnthropicProvider({ fetch }).send({ prompt: '{}' });
    expect(fetch.mock.calls[0][0]).toBe(`${ANTHROPIC_DEFAULT_BASE_URL}/v1/messages`);
  });
});

describe('Gemini request shape', () => {
  it('POSTs generateContent with x-goog-api-key, a JSON system instruction, and JSON mime type', async () => {
    await setup({ provider: 'gemini' });
    const fetch = mockFetch(200, geminiBody('{"ids":["g"]}'));
    const provider = createGeminiProvider({ fetch });

    const result = await provider.send({ prompt: '{"ids":["g"]}' });

    expect(provider.id).toBe('gemini');
    expect(result.text).toBe('{"ids":["g"]}');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${GEMINI_DEFAULT_BASE_URL}/models/gemini-3.8-flash:generateContent`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      'x-goog-api-key': SECRET_KEY,
    });
    expect(String(url)).not.toContain(SECRET_KEY);
    expect(JSON.parse(String(init?.body))).toEqual({
      systemInstruction: { parts: [{ text: JSON_OUTPUT_INSTRUCTION }] },
      contents: [{ role: 'user', parts: [{ text: '{"ids":["g"]}' }] }],
      generationConfig: { responseMimeType: 'application/json' },
    });
  });

  it('accepts a models/ prefix and encodes the model name into the path', () => {
    expect(geminiModelPath('models/gemini-3.8-flash')).toBe('/models/gemini-3.8-flash:generateContent');
    expect(geminiModelPath(' gemini-x/../y ')).toBe('/models/gemini-x%2F..%2Fy:generateContent');
  });

  it('joins answer parts and skips thought summaries', async () => {
    await setup({ provider: 'gemini' });
    const fetch = mockFetch(200, {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text: 'thinking about it', thought: true }, { text: '{"blocks":' }, { text: '[]}' }],
          },
          finishReason: 'STOP',
        },
      ],
    });
    const result = await createGeminiProvider({ fetch }).send({ prompt: '{}' });
    expect(result.text).toBe('{"blocks":[]}');
  });

  it('reports a blocked prompt as a parse failure naming the reason', async () => {
    await setup({ provider: 'gemini' });
    const fetch = mockFetch(200, { promptFeedback: { blockReason: 'SAFETY' } });
    const error = await createGeminiProvider({ fetch })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'parse', provider: 'gemini' });
    expect((error as LlmError).message).toContain('SAFETY');
  });

  it('maps a bad key (400 API_KEY_INVALID or 403) to auth and an unknown model (404) to config', async () => {
    expect(classifyGeminiHttpError(400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}')).toBe(
      'auth',
    );
    expect(classifyGeminiHttpError(400, '{"error":{"message":"bad request"}}')).toBeUndefined();
    expect(classifyGeminiHttpError(403, '')).toBe('auth');
    expect(classifyGeminiHttpError(404, '')).toBe('config');

    await setup({ provider: 'gemini' });
    const badKey = mockFetch(400, {
      error: { message: `API key not valid: ${SECRET_KEY}`, details: [{ reason: 'API_KEY_INVALID' }] },
    });
    const authError = await createGeminiProvider({ fetch: badKey })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(authError).toMatchObject({ kind: 'auth', provider: 'gemini', status: 400 });
    expectNoSecret(authError, SECRET_KEY);

    const missingModel = mockFetch(404, { error: { message: 'models/nope is not found' } });
    const configError = await createGeminiProvider({ fetch: missingModel })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(configError).toMatchObject({ kind: 'config', provider: 'gemini', status: 404 });
  });

  it('refuses to send without a key or a model, without calling fetch', async () => {
    await setup({ provider: 'gemini', apiKey: null });
    const fetch = mockFetch(200, geminiBody());
    const noKey = await createGeminiProvider({ fetch })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(noKey).toMatchObject({ kind: 'auth', provider: 'gemini' });

    await setup({ provider: 'gemini', model: '' });
    const noModel = await createGeminiProvider({ fetch })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(noModel).toMatchObject({ kind: 'config', provider: 'gemini' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Grok request shape', () => {
  it('POSTs chat completions to the xAI URL with a bearer key and no json_object mode', async () => {
    await setup({ provider: 'grok' });
    const fetch = mockFetch(200, openaiBody('{"ids":["x"]}'));
    const provider = createGrokProvider({ fetch });

    const result = await provider.send({ prompt: '{"ids":["x"]}' });

    expect(provider.id).toBe('grok');
    expect(result.text).toBe('{"ids":["x"]}');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${GROK_DEFAULT_BASE_URL}/chat/completions`);
    expect(GROK_DEFAULT_BASE_URL).toBe('https://api.x.ai/v1');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SECRET_KEY}`,
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'grok-4.7',
      messages: [
        { role: 'system', content: JSON_OUTPUT_INSTRUCTION },
        { role: 'user', content: '{"ids":["x"]}' },
      ],
    });
  });

  it('ignores sidenote.baseUrl and refuses to send without a key', async () => {
    await setup({ provider: 'grok', baseUrl: 'https://example.invalid/v1' });
    const fetch = mockFetch(200, openaiBody());
    await createGrokProvider({ fetch }).send({ prompt: '{}' });
    expect(fetch.mock.calls[0][0]).toBe(`${GROK_DEFAULT_BASE_URL}/chat/completions`);

    await setup({ provider: 'grok', apiKey: null });
    const noKeyFetch = mockFetch(200, openaiBody());
    const error = await createGrokProvider({ fetch: noKeyFetch })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'auth', provider: 'grok' });
    expect(noKeyFetch).not.toHaveBeenCalled();
  });
});

describe('typed HTTP errors', () => {
  it.each([
    {
      name: 'OpenAI',
      setupProvider: () => setup({ provider: 'openai' }),
      create: (fetch: Mock<FetchLike>) => createOpenAIProvider({ fetch }),
      secret: SECRET_KEY,
    },
    {
      name: 'Anthropic',
      setupProvider: () => setup({ provider: 'anthropic' }),
      create: (fetch: Mock<FetchLike>) => createAnthropicProvider({ fetch }),
      secret: ANTHROPIC_KEY,
    },
    {
      name: 'Gemini',
      setupProvider: () => setup({ provider: 'gemini' }),
      create: (fetch: Mock<FetchLike>) => createGeminiProvider({ fetch }),
      secret: SECRET_KEY,
    },
    {
      name: 'Grok',
      setupProvider: () => setup({ provider: 'grok' }),
      create: (fetch: Mock<FetchLike>) => createGrokProvider({ fetch }),
      secret: SECRET_KEY,
    },
    {
      name: 'OpenAI-compatible',
      setupProvider: () =>
        setup({
          provider: 'openai-compatible',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: SECRET_KEY,
        }),
      create: (fetch: Mock<FetchLike>) => createOpenAIProvider({ fetch }),
      secret: SECRET_KEY,
    },
  ] as const)('$name maps 401 to auth and 429 to rate_limit without retrying', async ({ setupProvider, create, secret }) => {
    await setupProvider();

    const unauthorized = mockFetch(401, { error: `Invalid API key ${secret}` });
    const authError = await create(unauthorized)
      .send({ prompt: '{}' })
      .catch((error: unknown) => error);
    expect(authError).toMatchObject({ kind: 'auth', status: 401 });
    expect(isLlmError(authError)).toBe(true);
    expect((authError as LlmError).kind).toBe('auth' satisfies LlmErrorKind);
    expect(unauthorized).toHaveBeenCalledTimes(1);
    expectNoSecret(authError, secret);

    const limited = mockFetch(429, { error: `rate limit for ${secret}` });
    const rateError = await create(limited)
      .send({ prompt: '{}' })
      .catch((error: unknown) => error);
    expect(rateError).toMatchObject({ kind: 'rate_limit', status: 429 });
    expect(limited).toHaveBeenCalledTimes(1);
    expectNoSecret(rateError, secret);
  });

  it('maps other HTTP failures and malformed envelopes to http and parse', async () => {
    await setup({ provider: 'openai' });

    const httpFetch = mockFetch(500, { error: `boom ${SECRET_KEY}` });
    const httpError = await createOpenAIProvider({ fetch: httpFetch })
      .send({ prompt: '{}' })
      .catch((error: unknown) => error);
    expect(httpError).toMatchObject({ kind: 'http', status: 500 });
    expectNoSecret(httpError, SECRET_KEY);

    const parseFetch = mockFetch(200, 'not-json');
    const parseError = await createOpenAIProvider({ fetch: parseFetch })
      .send({ prompt: '{}' })
      .catch((error: unknown) => error);
    expect(parseError).toMatchObject({ kind: 'parse' });
    expectNoSecret(parseError, SECRET_KEY);
  });
});

describe('cancellation and timeouts', () => {
  it('maps an aborted AbortSignal to cancelled and does not retry', async () => {
    await setup({ provider: 'openai' });
    const fetch = hangingFetch();
    const controller = new AbortController();
    const pending = createOpenAIProvider({ fetch, timeoutMs: 60_000 }).send({
      prompt: '{}',
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'cancelled' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('maps AbortSignal.timeout to timeout', async () => {
    await setup({ provider: 'anthropic' });
    const fetch = hangingFetch();
    const error = await createAnthropicProvider({ fetch, timeoutMs: 30 })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'timeout' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('converts a VS Code-style CancellationToken to AbortSignal', async () => {
    const listeners: Array<() => unknown> = [];
    const token = {
      isCancellationRequested: false,
      onCancellationRequested(listener: () => unknown) {
        listeners.push(listener);
        return { dispose() {} };
      },
    };
    const signal = abortSignalFromCancellationToken(token);
    expect(signal.aborted).toBe(false);
    listeners.forEach((listener) => listener());
    expect(signal.aborted).toBe(true);
  });
});

describe('Claude Code request shape', () => {
  const home = '/Users/kuzey';

  it('spawns argv (no shell), JSON output, empty tools, and the prompt on stdin', async () => {
    await setup({ provider: 'claude-code' });
    const prompt = 'explain this reasonably large prompt '.repeat(20);
    const { spawn, calls } = successfulClaudeSpawn('{"ids":["c"]}');
    const provider = createClaudeCodeProvider({ spawn, homedir: () => home });

    const result = await provider.send({ prompt });

    expect(provider.id).toBe('claude-code');
    expect(result.text).toBe('{"ids":["c"]}');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(calls[0]?.command).toBe('claude');
    expect(calls[0]?.args).toEqual([
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
      '--strict-mcp-config',
      '--no-session-persistence',
    ]);
    expect(calls[0]?.args).toEqual(buildClaudeCodeArgs(''));
    expect(calls[0]?.options).toMatchObject({ shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    expect(calls[0]?.options?.cwd).toBeTruthy();
    expect(calls[0]?.options?.shell).toBe(false);
    expect(calls[0]?.args).not.toContain(prompt);
    await vi.waitFor(() => expect(calls[0]?.child.stdinData).toBe(prompt));
  });

  it('defaults the wait to 180s from sidenote.timeoutSeconds', async () => {
    await setup({ provider: 'claude-code' });
    const logs: string[] = [];
    const { spawn } = successfulClaudeSpawn();
    await createClaudeCodeProvider({ spawn, homedir: () => home, log: (line) => logs.push(line) }).send({
      prompt: '{}',
    });
    expect(logs).toContain('timeoutMs: 180000');
  });

  it('passes --model only when sidenote.model is set', async () => {
    await setup({ provider: 'claude-code', model: 'sonnet' });
    const { spawn, calls } = successfulClaudeSpawn();
    await createClaudeCodeProvider({ spawn, homedir: () => home }).send({ prompt: '{}' });
    expect(calls[0]?.args).toEqual([
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--model',
      'sonnet',
    ]);
    expect(spawn).toHaveBeenCalledTimes(1);

    await setup({ provider: 'claude-code', model: '' });
    const second = successfulClaudeSpawn();
    await createClaudeCodeProvider({ spawn: second.spawn, homedir: () => home }).send({ prompt: '{}' });
    expect(second.calls[0]?.args).not.toContain('--model');
  });

  it('reads result text out of the JSON envelope, including a leading warning line', async () => {
    await setup({ provider: 'claude-code' });
    const { spawn } = mockSpawn(() => ({
      stdout: `warn: starting\n${claudeCodeEnvelope('one-line description')}\n`,
      code: 0,
    }));
    const result = await createClaudeCodeProvider({ spawn, homedir: () => home }).send({ prompt: 'summarize' });
    expect(result.text).toBe('one-line description');
  });
});

describe('Claude Code errors', () => {
  const home = '/Users/kuzey';
  const secretPrompt = 'UNIQUE_PROMPT_SECRET_DO_NOT_LEAK_IN_ERRORS';

  it('maps ENOENT to config with an install / claudeCodePath message', async () => {
    await setup({ provider: 'claude-code', claudeCodePath: 'claude' });
    const { spawn, calls } = mockSpawn((command) => ({ error: enoent(command) }));
    const error = await createClaudeCodeProvider({ spawn, homedir: () => home })
      .send({ prompt: secretPrompt })
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ kind: 'config', provider: 'claude-code' });
    expect(isLlmError(error)).toBe(true);
    expect((error as LlmError).message).toMatch(/not found/i);
    expect((error as LlmError).message).toMatch(/sidenote\.claudeCodePath/);
    expect((error as LlmError).message).toMatch(/~\/\.claude\/local\/claude/);
    expectNoSecret(error, secretPrompt);
    expect(calls.map((call) => call.command)).toEqual(
      claudeCodeCandidatePaths({ configuredPath: 'claude', homedir: home }),
    );
  });

  it('falls back to common install locations after PATH misses', async () => {
    await setup({ provider: 'claude-code' });
    const fallback = join(home, '.claude', 'local', 'claude');
    const { spawn, calls } = mockSpawn((command) => {
      if (command === fallback) {
        return { stdout: claudeCodeEnvelope('from-fallback'), code: 0 };
      }
      return { error: enoent(command) };
    });

    const result = await createClaudeCodeProvider({ spawn, homedir: () => home }).send({ prompt: 'hi' });
    expect(result.text).toBe('from-fallback');
    expect(calls[0]?.command).toBe('claude');
    expect(calls.at(-1)?.command).toBe(fallback);
    expect(calls.length).toBeGreaterThan(1);
  });

  it('maps not-logged-in output to auth', async () => {
    await setup({ provider: 'claude-code' });
    const { spawn } = mockSpawn(() => ({
      stdout: claudeCodeEnvelope('Please run /login', { is_error: true, subtype: 'error' }),
      code: 1,
    }));
    const error = await createClaudeCodeProvider({ spawn, homedir: () => home })
      .send({ prompt: secretPrompt })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'auth', provider: 'claude-code' });
    expect((error as LlmError).message).toMatch(/not logged in/i);
    expect((error as LlmError).message).toMatch(/`claude`/);
    expectNoSecret(error, secretPrompt);
  });

  it('maps usage and rate limits to rate_limit', async () => {
    await setup({ provider: 'claude-code' });
    const { spawn } = mockSpawn(() => ({
      stderr: 'Error: you have hit your usage limit',
      code: 1,
    }));
    const error = await createClaudeCodeProvider({ spawn, homedir: () => home })
      .send({ prompt: secretPrompt })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'rate_limit', provider: 'claude-code', status: 429 });
    expectNoSecret(error, secretPrompt);
  });

  it('maps unknown flags to config and other non-zero exits to http', async () => {
    await setup({ provider: 'claude-code' });
    const unknown = mockSpawn(() => ({ stderr: 'error: unknown option "--nope"', code: 2 }));
    const configError = await createClaudeCodeProvider({ spawn: unknown.spawn, homedir: () => home })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(configError).toMatchObject({ kind: 'config' });

    const failed = mockSpawn(() => ({ stderr: 'internal compiler explosion', code: 1 }));
    const httpError = await createClaudeCodeProvider({ spawn: failed.spawn, homedir: () => home })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(httpError).toMatchObject({ kind: 'http', status: 1 });
  });

  it('maps bad JSON to parse without dumping the prompt', async () => {
    await setup({ provider: 'claude-code' });
    const { spawn } = mockSpawn(() => ({ stdout: `not-json ${secretPrompt}`, code: 0 }));
    const error = await createClaudeCodeProvider({ spawn, homedir: () => home })
      .send({ prompt: secretPrompt })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'parse' });
    expectNoSecret(error, secretPrompt);
  });

  it('maps AbortSignal abort to cancelled and kills the child', async () => {
    await setup({ provider: 'claude-code' });
    const { spawn, calls } = mockSpawn(() => ({ hang: true }));
    const controller = new AbortController();
    const pending = createClaudeCodeProvider({ spawn, timeoutMs: 60_000, homedir: () => home }).send({
      prompt: '{}',
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    controller.abort();
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'cancelled' });
    expect(calls[0]?.child.killedWith).toContain('SIGTERM');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('maps AbortSignal.timeout to timeout and kills the child', async () => {
    await setup({ provider: 'claude-code' });
    const { spawn, calls } = mockSpawn(() => ({ hang: true }));
    const error = await createClaudeCodeProvider({ spawn, timeoutMs: 30, homedir: () => home })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'timeout' });
    expect(calls[0]?.child.killedWith).toContain('SIGTERM');
  });

  it('includes captured stderr on timeout and logs command, cwd, elapsed, and stderr', async () => {
    await setup({ provider: 'claude-code' });
    const logs: string[] = [];
    const { spawn, calls } = mockSpawn(() => ({ hang: true, stderr: 'still starting MCP' }));
    const error = await createClaudeCodeProvider({
      spawn,
      timeoutMs: 30,
      homedir: () => home,
      cwd: '/tmp/sidenote-ws',
      env: { PATH: '/usr/bin' },
      log: (line) => logs.push(line),
    })
      .send({ prompt: '{}' })
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ kind: 'timeout', provider: 'claude-code' });
    expect((error as LlmError).message).toMatch(/still starting MCP/);
    expect(calls[0]?.options?.cwd).toBe('/tmp/sidenote-ws');
    expect(String(calls[0]?.options?.env?.PATH)).toContain('/opt/homebrew/bin');
    expect(String(calls[0]?.options?.env?.PATH)).toContain('/usr/bin');
    expect(String(calls[0]?.options?.env?.PATH)).toContain(join(home, '.claude', 'local'));
    expect(logs.some((line) => line.includes('claude-code spawn:') && line.includes('--strict-mcp-config'))).toBe(
      true,
    );
    expect(logs.some((line) => line.includes('cwd: /tmp/sidenote-ws'))).toBe(true);
    expect(logs.some((line) => /elapsedMs: \d+/.test(line))).toBe(true);
    expect(logs.some((line) => line.includes('still starting MCP'))).toBe(true);
    expect(logs.join('\n')).toContain('--- prompt');
    expect((error as LlmError).message).not.toContain('{}');
  });

  it('logs the prompt, stdout envelope, and extracted result text', async () => {
    await setup({ provider: 'claude-code' });
    const logs: string[] = [];
    const prompt = 'explain these blocks please';
    const { spawn } = successfulClaudeSpawn('{"blocks":[]}');
    await createClaudeCodeProvider({
      spawn,
      homedir: () => home,
      log: (line) => logs.push(line),
    }).send({ prompt });

    const joined = logs.join('\n');
    expect(joined).toContain('--- prompt');
    expect(joined).toContain(prompt);
    expect(joined).toContain('--- stdout ---');
    expect(joined).toContain('--- result text ---');
    expect(joined).toContain('{"blocks":[]}');
  });

  it('prepends the resolved binary directory and nvm bin to PATH', async () => {
    await setup({ provider: 'claude-code', claudeCodePath: '/opt/homebrew/bin/claude' });
    const nvmBin = join(home, '.nvm', 'versions', 'node', 'v22.14.0', 'bin');
    const { spawn, calls } = successfulClaudeSpawn();
    await createClaudeCodeProvider({
      spawn,
      homedir: () => home,
      cwd: '/tmp/ws',
      env: { PATH: '/usr/bin' },
      existsSync: (path) =>
        path === join(home, '.nvm', 'alias', 'default') || path === nvmBin,
      readFileSync: (path) => (path === join(home, '.nvm', 'alias', 'default') ? 'v22.14.0\n' : undefined),
    }).send({ prompt: 'hi' });

    const path = String(calls[0]?.options?.env?.PATH);
    expect(path.startsWith('/opt/homebrew/bin')).toBe(true);
    expect(path).toContain(nvmBin);
    expect(path).toContain('/opt/homebrew/bin');
  });
});

describe('Claude Code cwd and PATH helpers', () => {
  it('prefers the workspace folder, then the file directory, then tmpdir', () => {
    expect(
      resolveClaudeCodeCwd({
        workspaceFolder: '/Users/kuzey/src',
        fileDirectory: '/Users/kuzey/src/pkg',
        tmpdir: '/tmp',
      }),
    ).toBe('/Users/kuzey/src');
    expect(
      resolveClaudeCodeCwd({
        workspaceFolder: undefined,
        fileDirectory: '/Users/kuzey/src/pkg',
        tmpdir: '/tmp',
      }),
    ).toBe('/Users/kuzey/src/pkg');
    expect(
      resolveClaudeCodeCwd({
        workspaceFolder: '',
        fileDirectory: undefined,
        tmpdir: '/tmp',
      }),
    ).toBe('/tmp');
  });

  it('augments PATH with common macOS dirs without dropping the parent PATH', () => {
    const home = '/Users/kuzey';
    const env = augmentClaudeCodeEnv({
      env: { PATH: '/usr/bin:/bin' },
      home,
      command: 'claude',
      existsSync: () => false,
      readFileSync: () => undefined,
    });
    expect(env.PATH).toContain('/opt/homebrew/bin');
    expect(env.PATH).toContain('/usr/local/bin');
    expect(env.PATH).toContain(join(home, '.claude', 'local'));
    expect(env.PATH).toContain(join(home, '.npm-global', 'bin'));
    expect(env.PATH).toContain('/usr/bin');
    expect(nvmCurrentBinDir(home, () => false, () => undefined)).toBeUndefined();
  });
});

describe('getProvider and config wiring', () => {
  it('reads keys through config.ts SecretStorage, not env files', async () => {
    await setup({ provider: 'openai', apiKey: SECRET_KEY });
    expect(await getApiKey('openai')).toBe(SECRET_KEY);
    expect(process.env.OPENAI_API_KEY).toBeUndefined();
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();

    const fetch = mockFetch(200, openaiBody());
    await getProvider({ fetch }).send({ prompt: '{}' });
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: `Bearer ${SECRET_KEY}`,
    });
  });

  it('dispatches Anthropic vs OpenAI from sidenote.provider', async () => {
    await setup({ provider: 'anthropic' });
    const fetch = mockFetch(200, anthropicBody());
    const provider = getProvider({ fetch });
    expect(provider.id).toBe('anthropic');
    await provider.send({ prompt: '{}' });
    expect(String(fetch.mock.calls[0][0])).toContain('/v1/messages');
  });

  it.each([
    { provider: 'gemini' as const, body: geminiBody(), urlPart: ':generateContent' },
    { provider: 'grok' as const, body: openaiBody(), urlPart: 'api.x.ai/v1/chat/completions' },
  ])('dispatches $provider from sidenote.provider', async ({ provider: id, body, urlPart }) => {
    await setup({ provider: id });
    const fetch = mockFetch(200, body);
    const provider = getProvider({ fetch });
    expect(provider.id).toBe(id);
    await provider.send({ prompt: '{}' });
    expect(String(fetch.mock.calls[0][0])).toContain(urlPart);
  });

  it('dispatches Claude Code from sidenote.provider without fetch or a key', async () => {
    await setup({ provider: 'claude-code' });
    const fetch = mockFetch(200, openaiBody());
    const { spawn } = successfulClaudeSpawn('{"ok":true}');
    const provider = getProvider({ fetch, spawn, homedir: () => '/tmp/home' });
    expect(provider.id).toBe('claude-code');
    const result = await provider.send({ prompt: 'no-key' });
    expect(result.text).toBe('{"ok":true}');
    expect(fetch).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});

describe('secrets stay out of errors and logs', () => {
  it('never writes the API key into thrown errors, even when the body repeats it', async () => {
    await setup({ provider: 'openai' });
    const logs: unknown[][] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args);
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      logs.push(args);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args) => {
      logs.push(args);
    });

    const fetch = mockFetch(401, { message: `Unauthorized: ${SECRET_KEY}` });
    const error = await createOpenAIProvider({ fetch })
      .send({ prompt: SECRET_KEY })
      .catch((caught: unknown) => caught);

    expect(isLlmError(error)).toBe(true);
    expectNoSecret(error, SECRET_KEY);
    expectNoSecret((error as LlmError).toJSON(), SECRET_KEY);
    expect(JSON.stringify(logs)).not.toContain(SECRET_KEY);
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('source review', () => {
  it('does not import vendor SDKs, env keys, or console logging', () => {
    const files = ['src/llm/provider.ts', 'src/llm/openai.ts', 'src/llm/anthropic.ts', 'src/llm/claudeCode.ts'];
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text, file).not.toMatch(/from ['"]openai['"]/);
      expect(text, file).not.toMatch(/from ['"]@anthropic-ai\/sdk['"]/);
      if (file === 'src/llm/claudeCode.ts') {
        expect(text, file).toMatch(/process\.env/);
        expect(text, file).not.toMatch(/OPENAI_API_KEY|ANTHROPIC_API_KEY/);
      } else {
        expect(text, file).not.toMatch(/process\.env/);
      }
      expect(text, file).not.toMatch(/console\.(log|info|debug|warn|error)/);
    }
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).not.toHaveProperty('openai');
    expect(pkg.devDependencies).not.toHaveProperty('@anthropic-ai/sdk');
  });
});
