import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Block, findBlocks, flattenBlocks } from '../src/blocks/findBlocks';
import { hashBlock } from '../src/blocks/hash';
import { describeUncachedBlocks, type DescriptionCache } from '../src/llm/batch';
import {
  BLOCK_JSON_INSTRUCTION,
  buildPrompt,
  parseBlockResponse,
  type BlockDescription,
  type PromptBlock,
} from '../src/llm/prompt';
import {
  isLlmError,
  LlmError,
  type LlmProvider,
  type LlmSendRequest,
} from '../src/llm/provider';

const root = fileURLToPath(new URL('..', import.meta.url));
const FILE_KEY = 'file:///main.tf';

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

async function loadBlocks(file: 'main.tf' | 'sg.tf'): Promise<Block[]> {
  const text = loadFixture('terraform', file);
  return findBlocks({ getText: () => text, languageId: 'terraform' }, { symbols: [] });
}

function blockHash(block: Block, fileKey = FILE_KEY): string {
  return hashBlock({ ...block, fileKey });
}

class MemoryCache implements DescriptionCache {
  readonly data = new Map<string, unknown>();
  writes: Array<{ hash: string; description: BlockDescription }> = [];

  lookup(hash: string): unknown {
    return this.data.get(hash);
  }

  write(hash: string, description: BlockDescription): void {
    this.writes.push({ hash, description });
    this.data.set(hash, description);
  }
}

type FakeProvider = LlmProvider & {
  prompts: string[];
  requests: LlmSendRequest[];
};

function fakeProvider(
  handler: (prompt: string, request: LlmSendRequest) => string | Promise<string>,
  id: LlmProvider['id'] = 'claude-code',
): FakeProvider {
  const prompts: string[] = [];
  const requests: LlmSendRequest[] = [];
  return {
    id,
    prompts,
    requests,
    async send(request) {
      requests.push(request);
      prompts.push(request.prompt);
      return { text: await handler(request.prompt, request) };
    },
  };
}

function envelope(entries: Array<{ id: string; label: string; detail: string }>): string {
  return JSON.stringify({ blocks: entries });
}

function labelsFrom(blocks: readonly Block[]): Map<string, BlockDescription> {
  const byPath: Record<string, { label: string; detail: string }> = {
    'variable.environments': {
      label: 'Lists the environments that share this deploy bucket.',
      detail: 'Shared env list for this stack.\nDefault is dev, staging, prod.\nInputs: none.',
    },
    'resource.aws_s3_bucket.deploys': {
      label: 'Creates the S3 bucket that stores deploy artifacts.',
      detail: 'Private artifact bucket for this account.\nTagged Name=deploys.\nInputs: bucket name.',
    },
    'resource.aws_s3_bucket_ownership_controls.deploys': {
      label: 'Prefers bucket-owner object ownership on deploys.',
      detail: 'Sets BucketOwnerPreferred on the deploys bucket.\nKeeps ACLs from fighting ownership.\nInputs: bucket id.',
    },
  };
  const out = new Map<string, BlockDescription>();
  for (const block of flattenBlocks(blocks)) {
    const copy = byPath[block.path];
    if (copy) {
      out.set(block.path, { id: blockHash(block), ...copy });
    }
  }
  return out;
}

function promptPayload(prompt: string): { blocks: PromptBlock[] } {
  const marker = 'Blocks to explain:';
  const index = prompt.indexOf(marker);
  expect(index).toBeGreaterThanOrEqual(0);
  return JSON.parse(prompt.slice(index + marker.length).trim()) as { blocks: PromptBlock[] };
}

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('unexpected network call: tests must inject a fake provider');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('buildPrompt', () => {
  it('asks for JSON only and lists every block id, path, and source', () => {
    const blocks: PromptBlock[] = [
      {
        id: 'aaa',
        path: 'resource.aws_s3_bucket.deploys',
        kind: 'resource',
        languageId: 'terraform',
        source: 'resource "aws_s3_bucket" "deploys" {}',
      },
      {
        id: 'bbb',
        path: 'variable.environments',
        kind: 'variable',
        languageId: 'terraform',
        source: 'variable "environments" {}',
      },
    ];

    const prompt = buildPrompt(blocks);

    expect(prompt.startsWith(BLOCK_JSON_INSTRUCTION)).toBe(true);
    expect(prompt).toMatch(/JSON/i);
    expect(prompt).toContain('label');
    expect(prompt).toContain('detail');
    const payload = promptPayload(prompt);
    expect(payload.blocks).toEqual([
      {
        id: 'aaa',
        path: 'resource.aws_s3_bucket.deploys',
        kind: 'resource',
        language: 'terraform',
        source: 'resource "aws_s3_bucket" "deploys" {}',
      },
      {
        id: 'bbb',
        path: 'variable.environments',
        kind: 'variable',
        language: 'terraform',
        source: 'variable "environments" {}',
      },
    ]);
  });
});

describe('parseBlockResponse', () => {
  const ids = new Set(['aaa', 'bbb']);

  it('accepts a valid envelope and maps entries by id', () => {
    const parsed = parseBlockResponse(
      envelope([
        { id: 'bbb', label: 'Envs', detail: 'Shared list.' },
        { id: 'aaa', label: 'Bucket', detail: 'Stores artifacts.' },
      ]),
      ids,
      'claude-code',
    );
    expect(parsed.accepted).toEqual([
      { id: 'bbb', label: 'Envs', detail: 'Shared list.' },
      { id: 'aaa', label: 'Bucket', detail: 'Stores artifacts.' },
    ]);
    expect(parsed.rejected).toEqual([]);
  });

  it('accepts hash / summary aliases and a fenced object', () => {
    const parsed = parseBlockResponse(
      '```json\n' +
        JSON.stringify({
          blocks: [{ hash: 'aaa', summary: 'Bucket', detail: 'Stores artifacts.' }],
        }) +
        '\n```',
      ids,
      'openai',
    );
    expect(parsed.accepted).toEqual([{ id: 'aaa', label: 'Bucket', detail: 'Stores artifacts.' }]);
  });

  it('keeps valid siblings when an entry is malformed or unknown', () => {
    const parsed = parseBlockResponse(
      JSON.stringify({
        blocks: [
          { id: 'aaa', label: 'Bucket', detail: 'Stores artifacts.' },
          { id: 'bbb', label: 12, detail: 'bad' },
          { id: 'nope', label: 'Ghost', detail: 'Not requested.' },
          { label: 'missing id', detail: 'x' },
        ],
      }),
      ids,
      'anthropic',
    );
    expect(parsed.accepted).toEqual([{ id: 'aaa', label: 'Bucket', detail: 'Stores artifacts.' }]);
    expect(parsed.rejected).toEqual([
      { id: 'bbb', reason: 'malformed' },
      { id: 'nope', reason: 'unknown_id' },
      { id: undefined, reason: 'malformed' },
    ]);
  });

  it('throws LlmError parse for non-JSON, extra prose, and a missing envelope', () => {
    for (const text of [
      'not-json',
      'Sure.\n{"blocks":[{"id":"aaa","label":"Bucket","detail":"x"}]}',
      '{"ok":true}',
      '',
    ]) {
      const error = (() => {
        try {
          parseBlockResponse(text, ids, 'claude-code');
          return undefined;
        } catch (caught) {
          return caught;
        }
      })();
      expect(isLlmError(error), text).toBe(true);
      expect(error).toMatchObject({ kind: 'parse', provider: 'claude-code' });
    }
  });
});

describe('describeUncachedBlocks', () => {
  it('sends N uncached blocks in exactly one provider call and writes by hash', async () => {
    const blocks = await loadBlocks('main.tf');
    const expected = labelsFrom(blocks);
    const cache = new MemoryCache();
    const provider = fakeProvider((prompt) => {
      const ids = promptPayload(prompt).blocks.map((block) => block.id);
      return envelope(
        ids.map((id) => {
          const match = [...expected.values()].find((item) => item.id === id);
          if (!match) {
            throw new Error(`unexpected id ${id}`);
          }
          return match;
        }),
      );
    });

    const result = await describeUncachedBlocks({ blocks, provider, cache, fileKey: FILE_KEY });

    expect(provider.prompts).toHaveLength(1);
    expect(result.requested).toHaveLength(3);
    expect(result.accepted).toHaveLength(3);
    expect(result.cached).toEqual([]);
    expect(cache.writes).toHaveLength(3);

    for (const block of flattenBlocks(blocks)) {
      const description = expected.get(block.path);
      expect(description).toBeDefined();
      expect(cache.lookup(blockHash(block))).toEqual(description);
    }

    const payload = promptPayload(provider.prompts[0] ?? '');
    expect(payload.blocks.map((block) => block.path).sort()).toEqual([
      'resource.aws_s3_bucket.deploys',
      'resource.aws_s3_bucket_ownership_controls.deploys',
      'variable.environments',
    ]);
  });

  it('makes zero provider calls when every block is already cached', async () => {
    const blocks = await loadBlocks('main.tf');
    const expected = labelsFrom(blocks);
    const cache = new MemoryCache();
    for (const description of expected.values()) {
      cache.write(description.id, description);
    }
    cache.writes = [];
    const provider = fakeProvider(() => {
      throw new Error('provider must not be called on an all-hit file');
    });

    const result = await describeUncachedBlocks({ blocks, provider, cache, fileKey: FILE_KEY });

    expect(provider.prompts).toHaveLength(0);
    expect(result.requested).toEqual([]);
    expect(result.accepted).toEqual([]);
    expect(result.cached).toHaveLength(3);
    expect(cache.writes).toEqual([]);
  });

  it('puts only cache misses in the payload on a mixed file', async () => {
    const blocks = await loadBlocks('main.tf');
    const expected = labelsFrom(blocks);
    const cache = new MemoryCache();
    const hits = flattenBlocks(blocks).filter((block) => block.path === 'variable.environments');
    const misses = flattenBlocks(blocks).filter((block) => block.path !== 'variable.environments');
    for (const block of hits) {
      const description = expected.get(block.path);
      if (description) {
        cache.write(description.id, description);
      }
    }
    cache.writes = [];

    const provider = fakeProvider((prompt) => {
      const ids = promptPayload(prompt).blocks.map((block) => block.id);
      return envelope(ids.map((id) => [...expected.values()].find((item) => item.id === id)!));
    });

    const result = await describeUncachedBlocks({ blocks, provider, cache, fileKey: FILE_KEY });

    expect(provider.prompts).toHaveLength(1);
    const payload = promptPayload(provider.prompts[0] ?? '');
    expect(payload.blocks.map((block) => block.path).sort()).toEqual(misses.map((block) => block.path).sort());
    expect(payload.blocks.some((block) => block.path === 'variable.environments')).toBe(false);
    expect(result.requested).toEqual(misses.map((block) => blockHash(block)));
    expect(result.cached).toEqual([expected.get('variable.environments')]);
    expect(result.accepted).toHaveLength(2);
    expect(cache.writes).toHaveLength(2);
  });

  it('does not cache or return labels for malformed JSON', async () => {
    const blocks = await loadBlocks('main.tf');
    const cache = new MemoryCache();
    const provider = fakeProvider(() => 'not-json');

    const error = await describeUncachedBlocks({ blocks, provider, cache, fileKey: FILE_KEY }).catch(
      (caught: unknown) => caught,
    );

    expect(provider.prompts).toHaveLength(1);
    expect(isLlmError(error)).toBe(true);
    expect(error).toMatchObject({ kind: 'parse', provider: 'claude-code' });
    expect(cache.writes).toEqual([]);
    for (const block of flattenBlocks(blocks)) {
      expect(cache.lookup(blockHash(block))).toBeUndefined();
    }
  });

  it('does not cache extra prose around JSON or an unknown id', async () => {
    const blocks = await loadBlocks('main.tf');
    const expected = labelsFrom(blocks);
    const cache = new MemoryCache();
    const bucket = expected.get('resource.aws_s3_bucket.deploys')!;

    const prose = fakeProvider(
      () => `Here you go:\n${envelope([{ id: bucket.id, label: bucket.label, detail: bucket.detail }])}`,
    );
    const proseError = await describeUncachedBlocks({
      blocks,
      provider: prose,
      cache,
      fileKey: FILE_KEY,
    }).catch((caught: unknown) => caught);
    expect(proseError).toMatchObject({ kind: 'parse' });
    expect(cache.writes).toEqual([]);

    const provider = fakeProvider(() =>
      envelope([
        bucket,
        { id: 'deadbeef'.repeat(8), label: 'Ghost', detail: 'Should be ignored.' },
        { id: expected.get('variable.environments')!.id, label: '', detail: 'empty label' },
      ]),
    );
    const result = await describeUncachedBlocks({ blocks, provider, cache, fileKey: FILE_KEY });

    expect(result.accepted).toEqual([bucket]);
    expect(result.rejected).toEqual([
      { id: 'deadbeef'.repeat(8), reason: 'unknown_id' },
      { id: expected.get('variable.environments')!.id, reason: 'malformed' },
    ]);
    expect(cache.lookup(bucket.id)).toEqual(bucket);
    expect(cache.lookup(expected.get('variable.environments')!.id)).toBeUndefined();
    expect(cache.lookup('deadbeef'.repeat(8))).toBeUndefined();
    expect(cache.writes).toEqual([{ hash: bucket.id, description: bucket }]);
  });

  it('flattens nested blocks into the same single request', async () => {
    const blocks = await loadBlocks('sg.tf');
    const nested = flattenBlocks(blocks);
    expect(nested.some((block) => block.path.includes('dynamic.ingress'))).toBe(true);
    expect(nested.length).toBeGreaterThan(2);

    const provider = fakeProvider((prompt) => {
      const ids = promptPayload(prompt).blocks.map((block) => block.id);
      return envelope(ids.map((id) => ({ id, label: `label ${id.slice(0, 8)}`, detail: 'detail' })));
    });
    const cache = new MemoryCache();

    const result = await describeUncachedBlocks({ blocks, provider, cache, fileKey: 'file:///sg.tf' });

    expect(provider.prompts).toHaveLength(1);
    expect(result.requested).toHaveLength(nested.length);
    expect(result.accepted).toHaveLength(nested.length);
    expect(promptPayload(provider.prompts[0] ?? '').blocks.map((block) => block.path).sort()).toEqual(
      nested.map((block) => block.path).sort(),
    );
  });

  it('forwards AbortSignal and does not cache when the provider throws', async () => {
    const blocks = await loadBlocks('main.tf');
    const cache = new MemoryCache();
    const controller = new AbortController();
    const provider = fakeProvider((_prompt, request) => {
      expect(request.signal).toBe(controller.signal);
      throw new LlmError({
        kind: 'auth',
        message: 'Authentication failed. Check the API key.',
        provider: 'openai',
      });
    }, 'openai');

    const error = await describeUncachedBlocks({
      blocks,
      provider,
      cache,
      fileKey: FILE_KEY,
      signal: controller.signal,
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ kind: 'auth', provider: 'openai' });
    expect(cache.writes).toEqual([]);
    expect(provider.prompts).toHaveLength(1);
  });

  it('returns immediately for an empty block list', async () => {
    const provider = fakeProvider(() => {
      throw new Error('no blocks to send');
    });
    const result = await describeUncachedBlocks({
      blocks: [],
      provider,
      cache: new MemoryCache(),
    });
    expect(provider.prompts).toHaveLength(0);
    expect(result).toEqual({
      requested: [],
      cached: [],
      accepted: [],
      rejected: [],
      provider: undefined,
    });
  });
});

describe('source review', () => {
  it('does not import vscode, vendor SDKs, or console logging', () => {
    for (const file of ['src/llm/prompt.ts', 'src/llm/batch.ts']) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text, file).not.toMatch(/from ['"]vscode['"]/);
      expect(text, file).not.toMatch(/from ['"]openai['"]/);
      expect(text, file).not.toMatch(/from ['"]@anthropic-ai\/sdk['"]/);
      expect(text, file).not.toMatch(/console\.(log|info|debug|warn|error)/);
    }
  });
});
