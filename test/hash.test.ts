import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type Block, findBlocks, flattenBlocks } from '../src/blocks/findBlocks';
import { type HashableBlock, hashBlock } from '../src/blocks/hash';

const root = fileURLToPath(new URL('..', import.meta.url));

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

function doc(text: string, languageId: string) {
  return { getText: () => text, languageId };
}

async function terraformBlocks(text: string): Promise<Block[]> {
  return findBlocks(doc(text, 'terraform'), { symbols: [] });
}

function byPath(blocks: readonly Block[], path: string): Block {
  const match = flattenBlocks(blocks).find((block) => block.path === path);
  if (!match) {
    throw new Error(`No block with path ${JSON.stringify(path)}`);
  }
  return match;
}

function hashesByPath(blocks: readonly Block[], fileKey?: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of flattenBlocks(blocks)) {
    out.set(block.path, hashBlock(fileKey === undefined ? block : { ...block, fileKey }));
  }
  return out;
}

function sample(overrides: Partial<HashableBlock> = {}): HashableBlock {
  return {
    languageId: 'terraform',
    path: 'resource.aws_s3_bucket.deploys',
    source: 'resource "aws_s3_bucket" "deploys" {\n  bucket = "acme-deploys"\n}',
    ...overrides,
  };
}

describe('hashBlock', () => {
  it('returns a deterministic lowercase SHA-256 hex digest', () => {
    const block = sample();
    const first = hashBlock(block);
    const second = hashBlock({ ...block });

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });

  it('does not import VS Code APIs', () => {
    const source = readFileSync(join(root, 'src/blocks/hash.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
    expect(source).not.toMatch(/require\(['"]vscode['"]\)/);
  });

  it('ignores line-number-only changes', () => {
    const original: Block = {
      startLine: 10,
      endLine: 16,
      path: 'resource.aws_s3_bucket.deploys',
      name: 'resource.aws_s3_bucket.deploys',
      kind: 'resource',
      languageId: 'terraform',
      source: 'resource "aws_s3_bucket" "deploys" {\n  bucket = "acme-deploys"\n}',
      depth: 0,
      children: [],
    };
    const moved: Block = { ...original, startLine: 40, endLine: 46 };

    expect(hashBlock(moved)).toBe(hashBlock(original));
  });

  it('changes when the block text changes', () => {
    const original = sample();
    const edited = sample({
      source: original.source.replace(
        '  bucket = "acme-deploys"\n',
        '  bucket = "acme-deploys"\n  force_destroy = true\n',
      ),
    });

    expect(hashBlock(edited)).not.toBe(hashBlock(original));
  });

  it('distinguishes languageId and structural path when source is identical', () => {
    const block = sample();
    expect(hashBlock(sample({ languageId: 'hcl' }))).not.toBe(hashBlock(block));
    expect(hashBlock(sample({ path: 'resource.aws_s3_bucket.other' }))).not.toBe(hashBlock(block));
  });

  it('does not hash the children array separately from source', () => {
    const source = 'resource "aws_security_group" "web" {\n  dynamic "ingress" {\n  }\n}';
    const withoutChildren = sample({ path: 'resource.aws_security_group.web', source });
    const withChildren = {
      ...withoutChildren,
      children: [
        sample({
          path: 'resource.aws_security_group.web/dynamic.ingress',
          source: 'dynamic "ingress" {\n  }',
        }),
      ],
    };

    expect(hashBlock(withChildren)).toBe(hashBlock(withoutChildren));
  });

  it('hashes whitespace as-is (normalization is out of scope)', () => {
    const compact = sample({ source: 'resource "aws_s3_bucket" "deploys" {\n}' });
    const spaced = sample({ source: 'resource "aws_s3_bucket" "deploys" {\n  \n}' });
    expect(hashBlock(spaced)).not.toBe(hashBlock(compact));
  });
});

describe('hashBlock — cache keying (workspace vs per-file)', () => {
  /**
   * #8 stores descriptions in workspace storage keyed by hash, not in a
   * per-file map. fileKey (document URI / fsPath) is therefore part of the
   * digest so two identical blocks in different files do not collide.
   * Omitting fileKey is content identity only — useful in tests, wrong for
   * a workspace-scoped cache.
   */
  const body = sample();

  it('distinguishes identical source in different files when fileKey is set', () => {
    const inMain = hashBlock({ ...body, fileKey: 'file:///workspace/main.tf' });
    const inProd = hashBlock({ ...body, fileKey: 'file:///workspace/prod.tf' });

    expect(inMain).not.toBe(inProd);
    expect(inMain).toBe(hashBlock({ ...body, fileKey: 'file:///workspace/main.tf' }));
  });

  it('shares a hash across files when fileKey is omitted (content identity)', () => {
    expect(hashBlock(body)).toBe(hashBlock({ ...body, fileKey: undefined }));
    expect(hashBlock({ ...body, fileKey: '' })).toBe(hashBlock(body));
  });
});

describe('hashBlock — PR #22 fixtures', () => {
  const main = loadFixture('terraform', 'main.tf');
  const sg = loadFixture('terraform', 'sg.tf');
  const bucketPath = 'resource.aws_s3_bucket.deploys';
  const variablePath = 'variable.environments';
  const ownershipPath = 'resource.aws_s3_bucket_ownership_controls.deploys';

  it('keeps every main.tf hash when a line is inserted above the first block', async () => {
    const original = await terraformBlocks(main);
    const shifted = await terraformBlocks(`# preamble\n${main}`);
    const originalHashes = hashesByPath(original);
    const shiftedHashes = hashesByPath(shifted);

    expect(byPath(shifted, bucketPath).startLine).toBe(byPath(original, bucketPath).startLine + 1);
    expect(shiftedHashes).toEqual(originalHashes);
  });

  it('changes only the edited S3 bucket hash when force_destroy is added (S6)', async () => {
    const original = hashesByPath(await terraformBlocks(main));
    const editedText = main.replace(
      '  bucket = "acme-deploys"\n',
      '  bucket = "acme-deploys"\n  force_destroy = true\n',
    );
    const edited = hashesByPath(await terraformBlocks(editedText));

    expect(edited.get(bucketPath)).not.toBe(original.get(bucketPath));
    expect(edited.get(variablePath)).toBe(original.get(variablePath));
    expect(edited.get(ownershipPath)).toBe(original.get(ownershipPath));
  });

  it('keeps sibling hashes when one nested sg.tf child changes, and updates the parent', async () => {
    const original = hashesByPath(await terraformBlocks(sg));
    const editedText = sg.replace('      from_port   = ingress.value', '      from_port   = 443');
    const edited = hashesByPath(await terraformBlocks(editedText));

    const parent = 'resource.aws_security_group.web';
    const ingress = 'resource.aws_security_group.web/dynamic.ingress';
    const egress = 'resource.aws_security_group.web/dynamic.egress';

    expect(edited.get(ingress)).not.toBe(original.get(ingress));
    expect(edited.get(egress)).toBe(original.get(egress));
    expect(edited.get('module.vpc')).toBe(original.get('module.vpc'));
    // Parent source includes the child, so the parent hash follows the child.
    expect(edited.get(parent)).not.toBe(original.get(parent));
  });

  it('is stable across the three sibling extents in main.tf', async () => {
    const blocks = await terraformBlocks(main);
    const hashes = flattenBlocks(blocks).map((block) => hashBlock(block));

    expect(hashes).toHaveLength(3);
    expect(new Set(hashes).size).toBe(3);
    expect(hashes).toEqual(flattenBlocks(await terraformBlocks(main)).map((block) => hashBlock(block)));
  });
});
