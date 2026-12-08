import { getApiKey, getConfig } from '../config';
import { sendChatCompletions } from './openai';
import { LlmError, type LlmProvider, type LlmProviderDeps, type LlmSendRequest } from './provider';

/** xAI's API is OpenAI-compatible (https://docs.x.ai, quickstart: Bearer key on api.x.ai/v1). */
export const GROK_DEFAULT_BASE_URL = 'https://api.x.ai/v1';

export function createGrokProvider(deps: LlmProviderDeps = {}): LlmProvider {
  return {
    get id() {
      return 'grok' as const;
    },
    send(request) {
      return sendGrok(request, deps);
    },
  };
}

async function sendGrok(request: LlmSendRequest, deps: LlmProviderDeps) {
  const settings = getConfig();
  const apiKey = await getApiKey('grok');

  if (apiKey === undefined) {
    throw new LlmError({
      kind: 'auth',
      message: 'No API key is stored for this provider.',
      provider: 'grok',
    });
  }

  if (settings.model.length === 0) {
    throw new LlmError({
      kind: 'config',
      message: 'No model is configured. Pick a Grok model in Sidenote: Open settings.',
      provider: 'grok',
    });
  }

  // `response_format: json_object` is left off: xAI documents structured
  // outputs but not the bare json_object mode. The prompt already asks for JSON
  // and the parser accepts a ```json fence.
  return sendChatCompletions({
    provider: 'grok',
    baseUrl: GROK_DEFAULT_BASE_URL,
    apiKey,
    model: settings.model,
    prompt: request.prompt,
    signal: request.signal,
    jsonMode: false,
    deps,
  });
}
