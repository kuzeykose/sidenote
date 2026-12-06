import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findBlocks, flattenBlocks, type Block } from '../src/blocks/findBlocks';
import { clearDecorations, renderDecorations } from '../src/render/decorations';
import { LAYOUT } from '../src/render/layout';
import * as vscode from 'vscode';

const root = fileURLToPath(new URL('..', import.meta.url));
const CH = LAYOUT.characterWidthPx;

const LOADING_EXPLANATIONS: Readonly<Record<string, { label: string; detail: string }>> = {
  'variable.environments': { label: 'Loading', detail: '' },
  'resource.aws_s3_bucket.deploys': { label: 'Loading', detail: '' },
  'resource.aws_s3_bucket_ownership_controls.deploys': { label: 'Loading', detail: '' },
};

const FRESH_EXPLANATIONS: Readonly<Record<string, { label: string; detail: string }>> = {
  'variable.environments': {
    label: 'Lists the environments that share this deploy bucket.',
    detail: 'Names the deploy stages.',
  },
  'resource.aws_s3_bucket.deploys': {
    label: 'Creates the S3 bucket that stores deploy artifacts.',
    detail: 'Stores deploy artifacts.',
  },
  'resource.aws_s3_bucket_ownership_controls.deploys': {
    label: 'Prefers bucket-owner object ownership on the deploys bucket.',
    detail: 'Owner ACLs.',
  },
};

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

async function loadBlocks(): Promise<{ text: string; blocks: Block[] }> {
  const text = loadFixture('terraform', 'main.tf');
  const blocks = await findBlocks({ getText: () => text, languageId: 'terraform' }, { symbols: [] });
  return { text, blocks };
}

function fakeEditor(source: string) {
  const lines = source.split('\n');
  const captured: vscode.DecorationOptions[][] = [];
  const editor = {
    document: {
      uri: { toString: () => 'file:///tmp/loading-main.tf' },
      isClosed: false,
      lineCount: lines.length,
      lineAt(line: number) {
        const text = lines[line] ?? '';
        const end = new vscode.Position(line, text.length);
        return {
          text,
          range: new vscode.Range(new vscode.Position(line, 0), end),
        };
      },
    },
    selection: { active: new vscode.Position(0, 0) },
    options: { tabSize: 2 },
    setDecorations(_type: unknown, options: readonly vscode.DecorationOptions[]) {
      captured.push([...options]);
    },
  };
  return { editor: editor as unknown as vscode.TextEditor, captured };
}

function svgsOf(options: readonly vscode.DecorationOptions[]): string {
  return options
    .map((option) => {
      const decoration = option.renderOptions?.after?.textDecoration ?? '';
      const raw = /url\("([^"]+)"\)/.exec(decoration)?.[1] ?? '';
      const encoded = raw.replace(/^data:image\/svg\+xml;utf8,/, '');
      try {
        return decodeURIComponent(encoded);
      } catch {
        return raw;
      }
    })
    .join('\n');
}

describe('loading decorations', () => {
  it('draws dotted brackets and two skeleton bars instead of text', async () => {
    const { text, blocks } = await loadBlocks();
    expect(flattenBlocks(blocks)).toHaveLength(3);
    const { editor, captured } = fakeEditor(text);
    const result = renderDecorations(editor, {
      blocks,
      explanations: LOADING_EXPLANATIONS,
      visual: 'loading',
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });

    expect(result.visual).toBe('loading');
    expect(result.stage).toBe('full');
    expect(result.labelMaxLines).toBe(2);
    expect(result.explainedCount).toBe(3);
    expect(result.decorationCount).toBeGreaterThan(0);
    expect(result.hovers).toEqual({});
    expect(result.activeBlockId).toBeUndefined();

    const margin = captured.find((options) => options.some((option) => option.renderOptions?.after));
    expect(margin).toBeDefined();
    const svg = svgsOf(margin!);
    expect(svg).toContain('stroke-dasharray="3.5 3"');
    expect(svg).toContain('<rect');
    expect(svg).not.toContain('<text');
    expect(svg).toContain('opacity="0.55"');
    expect(margin!.every((option) => option.hoverMessage === undefined)).toBe(true);
  });

  it('replaces placeholders with real brackets and labels when fresh', async () => {
    const { text, blocks } = await loadBlocks();
    const { editor, captured } = fakeEditor(text);
    renderDecorations(editor, {
      blocks,
      explanations: LOADING_EXPLANATIONS,
      visual: 'loading',
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });
    const fresh = renderDecorations(editor, {
      blocks,
      explanations: FRESH_EXPLANATIONS,
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });

    expect(fresh.visual).toBe('fresh');
    expect(fresh.explainedCount).toBe(3);
    expect(fresh.hovers['resource.aws_s3_bucket.deploys']).toContain('Stores deploy artifacts.');
    const margin = captured.filter((options) => options.some((option) => option.renderOptions?.after)).at(-1);
    expect(margin).toBeDefined();
    const svg = svgsOf(margin!);
    expect(svg).toContain('<text');
    expect(svg).not.toContain('stroke-dasharray="3.5 3"');
    expect(svg).toContain('Creates the S3 bucket');
  });

  it('clearDecorations drops loading placeholders', async () => {
    const { text, blocks } = await loadBlocks();
    const { editor, captured } = fakeEditor(text);
    renderDecorations(editor, {
      blocks,
      explanations: LOADING_EXPLANATIONS,
      visual: 'loading',
      editorWidthPx: 830,
      characterWidthPx: CH,
      longestLineChars: 57,
    });
    clearDecorations(editor);
    const last = captured.at(-1);
    expect(last).toEqual([]);
  });
});
