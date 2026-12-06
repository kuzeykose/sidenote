import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { hashBlock, type HashableBlock } from '../src/blocks/hash';
import {
  CACHE_STATE_KEY,
  clear,
  initializeCache,
  lookup,
  remove,
  write,
  type CachedDescription,
  type WorkspaceStateLike,
} from '../src/cache/store';
import { clearCache } from '../src/commands';
import { readApiKey, writeApiKey, type SecretStorageLike } from '../src/config';

const root = fileURLToPath(new URL('..', import.meta.url));

class MemoryMemento implements WorkspaceStateLike {
  readonly data = new Map<string, unknown>();
  readonly ops: Array<{ op: 'get' | 'update'; key: string; value?: unknown }> = [];

  constructor(initial?: Record<string, unknown>) {
    if (initial) {
      for (const [key, value] of Object.entries(initial)) {
        this.data.set(key, structuredClone(value));
      }
    }
  }

  get<T = unknown>(key: string): T | undefined {
    this.ops.push({ op: 'get', key });
    if (!this.data.has(key)) {
      return undefined;
    }
    return structuredClone(this.data.get(key)) as T;
  }

  update(key: string, value: unknown): Thenable<void> {
    this.ops.push({ op: 'update', key, value });
    if (value === undefined) {
      this.data.delete(key);
    } else {
      this.data.set(key, JSON.parse(JSON.stringify(value)) as unknown);
    }
    return Promise.resolve();
  }

  /** Simulate an extension host reload that rehydrates workspaceState from JSON. */
  reload(): MemoryMemento {
    return new MemoryMemento(Object.fromEntries(this.data));
  }
}

class MemorySecretStorage implements SecretStorageLike {
  readonly data = new Map<string, string>();
  readonly ops: Array<{ op: 'get' | 'store' | 'delete'; key: string }> = [];

  get(key: string): Thenable<string | undefined> {
    this.ops.push({ op: 'get', key });
    return Promise.resolve(this.data.get(key));
  }

  store(key: string, value: string): Thenable<void> {
    this.ops.push({ op: 'store', key });
    this.data.set(key, value);
    return Promise.resolve();
  }

  delete(key: string): Thenable<void> {
    this.ops.push({ op: 'delete', key });
    this.data.delete(key);
    return Promise.resolve();
  }
}

function sampleBlock(overrides: Partial<HashableBlock> = {}): HashableBlock {
  return {
    languageId: 'terraform',
    path: 'resource.aws_s3_bucket.deploys',
    source: 'resource "aws_s3_bucket" "deploys" {\n  bucket = "acme-deploys"\n}',
    fileKey: 'file:///workspace/main.tf',
    ...overrides,
  };
}

function desc(label: string, detail = ''): CachedDescription {
  return { label, detail };
}

describe('explanation cache (workspaceState)', () => {
  it('reads back a written hash after a simulated workspaceState reload', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());
    const stored = desc(
      'Creates the S3 bucket that stores deploy artifacts.',
      'Private artifact bucket for this account.\nTagged Name=deploys.',
    );

    await write(hash, stored, state);
    expect(lookup(hash, state)).toEqual(stored);

    const reloaded = state.reload();
    expect(reloaded).not.toBe(state);
    expect(lookup(hash, reloaded)).toEqual(stored);
  });

  it('returns no description on a miss, without throwing', () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());

    expect(lookup(hash, state)).toBeUndefined();
    expect(lookup('0'.repeat(64), state)).toBeUndefined();
  });

  it('does not throw when workspaceState holds garbage instead of a map', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());

    await state.update(CACHE_STATE_KEY, 42);
    expect(lookup(hash, state)).toBeUndefined();

    await state.update(CACHE_STATE_KEY, ['not-a-map']);
    expect(lookup(hash, state)).toBeUndefined();

    await state.update(CACHE_STATE_KEY, { [hash]: { nested: true } });
    expect(lookup(hash, state)).toBeUndefined();
  });

  it('treats a legacy plain string as { label, detail: "" }', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());

    await state.update(CACHE_STATE_KEY, { [hash]: 'S3 bucket for deploy artifacts.' });
    expect(lookup(hash, state)).toEqual(desc('S3 bucket for deploy artifacts.'));
    expect(lookup(hash, state.reload())).toEqual(desc('S3 bucket for deploy artifacts.'));
  });

  it('treats a legacy { summary, detail } entry as { label, detail }', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());

    await state.update(CACHE_STATE_KEY, {
      [hash]: { summary: 'S3 bucket for deploy artifacts.', detail: 'Private artifact bucket.' },
    });
    expect(lookup(hash, state)).toEqual(
      desc('S3 bucket for deploy artifacts.', 'Private artifact bucket.'),
    );
  });

  it('defaults a missing detail field to an empty string', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());

    await state.update(CACHE_STATE_KEY, { [hash]: { label: 'Bucket for deploys.' } });
    expect(lookup(hash, state)).toEqual(desc('Bucket for deploys.'));
  });

  it('persists only label and detail when write is given BlockDescription-shaped input', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());
    const fromBatch = {
      id: hash,
      label: 'Creates the S3 bucket that stores deploy artifacts.',
      detail: 'Private artifact bucket for this account.',
    };

    await write(hash, fromBatch, state);

    expect(lookup(hash, state)).toEqual({
      label: fromBatch.label,
      detail: fromBatch.detail,
    });
    expect(lookup(hash, state)).not.toHaveProperty('id');
    expect(JSON.stringify(state.data.get(CACHE_STATE_KEY))).not.toContain('"id"');
  });

  it('replaces a previous description for the same hash and leaves others alone', async () => {
    const state = new MemoryMemento();
    const bucket = hashBlock(sampleBlock());
    const variable = hashBlock(
      sampleBlock({
        path: 'variable.environments',
        source: 'variable "environments" {\n  type = list(string)\n}',
      }),
    );

    await write(bucket, desc('first'), state);
    await write(variable, desc('env list', 'Shared env list.'), state);
    await write(bucket, desc('updated', 'Replaced label.'), state);

    expect(lookup(bucket, state)).toEqual(desc('updated', 'Replaced label.'));
    expect(lookup(variable, state)).toEqual(desc('env list', 'Shared env list.'));
  });

  it('scopes entries by fileKey so identical source in two files does not share a slot', async () => {
    const state = new MemoryMemento();
    const body = sampleBlock({ fileKey: undefined });
    const main = hashBlock({ ...body, fileKey: 'file:///workspace/main.tf' });
    const prod = hashBlock({ ...body, fileKey: 'file:///workspace/prod.tf' });

    expect(main).not.toBe(prod);

    await write(main, desc('bucket in main.tf'), state);
    expect(lookup(main, state)).toEqual(desc('bucket in main.tf'));
    expect(lookup(prod, state)).toBeUndefined();

    await write(prod, desc('bucket in prod.tf', 'Prod replica.'), state);
    expect(lookup(main, state)).toEqual(desc('bucket in main.tf'));
    expect(lookup(prod, state)).toEqual(desc('bucket in prod.tf', 'Prod replica.'));
  });

  it('persists under one workspaceState key and never writes globalState or secrets', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());

    await write(hash, desc('S3 bucket for deploys.', 'Private artifact bucket.'), state);

    expect([...state.data.keys()]).toEqual([CACHE_STATE_KEY]);
    expect(state.ops.filter((op) => op.op === 'update').every((op) => op.key === CACHE_STATE_KEY)).toBe(
      true,
    );
    expect(JSON.stringify(Object.fromEntries(state.data))).not.toMatch(/sk-|apiKey|secret/i);
  });
});

describe('remove cache entry', () => {
  it('drops one hash and leaves the others', async () => {
    const state = new MemoryMemento();
    const bucket = hashBlock(sampleBlock());
    const variable = hashBlock(
      sampleBlock({
        path: 'variable.environments',
        source: 'variable "environments" {\n  type = list(string)\n}',
      }),
    );

    await write(bucket, desc('bucket'), state);
    await write(variable, desc('envs'), state);
    await remove(bucket, state);

    expect(lookup(bucket, state)).toBeUndefined();
    expect(lookup(variable, state)).toEqual(desc('envs'));
    await remove(bucket, state);
    expect(lookup(variable, state)).toEqual(desc('envs'));
  });
});

describe('clear cache', () => {
  it('removes descriptions and does not call SecretStorage.delete', async () => {
    const state = new MemoryMemento();
    const secrets = new MemorySecretStorage();
    const hash = hashBlock(sampleBlock());

    await writeApiKey(secrets, 'openai', 'sk-keep-this-key');
    await write(hash, desc('S3 bucket for deploys.'), state);

    const deleteSpy = vi.spyOn(secrets, 'delete');
    await clear(state);

    expect(lookup(hash, state)).toBeUndefined();
    expect(state.data.has(CACHE_STATE_KEY)).toBe(false);
    expect(await readApiKey(secrets, 'openai')).toBe('sk-keep-this-key');
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(secrets.ops.some((op) => op.op === 'delete')).toBe(false);
  });

  it('Clear cache command uses the bound workspaceState and leaves API keys alone', async () => {
    const state = new MemoryMemento();
    const secrets = new MemorySecretStorage();
    const hash = hashBlock(sampleBlock());

    initializeCache(state);
    await writeApiKey(secrets, 'anthropic', 'sk-ant-keep');
    await write(hash, desc('cached label'));

    const deleteSpy = vi.spyOn(secrets, 'delete');
    await clearCache();

    expect(lookup(hash, state)).toBeUndefined();
    expect(lookup(hash)).toBeUndefined();
    expect(await readApiKey(secrets, 'anthropic')).toBe('sk-ant-keep');
    expect(deleteSpy).not.toHaveBeenCalled();
  });
});

describe('initializeCache', () => {
  it('lets lookup/write/clear use the bound workspaceState', async () => {
    const state = new MemoryMemento();
    const hash = hashBlock(sampleBlock());
    initializeCache(state);

    expect(lookup(hash)).toBeUndefined();
    await write(hash, desc('bound write', 'Hover detail.'));
    expect(lookup(hash)).toEqual(desc('bound write', 'Hover detail.'));
    await clear();
    expect(lookup(hash)).toBeUndefined();
  });
});

describe('source review: vscode-light, no secrets, no global state', () => {
  it('does not import vscode or call SecretStorage / globalState', () => {
    const store = readFileSync(join(root, 'src/cache/store.ts'), 'utf8');
    expect(store).not.toMatch(/from ['"]vscode['"]/);
    expect(store).not.toMatch(/require\(['"]vscode['"]\)/);
    expect(store).not.toMatch(/secrets\.(get|store|delete)/);
    expect(store).not.toMatch(/globalState/);
    expect(store).not.toMatch(/console\.(log|info|debug|warn|error)/);
  });

  it('Clear cache command delegates to the store and never mentions secrets', () => {
    const commands = readFileSync(join(root, 'src/commands.ts'), 'utf8');
    expect(commands).toMatch(/from ['"]\.\/cache\/store['"]/);
    expect(commands).toMatch(/await clear\(\)/);
    expect(commands).not.toMatch(/SecretStorage\.delete|secrets\.delete|deleteApiKey/);
    expect(commands).not.toMatch(/workspaceState/);
    expect(commands).not.toMatch(/globalState/);
  });

  it('activate binds workspaceState without writing it from extension.ts', () => {
    const extension = readFileSync(join(root, 'src/extension.ts'), 'utf8');
    expect(extension).toMatch(/initializeCache\(context\.workspaceState\)/);
    expect(extension).not.toMatch(/workspaceState\.update/);
    expect(extension).not.toMatch(/globalState\.update/);
  });
});
