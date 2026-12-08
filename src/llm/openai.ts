import { getApiKey, getConfig, type ProviderId } from '../config';
import {
  JSON_OUTPUT_INSTRUCTION,
  LlmError,
  joinUrl,
  postJson,
  resolveFetch,
  resolveTimeoutMs,
  type LlmProvider,
  type LlmProviderDeps,
  type LlmSendRequest,
  type LlmSendResult,
} from './provider';

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export function createOpenAIProvider(deps: LlmProviderDeps = {}): LlmProvider {
  return {
    get id(): ProviderId {
      const { provider } = getConfig();
      return provider === 'openai-compatible' ? 'openai-compatible' : 'openai';
    },
    send(request) {
      return sendOpenAI(request, deps);
    },
  };
}

async function sendOpenAI(request: LlmSendRequest, deps: LlmProviderDeps) {
  const settings = getConfig();
  const provider: ProviderId = settings.provider === 'openai-compatible' ? 'openai-compatible' : 'openai';
  const apiKey = await getApiKey(provider);

  if (provider !== 'openai-compatible' && apiKey === undefined) {
    throw new LlmError({
      kind: 'auth',
      message: 'No API key is stored for this provider.',
      provider,
    });
  }

  if (settings.model.length === 0) {
    throw new LlmError({
      kind: 'config',
      message: 'No model is configured. Pick one in Sidenote: Open settings.',
      provider,
    });
  }

  const baseUrl = provider === 'openai-compatible' ? settings.baseUrl : OPENAI_DEFAULT_BASE_URL;
  if (provider === 'openai-compatible' && baseUrl.length === 0) {
    throw new LlmError({
      kind: 'config',
      message: 'No base URL is configured for the OpenAI-compatible provider.',
      provider,
    });
  }

  return sendChatCompletions({
    provider,
    baseUrl,
    apiKey,
    model: settings.model,
    prompt: request.prompt,
    signal: request.signal,
    jsonMode: true,
    deps,
  });
}

/**
 * One OpenAI-style `/chat/completions` call. Shared by OpenAI, OpenAI-compatible
 * endpoints, and Grok (xAI serves the same API shape).
 */
export async function sendChatCompletions(input: {
  provider: ProviderId;
  baseUrl: string;
  apiKey: string | undefined;
  model: string;
  prompt: string;
  signal?: AbortSignal;
  /** Ask for `response_format: json_object`. Off where a provider does not document it. */
  jsonMode: boolean;
  deps: LlmProviderDeps;
}): Promise<LlmSendResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (input.apiKey !== undefined) {
    headers.Authorization = `Bearer ${input.apiKey}`;
  }

  const body: Record<string, unknown> = {
    model: input.model,
    messages: [
      { role: 'system', content: JSON_OUTPUT_INSTRUCTION },
      { role: 'user', content: input.prompt },
    ],
  };
  if (input.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const payload = await postJson({
    provider: input.provider,
    url: joinUrl(input.baseUrl, '/chat/completions'),
    headers,
    body,
    apiKey: input.apiKey,
    signal: input.signal,
    fetch: resolveFetch(input.deps),
    timeoutMs: resolveTimeoutMs(input.deps),
  });

  return { text: extractOpenAIText(payload, input.provider, input.apiKey) };
}

function extractOpenAIText(payload: unknown, provider: ProviderId, apiKey: string | undefined): string {
  const secrets = [apiKey];
  if (typeof payload !== 'object' || payload === null || !('choices' in payload)) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider,
      secrets,
    });
  }

  const choices = (payload as { choices: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider,
      secrets,
    });
  }

  const message = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = message?.message?.content;
  const text = contentToText(content);
  if (text === undefined) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider,
      secrets,
    });
  }
  return text;
}

function contentToText(content: unknown): string | undefined {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts = content
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string') {
        return part.text;
      }
      return '';
    })
    .join('');
  return parts.length > 0 ? parts : undefined;
}
