import { describe, expect, it } from 'vitest';
import { blocksFor } from '../src/notes';
import { flattenBlocks } from '../../../src/blocks/findBlocks';

async function outline(text: string, languageId: string, uri: string) {
  const blocks = flattenBlocks(await blocksFor({ text, languageId, uri }, 0));
  return blocks.map((b) => `${b.path} ${b.kind} ${b.startLine}-${b.endLine}`);
}

describe('outline heuristic', () => {
  it('finds TypeScript classes, methods, functions and arrow functions', async () => {
    const text = [
      'import { x } from "y";',          // 0
      '',                                  // 1
      'export class Cart {',               // 2
      '  private items: string[] = [];',   // 3
      '  add(item: string): void {',       // 4
      '    if (item) {',                   // 5
      '      this.items.push("{");',       // 6
      '    }',                             // 7
      '  }',                               // 8
      '}',                                 // 9
      '',                                  // 10
      'export async function total(a: number) {', // 11
      '  return a;',                       // 12
      '}',                                 // 13
      'const double = (n: number) => {',  // 14
      '  return n * 2;',                   // 15
      '};',                                // 16
      'describe("x", () => {',             // 17
      '  it("y", () => {});',              // 18
      '});',                               // 19
    ].join('\n');
    expect(await outline(text, 'typescript', 'file:///a/cart.ts')).toEqual([
      'Cart class 2-9',
      'Cart/add method 4-8',
      'total function 11-13',
      'double function 14-16',
    ]);
  });

  it('handles Rust lifetimes and impl blocks', async () => {
    const text = [
      'pub struct Parser<\'a> {',
      '    input: &\'a str,',
      '}',
      'impl<\'a> Parser<\'a> {',
      '    pub fn next(&mut self) -> Option<&\'a str> {',
      '        let c = \'{\';',
      '        None',
      '    }',
      '}',
    ].join('\n');
    expect(await outline(text, 'rust', 'file:///a/lib.rs')).toEqual([
      'Parser struct 0-2',
      'Parser class 3-8',
      'Parser/next function 4-7',
    ]);
  });

  it('finds Go functions and methods', async () => {
    const text = ['package main', '', 'func (s *Server) Start() error {', '\treturn nil', '}', '', 'func main() {', '\tfmt.Println("}")', '}'].join('\n');
    expect(await outline(text, 'go', 'file:///a/main.go')).toEqual(['Start function 2-4', 'main function 6-8']);
  });

  it('uses indentation for Python', async () => {
    const text = ['class Store:', '    def get(self, key):', '        return self.d[key]', '', 'def main():', '    pass', 'x = 1'].join('\n');
    expect(await outline(text, 'python', 'file:///a/store.py')).toEqual([
      'Store class 0-2',
      'Store/get method 1-2',
      'main function 4-5',
    ]);
  });

  it('keeps the in-process Terraform parser', async () => {
    const text = ['resource "aws_s3_bucket" "logs" {', '  bucket = "x"', '}'].join('\n');
    const result = await outline(text, 'terraform', 'file:///a/main.tf');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatch(/aws_s3_bucket/);
  });

  it('returns nothing for unknown languages', async () => {
    expect(await outline('hello {\n}\n', 'plaintext', 'file:///a/notes.txt')).toEqual([]);
  });
});
