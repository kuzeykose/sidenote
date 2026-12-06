import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findBlocks, flattenBlocks, type Block } from '../src/blocks/findBlocks';
import { hashBlock } from '../src/blocks/hash';
import { lastMarginRender, refreshStaleDecorations, renderDecorations } from '../src/render/decorations';
import {
  COPY_COMMAND,
  REGENERATE_COMMAND,
  STALE_HOVER_MESSAGE,
} from '../src/render/hover';
import { LAYOUT } from '../src/render/layout';
import {
  beginExplain,
  cancelExplain,
  finishExplain,
  getFileState,
  reconcileHashes,
  resetFileState,
  staleBlockIds,
} from '../src/state';
import * as vscode from 'vscode';

const root = fileURLToPath(new URL('..', import.meta.url));
const CH = LAYOUT.characterWidthPx;
const FILE = 'file:///tmp/stale-main.tf';
const BUCKET = 'resource.aws_s3_bucket.deploys';
const VARIABLE = 'variable.environments';
const OWNERSHIP = 'resource.aws_s3_bucket_ownership_controls.deploys';

const FRESH_EXPLANATIONS: Readonly<Record<string, { label: string; detail: string }>> = {
  [VARIABLE]: {
    label: 'Lists the environments that share this deploy bucket.',
    detail: 'Names the deploy stages that share one bucket.',
  },
  [BUCKET]: {
    label: 'Creates the S3 bucket that stores deploy artifacts.',
    detail:
      'Creates the S3 bucket that stores deploy artifacts.\nBucket naming follows the deploy vocabulary.',
  },
  [OWNERSHIP]: {
    label: 'Prefers bucket-owner object ownership on the deploys bucket.',
    detail: 'Prefers bucket-owner object ownership on the deploys bucket.',
  },
};

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

const MAIN = loadFixture('terraform', 'main.tf');
const EDITED = MAIN.replace(
  '  bucket = "acme-deploys"\n',
  '  bucket = "acme-deploys"\n  force_destroy = true\n',
);

async function terraformBlocks(text: string): Promise<Block[]> {
  return findBlocks({ getText: () => text, languageId: 'terraform' }, { symbols: [] });
}

function hashesOf(blocks: readonly Block[], fileKey: string): Map<string, string> {
  return new Map(
    flattenBlocks(blocks).map((block) => [
      block.path,
      hashBlock({
        source: block.source,
        languageId: block.languageId,
        path: block.path,
        fileKey,
      }),
    ]),
  );
}

function freshEntries(blocks: readonly Block[], fileKey: string): { id: string; hash: string }[] {
  return flattenBlocks(blocks).map((block) => ({
    id: block.path,
    hash: hashBlock({
      source: block.source,
      languageId: block.languageId,
      path: block.path,
      fileKey,
    }),
  }));
}

function mutableEditor(initial: string, uri = FILE) {
  let source = initial;
  const captured: vscode.DecorationOptions[][] = [];
  const document = {
    uri: { toString: () => uri },
    languageId: 'terraform',
    isClosed: false,
    getText() {
      return source;
    },
    get lineCount() {
      return source.split('\n').length;
    },
    lineAt(line: number) {
      const text = source.split('\n')[line] ?? '';
      const end = new vscode.Position(line, text.length);
      return {
        text,
        range: new vscode.Range(new vscode.Position(line, 0), end),
      };
    },
  };
  const editor = {
    document,
    selection: { active: new vscode.Position(0, 0) },
    options: { tabSize: 2 },
    setDecorations(_type: unknown, options: readonly vscode.DecorationOptions[]) {
      captured.push([...options]);
    },
  };
  return {
    editor: editor as unknown as vscode.TextEditor,
    document: document as unknown as vscode.TextDocument,
    captured,
    setText(next: string) {
      source = next;
    },
  };
}

function svgsOf(options: readonly vscode.DecorationOptions[]): string[] {
  return options.map((option) => {
    const decoration = option.renderOptions?.after?.textDecoration ?? '';
    const raw = /url\("([^"]+)"\)/.exec(decoration)?.[1] ?? '';
    const encoded = raw.replace(/^data:image\/svg\+xml;utf8,/, '');
    try {
      return decodeURIComponent(encoded);
    } catch {
      return raw;
    }
  });
}

afterEach(() => {
  resetFileState();
  vscode.window.visibleTextEditors.length = 0;
  vscode.window.activeTextEditor = undefined;
});

describe('reconcileHashes', () => {
  it('dims only the edited sibling and keeps the others fresh', async () => {
    const original = await terraformBlocks(MAIN);
    const edited = await terraformBlocks(EDITED);
    finishExplain(FILE, freshEntries(original, FILE));

    const result = reconcileHashes(FILE, hashesOf(edited, FILE));
    expect(result.stale).toEqual([BUCKET]);
    expect(result.fresh.sort()).toEqual([OWNERSHIP, VARIABLE].sort());
    expect(getFileState(FILE).get(BUCKET)).toBe('stale');
    expect(getFileState(FILE).get(VARIABLE)).toBe('fresh');
    expect(getFileState(FILE).get(OWNERSHIP)).toBe('fresh');
    expect(staleBlockIds(FILE)).toEqual([BUCKET]);
  });

  it('stays fresh when a line is inserted above the first block', async () => {
    const original = await terraformBlocks(MAIN);
    const shifted = await terraformBlocks(`# preamble\n${MAIN}`);
    finishExplain(FILE, freshEntries(original, FILE));

    const result = reconcileHashes(FILE, hashesOf(shifted, FILE));
    expect(result.stale).toEqual([]);
    expect(result.fresh.sort()).toEqual([BUCKET, OWNERSHIP, VARIABLE].sort());
    expect(staleBlockIds(FILE)).toEqual([]);
  });

  it('becomes fresh again when the edit is reverted', async () => {
    const original = await terraformBlocks(MAIN);
    const edited = await terraformBlocks(EDITED);
    finishExplain(FILE, freshEntries(original, FILE));
    reconcileHashes(FILE, hashesOf(edited, FILE));
    expect(getFileState(FILE).get(BUCKET)).toBe('stale');

    reconcileHashes(FILE, hashesOf(original, FILE));
    expect(getFileState(FILE).get(BUCKET)).toBe('fresh');
    expect(staleBlockIds(FILE)).toEqual([]);
  });

  it('drops a path that disappeared from the document', async () => {
    const original = await terraformBlocks(MAIN);
    finishExplain(FILE, freshEntries(original, FILE));
    const withoutBucket = new Map(hashesOf(original, FILE));
    withoutBucket.delete(BUCKET);

    const result = reconcileHashes(FILE, withoutBucket);
    expect(result.dropped).toEqual([BUCKET]);
    expect(getFileState(FILE).has(BUCKET)).toBe(false);
  });

  it('does not import vscode', () => {
    const source = readFileSync(join(root, 'src/state.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
    expect(source).not.toMatch(/require\(['"]vscode['"]\)/);
  });
});

describe('beginExplain merge / cancel restore', () => {
  it('keeps sibling status while one block re-explains, and restores on cancel', async () => {
    const original = await terraformBlocks(MAIN);
    finishExplain(FILE, freshEntries(original, FILE));
    reconcileHashes(FILE, hashesOf(await terraformBlocks(EDITED), FILE));
    expect(getFileState(FILE).get(BUCKET)).toBe('stale');
    expect(getFileState(FILE).get(VARIABLE)).toBe('fresh');

    beginExplain(FILE, 'main.tf', [BUCKET], { merge: true });
    expect(getFileState(FILE).get(BUCKET)).toBe('loading');
    expect(getFileState(FILE).get(VARIABLE)).toBe('fresh');
    expect(getFileState(FILE).get(OWNERSHIP)).toBe('fresh');

    cancelExplain(FILE);
    expect(getFileState(FILE).get(BUCKET)).toBe('stale');
    expect(getFileState(FILE).get(VARIABLE)).toBe('fresh');
  });
});

describe('stale hover and decorations', () => {
  it('dims only the stale block, draws a stale dot, and swaps the hover', async () => {
    const blocks = await terraformBlocks(EDITED);
    const { editor, captured } = mutableEditor(EDITED);
    const result = renderDecorations(editor, {
      blocks,
      explanations: FRESH_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
      staleBlockIds: [BUCKET],
    });

    expect(result.staleBlockIds).toEqual([BUCKET]);
    expect(result.visual).toBe('fresh');
    expect(result.hovers[BUCKET]).toContain(STALE_HOVER_MESSAGE);
    expect(result.hovers[BUCKET]).toMatch(/\[Re-explain\]\(command:sidenote\.regenerate\?/);
    expect(result.hovers[BUCKET]).not.toContain('Copy');
    expect(result.hovers[BUCKET]).not.toContain('Bucket naming follows');
    expect(result.hovers[VARIABLE]).toContain('Names the deploy stages');
    expect(result.hovers[VARIABLE]).toContain(`command:${COPY_COMMAND}?`);
    expect(result.hovers[OWNERSHIP]).toContain(`command:${COPY_COMMAND}?`);

    const margin = captured.find((options) => options.some((option) => option.renderOptions?.after));
    expect(margin).toBeDefined();
    const svgs = svgsOf(margin!);
    const combined = svgs.join('\n');
    expect(combined).toContain('<circle');
    expect(combined).toContain('opacity="0.5"');
    expect(combined).toContain('fill="#707070"');
    expect(combined).toContain('stroke="#4A4A4A"');

    const staleHover = margin!.find((option) => {
      const md = option.hoverMessage as vscode.MarkdownString | undefined;
      return md?.value.includes(STALE_HOVER_MESSAGE);
    });
    expect(staleHover).toBeDefined();
    const staleMd = staleHover!.hoverMessage as vscode.MarkdownString;
    expect(staleMd.isTrusted).toEqual({ enabledCommands: [REGENERATE_COMMAND] });
    expect(staleMd.value).not.toContain('command:sidenote.copy');

    const freshHover = margin!.find((option) => {
      const md = option.hoverMessage as vscode.MarkdownString | undefined;
      return md?.value.includes('Names the deploy stages');
    });
    expect(freshHover).toBeDefined();
    const freshMd = freshHover!.hoverMessage as vscode.MarkdownString;
    expect(freshMd.isTrusted).toEqual({
      enabledCommands: [COPY_COMMAND, REGENERATE_COMMAND],
    });
  });

  it('re-hashes on edit without calling a provider', async () => {
    const original = await terraformBlocks(MAIN);
    finishExplain(FILE, freshEntries(original, FILE));
    const { editor, document, setText } = mutableEditor(MAIN, FILE);
    vscode.window.visibleTextEditors.push(editor);
    vscode.window.activeTextEditor = editor;

    renderDecorations(editor, {
      blocks: original,
      explanations: FRESH_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });

    const fetch = (): never => {
      throw new Error('typing must not call a provider');
    };
    const previous = globalThis.fetch;
    globalThis.fetch = fetch as typeof globalThis.fetch;
    try {
      setText(EDITED);
      await refreshStaleDecorations(document);
    } finally {
      globalThis.fetch = previous;
    }

    expect(getFileState(FILE).get(BUCKET)).toBe('stale');
    expect(getFileState(FILE).get(VARIABLE)).toBe('fresh');
    expect(getFileState(FILE).get(OWNERSHIP)).toBe('fresh');
    const last = lastMarginRender();
    expect(last?.staleBlockIds).toEqual([BUCKET]);
    expect(last?.hovers[BUCKET]).toContain(STALE_HOVER_MESSAGE);
    expect(last?.hovers[BUCKET]).not.toContain('Copy');
    expect(last?.hovers[VARIABLE]).toContain(`command:${COPY_COMMAND}?`);
  });
});

describe('stale source isolation', () => {
  it('document-change refresh does not import explain or an LLM client', () => {
    const decorations = readFileSync(join(root, 'src/render/decorations.ts'), 'utf8');
    expect(decorations).not.toMatch(/from ['"]\.\.\/explain['"]/);
    expect(decorations).not.toMatch(/from ['"]\.\.\/llm\//);
    expect(decorations).toMatch(/onDidChangeTextDocument/);
    expect(decorations).toMatch(/reconcileHashes/);
  });
});
