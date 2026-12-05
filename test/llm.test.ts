import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { createOpenAIProvider, OPENAI_DEFAULT_BASE_URL } from '../src/llm/openai';
import {
  abortSignalFromCancellationToken,
  getProvider,
  isLlmError,
  JSON_OUTPUT_INSTRUCTION,
  LlmError,
  type FetchLike,
  type LlmErrorKind,
} from '../src/llm/provider';

const root = fileURLToPath(new URL('..', import.meta.url));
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
  provider: 'openai' | 'anthropic' | 'openai-compatible';
  model?: string;
  baseUrl?: string;
  apiKey?: string | null;
}): Promise<void> {
  const secrets = new MemorySecretStorage();
  const settings = new MemorySettings({
    provider: input.provider,
    model: input.model ?? (input.provider === 'anthropic' ? 'claude-sonnet-4-5' : 'gpt-4.1'),
    baseUrl: input.baseUrl ?? '',
  });
  initializeConfig({
    getSection: () => settings,
    secrets,
  });
  if (input.apiKey === null) {
    return;
  }
  await writeApiKey(secrets, input.provider, input.apiKey ?? (input.provider === 'anthropic' ? ANTHROPIC_KEY : SECRET_KEY));
}

function openaiBody(prompt = '{"blocks":[]}') {
  return {
    choices: [{ message: { content: prompt } }],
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
    const files = ['src/llm/provider.ts', 'src/llm/openai.ts', 'src/llm/anthropic.ts'];
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text, file).not.toMatch(/from ['"]openai['"]/);
      expect(text, file).not.toMatch(/from ['"]@anthropic-ai\/sdk['"]/);
      expect(text, file).not.toMatch(/process\.env/);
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
