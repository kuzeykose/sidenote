import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProviderId, SecretStorageLike, SettingsReader } from '../../../src/config';
import type { WorkspaceStateLike } from '../../../src/cache/store';

/**
 * Editor-specific pieces the shared `src/` code expects to be injected:
 * settings, API keys and the description cache. The VS Code extension backs
 * these with `getConfiguration`, SecretStorage and `workspaceState`. Here
 * they come from LSP settings, environment variables and a JSON file.
 */

/** `SettingsReader` over a plain object (the `sidenote` section of LSP settings). */
export function settingsReader(values: () => Record<string, unknown>): SettingsReader {
  return {
    get<T = unknown>(key: string): T | undefined {
      return values()[key] as T | undefined;
    },
  };
}

/**
 * Accept either `{ "sidenote": { … } }` or the section itself, so users can
 * write `lsp.sidenote.settings` either way.
 */
export function sidenoteSection(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  if (isRecord(value.sidenote)) return value.sidenote;
  return value;
}

/** Environment variables checked for each provider's key, first match wins. */
export const API_KEY_ENV: Record<ProviderId, readonly string[]> = {
  'claude-code': [],
  openai: ['SIDENOTE_OPENAI_API_KEY', 'OPENAI_API_KEY'],
  anthropic: ['SIDENOTE_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY'],
  gemini: ['SIDENOTE_GEMINI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  grok: ['SIDENOTE_GROK_API_KEY', 'XAI_API_KEY'],
  'openai-compatible': ['SIDENOTE_OPENAI_COMPATIBLE_API_KEY'],
};

const SECRET_PREFIX = 'sidenote.apiKey.';

/**
 * Read-only `SecretStorageLike` over environment variables. Zed has no
 * secret store for extensions, so keys come from the shell or from
 * `lsp.sidenote.binary.env`. Storing a key from the server is not supported.
 */
export function envSecrets(env: NodeJS.ProcessEnv = process.env): SecretStorageLike {
  return {
    async get(key: string) {
      if (!key.startsWith(SECRET_PREFIX)) return undefined;
      const provider = key.slice(SECRET_PREFIX.length) as ProviderId;
      for (const name of API_KEY_ENV[provider] ?? []) {
        const value = env[name];
        if (value && value.trim().length > 0) return value.trim();
      }
      return undefined;
    },
    async store() {
      throw new Error('Set API keys with environment variables (see the Sidenote for Zed README).');
    },
    async delete() {
      throw new Error('Remove API keys from your environment instead.');
    },
  };
}

/** Where the cache lives: `$SIDENOTE_CACHE_DIR`, else `$XDG_CACHE_HOME/sidenote`, else `~/.cache/sidenote`. */
export function cacheFilePath(workspaceKey: string, env: NodeJS.ProcessEnv = process.env): string {
  const base =
    env.SIDENOTE_CACHE_DIR?.trim() ||
    (env.XDG_CACHE_HOME?.trim() ? join(env.XDG_CACHE_HOME.trim(), 'sidenote') : join(homedir(), '.cache', 'sidenote'));
  const id = createHash('sha256').update(workspaceKey).digest('hex').slice(0, 16);
  return join(base, `${id}.json`);
}

/** `WorkspaceStateLike` (the subset of a VS Code Memento the cache uses) backed by one JSON file. */
export function fileState(path: string): WorkspaceStateLike {
  let values: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (isRecord(parsed)) values = parsed;
  } catch {
    /* missing or unreadable file: start empty */
  }
  return {
    get<T = unknown>(key: string): T | undefined {
      return values[key] as T | undefined;
    },
    async update(key: string, value: unknown) {
      if (value === undefined) delete values[key];
      else values[key] = value;
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(values));
      renameSync(tmp, path);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
