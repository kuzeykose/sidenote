import { getApiKey, getConfig } from '../config';
import {
  JSON_OUTPUT_INSTRUCTION,
  LlmError,
  joinUrl,
  postJson,
  resolveFetch,
  resolveTimeoutMs,
  type LlmErrorKind,
  type LlmProvider,
  type LlmProviderDeps,
  type LlmSendRequest,
} from './provider';

/** Gemini API (Google AI Studio keys). https://ai.google.dev/api/generate-content */
export const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const PROVIDER = 'gemini' as const;

export function createGeminiProvider(deps: LlmProviderDeps = {}): LlmProvider {
  return {
    get id() {
      return PROVIDER;
    },
    send(request) {
      return sendGemini(request, deps);
    },
  };
}

/** `models/gemini-x` and `gemini-x` both name the same model. */
export function geminiModelPath(model: string): string {
  const name = model.trim().replace(/^models\//, '');
  return `/models/${encodeURIComponent(name)}:generateContent`;
}

/**
 * Gemini reports a bad or missing key as HTTP 400 with `API_KEY_INVALID`, and
 * a key without access as 403. A 404 means the model name is wrong.
 */
export function classifyGeminiHttpError(status: number, body: string): LlmErrorKind | undefined {
  if (status === 403) {
    return 'auth';
  }
  if (status === 400 && /API_KEY_INVALID|API key not valid|API_KEY_/i.test(body)) {
    return 'auth';
  }
  if (status === 404) {
    return 'config';
  }
  return undefined;
}

async function sendGemini(request: LlmSendRequest, deps: LlmProviderDeps) {
  const settings = getConfig();
  const apiKey = await getApiKey(PROVIDER);

  if (apiKey === undefined) {
    throw new LlmError({
      kind: 'auth',
      message: 'No API key is stored for this provider.',
      provider: PROVIDER,
    });
  }

  if (settings.model.length === 0) {
    throw new LlmError({
      kind: 'config',
      message: 'No model is configured. Pick a Gemini model in Sidenote: Open settings.',
      provider: PROVIDER,
    });
  }

  const payload = await postJson({
    provider: PROVIDER,
    url: joinUrl(GEMINI_DEFAULT_BASE_URL, geminiModelPath(settings.model)),
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: {
      systemInstruction: { parts: [{ text: JSON_OUTPUT_INSTRUCTION }] },
      contents: [{ role: 'user', parts: [{ text: request.prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    },
    apiKey,
    signal: request.signal,
    fetch: resolveFetch(deps),
    timeoutMs: resolveTimeoutMs(deps),
    classifyHttpError: classifyGeminiHttpError,
  });

  return { text: extractGeminiText(payload, apiKey) };
}

function extractGeminiText(payload: unknown, apiKey: string): string {
  const secrets = [apiKey];
  const candidates =
    typeof payload === 'object' && payload !== null && 'candidates' in payload
      ? (payload as { candidates: unknown }).candidates
      : undefined;

  if (!Array.isArray(candidates) || candidates.length === 0) {
    const blockReason = promptBlockReason(payload);
    throw new LlmError({
      kind: 'parse',
      message:
        blockReason !== undefined
          ? `Gemini blocked the request (${blockReason}).`
          : 'The provider returned a response that could not be parsed.',
      provider: PROVIDER,
      secrets,
    });
  }

  const first = candidates[0] as { content?: { parts?: unknown } } | undefined;
  const parts = first?.content?.parts;
  const text = Array.isArray(parts)
    ? parts
        .map((part) => {
          if (typeof part !== 'object' || part === null) {
            return '';
          }
          const record = part as { text?: unknown; thought?: unknown };
          // Thinking models can return thought summaries; only the answer is JSON.
          if (record.thought === true || typeof record.text !== 'string') {
            return '';
          }
          return record.text;
        })
        .join('')
    : '';

  if (text.length === 0) {
    throw new LlmError({
      kind: 'parse',
      message: 'The provider returned a response that could not be parsed.',
      provider: PROVIDER,
      secrets,
    });
  }
  return text;
}

function promptBlockReason(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null || !('promptFeedback' in payload)) {
    return undefined;
  }
  const feedback = (payload as { promptFeedback: unknown }).promptFeedback;
  if (typeof feedback !== 'object' || feedback === null || !('blockReason' in feedback)) {
    return undefined;
  }
  const reason = (feedback as { blockReason: unknown }).blockReason;
  return typeof reason === 'string' && /^[A-Z_]+$/.test(reason) ? reason : undefined;
}
