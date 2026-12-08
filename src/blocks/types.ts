/**
 * Numeric values match `vscode.SymbolKind` so fake trees and live
 * `executeDocumentSymbolProvider` results share one converter.
 * Copied rather than imported so this module stays vscode-free for Vitest.
 */
export const SymbolKind = {
  File: 0,
  Module: 1,
  Namespace: 2,
  Package: 3,
  Class: 4,
  Method: 5,
  Property: 6,
  Field: 7,
  Constructor: 8,
  Enum: 9,
  Interface: 10,
  Function: 11,
  Variable: 12,
  Constant: 13,
  String: 14,
  Number: 15,
  Boolean: 16,
  Array: 17,
  Object: 18,
  Key: 19,
  Null: 20,
  EnumMember: 21,
  Struct: 22,
  Event: 23,
  Operator: 24,
  TypeParameter: 25,
} as const;

export interface PositionLike {
  line: number;
  character?: number;
}

export interface RangeLike {
  start: PositionLike;
  end: PositionLike;
}

/** Hierarchical result from `vscode.executeDocumentSymbolProvider`. */
export interface DocumentSymbolLike {
  name: string;
  detail?: string;
  kind: number;
  range: RangeLike;
  selectionRange?: RangeLike;
  children?: DocumentSymbolLike[];
}

/** Flat result some providers still return instead of `DocumentSymbol[]`. */
export interface SymbolInformationLike {
  name: string;
  kind: number;
  containerName?: string;
  location: { range: RangeLike; uri?: unknown };
}

export type SymbolLike = DocumentSymbolLike | SymbolInformationLike;

/**
 * Structural subset of `vscode.TextDocument`. The live editor document
 * satisfies this; tests pass a plain object.
 */
export interface BlockDocument {
  getText(): string;
  languageId: string;
  uri?: unknown;
}

export interface FindBlocksOptions {
  /**
   * Precomputed provider results for non-HCL files. Terraform/HCL ignores
   * this when the local parser already found blocks. Pass `[]` / `null` to
   * mean "the provider returned nothing." Omit to fetch via `executeCommand`
   * when a `uri` is present.
   */
  symbols?: readonly SymbolLike[] | null;
  /**
   * Injected `vscode.commands.executeCommand`. Kept injectable so unit tests
   * never load the `vscode` module.
   */
  executeCommand?: (command: string, ...args: unknown[]) => PromiseLike<unknown>;
  /**
   * Keep only this many levels of nesting (1 = top-level blocks only).
   * 0 or omitted means no limit. See `sidenote.maxNestingDepth`.
   */
  maxDepth?: number;
}

/**
 * One explainable extent. Nested symbols become `children` so later layout
 * (#10) can assign lanes. `source` is the text #7 will hash.
 *
 * Line numbers are 0-based and inclusive, matching VS Code's `Position.line`
 * after converting a possibly exclusive `Range.end`.
 */
export interface Block {
  startLine: number;
  endLine: number;
  /** Stable identity for this pass, e.g. `resource.aws_s3_bucket.deploys`. */
  path: string;
  name: string;
  kind: string;
  languageId: string;
  source: string;
  depth: number;
  children: Block[];
}
