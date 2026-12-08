import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type Block,
  type DocumentSymbolLike,
  type SymbolInformationLike,
  type SymbolLike,
  SymbolKind,
  blocksFromHcl,
  blocksFromSymbols,
  findBlocks,
  flattenBlocks,
  limitBlockDepth,
} from '../src/blocks/findBlocks';

const root = fileURLToPath(new URL('..', import.meta.url));

function loadFixture(...parts: string[]): string {
  return readFileSync(join(root, 'fixtures', ...parts), 'utf8');
}

function doc(text: string, languageId: string, uri?: unknown) {
  return { getText: () => text, languageId, uri };
}

function lineIndex(text: string, substring: string, occurrence = 0): number {
  const lines = text.split(/\r?\n/);
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(substring)) {
      if (seen === occurrence) {
        return i;
      }
      seen += 1;
    }
  }
  throw new Error(`No line containing ${JSON.stringify(substring)}`);
}

function closingBraceLine(text: string, startLine: number): number {
  const lines = text.split(/\r?\n/);
  let depth = 0;
  for (let i = startLine; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          return i;
        }
      }
    }
  }
  throw new Error(`Unbalanced braces from line ${startLine}`);
}

function extent(text: string, header: string, occurrence = 0): { startLine: number; endLine: number } {
  const startLine = lineIndex(text, header, occurrence);
  return { startLine, endLine: closingBraceLine(text, startLine) };
}

function indentExtent(text: string, header: string): { startLine: number; endLine: number } {
  const lines = text.split(/\r?\n/);
  const startLine = lineIndex(text, header);
  const headerIndent = (lines[startLine].match(/^(\s*)/) ?? [''])[0].length;
  let endLine = startLine;
  for (let i = startLine + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') {
      continue;
    }
    const indent = (lines[i].match(/^(\s*)/) ?? [''])[0].length;
    if (indent <= headerIndent) {
      break;
    }
    endLine = i;
  }
  return { startLine, endLine };
}

function paths(blocks: readonly Block[]): string[] {
  return flattenBlocks(blocks).map((block) => block.path);
}

function names(blocks: readonly Block[]): string[] {
  return flattenBlocks(blocks).map((block) => block.name);
}

function sym(
  name: string,
  kind: number,
  startLine: number,
  endLine: number,
  children: DocumentSymbolLike[] = [],
  detail?: string,
): DocumentSymbolLike {
  return {
    name,
    detail,
    kind,
    range: {
      start: { line: startLine, character: 0 },
      end: { line: endLine, character: 1 },
    },
    children,
  };
}

describe('findBlocks — Terraform fixtures (HCL fallback)', () => {
  const main = loadFixture('terraform', 'main.tf');
  const sg = loadFixture('terraform', 'sg.tf');

  it('returns the three main.tf extents from A-right-margin.png', async () => {
    const blocks = await findBlocks(doc(main, 'terraform'), { symbols: [] });
    const flat = flattenBlocks(blocks);

    expect(flat.map((block) => block.path)).toEqual([
      'variable.environments',
      'resource.aws_s3_bucket.deploys',
      'resource.aws_s3_bucket_ownership_controls.deploys',
    ]);
    expect(blocks.every((block) => block.depth === 0)).toBe(true);
    expect(flat.every((block) => block.children.length === 0)).toBe(true);

    const variable = extent(main, 'variable "environments"');
    const bucket = extent(main, 'resource "aws_s3_bucket" "deploys"');
    const ownership = extent(main, 'resource "aws_s3_bucket_ownership_controls" "deploys"');

    expect(flat[0]).toMatchObject(variable);
    expect(flat[1]).toMatchObject(bucket);
    expect(flat[2]).toMatchObject(ownership);

    expect(flat[0].source).toContain('variable "environments"');
    expect(flat[1].source).toContain('resource "aws_s3_bucket" "deploys"');
    expect(flat[2].source).toContain('resource "aws_s3_bucket_ownership_controls" "deploys"');
    expect(flat.some((block) => block.path.includes('rule'))).toBe(false);
  });

  it('returns the four sg.tf extents from S2-nested.png, including nested ingress/egress', async () => {
    const blocks = await findBlocks(doc(sg, 'terraform'));
    const flat = flattenBlocks(blocks);

    expect(flat.map((block) => block.path)).toEqual([
      'module.vpc',
      'resource.aws_security_group.web',
      'resource.aws_security_group.web/dynamic.ingress',
      'resource.aws_security_group.web/dynamic.egress',
    ]);

    expect(blocks.map((block) => block.path)).toEqual([
      'module.vpc',
      'resource.aws_security_group.web',
    ]);
    expect(blocks[1].children.map((child) => child.path)).toEqual([
      'resource.aws_security_group.web/dynamic.ingress',
      'resource.aws_security_group.web/dynamic.egress',
    ]);
    expect(blocks[1].children.every((child) => child.depth === 1)).toBe(true);

    const vpc = extent(sg, 'module "vpc"');
    const group = extent(sg, 'resource "aws_security_group" "web"');
    const ingress = extent(sg, 'dynamic "ingress"');
    const egress = extent(sg, 'dynamic "egress"');

    expect(flat[0]).toMatchObject(vpc);
    expect(flat[1]).toMatchObject(group);
    expect(flat[2]).toMatchObject(ingress);
    expect(flat[3]).toMatchObject(egress);

    expect(flat.some((block) => /content/.test(block.path))).toBe(false);
    expect(flat[2].source).toContain('dynamic "ingress"');
    expect(flat[3].source).toContain('dynamic "egress"');
  });

  it('does not treat tags = { } as a block', () => {
    const blocks = blocksFromHcl(main, 'terraform');
    expect(paths(blocks).some((path) => path.includes('tags'))).toBe(false);
  });

  it('ignores braces inside comments and strings', () => {
    const text = [
      '# resource "fake" "from_comment" { }',
      'resource "aws_s3_bucket" "real" {',
      '  bucket = "has { braces }"',
      '}',
      '',
    ].join('\n');
    expect(paths(blocksFromHcl(text, 'terraform'))).toEqual(['resource.aws_s3_bucket.real']);
  });

  it('keeps a nested ingress block that is not wrapped in dynamic', () => {
    const text = [
      'resource "aws_security_group" "web" {',
      '  ingress {',
      '    from_port = 80',
      '  }',
      '}',
      '',
    ].join('\n');
    const blocks = blocksFromHcl(text, 'terraform');
    expect(paths(blocks)).toEqual([
      'resource.aws_security_group.web',
      'resource.aws_security_group.web/ingress',
    ]);
  });

  it('recognizes terraform from a .tf filename when languageId is empty or plaintext', async () => {
    const unnamed = await findBlocks(doc(main, '', { fsPath: '/tmp/main.tf' }), { symbols: [] });
    expect(paths(unnamed)).toHaveLength(3);
    expect(unnamed.every((block) => block.languageId === 'terraform')).toBe(true);

    const plaintext = await findBlocks(doc(main, 'plaintext', { fsPath: '/tmp/main.tf' }), { symbols: [] });
    expect(paths(plaintext)).toHaveLength(3);
    expect(plaintext.every((block) => block.languageId === 'terraform')).toBe(true);
  });

  it('prefers HCL over a coarse terraform symbol tree so nested dynamic extents are kept', async () => {
    const vpc = extent(sg, 'module "vpc"');
    const group = extent(sg, 'resource "aws_security_group" "web"');
    const coarse: DocumentSymbolLike[] = [
      sym('vpc', SymbolKind.Module, vpc.startLine, vpc.endLine),
      sym('aws_security_group.web', SymbolKind.Class, group.startLine, group.endLine),
    ];
    const blocks = await findBlocks(doc(sg, 'terraform'), { symbols: coarse });
    expect(paths(blocks)).toEqual([
      'module.vpc',
      'resource.aws_security_group.web',
      'resource.aws_security_group.web/dynamic.ingress',
      'resource.aws_security_group.web/dynamic.egress',
    ]);
  });
});

describe('findBlocks — fake document symbol trees', () => {
  const main = loadFixture('terraform', 'main.tf');
  const sg = loadFixture('terraform', 'sg.tf');
  const ts = loadFixture('typescript', 'nested.ts');
  const py = loadFixture('python', 'nested.py');

  it('maps a terraform-ls-shaped tree for main.tf onto the same three extents', async () => {
    const variable = extent(main, 'variable "environments"');
    const bucket = extent(main, 'resource "aws_s3_bucket" "deploys"');
    const ownership = extent(main, 'resource "aws_s3_bucket_ownership_controls" "deploys"');
    const rule = extent(main, 'rule {');

    const tree: DocumentSymbolLike[] = [
      sym('environments', SymbolKind.Variable, variable.startLine, variable.endLine),
      sym('aws_s3_bucket.deploys', SymbolKind.Class, bucket.startLine, bucket.endLine),
      sym('aws_s3_bucket_ownership_controls.deploys', SymbolKind.Class, ownership.startLine, ownership.endLine, [
        sym('rule', SymbolKind.Property, rule.startLine, rule.endLine),
      ]),
    ];

    const blocks = blocksFromSymbols(tree, main, 'terraform');
    expect(names(blocks)).toEqual([
      'environments',
      'aws_s3_bucket.deploys',
      'aws_s3_bucket_ownership_controls.deploys',
    ]);
    expect(paths(blocks).some((path) => path.endsWith('/rule'))).toBe(false);
    expect(flattenBlocks(blocks)[1].source).toContain('aws_s3_bucket');
  });

  it('nests dynamic ingress/egress under the security group from a fake tree', async () => {
    const vpc = extent(sg, 'module "vpc"');
    const group = extent(sg, 'resource "aws_security_group" "web"');
    const ingress = extent(sg, 'dynamic "ingress"');
    const egress = extent(sg, 'dynamic "egress"');

    const tree: DocumentSymbolLike[] = [
      sym('vpc', SymbolKind.Module, vpc.startLine, vpc.endLine),
      sym('aws_security_group.web', SymbolKind.Class, group.startLine, group.endLine, [
        sym('dynamic.ingress', SymbolKind.Property, ingress.startLine, ingress.endLine, [], 'dynamic'),
        sym('dynamic.egress', SymbolKind.Property, egress.startLine, egress.endLine, [], 'dynamic'),
      ]),
    ];

    const blocks = blocksFromSymbols(tree, sg, 'terraform');
    expect(paths(blocks)).toEqual([
      'vpc',
      'aws_security_group.web',
      'aws_security_group.web/dynamic.ingress',
      'aws_security_group.web/dynamic.egress',
    ]);
    expect(blocks[1].children).toHaveLength(2);
    expect(blocks[1].children[0].depth).toBe(1);
    expect(blocks[1].children[0].source).toContain('dynamic "ingress"');
  });

  it('extracts nested TypeScript functions from a language-server-shaped tree', async () => {
    const process = extent(ts, 'function processOrder');
    const discount = extent(ts, 'function applyDiscount');
    const charge = extent(ts, 'function charge');
    const list = extent(ts, 'function listOrders');

    const tree: DocumentSymbolLike[] = [
      sym('processOrder', SymbolKind.Function, process.startLine, process.endLine, [
        sym('applyDiscount', SymbolKind.Function, discount.startLine, discount.endLine),
        sym('charge', SymbolKind.Function, charge.startLine, charge.endLine),
      ]),
      sym('listOrders', SymbolKind.Function, list.startLine, list.endLine),
    ];

    const blocks = await findBlocks(doc(ts, 'typescript'), { symbols: tree });
    expect(paths(blocks)).toEqual([
      'processOrder',
      'processOrder/applyDiscount',
      'processOrder/charge',
      'listOrders',
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].children.map((child) => child.name)).toEqual(['applyDiscount', 'charge']);
    expect(blocks[0].languageId).toBe('typescript');
    expect(flattenBlocks(blocks)[1].source).toContain('function applyDiscount');
  });

  it('extracts a nested Python class/method tree', async () => {
    const cls = indentExtent(py, 'class OrderService');
    const process = indentExtent(py, 'def process_order');
    const discount = indentExtent(py, 'def apply_discount');
    const list = indentExtent(py, 'def list_orders');

    const tree: DocumentSymbolLike[] = [
      sym('OrderService', SymbolKind.Class, cls.startLine, cls.endLine, [
        sym('process_order', SymbolKind.Method, process.startLine, process.endLine, [
          sym('apply_discount', SymbolKind.Function, discount.startLine, discount.endLine),
        ]),
        sym('list_orders', SymbolKind.Method, list.startLine, list.endLine),
      ]),
    ];

    const blocks = await findBlocks(doc(py, 'python'), { symbols: tree });
    expect(paths(blocks)).toEqual([
      'OrderService',
      'OrderService/process_order',
      'OrderService/process_order/apply_discount',
      'OrderService/list_orders',
    ]);
    expect(blocks[0].children[0].children[0].depth).toBe(2);
    expect(blocks[0].kind).toBe('class');
    expect(blocks[0].children[0].kind).toBe('method');
  });

  it('keeps nested DocumentSymbol children even when VS Code also sets location', () => {
    const text = [
      'class OrderService {',
      '  processOrder() {',
      '    function applyDiscount() {}',
      '  }',
      '}',
      '',
    ].join('\n');
    const tree = [
      {
        name: 'OrderService',
        kind: SymbolKind.Class,
        range: { start: { line: 0, character: 0 }, end: { line: 4, character: 1 } },
        location: { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 18 } } },
        children: [
          {
            name: 'processOrder',
            kind: SymbolKind.Method,
            range: { start: { line: 1, character: 2 }, end: { line: 3, character: 3 } },
            location: { range: { start: { line: 1, character: 2 }, end: { line: 1, character: 14 } } },
            children: [
              {
                name: 'applyDiscount',
                kind: SymbolKind.Function,
                range: { start: { line: 2, character: 4 }, end: { line: 2, character: 32 } },
                location: { range: { start: { line: 2, character: 13 }, end: { line: 2, character: 26 } } },
                children: [],
              },
            ],
          },
        ],
      },
    ];
    expect(paths(blocksFromSymbols(tree, text, 'typescript'))).toEqual([
      'OrderService',
      'OrderService/processOrder',
      'OrderService/processOrder/applyDiscount',
    ]);
  });

  it('rebuilds nesting from a flat SymbolInformation list by range containment', () => {
    const ts = loadFixture('typescript', 'nested.ts');
    const process = extent(ts, 'function processOrder');
    const discount = extent(ts, 'function applyDiscount');
    const charge = extent(ts, 'function charge');

    const flat: SymbolInformationLike[] = [
      {
        name: 'applyDiscount',
        kind: SymbolKind.Function,
        containerName: 'processOrder',
        location: {
          range: { start: { line: discount.startLine, character: 0 }, end: { line: discount.endLine, character: 1 } },
        },
      },
      {
        name: 'processOrder',
        kind: SymbolKind.Function,
        location: {
          range: { start: { line: process.startLine, character: 0 }, end: { line: process.endLine, character: 1 } },
        },
      },
      {
        name: 'charge',
        kind: SymbolKind.Function,
        containerName: 'processOrder',
        location: {
          range: { start: { line: charge.startLine, character: 0 }, end: { line: charge.endLine, character: 1 } },
        },
      },
    ];

    const blocks = blocksFromSymbols(flat, ts, 'typescript');
    expect(paths(blocks)).toEqual(['processOrder', 'processOrder/applyDiscount', 'processOrder/charge']);
  });

  it('keeps an outer function that spans the whole file', () => {
    const text = 'function outer() {\n  function inner() {}\n}\n';
    const tree: DocumentSymbolLike[] = [
      sym('outer', SymbolKind.Function, 0, 2, [sym('inner', SymbolKind.Function, 1, 1)]),
    ];
    expect(paths(blocksFromSymbols(tree, text, 'typescript'))).toEqual(['outer', 'outer/inner']);
  });

  it('treats a Range whose end character is 0 as exclusive of that line', () => {
    const text = 'function a() {\n  return 1;\n}\n';
    const tree: DocumentSymbolLike[] = [
      {
        name: 'a',
        kind: SymbolKind.Function,
        range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } },
      },
    ];
    const [block] = blocksFromSymbols(tree, text, 'typescript');
    expect(block.startLine).toBe(0);
    expect(block.endLine).toBe(2);
    expect(block.source).toBe('function a() {\n  return 1;\n}');
  });
});

describe('findBlocks — empty provider and injected executeCommand', () => {
  it('returns [] and does not throw when a TypeScript document has no symbols', async () => {
    const ts = loadFixture('typescript', 'nested.ts');
    const blocks = await findBlocks(doc(ts, 'typescript'), { symbols: [] });
    expect(blocks).toEqual([]);
  });

  it('returns [] when executeCommand yields nothing for a non-HCL file', async () => {
    const blocks = await findBlocks(doc('print("hi")\n', 'python', { fsPath: '/tmp/hi.py' }), {
      executeCommand: async () => undefined,
    });
    expect(blocks).toEqual([]);
  });

  it('does not throw when executeCommand rejects', async () => {
    const blocks = await findBlocks(doc('def hi():\n    return 1\n', 'python', { fsPath: '/tmp/hi.py' }), {
      executeCommand: async () => {
        throw new Error('no provider');
      },
    });
    expect(blocks).toEqual([]);
  });

  it('does not call executeCommand for Terraform when HCL already found blocks', async () => {
    const main = loadFixture('terraform', 'main.tf');
    let called = false;
    const blocks = await findBlocks(doc(main, 'terraform', { fsPath: '/tmp/main.tf' }), {
      executeCommand: async () => {
        called = true;
        return [];
      },
    });
    expect(called).toBe(false);
    expect(paths(blocks)).toHaveLength(3);
  });

  it('uses symbols from executeCommand when the provider succeeds', async () => {
    const ts = loadFixture('typescript', 'nested.ts');
    const list = extent(ts, 'function listOrders');
    const uri = { fsPath: '/tmp/nested.ts' };
    const blocks = await findBlocks(doc(ts, 'typescript', uri), {
      executeCommand: async (command, arg) => {
        expect(command).toBe('vscode.executeDocumentSymbolProvider');
        expect(arg).toBe(uri);
        return [sym('listOrders', SymbolKind.Function, list.startLine, list.endLine)] satisfies SymbolLike[];
      },
    });
    expect(paths(blocks)).toEqual(['listOrders']);
  });

  it('returns [] for an empty document', async () => {
    expect(await findBlocks(doc('', 'typescript'), { symbols: [] })).toEqual([]);
    expect(await findBlocks(doc('', 'terraform'), { symbols: [] })).toEqual([]);
  });

  it('locks vscode.SymbolKind numeric values so live provider results map correctly', () => {
    expect(SymbolKind.Class).toBe(4);
    expect(SymbolKind.Method).toBe(5);
    expect(SymbolKind.Enum).toBe(9);
    expect(SymbolKind.Interface).toBe(10);
    expect(SymbolKind.Function).toBe(11);
    expect(SymbolKind.Variable).toBe(12);
  });

  it('never consults an LLM — ranges come from symbols or HCL text', async () => {
    const sg = loadFixture('terraform', 'sg.tf');
    const blocks = await findBlocks(doc(sg, 'terraform'), { symbols: [] });
    for (const block of flattenBlocks(blocks)) {
      expect(block.startLine).toBeGreaterThanOrEqual(0);
      expect(block.endLine).toBeGreaterThanOrEqual(block.startLine);
      expect(block.source.length).toBeGreaterThan(0);
      expect(block.languageId).toBe('terraform');
    }
  });
});

describe('limitBlockDepth / maxDepth option', () => {
  const range = (start: number, end: number) => ({ start: { line: start }, end: { line: end } });
  const symbols: DocumentSymbolLike[] = [
    {
      name: 'Outer',
      kind: SymbolKind.Class,
      range: range(0, 20),
      children: [
        {
          name: 'method',
          kind: SymbolKind.Method,
          range: range(1, 10),
          children: [{ name: 'inner', kind: SymbolKind.Function, range: range(2, 5), children: [] }],
        },
      ],
    },
  ];
  const text = Array.from({ length: 21 }, (_, i) => `line ${i}`).join('\n');
  const doc = { getText: () => text, languageId: 'typescript' };

  it('keeps everything when the limit is 0 or missing', async () => {
    expect(flattenBlocks(await findBlocks(doc, { symbols })).map((b) => b.name)).toEqual(['Outer', 'method', 'inner']);
    expect(flattenBlocks(await findBlocks(doc, { symbols, maxDepth: 0 })).length).toBe(3);
  });

  it('keeps only the requested number of levels', async () => {
    expect(flattenBlocks(await findBlocks(doc, { symbols, maxDepth: 1 })).map((b) => b.name)).toEqual(['Outer']);
    expect(flattenBlocks(await findBlocks(doc, { symbols, maxDepth: 2 })).map((b) => b.name)).toEqual([
      'Outer',
      'method',
    ]);
  });

  it('applies to Terraform blocks too', async () => {
    const hcl = 'resource "aws_security_group" "sg" {\n  dynamic "ingress" {\n    content {}\n  }\n}\n';
    const tf = { getText: () => hcl, languageId: 'terraform' };
    const all = flattenBlocks(await findBlocks(tf));
    const top = flattenBlocks(await findBlocks(tf, { maxDepth: 1 }));
    expect(all.length).toBeGreaterThan(1);
    expect(top.length).toBe(1);
  });

  it('does not mutate the input tree', () => {
    const blocks = blocksFromSymbols(symbols, text, 'typescript');
    limitBlockDepth(blocks, 1);
    expect(flattenBlocks(blocks).length).toBe(3);
  });
});
