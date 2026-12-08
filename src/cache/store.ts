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
 * One cached sidenote: margin `label` plus hover `detail`.
 *
 * This is `BlockDescription` from #9 / #30 minus `id` — the hash is the
 * map key, so the id is not stored again in the value. `write` accepts
 * extra fields (including `id`); only `label` and `detail` are persisted.
 *
 * A legacy plain string in workspaceState is read as `{ label: s, detail: '' }`.
 */
export type CachedDescription = {
  label: string;
  detail: string;
};

/**
 * Single Memento key holding the `hash → description` map. Hashes are keys
 * *inside* this object, not top-level Memento keys, so `clear` is one
 * `update` and we never iterate unrelated workspaceState entries.
 */
export const CACHE_STATE_KEY = "sidenote.descriptions";

let boundState: WorkspaceStateLike | undefined;

export function initializeCache(workspaceState: WorkspaceStateLike): void {
  boundState = workspaceState;
}

function requireState(): WorkspaceStateLike {
  if (!boundState) {
    throw new Error(
      "Sidenote cache is not initialized. Call initializeCache() from activate().",
    );
  }
  return boundState;
}

function readMap(state: WorkspaceStateLike): Record<string, CachedDescription> {
  const value = state.get<unknown>(CACHE_STATE_KEY);
  if (
    value === undefined ||
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return {};
  }

  const map: Record<string, CachedDescription> = {};
  for (const [hash, description] of Object.entries(
    value as Record<string, unknown>,
  )) {
    const parsed = parseDescription(description);
    if (parsed !== undefined) {
      map[hash] = parsed;
    }
  }
  return map;
}

/**
 * Normalize a stored value. Legacy shapes still read:
 * - a plain string → `{ label: s, detail: '' }`
 * - `{ summary, detail }` from the renderer spike → `{ label: summary, detail }`
 * Unreadable values are a miss.
 */
function parseDescription(value: unknown): CachedDescription | undefined {
  if (typeof value === "string") {
    return { label: value, detail: "" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const label =
    typeof record.label === "string"
      ? record.label
      : typeof record.summary === "string"
        ? record.summary
        : undefined;
  if (label === undefined) {
    return undefined;
  }
  return {
    label,
    detail: typeof record.detail === "string" ? record.detail : "",
  };
}

function toStored(description: CachedDescription): CachedDescription {
  return { label: description.label, detail: description.detail };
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
  const next = { ...readMap(state), [hash]: toStored(description) };
  await state.update(CACHE_STATE_KEY, next);
}

/**
 * Drop one hash so the next Explain / Re-explain treats it as a miss.
 * Other hashes in this workspace are left alone. A missing key is a no-op.
 */
export async function remove(
  hash: string,
  state: WorkspaceStateLike = requireState(),
): Promise<void> {
  const current = readMap(state);
  if (!(hash in current)) {
    return;
  }
  const next = { ...current };
  delete next[hash];
  await state.update(CACHE_STATE_KEY, next);
}

/** How many descriptions are cached in this workspace. */
export function count(state: WorkspaceStateLike = requireState()): number {
  return Object.keys(readMap(state)).length;
}

/**
 * Remove every cached description in this workspace. Does not touch
 * stored API keys or settings.
 */
export async function clear(
  state: WorkspaceStateLike = requireState(),
): Promise<void> {
  await state.update(CACHE_STATE_KEY, undefined);
}
