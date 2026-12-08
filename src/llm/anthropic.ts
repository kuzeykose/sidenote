import { getApiKey, getConfig } from '../config';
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

export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com';
export const ANTHROPIC_VERSION = '2023-06-01';
export const ANTHROPIC_MAX_TOKENS = 4096;

export function createAnthropicProvider(deps: LlmProviderDeps = {}): LlmProvider {
  return {
    get id() {
      return 'anthropic' as const;
    },
    send(request) {
      return sendAnthropic(request, deps);
    },
  };
}

async function sendAnthropic(request: LlmSendRequest, deps: LlmProviderDeps) {
  const settings = getConfig();
  const apiKey = await getApiKey('anthropic');

  if (apiKey === undefined) {
    throw new LlmError({
      kind: 'auth',
      message: 'No API key is stored for this provider.',
      provider: 'anthropic',
    });
  }

  if (settings.model.length === 0) {
    throw new LlmError({
      kind: 'config',
      message: 'No model is configured. Pick one in Sidenote: Open settings.',
      provider: 'anthropic',
    });
  }

  const payload = await postJson({
    provider: 'anthropic',
    url: joinUrl(ANTHROPIC_DEFAULT_BASE_URL, '/v1/messages'),
    headers: {
      'Content-Type': 'application/json',
      'anthropic-version': ANTHROPIC_VERSION,
      'x-api-key': apiKey,
    },
    body: {
      model: settings.model,
      max_tokens: ANTHROPIC_MAX_TOKENS,
      system: JSON_OUTPUT_INSTRUCTION,
      messages: [{ role: 'user', content: request.prompt }],
    },
    apiKey,
    signal: request.signal,
    fetch: resolveFetch(deps),
    timeoutMs: resolveTimeoutMs(deps),
  });

  return { text: extractAnthropicText(payload, apiKey) };
}

function extractAnthropicText(payload: unknown, apiKey: string): string {
  const secrets = [apiKey];
  if (typeof payload !== 'object' || payload === null || !('content' in payload)) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider: 'anthropic',
      secrets,
    });
  }

  const content = (payload as { content: unknown }).content;
  if (!Array.isArray(content)) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider: 'anthropic',
      secrets,
    });
  }

  const text = content
    .map((block) => {
      if (typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block) {
        return typeof block.text === 'string' ? block.text : '';
      }
      return '';
    })
    .join('');

  if (text.length === 0) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider: 'anthropic',
      secrets,
    });
  }
  return text;
}
