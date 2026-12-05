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
      message: 'No model is configured.',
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

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey !== undefined) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const payload = await postJson({
    provider,
    url: joinUrl(baseUrl, '/chat/completions'),
    headers,
    body: {
      model: settings.model,
      messages: [
        { role: 'system', content: JSON_OUTPUT_INSTRUCTION },
        { role: 'user', content: request.prompt },
      ],
      response_format: { type: 'json_object' },
    },
    apiKey,
    signal: request.signal,
    fetch: resolveFetch(deps),
    timeoutMs: resolveTimeoutMs(deps),
  });

  return { text: extractOpenAIText(payload, provider, apiKey) };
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
