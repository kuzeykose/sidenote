/**
 * Workspace-scoped explanation cache: `hash → description`.
 *
 * Backed by `ExtensionContext.workspaceState` (a Memento). That is already
 * workspace-local, not global, and not SecretStorage — API keys stay in
 * `src/config.ts`. Callers hash with `fileKey` via `hashBlock` so
 * identical source in two files does not collide (#7 / #23).
 *
 * No VS Code imports: tests inject a fake Memento. This module never
 * explains code and never talks to a backend.
 */

/**
 * Subset of `vscode.Memento` used so tests can inject a fake.
 * `get` is synchronous (VS Code keeps the map in memory); `update` persists.
 */
export type WorkspaceStateLike = {
  get<T = unknown>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
};

/**
 * One cached sidenote. #8 stores a single string. Whether that is enough
 * for both the margin label and the hover detail is an open question
 * (see #9 / #12).
 */
export type CachedDescription = string;

/**
 * Single Memento key holding the `hash → description` map. Hashes are keys
 * *inside* this object, not top-level Memento keys, so `clear` is one
 * `update` and we never iterate unrelated workspaceState entries.
 */
export const CACHE_STATE_KEY = 'sidenote.descriptions';

let boundState: WorkspaceStateLike | undefined;

export function initializeCache(workspaceState: WorkspaceStateLike): void {
  boundState = workspaceState;
}

function requireState(): WorkspaceStateLike {
  if (!boundState) {
    throw new Error('Sidenote cache is not initialized. Call initializeCache() from activate().');
  }
  return boundState;
}

function readMap(state: WorkspaceStateLike): Record<string, CachedDescription> {
  const value = state.get<unknown>(CACHE_STATE_KEY);
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const map: Record<string, CachedDescription> = {};
  for (const [hash, description] of Object.entries(value as Record<string, unknown>)) {
    if (typeof description === 'string') {
      map[hash] = description;
    }
  }
  return map;
}

/**
 * Read a cached description. Missing or unreadable keys return `undefined`,
 * not an error.
 */
export function lookup(
  hash: string,
  state: WorkspaceStateLike = requireState(),
): CachedDescription | undefined {
  return readMap(state)[hash];
}

/**
 * Persist a description for `hash`. Replaces any previous value for that
 * hash. Other hashes in this workspace are left alone.
 */
export async function write(
  hash: string,
  description: CachedDescription,
  state: WorkspaceStateLike = requireState(),
): Promise<void> {
  const next = { ...readMap(state), [hash]: description };
  await state.update(CACHE_STATE_KEY, next);
}

/**
 * Remove every cached description in this workspace. Does not touch
 * stored API keys or settings.
 */
export async function clear(state: WorkspaceStateLike = requireState()): Promise<void> {
  await state.update(CACHE_STATE_KEY, undefined);
}
